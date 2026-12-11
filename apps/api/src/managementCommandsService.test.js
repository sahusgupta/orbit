import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';

const require = createRequire(__filename);
const service = require('./managementCommandsService');
const stateStore = require('./db/state');
const connection = require('./db/connection');
const changes = require('./db/managementChanges');
const { managementProtocol, managementLimits } = require('./db/managementProtocol');
const deletion = require('./playerDeletionGuard');
const checkpoints = require('./db/checkpoints');
const { createHash } = require('crypto');

const accountKey = 'command-club';
const knownTimestamp = '2026-11-04T03:00:00.000Z';
const arrivedTimestamp = '2026-11-04T04:00:00.000Z';
const makeState = () => ({
  games: [], sessions: [], playerSessions: [],
  profiles: [{ id: 'profile-1', name: 'Synthetic Player' }],
  interests: [{ id: 'interest-1', profileId: 'profile-1', gameId: 'holdem', playerName: 'Synthetic Player',
    status: 'Confirmed Coming', timestamp: knownTimestamp, notes: 'Preserved notes', manualEdits: { notes: knownTimestamp } }],
  playerLedger: [{ id: 'retained-ledger', amount: 75, note: 'x'.repeat(2_000_001) }],
  settings: { pilotAccess: { licenseId: accountKey } }
});
const command = (operationId = 'operation-1') => ({ protocol: managementProtocol, accountKey, operationId,
  type: 'waitlist.arrive', interestId: 'interest-1',
  precondition: { status: 'Confirmed Coming', gameId: 'holdem', profileId: 'profile-1', timestamp: knownTimestamp } });
const execute = (input = command()) => service.executeManagementCommand(input, accountKey, { nowMs: () => Date.parse(arrivedTimestamp) });
beforeEach(async () => {
  await connection.resetDatabaseForTests();
  vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', accountKey);
  await stateStore.saveState(makeState(), { expectedRevision: 0, mutationId: 'initial-state' });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('first durable management command workflow', () => {
  it('commits bounded arrival and feed atomically while preserving history above two million bytes and original acknowledgement on retry', async () => {
    const input = command();
    expect(Buffer.byteLength(JSON.stringify(input))).toBeLessThan(managementLimits.maximumCommandBytes);
    const first = await execute(input);
    expect(first).toMatchObject({ ok: true, accountKey, operationId: input.operationId, status: 'committed', revision: 2,
      delta: { type: 'waitlist.arrive', interestId: 'interest-1', status: 'Arrived', arrivedAt: arrivedTimestamp,
        timestamp: arrivedTimestamp, manualEdits: { status: arrivedTimestamp } }, publication: { status: 'pending' }, duplicate: false });
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(managementLimits.maximumEventBytes);
    const canonical = await stateStore.loadState(accountKey);
    expect(canonical.state.playerLedger).toEqual(makeState().playerLedger);
    expect(canonical.state.interests[0]).toMatchObject({ status: 'Arrived', notes: 'Preserved notes', manualEdits: { notes: knownTimestamp, status: arrivedTimestamp } });
    const retry = await service.executeManagementCommand(input, accountKey, { nowMs: () => Date.parse(arrivedTimestamp) + 60_000 });
    expect(retry).toEqual({ ...first, duplicate: true });
    expect(await service.lookupCommandReceipt(accountKey, input.operationId)).toEqual(retry);
    const page = await changes.listManagementChanges(accountKey, 1);
    expect(page).toMatchObject({ afterRevision: 1, currentRevision: 2, nextRevision: 2, hasMore: false,
      events: [{ revision: 2, kind: 'waitlist.arrive', operationId: input.operationId, delta: first.delta }] });
    expect(await (await connection.getDatabase()).getDocument(stateStore.accountPath(accountKey))).toMatchObject({ managementWriteProtocol: managementProtocol });
  });

  it('rejects same operation with different content, forged fields, malformed IDs and wrong-tenant replay', async () => {
    await execute();
    await expect(execute({ ...command(), interestId: 'another-interest' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', status: 409 });
    for (const input of [{ ...command('forged'), staffRole: 'Owner' }, { ...command('forged'), operationId: null }, { ...command('forged'), precondition: { ...command().precondition, profileId: null } }, { ...command('forged'), protocol: 'future' }]) {
      await expect(execute(input)).rejects.toMatchObject({ code: 'MANAGEMENT_COMMAND_INVALID', status: 400 });
    }
    await expect(service.executeManagementCommand(command('tenant'), 'other-club')).rejects.toMatchObject({ code: 'MANAGEMENT_COMMAND_TENANT', status: 403 });
    await expect(execute({ ...command('large'), marker: '♠'.repeat(6_000) })).rejects.toMatchObject({ status: 413 });
  });

  it('retains a terminal entity conflict result even after the record changes again', async () => {
    const input = { ...command('stale-entity'), precondition: { ...command().precondition, timestamp: '2026-11-03T01:00:00.000Z' } };
    const rejected = await execute(input);
    expect(rejected).toMatchObject({ status: 'conflict', revision: 1, code: 'COMMAND_ENTITY_CONFLICT', duplicate: false });
    const updated = makeState(); updated.interests[0].timestamp = input.precondition.timestamp;
    await stateStore.saveState(updated, { expectedRevision: 1, mutationId: 'later-related-write' });
    expect(await execute(input)).toEqual({ ...rejected, duplicate: true });
    expect((await stateStore.loadState(accountKey)).state.interests[0].status).toBe('Confirmed Coming');
  });

  it('retries unrelated global revision contention and handles concurrent arrivals with one business effect', async () => {
    const realSave = stateStore.saveState;
    vi.spyOn(stateStore, 'saveState').mockImplementationOnce(async (state, options) => {
      const canonical = await stateStore.loadState(accountKey);
      await realSave({ ...canonical.state, unrelated: 'preserved' }, { expectedRevision: options.expectedRevision, mutationId: 'unrelated-writer' });
      return realSave(state, options);
    });
    const first = await execute(command('after-unrelated'));
    expect(first).toMatchObject({ status: 'committed', revision: 3 });
    expect((await stateStore.loadState(accountKey)).state.unrelated).toBe('preserved');
    const concurrent = await execute(command('another-arrival'));
    expect(concurrent).toMatchObject({ status: 'committed', revision: 3, noop: true });
    expect(concurrent).not.toHaveProperty('delta');
    expect((await stateStore.loadState(accountKey)).state.interests[0].arrivedAt).toBe(first.delta.arrivedAt);
    expect((await stateStore.loadState(accountKey)).revision).toBe(3);
    const page = await changes.listManagementChanges(accountKey, 1);
    expect(page.events.map((event) => event.kind)).toEqual(['checkpoint-required', 'waitlist.arrive']);
  });

  it('makes cancellation durable before a late in-flight command can commit and returns the original committed result when cancellation loses', async () => {
    const input = command('cancel-in-flight');
    const realSave = stateStore.saveState;
    vi.spyOn(stateStore, 'saveState').mockImplementationOnce(async (state, options) => {
      const cancelled = await service.cancelManagementCommand(input, accountKey, input.operationId);
      expect(cancelled).toMatchObject({ status: 'cancelled', revision: 1 });
      return realSave(state, options);
    });
    expect(await execute(input)).toMatchObject({ status: 'cancelled', code: 'COMMAND_CANCELLED', duplicate: true });
    expect((await stateStore.loadState(accountKey)).state.interests[0].status).toBe('Confirmed Coming');
    const committedInput = command('commit-before-cancel');
    const committed = await execute(committedInput);
    expect(await service.cancelManagementCommand(committedInput, accountKey, committedInput.operationId)).toEqual({ ...committed, duplicate: true });
  });

  it('pauses disabled venues but keeps receipt lookup and cancellation available after a rollout is disabled', async () => {
    const input = command(); const committed = await execute(input);
    vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', '');
    expect(await execute(input)).toEqual({ ...committed, duplicate: true });
    await expect(execute(command('new-disabled'))).rejects.toMatchObject({ code: 'MANAGEMENT_COMMANDS_DISABLED', status: 503 });
    expect(await service.cancelManagementCommand(command('cancel-disabled'), accountKey, 'cancel-disabled')).toMatchObject({ status: 'cancelled' });
    await expect(service.lookupCommandReceipt(accountKey, 'unknown')).rejects.toMatchObject({ status: 404 });
  });

  it('blocks deletion-marked subjects and withholds obsolete receipt and feed deltas below the privacy floor', async () => {
    await deletion.markPlayerDeletion(await connection.getDatabase(), 'profile-1');
    expect(await execute(command('privacy-blocked'))).toMatchObject({ status: 'conflict', code: 'COMMAND_PRIVACY_BLOCKED' });
    await connection.resetDatabaseForTests();
    await stateStore.saveState(makeState(), { expectedRevision: 0, mutationId: 'again' });
    const committed = await execute();
    await stateStore.saveState({ ...makeState(), profiles: [], interests: [] }, { expectedRevision: committed.revision, mutationId: 'privacy-boundary', invalidatePriorRevisions: true });
    await expect(service.lookupCommandReceipt(accountKey, command().operationId)).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_REQUIRED', operationStatus: 'committed', revision: 2 });
    await expect(changes.listManagementChanges(accountKey, 1)).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_REQUIRED' });
    await stateStore.invalidateAccountStateHistory(accountKey, 3);
    const rawReceipt = await stateStore.loadGlobalMutationReceipt(service.commandScope(accountKey, command().operationId));
    expect(rawReceipt).toMatchObject({ privacyInvalidated: true, result: { status: 'committed' } });
    expect(rawReceipt.result).not.toHaveProperty('delta');
    expect(await (await connection.getDatabase()).getDocument(changes.changePath(accountKey, 2))).toBeNull();
    await expect(service.lookupCommandReceipt(accountKey, command().operationId)).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_REQUIRED', operationStatus: 'committed' });
  });

  it('rechecks the privacy floor after publication lookup before exposing an original receipt delta', async () => {
    await execute();
    const realSave = stateStore.saveState;
    vi.spyOn(stateStore, 'getPublicationStatus').mockImplementationOnce(async () => {
      await realSave({ ...makeState(), profiles: [], interests: [] }, { expectedRevision: 2, mutationId: 'deletion-during-receipt', invalidatePriorRevisions: true });
      return { status: 'published', attempts: 1, error: '', publishedAt: arrivedTimestamp, nextAttemptAt: null };
    });
    await expect(service.lookupCommandReceipt(accountKey, command().operationId)).rejects.toMatchObject({
      code: 'COMMAND_CHECKPOINT_REQUIRED', operationStatus: 'committed', revision: 2
    });
  });

  it('retains duplicate-ID records and rejects ambiguous interest or profile identity instead of collapsing them', async () => {
    const duplicate = makeState();
    duplicate.interests.push({ ...duplicate.interests[0], gameId: 'plo', profileId: 'other-profile', notes: 'Second retained record' });
    await stateStore.saveState(duplicate, { expectedRevision: 1, mutationId: 'duplicate-interest-fixture' });
    expect(await execute(command('ambiguous-interest'))).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
    expect((await stateStore.loadState(accountKey)).state.interests).toEqual(duplicate.interests);
    const duplicateProfiles = makeState(); duplicateProfiles.profiles.push({ id: 'profile-1', name: 'Another retained profile' });
    await stateStore.saveState(duplicateProfiles, { expectedRevision: 2, mutationId: 'duplicate-profile-fixture' });
    expect(await execute(command('ambiguous-profile'))).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
    expect((await stateStore.loadState(accountKey)).state.profiles).toEqual(duplicateProfiles.profiles);
  });

  it('shares the heavy allocation budget with checkpoint recovery while leaving cancellation and metadata reads available', async () => {
    const budget = require('./db/stateResourceBudget');
    let release = () => {};
    const held = new Promise((resolve) => { release = () => resolve(undefined); });
    const active = budget.withBoundedStateAllocation(() => held);
    try {
      await expect(execute(command('busy-runtime'))).rejects.toMatchObject({ code: 'MANAGEMENT_COMMAND_BUSY', status: 429 });
      await expect(checkpoints.getCheckpointChunk(accountKey, 1, 0)).rejects.toMatchObject({ code: 'CHECKPOINT_BUSY', status: 429 });
      expect(await checkpoints.checkpointManifest(accountKey)).toMatchObject({ revision: 1 });
      expect(await service.cancelManagementCommand(command('cancel-while-busy'), accountKey, 'cancel-while-busy')).toMatchObject({ status: 'cancelled' });
      expect(await changes.listManagementChanges(accountKey, 1)).toMatchObject({ events: [], nextRevision: 1 });
    } finally { release(); await active; }
    expect(await execute(command('busy-runtime'))).toMatchObject({ status: 'committed', revision: 2 });
  });

  it('refuses a corrupt checkpoint whose internal tenant differs from its authoritative account header', async () => {
    const mismatched = makeState(); mismatched.settings.pilotAccess.licenseId = 'another-club';
    const database = await connection.getDatabase();
    await database.updateDocument(`${stateStore.accountPath(accountKey)}/stateChunks/000000000001_0000`, {
      payload: gzipSync(Buffer.from(JSON.stringify(mismatched)))
    });
    await expect(execute(command('corrupt-tenant'))).rejects.toMatchObject({ status: 403, code: 'MANAGEMENT_COMMAND_TENANT' });
    expect(await database.getDocument(stateStore.accountPath(accountKey))).toMatchObject({ revision: 1 });
    expect(await database.getDocument(stateStore.accountPath('another-club'))).toBeNull();
    expect(await stateStore.loadGlobalMutationReceipt(service.commandScope(accountKey, 'corrupt-tenant'))).toBeNull();
  });

  it('enforces the protocol gate inside legacy and checkpoint finalization while preserving supported internal writes and stable checkpoint fingerprints', async () => {
    await execute();
    const canonical = await stateStore.loadState(accountKey);
    await expect(stateStore.saveState(canonical.state, { expectedRevision: 2, mutationId: 'old-client', externalManagementWrite: true })).rejects.toMatchObject({ code: 'MANAGEMENT_PROTOCOL_REQUIRED' });
    const source = Buffer.from(JSON.stringify(canonical.state));
    const input = { protocol: 'checkpoint-v1', accountKey, mutationId: 'pending-compatible', expectedRevision: 2,
      sourceBytes: source.length, chunkCount: Math.ceil(source.length / 262_144), sha256: createHash('sha256').update(source).digest('hex') };
    const begun = await checkpoints.beginCheckpoint(input);
    for (let index = 0; index < input.chunkCount; index += 1) await checkpoints.putCheckpointChunk(accountKey, begun.id, index, source.subarray(index * 262_144, (index + 1) * 262_144).toString('base64'));
    await expect(checkpoints.finalizeCheckpoint(accountKey, begun.id)).rejects.toMatchObject({ code: 'MANAGEMENT_PROTOCOL_REQUIRED' });
    expect(await checkpoints.finalizeCheckpoint(accountKey, begun.id, undefined, { managementProtocol })).toMatchObject({ revision: 3 });
    const internal = await stateStore.saveState(canonical.state, { expectedRevision: 3, mutationId: 'internal-maintenance' });
    expect(internal.revision).toBe(4);
    expect(await (await connection.getDatabase()).getDocument(stateStore.accountPath(accountKey))).toMatchObject({ managementWriteProtocol: managementProtocol });
  });

  it('separates failed publication from durable business acknowledgement and never resubmits the action', async () => {
    const first = await execute();
    await (await connection.getDatabase()).updateDocument(stateStore.publicationPath(accountKey, first.revision), { status: 'failed', attempts: 1 });
    expect(await execute()).toMatchObject({ status: 'committed', revision: 2, duplicate: true, publication: { status: 'failed' } });
    expect((await stateStore.loadState(accountKey)).revision).toBe(2);
  });

  it('returns an already-arrived no-op without inventing legacy timestamps or manual edits', async () => {
    const original = makeState(); original.interests[0].status = 'Arrived';
    await stateStore.saveState(original, { expectedRevision: 1, mutationId: 'legacy-arrived' });
    const result = await execute();
    expect(result).toMatchObject({ status: 'committed', revision: 2, noop: true });
    expect(result).not.toHaveProperty('delta');
    const canonical = await stateStore.loadState(accountKey);
    expect(canonical.revision).toBe(2);
    expect(canonical.state.interests[0]).toEqual(original.interests[0]);
  });

  it('rejects arrival growth across the 32 MiB source limit before any authoritative effect or receipt is committed', async () => {
    const large = makeState(); large.playerLedger[0].note = '';
    const fixedBytes = Buffer.byteLength(JSON.stringify(large));
    large.playerLedger[0].note = 'x'.repeat(33_554_432 - fixedBytes - 32);
    expect(Buffer.byteLength(JSON.stringify(large))).toBe(33_554_432 - 32);
    await stateStore.saveState(large, { expectedRevision: 1, mutationId: 'near-source-limit' });
    await expect(execute(command('crosses-source-budget'))).rejects.toMatchObject({ status: 413, code: 'MANAGEMENT_STORAGE_LIMIT' });
    const header = await (await connection.getDatabase()).getDocument(stateStore.accountPath(accountKey));
    expect(header).toMatchObject({ revision: 2, stateSourceBytes: 33_554_432 - 32 });
    expect(await stateStore.loadGlobalMutationReceipt(service.commandScope(accountKey, 'crosses-source-budget'))).toBeNull();
    expect(await service.cancelManagementCommand(command('crosses-source-budget'), accountKey, 'crosses-source-budget')).toMatchObject({ status: 'cancelled', revision: 2 });
  });

  it('detects missing, expired and excessively old feed cursors and enforces count and byte budgets', async () => {
    await execute();
    const database = await connection.getDatabase();
    await database.deleteDocument(changes.changePath(accountKey, 2));
    await expect(changes.listManagementChanges(accountKey, 1)).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_REQUIRED' });
    await database.setDocument(changes.changePath(accountKey, 2), { ...changes.createChangeEvent(accountKey, 2), expiresAt: new Date(0) });
    await expect(changes.listManagementChanges(accountKey, 1)).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_REQUIRED' });
    await database.updateDocument(stateStore.accountPath(accountKey), { revision: 600 });
    await expect(changes.listManagementChanges(accountKey, 1)).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_REQUIRED' });
    await expect(changes.listManagementChanges(accountKey, 600, 51)).rejects.toMatchObject({ status: 400 });
    expect(() => changes.createChangeEvent(accountKey, 601, { kind: 'waitlist.arrive', delta: { padding: 'x'.repeat(8_192) } })).toThrow();
  });
});
