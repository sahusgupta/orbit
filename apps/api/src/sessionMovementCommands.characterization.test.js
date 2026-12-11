import { beforeAll, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { process.env.ORBIT_FIRESTORE_MEMORY = 'true'; });
/** @type {typeof import('./shared/managementSessionMovement.mjs', {with:{'resolution-mode':'import'}}).movePlayerToTable} */
let movePlayerToTable;
/** @type {typeof import('./shared/managementSessionMovement.mjs', {with:{'resolution-mode':'import'}}).changePlayerSeat} */
let changePlayerSeat;
beforeAll(async () => { ({ movePlayerToTable, changePlayerSeat } = await import('./shared/managementSessionMovement.mjs')); });

const old = '2026-11-04T12:00:00.000Z';
/** @type {import('./shared/managementRecordingTypes.mjs', {with:{'resolution-mode':'import'}}).GameStatus[]} */
const statuses = ['Closed', 'Failed to Start', 'Paused', 'Forming', 'Running'];
const source = () => {
  /** @type {import('./shared/managementRecordingTypes.mjs', {with:{'resolution-mode':'import'}}).RecordingTable[]} */
  const sessions = [{ id: 'source', gameId: 'original-game', label: 'Source', status: 'Running', maxSeats: 8, seatsFilled: 2, startedAt: old, tags: [] },
    { id: 'target', gameId: 'other-game', label: 'Target', status: 'Forming', maxSeats: 8, seatsFilled: 0, startedAt: '', tags: [] }];
  /** @type {import('./shared/managementRecordingTypes.mjs', {with:{'resolution-mode':'import'}}).RecordingSession[]} */
  const playerSessions = [{ id: 'one', profileId: 'profile-one', playerName: 'Canonical One', tableId: 'source', gameId: 'original-game', seatedAt: old, seatNumber: 1,
    timePurchasedMinutes: 60.5, timeRemainingMinutes: 10.25, lastTimeTickAt: old, timeFeeEnabled: true },
    { id: 'two', profileId: 'profile-two', playerName: 'Canonical Two', tableId: 'source', gameId: 'original-game', seatedAt: old, seatNumber: 2 }];
  return { sessions, playerSessions, tableEvents: [], correctionLog: [], buyIns: [{ id: 'retained', amount: 75.005 }], playerLedger: [{ id: 'retained-ledger', note: '' }] };
};
const clock = () => {
  const calls = []; let tick = 0, id = 0;
  return { calls, nowIso: () => { calls.push('iso'); return new Date(Date.parse(old) + ++tick).toISOString(); }, createId: () => { calls.push('id'); return `generated-${++id}`; } };
};
describe('server-relevant movement ambiguities before command adapters', () => {
  it('uses the old slot if available, then the current first free slot when an independent target occupant claims it', () => {
    const state = source(), selected = state.playerSessions[0];
    expect(movePlayerToTable(state, selected, 'target', clock())).toMatchObject({ ok: true, seatNumber: 1 });
    state.playerSessions.push({ ...state.playerSessions[1], id: 'independent', tableId: 'target', seatNumber: 1 });
    expect(movePlayerToTable(state, selected, 'target', clock())).toMatchObject({ ok: true, seatNumber: 2 });
    expect(changePlayerSeat(state, selected, 2, clock())).toMatchObject({ ok: false, error: 'Seat 2 is already occupied.' });
  });
  it('allows two different source players to move independently, retaining each original game and financial arrays', () => {
    const state = source(); state.playerLedger[0].note = '♠'.repeat(700_000);
    const first = movePlayerToTable(state, state.playerSessions[0], 'target', clock()); if (!first.ok) throw Error('Expected first move.');
    first.state.sessions[1].status = 'Running';
    const next = movePlayerToTable(first.state, first.state.playerSessions[1], 'target', clock()); if (!next.ok) throw Error('Expected independent move.');
    expect(next.state.playerSessions.map(row => [row.tableId, row.gameId, row.seatNumber])).toEqual([['target', 'original-game', 1], ['target', 'original-game', 2]]);
    expect(next.state.buyIns).toBe(state.buyIns); expect(next.state.playerLedger).toBe(state.playerLedger);
    expect(Buffer.byteLength(JSON.stringify(next.state))).toBeGreaterThan(2_000_000);
  });
  it('does not require a previously moved session game to equal its present source-table game', () => {
    const state = source(); state.playerSessions[0].tableId = 'target';
    const result = movePlayerToTable(state, state.playerSessions[0], 'source', clock());
    if (!result.ok) throw Error('Expected reverse move.');
    expect(result.state.playerSessions[0]).toMatchObject({ tableId: 'source', gameId: 'original-game' });
  });
  it('still follows an old passed row after canonical lifecycle or seat changed; the command adapter must compare observations first', () => {
    const state = source(), observed = { ...state.playerSessions[0] }; state.playerSessions[0].leftAt = old; state.playerSessions[0].seatNumber = 3;
    const result = movePlayerToTable(state, observed, 'target', clock());
    if (!result.ok) throw Error('Expected current stale observation behavior.');
    expect(result.seatNumber).toBe(1); expect(result.state.playerSessions[0]).toMatchObject({ leftAt: old, tableId: 'target', seatNumber: 1 });
  });
  it.each(statuses)('accepts an explicitly observed %s target and a closed player without lifecycle repair', (status) => {
    const state = source(); state.sessions[1].status = status; state.playerSessions[0].leftAt = old;
    const moved = movePlayerToTable(state, state.playerSessions[0], 'target', clock());
    if (!moved.ok) throw Error('Expected explicit observed lifecycle behavior.');
    expect(moved.state.playerSessions[0].leftAt).toBe(old); expect(moved.state.sessions[1]).toMatchObject({ status, seatsFilled: 0 });
  });
  it('moves out of an absent source table, preserving canonical name/profile/game and an unknown-table event label', () => {
    const state = source(); state.sessions = state.sessions.filter(row => row.id !== 'source');
    const result = movePlayerToTable(state, state.playerSessions[0], 'target', clock());
    expect(result).toMatchObject({ ok: true, state: { tableEvents: [{ note: 'Canonical One moved from unknown table to Target' }] } });
  });
  it('retains finite fractional capacity and malformed source-seat fallback, while zero capacity cannot allocate', () => {
    const state = source(); state.sessions[1].maxSeats = 2.5; state.playerSessions[0].seatNumber = -0.5;
    expect(movePlayerToTable(state, state.playerSessions[0], 'target', clock())).toMatchObject({ ok: true, seatNumber: 1 });
    state.sessions[1].maxSeats = 0; expect(movePlayerToTable(state, state.playerSessions[0], 'target', clock())).toMatchObject({ ok: false, reason: 'full-target' });
  });
  it('preserves exact correction slots, same-slot audit and independent player corrections without table count changes', () => {
    const state = source(), dependencies = clock();
    const first = changePlayerSeat(state, state.playerSessions[0], 1, dependencies); if (!first.ok) throw Error('Expected audited same slot.');
    const next = changePlayerSeat(first.state, first.state.playerSessions[1], 4, dependencies); if (!next.ok) throw Error('Expected independent correction.');
    expect(next.state.playerSessions.map(row => row.seatNumber)).toEqual([1, 4]); expect(next.state.sessions).toBe(state.sessions);
    expect(dependencies.calls).toEqual(['iso', 'id', 'iso', 'iso', 'id', 'iso']);
    expect(next.state.correctionLog.map(row => row.entity)).toEqual(['two', 'one']); expect(next.state.tableEvents).toBe(state.tableEvents);
  });
});
