import {
  managementCommandProtocol, type ArrivalBeforeProjection, type ArrivalPrecondition, type ManagementChangeEvent,
  type ManagementCommandAcknowledgement, type ManagementCommandContext, type ManagementCommandTransport,
  type ManagementProjectionUpdate, type ProfileCheckInCommand, type WaitlistArrivalCommand,
  type ManagementCommand, type CanonicalCommand, type CanonicalCommandType, type RecordingCommandType, type MovementCommandType,
  type RecordingCommandResult, type RecordingProjectionInput, type MovementProjectionInput, isMovementCommandType
} from '../../../domain/managementCommands';
import { createManagementCommandJournal, type DurableManagementCommand, type ManagementCommandJournal } from './journal';
import { commandRecord, commandTimestamp, commandsShareSeatTable, decodeChangesPage, decodeCommandAcknowledgement, isArrivalProjection, sameCommandTarget,
  validateManagementCommand, ManagementCommandError, type ManagementCommandProjectionInput } from './protocol';
import { maximumCommandQueueBytes, maximumPendingCommands, type ManagementCommandBackend } from './storage';

export type ManagementCommandStatus = {
  ready: boolean;
  pendingCount: number;
  queueBytes: number;
  capacityWarning: boolean;
  oldestPendingAgeMs: number;
  authRequired: boolean;
  paused?: boolean;
  pausedReason?: 'operator' | 'snapshot';
  conflicts: Array<{ operationId: string; interestId?: string; profileId?: string; playerSessionId?: string; tableId?: string; code?: string }>;
  operations: Array<{ operationId: string; interestId?: string; profileId?: string; playerSessionId?: string; tableId?: string; type?: ManagementCommand['type']; state: DurableManagementCommand['state']; createdAt: string; error?: string }>;
  publicationDelayed: boolean;
  publicationStatus: 'failed' | 'pending' | 'published' | 'unknown';
  knownCommandTypes?: Array<ManagementCommand['type']>;
  revision: number;
  error?: string;
};

type ControllerOptions = {
  transport: ManagementCommandTransport;
  getContext: () => ManagementCommandContext;
  onProjection: (update: ManagementProjectionUpdate) => void | Promise<void>;
  onStatus?: (status: ManagementCommandStatus) => void;
  recoverCheckpoint: () => Promise<{ revision: number }>;
  journal?: ManagementCommandJournal;
  backend?: ManagementCommandBackend;
  now?: () => number;
  random?: () => number;
  operationId?: () => string;
  autoReplay?: boolean;
  admitProfileCheckIn?: () => Promise<boolean | { allowed: boolean; retryAfterMs?: number }>;
  admitRecordingCommand?: (type: RecordingCommandType) => Promise<boolean | { allowed: boolean; retryAfterMs?: number }>;
  admitMovementCommand?: (type: MovementCommandType) => Promise<boolean | { allowed: boolean; retryAfterMs?: number }>;
  supportedTypes?: () => readonly ManagementCommand['type'][];
};

const activeOverlay = (row: DurableManagementCommand) => !row.privacyReceipt && !row.needsReceiptVerification
  && (!['applied', 'cancelled', 'conflict'].includes(row.state) || row.error === 'COMMAND_ACK_MISMATCH');
const unsettled = (row: DurableManagementCommand) => !['applied', 'cancelled'].includes(row.state);
const publicationDelayed = (row: DurableManagementCommand) => row.acknowledgement?.status === 'committed'
  && ['pending', 'publishing', 'failed', 'compensation-pending', 'compensating'].includes(row.acknowledgement.publication?.status ?? '');

export async function createManagementCommandController(options: ControllerOptions) {
  const initialContext = options.getContext();
  const journal = options.journal ?? await createManagementCommandJournal({ context: initialContext, backend: options.backend, now: options.now });
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const operationId = options.operationId ?? (() => crypto.randomUUID());
  let initialized = false;
  let disposed = false;
  let authRequired = false;
  let pausedReason: 'operator' | 'snapshot' | undefined;
  let recovering = false;
  let caughtUp = false;
  let needsCheckpoint = false;
  let checkpointGeneration = 0;
  let appliedRevision = initialContext.baselineRevision;
  let highestKnownRevision = appliedRevision;
  let queuedCount = 0;
  let observedQueueVersion = 0;
  let lastError = '';
  let replayPromise: Promise<void> | undefined;
  let feedPromise: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let feedAttempts = 0;
  let feedRetryAt = 0;
  let feedPollAt = now() + 3000;
  let publicationRefreshAt = now() + 30_000;
  const active = new Set<string>();
  const writes = new Set<Promise<unknown>>();
  const onlineGrants = new Set<string>();
  const workerRuns = new Set<Promise<void>>();
  const attemptListeners = new Map<string, Set<() => void>>();
  const target = (row: DurableManagementCommand) => row.command.type === 'waitlist.arrive'
    ? { interestId: row.command.interestId } : row.command.type === 'profile.checkIn' ? { profileId: row.command.profileId }
      : row.command.type === 'player.seat' ? { profileId: row.command.profileId, tableId: row.command.tableId, type: row.command.type }
        : { playerSessionId: row.command.playerSessionId, type: row.command.type };
  const resetFor = (row: DurableManagementCommand): ManagementProjectionUpdate['resets'] => isArrivalProjection(row.projection)
    ? [{ operationId: row.command.operationId, interestId: row.projection.interestId, before: row.projection.before }] : [];
  const dependencySatisfied = (row: DurableManagementCommand, dependency: DurableManagementCommand | undefined) => dependency?.state === 'applied'
    || Boolean(dependency && commandsShareSeatTable(row.command, dependency.command) && ['conflict', 'cancelled'].includes(dependency.state));
  const snapshotPaused = () => pausedReason === 'snapshot';
  const observeQueue = (state: { scopeVersion: number; pendingCount: number }) => {
    if (state.scopeVersion < observedQueueVersion) return false;
    observedQueueVersion = state.scopeVersion; queuedCount = state.pendingCount; return true;
  };
  const matchesContext = () => {
    const current = options.getContext();
    return current.stableIdentity && current.accountKey === journal.binding.accountKey && current.principalId === journal.binding.principalId;
  };

  const context = (sending = false) => {
    if (disposed) throw new ManagementCommandError('COMMAND_SESSION_CLOSED', 'This command session has closed. Pending work remains protected for the original account.');
    const current = options.getContext();
    if (!current.stableIdentity || current.accountKey !== journal.binding.accountKey || current.principalId !== journal.binding.principalId) {
      throw new ManagementCommandError('COMMAND_PRINCIPAL_MISMATCH', 'Pending work belongs to another signed-in venue or account. It has been retained.');
    }
    if (sending && (!current.authenticated || authRequired)) throw new ManagementCommandError('COMMAND_AUTH_REQUIRED', 'Sign in to the original account to resume protected pending work.');
    return current;
  };
  const admitOnline = async (type: 'profile.checkIn' | CanonicalCommandType) => {
    context(true); let allowed = false; let retryAfterMs = 0;
    try {
      const result = type === 'profile.checkIn' ? await options.admitProfileCheckIn?.()
        : isMovementCommandType(type) ? await options.admitMovementCommand?.(type) : await options.admitRecordingCommand?.(type);
      allowed = result === true || (commandRecord(result) && result.allowed === true);
      if (commandRecord(result) && typeof result.retryAfterMs === 'number' && Number.isFinite(result.retryAfterMs)) retryAfterMs = Math.min(24 * 60 * 60_000, Math.max(0, result.retryAfterMs));
    } catch { /* Offline admission does not create business intent. */ }
    context(true); return { allowed, retryAfterMs };
  };
  const localWrite = <T>(promise: Promise<T>): Promise<T> => {
    writes.add(promise); void promise.finally(() => writes.delete(promise)).catch(() => undefined); return promise;
  };
  const flushLocalWrites = async () => {
    while (writes.size) await Promise.all([...writes]);
  };
  const status = async () => {
    const [rows, state] = await Promise.all([journal.operations(), journal.state()]);
    const pending = rows.filter(unsettled);
    if (!observeQueue(state)) return;
    if (disposed || !matchesContext()) return;
    options.onStatus?.({ ready: initialized && !recovering && caughtUp && !authRequired && !pausedReason, pendingCount: queuedCount, queueBytes: state.globalByteCount,
      capacityWarning: state.globalPendingCount >= maximumPendingCommands * 0.75 || state.globalByteCount >= maximumCommandQueueBytes * 0.75,
      oldestPendingAgeMs: pending.length ? Math.max(0, now() - Math.min(...pending.map((row) => Date.parse(row.createdAt)))) : 0,
      authRequired, paused: Boolean(pausedReason), ...(pausedReason ? { pausedReason } : {}), conflicts: rows.filter((row) => row.state === 'conflict').map((row) => ({ operationId: row.command.operationId, ...target(row), code: row.error })),
      operations: pending.map((row) => ({ operationId: row.command.operationId, ...target(row), state: row.state, createdAt: row.createdAt, ...(row.error ? { error: row.error } : {}) })),
      publicationStatus: state.publication?.status ?? 'unknown',
      knownCommandTypes: state.knownCommandTypes,
      publicationDelayed: state.publication?.status === 'failed' || state.publication?.status === 'pending'
        || rows.some((row) => publicationDelayed(row) && !(state.publication?.status === 'published'
          && (row.acknowledgement?.revision ?? 0) <= (state.publication?.observedRevision ?? 0))),
      revision: appliedRevision, ...(lastError ? { error: lastError } : {}) });
  };
  const projection = async (canonical: ManagementProjectionUpdate['canonical'] = [], resets: ManagementProjectionUpdate['resets'] = []) => {
    if (disposed) return;
    if (snapshotPaused()) return;
    const generation = checkpointGeneration;
    context();
    for (let repair = 0; repair < 16; repair += 1) {
      const rows = await journal.operations();
      if (snapshotPaused() || generation !== checkpointGeneration) return;
      try {
        await options.onProjection({ kind: 'recompute', cursor: appliedRevision, canonical,
          overlays: rows.filter(activeOverlay).map((row) => row.projection), resets });
        needsCheckpoint = false; await localWrite(journal.compactCompletedReceipts()); await status(); return;
      } catch (error) {
        caughtUp = false;
        // Canonical application succeeded; a temporary completion-observer read
        // must retain receipts and retry locally, without downloading history.
        if (error instanceof ManagementCommandError && error.code === 'COMMAND_LOCAL_OBSERVATION_REQUIRED') throw error;
        const id = commandRecord(error) && error.code === 'COMMAND_ENTITY_CHANGED' && typeof error.operationId === 'string' ? error.operationId : undefined;
        const row = id ? rows.find((item) => item.command.operationId === id && activeOverlay(item)) : undefined;
        if (!row) { needsCheckpoint = true; throw error; }
        let raw: unknown;
        try { context(true); raw = await options.transport.lookup(row.command.operationId); }
        catch { raw = { ok: false, httpStatus: 0 }; }
        const receipt = decodeCommandAcknowledgement(raw, row.command);
        if (receipt) {
          await localWrite(journal.update(row.command.operationId, (current) => ({ ...current, acknowledgement: receipt,
            state: receipt.status === 'committed' ? 'acknowledged' : receipt.status === 'cancelled' ? 'cancelled' : 'conflict',
            needsReceiptVerification: undefined, error: receipt.code })));
          highestKnownRevision = Math.max(highestKnownRevision, receipt.revision);
          if (receipt.status === 'committed' && receipt.revision <= appliedRevision) await localWrite(journal.settle(row.command.operationId, 'applied'));
          else if (receipt.status === 'committed') {
            const checkpoint = await options.recoverCheckpoint();
            await localWrite(journal.checkpoint(checkpoint.revision)); appliedRevision = checkpoint.revision;
            await reconcileCoveredAcknowledgements(); canonical = [];
          }
        } else if (commandRecord(raw) && raw.checkpointRequired === true && raw.operationStatus === 'committed'
          && raw.operationId === row.command.operationId && Number.isSafeInteger(raw.revision) && Number(raw.revision) > 0) {
          await localWrite(journal.update(row.command.operationId, (current) => ({ ...current, state: 'acknowledged',
            needsReceiptVerification: undefined, privacyReceipt: { operationId: row.command.operationId, revision: Number(raw.revision) } })));
          const checkpoint = await options.recoverCheckpoint();
          await localWrite(journal.checkpoint(checkpoint.revision)); appliedRevision = checkpoint.revision;
          await reconcileCoveredAcknowledgements(); canonical = [];
        } else {
          await localWrite(journal.update(row.command.operationId, (current) => ({ ...current, state: 'conflict', error: 'COMMAND_ENTITY_CHANGED' })));
          if (commandRecord(raw) && [401, 403].includes(Number(raw.httpStatus))) authRequired = true;
        }
        resets = [...resets, ...resetFor(row)];
      }
    }
    needsCheckpoint = true;
    throw new ManagementCommandError('COMMAND_PROJECTION_RECONCILIATION', 'Several retained arrivals need reconciliation. Their records remain protected.');
  };
  const retryDelay = (attempts: number, guidance = 0) => Math.max(guidance,
    Math.min(15 * 60_000, 1000 * 2 ** Math.min(Math.max(attempts - 1, 0), 10)) * (0.75 + 0.5 * random()));
  const schedule = async () => {
    if (timer) { clearTimeout(timer); timer = undefined; }
    if (disposed || !initialized || options.autoReplay === false || authRequired || pausedReason || !matchesContext() || !options.getContext().authenticated) return;
    const rows = await journal.operations();
    const byId = new Map(rows.map((row) => [row.command.operationId, row]));
    const ready = rows.filter((row) => row.state === 'cancel-requested' || row.state === 'verify-import'
      || (['pending', 'retry', 'sending'].includes(row.state) && (row.needsReceiptVerification || row.dependencies.every((id) => dependencySatisfied(row, byId.get(id))))));
    const earliest = Math.min(feedRetryAt || feedPollAt, ...ready.map((row) => row.nextAttemptAt));
    if (!Number.isFinite(earliest)) return;
    timer = setTimeout(() => { timer = undefined; void replay().catch(() => undefined); }, Math.min(60_000, Math.max(1, earliest - now())));
    if (typeof timer === 'object' && 'unref' in timer) timer.unref();
  };

  const reconcileCoveredAcknowledgements = async () => {
    const rows = await journal.operations();
    const resets: ManagementProjectionUpdate['resets'] = [];
    for (const row of rows) {
      const revision = row.acknowledgement?.revision ?? row.privacyReceipt?.revision;
      if (row.state === 'acknowledged' && revision !== undefined && revision <= appliedRevision) {
        await localWrite(journal.settle(row.command.operationId, 'applied'));
        resets.push(...resetFor(row));
      }
    }
    return resets;
  };
  const acceptCheckpoint = async (revision: number) => {
    context();
    checkpointGeneration += 1;
    await flushLocalWrites();
    await localWrite(journal.checkpoint(revision));
    appliedRevision = revision; highestKnownRevision = Math.max(highestKnownRevision, revision);
    const resets = await reconcileCoveredAcknowledgements();
    caughtUp = appliedRevision >= highestKnownRevision;
    await projection([], resets);
  };
  const recover = async () => {
    if (recovering) return;
    recovering = true; caughtUp = false;
    try {
      context(true);
      const checkpoint = await options.recoverCheckpoint();
      if (!Number.isSafeInteger(checkpoint.revision) || checkpoint.revision < appliedRevision) throw new ManagementCommandError('COMMAND_CHECKPOINT_INVALID', 'Checkpoint recovery returned an outdated cursor.');
      await acceptCheckpoint(checkpoint.revision);
      lastError = '';
    } finally { recovering = false; }
  };

  const catchUpInternal = async () => {
    if (snapshotPaused()) return;
    context(true);
    if (feedRetryAt > now()) return;
    if (needsCheckpoint) { await recover(); return; }
    for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
      const requested = appliedRevision;
      const generation = checkpointGeneration;
      let raw: unknown;
      try { raw = await options.transport.changes(requested, 50); }
      catch { raw = { ok: false, httpStatus: 0 }; }
      if (snapshotPaused() || generation !== checkpointGeneration) return;
      if (commandRecord(raw) && raw.ok === false) {
        if (raw.checkpointRequired === true) { await recover(); feedPollAt = now() + 3000; return; }
        if ([401, 403].includes(Number(raw.httpStatus))) { authRequired = true; lastError = 'Sign in again to resume protected pending work.'; return; }
        feedAttempts += 1; feedRetryAt = now() + retryDelay(feedAttempts, Number(raw.retryAfterMs) || 0); caughtUp = false; return;
      }
      const page = decodeChangesPage(raw, journal.binding.accountKey, options.supportedTypes?.());
      if (!page) { lastError = 'The command change feed could not be verified; a checkpoint is required.'; await recover(); return; }
      highestKnownRevision = Math.max(highestKnownRevision, page.currentRevision, page.publication?.observedRevision ?? 0);
      if (page.nextRevision <= requested && page.afterRevision < requested) continue;
      const unique = new Map<number, ManagementChangeEvent>();
      let conflictingDuplicate = false;
      for (const event of page.events) {
        const old = unique.get(event.revision);
        if (old && JSON.stringify(old) !== JSON.stringify(event)) conflictingDuplicate = true;
        unique.set(event.revision, event);
      }
      const events = [...unique.values()].filter((event) => event.revision > requested).sort((left, right) => left.revision - right.revision);
      const gap = page.afterRevision !== requested || conflictingDuplicate || events.some((event, index) => event.revision !== requested + index + 1)
        || (events.at(-1)?.revision ?? requested) !== page.nextRevision;
      if (gap || events.some((event) => event.kind === 'checkpoint-required')) { await recover(); feedPollAt = now() + 3000; return; }
      await localWrite(journal.applyEvents(events, page.nextRevision, page.publication, page.currentRevision));
      appliedRevision = page.nextRevision;
      const resets = await reconcileCoveredAcknowledgements();
      feedAttempts = 0; feedRetryAt = 0; caughtUp = appliedRevision >= highestKnownRevision;
      lastError = '';
      feedPollAt = now() + 3000 * (0.75 + 0.5 * random());
      await projection(events.flatMap((event) => event.delta ? [{ revision: event.revision, operationId: event.operationId, delta: event.delta }] : []), resets);
      if (!page.hasMore) return;
    }
    caughtUp = false; feedRetryAt = now() + 1;
  };
  const catchUp = () => {
    if (feedPromise) return feedPromise;
    const running = catchUpInternal().catch((error) => { lastError = error instanceof ManagementCommandError ? error.message : 'Change recovery is delayed. Pending work has been retained.';
      if (error instanceof ManagementCommandError && ['COMMAND_FEED_MISMATCH', 'COMMAND_ACK_CONFLICT'].includes(error.code)) needsCheckpoint = true;
      caughtUp = false; feedAttempts += 1; feedRetryAt = now() + retryDelay(feedAttempts); })
      .finally(async () => { feedPromise = undefined; await status(); await schedule(); });
    feedPromise = running; return running;
  };

  const recordAcknowledgement = async (row: DurableManagementCommand, raw: unknown) => {
    const acknowledgement = decodeCommandAcknowledgement(raw, row.command);
    if (!acknowledgement) {
      await localWrite(journal.update(row.command.operationId, (current) => ({ ...current, state: 'conflict', error: 'COMMAND_ACK_MISMATCH' })));
      lastError = 'An acknowledgement did not match the retained operation. Reconcile it before replay.';
      return;
    }
    highestKnownRevision = Math.max(highestKnownRevision, acknowledgement.revision);
    await localWrite(journal.update(row.command.operationId, (current) => {
      if (current.acknowledgement && (current.acknowledgement.status !== acknowledgement.status || current.acknowledgement.revision !== acknowledgement.revision)) {
        throw new ManagementCommandError('COMMAND_ACK_CONFLICT', 'Conflicting terminal receipts require reconciliation.');
      }
      return { ...current, acknowledgement, needsReceiptVerification: undefined, state: current.state === 'applied' && acknowledgement.status === 'committed' ? 'applied'
        : current.state === 'cancelled' ? 'cancelled' : acknowledgement.status === 'committed' ? 'acknowledged'
        : acknowledgement.status === 'cancelled' ? 'cancelled' : 'conflict', error: acknowledgement.code };
    }));
    if (acknowledgement.status !== 'committed') {
      await projection([], resetFor(row));
    }
    await catchUp();
    if (acknowledgement.status === 'committed') await projection([], await reconcileCoveredAcknowledgements());
  };
  const privacyReceipt = async (row: DurableManagementCommand, raw: unknown) => {
    if (!commandRecord(raw) || raw.ok !== false || raw.checkpointRequired !== true || raw.operationStatus !== 'committed'
      || raw.operationId !== row.command.operationId || !Number.isSafeInteger(raw.revision) || Number(raw.revision) < 1) return false;
    await localWrite(journal.update(row.command.operationId, (current) => ({ ...current, state: 'acknowledged',
      needsReceiptVerification: undefined, privacyReceipt: { operationId: row.command.operationId, revision: Number(raw.revision) } })));
    highestKnownRevision = Math.max(highestKnownRevision, Number(raw.revision));
    await recover();
    await projection([], await reconcileCoveredAcknowledgements());
    return true;
  };
  const failure = async (row: DurableManagementCommand, raw: unknown) => {
    const value = commandRecord(raw) ? raw : {};
    const statusCode = Number(value.httpStatus) || 0;
    const authentication = [401, 403].includes(statusCode);
    const permanent = statusCode >= 400 && statusCode < 500 && ![408, 425, 429].includes(statusCode);
    if (authentication) authRequired = true;
    const guidance = typeof value.retryAfterMs === 'number' && Number.isFinite(value.retryAfterMs) ? Math.max(0, value.retryAfterMs) : 0;
    await localWrite(journal.update(row.command.operationId, (current) => {
      if (['applied', 'cancelled', 'conflict', 'acknowledged'].includes(current.state)) return current;
      return { ...current, state: authentication && current.state === 'cancel-requested' ? 'cancel-requested' : authentication ? 'auth-paused' : permanent ? 'conflict' : current.state === 'cancel-requested' ? 'cancel-requested' : current.needsReceiptVerification ? 'verify-import' : 'retry',
        nextAttemptAt: now() + retryDelay(current.attempts, guidance), error: authentication ? 'COMMAND_AUTH_REQUIRED'
          : permanent ? 'COMMAND_REJECTED' : value.code === 'COMMAND_ONLINE_REQUIRED' ? 'COMMAND_ONLINE_REQUIRED' : 'COMMAND_TRANSPORT_UNCONFIRMED' };
    }));
    await projection();
  };

  const worker = async () => {
    while (!disposed && !authRequired && !pausedReason && options.getContext().authenticated) {
      context(true);
      const rows = await journal.operations();
      const byId = new Map(rows.map((row) => [row.command.operationId, row]));
      const dependent = rows.find((row) => !row.needsReceiptVerification && ['pending', 'retry'].includes(row.state)
        && row.dependencies.some((id) => !byId.has(id) || (['conflict', 'cancelled'].includes(byId.get(id)?.state || '') && !dependencySatisfied(row, byId.get(id)))));
      if (dependent) {
        await localWrite(journal.update(dependent.command.operationId, (row) => ({ ...row, state: 'conflict', error: 'COMMAND_DEPENDENCY_BLOCKED' })));
        await projection(); continue;
      }
      const selected = rows.find((row) => ['pending', 'retry', 'sending', 'cancel-requested', 'verify-import'].includes(row.state) && row.nextAttemptAt <= now()
        && !active.has(row.command.operationId) && (row.state === 'cancel-requested' || row.needsReceiptVerification || row.dependencies.every((id) => dependencySatisfied(row, byId.get(id)))));
      if (!selected) return;
      active.add(selected.command.operationId);
      try {
        if (selected.command.type !== 'waitlist.arrive' && selected.state !== 'cancel-requested' && !selected.needsReceiptVerification
          && !onlineGrants.delete(selected.command.operationId)) {
          const admission = await admitOnline(selected.command.type);
          if (!admission.allowed) {
            const unavailable = await localWrite(journal.update(selected.command.operationId, (row) => ({ ...row, attempts: row.attempts + 1 })));
            await failure(unavailable, { ok: false, httpStatus: 0, code: 'COMMAND_ONLINE_REQUIRED', retryAfterMs: admission.retryAfterMs }); continue;
          }
        }
        const claimed = await localWrite(journal.update(selected.command.operationId, (row) => ({ ...row,
          ...( !['pending', 'retry', 'sending', 'cancel-requested', 'verify-import'].includes(row.state) ? {} : {
            state: row.state === 'cancel-requested' ? 'cancel-requested' as const : row.needsReceiptVerification ? 'verify-import' as const : 'sending' as const, attempts: row.attempts + 1 }) })));
        if (!['sending', 'cancel-requested', 'verify-import'].includes(claimed.state)) continue;
        let raw: unknown;
        try { raw = claimed.state === 'cancel-requested' ? await options.transport.cancel(claimed.command)
          : claimed.needsReceiptVerification ? await options.transport.lookup(claimed.command.operationId) : await options.transport.execute(claimed.command); }
        catch { raw = { ok: false, httpStatus: 0 }; }
        if (await privacyReceipt(claimed, raw)) continue;
        if (commandRecord(raw) && raw.ok === true) await recordAcknowledgement(claimed, raw);
        else await failure(claimed, raw);
      } catch (error) {
        lastError = error instanceof ManagementCommandError ? error.message : 'Protected command recovery was interrupted. Existing intent has been retained.';
        return;
      } finally {
        active.delete(selected.command.operationId);
        for (const notify of attemptListeners.get(selected.command.operationId) ?? []) notify();
      }
    }
  };
  const launchWorkers = () => {
    while (workerRuns.size < 2) {
      const running: Promise<void> = worker().catch(() => { lastError = 'Protected command recovery was interrupted. Existing intent has been retained.'; })
        .finally(() => { workerRuns.delete(running); });
      workerRuns.add(running);
    }
  };
  const drainWorkers = async () => {
    launchWorkers();
    while (workerRuns.size) await Promise.all([...workerRuns]);
  };
  const refreshPublication = async () => {
    context(true);
    const rows = (await journal.operations()).filter((row) => row.state === 'applied' && publicationDelayed(row)).slice(-10);
    for (const row of rows) {
      let raw: unknown;
      try { raw = await options.transport.lookup(row.command.operationId); } catch { continue; }
      if (await privacyReceipt(row, raw)) continue;
      const receipt = decodeCommandAcknowledgement(raw, row.command);
      if (receipt?.status === 'committed' && receipt.revision === row.acknowledgement?.revision) {
        await localWrite(journal.update(row.command.operationId, (current) => ({ ...current, acknowledgement: receipt })));
      } else if (commandRecord(raw) && [401, 403].includes(Number(raw.httpStatus))) authRequired = true;
    }
    await status();
  };
  const replay = () => {
    if (replayPromise) {
      if (initialized && !disposed && !pausedReason && !authRequired && matchesContext() && options.getContext().authenticated) launchWorkers();
      return replayPromise;
    }
    const running = (async () => {
      if (!initialized || disposed || pausedReason) return;
      context(true);
      await drainWorkers();
      await catchUp();
      if (now() >= publicationRefreshAt && !authRequired) { publicationRefreshAt = now() + 30_000; await refreshPublication(); }
      while (workerRuns.size) { await drainWorkers(); await catchUp(); }
    })().catch((error) => { if (error instanceof ManagementCommandError && error.code === 'COMMAND_AUTH_REQUIRED') authRequired = true; else lastError = 'Pending work is retained until its original account can resume.'; })
      .finally(async () => { replayPromise = undefined; await status(); await schedule(); });
    replayPromise = running; return running;
  };

  const prepareOnlineAdmission = async (type: 'profile.checkIn' | CanonicalCommandType) => {
    context(true);
    if (!initialized || recovering || pausedReason) throw new ManagementCommandError('COMMAND_NOT_READY', 'Recover current room updates and resume sending before checking in this profile.');
    if (!(await admitOnline(type)).allowed) throw new ManagementCommandError('COMMAND_ONLINE_REQUIRED', type === 'profile.checkIn'
      ? 'Profile check-in requires current online command support. No check-in was accepted.'
      : 'This recording requires current online support. No update was accepted.');
    await catchUp(); context(true);
    if (!caughtUp || recovering || pausedReason || appliedRevision < highestKnownRevision) throw new ManagementCommandError('COMMAND_NOT_READY', 'Recover current canonical room updates before checking in this profile.');
  };
  const retainOnlineCommand = async (command: ProfileCheckInCommand | CanonicalCommand, marker: ManagementCommandProjectionInput,
    replacement?: { operationId: string; receipt: ManagementCommandAcknowledgement }) => {
    context(true);
    const id = command.operationId;
    const pending = replacement ? journal.replaceConflict(replacement.operationId, command, marker, replacement.receipt) : journal.enqueue(command, marker);
    await localWrite(pending.then(async (accepted) => {
      observeQueue(await journal.state()); return accepted;
    }));
    await projection(); onlineGrants.add(id);
    let finishAttempt: () => void = () => undefined;
    const attempted = new Promise<void>((resolve) => { finishAttempt = resolve; });
    const listeners = attemptListeners.get(id) ?? new Set<() => void>(); listeners.add(finishAttempt); attemptListeners.set(id, listeners);
    try {
      await Promise.race([attempted, replay()]);
      if (active.has(id)) await attempted;
    } finally {
      listeners.delete(finishAttempt); if (!listeners.size) attemptListeners.delete(id); onlineGrants.delete(id);
    }
    let row = await journal.get(id);
    if (row?.state === 'acknowledged' && row.acknowledgement?.status === 'committed' && !snapshotPaused()) {
      await catchUp(); row = await journal.get(id);
    }
    context();
    return { queued: true as const, provisional: false as const, operationId: id,
      confirmed: row?.state === 'applied' && row.acknowledgement?.status === 'committed' && appliedRevision >= row.acknowledgement.revision
        && !recovering && !needsCheckpoint && !snapshotPaused(),
      serverCommitted: row?.acknowledgement?.status === 'committed' || Boolean(row?.privacyReceipt),
      noop: row?.acknowledgement?.noop === true,
      ...(row?.state === 'conflict' ? { conflict: true as const } : {}) };
  };
  const retainProfileCheckIn = (input: { profileId: string; precondition: ProfileCheckInCommand['precondition']; operationId?: string },
    replacement?: { operationId: string; receipt: ManagementCommandAcknowledgement }) => {
    const id = input.operationId ?? operationId();
    const command: ProfileCheckInCommand = { protocol: managementCommandProtocol, accountKey: journal.binding.accountKey,
      operationId: id, type: 'profile.checkIn', profileId: input.profileId, precondition: structuredClone(input.precondition) };
    return retainOnlineCommand(command, { operationId: id, type: 'profile.checkIn', profileId: input.profileId }, replacement);
  };
  const recordingMarker = (command: CanonicalCommand): RecordingProjectionInput | MovementProjectionInput => command.type === 'player.seat'
    ? { operationId: command.operationId, type: command.type, profileId: command.profileId, tableId: command.tableId }
    : { operationId: command.operationId, type: command.type, playerSessionId: command.playerSessionId };
  const captureRecording = (command: CanonicalCommand) => {
    context(true); const captured = structuredClone(command);
    if (!validateManagementCommand(captured) || captured.accountKey !== journal.binding.accountKey) {
      throw new ManagementCommandError('COMMAND_INVALID', 'This immutable recording intent is invalid.');
    }
    return captured;
  };
  const submitRecordingCommand = async (command: CanonicalCommand): Promise<RecordingCommandResult> => {
    const captured = captureRecording(command);
    await prepareOnlineAdmission(captured.type);
    return retainOnlineCommand(captured, recordingMarker(captured));
  };
  const submitProfileCheckIn = async (input: { profileId: string; precondition: ProfileCheckInCommand['precondition']; operationId?: string }) => {
    await prepareOnlineAdmission('profile.checkIn'); return retainProfileCheckIn(input);
  };
  const terminalFence = async (row: DurableManagementCommand) => {
    let raw: unknown;
    try { raw = await options.transport.cancel(row.command); }
    catch { throw new ManagementCommandError('COMMAND_RESOLUTION_UNCONFIRMED', 'The original server outcome could not be confirmed. Its review intent remains protected.'); }
    if (await privacyReceipt(row, raw)) throw new ManagementCommandError('COMMAND_ALREADY_COMMITTED', 'The original operation committed and requires canonical review before replacement.');
    const receipt = decodeCommandAcknowledgement(raw, row.command);
    if (!receipt) {
      if (commandRecord(raw) && [401, 403].includes(Number(raw.httpStatus))) {
        authRequired = true; await status(); throw new ManagementCommandError('COMMAND_AUTH_REQUIRED', 'Sign in to the original account before replacing its retained review intent.');
      }
      throw new ManagementCommandError('COMMAND_RESOLUTION_UNCONFIRMED', 'A matching server conflict or cancellation receipt is required. The original review intent remains protected.');
    }
    if (receipt.status === 'committed') {
      await recordAcknowledgement(row, receipt);
      throw new ManagementCommandError('COMMAND_ALREADY_COMMITTED', 'Reconcile the original committed operation before replacing it.');
    }
    return receipt;
  };

  return {
    journal,
    async initialize() {
      initialized = false;
      context();
      const state = await journal.state();
      observeQueue(state);
      let restoredCanonical: ManagementProjectionUpdate['canonical'] = [];
      try {
        if (context().baselineRevision < state.cursor && context().baselineRevision > 0) {
          const preserved = await journal.canonicalChangesSince(context().baselineRevision);
          if (preserved) { appliedRevision = state.cursor; restoredCanonical = preserved.flatMap((event) => event.delta ? [{ revision: event.revision, operationId: event.operationId, delta: event.delta }] : []); }
          else await recover();
        } else if (context().baselineRevision < 1) await recover();
        else if (context().baselineRevision > state.cursor) await acceptCheckpoint(context().baselineRevision);
        else appliedRevision = state.cursor;
      } catch (error) {
        lastError = 'Protected pending work is retained. Reconnect to recover its matching venue checkpoint.';
        await status(); throw error;
      }
      for (const row of await journal.operations()) if (row.state === 'sending') await localWrite(journal.update(row.command.operationId, (current) => ({ ...current, state: 'retry', nextAttemptAt: 0 })));
      observeQueue(await journal.state());
      await projection(restoredCanonical);
      initialized = true;
      if (context().authenticated) await catchUp();
      await schedule();
    },
    async enqueueArrival(input: { interestId: string; precondition: ArrivalPrecondition; before?: ArrivalBeforeProjection; optimisticAt?: string; operationId?: string }) {
      context(true);
      if (!initialized || recovering) throw new ManagementCommandError('COMMAND_NOT_READY', 'Recover this venue before accepting another arrival.');
      if (!['Interested', 'Confirmed Coming'].includes(input.precondition.status)) throw new ManagementCommandError('COMMAND_OFFLINE_UNSAFE', 'Only an interested or confirmed player can be provisionally marked arrived.');
      const timestamp = input.optimisticAt ?? new Date(now()).toISOString();
      if (!commandTimestamp(timestamp)) throw new ManagementCommandError('COMMAND_INVALID', 'The provisional arrival timestamp is invalid.');
      const id = input.operationId ?? operationId();
      const command: WaitlistArrivalCommand = { protocol: managementCommandProtocol, accountKey: journal.binding.accountKey,
        operationId: id, type: 'waitlist.arrive', interestId: input.interestId, precondition: { ...input.precondition } };
      const row = await localWrite(journal.enqueue(command, { operationId: id, interestId: input.interestId,
        before: input.before ?? { status: input.precondition.status, timestamp: input.precondition.timestamp },
        delta: { type: 'waitlist.arrive', interestId: input.interestId, gameId: input.precondition.gameId,
          ...(input.precondition.profileId === undefined ? {} : { profileId: input.precondition.profileId }),
          status: 'Arrived', arrivedAt: timestamp, timestamp, manualEdits: { status: timestamp } } }).then(async (accepted) => {
            observeQueue(await journal.state()); return accepted;
          }));
      await projection();
      if (options.autoReplay !== false) void replay();
      return { queued: true as const, provisional: true as const, operationId: row.command.operationId };
    },
    replay,
    submitProfileCheckIn,
    submitRecordingCommand,
    catchUp,
    flushLocalWrites,
    acceptCheckpoint,
    refreshPublication,
    async exportProtected(passphrase: string) { context(); await flushLocalWrites(); return journal.exportProtected(passphrase); },
    async importProtected(serialized: string, passphrase: string) {
      context();
      const result = await localWrite(journal.importProtected(serialized, passphrase).then(async (accepted) => {
        observeQueue(await journal.state()); return accepted;
      }));
      caughtUp = false; needsCheckpoint = true;
      try { await recover(); }
      catch { lastError = 'Recovery was preserved locally. Reconnect and verify its operation receipts before replay.'; await status(); }
      if (options.autoReplay !== false) void replay();
      return result;
    },
    getSnapshotAdmission: () => ({ ready: !disposed && initialized && !recovering && caughtUp && appliedRevision >= highestKnownRevision && matchesContext() && !authRequired && !pausedReason,
      pending: queuedCount > 0 || writes.size > 0 || active.size > 0, revision: appliedRevision }),
    async resumeAfterSignIn() {
      context(); if (!options.getContext().authenticated) throw new ManagementCommandError('COMMAND_AUTH_REQUIRED', 'Sign in before resuming commands.');
      authRequired = false; pausedReason = undefined;
      feedRetryAt = 0; feedAttempts = 0;
      for (const row of await journal.operations()) if (row.state === 'auth-paused') await localWrite(journal.update(row.command.operationId, (current) => ({ ...current, state: 'retry', nextAttemptAt: 0 })));
      await replay();
    },
    async resume() {
      if (pausedReason === 'snapshot') throw new ManagementCommandError('COMMAND_SNAPSHOT_PENDING', 'Wait for the room save to finish before resuming arrival sending.');
      context(true); pausedReason = undefined;
      await replay();
    },
    async lookup(id: string) {
      context(true); const row = await journal.get(id); if (!row) throw new ManagementCommandError('COMMAND_NOT_FOUND', 'The retained operation was not found.');
      const raw = await options.transport.lookup(id);
      if (!(await privacyReceipt(row, raw))) {
        if (commandRecord(raw) && raw.ok === true) await recordAcknowledgement(row, raw);
        else await failure(row, raw);
      }
    },
    async cancel(id: string) {
      context(true); const row = await journal.get(id); if (!row) throw new ManagementCommandError('COMMAND_NOT_FOUND', 'The retained operation was not found.');
      await localWrite(journal.update(id, (current) => ({ ...current, state: 'cancel-requested', nextAttemptAt: 0 })));
      const raw = await options.transport.cancel(row.command);
      if (await privacyReceipt(row, raw)) return;
      const acknowledgement = decodeCommandAcknowledgement(raw, row.command);
      if (!acknowledgement) { await failure(row, raw); return; }
      await recordAcknowledgement(row, acknowledgement);
      if (acknowledgement.status !== 'committed') {
        await localWrite(journal.settle(id, 'cancelled'));
        await projection([], resetFor(row));
      }
    },
    async retryConflict(id: string, latest: { precondition: ArrivalPrecondition; before?: ArrivalBeforeProjection }) {
      context(true); const row = await journal.get(id);
      if (!row || row.state !== 'conflict' || row.command.type !== 'waitlist.arrive') throw new ManagementCommandError('COMMAND_RESOLUTION_REQUIRED', 'Resolve the retained arrival conflict before creating replacement intent.');
      if (!['Interested', 'Confirmed Coming'].includes(latest.precondition.status)) throw new ManagementCommandError('COMMAND_OFFLINE_UNSAFE', 'Only an interested or confirmed player can be provisionally marked arrived.');
      const timestamp = new Date(now()).toISOString(); const replacementId = operationId();
      const command: WaitlistArrivalCommand = { protocol: managementCommandProtocol, accountKey: journal.binding.accountKey,
        operationId: replacementId, type: 'waitlist.arrive', interestId: row.command.interestId, precondition: { ...latest.precondition } };
      const receipt = await terminalFence(row);
      context(true);
      const retained = await localWrite(journal.replaceConflict(id, command, { operationId: replacementId, interestId: command.interestId,
        before: latest.before ?? { status: latest.precondition.status, timestamp: latest.precondition.timestamp }, delta: {
          type: 'waitlist.arrive', interestId: command.interestId, gameId: command.precondition.gameId,
          ...(command.precondition.profileId === undefined ? {} : { profileId: command.precondition.profileId }),
          status: 'Arrived', arrivedAt: timestamp, timestamp, manualEdits: { status: timestamp }
        } }, receipt).then(async (accepted) => { observeQueue(await journal.state()); return accepted; }));
      await projection(); if (options.autoReplay !== false) void replay();
      return { queued: true as const, provisional: true as const, operationId: retained.command.operationId };
    },
    async retryProfileCheckIn(id: string, latest: ProfileCheckInCommand['precondition']) {
      context(true); const row = await journal.get(id);
      if (!row || row.state !== 'conflict' || row.command.type !== 'profile.checkIn') throw new ManagementCommandError('COMMAND_RESOLUTION_REQUIRED', 'Review the retained profile check-in before creating replacement intent.');
      await prepareOnlineAdmission('profile.checkIn');
      const receipt = await terminalFence(row);
      return retainProfileCheckIn({ profileId: row.command.profileId, precondition: latest }, { operationId: id, receipt });
    },
    async retryRecordingCommand(id: string, latest: CanonicalCommand): Promise<RecordingCommandResult> {
      const captured = captureRecording(latest); const row = await journal.get(id);
      if (!row || row.state !== 'conflict' || !sameCommandTarget(row.command, captured) || captured.operationId === id) {
        throw new ManagementCommandError('COMMAND_RESOLUTION_REQUIRED', 'Review the original recording intent before creating a distinct replacement.');
      }
      await prepareOnlineAdmission(captured.type);
      const receipt = await terminalFence(row);
      return retainOnlineCommand(captured, recordingMarker(captured), { operationId: id, receipt });
    },
    pause(reason: 'operator' | 'snapshot' = 'operator') {
      if (pausedReason === 'snapshot' && reason === 'operator') return;
      pausedReason = reason; if (reason === 'snapshot') checkpointGeneration += 1;
      if (timer) clearTimeout(timer); void status().catch(() => undefined);
    },
    dispose() { disposed = true; if (timer) clearTimeout(timer); }
  };
}

export type ManagementCommandController = Awaited<ReturnType<typeof createManagementCommandController>>;
