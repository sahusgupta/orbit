import { getAccountKeyFromState, safeAccountKeyPart } from '../../../domain/licensing';
import { parsePersistedAppState } from '../../../domain/state';
import { managementCommandProtocol, maximumManagementCommandBytes, managementCommandTypes, isCanonicalCommandType,
  type ManagementCommand, type ManagementCommandContext, type ManagementCommandTransport, type CanonicalCommand,
  type CanonicalCommandType, type RecordingCommandType, type MovementCommandType, type RecordingCommandResult, type RecordingConfirmation } from '../../../domain/managementCommands';
import type { AppState, PersistedStateRecord } from '../../../domain/types';
import { loadDesktopManagementStateForAccount, getManagementDurablePendingAdmission } from '../managementPersistence';
import { downloadCheckpoint, parseCheckpointCapabilities } from '../checkpointTransport';
import { adoptCanonicalManagementState } from '../../../application/management/sync/useManagementPlayerUpdateSync';
import { projectManagementCommands } from '../../../application/management/sync/commandProjection';
import { createBrowserCommandTransport, readBoundedJsonResponse } from './browserCommandTransport';
import { createManagementCommandController, type ManagementCommandController, type ManagementCommandStatus } from './controller';
import { createManagementCommandJournal } from './journal';
import { commandRecord, ManagementCommandError } from './protocol';
import { createIndexedDbCommandBackend, maximumPendingCommands } from './storage';
import { createCommandDiagnostics } from './diagnostics';
import packageJson from '../../../../package.json';
import { buildProfileCheckInIntent } from '../../../application/management/profileCheckInIntent';
import { runProfileCheckInAction, type ProfileCheckInActions } from '../../../application/management/sync/profileCheckInAction';
import { recognizedCommandTypes, commandTypeEnabled } from './commandCapabilities';
import { createRecordingCanonicalBasis, advanceRecordingCanonicalBasis, buildSeatProfileIntent, buildTimePurchaseIntent, buildBuyInIntent,
  type RecordingCanonicalBasis, type SeatProfileInput, type PurchaseTimeInput, type RecordBuyInInput } from '../../../application/management/recordingIntents';
import { createRecordingOutcomeObserver } from './recordingOutcomes';
import { runRecordingAction, type RecordingSubmission, type RecordingActionObservation } from '../../../application/management/sync/recordingAction';
import { createMovementCanonicalBasis, advanceMovementCanonicalBasis, buildMovePlayerSessionIntent, buildCorrectPlayerSeatIntent,
  type MovementCanonicalBasis, type MovePlayerSessionInput, type CorrectPlayerSeatInput } from '../../../application/management/movementIntents';

export type ManagementCommandSessionStatus = {
  mode: 'disabled' | 'loading' | 'active' | 'unavailable';
  pendingInterestIds: Set<string>;
  pendingProfileIds: Set<string>;
  profileCheckInEnabled: boolean;
  profileCheckInRouted: boolean;
  status?: ManagementCommandStatus;
  retainedCount: number;
  error?: string;
  label?: string;
  warning?: boolean;
  recordingTypes?: Partial<Record<RecordingCommandType, { routed: boolean; enabled: boolean }>>;
  movementTypes?: Partial<Record<MovementCommandType, { routed: boolean; enabled: boolean }>>;
  pendingPlayerSessionIds?: Set<string>;
};
export type CommandSessionOptions = {
  getState: () => AppState;
  authenticated: () => boolean;
  isLive: () => boolean;
  snapshotPending: () => boolean;
  onState: (state: AppState) => void;
  onStatus: (status: ManagementCommandSessionStatus) => void;
  onArrivalConfirmed?: (interestId: string) => void | Promise<void>;
  onRecordingConfirmed?: (event: RecordingConfirmation) => void | Promise<void>;
};

export const commandPrincipal = (state: AppState) => `${state.settings.pilotAccess?.licenseId ?? ''}\u0000${state.settings.accountLogin?.username.trim().toLowerCase() ?? ''}`;
export const commandStableIdentity = (state: AppState) => Boolean(state.settings.pilotAccess?.licenseId
  && state.settings.accountLogin?.username && getAccountKeyFromState(state) !== safeAccountKeyPart(state.settings.pilotAccess.authorizationCode));

/** One screen's canonical cursor. It never advances another window's snapshot revision. */
export async function createManagementCommandSession(options: CommandSessionOptions) {
  const original = options.getState();
  const accountKey = getAccountKeyFromState(original);
  const principalId = commandPrincipal(original);
  let canonical = original;
  let revision = 0;
  let controller: ManagementCommandController | undefined;
  let controllerInitialized = false;
  let disposed = false;
  let snapshotInFlight = false;
  let snapshotRecoveryRequired = false;
  let snapshotEpoch: symbol | undefined;
  let snapshotRecovery: { epoch: symbol; promise: Promise<void> } | undefined;
  let checkpointGeneration = 0;
  const snapshotBlocked = () => snapshotInFlight || snapshotRecoveryRequired || options.snapshotPending();
  let initializing = false;
  let commandSupport: 'enabled' | 'disabled' | 'unknown' = 'unknown';
  let profileCapability: 'enabled' | 'disabled' | 'unknown' = 'unknown';
  let knownProfileCommands = false;
  let knownCommandHistory = false;
  let recognizedTypes: readonly ManagementCommand['type'][] = ['waitlist.arrive'];
  const recordingKnowledge = new Set<CanonicalCommandType>();
  const recordingCapability = new Map<CanonicalCommandType, 'enabled' | 'disabled' | 'unknown'>();
  let recordingBasis: RecordingCanonicalBasis | undefined;
  let movementBasis: MovementCanonicalBasis | undefined;
  let recordingBasisRevision = 0;
  const recordingAdmissions = new Set<string>();
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let view: ManagementCommandSessionStatus = { mode: 'loading', pendingInterestIds: new Set(), pendingProfileIds: new Set(), profileCheckInEnabled: false, profileCheckInRouted: true, retainedCount: 0 };
  const live = () => !disposed && options.isLive() && options.authenticated()
    && getAccountKeyFromState(options.getState()) === accountKey && commandPrincipal(options.getState()) === principalId;
  const publish = (patch: Partial<ManagementCommandSessionStatus>) => {
    view = { ...view, ...patch };
    view.profileCheckInRouted = knownProfileCommands || profileCapability !== 'disabled';
    const recordingView = (type: CanonicalCommandType) => ({ routed: recordingKnowledge.has(type) || recordingCapability.get(type) !== 'disabled',
      enabled: recordingCapability.get(type) === 'enabled' });
    view.recordingTypes = { 'player.seat': recordingView('player.seat'), 'session.time.purchase': recordingView('session.time.purchase'), 'session.buyIn': recordingView('session.buyIn') };
    view.movementTypes = { 'session.move': recordingView('session.move'), 'session.seat.correct': recordingView('session.seat.correct') };
    const status = view.status;
    const noun = status?.operations.some((row) => row.profileId !== undefined || row.playerSessionId !== undefined) ? 'update' : 'arrival';
    view.warning = Boolean(view.error || status?.authRequired || status?.conflicts.length || status?.capacityWarning || (status?.oldestPendingAgeMs ?? 0) >= 24 * 60 * 60_000);
    view.label = status?.authRequired ? 'Pending work · sign in required'
      : status?.pausedReason === 'operator' ? 'Sending paused'
      : status?.pausedReason === 'snapshot' ? 'Confirming room save'
      : status?.conflicts.length ? `${status.conflicts.length} ${noun}${status.conflicts.length === 1 ? '' : 's'} need review`
      : status?.capacityWarning ? 'Pending storage almost full'
      : commandSupport === 'disabled' && knownCommandHistory ? 'Sending paused'
      : status?.pendingCount ? `${status.pendingCount} ${noun}${status.pendingCount === 1 ? '' : 's'} pending`
      : status?.publicationDelayed ? 'Server saved · player updates delayed'
      : view.mode !== 'active' || !status?.ready ? 'Recovering room updates' : 'Room updates confirmed';
    if (live()) options.onStatus(view);
  };
  const requireLive = () => { if (!live()) throw new ManagementCommandError('COMMAND_PRINCIPAL_MISMATCH', 'Sign in to the original venue to recover its retained work.'); };
  const getContext = (): ManagementCommandContext => ({ accountKey: getAccountKeyFromState(options.getState()),
    principalId: commandPrincipal(options.getState()), authenticated: live(), baselineRevision: revision, stableIdentity: commandStableIdentity(options.getState()) });
  const backend = createIndexedDbCommandBackend();
  const heads = await backend.heads();
  publish({ retainedCount: heads.reduce((count, row) => count + row.head.pendingCount, 0) });
  requireLive();
  const journal = await createManagementCommandJournal({ context: getContext(), backend });
  const browser = createBrowserCommandTransport({ baseUrl: import.meta.env.VITE_ORBIT_LOCAL_API_URL || 'http://127.0.0.1:4629',
    getAccess: () => live() ? options.getState().settings.pilotAccess : undefined, getSupportedTypes: () => recognizedTypes });
  const desktop = window.tableManagerDesktop;
  const observeRecordingCapabilities = (value: unknown) => {
    const types = recognizedCommandTypes(value);
    if (types) recognizedTypes = types.length ? types : ['waitlist.arrive'];
    for (const type of managementCommandTypes.filter(isCanonicalCommandType)) {
      const enabled = commandTypeEnabled(value, type);
      recordingCapability.set(type, types === null ? 'unknown' : enabled ? 'enabled' : 'disabled');
      if (enabled) recordingKnowledge.add(type);
    }
    publish({});
  };
  const readCapabilities = async (): Promise<unknown> => {
    requireLive();
    const result: unknown = desktop?.getPersistenceCapabilities
      ? await desktop.getPersistenceCapabilities(options.getState().settings.pilotAccess, { supportedTypes: managementCommandTypes }) : await browser.capabilities(managementCommandTypes);
    requireLive(); observeRecordingCapabilities(result); return result;
  };
  const profileSupport = (capability: unknown) => commandRecord(capability) && capability.ok === true
    && commandRecord(capability.commands) && capability.commands.enabled === true
    && capability.commands.protocol === managementCommandProtocol && capability.commands.maximumCommandBytes === maximumManagementCommandBytes
    && commandRecord(capability.commands.types) && commandRecord(capability.commands.types['profile.checkIn'])
    && capability.commands.types['profile.checkIn'].enabled === true && capability.commands.types['profile.checkIn'].onlineOnly === true;
  const observeProfileCapability = (capability: unknown) => {
    const allowed = profileSupport(capability);
    profileCapability = commandRecord(capability) && capability.ok === true ? allowed ? 'enabled' : 'disabled' : 'unknown';
    knownProfileCommands ||= allowed;
    publish({ profileCheckInEnabled: allowed });
    return allowed;
  };
  const admitProfileCheckIn = async () => {
    try {
      const capability = await readCapabilities();
      const allowed = observeProfileCapability(capability);
      return { allowed, ...(commandRecord(capability) && typeof capability.retryAfterMs === 'number' ? { retryAfterMs: capability.retryAfterMs } : {}) };
    } catch { observeProfileCapability(undefined); return { allowed: false }; }
  };
  const admitRecordingCommand = async (type: CanonicalCommandType) => {
    try {
      const capability = await readCapabilities();
      return { allowed: commandTypeEnabled(capability, type),
        ...(commandRecord(capability) && typeof capability.retryAfterMs === 'number' ? { retryAfterMs: capability.retryAfterMs } : {}) };
    } catch { observeRecordingCapabilities(undefined); return { allowed: false }; }
  };
  const diagnostics = await createCommandDiagnostics({ accountKey, clientVersion: packageJson.version, emit: (fields) => {
    if (!live()) return;
    if (desktop?.recordClientEvent) void desktop.recordClientEvent('management-command', 'sync', fields, 'floor').catch(() => undefined);
    else console.info('[management-command]', fields);
  } }).catch(() => undefined);
  const sourceTransport: ManagementCommandTransport = desktop?.executeManagementCommand && desktop.loadManagementChanges && desktop.lookupManagementCommand && desktop.cancelManagementCommand
    ? { execute: (command) => { requireLive(); return desktop.executeManagementCommand!({ access: options.getState().settings.pilotAccess!, command }); },
        changes: (afterRevision, limit) => { requireLive(); return desktop.loadManagementChanges!({ access: options.getState().settings.pilotAccess!, afterRevision, limit, supportedTypes: recognizedTypes }); },
        lookup: (operationId) => { requireLive(); return desktop.lookupManagementCommand!({ access: options.getState().settings.pilotAccess!, operationId }); },
        cancel: (command) => { requireLive(); return desktop.cancelManagementCommand!({ access: options.getState().settings.pilotAccess!, command }); } }
    : browser.transport;
  // Retained commands remain inspectable while negotiation is offline or the
  // feature is disabled. Neither condition authorizes a new network execution.
  const transport: ManagementCommandTransport = { ...sourceTransport, execute: (command) => {
    requireLive();
    const execute = () => commandSupport === 'enabled' ? sourceTransport.execute(command)
      : Promise.resolve({ ok: false, httpStatus: 503, code: 'COMMAND_CAPABILITY_UNAVAILABLE', retryAfterMs: 5000 });
    return diagnostics ? diagnostics.request('execute', command.operationId, new TextEncoder().encode(JSON.stringify(command)).length, execute) : execute();
  }, lookup: (operationId) => {
    requireLive(); const lookup = () => sourceTransport.lookup(operationId);
    return diagnostics ? diagnostics.request('lookup', operationId, 0, lookup) : lookup();
  }, cancel: (command) => {
    requireLive(); const cancel = () => sourceTransport.cancel(command);
    return diagnostics ? diagnostics.request('cancel', command.operationId, new TextEncoder().encode(JSON.stringify(command)).length, cancel) : cancel();
  } };

  const loadCheckpoint = async (authoritativeOnly = false) => {
    requireLive();
    if (options.snapshotPending() || getManagementDurablePendingAdmission(accountKey).pending) throw new ManagementCommandError('COMMAND_SNAPSHOT_PENDING', 'The retained room save must finish before command recovery.');
    const readGeneration = checkpointGeneration;
    const source = options.getState();
    let record: PersistedStateRecord | null | undefined;
    if (desktop) record = await loadDesktopManagementStateForAccount(options.getState().settings.pilotAccess!);
    else {
      const cap = parseCheckpointCapabilities(await browser.capabilities(managementCommandTypes));
      if (!cap) throw new Error('The compatible room checkpoint is unavailable. Pending work is retained.');
      const downloaded = await downloadCheckpoint(accountKey, cap, (path) => browserRead(path));
      const parsed = downloaded && parsePersistedAppState(JSON.stringify(downloaded.state));
      if (downloaded && parsed) record = { schemaVersion: 5, savedAt: '', state: parsed, accountKey, revision: downloaded.revision, authoritative: true };
    }
    requireLive();
    if (readGeneration !== checkpointGeneration || source !== options.getState() || options.snapshotPending()) {
      throw new ManagementCommandError('COMMAND_CHECKPOINT_SUPERSEDED', 'Room state changed during recovery. Retain the current state and recover again.');
    }
    if (!record?.state || record.accountKey !== accountKey || record.pending || !Number.isSafeInteger(record.revision) || Number(record.revision) < 1) {
      throw new Error('A verified room checkpoint is required. Existing pending work remains protected.');
    }
    if (authoritativeOnly && record.authoritative !== true) throw new ManagementCommandError('COMMAND_RECORDING_CONTEXT', 'Reconnect to recover raw server recording observations before accepting a financial update.');
    if (Number(record.revision) < revision) throw new ManagementCommandError('COMMAND_CHECKPOINT_INVALID', 'Recovery cannot accept an outdated checkpoint.');
    const next = adoptCanonicalManagementState(options.getState(), record.state);
    recordingBasis = undefined;
    movementBasis = undefined;
    if (record.authoritative === true) {
      try { recordingBasis = createRecordingCanonicalBasis(record.state); } catch { /* A malformed/legacy basis cannot authorize new financial observations. */ }
      try { movementBasis = createMovementCanonicalBasis(record.state); } catch { /* No normalized cache can establish raw movement observations. */ }
    }
    recordingBasisRevision = Number(record.revision);
    canonical = next; revision = Number(record.revision); checkpointGeneration += 1;
    options.onState(next);
    return { revision };
  };
  // Checkpoint chunks have a different bounded envelope from command responses.
  const browserRead = async (path: string): Promise<unknown> => {
    requireLive();
    const response = await fetch(`${(import.meta.env.VITE_ORBIT_LOCAL_API_URL || 'http://127.0.0.1:4629').replace(/\/$/, '')}${path}`, {
      headers: { 'x-orbit-api-key': options.getState().settings.pilotAccess?.authorizationCode || '',
        'x-orbit-management-protocol': managementCommandProtocol }, signal: AbortSignal.timeout(30_000)
    });
    return readBoundedJsonResponse(response, 400_000);
  };
  const recordingOutcomes = createRecordingOutcomeObserver({ isLive: live, revision: () => revision,
    snapshotPending: snapshotBlocked, getOperation: journal.get,
    onConfirmed: options.onRecordingConfirmed });
  const record = async <TBasis>(type: CanonicalCommandType, entityKey: string, getBasis: () => TBasis | undefined,
    build: (basis: TBasis, id: string) => CanonicalCommand, requestedId?: string): Promise<RecordingCommandResult> => {
    requireLive();
    if (recordingAdmissions.has(entityKey)) throw new ManagementCommandError('COMMAND_ENTITY_PENDING', 'This player already has a recording request being accepted. Retain the original request.');
    if (recordingAdmissions.size >= maximumPendingCommands) throw new ManagementCommandError('COMMAND_QUEUE_CAPACITY', 'Finish current recording admissions before accepting another update.');
    recordingAdmissions.add(entityKey);
    try {
    if (snapshotBlocked() || view.mode !== 'active' || !controller) throw new ManagementCommandError('COMMAND_NOT_READY', 'Recover current room updates before accepting this recording.');
    const observedBasis = getBasis();
    if (!observedBasis) {
      if (!commandTypeEnabled(await readCapabilities(), type)) throw new ManagementCommandError('COMMAND_ONLINE_REQUIRED', 'This recording requires current online support. No update was accepted.');
      await loadCheckpoint(true); await controller.acceptCheckpoint(revision);
      throw new ManagementCommandError('COMMAND_RECORDING_REVIEW', 'Canonical recording data was reloaded. Review the current values and try again; no update was accepted.');
    }
    // Capture price, optional timer fields, lifecycle and requested values BEFORE
    // any asynchronous admission/catch-up; a changed observation must conflict.
    const command = build(observedBasis, requestedId ?? crypto.randomUUID());
    const finish = await recordingOutcomes.registerOwn(command); const started = Date.now();
    try {
      const accepted = await controller.submitRecordingCommand(command);
      requireLive(); diagnostics?.local(started, true);
      await recordingOutcomes.inspect(); const completed = recordingOutcomes.consume(command.operationId);
      return completed?.confirmed ? { ...accepted, confirmed: true, serverCommitted: true } : accepted;
    } catch (error) { if (live()) diagnostics?.local(started, false, error); throw error; }
    finally { finish(); }
    } finally { recordingAdmissions.delete(entityKey); }
  };
  const recoverSnapshot = () => {
    const epoch = snapshotEpoch;
    if (!epoch) return Promise.resolve();
    if (snapshotRecovery?.epoch === epoch) return snapshotRecovery.promise;
    const recovery = (async () => {
      // A labelled cache can bootstrap retained offline commands, but it cannot
      // confirm a just-finished room save or roll its visible state backwards.
      await loadCheckpoint(true);
      if (!live() || snapshotEpoch !== epoch) return;
      snapshotInFlight = false;
      if (controller) {
        await controller.acceptCheckpoint(revision);
        if (!live() || snapshotEpoch !== epoch) return;
        await controller.resumeAfterSignIn();
      }
      if (!live() || snapshotEpoch !== epoch) return;
      snapshotRecoveryRequired = false;
      snapshotEpoch = undefined;
      publish({ mode: controller ? 'active' : 'disabled', error: undefined });
    })();
    const tracked = { epoch, promise: recovery };
    snapshotRecovery = tracked;
    void recovery.finally(() => { if (snapshotRecovery === tracked) snapshotRecovery = undefined; }).catch(() => undefined);
    return recovery;
  };
  const initialize = async () => {
    if (initializing || disposed) return;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = undefined; }
    initializing = true;
    let recoveringSnapshot = false;
    let recoveringEpoch: symbol | undefined;
    try {
      requireLive();
      if (options.snapshotPending() || (snapshotInFlight && !snapshotRecoveryRequired)) {
        retryTimer = setTimeout(() => { void initialize(); }, 5000); return;
      }
      if (snapshotRecoveryRequired) {
        recoveringSnapshot = true;
        recoveringEpoch = snapshotEpoch;
        await recoverSnapshot();
        retryTimer = setTimeout(() => { void initialize(); }, 5000); return;
      }
      let cap: unknown;
      try { cap = await readCapabilities(); }
      catch { cap = undefined; }
      requireLive();
      observeRecordingCapabilities(cap);
      const enabled = commandRecord(cap) && cap.ok === true && commandRecord(cap.commands)
        && cap.commands.enabled === true && cap.commands.protocol === managementCommandProtocol
        && cap.commands.maximumCommandBytes === maximumManagementCommandBytes;
      const retained = await journal.state();
      knownProfileCommands ||= retained.knownCommandTypes.includes('profile.checkIn');
      for (const type of retained.knownCommandTypes) if (isCanonicalCommandType(type)) recordingKnowledge.add(type);
      commandSupport = enabled ? 'enabled' : commandRecord(cap) && cap.ok === true ? 'disabled' : 'unknown';
      observeProfileCapability(cap);
      knownCommandHistory = knownCommandHistory || retained.cursor > 0 || retained.pendingCount > 0;
      if (commandSupport !== 'enabled' && !knownCommandHistory && !controller) {
        if (revision < 1) {
          try { await loadCheckpoint(); } catch { /* Revision zero is a safe create-only CAS, never proof of an existing room. */ }
        }
        publish({ mode: commandSupport === 'disabled' ? 'disabled' : 'unavailable',
          error: commandSupport === 'disabled' ? undefined : 'Compatible command support could not be confirmed. Reconnect to recover this room.' });
        retryTimer = setTimeout(() => { void initialize(); }, 5000); return;
      }
      if (!controllerInitialized) publish({ mode: 'loading', error: undefined });
      // Desktop reads may provide a labelled offline checkpoint with its exact
      // cursor. The journal can then prove and replay its bounded later deltas.
      // Browser sessions without a matching baseline retain a recovery panel.
      if (!controller) {
        try { await loadCheckpoint(); } catch { /* Controller retains the queue and requires a matching baseline. */ }
      }
      controller ??= await createManagementCommandController({ journal, getContext, transport,
        admitProfileCheckIn, admitRecordingCommand, admitMovementCommand: admitRecordingCommand, supportedTypes: () => recognizedTypes,
        recoverCheckpoint: loadCheckpoint,
        onProjection: async (update) => {
          requireLive();
          if (snapshotInFlight) throw new ManagementCommandError('COMMAND_SNAPSHOT_PENDING', 'The room save is being confirmed.');
          const result = projectManagementCommands({ state: canonical, revision }, update);
          for (const event of update.canonical) {
            if (event.revision <= recordingBasisRevision) continue;
            if (event.revision !== recordingBasisRevision + 1) { recordingBasis = undefined; movementBasis = undefined; continue; }
            if (recordingBasis) try { recordingBasis = advanceRecordingCanonicalBasis(recordingBasis, event.delta); } catch { recordingBasis = undefined; }
            if (movementBasis) try { movementBasis = advanceMovementCanonicalBasis(movementBasis, event.delta); } catch { movementBasis = undefined; }
            recordingBasisRevision = event.revision;
          }
          canonical = result.canonical; revision = result.revision;
          const current = options.getState();
          options.onState({ ...result.visible, settings: { ...result.visible.settings,
            pilotAccess: current.settings.pilotAccess, activeStaffId: current.settings.activeStaffId } });
          knownProfileCommands ||= update.canonical.some((event) => event.delta.type === 'profile.checkIn');
          for (const event of update.canonical) if (isCanonicalCommandType(event.delta.type)) recordingKnowledge.add(event.delta.type);
          publish({ pendingInterestIds: result.pendingInterestIds, pendingProfileIds: result.pendingProfileIds });
          await recordingOutcomes.inspectBeforeCompaction();
        },
        onStatus: (status) => { if (live()) {
          diagnostics?.status(status);
          knownProfileCommands ||= Boolean(status.knownCommandTypes?.includes('profile.checkIn'));
          for (const type of status.knownCommandTypes ?? []) if (isCanonicalCommandType(type)) recordingKnowledge.add(type);
          publish({ mode: 'active', status,
            error: commandSupport === 'disabled' ? 'Protected updates are retained. Command execution is paused for this venue.'
            : status.error, retainedCount: status.pendingCount,
            pendingProfileIds: new Set(status.operations.flatMap((row) => row.profileId ? [row.profileId] : [])),
            pendingPlayerSessionIds: new Set(status.operations.flatMap((row) => row.playerSessionId ? [row.playerSessionId] : [])) });
          void recordingOutcomes.inspect();
        } }
      });
      if (!controllerInitialized) { await controller.initialize(); controllerInitialized = true; }
      requireLive();
      publish({ mode: 'active', error: commandSupport === 'disabled' ? 'Protected updates are retained. Command execution is paused for this venue.' : view.status?.error });
      retryTimer = setTimeout(() => { void initialize(); }, 5000);
    } catch (error) {
      if (live()) {
        if (!recoveringSnapshot || (snapshotEpoch === recoveringEpoch && snapshotRecoveryRequired)) publish({ mode: 'unavailable', error: error instanceof Error ? error.message : 'Pending work is retained until room recovery completes.' });
        retryTimer = setTimeout(() => { void initialize(); }, 5000);
      }
    } finally { initializing = false; }
  };
  const session = {
    initialize,
    isCurrent: live,
    getView: () => view,
    getSnapshotContext() {
      requireLive();
      if (view.mode === 'disabled') {
        if (snapshotBlocked()) throw new Error('The previous room save must finish before accepting another change.');
        snapshotInFlight = true; snapshotEpoch = Symbol('room-snapshot'); checkpointGeneration += 1;
        return { expectedRevision: revision };
      }
      const admission = controller?.getSnapshotAdmission();
      if (!live() || view.mode !== 'active' || snapshotBlocked() || !admission?.ready || admission.pending) {
        throw new Error('Confirm or resolve pending arrivals and recover current room updates before accepting this action.');
      }
      snapshotInFlight = true; snapshotEpoch = Symbol('room-snapshot'); checkpointGeneration += 1; controller?.pause('snapshot'); publish({ mode: 'loading' });
      return { expectedRevision: admission.revision };
    },
    async snapshotFinished(pending: boolean) {
      if (!snapshotInFlight || !live() || pending) return;
      const epoch = snapshotEpoch;
      snapshotRecoveryRequired = true;
      try {
        await recoverSnapshot();
      }
      catch (error) {
        if (live() && snapshotEpoch === epoch && snapshotRecoveryRequired) publish({ mode: 'unavailable', error: error instanceof Error ? error.message : 'Room recovery is delayed.' });
      }
    },
    async acceptCheckpoint(state: AppState, checkpointRevision?: number) {
      requireLive();
      if (!Number.isSafeInteger(checkpointRevision) || Number(checkpointRevision) < revision) {
        throw new ManagementCommandError('COMMAND_CHECKPOINT_INVALID', 'Recovery cannot accept an outdated or unverified checkpoint.');
      }
      canonical = state; revision = Number(checkpointRevision); checkpointGeneration += 1;
      const acceptedGeneration = checkpointGeneration;
      snapshotInFlight = false; snapshotRecoveryRequired = false; snapshotEpoch = undefined;
      // The sync hook supplies normalized renderer state. Neither raw financial
      // nor movement observations survive that boundary; reload and review them.
      recordingBasis = undefined; movementBasis = undefined; recordingBasisRevision = revision;
      if (controller) {
        await controller.acceptCheckpoint(revision);
        if (!live() || checkpointGeneration !== acceptedGeneration || snapshotEpoch !== undefined) return;
        await controller.resumeAfterSignIn();
        if (!live() || checkpointGeneration !== acceptedGeneration || snapshotEpoch !== undefined) return;
        publish({ mode: 'active' });
      }
      else if (commandSupport === 'disabled' && !knownCommandHistory) publish({ mode: 'disabled' });
    },
    async enqueueArrival(interestId: string) {
      requireLive();
      if (commandSupport === 'disabled' || (commandSupport !== 'enabled' && !knownCommandHistory)) {
        throw new Error('Compatible command support must be confirmed before accepting another arrival. Existing work is retained.');
      }
      if (snapshotBlocked() || view.mode !== 'active' || !controller) throw new Error('Recover current pending work before accepting another arrival.');
      const interest = options.getState().interests.find((row) => row.id === interestId);
      if (!interest || (interest.status !== 'Interested' && interest.status !== 'Confirmed Coming')) throw new Error('Only an interested or confirmed player can be marked arrived.');
      const started = Date.now();
      try {
        const accepted = await controller.enqueueArrival({ interestId, precondition: { status: interest.status, gameId: interest.gameId,
          profileId: interest.profileId, timestamp: interest.timestamp }, before: { status: interest.status, timestamp: interest.timestamp,
          arrivedAt: interest.arrivedAt, manualStatus: interest.manualEdits?.status } });
        if (live()) diagnostics?.local(started, true);
        if (options.onArrivalConfirmed) {
          const foreground = controller;
          // One foreground observation only. A later reconnect or background
          // replay never reopens an operational prompt for this old arrival.
          void foreground.replay().then(async () => {
            if (!live() || controller !== foreground || Date.now() - started > 10_000) return;
            const receipt = await foreground.journal.get(accepted.operationId);
            const admission = foreground.getSnapshotAdmission();
            if (live() && controller === foreground && Date.now() - started <= 10_000 && !snapshotBlocked()
              && admission.ready && !admission.pending && receipt?.state === 'applied'
              && receipt.acknowledgement?.status === 'committed' && !receipt.acknowledgement.noop) {
              await options.onArrivalConfirmed?.(interestId);
            }
          }).catch(() => undefined);
        }
        return accepted;
      } catch (error) { if (live()) diagnostics?.local(started, false, error); throw error; }
    },
    async checkInProfile(profileId: string) {
      requireLive();
      if (snapshotBlocked() || view.mode !== 'active' || !controller) throw new Error('Recover current room updates before checking in this profile.');
      const started = Date.now();
      const foregroundStarted = performance.now();
      await controller.catchUp(); requireLive();
      const intent = buildProfileCheckInIntent(canonical, profileId);
      try {
        const accepted = await controller.submitProfileCheckIn({ profileId, precondition: intent.precondition });
        requireLive(); diagnostics?.local(started, true);
        const admission = controller.getSnapshotAdmission();
        return { ...accepted, preferredGameId: intent.preferredGameId,
          foreground: accepted.confirmed && !accepted.noop && admission.ready && !admission.pending && !snapshotBlocked()
            && performance.now() - foregroundStarted <= 10_000 };
      } catch (error) { if (live()) diagnostics?.local(started, false, error); throw error; }
    },
    seatProfile: (input: SeatProfileInput) => record('player.seat', `profile:${input.profileId}`, () => recordingBasis, (basis, id) => buildSeatProfileIntent(basis, input, accountKey, id), input.operationId),
    purchaseTime: (input: PurchaseTimeInput) => record('session.time.purchase', `session:${input.playerSessionId}`, () => recordingBasis, (basis, id) => buildTimePurchaseIntent(basis, input, accountKey, id), input.operationId),
    recordBuyIn: (input: RecordBuyInInput) => record('session.buyIn', `session:${input.playerSessionId}`, () => recordingBasis, (basis, id) => buildBuyInIntent(basis, input, accountKey, id), input.operationId),
    movePlayerSession: (input: MovePlayerSessionInput) => record('session.move', `session:${input.playerSessionId}`, () => movementBasis, (basis, id) => buildMovePlayerSessionIntent(basis, input, accountKey, id), input.operationId),
    correctPlayerSeat: (input: CorrectPlayerSeatInput) => record('session.seat.correct', `session:${input.playerSessionId}`, () => movementBasis, (basis, id) => buildCorrectPlayerSeatIntent(basis, input, accountKey, id), input.operationId),
    waitForRecordingOutcome: recordingOutcomes.wait,
    requestRecordingAction: (submit: () => Promise<RecordingSubmission>, observation?: RecordingActionObservation) => runRecordingAction(session, submit, observation),
    getCanonicalState: () => canonical,
    getPreservationContext: () => {
      requireLive();
      if (revision < 1) throw new Error('Recover a verified canonical room before preserving this screen. Protected commands remain in their journal.');
      return { expectedRevision: revision };
    },
    async beforePreserve() {
      requireLive();
      if (revision < 1 || (!controller && view.mode !== 'disabled')) throw new Error('Complete pending-work recovery before restarting.');
      await controller?.flushLocalWrites();
    },
    getController: () => controller,
    canConfirmStartupState() {
      const admission = controller?.getSnapshotAdmission();
      return live() && view.status?.ready === true && admission?.ready === true && admission.revision > 0
        && !admission.pending && !snapshotBlocked()
        && !getManagementDurablePendingAdmission(accountKey).pending;
    },
    requestProfileCheckIn: (profileId: string, actions: ProfileCheckInActions): Promise<boolean> => runProfileCheckInAction(session, profileId, actions),
    dispose() { disposed = true; recordingOutcomes.dispose(); controller?.dispose(); if (retryTimer) clearTimeout(retryTimer); }
  };
  void initialize();
  return session;
}
export type ManagementCommandSession = Awaited<ReturnType<typeof createManagementCommandSession>>;
