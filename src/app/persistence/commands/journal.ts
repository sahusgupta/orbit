import {
  managementCommandProtocol, type ManagementChangeEvent, type ManagementCommand, type ManagementCommandDelta, type ManagementCommandProjection,
  type ManagementCommandAcknowledgement, type ManagementCommandContext, type ManagementPublicationObservation, managementCommandTypes
} from '../../../domain/managementCommands';
import { commandRecord, commandsOverlap, commandsShareSeatTable, sameCommandTarget, managementEventFromDelta, decodeManagementCommandDelta, decodeCommandAcknowledgement, decodePublicationObservation, deltaMatchesCommand,
  ManagementCommandError, projectionMatchesCommand, validManagementCommandProjection, validateManagementCommand, type ManagementCommandProjectionInput } from './protocol';
import { createIndexedDbCommandBackend, getCommandStorageTotals, maximumCanonicalCommandProofs, maximumCommandQueueBytes, maximumPendingCommands, validateCommandScopeHead,
  type CommandCipher, type CommandScopeHead, type CommandStoredRow, type ManagementCommandBackend } from './storage';

export type CommandQueueState = 'pending' | 'sending' | 'retry' | 'auth-paused' | 'acknowledged' | 'conflict' | 'cancel-requested' | 'cancelled' | 'applied' | 'verify-import';
export type DurableManagementCommand = {
  schemaVersion: 1;
  command: ManagementCommand;
  projection: ManagementCommandProjection;
  dependencies: string[];
  state: CommandQueueState;
  createdAt: string;
  attempts: number;
  nextAttemptAt: number;
  error?: string;
  acknowledgement?: ManagementCommandAcknowledgement;
  privacyReceipt?: { operationId: string; revision: number };
  importedAcknowledgement?: ManagementCommandAcknowledgement;
  importedPrivacyReceipt?: { operationId: string; revision: number };
  needsReceiptVerification?: boolean;
  replacementOf?: string;
};
type JournalMetadata = { schemaVersion: 1; accountKey: string; principalId: string; cursor: number; checkpointRevision: number; nextOrder: number;
  canonicalFloor: number; knownCommandTypes: Array<ManagementCommand['type']>; publication?: ManagementPublicationObservation };
type EntityProjection = { schemaVersion: 1; projection: ManagementCommandProjection; provisional: boolean; revision: number };
const unresolved = (row: DurableManagementCommand) => !['applied', 'cancelled'].includes(row.state);
const cipherBytes = (row: CommandCipher | undefined) => row ? row.ciphertext.byteLength + row.iv.byteLength + 256 : 0;
const encoder = new TextEncoder();
const queueState = (value: unknown): value is CommandQueueState => typeof value === 'string'
  && ['pending', 'sending', 'retry', 'auth-paused', 'acknowledged', 'conflict', 'cancel-requested', 'cancelled', 'applied', 'verify-import'].includes(value);

export async function createManagementCommandJournal(options: {
  context: ManagementCommandContext;
  backend?: ManagementCommandBackend;
  crypto?: Crypto;
  now?: () => number;
}) {
  const binding = { accountKey: options.context.accountKey, principalId: options.context.principalId };
  if (!options.context.stableIdentity || !/^[a-z0-9._-]{1,96}$/.test(binding.accountKey) || !binding.principalId || binding.principalId.length > 512) {
    throw new ManagementCommandError('COMMAND_IDENTITY_REQUIRED', 'A stable venue and signed-in account identity are required for protected pending work.');
  }
  const backend = options.backend ?? createIndexedDbCommandBackend();
  const webCrypto = options.crypto ?? globalThis.crypto;
  const now = options.now ?? Date.now;
  const digest = async (value: string) => Array.from(new Uint8Array(await webCrypto.subtle.digest('SHA-256', encoder.encode(value))), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const accountRef = await digest(binding.accountKey);
  const scope = await digest(`${binding.accountKey}\u0000${binding.principalId}`);
  const existingHeads = await backend.heads(); getCommandStorageTotals(existingHeads.map((row) => row.head));
  const foreignPending = existingHeads.some((item) => item.head.accountRef === accountRef && item.scope !== scope && item.head.pendingCount > 0);
  if (foreignPending) throw new ManagementCommandError('COMMAND_PRINCIPAL_MISMATCH', 'This venue has protected pending work under another account. Sign in as that account to recover it.');
  let key = await backend.getKey();
  if (!key) key = await backend.ensureKey(await webCrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
  if (key.extractable || key.algorithm.name !== 'AES-GCM') throw new ManagementCommandError('COMMAND_KEY_UNAVAILABLE', 'Protected command storage is unavailable. Existing work has been retained.');
  const encryptionKey = key;
  const encrypt = async (recordKey: string, value: unknown): Promise<CommandCipher> => {
    const source = encoder.encode(JSON.stringify(value));
    if (source.length > 32_768) throw new ManagementCommandError('COMMAND_RECORD_TOO_LARGE', 'This update cannot fit safely in protected command storage.');
    const iv = webCrypto.getRandomValues(new Uint8Array(12));
    return { iv: iv.buffer, ciphertext: await webCrypto.subtle.encrypt({ name: 'AES-GCM', iv,
      additionalData: encoder.encode(`${scope}:${recordKey}`) }, encryptionKey, source) };
  };
  const decrypt = async (recordKey: string, value: CommandCipher): Promise<unknown> => {
    if (value.ciphertext.byteLength > 32_784 || value.iv.byteLength !== 12) throw new ManagementCommandError('COMMAND_STORAGE_INVALID', 'Protected command data failed its resource limits. Retain it for recovery.');
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await webCrypto.subtle.decrypt({ name: 'AES-GCM', iv: value.iv,
      additionalData: encoder.encode(`${scope}:${recordKey}`) }, encryptionKey, value.ciphertext))) as unknown; }
    catch { throw new ManagementCommandError('COMMAND_STORAGE_INVALID', 'Protected pending work could not be verified. It has not been removed.'); }
  };
  const metadataFor = async (head: CommandScopeHead): Promise<JournalMetadata> => {
    validateCommandScopeHead(head);
    const value = await decrypt('metadata', head.metadata);
    if (!commandRecord(value) || value.schemaVersion !== 1 || value.accountKey !== binding.accountKey || value.principalId !== binding.principalId
      || !Number.isSafeInteger(value.cursor) || Number(value.cursor) < 0 || !Number.isSafeInteger(value.checkpointRevision)
      || Number(value.checkpointRevision) < 0 || !Number.isSafeInteger(value.nextOrder) || Number(value.nextOrder) < 0) {
      throw new ManagementCommandError('COMMAND_STORAGE_INVALID', 'The protected command cursor or identity is invalid. Pending work has been retained.');
    }
    const publication = value.publication === undefined ? null : decodePublicationObservation(value.publication);
    if (value.publication !== undefined && !publication) throw new ManagementCommandError('COMMAND_STORAGE_INVALID', 'The protected publication observation is invalid.');
    const canonicalFloor = value.canonicalFloor ?? Math.max(Number(value.checkpointRevision) + 1, Number(value.cursor) - maximumCanonicalCommandProofs + 1);
    if (!Number.isSafeInteger(canonicalFloor) || Number(canonicalFloor) < 1 || Number(canonicalFloor) > Number(value.cursor) + 1
      || Number(value.cursor) - Number(canonicalFloor) >= maximumCanonicalCommandProofs) throw new ManagementCommandError('COMMAND_STORAGE_INVALID', 'The bounded canonical proof cursor is invalid.');
    const knownCommandTypes = value.knownCommandTypes === undefined ? [] : value.knownCommandTypes;
    const knownType = (type: unknown): type is ManagementCommand['type'] => managementCommandTypes.some((known) => known === type);
    if (!Array.isArray(knownCommandTypes) || knownCommandTypes.length > managementCommandTypes.length || !knownCommandTypes.every(knownType)
      || new Set(knownCommandTypes).size !== knownCommandTypes.length) throw new ManagementCommandError('COMMAND_STORAGE_INVALID', 'The protected command-type knowledge is invalid.');
    return { schemaVersion: 1, ...binding, cursor: Number(value.cursor), checkpointRevision: Number(value.checkpointRevision), nextOrder: Number(value.nextOrder), canonicalFloor: Number(canonicalFloor),
      knownCommandTypes: [...knownCommandTypes],
      ...(publication ? { publication } : {}) };
  };
  const decodeOperation = (value: unknown): DurableManagementCommand => {
    if (!commandRecord(value) || value.schemaVersion !== 1 || !validateManagementCommand(value.command) || value.command.accountKey !== binding.accountKey
      || !validManagementCommandProjection(value.projection) || !projectionMatchesCommand(value.command, value.projection)
      || !Number.isSafeInteger(value.projection.order) || Number(value.projection.order) < 0 || !Array.isArray(value.dependencies)
      || !value.dependencies.every((id) => typeof id === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(id))
      || !queueState(value.state)
      || typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt))
      || !Number.isSafeInteger(value.attempts) || Number(value.attempts) < 0 || typeof value.nextAttemptAt !== 'number' || !Number.isFinite(value.nextAttemptAt)) {
      throw new ManagementCommandError('COMMAND_STORAGE_INVALID', 'A protected pending operation is invalid. It has been retained for recovery.');
    }
    const command = value.command;
    if (value.replacementOf !== undefined && (typeof value.replacementOf !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value.replacementOf)
      || value.replacementOf === command.operationId)) throw new ManagementCommandError('COMMAND_STORAGE_INVALID', 'The protected replacement identity is invalid.');
    const receipt = (raw: unknown) => {
      if (raw === undefined) return undefined;
      const decoded = decodeCommandAcknowledgement(raw, command);
      if (!decoded) throw new ManagementCommandError('COMMAND_STORAGE_INVALID', 'A protected command receipt is invalid.');
      return decoded;
    };
    const privacy = (raw: unknown) => {
      if (raw === undefined) return undefined;
      if (!commandRecord(raw) || raw.operationId !== command.operationId || !Number.isSafeInteger(raw.revision) || Number(raw.revision) < 1) {
        throw new ManagementCommandError('COMMAND_STORAGE_INVALID', 'A protected privacy receipt is invalid.');
      }
      return { operationId: command.operationId, revision: Number(raw.revision) };
    };
    if (Object.keys(value).some((key) => !['schemaVersion', 'command', 'projection', 'dependencies', 'state', 'createdAt', 'attempts', 'nextAttemptAt', 'error',
      'acknowledgement', 'privacyReceipt', 'importedAcknowledgement', 'importedPrivacyReceipt', 'needsReceiptVerification', 'replacementOf'].includes(key))) throw new ManagementCommandError('COMMAND_STORAGE_INVALID', 'Unknown command fields cannot enter protected recovery storage.');
    return { schemaVersion: 1, command: value.command, projection: { ...value.projection, order: Number(value.projection.order) },
      dependencies: value.dependencies.map(String), state: value.state, createdAt: value.createdAt, attempts: Number(value.attempts), nextAttemptAt: value.nextAttemptAt,
      ...(typeof value.error === 'string' ? { error: value.error.slice(0, 128) } : {}),
      ...(value.needsReceiptVerification === true ? { needsReceiptVerification: true } : {}),
      ...(typeof value.replacementOf === 'string' ? { replacementOf: value.replacementOf } : {}),
      ...(value.acknowledgement === undefined ? {} : { acknowledgement: receipt(value.acknowledgement) }),
      ...(value.privacyReceipt === undefined ? {} : { privacyReceipt: privacy(value.privacyReceipt) }),
      ...(value.importedAcknowledgement === undefined ? {} : { importedAcknowledgement: receipt(value.importedAcknowledgement) }),
      ...(value.importedPrivacyReceipt === undefined ? {} : { importedPrivacyReceipt: privacy(value.importedPrivacyReceipt) }) };
  };
  const operationKey = (id: string) => `command:${id}`;
  const projectionKey = async (command: ManagementCommand) => command.type === 'waitlist.arrive'
    ? `projection:${await digest(command.interestId)}` : command.type === 'profile.checkIn' ? `profile-projection:${await digest(command.profileId)}`
      : `recording-projection:${await digest(command.operationId)}`;
  const deltaProjectionKey = async (delta: ManagementCommandDelta, operationId: string) => delta.type === 'waitlist.arrive'
    ? `projection:${await digest(delta.interestId)}` : delta.type === 'profile.checkIn' ? `profile-projection:${await digest(delta.profileId)}`
      : `recording-projection:${await digest(operationId)}`;
  const readOperation = async (id: string) => {
    const recordKey = operationKey(id); const stored = await backend.get(scope, recordKey);
    return stored ? decodeOperation(await decrypt(recordKey, stored)) : undefined;
  };
  const operations = async () => {
    const rows = await backend.list(scope, 'command:');
    const result: DurableManagementCommand[] = [];
    for (const row of rows) if (row.key.startsWith('command:')) result.push(decodeOperation(await decrypt(row.key, row.value)));
    return result.sort((left, right) => left.projection.order - right.projection.order);
  };

  let initial = await backend.head(scope);
  if (!initial) {
    const baseline = options.context.baselineRevision;
    if (!Number.isSafeInteger(baseline) || baseline < 0) throw new ManagementCommandError('COMMAND_BASELINE_REQUIRED', 'A verified venue checkpoint is required before preparing commands.');
    const metadata: JournalMetadata = { schemaVersion: 1, ...binding, cursor: baseline, checkpointRevision: baseline, nextOrder: 0, canonicalFloor: baseline + 1, knownCommandTypes: [] };
    const encrypted = await encrypt('metadata', metadata);
    await backend.commit(scope, null, { version: 1, accountRef, pendingCount: 0, byteCount: cipherBytes(encrypted) + 256, metadata: encrypted }, [], []);
    initial = await backend.head(scope);
  }
  if (!initial) throw new ManagementCommandError('COMMAND_STORAGE_UNAVAILABLE', 'Protected command storage did not commit.');
  await metadataFor(initial);

  const mutate = async <T>(change: (metadata: JournalMetadata) => Promise<{ result: T; puts?: Array<{ key: string; value: unknown }>; deletes?: string[]; pendingDelta?: number }>): Promise<T> => {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const head = await backend.head(scope);
      if (!head) throw new ManagementCommandError('COMMAND_STORAGE_INVALID', 'The protected command header is missing.');
      const metadata = await metadataFor(head);
      const update = await change(metadata);
      const puts: CommandStoredRow[] = [];
      let byteDelta = 0;
      const distinctPuts = new Map((update.puts ?? []).map((row) => [row.key, row]));
      for (const row of distinctPuts.values()) {
        const old = await backend.get(scope, row.key);
        const value = await encrypt(row.key, row.value);
        byteDelta += cipherBytes(value) - cipherBytes(old); puts.push({ key: row.key, value });
      }
      const deletes = [...new Set(update.deletes ?? [])].filter((key) => !distinctPuts.has(key));
      for (const deleted of deletes) byteDelta -= cipherBytes(await backend.get(scope, deleted));
      const encrypted = await encrypt('metadata', metadata);
      const next = { version: head.version + 1, accountRef, metadata: encrypted,
        pendingCount: head.pendingCount + (update.pendingDelta ?? 0), byteCount: head.byteCount + byteDelta + cipherBytes(encrypted) - cipherBytes(head.metadata) };
      if (next.pendingCount < 0 || next.pendingCount > maximumPendingCommands || next.byteCount > maximumCommandQueueBytes) {
        throw new ManagementCommandError('COMMAND_QUEUE_CAPACITY', 'Protected pending-work storage is full. Resolve retained work before accepting this arrival.');
      }
      const all = await backend.heads();
      const totals = getCommandStorageTotals(all.map((row) => row.head));
      const current = all.find((row) => row.scope === scope)?.head;
      if (totals.pendingCount - (current?.pendingCount ?? 0) + next.pendingCount > maximumPendingCommands
        || totals.byteCount - (current?.byteCount ?? 0) + next.byteCount > maximumCommandQueueBytes) throw new ManagementCommandError('COMMAND_QUEUE_CAPACITY', 'Protected global pending-work storage is full. Existing operations have been retained.');
      if (await backend.commit(scope, head.version, next, puts, deletes)) return update.result;
    }
    throw new ManagementCommandError('COMMAND_STORAGE_BUSY', 'Another window is updating pending work. Retry this arrival; no new command was accepted.');
  };

  return {
    binding,
    operations,
    get: readOperation,
    async state() {
      const head = await backend.head(scope); if (!head) throw new Error('Missing command journal.');
      const totals = getCommandStorageTotals((await backend.heads()).map((row) => row.head));
      return { ...await metadataFor(head), pendingCount: head.pendingCount, byteCount: head.byteCount,
        scopeVersion: head.version, globalPendingCount: totals.pendingCount, globalByteCount: totals.byteCount };
    },
    async canonicalChangesSince(baselineRevision: number): Promise<ManagementChangeEvent[] | null> {
      const head = await backend.head(scope);
      if (!head) return null;
      const metadata = await metadataFor(head);
      if (baselineRevision < metadata.checkpointRevision || baselineRevision < metadata.canonicalFloor - 1 || baselineRevision > metadata.cursor) return null;
      const events = new Map<number, ManagementChangeEvent>();
      for (const stored of await backend.list(scope, 'canonical:')) {
        const value = await decrypt(stored.key, stored.value);
        if (!commandRecord(value) || value.schemaVersion !== 1 || !commandRecord(value.event)) return null;
        const event = value.event;
        if (!Number.isSafeInteger(event.revision) || stored.key !== `canonical:${event.revision}`
          || typeof event.operationId !== 'string') return null;
        const delta = decodeManagementCommandDelta(event.delta);
        if (!delta) return null;
        if (Number(event.revision) > baselineRevision && Number(event.revision) <= metadata.cursor) {
          if (event.kind !== delta.type) return null;
          events.set(Number(event.revision), managementEventFromDelta(Number(event.revision), event.operationId, delta));
        }
      }
      const ordered = [...events.values()].sort((left, right) => left.revision - right.revision);
      if (ordered.some((event, index) => event.revision !== baselineRevision + index + 1)
        || (ordered.at(-1)?.revision ?? baselineRevision) !== metadata.cursor) return null;
      if ((await backend.head(scope))?.version !== head.version) return null;
      return ordered;
    },
    async enqueue(command: ManagementCommand, projection: ManagementCommandProjectionInput): Promise<DurableManagementCommand> {
      if (!validateManagementCommand(command) || command.accountKey !== binding.accountKey || !validManagementCommandProjection(projection)
        || !projectionMatchesCommand(command, projection)) {
        throw new ManagementCommandError('COMMAND_INVALID', 'This bounded command or its pending projection is invalid.');
      }
      return mutate(async (metadata) => {
        if (!metadata.knownCommandTypes.includes(command.type)) metadata.knownCommandTypes.push(command.type);
        const existing = await readOperation(command.operationId);
        if (existing) {
          if (JSON.stringify(existing.command) !== JSON.stringify(command)) throw new ManagementCommandError('COMMAND_ID_REUSED', 'An operation ID cannot be reused for different intent.');
          return { result: existing };
        }
        // The original arrival-only queue needs only its entity projection.
        // Scan encrypted intents only when this type can overlap another kind.
        const scanEntities = command.type === 'session.move' || command.type === 'session.seat.correct'
          || metadata.knownCommandTypes.some(type => type === 'session.move' || type === 'session.seat.correct')
          || command.type === 'player.seat' || command.type === 'profile.checkIn'
          || command.type === 'session.time.purchase' || (command.type === 'waitlist.arrive'
            && metadata.knownCommandTypes.some((type) => type === 'profile.checkIn' || type === 'player.seat'));
        const rows = scanEntities ? await operations() : [];
        if (rows.some((row) => unresolved(row) && commandsOverlap(row.command, command)
          && (command.type !== 'waitlist.arrive' || row.command.type !== 'waitlist.arrive'))) {
          throw new ManagementCommandError('COMMAND_ENTITY_PENDING', 'Resolve the retained operation for this profile or its active interest before accepting another check-in.');
        }
        const entityKey = await projectionKey(command);
        const priorProjectionCipher = await backend.get(scope, entityKey);
        const priorProjection = priorProjectionCipher ? await decrypt(entityKey, priorProjectionCipher) : undefined;
        const priorOperationId = commandRecord(priorProjection) && commandRecord(priorProjection.projection) ? priorProjection.projection.operationId : undefined;
        const prior = typeof priorOperationId === 'string' ? await readOperation(priorOperationId) : undefined;
        const previous = prior && unresolved(prior) ? prior : undefined;
        const tableDependency = rows.filter((row) => unresolved(row) && commandsShareSeatTable(row.command, command)).at(-1);
        const row: DurableManagementCommand = { schemaVersion: 1, command, projection: { ...projection, order: metadata.nextOrder++ },
          dependencies: [...new Set([previous?.command.operationId, tableDependency?.command.operationId].filter((id): id is string => id !== undefined))], state: 'pending', createdAt: new Date(now()).toISOString(), attempts: 0, nextAttemptAt: 0 };
        const entity: EntityProjection = { schemaVersion: 1, projection: row.projection, provisional: true, revision: 0 };
        return { result: row, puts: [{ key: operationKey(command.operationId), value: row }, { key: entityKey, value: entity }], pendingDelta: 1 };
      });
    },
    async replaceConflict(operationId: string, command: ManagementCommand, projection: ManagementCommandProjectionInput,
      terminalReceipt: ManagementCommandAcknowledgement): Promise<DurableManagementCommand> {
      if (!validateManagementCommand(command) || command.accountKey !== binding.accountKey || command.operationId === operationId
        || !validManagementCommandProjection(projection) || !projectionMatchesCommand(command, projection)) {
        throw new ManagementCommandError('COMMAND_INVALID', 'The replacement must have a distinct immutable operation identity and matching pending projection.');
      }
      return mutate(async (metadata) => {
        const previous = await readOperation(operationId);
        if (!previous || previous.state !== 'conflict') throw new ManagementCommandError('COMMAND_RESOLUTION_REQUIRED', 'The original review intent changed. Recover it before accepting a replacement.');
        const sameTarget = sameCommandTarget(previous.command, command);
        const receipt = decodeCommandAcknowledgement(terminalReceipt, previous.command);
        if (!sameTarget || !receipt || receipt.status === 'committed') throw new ManagementCommandError('COMMAND_RESOLUTION_REQUIRED', 'A matching server conflict or cancellation receipt is required before replacing this intent.');
        if (await readOperation(command.operationId)) throw new ManagementCommandError('COMMAND_ID_REUSED', 'A replacement requires a new operation identity.');
        const rows = await operations();
        if (rows.some((row) => row.command.operationId !== operationId
          && unresolved(row) && commandsOverlap(row.command, command))) throw new ManagementCommandError('COMMAND_ENTITY_PENDING', 'Another retained operation still targets this profile or interest.');
        const entityKey = await projectionKey(command);
        const priorCipher = await backend.get(scope, entityKey); const priorProjection = priorCipher ? await decrypt(entityKey, priorCipher) : undefined;
        const priorId = commandRecord(priorProjection) && commandRecord(priorProjection.projection) ? priorProjection.projection.operationId : undefined;
        const prior = typeof priorId === 'string' && priorId !== operationId ? await readOperation(priorId) : undefined;
        const tableDependency = rows.filter((row) => row.command.operationId !== operationId && unresolved(row) && commandsShareSeatTable(row.command, command)).at(-1);
        const row: DurableManagementCommand = { schemaVersion: 1, command, projection: { ...projection, order: metadata.nextOrder++ },
          dependencies: [...new Set([prior && unresolved(prior) ? prior.command.operationId : undefined, tableDependency?.command.operationId].filter((id): id is string => id !== undefined))], state: 'pending', createdAt: new Date(now()).toISOString(),
          attempts: 0, nextAttemptAt: 0, replacementOf: operationId };
        if (!metadata.knownCommandTypes.includes(command.type)) metadata.knownCommandTypes.push(command.type);
        const settled: DurableManagementCommand = { ...previous, state: 'cancelled', acknowledgement: receipt, error: receipt.code };
        return { result: row, pendingDelta: 0, puts: [{ key: operationKey(operationId), value: settled },
          { key: operationKey(command.operationId), value: row },
          { key: entityKey, value: { schemaVersion: 1, projection: row.projection, provisional: true, revision: 0 } satisfies EntityProjection }] };
      });
    },
    async update(operationId: string, update: (row: DurableManagementCommand) => DurableManagementCommand): Promise<DurableManagementCommand> {
      return mutate(async (metadata) => {
        const previous = await readOperation(operationId);
        if (!previous) throw new ManagementCommandError('COMMAND_NOT_FOUND', 'The retained command was not found.');
        const next = update(structuredClone(previous));
        if (JSON.stringify(next.command) !== JSON.stringify(previous.command)) throw new ManagementCommandError('COMMAND_INTENT_IMMUTABLE', 'A retained operation cannot change its original intent.');
        if (!metadata.knownCommandTypes.includes(next.command.type)) metadata.knownCommandTypes.push(next.command.type);
        const publication = next.acknowledgement?.publication?.status;
        if (next.acknowledgement?.status === 'committed') {
          if (['pending', 'publishing', 'failed', 'compensation-pending', 'compensating'].includes(publication ?? '')) {
            metadata.publication = { status: publication === 'failed' ? 'failed' : 'pending',
              observedRevision: Math.max(metadata.publication?.observedRevision ?? 0, next.acknowledgement.revision) };
          } else if (publication === 'published' && next.acknowledgement.revision === metadata.publication?.observedRevision
            && metadata.publication.status !== 'published') metadata.publication = { ...metadata.publication, status: 'unknown' };
          else if (!next.acknowledgement.noop && next.acknowledgement.revision > (metadata.publication?.observedRevision ?? 0)) {
            metadata.publication = { status: 'unknown', observedRevision: next.acknowledgement.revision };
          }
        }
        return { result: next, puts: [{ key: operationKey(operationId), value: next }], pendingDelta: Number(unresolved(next)) - Number(unresolved(previous)) };
      });
    },
    async applyEvents(events: ManagementChangeEvent[], cursor: number, publication?: ManagementPublicationObservation, observedRevision = cursor) {
      return mutate(async (metadata) => {
        if (cursor < metadata.cursor) return { result: undefined };
        const puts: Array<{ key: string; value: unknown }> = [];
        const deletes: string[] = [];
        const nextFloor = Math.max(metadata.canonicalFloor, cursor - maximumCanonicalCommandProofs + 1);
        for (let revision = metadata.canonicalFloor; revision <= Math.min(metadata.cursor, nextFloor - 1); revision += 1) deletes.push(`canonical:${revision}`);
        let pendingDelta = 0;
        for (const event of events) {
          if (event.kind === 'checkpoint-required') continue;
          if (!metadata.knownCommandTypes.includes(event.kind)) metadata.knownCommandTypes.push(event.kind);
          const row = event.operationId ? await readOperation(event.operationId) : undefined;
          if (row) {
            if (row.acknowledgement && (row.acknowledgement.status !== 'committed' || row.acknowledgement.revision !== event.revision)) {
              throw new ManagementCommandError('COMMAND_FEED_MISMATCH', 'The change feed contradicts a terminal command receipt.');
            }
            if (!deltaMatchesCommand(event.delta, row.command)) throw new ManagementCommandError('COMMAND_FEED_MISMATCH', 'A command change did not match retained intent.');
            const acknowledgement: ManagementCommandAcknowledgement = { ...row.acknowledgement, ok: true, protocol: managementCommandProtocol, accountKey: binding.accountKey,
              operationId: row.command.operationId, status: 'committed', revision: event.revision, duplicate: true, delta: event.delta };
            const next = { ...row, state: 'applied' as const, acknowledgement, error: undefined };
            pendingDelta -= Number(unresolved(row));
            puts.push({ key: operationKey(row.command.operationId), value: next });
          }
          const key = await deltaProjectionKey(event.delta, event.operationId);
          const saved = await backend.get(scope, key);
          const previous = saved ? await decrypt(key, saved) : undefined;
          if (commandRecord(previous) && commandRecord(previous.projection) && previous.projection.operationId === event.operationId) deletes.push(key);
          if (event.revision >= nextFloor && event.revision > metadata.checkpointRevision) puts.push({ key: `canonical:${event.revision}`, value: { schemaVersion: 1, event } });
        }
        metadata.cursor = cursor; metadata.canonicalFloor = nextFloor;
        if ((publication?.observedRevision ?? observedRevision) >= (metadata.publication?.observedRevision ?? 0)) {
          if (publication && publication.status !== 'unknown') {
            metadata.publication = publication;
          } else if (metadata.publication?.status === 'published' || !metadata.publication) {
            metadata.publication = { status: 'unknown', observedRevision: publication?.observedRevision ?? observedRevision };
          }
        }
        return { result: undefined, puts, deletes, pendingDelta };
      });
    },
    async settle(operationId: string, state: 'applied' | 'cancelled') {
      return mutate(async () => {
        const previous = await readOperation(operationId);
        if (!previous) throw new ManagementCommandError('COMMAND_NOT_FOUND', 'The retained command was not found.');
        const next: DurableManagementCommand = { ...previous, state };
        const key = await projectionKey(previous.command);
        const saved = await backend.get(scope, key);
        const projection = saved ? await decrypt(key, saved) : undefined;
        const ownProjection = commandRecord(projection) && commandRecord(projection.projection) && projection.projection.operationId === operationId;
        return { result: next, puts: [{ key: operationKey(operationId), value: next }], deletes: ownProjection ? [key] : [], pendingDelta: Number(unresolved(next)) - Number(unresolved(previous)) };
      });
    },
    async checkpoint(revision: number) {
      return mutate(async (metadata) => {
        if (!Number.isSafeInteger(revision) || revision < metadata.cursor) throw new ManagementCommandError('COMMAND_CHECKPOINT_INVALID', 'Recovery cannot move the command cursor backwards.');
        const deletes: string[] = [];
        for (let previous = metadata.canonicalFloor; previous <= metadata.cursor; previous += 1) deletes.push(`canonical:${previous}`);
        metadata.cursor = revision; metadata.checkpointRevision = revision; metadata.canonicalFloor = revision + 1;
        for (const row of await backend.list(scope, 'projection:')) if (row.key.startsWith('projection:')) {
          const value = await decrypt(row.key, row.value);
          if (commandRecord(value) && value.provisional === false && Number(value.revision) <= revision) deletes.push(row.key);
        }
        return { result: undefined, deletes };
      });
    },
    async compactCompletedReceipts() {
      return mutate(async () => {
        const retained = await operations();
        const referenced = new Set(retained.flatMap((item) => unresolved(item) ? [...item.dependencies, ...(item.replacementOf ? [item.replacementOf] : [])] : []));
        const completed = retained.filter((item) => !unresolved(item) && !referenced.has(item.command.operationId));
        return { result: undefined, deletes: completed.slice(0, Math.max(0, completed.length - 128)).map((item) => operationKey(item.command.operationId)) };
      });
    },
    async exportProtected(passphrase: string) {
      const { encryptCommandRecovery } = await import('./recovery');
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const before = await backend.head(scope);
        if (!before) throw new ManagementCommandError('COMMAND_STORAGE_INVALID', 'The command journal is unavailable.');
        const metadata = await metadataFor(before);
        const retained = (await operations()).filter(unresolved);
        if ((await backend.head(scope))?.version !== before.version) continue;
        return encryptCommandRecovery({ schemaVersion: 1, ...binding, cursor: metadata.cursor,
          checkpointRevision: metadata.checkpointRevision, operations: retained }, passphrase, webCrypto);
      }
      throw new ManagementCommandError('COMMAND_EXPORT_BUSY', 'Pending work changed during export. Pause sending and export again.');
    },
    async importProtected(serialized: string, passphrase: string) {
      const { decryptCommandRecovery } = await import('./recovery');
      const value = await decryptCommandRecovery(serialized, passphrase, webCrypto);
      if (!commandRecord(value) || value.schemaVersion !== 1 || value.accountKey !== binding.accountKey || value.principalId !== binding.principalId
        || !Number.isSafeInteger(value.cursor) || Number(value.cursor) < 0 || !Number.isSafeInteger(value.checkpointRevision)
        || !Array.isArray(value.operations) || value.operations.length > maximumPendingCommands
        || Object.keys(value).some((key) => !['schemaVersion', 'accountKey', 'principalId', 'cursor', 'checkpointRevision', 'operations'].includes(key))) {
        throw new ManagementCommandError('COMMAND_RECOVERY_IDENTITY', 'This recovery bundle is invalid or belongs to another venue or account. Existing pending work has not been changed.');
      }
      const imported = new Map<string, DurableManagementCommand>();
      for (const item of value.operations) {
        const record = decodeOperation(item);
        const duplicate = imported.get(record.command.operationId);
        if (duplicate && JSON.stringify(duplicate) !== JSON.stringify(record)) throw new ManagementCommandError('COMMAND_RECOVERY_INVALID', 'A recovery bundle contains conflicting operation identities.');
        imported.set(record.command.operationId, record);
      }
      const visiting = new Set<string>(); const visited = new Set<string>();
      const visit = (id: string) => {
        if (visiting.has(id)) throw new ManagementCommandError('COMMAND_RECOVERY_INVALID', 'Recovery dependencies contain a cycle.');
        if (visited.has(id)) return;
        visiting.add(id);
        for (const dependency of imported.get(id)?.dependencies ?? []) if (imported.has(dependency)) visit(dependency);
        visiting.delete(id); visited.add(id);
      };
      for (const id of imported.keys()) visit(id);
      return mutate(async (metadata) => {
        const puts: Array<{ key: string; value: unknown }> = [];
        let added = 0; let alreadyPresent = 0;
        for (const source of [...imported.values()].sort((left, right) => left.projection.order - right.projection.order)) {
          if (!metadata.knownCommandTypes.includes(source.command.type)) metadata.knownCommandTypes.push(source.command.type);
          const existing = await readOperation(source.command.operationId);
          if (existing) {
            if (JSON.stringify(existing.command) !== JSON.stringify(source.command)) throw new ManagementCommandError('COMMAND_ID_REUSED', 'Recovery cannot replace a retained operation with different intent.');
            alreadyPresent += 1; continue;
          }
          const row: DurableManagementCommand = { ...source, state: 'verify-import', needsReceiptVerification: true,
            projection: { ...source.projection, order: metadata.nextOrder++ }, nextAttemptAt: 0, error: 'COMMAND_IMPORTED_REVIEW',
            acknowledgement: undefined, privacyReceipt: undefined,
            importedAcknowledgement: source.acknowledgement ?? source.importedAcknowledgement,
            importedPrivacyReceipt: source.privacyReceipt ?? source.importedPrivacyReceipt };
          puts.push({ key: operationKey(row.command.operationId), value: row },
            { key: await projectionKey(row.command), value: { schemaVersion: 1, projection: row.projection, provisional: true, revision: 0 } satisfies EntityProjection });
          added += 1;
        }
        // An imported cursor or receipt is evidence, not server confirmation.
        // Only authenticated lookup/feed/checkpoint recovery can promote it.
        return { result: { imported: added, alreadyPresent }, puts, pendingDelta: added };
      });
    }
  };
}

export type ManagementCommandJournal = Awaited<ReturnType<typeof createManagementCommandJournal>>;
