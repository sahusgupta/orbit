import { beforeAll, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { process.env.ORBIT_FIRESTORE_MEMORY = 'true'; });
/** @type {typeof import('./shared/managementSessionMovementShadow.mjs', {with:{'resolution-mode':'import'}})} */
let shadow;
/** @type {typeof import('./shared/managementSessionMovement.mjs', {with:{'resolution-mode':'import'}})} */
let movement;
beforeAll(async () => { shadow = await import('./shared/managementSessionMovementShadow.mjs'); movement = await import('./shared/managementSessionMovement.mjs'); });
const old = '2026-11-04T12:00:00.000Z';
const source = () => {
  /** @type {import('./shared/managementRecordingTypes.mjs', {with:{'resolution-mode':'import'}}).RecordingTable[]} */
  const sessions = [{ id: 'source', gameId: 'game-source', label: 'Source', status: 'Running', maxSeats: -0.5, seatsFilled: 2, startedAt: old, tags: [] },
    { id: 'target', gameId: 'game-target', physicalTableId: 'physical-target', label: 'Target', status: 'Running', maxSeats: 2.5, seatsFilled: 99, startedAt: old, tags: [] },
    { id: 'unrelated', gameId: 'game-target', label: 'Other', status: 'Paused', maxSeats: 8, seatsFilled: 0, startedAt: old, tags: [] }];
  /** @type {import('./shared/managementRecordingTypes.mjs', {with:{'resolution-mode':'import'}}).RecordingSession[]} */
  const playerSessions = [{ id: 'source-peer', gameId: 'game-source', tableId: 'source', playerName: 'Source Peer', seatedAt: old, seatNumber: 1 },
    { id: 'moving', profileId: 'profile', gameId: 'game-source', tableId: 'source', playerName: 'Moving', seatedAt: old, timePurchasedMinutes: 45.5,
      manualEdits: { notes: old } },
    { id: 'target-absent', gameId: 'game-target', tableId: 'target', playerName: 'Unassigned Target', seatedAt: old },
    { id: 'target-duplicate', gameId: 'game-target', tableId: 'target', playerName: 'Legacy Duplicate', seatedAt: old, seatNumber: 1 },
    { id: 'closed', gameId: 'game-target', tableId: 'target', playerName: 'Closed', seatedAt: old, leftAt: old }];
  /** @type {import('./shared/managementRecordingTypes.mjs', {with:{'resolution-mode':'import'}}).RecordingTableEvent[]} */
  const tableEvents = [];
  const correctionLog = Array.from({ length: 50 }, (_, index) => ({ id: `prior-${index}`, entity: 'old', field: 'notes', note: 'Retained', timestamp: old }));
  return { games: [{ id: 'game-source', name: 'Source Game', maxSeats: 8 }, { id: 'game-target', name: 'Target Game', maxSeats: 10 }],
    physicalTables: [{ id: 'physical-target', maxSeats: 2.5 }], settings: { defaultTableCap: 10 }, sessions, playerSessions, tableEvents, correctionLog,
    history: { retained: '♠'.repeat(700_000) }, buyIns: [{ id: 'buy', amount: 75.005 }] };
};
const clock = () => { const calls = []; let tick = 0; return { calls, nowIso: () => { calls.push('iso'); return new Date(Date.parse(old) + ++tick).toISOString(); }, createId: () => { calls.push('id'); return 'generated'; } }; };

describe('allocation-only shadow restoration at the server boundary', () => {
  it('allocates from current logical seats/caps, retains cached event count and restores every raw non-effect field/reference above2MB', () => {
    const raw = source(), snapshot = structuredClone(raw), view = shadow.createMovementAllocationShadow(raw, ['source', 'target']);
    if (!view) throw Error('Expected logical allocation view.');
    expect(view.playerSessions.map(row => row.seatNumber)).toEqual([1, 2, 1, 2, undefined]); expect(view.sessions.map(row => row.maxSeats)).toEqual([8, 6, 8]);
    expect(view.sessions[1].seatsFilled).toBe(99); const selected = raw.playerSessions[1], dependencies = clock();
    const result = movement.movePlayerToTable(view, { ...selected, seatNumber: 2 }, 'target', dependencies); if (!result.ok) throw Error('Expected logical fallback.');
    const after = shadow.restoreMoveAllocationEffects(raw, result.state, selected.id, 'source', 'target'); if (!after) throw Error('Expected restoration.');
    expect(dependencies.calls).toEqual(['iso', 'iso', 'id', 'iso']); expect(after.playerSessions[1]).toMatchObject({ tableId: 'target', gameId: 'game-source', seatNumber: 3, timePurchasedMinutes: 45.5 });
    expect(after.playerSessions[1]).not.toHaveProperty('timeRemainingMinutes');
    for (const index of [0, 2, 3, 4]) expect(after.playerSessions[index]).toBe(raw.playerSessions[index]);
    expect(after.playerSessions[2]).not.toHaveProperty('seatNumber'); expect(after.playerSessions[3].seatNumber).toBe(1); expect(after.playerSessions[4]).not.toHaveProperty('seatNumber');
    expect(after.sessions[0]).toEqual({ ...raw.sessions[0], seatsFilled: 1 }); expect(after.sessions[1]).toEqual({ ...raw.sessions[1], seatsFilled: 3 }); expect(after.sessions[2]).toBe(raw.sessions[2]);
    expect(after.tableEvents[0]).toMatchObject({ playerCount: 100, gameId: 'game-target', reason: 'player moved' });
    for (const key of ['games', 'physicalTables', 'settings', 'history', 'buyIns', 'correctionLog']) expect(after[key]).toBe(raw[key]);
    expect(Buffer.byteLength(JSON.stringify(after))).toBeGreaterThan(2_000_000); expect(raw).toEqual(snapshot);
  });
  it('recomputes fallback from current logical occupancy after an independent target arrival', () => {
    const raw = source(); raw.playerSessions.push({ ...raw.playerSessions[3], id: 'late-arrival', seatNumber: 3 });
    const view = shadow.createMovementAllocationShadow(raw, ['source', 'target']); if (!view) throw Error('Expected current view.');
    const result = movement.movePlayerToTable(view, { ...raw.playerSessions[1], seatNumber: 2 }, 'target', clock()); if (!result.ok) throw Error('Expected current fallback.');
    const after = shadow.restoreMoveAllocationEffects(raw, result.state, 'moving', 'source', 'target');
    expect(after?.playerSessions[1].seatNumber).toBe(4); expect(after?.playerSessions[2]).toBe(raw.playerSessions[2]); expect(after?.playerSessions[5]).toBe(raw.playerSessions[5]);
  });
  it('uses logical exact-slot correction but preserves all raw tables, other rows and history; audit keeps its original50 retention', () => {
    const raw = source(), view = shadow.createMovementAllocationShadow(raw, ['source']); if (!view) throw Error('Expected source view.');
    const dependencies = clock(), result = movement.changePlayerSeat(view, raw.playerSessions[1], 3, dependencies); if (!result.ok) throw Error('Expected explicit logical slot.');
    const after = shadow.restoreSeatCorrectionAllocationEffects(raw, result.state, 'moving'); if (!after) throw Error('Expected correction restoration.');
    expect(dependencies.calls).toEqual(['iso', 'id', 'iso']); expect(after.sessions).toBe(raw.sessions); expect(after.tableEvents).toBe(raw.tableEvents);
    expect(after.playerSessions[1]).toMatchObject({ seatNumber: 3, manualEdits: { notes: old, seatNumber: '2026-11-04T12:00:00.001Z' } });
    expect(after.playerSessions[1]).not.toHaveProperty('timeRemainingMinutes');
    for (const index of [0, 2, 3, 4]) expect(after.playerSessions[index]).toBe(raw.playerSessions[index]);
    expect(after.correctionLog).toHaveLength(50); expect(after.correctionLog.slice(1)).toEqual(raw.correctionLog.slice(0, 49)); expect(after.history).toBe(raw.history);
  });
  it('does not persist resolved game IDs, normalized physical caps, closed seats or unrelated metadata', () => {
    const raw = source(); raw.sessions[1].gameId = 'Target';
    const view = shadow.createMovementAllocationShadow(raw, ['target']); if (!view) throw Error('Expected legacy game lookup.');
    expect(view.sessions[1]).toMatchObject({ gameId: 'Target', maxSeats: 6, seatsFilled: 99 });
    expect(view.playerSessions[4]).toBe(raw.playerSessions[4]); expect(view.games).toBe(raw.games); expect(view.physicalTables).toBe(raw.physicalTables);
  });
  it('refuses changed occurrence order/length and missing selected IDs rather than silently writing shadow rows', () => {
    const raw = source(), view = shadow.createMovementAllocationShadow(raw, ['source', 'target']); if (!view) throw Error('Expected view.');
    expect(shadow.restoreMoveAllocationEffects(raw, { ...view, playerSessions: [...view.playerSessions].reverse() }, 'moving', 'source', 'target')).toBeUndefined();
    expect(shadow.restoreSeatCorrectionAllocationEffects(raw, { ...view, sessions: view.sessions.slice(1) }, 'moving')).toBeUndefined();
    expect(shadow.restoreSeatCorrectionAllocationEffects(raw, view, 'missing')).toBeUndefined();
  });
});
