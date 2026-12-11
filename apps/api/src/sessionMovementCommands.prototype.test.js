import { createRequire } from 'node:module';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { process.env.ORBIT_FIRESTORE_MEMORY = 'true'; });
const require = createRequire(__filename);
const move = require('./sessionMoveCommandService');
const correct = require('./sessionSeatCorrectionCommandService');
const runtime = require('./managementCommandRuntime');
const store = require('./db/state');
const connection = require('./db/connection');
const changes = require('./db/managementChanges');
const protocol = require('./db/managementProtocol');
const { playerDeletionMarkerPath } = require('./playerDeletionGuard');
const { withBoundedStateAllocation } = require('./db/stateResourceBudget');
/** @type {typeof import('./shared/managementSeatAllocation.mjs', {with:{'resolution-mode':'import'}})} */
let allocation;
beforeAll(async () => { allocation = await import('./shared/managementSeatAllocation.mjs'); });
const accountKey = 'movement-prototype-club', old = '2026-11-04T12:00:00.000Z', now = '2026-11-04T13:00:00.000Z';
const options = { enableUnregisteredPrototype: true, nowMs: () => Date.parse(now) };
const source = () => ({
  games: [{ id: 'original-game', name: 'Original' }, { id: 'target-game', name: 'Target' }],
  profiles: [{ id: 'profile', name: 'Canonical Current', orbitPlayerId: 'orbit-player' }], interests: [],
  sessions: [{ id: 'source', gameId: 'original-game', label: 'Source', status: 'Running', maxSeats: 8, seatsFilled: 2, tags: [], startedAt: old },
    { id: 'target', gameId: 'target-game', label: 'Target', status: 'Forming', maxSeats: 8, seatsFilled: 1, tags: [], startedAt: '' }],
  playerSessions: [{ id: 'moving', profileId: 'profile', playerName: 'Canonical Session Name', tableId: 'source', gameId: 'original-game', seatNumber: 2, seatedAt: old,
    timePurchasedMinutes: 60.5, timeRemainingMinutes: 17.25, lastTimeTickAt: old, timeFeeEnabled: true, manualEdits: { notes: old } },
  { id: 'source-peer', profileId: 'source-peer-profile', playerName: 'Source Peer', tableId: 'source', gameId: 'original-game', seatNumber: 4, seatedAt: old },
  { id: 'target-peer', profileId: 'target-peer-profile', playerName: 'Target Peer', tableId: 'target', gameId: 'target-game', seatNumber: 2, seatedAt: old }],
  buyIns: [], playerLedger: [], timeFeeLogs: [], tableEvents: [], correctionLog: [], selfCheckIn: { retained: true },
  settings: { pilotAccess: { licenseId: accountKey }, collectionProfiles: [], defaultHourlyFee: 12 } });
const sessionObservation = row => Object.fromEntries(['tableId', 'gameId', 'seatedAt', 'profileId', 'leftAt', 'seatNumber'].filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]));
const tableObservation = (row, state) => ({ gameId: row.gameId, status: row.status, maxSeats: row.maxSeats,
  allocationCapacity: allocation.createLogicalSeatAllocationState(state, [row.id]).sessions.find(item => item.id === row.id)?.maxSeats });
const base = (type, operationId) => ({ protocol: 'management-commands-v1', accountKey, operationId, type, playerSessionId: 'moving' });
const moveCommand = (operationId = 'move', state = source()) => ({ ...base('session.move', operationId), targetTableId: 'target', preferredSourceSeat: 2, precondition: {
  session: sessionObservation(state.playerSessions.find(row => row.id === 'moving')), sourceTable: state.sessions.some(row => row.id === 'source') ? tableObservation(state.sessions.find(row => row.id === 'source'), state) : null,
  targetTable: tableObservation(state.sessions.find(row => row.id === 'target'), state) } });
const correctCommand = (operationId = 'correct', state = source(), seatNumber = 3) => ({ ...base('session.seat.correct', operationId), seatNumber,
  precondition: { session: sessionObservation(state.playerSessions[0]), table: tableObservation(state.sessions.find(row => row.id === 'source'), state) } });
/** @param {unknown} [input] */
const executeMove = (input = moveCommand(), extra = {}) => move.executeSessionMove(input, accountKey, { ...options, ...extra });
/** @param {unknown} [input] */
const executeCorrect = (input = correctCommand(), extra = {}) => correct.executeSessionSeatCorrection(input, accountKey, { ...options, ...extra });
async function replace(state) { const current = await store.loadState(accountKey); return store.saveState(state, { expectedRevision: current.revision, mutationId: `setup-${current.revision}` }); }
beforeEach(async () => { vi.stubEnv('ORBIT_FIRESTORE_MEMORY', 'true'); expect(connection.getDatabaseStatus().mode).toBe('memory-test'); await connection.resetDatabaseForTests(); await store.saveState(source(), { expectedRevision: 0, mutationId: 'seed' }); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('strict unregistered session movement', () => {
  it('keeps prototype entrypoints nonproduction and default capabilities unchanged after separate registered entrypoints exist', async () => {
    expect(Object.keys(protocol.commandCapabilities(accountKey).types)).toEqual(['waitlist.arrive', 'profile.checkIn']);
    expect(protocol.knownManagementCommandTypes).toContain('session.move'); expect(protocol.knownManagementCommandTypes).toContain('session.seat.correct');
    for (const fixture of [{ execute: move.executeSessionMove, cancel: move.cancelSessionMove, command: moveCommand() },
      { execute: correct.executeSessionSeatCorrection, cancel: correct.cancelSessionSeatCorrection, command: correctCommand() }]) {
      await expect(fixture.execute(fixture.command, accountKey)).rejects.toMatchObject({ status: 503, code: 'MANAGEMENT_COMMAND_TYPE_DISABLED' });
      await expect(fixture.execute({ ...fixture.command, enableUnregisteredPrototype: true }, accountKey, options)).rejects.toMatchObject({ code: 'MANAGEMENT_COMMAND_INVALID' });
      expect(connection.getDatabaseStatus().mode).toBe('memory-test');
      vi.stubEnv('NODE_ENV', 'production');
      const sentinel = vi.spyOn(store, 'loadGlobalMutationReceipt').mockImplementation(() => { throw Error('Prototype production receipt access forbidden'); });
      await expect(fixture.execute(fixture.command, accountKey, options)).rejects.toMatchObject({ status: 503 });
      await expect(fixture.cancel(fixture.command, accountKey, fixture.command.operationId)).rejects.toMatchObject({ status: 503 });
      expect(sentinel).not.toHaveBeenCalled(); sentinel.mockRestore(); vi.stubEnv('NODE_ENV', 'test');
    }
  });
  it('preserves >2MB history, cross-game/timer/financial bindings and distinct move clocks with bounded original delta', async () => {
    const state = source(); state.playerLedger = [{ id: 'history', type: 'Buy-In', playerName: 'Retained', timestamp: old, amount: 75.005, note: '♠'.repeat(700_000) }];
    state.playerSessions[0].manualEdits.notes = 'x'.repeat(20_000); await replace(state);
    const calls = []; let tick = 0;
    const result = await executeMove(moveCommand(), { createId: () => { calls.push('id'); return 'generated-move'; }, nowIso: () => { calls.push('iso'); return new Date(Date.parse(now) + tick++).toISOString(); } });
    expect(calls).toEqual(['iso', 'iso', 'id', 'iso']);
    expect(result).toMatchObject({ status: 'committed', delta: { type: 'session.move', session: { id: 'moving', sourceTableId: 'source', tableId: 'target', gameId: 'original-game', seatNumber: 1,
      manualEdits: { tableId: now, seatNumber: '2026-11-04T13:00:00.001Z' } }, tableEvent: { id: 'generated-move', type: 'Merged', gameId: 'target-game', timestamp: '2026-11-04T13:00:00.002Z', playerCount: 2 } } });
    const after = (await store.loadState(accountKey)).state;
    expect(after.playerLedger).toEqual(state.playerLedger); expect(after.playerSessions[0]).toMatchObject({ tableId: 'target', gameId: 'original-game', timePurchasedMinutes: 60.5, timeRemainingMinutes: 17.25 });
    expect(after.playerSessions[0].manualEdits.notes).toBe(state.playerSessions[0].manualEdits.notes); expect(result.delta.session).not.toHaveProperty('timeRemainingMinutes');
    expect(result.delta.session.manualEdits).not.toHaveProperty('notes'); expect(after.buyIns).toEqual(state.buyIns); expect(after.timeFeeLogs).toEqual(state.timeFeeLogs);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(8192);
    expect(await changes.listManagementChanges(accountKey, result.revision - 1)).toMatchObject({ events: [{ revision: result.revision, kind: 'checkpoint-required' }] });
  });
  it.each(['absent', 'fractional', 'duplicate'])('retains the painted source preference independently of the %s raw precondition', async kind => {
    const state = source(); const moving = state.playerSessions[0], peer = { ...state.playerSessions[1], seatNumber: 1 };
    if (kind === 'absent') delete state.playerSessions[0].seatNumber;
    if (kind === 'fractional') state.playerSessions[0].seatNumber = 1.5;
    if (kind === 'duplicate') state.playerSessions[0].seatNumber = 1;
    state.playerSessions = [peer, moving]; state.sessions[1].seatsFilled = 0;
    await replace(state); const command = moveCommand(`painted-${kind}`, state);
    expect(command.preferredSourceSeat).toBe(2); expect(Object.hasOwn(command.precondition.session, 'seatNumber')).toBe(kind !== 'absent');
    const result = await executeMove(command); expect(result).toMatchObject({ status: 'committed', delta: { session: { seatNumber: 2 } } });
    expect((await store.loadState(accountKey)).state.playerSessions.find(row => row.id === peer.id).seatNumber).toBe(1);
  });
  it('validates the preference without inventing a small source cap and retains ordinary occupied-target fallback', async () => {
    for (const value of [undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '2']) {
      const command = { ...moveCommand(`invalid-preference-${String(value)}`), preferredSourceSeat: value };
      await expect(executeMove(command)).rejects.toMatchObject({ status: 400, code: 'MANAGEMENT_COMMAND_INVALID' });
    }
    const hugeHint = { ...moveCommand('large-safe-preference'), preferredSourceSeat: Number.MAX_SAFE_INTEGER };
    expect(await executeMove(hugeHint)).toMatchObject({ status: 'committed', delta: { session: { seatNumber: 1 } } });
    await replace(source()); expect(await executeMove(moveCommand('ordinary-fallback'))).toMatchObject({ status: 'committed', delta: { session: { seatNumber: 1 } } });
  });
  it.each(['absent', 'fractional', 'duplicate'])('anchors current logical %s target occupancy with an audited bounded recipe', async kind => {
    const state = source(); state.playerSessions[0].seatNumber = 1; state.sessions[1].seatsFilled = 99;
    if (kind === 'absent') delete state.playerSessions[2].seatNumber;
    if (kind === 'fractional') state.playerSessions[2].seatNumber = 1.5;
    if (kind === 'duplicate') { state.playerSessions[2].seatNumber = 1; state.playerSessions.push({ ...state.playerSessions[2], id: 'target-duplicate' }); }
    await replace(state); const command = moveCommand(`logical-target-${kind}`, state); command.preferredSourceSeat = 1;
    const result = await executeMove(command); expect(result).toMatchObject({ status: 'committed', delta: { session: { seatNumber: kind === 'duplicate' ? 3 : 2 }, tableEvent: { playerCount: 100 } } });
    const after = (await store.loadState(accountKey)).state;
    expect(result.delta.normalization).toEqual({ protocol: 'management-seat-slots-v1', tableIds: ['source', 'target'] });
    expect(after.playerSessions.slice(1)).toEqual(state.playerSessions.slice(1).map((row, index) => index === 1 ? { ...row, seatNumber: 1 }
      : kind === 'duplicate' && index === 2 ? { ...row, seatNumber: 2 } : row));
    expect(after.sessions[1]).toEqual({ ...state.sessions[1], seatsFilled: kind === 'duplicate' ? 3 : 2 });
  });
  it('recomputes logical fallback after another target occupant arrives during admission and anchors only affected slots', async () => {
    const observed = source(); delete observed.playerSessions[2].seatNumber;
    const command = moveCommand('logical-fallback', observed), current = structuredClone(observed);
    current.playerSessions.push({ ...source().playerSessions[2], id: 'late-target', seatNumber: 2 }); await replace(current);
    const result = await executeMove(command); expect(result).toMatchObject({ status: 'committed', delta: { session: { seatNumber: 3 } } });
    const after = (await store.loadState(accountKey)).state;
    expect(after.playerSessions.slice(1)).toEqual(current.playerSessions.slice(1).map((row, index) => index === 1 ? { ...row, seatNumber: 1 } : row));
    expect(result.delta.normalization).toEqual({ protocol: 'management-seat-slots-v1', tableIds: ['source', 'target'] });
  });
  it('uses exact game/physical logical capacity but persists neither temporary capacity nor unrelated metadata', async () => {
    const state = source(); state.games[1].maxSeats = 10; state.sessions[1].maxSeats = 2.5; state.sessions[1].physicalTableId = 'physical-target'; state.sessions[1].seatsFilled = 100;
    state.physicalTables = [{ id: 'physical-target', label: '  Physical Target  ', maxSeats: 6, createdAt: old }]; state.playerSessions[0].seatNumber = 4;
    await replace(state); const command = moveCommand('logical-capacity', state); command.preferredSourceSeat = 4;
    const result = await executeMove(command); expect(result).toMatchObject({ status: 'committed', delta: { session: { seatNumber: 4 }, tableEvent: { playerCount: 101 } } });
    const after = (await store.loadState(accountKey)).state; expect(after.sessions[1]).toEqual({ ...state.sessions[1], seatsFilled: 2 });
    expect(after.physicalTables).toEqual(state.physicalTables); expect(after.games).toEqual(state.games);
    expect(result.delta.normalization).toEqual({ protocol: 'management-seat-slots-v1', tableIds: ['source', 'target'] });
    expect(after.playerSessions.slice(1)).toEqual(state.playerSessions.slice(1).map((row, index) => index === 0 ? { ...row, seatNumber: 1 } : row));
  });
  it('rejects a painted occupied correction slot and malformed cached event counts before invoking any clock', async () => {
    const state = source(); delete state.playerSessions[1].seatNumber; await replace(state);
    const clock = vi.fn(() => { throw Error('Rejected transition must not request a clock'); });
    expect(await executeCorrect(correctCommand('logical-occupied', state, 1), { nowIso: clock, createId: clock })).toMatchObject({ status: 'conflict' });
    expect(clock).not.toHaveBeenCalled();
    const invalid = source(); delete invalid.sessions[1].seatsFilled; await replace(invalid);
    await expect(executeMove(moveCommand('invalid-count', invalid), { nowIso: clock, createId: clock })).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_REQUIRED' });
    expect(clock).not.toHaveBeenCalled();
  });
  it('records same-slot correction with manual/id/audit clock order, prepended50 retention and no table or money effect', async () => {
    const state = source(); state.correctionLog = Array.from({ length: 50 }, (_, index) => ({ id: `old-${index}`, entity: 'retained', field: 'notes', note: 'Retain', timestamp: old })); await replace(state);
    const calls = []; let tick = 0;
    const result = await executeCorrect(correctCommand('same-slot', state, 2), { createId: () => { calls.push('id'); return 'generated-correction'; }, nowIso: () => { calls.push('iso'); return new Date(Date.parse(now) + tick++).toISOString(); } });
    expect(calls).toEqual(['iso', 'id', 'iso']); expect(result).toMatchObject({ status: 'committed', delta: { correction: { id: 'generated-correction', field: 'seatNumber', note: 'Player session corrected', timestamp: '2026-11-04T13:00:00.001Z' } } });
    const after = (await store.loadState(accountKey)).state;
    expect(after.correctionLog).toHaveLength(50); expect(after.correctionLog.slice(1)).toEqual(state.correctionLog.slice(0, 49)); expect(after.sessions).toEqual(state.sessions);
    expect(after.tableEvents).toEqual([]); expect(after.playerLedger).toEqual([]);
  });
  it('receipts a same-table no-op without allocation, new revision, feed, audit or outbox; replay/cancel preserve that original result', async () => {
    const state = source(); state.sessions[0].maxSeats = 1_000_000; await replace(state);
    const command = moveCommand('same-table', state); command.targetTableId = 'source'; command.precondition.targetTable = tableObservation(state.sessions[0], state);
    const before = await store.loadState(accountKey), clock = vi.fn(() => { throw Error('Noop must not allocate IDs/clocks'); });
    const result = await executeMove(command, { nowIso: clock, createId: clock });
    expect(result).toMatchObject({ status: 'committed', noop: true, revision: before.revision }); expect(result).not.toHaveProperty('delta'); expect(clock).not.toHaveBeenCalled();
    expect(await executeMove(command, { enableUnregisteredPrototype: false })).toMatchObject({ ...result, duplicate: true });
    expect(await move.cancelSessionMove(command, accountKey, command.operationId)).toMatchObject({ status: 'committed', noop: true, duplicate: true });
    await expect(executeMove(moveCommand(command.operationId, state))).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    const cancelled = { ...command, operationId: 'cancel-before-noop' };
    expect(await move.cancelSessionMove(cancelled, accountKey, cancelled.operationId)).toMatchObject({ status: 'cancelled', revision: before.revision });
    expect(await executeMove(cancelled)).toMatchObject({ status: 'cancelled', duplicate: true, revision: before.revision });
    expect(await store.loadState(accountKey)).toMatchObject({ state: before.state, revision: before.revision });
    const database = await connection.getDatabase(); expect(await database.getDocument(changes.changePath(accountKey, before.revision + 1))).toBeNull();
    expect(await database.getDocument(store.publicationPath(accountKey, before.revision + 1))).toBeNull();
  });
  it('allows independent Forming-to-Running/occupancy changes and automatic fallback, but never a correction fallback', async () => {
    const observed = source(), state = source(); state.sessions[1].status = 'Running';
    state.playerSessions.push({ ...state.playerSessions[2], id: 'another-target', seatNumber: 1 }); await replace(state);
    expect(await executeMove(moveCommand('independent-target', observed))).toMatchObject({ status: 'committed', delta: { session: { seatNumber: 3 } } });
    await replace(source()); expect(await executeCorrect(correctCommand('occupied', source(), 4))).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
    expect((await store.loadState(accountKey)).state.playerSessions[0].seatNumber).toBe(2);
  });
  it('allows independent players on the same tables but retains a same-slot conflict instead of reallocating a correction', async () => {
    const state = source(), firstMove = moveCommand('first-independent', state), secondMove = moveCommand('second-independent', state);
    secondMove.playerSessionId = state.playerSessions[1].id; secondMove.precondition.session = sessionObservation(state.playerSessions[1]);
    secondMove.preferredSourceSeat = state.playerSessions[1].seatNumber;
    expect(await executeMove(firstMove)).toMatchObject({ status: 'committed' });
    expect(await executeMove(secondMove)).toMatchObject({ status: 'committed', delta: { session: { id: 'source-peer', tableId: 'target', seatNumber: 4 } } });
    await replace(source()); const one = correctCommand('first-correction', state, 3), two = correctCommand('independent-correction', state, 5);
    two.playerSessionId = state.playerSessions[1].id; two.precondition.session = sessionObservation(state.playerSessions[1]);
    expect(await executeCorrect(one)).toMatchObject({ status: 'committed' }); expect(await executeCorrect(two)).toMatchObject({ status: 'committed' });
    await replace(source()); const occupied = { ...two, operationId: 'same-requested-slot', seatNumber: 3 };
    expect(await executeCorrect({ ...one, operationId: 'claim-slot' })).toMatchObject({ status: 'committed' });
    expect(await executeCorrect(occupied)).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
  });
  it.each(['closed', 'source-seat', 'session-game', 'capacity', 'table-game', 'terminal-class'])('persists original %s conflict rather than following a stale observation', async kind => {
    const state = source();
    if (kind === 'closed') state.playerSessions[0].leftAt = old;
    if (kind === 'source-seat') state.playerSessions[0].seatNumber = 5;
    if (kind === 'session-game') state.playerSessions[0].gameId = 'target-game';
    if (kind === 'capacity') state.sessions[1].maxSeats = 6;
    if (kind === 'table-game') state.sessions[1].gameId = 'original-game';
    if (kind === 'terminal-class') state.sessions[1].status = 'Closed';
    await replace(state); const command = moveCommand(kind); const result = await executeMove(command);
    expect(result).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' }); expect(await executeMove(command)).toMatchObject({ ...result, duplicate: true });
    expect((await store.loadState(accountKey)).state.tableEvents).toEqual([]);
  });
  it('preserves explicitly observed closed/missing-source/optional absence and finite fraction capacity cases', async () => {
    const state = source(); state.sessions[0].status = 'Closed'; state.sessions[1].status = 'Closed'; state.playerSessions[0].leftAt = old;
    expect(await replace(state)).toBeDefined(); expect(await executeMove(moveCommand('observed-closed', state))).toMatchObject({ status: 'committed' });
    const missing = source(); missing.sessions = missing.sessions.filter(row => row.id !== 'source'); delete missing.playerSessions[0].profileId; delete missing.playerSessions[0].seatNumber;
    await replace(missing); const result = await executeMove(moveCommand('missing-source', missing));
    expect(result).toMatchObject({ status: 'committed', delta: { tableEvent: { note: 'Player moved from unknown table to Target' } } }); expect(result.delta.session).not.toHaveProperty('profileId');
    const fraction = source(); fraction.sessions[1].maxSeats = 2.5; await replace(fraction); expect(await executeMove(moveCommand('fraction', fraction))).toMatchObject({ status: 'committed' });
  });
  it('rejects allocation above1000 before a receipt/write while same-slot correction preserves explicitly closed sessions', async () => {
    const state = source(); state.sessions[1].maxSeats = 1001; await replace(state); const revision = (await store.loadState(accountKey)).revision;
    await expect(executeMove(moveCommand('allocation', state))).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_REQUIRED', checkpointRequired: true });
    expect((await store.loadState(accountKey)).revision).toBe(revision); await expect(runtime.lookupCommandReceipt(accountKey, 'allocation')).rejects.toMatchObject({ status: 404 });
    const closed = source(); closed.playerSessions[0].leftAt = old; closed.sessions[0].status = 'Closed'; await replace(closed);
    expect(await executeCorrect(correctCommand('observed-closed-correction', closed))).toMatchObject({ status: 'committed' });
  });
  it('keeps zero/negative raw capacity fields and malformed finite source seats while using the characterized painted capacity', async () => {
    for (const maxSeats of [0, -2]) {
      const state = source(); state.sessions[1].maxSeats = maxSeats; await replace(state);
      expect(await executeMove(moveCommand(`capacity-${maxSeats}`, state))).toMatchObject({ status: 'committed' });
      expect((await store.loadState(accountKey)).state.sessions[1].maxSeats).toBe(maxSeats);
    }
    const state = source(); state.playerSessions[0].seatNumber = -0.5; await replace(state);
    expect(await executeMove(moveCommand('finite-source-seat', state))).toMatchObject({ status: 'committed', delta: { session: { seatNumber: 1 } } });
  });
  it('rejects complete input and new event budgets without truncating unchanged history or creating a receipt', async () => {
    await expect(executeMove({ ...moveCommand('input-budget'), unrecognized: '♠'.repeat(6000) })).rejects.toMatchObject({ status: 413, code: 'MANAGEMENT_COMMAND_LIMIT' });
    const state = source(); state.playerSessions[0].playerName = '♠'.repeat(3000); state.playerSessions[0].manualEdits.notes = 'x'.repeat(30_000); await replace(state);
    const before = await store.loadState(accountKey);
    await expect(executeMove(moveCommand('event-budget', state))).rejects.toMatchObject({ status: 413, code: 'MANAGEMENT_EVENT_LIMIT' });
    expect(await store.loadState(accountKey)).toMatchObject({ state: before.state, revision: before.revision });
    await expect(runtime.lookupCommandReceipt(accountKey, 'event-budget')).rejects.toMatchObject({ status: 404 });
    const corrected = await executeCorrect(correctCommand('huge-unchanged', state)); expect(corrected).toMatchObject({ status: 'committed' });
    expect(Buffer.byteLength(JSON.stringify(corrected))).toBeLessThan(8192);
    expect((await store.loadState(accountKey)).state.playerSessions[0].playerName).toBe(state.playerSessions[0].playerName);
  });
});

describe.each([{ name: 'move', make: moveCommand, execute: executeMove, cancel: move.cancelSessionMove },
  { name: 'correction', make: correctCommand, execute: executeCorrect, cancel: correct.cancelSessionSeatCorrection }])('$name common authority boundaries', fixture => {
  it('preserves original receipt after lost response, cancellation/ID conflict and delayed publication without another effect', async () => {
    const command = fixture.make('lost-reply'); const first = await fixture.execute(command), database = await connection.getDatabase();
    await database.updateDocument(store.publicationPath(accountKey, first.revision), { status: 'failed' });
    expect(await fixture.execute(command, { enableUnregisteredPrototype: false })).toMatchObject({ ...first, duplicate: true, publication: { status: 'failed' } });
    expect(await fixture.cancel(command, accountKey, command.operationId)).toMatchObject({ status: 'committed', duplicate: true });
    await expect(fixture.execute({ ...command, playerSessionId: 'source-peer' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect((await store.loadState(accountKey)).revision).toBe(first.revision);
  });
  it('lets cancellation atomically win before an in-flight authority write', async () => {
    const command = fixture.make('cancel-race'), original = store.saveState;
    vi.spyOn(store, 'saveState').mockImplementationOnce(async (incoming, opts) => {
      expect(await fixture.cancel(command, accountKey, command.operationId)).toMatchObject({ status: 'cancelled' }); return original(incoming, opts);
    });
    expect(await fixture.execute(command)).toMatchObject({ status: 'cancelled', duplicate: true, revision: 1 });
    expect((await store.loadState(accountKey)).state.tableEvents).toEqual([]); expect((await store.loadState(accountKey)).state.correctionLog).toEqual([]);
  });
  it('blocks wrong tenant/forged fields, canonical duplicates and profile/orbit tombstones', async () => {
    const command = fixture.make('invalid'); await expect(fixture.execute({ ...command, accountKey: 'another-club' })).rejects.toMatchObject({ status: 403 });
    await expect(fixture.execute({ ...command, staffRole: 'Admin' })).rejects.toMatchObject({ status: 400 });
    for (const kind of ['session', 'profile', 'table']) {
      const state = source(); if (kind === 'session') state.playerSessions.push({ ...state.playerSessions[0] });
      if (kind === 'profile') state.profiles.push({ ...state.profiles[0] }); if (kind === 'table') state.sessions.push({ ...state.sessions[0] });
      await replace(state); expect(await fixture.execute(fixture.make(`duplicate-${kind}`))).toMatchObject({ status: 'conflict' });
    }
    for (const playerId of ['profile', 'orbit-player']) {
      await replace(source()); const database = await connection.getDatabase(); await database.setDocument(playerDeletionMarkerPath(playerId), { deletedAt: old });
      expect(await fixture.execute(fixture.make(`deleted-${playerId}`))).toMatchObject({ status: 'conflict', code: 'COMMAND_PRIVACY_BLOCKED' });
      await database.deleteDocument(playerDeletionMarkerPath(playerId));
    }
  });
  it('fails malformed canonical rows safely and rejects unknown table status strings without expanding the enum', async () => {
    const badStatus = source(); badStatus.sessions[0].status = 'Unknown';
    await expect(fixture.execute(fixture.make('unknown-status', badStatus))).rejects.toMatchObject({ status: 400, code: 'MANAGEMENT_COMMAND_INVALID' });
    for (const key of ['sessions', 'playerSessions']) {
      const state = source(); state[key].push(null); await replace(state);
      await expect(fixture.execute(fixture.make(`malformed-${key}`))).rejects.toMatchObject({ status: 409, code: 'COMMAND_CHECKPOINT_REQUIRED' });
    }
  });
  it('retries unrelated global CAS and preserves privacy floors, allocation and storage failure semantics', async () => {
    const command = fixture.make('unrelated-cas'), original = store.saveState;
    vi.spyOn(store, 'saveState').mockImplementationOnce(async (incoming, opts) => {
      const current = await store.loadState(accountKey); await original({ ...current.state, unrelated: 'retained' }, { expectedRevision: current.revision, mutationId: 'independent' }); return original(incoming, opts);
    });
    const committed = await fixture.execute(command); expect(committed).toMatchObject({ status: 'committed', revision: 3 });
    expect((await store.loadState(accountKey)).state.unrelated).toBe('retained');
    const database = await connection.getDatabase(); await database.updateDocument(store.accountPath(accountKey), { minimumPublishableRevision: committed.revision + 1 });
    await expect(runtime.lookupCommandReceipt(accountKey, command.operationId)).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_REQUIRED', operationStatus: 'committed' });
    await withBoundedStateAllocation(async () => { await expect(fixture.execute(fixture.make('busy'))).rejects.toMatchObject({ status: 429, code: 'MANAGEMENT_COMMAND_BUSY' }); });
    vi.spyOn(store, 'saveState').mockRejectedValueOnce(Object.assign(Error('Synthetic storage limit'), { code: 'STATE_SOURCE_LIMIT' }));
    await expect(fixture.execute(fixture.make('source-limit'))).rejects.toMatchObject({ status: 413, code: 'MANAGEMENT_STORAGE_LIMIT' });
  });
  it('rechecks changed session observations inside the CAS transaction rather than following the concurrent writer', async () => {
    const command = fixture.make('entity-cas'), original = store.saveState;
    vi.spyOn(store, 'saveState').mockImplementationOnce(async (incoming, opts) => {
      const current = await store.loadState(accountKey);
      await original({ ...current.state, playerSessions: current.state.playerSessions.map(row => row.id === command.playerSessionId ? { ...row, seatNumber: 5 } : row) },
        { expectedRevision: current.revision, mutationId: 'entity-writer' });
      return original(incoming, opts);
    });
    const result = await fixture.execute(command); expect(result).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT', revision: 2 });
    const record = await store.loadState(accountKey); expect(record.revision).toBe(2); expect(record.state.playerSessions[0].seatNumber).toBe(5);
    expect(record.state.tableEvents).toEqual([]); expect(record.state.correctionLog).toEqual([]);
    expect(await fixture.execute(command)).toMatchObject({ ...result, duplicate: true });
  });
});
