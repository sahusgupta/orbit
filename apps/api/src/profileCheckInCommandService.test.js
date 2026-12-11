import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(__filename);
const service = require('./profileCheckInCommandService');
const arrivals = require('./managementCommandsService');
const store = require('./db/state');
const connection = require('./db/connection');
const changes = require('./db/managementChanges');
const { withBoundedStateAllocation } = require('./db/stateResourceBudget');
const { playerDeletionMarkerPath } = require('./playerDeletionGuard');
const accountKey = 'profile-check-in-club';
const priorTime = '2026-11-04T12:00:00.000Z';
const nowTime = '2026-11-04T13:00:00.000Z';
const source = () => ({
  games: [{ id: 'first-game' }, { id: 'preferred-game' }, { id: 'existing-game' }], sessions: [], playerSessions: [], interests: [],
  profiles: [{ id: 'profile-1', name: 'Synthetic Player', preferredGameIds: ['preferred-game'],
    archivedAt: '2026-01-01T00:00:00.000Z', identityReviewStatus: 'Pending', membershipStatus: 'Expired' }],
  playerLedger: [{ id: 'retained-history', type: 'Buy-In', amount: 75, playerName: 'Historical Player', timestamp: priorTime,
    note: '♠'.repeat(700_000) }], selfCheckIn: { retained: true }, membershipQrTokens: { retained: true },
  settings: { pilotAccess: { licenseId: accountKey } }
});
const command = (operationId = 'profile-entry', activeInterest = null) => ({ protocol: 'management-commands-v1', accountKey,
  operationId, type: 'profile.checkIn', profileId: 'profile-1', precondition: { activeSessionId: null, activeInterest } });
const execute = (input = command(), options = {}) => service.executeProfileCheckIn(input, accountKey,
  { enablePrototype: true, nowMs: () => Date.parse(nowTime), ...options });
async function replace(next) {
  const current = await store.loadState(accountKey);
  return store.saveState(next, { expectedRevision: current.revision, mutationId: `setup-${current.revision}` });
}
beforeEach(async () => {
  await connection.resetDatabaseForTests();
  vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', accountKey);
  vi.stubEnv('ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS', accountKey);
  await store.saveState(source(), { expectedRevision: 0, mutationId: 'seed' });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('unregistered online profile check-in command prototype', () => {
  it('commits bounded interest plus one Check-In ledger in exact clock/ID/order, preserving all retained history and server fields', async () => {
    let id = 0;
    const result = await execute(command(), { createId: () => `generated-${++id}` });
    expect(result).toMatchObject({ ok: true, status: 'committed', revision: 2, duplicate: false,
      delta: { type: 'profile.checkIn', profileId: 'profile-1', interest: { mode: 'created', record: {
        id: 'generated-1', profileId: 'profile-1', playerName: 'Synthetic Player', gameId: 'preferred-game', status: 'Arrived',
        timestamp: nowTime, interestedAt: nowTime, arrivedAt: nowTime, notes: 'Checked in at club entry' } },
      ledgerEntry: { id: 'generated-2', type: 'Check-In', profileId: 'profile-1', playerName: 'Synthetic Player', gameId: 'preferred-game',
        timestamp: nowTime, note: 'Checked in at club entry' } }, publication: { status: 'pending' } });
    expect(id).toBe(2);
    expect(Buffer.byteLength(JSON.stringify(command()))).toBeLessThan(16_384);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(8_192);
    const canonical = await store.loadState(accountKey);
    expect(canonical.state.playerLedger.slice(1)).toEqual(source().playerLedger);
    expect(canonical.state.profiles).toEqual(source().profiles);
    expect(canonical.state.selfCheckIn).toEqual(source().selfCheckIn);
    expect(canonical.state.membershipQrTokens).toEqual(source().membershipQrTokens);
    expect(canonical.state.playerSessions).toEqual([]);
    const page = await changes.listManagementChanges(accountKey, 1, 50, Date.now(), undefined, ['waitlist.arrive', 'profile.checkIn']);
    expect(page.events).toMatchObject([{ revision: 2, kind: 'profile.checkIn', operationId: 'profile-entry', delta: result.delta }]);
    expect(Buffer.byteLength(JSON.stringify(page.events[0]))).toBeLessThanOrEqual(8_192);
    // No membership/identity/archive restriction was invented during extraction.
    expect(canonical.state.profiles[0]).toMatchObject({ archivedAt: source().profiles[0].archivedAt, membershipStatus: 'Expired', identityReviewStatus: 'Pending' });
  });

  it('updates the unique legacy relationship in its original game and preserves old optional fields/manual edits/name', async () => {
    const original = source();
    const interest = { id: 'legacy-interest', playerName: '  SYNTHETIC PLAYER  ', gameId: 'existing-game', status: 'Interested',
      timestamp: priorTime, interestedAt: priorTime, arrivedAt: priorTime, notes: 'Original note', expectedArrivalTime: '14:00',
      manualEdits: { notes: priorTime }, futureCanonicalField: 'preserved only in authority' };
    original.interests = [interest];
    await replace(original);
    let id = 0;
    const result = await execute(command('existing', { id: interest.id, gameId: interest.gameId, status: interest.status, timestamp: interest.timestamp }),
      { createId: () => `existing-generated-${++id}` });
    expect(id).toBe(1);
    expect(result.delta).toMatchObject({ interest: { mode: 'updated', record: { id: interest.id,
      gameId: interest.gameId, profileId: 'profile-1', status: 'Arrived', timestamp: nowTime } },
      ledgerEntry: { id: 'existing-generated-1', gameId: 'existing-game', playerName: 'Synthetic Player' } });
    expect(result.delta.interest.record).toEqual({ id: interest.id, profileId: 'profile-1', gameId: interest.gameId, status: 'Arrived', timestamp: nowTime });
    expect(result.delta.interest.record).not.toHaveProperty('futureCanonicalField');
    expect((await store.loadState(accountKey)).state.interests[0]).toEqual({ ...interest, profileId: 'profile-1', status: 'Arrived', timestamp: nowTime });
  });

  it('replays the original committed receipt after a lost response and rejects same identity with different content/type', async () => {
    const first = await execute();
    const retry = await execute(command(), { nowMs: () => Date.parse(nowTime) + 60_000, createId: () => 'must-not-run' });
    expect(retry).toEqual({ ...first, duplicate: true });
    expect((await store.loadState(accountKey)).state.playerLedger).toHaveLength(2);
    await expect(execute({ ...command(), profileId: 'other-profile' })).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });
    await expect(arrivals.executeManagementCommand({ protocol: 'management-commands-v1', accountKey, operationId: command().operationId,
      type: 'waitlist.arrive', interestId: 'other-interest', precondition: { gameId: 'preferred-game', status: 'Interested', timestamp: priorTime } }, accountKey))
      .rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    const database = await connection.getDatabase();
    await database.updateDocument(store.publicationPath(accountKey, 2), { status: 'published' });
    expect(await arrivals.lookupCommandReceipt(accountKey, command().operationId)).toMatchObject({ revision: 2, publication: { status: 'published' }, delta: first.delta });
  });

  it('matches the wrapper business noop for in-club/active-session relationships without inventing legacy timestamps or ledger effects', async () => {
    const cases = [
      { interests: [{ id: 'arrived', profileId: 'profile-1', playerName: 'Old Name', gameId: 'first-game', status: 'Arrived', timestamp: priorTime, interestedAt: priorTime, notes: '' }] },
      { interests: [{ id: 'seated', profileId: 'profile-1', playerName: 'Old Name', gameId: 'first-game', status: 'Seated', timestamp: priorTime, interestedAt: priorTime, notes: '' }] },
      { playerSessions: [{ id: 'session', profileId: 'profile-1', playerName: 'Old Name', gameId: 'first-game', tableId: 'table', seatedAt: priorTime }] },
      { playerSessions: [{ id: 'legacy-session', playerName: '  SYNTHETIC PLAYER  ', gameId: 'first-game', tableId: 'table', seatedAt: priorTime }] }
    ];
    for (let index = 0; index < cases.length; index += 1) {
      const original = { ...source(), ...cases[index] };
      await replace(original);
      const before = await store.loadState(accountKey);
      const result = await execute(command(`noop-${index}`));
      expect(result).toMatchObject({ status: 'committed', noop: true, revision: before.revision });
      expect(result).not.toHaveProperty('delta');
      const after = await store.loadState(accountKey);
      expect(after.revision).toBe(before.revision);
      expect(after.state).toEqual(before.state);
    }
  });

  it('retries unrelated global contention while persisting entity precondition conflicts as their original terminal result', async () => {
    const realSave = store.saveState;
    vi.spyOn(store, 'saveState').mockImplementationOnce(async (state, options) => {
      const current = await store.loadState(accountKey);
      await realSave({ ...current.state, unrelated: 'preserved' }, { expectedRevision: current.revision, mutationId: 'other-command' });
      return realSave(state, options);
    });
    expect(await execute()).toMatchObject({ status: 'committed', revision: 3 });
    expect((await store.loadState(accountKey)).state.unrelated).toBe('preserved');
    await replace(source());
    const stale = command('terminal-conflict', { id: 'missing', gameId: 'first-game', status: 'Interested', timestamp: priorTime });
    const result = await execute(stale);
    expect(result).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
    const changed = source();
    changed.interests = [{ ...stale.precondition.activeInterest, playerName: 'Synthetic Player', profileId: 'profile-1', interestedAt: priorTime, notes: '' }];
    await replace(changed);
    expect(await execute(stale)).toEqual({ ...result, duplicate: true });
    expect((await store.loadState(accountKey)).state.playerLedger).toHaveLength(1);
  });

  it('atomically cancels an in-flight command, and cancellation after commit returns the original business result', async () => {
    const realSave = store.saveState;
    vi.spyOn(store, 'saveState').mockImplementationOnce(async (state, options) => {
      expect(await service.cancelProfileCheckIn(command(), accountKey, command().operationId)).toMatchObject({ status: 'cancelled', duplicate: false });
      return realSave(state, options);
    });
    expect(await execute()).toMatchObject({ status: 'cancelled', code: 'COMMAND_CANCELLED', duplicate: true });
    expect((await store.loadState(accountKey)).state.playerLedger).toHaveLength(1);
    const committed = await execute(command('committed-first'));
    expect(await service.cancelProfileCheckIn(command('committed-first'), accountKey, 'committed-first')).toMatchObject({ status: 'committed', revision: committed.revision, delta: committed.delta });
    await expect(service.cancelProfileCheckIn({ ...command(), profileId: 'changed' }, accountKey, command().operationId)).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });

  it('rejects wrong tenants, forged authority/clock/game fields and complete multibyte envelopes above16KiB', async () => {
    await expect(service.executeProfileCheckIn(command(), 'other-club', { enablePrototype: true })).rejects.toMatchObject({ status: 403 });
    for (const input of [{ ...command(), staffRole: 'Owner' }, { ...command(), now: nowTime }, { ...command(), gameId: 'forged' },
      { ...command(), precondition: { ...command().precondition, activeSessionId: 'forged' } }]) {
      await expect(execute(input)).rejects.toMatchObject({ status: 400, code: 'MANAGEMENT_COMMAND_INVALID' });
    }
    await expect(execute({ ...command(), extra: '♠'.repeat(6_000) })).rejects.toMatchObject({ status: 413 });
    const corrupt = source(); corrupt.settings.pilotAccess.licenseId = 'wrong-state-tenant';
    const database = await connection.getDatabase();
    const zlib = require('zlib');
    const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(corrupt)));
    await database.updateDocument(`${store.accountPath(accountKey)}/stateChunks/000000000001_0000`, { payload: compressed });
    await expect(execute(command('corrupt-tenant'))).rejects.toMatchObject({ status: 403, code: 'MANAGEMENT_COMMAND_TENANT' });
    expect(await database.getDocument(store.accountPath('wrong-state-tenant'))).toBeNull();
  });

  it('rejects ambiguous duplicate stable IDs without replacing either existing record', async () => {
    const duplicateProfiles = source(); duplicateProfiles.profiles.push({ ...duplicateProfiles.profiles[0], name: 'Different Player' });
    await replace(duplicateProfiles);
    expect(await execute(command('duplicate-profile'))).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
    const duplicateInterest = source();
    const existing = { id: 'same-id', profileId: 'profile-1', playerName: 'Synthetic Player', gameId: 'first-game', status: 'Interested', timestamp: priorTime, interestedAt: priorTime, notes: 'first' };
    duplicateInterest.interests = [existing, { ...existing, profileId: 'another-profile', notes: 'second' }];
    await replace(duplicateInterest);
    expect(await execute(command('duplicate-interest', { id: existing.id, gameId: existing.gameId, status: existing.status, timestamp: existing.timestamp })))
      .toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
    expect((await store.loadState(accountKey)).state.interests).toEqual(duplicateInterest.interests);
  });

  it('checks deletion markers transactionally and never replays private historical deltas below the privacy floor', async () => {
    const database = await connection.getDatabase();
    await database.setDocument(playerDeletionMarkerPath('profile-1'), { deleted: true });
    expect(await execute(command('deleted-player'))).toMatchObject({ status: 'conflict', code: 'COMMAND_PRIVACY_BLOCKED' });
    await database.deleteDocument(playerDeletionMarkerPath('profile-1'));
    const first = await execute();
    const canonical = await store.loadState(accountKey);
    await store.saveState({ ...canonical.state, profiles: [], interests: [], playerLedger: [] }, {
      expectedRevision: canonical.revision, mutationId: 'privacy', invalidatePriorRevisions: true
    });
    await expect(execute()).rejects.toMatchObject({ status: 409, code: 'COMMAND_CHECKPOINT_REQUIRED', operationStatus: 'committed', revision: first.revision });
    await store.invalidateAccountStateHistory(accountKey, 3);
    const receipt = await store.loadGlobalMutationReceipt(arrivals.commandScope(accountKey, command().operationId));
    expect(receipt.result).not.toHaveProperty('delta');
    expect(receipt.privacyInvalidated).toBe(true);
  });

  it('omits oversized retained notes/manual edits from ordinary check-in and bounds only new result metadata/source growth', async () => {
    const large = source();
    const interest = { id: 'large-note', profileId: 'profile-1', playerName: 'Synthetic Player', gameId: 'first-game', status: 'Interested',
      timestamp: priorTime, interestedAt: priorTime, notes: '♠'.repeat(3_000), manualEdits: { notes: '♠'.repeat(3_000) } };
    large.interests = [interest];
    await replace(large);
    const input = command('large-result', { id: interest.id, gameId: interest.gameId, status: interest.status, timestamp: interest.timestamp });
    const committed = await execute(input);
    expect(committed.status).toBe('committed');
    expect(Buffer.byteLength(JSON.stringify(committed))).toBeLessThan(8_192);
    expect(committed.delta.interest.record).toEqual({ id: interest.id, profileId: 'profile-1', gameId: 'first-game',
      status: 'Arrived', timestamp: nowTime, arrivedAt: nowTime });
    expect((await store.loadState(accountKey)).state.interests[0]).toEqual({ ...interest, status: 'Arrived', timestamp: nowTime, arrivedAt: nowTime });
    const oversized = source(); oversized.profiles[0].name = '♠'.repeat(3_000);
    await replace(oversized);
    const before = await store.loadState(accountKey);
    await expect(execute(command('new-result-limit'))).rejects.toMatchObject({ status: 413, code: 'MANAGEMENT_EVENT_LIMIT' });
    expect((await store.loadState(accountKey)).revision).toBe(before.revision);
    expect(await store.loadGlobalMutationReceipt(arrivals.commandScope(accountKey, 'new-result-limit'))).toBeNull();
    const nearLimit = source(); nearLimit.playerLedger[0].note = '';
    nearLimit.playerLedger[0].note = 'x'.repeat(33_554_432 - Buffer.byteLength(JSON.stringify(nearLimit)) - 1);
    await replace(nearLimit);
    const nearRevision = (await store.loadState(accountKey)).revision;
    await expect(execute(command('source-growth'))).rejects.toMatchObject({ status: 413, code: 'MANAGEMENT_STORAGE_LIMIT' });
    expect((await store.loadState(accountKey)).revision).toBe(nearRevision);
  });

  it('shares the bounded allocation budget and requires its type-specific flag, while preserving original receipts when disabled', async () => {
    expect(service.profileCheckInDescriptor).toEqual({ type: 'profile.checkIn', protocol: 'management-commands-v1', enabled: false, onlineOnly: true });
    vi.stubEnv('ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS', '');
    await expect(execute()).rejects.toMatchObject({ status: 503, code: 'MANAGEMENT_COMMAND_TYPE_DISABLED' });
    vi.stubEnv('ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS', accountKey);
    /** @type {() => void} */
    let release = () => { throw new Error('Expected to acquire the allocation before testing contention.'); };
    const held = withBoundedStateAllocation(() => new Promise((resolve) => { release = () => resolve(undefined); }));
    try { await expect(execute()).rejects.toMatchObject({ status: 429, code: 'MANAGEMENT_COMMAND_BUSY' }); }
    finally { release(); await held; }
    const first = await execute();
    vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', '');
    expect(await service.executeProfileCheckIn(command(), accountKey)).toEqual({ ...first, duplicate: true });
    await expect(execute(command('disabled-new'))).rejects.toMatchObject({ status: 503 });
  });

  it('sends only newly filled lifecycle dates and the constant note when updating an empty legacy interest', async () => {
    const original = source();
    const interest = { id: 'empty-interest', profileId: 'profile-1', playerName: 'Legacy Name', gameId: 'first-game',
      status: 'Interested', timestamp: priorTime, notes: '', manualEdits: { retained: priorTime } };
    original.interests = [interest];
    await replace(original);
    const result = await execute(command('filled-dates', { id: interest.id, gameId: interest.gameId, status: interest.status, timestamp: interest.timestamp }));
    expect(result.delta.interest).toEqual({ mode: 'updated', record: { id: interest.id, profileId: 'profile-1', gameId: 'first-game',
      status: 'Arrived', timestamp: nowTime, interestedAt: nowTime, arrivedAt: nowTime, notes: 'Checked in at club entry' } });
    expect((await store.loadState(accountKey)).state.interests[0]).toEqual({ ...interest, status: 'Arrived', timestamp: nowTime,
      interestedAt: nowTime, arrivedAt: nowTime, notes: 'Checked in at club entry' });
  });
});
