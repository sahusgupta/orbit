import { createRequire } from 'node:module';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { process.env.ORBIT_FIRESTORE_MEMORY = 'true'; });
const require = createRequire(__filename);
const store = require('./db/state');
const connection = require('./db/connection');
const move = require('./sessionMoveCommandService');
const correct = require('./sessionSeatCorrectionCommandService');
const runtime = require('./managementCommandRuntime');
const changes = require('./db/managementChanges');
const { playerDeletionMarkerPath } = require('./playerDeletionGuard');
/** @type {typeof import('./shared/managementSeatNormalizationRecipe.mjs', {with:{'resolution-mode':'import'}})} */
let recipe;
/** @type {typeof import('./shared/managementSeatAllocation.mjs', {with:{'resolution-mode':'import'}})} */
let allocation;
/** @type {typeof import('./shared/managementSessionMovement.mjs', {with:{'resolution-mode':'import'}})} */
let movement;
beforeAll(async () => {
  recipe = await import('./shared/managementSeatNormalizationRecipe.mjs');
  allocation = await import('./shared/managementSeatAllocation.mjs');
  movement = await import('./shared/managementSessionMovement.mjs');
});
const accountKey = 'seat-recipe-club', old = '2026-11-04T12:00:00.000Z';
const source = () => {
  /** @type {import('./shared/managementRecordingTypes.mjs', {with:{'resolution-mode':'import'}}).RecordingSession[]} */
  const playerSessions = [
    { id: 'moving', profileId: 'profile', playerName: 'Synthetic Moving', tableId: 'source', gameId: 'game', seatNumber: 1, seatedAt: old, timePurchasedMinutes: 45.5, manualEdits: { notes: old } },
    { id: 'unassigned', profileId: 'other-profile', playerName: 'Synthetic Unassigned', tableId: 'source', gameId: 'game', seatedAt: old, timeRemainingMinutes: 4.25 },
    { id: 'closed', playerName: 'Synthetic Closed', tableId: 'source', gameId: 'game', seatedAt: old, leftAt: old },
    { id: 'unrelated', playerName: 'Synthetic Unrelated', tableId: 'unrelated', gameId: 'game', seatedAt: old }
  ];
  /** @type {import('./shared/managementRecordingTypes.mjs', {with:{'resolution-mode':'import'}}).RecordingTable[]} */
  const sessions = [
    { id: 'source', gameId: 'game', label: 'Source', status: 'Running', maxSeats: 8, seatsFilled: 2, startedAt: old, tags: [] },
    { id: 'target', gameId: 'game', label: 'Target', status: 'Running', maxSeats: 8, seatsFilled: 0, startedAt: old, tags: [] },
    { id: 'unrelated', gameId: 'game', label: 'Other', status: 'Running', maxSeats: 8, seatsFilled: 1, startedAt: old, tags: [] }
  ];
  /** @type {import('./shared/managementRecordingTypes.mjs', {with:{'resolution-mode':'import'}}).RecordingTableEvent[]} */
  const tableEvents = [];
  const correctionLog = [];
  /** @type {{pilotAccess:{licenseId:string},collectionProfiles:[],defaultHourlyFee:number,defaultTableCap?:number}} */
  const settings = { pilotAccess: { licenseId: accountKey }, collectionProfiles: [], defaultHourlyFee: 12 };
  return { games: [{ id: 'game', name: 'Synthetic Game', maxSeats: 8 }], profiles: [{ id: 'profile', name: 'Synthetic Moving', orbitPlayerId: 'orbit-profile' }],
    playerSessions, sessions, tableEvents, correctionLog, buyIns: [], playerLedger: [], timeFeeLogs: [], interests: [],
    settings, selfCheckIn: { retained: true } };
};
const observation = row => Object.fromEntries(['tableId', 'gameId', 'seatedAt', 'profileId', 'leftAt', 'seatNumber'].filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]));
const tableObservation = (row, state) => ({ gameId: row.gameId, status: row.status, maxSeats: row.maxSeats,
  allocationCapacity: allocation.createLogicalSeatAllocationState(state, [row.id]).sessions.find(item => item.id === row.id)?.maxSeats });
const moveCommand = (state, operationId = 'move', targetTableId = 'target', preferredSourceSeat = 1) => {
  const selected = state.playerSessions.find(row => row.id === 'moving');
  return { protocol: 'management-commands-v1', accountKey, operationId, type: 'session.move', playerSessionId: 'moving', targetTableId, preferredSourceSeat,
    precondition: { session: observation(selected), sourceTable: tableObservation(state.sessions.find(row => row.id === selected.tableId), state),
      targetTable: tableObservation(state.sessions.find(row => row.id === targetTableId), state) } };
};
const correctCommand = state => ({ protocol: 'management-commands-v1', accountKey, operationId: 'correct', type: 'session.seat.correct', playerSessionId: 'moving', seatNumber: 3,
  precondition: { session: observation(state.playerSessions[0]), table: tableObservation(state.sessions[0], state) } });
const clock = (label = 'generated') => { const calls = []; let tick = 0; return { calls,
  nowIso: () => { calls.push('iso'); return new Date(Date.parse(old) + ++tick).toISOString(); },
  createId: () => { calls.push('id'); return label; } }; };
const execute = (command, options = {}) => move.executeRegisteredSessionMove(command, accountKey, options);
async function replace(state) { const current = await store.loadState(accountKey); return store.saveState(state, { expectedRevision: current.revision, mutationId: `setup-${current.revision}` }); }
beforeEach(async () => {
  expect(connection.getDatabaseStatus().mode).toBe('memory-test'); await connection.resetDatabaseForTests();
  vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', accountKey); vi.stubEnv('ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS', accountKey); vi.stubEnv('ORBIT_MANAGEMENT_SEAT_CORRECTION_ACCOUNTS', accountKey);
  await store.saveState(source(), { expectedRevision: 0, mutationId: 'seed' });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('versioned active seat assignment canonicalization', () => {
  it('anchors only changed active scoped slots, retaining closed/history/raw capacities and other references', () => {
    const raw = source(), snapshot = structuredClone(raw); raw.sessions[0].maxSeats = 2.5;
    const prepared = recipe.canonicalizeSeatAssignments(raw, ['source', 'target']);
    expect(prepared.normalization).toEqual({ protocol: 'management-seat-slots-v1', tableIds: ['source', 'target'] });
    expect(prepared.state.playerSessions[1]).toEqual({ ...raw.playerSessions[1], seatNumber: 2 });
    for (const index of [0, 2, 3]) expect(prepared.state.playerSessions[index]).toBe(raw.playerSessions[index]);
    for (const key of Object.keys(raw).filter(key => key !== 'playerSessions')) expect(prepared.state[key]).toBe(raw[key]);
    expect(prepared.state.sessions[0].maxSeats).toBe(2.5); expect(prepared.allocationState.sessions[0].maxSeats).toBe(8);
    expect(prepared.allocationState.playerSessions[1].seatNumber).toBe(2); snapshot.sessions[0].maxSeats = 2.5; expect(raw).toEqual(snapshot);
  });
  it('omits the recipe and preserves the raw state reference when affected assignments already match', () => {
    const raw = source(); raw.playerSessions[1].seatNumber = 2;
    const prepared = recipe.canonicalizeSeatAssignments(raw, ['source']);
    expect(prepared).not.toHaveProperty('normalization'); expect(prepared.state).toBe(raw);
    expect(prepared.state.playerSessions[2]).not.toHaveProperty('seatNumber'); expect(prepared.state.playerSessions[3]).not.toHaveProperty('seatNumber');
  });
  it.each([0, -0.5, 1, 1.5])('anchors malformed or duplicate active slot %s by the frozen normalizer', seatNumber => {
    const raw = source(); raw.playerSessions[1].seatNumber = seatNumber;
    expect(recipe.canonicalizeSeatAssignments(raw, ['source']).state.playerSessions[1].seatNumber).toBe(2);
  });
  it('deduplicates source-first scope and rejects empty or more-than-two-table input without a recipe', () => {
    expect(recipe.canonicalizeSeatAssignments(source(), ['source', 'source']).normalization?.tableIds).toEqual(['source']);
    for (const ids of [[], [''], ['source', 'target', 'unrelated']]) expect(() => recipe.canonicalizeSeatAssignments(source(), ids)).toThrow(TypeError);
  });
});

describe('atomic bounded movement recipe effects', () => {
  it('matches legacy persisted seats through two actual successive moves and preserves >2MB financial history', async () => {
    const raw = source(); raw.playerLedger = [{ id: 'retained', note: '♠'.repeat(700_000), amount: 75.005 }]; await replace(raw);
    const legacyView = allocation.createLogicalSeatAllocationState(raw, ['source', 'target']);
    const legacyFirst = movement.movePlayerToTable(legacyView, legacyView.playerSessions[0], 'target', clock('first'));
    if (!legacyFirst.ok) throw Error('Legacy first move must succeed.');
    const firstClock = clock('first'), firstCommand = moveCommand(raw), first = await execute(firstCommand, firstClock);
    expect(first.delta.normalization).toEqual({ protocol: 'management-seat-slots-v1', tableIds: ['source', 'target'] });
    const afterFirst = (await store.loadState(accountKey)).state;
    expect(afterFirst.playerSessions.map(row => row.seatNumber)).toEqual(legacyFirst.state.playerSessions.map(row => row.seatNumber));
    expect(afterFirst.playerSessions[1]).toEqual({ ...raw.playerSessions[1], seatNumber: 2 });
    expect(afterFirst.playerSessions[2]).toEqual(raw.playerSessions[2]); expect(afterFirst.playerLedger).toEqual(raw.playerLedger);
    const legacySecond = movement.movePlayerToTable(legacyFirst.state, legacyFirst.state.playerSessions[0], 'source', clock('second'));
    if (!legacySecond.ok) throw Error('Legacy return move must succeed.');
    const second = await execute(moveCommand(afterFirst, 'return', 'source'), clock('second'));
    expect(second.delta).not.toHaveProperty('normalization'); const afterSecond = (await store.loadState(accountKey)).state;
    expect(afterSecond.playerSessions.map(row => row.seatNumber)).toEqual(legacySecond.state.playerSessions.map(row => row.seatNumber));
    expect(afterSecond.playerSessions.map(row => row.tableId)).toEqual(legacySecond.state.playerSessions.map(row => row.tableId));
    expect(afterSecond.tableEvents).toEqual(legacySecond.state.tableEvents); expect(firstClock.calls).toEqual(['iso', 'iso', 'id', 'iso']);
    expect(afterSecond.playerLedger).toEqual(raw.playerLedger); expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(8192);
    const page = await changes.listManagementChanges(accountKey, first.revision - 1, 50, Date.now(), undefined, ['session.move']);
    expect(page.events).toMatchObject([{ delta: { normalization: first.delta.normalization } }, { delta: { session: { seatNumber: 1 } } }]);
  });
  it('replays the immutable original recipe after later state changes or disabled flags without normalizing twice', async () => {
    const command = moveCommand(source()), first = await execute(command, clock()), after = await store.loadState(accountKey);
    const altered = structuredClone(after.state); delete altered.playerSessions[1].seatNumber; await replace(altered);
    vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', ''); vi.stubEnv('ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS', '');
    expect(await execute(command)).toMatchObject({ ...first, duplicate: true });
    expect(await move.cancelRegisteredSessionMove(command, accountKey, command.operationId)).toMatchObject({ ...first, duplicate: true });
    expect((await store.loadState(accountKey)).state.playerSessions[1]).not.toHaveProperty('seatNumber');
  });
  it('checks raw observations before canonicalizing and retains a conflict without any slot or business write', async () => {
    const raw = source(), command = moveCommand(raw); command.precondition.session.seatNumber = 5;
    const result = await execute(command); expect(result).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT', revision: 1 });
    expect(result).not.toHaveProperty('delta'); expect((await store.loadState(accountKey)).state).toEqual(raw);
  });
  it('normalizes current independent occupancy inside the CAS retry rather than overwriting its rows', async () => {
    const raw = source(), original = store.saveState;
    vi.spyOn(store, 'saveState').mockImplementationOnce(async (incoming, options) => {
      const current = await store.loadState(accountKey); await original({ ...current.state, playerSessions: [...current.state.playerSessions,
        { ...raw.playerSessions[0], id: 'late-arrival', profileId: 'late-profile', tableId: 'target', seatNumber: 1 }] }, { expectedRevision: current.revision, mutationId: 'independent' });
      return original(incoming, options);
    });
    const first = await execute(moveCommand(raw)); expect(first).toMatchObject({ status: 'committed', revision: 3, delta: { session: { seatNumber: 2 } } });
    const after = (await store.loadState(accountKey)).state;
    expect(after.playerSessions[1].seatNumber).toBe(2); expect(after.playerSessions.at(-1)).toEqual({ ...raw.playerSessions[0], id: 'late-arrival', profileId: 'late-profile', tableId: 'target', seatNumber: 1 });
  });
  it('keeps exact-slot correction scope to one table and preserves every unrelated/closed field and reference', async () => {
    const raw = source(), result = await correct.executeRegisteredSessionSeatCorrection(correctCommand(raw), accountKey, clock());
    expect(result).toMatchObject({ status: 'committed', delta: { normalization: { protocol: 'management-seat-slots-v1', tableIds: ['source'] }, session: { seatNumber: 3 } } });
    const after = (await store.loadState(accountKey)).state; expect(after.playerSessions[1]).toEqual({ ...raw.playerSessions[1], seatNumber: 2 });
    expect(after.playerSessions[2]).toEqual(raw.playerSessions[2]); expect(after.playerSessions[3]).toEqual(raw.playerSessions[3]); expect(after.sessions).toEqual(raw.sessions);
  });
  it('does not canonicalize on same-table no-op, cancelled work, or privacy-blocked work', async () => {
    const raw = source(), noOp = await execute(moveCommand(raw, 'same', 'source'));
    expect(noOp).toMatchObject({ status: 'committed', noop: true, revision: 1 }); expect(noOp).not.toHaveProperty('delta');
    const cancelled = moveCommand(raw, 'cancelled'); expect(await move.cancelRegisteredSessionMove(cancelled, accountKey, cancelled.operationId)).toMatchObject({ status: 'cancelled' });
    expect(await execute(cancelled)).toMatchObject({ status: 'cancelled', duplicate: true });
    const database = await connection.getDatabase(); await database.setDocument(playerDeletionMarkerPath('orbit-profile'), { status: 'blocked' });
    expect(await execute(moveCommand(raw, 'privacy'))).toMatchObject({ status: 'conflict', code: 'COMMAND_PRIVACY_BLOCKED' });
    expect((await store.loadState(accountKey)).state).toEqual(raw);
  });
  it('rolls back recipe canonicalization with the original effect when event/source admission fails', async () => {
    const raw = source(); raw.playerSessions[0].playerName = '♠'.repeat(3000); await replace(raw); const before = await store.loadState(accountKey);
    await expect(execute(moveCommand(raw, 'too-large'))).rejects.toMatchObject({ status: 413, code: 'MANAGEMENT_EVENT_LIMIT' });
    expect(await store.loadState(accountKey)).toEqual(before); await expect(runtime.lookupCommandReceipt(accountKey, 'too-large')).rejects.toMatchObject({ status: 404 });
    vi.spyOn(store, 'saveState').mockRejectedValueOnce(Object.assign(Error('Synthetic source limit'), { code: 'STATE_SOURCE_LIMIT' }));
    await expect(execute(moveCommand(raw, 'source-limit'))).rejects.toMatchObject({ status: 413, code: 'MANAGEMENT_STORAGE_LIMIT' });
    expect((await store.loadState(accountKey)).state).toEqual(raw);
  });
  it('does not expose the historical normalization recipe below the current privacy floor', async () => {
    const command = moveCommand(source()), first = await execute(command); const database = await connection.getDatabase();
    await database.updateDocument(store.accountPath(accountKey), { minimumPublishableRevision: first.revision + 1 });
    await expect(runtime.lookupCommandReceipt(accountKey, command.operationId)).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_REQUIRED', operationStatus: 'committed' });
    await expect(execute(command)).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_REQUIRED' });
  });
});
