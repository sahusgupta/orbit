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
/** @type {typeof import('./shared/managementSeatAllocation.mjs', {with:{'resolution-mode':'import'}})} */
let allocation;
/** @type {typeof import('./shared/managementSessionMovementShadow.mjs', {with:{'resolution-mode':'import'}})} */
let shadow;
beforeAll(async () => { allocation = await import('./shared/managementSeatAllocation.mjs'); shadow = await import('./shared/managementSessionMovementShadow.mjs'); });
const accountKey = 'capacity-identity-club', old = '2026-11-04T12:00:00.000Z';
const source = () => {
  /** @type {import('./shared/managementRecordingTypes.mjs', {with:{'resolution-mode':'import'}}).RecordingTable[]} */
  const sessions = [
    { id: 'source', gameId: 'game-one', label: 'Source', status: 'Running', maxSeats: 8, seatsFilled: 2, startedAt: old, tags: [] },
    { id: 'target', gameId: 'game-target', label: 'Target', status: 'Forming', maxSeats: 8, physicalTableId: 'physical', seatsFilled: 0, startedAt: '', tags: [] },
    { id: 'unrelated', gameId: 'unsupported-alias', label: 'Unrelated', status: 'Closed', maxSeats: 10, seatsFilled: 0, startedAt: old, tags: [] }
  ];
  /** @type {import('./shared/managementRecordingTypes.mjs', {with:{'resolution-mode':'import'}}).RecordingSession[]} */
  const playerSessions = [
    { id: 'moving', profileId: 'profile', gameId: 'game-one', tableId: 'source', playerName: 'Synthetic Moving', seatedAt: old, seatNumber: 8, timePurchasedMinutes: 45.5 },
    { id: 'unassigned', gameId: 'game-one', tableId: 'source', playerName: 'Synthetic Peer', seatedAt: old },
    { id: 'unrelated', gameId: '1-2-nlh', tableId: 'unrelated', playerName: 'Synthetic Unrelated', seatedAt: old }
  ];
  /** @type {{pilotAccess:{licenseId:string},defaultTableCap?:number,collectionProfiles:[]}} */
  const settings = { pilotAccess: { licenseId: accountKey }, defaultTableCap: 8, collectionProfiles: [] };
  return { games: [{ id: 'game-one', name: '1/2 NLH', maxSeats: 8 }, { id: 'game-target', name: 'Target Synthetic Omaha', maxSeats: 8 }],
    physicalTables: [{ id: 'physical', maxSeats: 8 }], settings, sessions, playerSessions, profiles: [{ id: 'profile', name: 'Synthetic Moving' }],
    interests: [], tableEvents: [], correctionLog: [], buyIns: [], playerLedger: [], timeFeeLogs: [] };
};
const observation = row => Object.fromEntries(['tableId', 'gameId', 'seatedAt', 'profileId', 'leftAt', 'seatNumber'].filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]));
const tableObservation = (state, tableId) => {
  const row = state.sessions.find(item => item.id === tableId), logical = allocation.createLogicalSeatAllocationState(state, [tableId]).sessions.find(item => item.id === tableId);
  return { gameId: row.gameId, status: row.status, maxSeats: row.maxSeats, allocationCapacity: logical.maxSeats };
};
const commandFor = (state, operationId = 'move') => ({ protocol: 'management-commands-v1', accountKey, operationId, type: 'session.move', playerSessionId: 'moving',
  targetTableId: 'target', preferredSourceSeat: 8, precondition: { session: observation(state.playerSessions[0]), sourceTable: tableObservation(state, 'source'), targetTable: tableObservation(state, 'target') } });
const correctionFor = (state, operationId = 'correct') => ({ protocol: 'management-commands-v1', accountKey, operationId, type: 'session.seat.correct', playerSessionId: 'moving', seatNumber: 4,
  precondition: { session: observation(state.playerSessions[0]), table: tableObservation(state, 'source') } });
const execute = command => command.type === 'session.move' ? move.executeRegisteredSessionMove(command, accountKey) : correct.executeRegisteredSessionSeatCorrection(command, accountKey);
async function replace(state) { const before = await store.loadState(accountKey); return store.saveState(state, { expectedRevision: before.revision, mutationId: `setup-${before.revision}` }); }
beforeEach(async () => {
  expect(connection.getDatabaseStatus().mode).toBe('memory-test'); await connection.resetDatabaseForTests();
  vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', accountKey); vi.stubEnv('ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS', accountKey); vi.stubEnv('ORBIT_MANAGEMENT_SEAT_CORRECTION_ACCOUNTS', accountKey);
  await store.saveState(source(), { expectedRevision: 0, mutationId: 'seed' });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('observed logical allocation capacity', () => {
  it.each(['missing', 'zero', 'fraction', 'string', 'unknown', 'array'])('strictly rejects %s capacity on every nonnull table observation before receipt creation', async kind => {
    const malformed = kind === 'missing' ? undefined : kind === 'zero' ? 0 : kind === 'fraction' ? 6.5 : kind === 'string' ? '8' : kind === 'unknown' ? 12 : [8];
    for (const field of ['sourceTable', 'targetTable', 'table']) {
      const command = field === 'table' ? correctionFor(source(), `invalid-${field}`) : commandFor(source(), `invalid-${field}`);
      if (kind === 'missing') delete command.precondition[field].allocationCapacity;
      else command.precondition[field].allocationCapacity = malformed;
      await expect(execute(command)).rejects.toMatchObject({ status: 400, code: 'MANAGEMENT_COMMAND_INVALID' });
      await expect(runtime.lookupCommandReceipt(accountKey, command.operationId)).rejects.toMatchObject({ status: 404 });
    }
    expect((await store.loadState(accountKey)).revision).toBe(1);
  });
  it.each(['target-game', 'target-physical', 'target-default', 'source-game', 'correction-game'])('retains a durable %s capacity conflict during real CAS admission before clocks, slot anchoring or business publication', async kind => {
    const before = source();
    if (kind === 'target-default') delete before.games[1].maxSeats;
    await replace(before);
    const command = kind === 'correction-game' ? correctionFor(before, kind) : commandFor(before, kind), serialized = JSON.stringify(command);
    const original = store.saveState; let changedState;
    vi.spyOn(store, 'saveState').mockImplementationOnce(async (incoming, options) => {
      const current = await store.loadState(accountKey), changed = structuredClone(current.state);
      if (kind === 'target-game') changed.games[1].maxSeats = 6;
      if (kind === 'target-physical') changed.physicalTables[0].maxSeats = 6;
      if (kind === 'target-default') changed.settings.defaultTableCap = 6;
      if (kind === 'source-game' || kind === 'correction-game') changed.games[0].maxSeats = 6;
      changedState = changed; await original(changed, { expectedRevision: current.revision, mutationId: 'independent-capacity' });
      return original(incoming, options);
    });
    const clock = vi.fn(() => { throw Error('A changed allocation observation must not request a business clock/ID.'); });
    const first = kind === 'correction-game' ? await correct.executeRegisteredSessionSeatCorrection(command, accountKey, { nowIso: clock, createId: clock })
      : await move.executeRegisteredSessionMove(command, accountKey, { nowIso: clock, createId: clock });
    expect(first).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT', revision: 3 }); expect(first).not.toHaveProperty('delta'); expect(clock).not.toHaveBeenCalled();
    expect((await store.loadState(accountKey)).state).toEqual(changedState); expect((await store.loadState(accountKey)).state.playerSessions[1]).not.toHaveProperty('seatNumber');
    expect(JSON.stringify(command)).toBe(serialized); expect(await execute(command)).toMatchObject({ ...first, duplicate: true });
    const database = await connection.getDatabase(); expect(await database.getDocument(store.publicationPath(accountKey, 4))).toBeNull();
    expect(await database.getDocument(changes.changePath(accountKey, 4))).toBeNull();
  });
  it('allows benign current metadata and fractional raw values when the derived capacity observation remains eight', async () => {
    const observed = source(); observed.sessions[1].maxSeats = 7.5; await replace(observed);
    const command = commandFor(observed), current = structuredClone(observed);
    current.games[1].name = 'Renamed Synthetic'; current.games[1].maxSeats = 7; current.physicalTables[0].maxSeats = 7;
    current.sessions[1].label = 'Renamed Target'; current.sessions[1].status = 'Running'; await replace(current);
    const result = await execute(command); expect(result).toMatchObject({ status: 'committed', delta: { session: { seatNumber: 8 } } });
    expect((await store.loadState(accountKey)).state.sessions[1]).toMatchObject({ maxSeats: 7.5, label: 'Renamed Target', status: 'Running' });
  });
  it('retains the minimal same-table no-op and explicit missing-source contract without inspecting an unrelated capacity', async () => {
    const before = source(), command = commandFor(before); command.targetTableId = 'source'; command.precondition.targetTable = { ...command.precondition.sourceTable };
    before.games[0].maxSeats = 6; await replace(before);
    expect(await execute(command)).toMatchObject({ status: 'committed', noop: true }); expect((await store.loadState(accountKey)).state.playerSessions[1]).not.toHaveProperty('seatNumber');
    const missing = source(); missing.sessions = missing.sessions.filter(row => row.id !== 'source'); await replace(missing);
    const absent = { ...commandFor(source(), 'absent-source'), precondition: { session: observation(missing.playerSessions[0]), sourceTable: null, targetTable: tableObservation(missing, 'target') } };
    expect(await execute(absent)).toMatchObject({ status: 'committed', delta: { tableEvent: { note: 'Synthetic Moving moved from unknown table to Target' } } });
  });
});

describe('selected raw game identity stability', () => {
  it('shares the exact existing resolver fallbacks without rewriting aliases or unrelated IDs', () => {
    const games = source().games;
    expect(shadow.movementGameIdsSupported(games, 'game-one', ['game-one', 'game-target'])).toBe(true);
    expect(shadow.movementGameIdsSupported(games, '1-2-nlh', ['game-target'])).toBe(false);
    expect(shadow.movementGameIdsSupported(games, 'game-one', ['1-2-nlh'])).toBe(false);
    expect(shadow.movementGameIdsSupported(games, 'unmatched-session', ['game-target'])).toBe(false);
    expect(shadow.movementGameIdsSupported(games, 'game-one', ['unmatched-table'])).toBe(true);
  });
  it.each(['selected', 'source', 'target', 'correction'])('rejects a schema-valid %s game alias before effect clocks and normalization, retaining the original conflict', async kind => {
    const current = source();
    if (kind === 'selected') current.playerSessions[0].gameId = '1-2-nlh';
    if (kind === 'source' || kind === 'correction') current.sessions[0].gameId = '1-2-nlh';
    if (kind === 'target') current.sessions[1].gameId = '1-2-nlh';
    await replace(current); const command = kind === 'correction' ? correctionFor(current, kind) : commandFor(current, kind);
    const clock = vi.fn(() => { throw Error('Unsupported game identity must not request a business clock/ID.'); });
    const first = kind === 'correction' ? await correct.executeRegisteredSessionSeatCorrection(command, accountKey, { nowIso: clock, createId: clock })
      : await move.executeRegisteredSessionMove(command, accountKey, { nowIso: clock, createId: clock });
    expect(first).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' }); expect(first).not.toHaveProperty('delta'); expect(clock).not.toHaveBeenCalled();
    expect((await store.loadState(accountKey)).state).toEqual(current); expect(await execute(command)).toMatchObject({ ...first, duplicate: true });
    const database = await connection.getDatabase(); expect(await database.getDocument(store.publicationPath(accountKey, 3))).toBeNull();
  });
  it('does not gate unrelated alias rows or change canonical cross-game session/financial history', async () => {
    const current = source(); current.playerLedger = [{ id: 'retained', amount: 75.005, note: '♠'.repeat(700_000) }]; await replace(current);
    const result = await execute(commandFor(current)); expect(result).toMatchObject({ status: 'committed', delta: { session: { gameId: 'game-one', tableId: 'target', seatNumber: 8 } } });
    const after = (await store.loadState(accountKey)).state; expect(after.playerSessions[2]).toEqual(current.playerSessions[2]); expect(after.sessions[2]).toEqual(current.sessions[2]);
    expect(after.playerLedger).toEqual(current.playerLedger); expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(8192);
  });
});
