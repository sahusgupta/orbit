import { describe, expect, it } from 'vitest';
import { seedState } from '../../domain/state';
import type { AppState, GameSession, PlayerSession } from '../../domain/types';
import { buildPlayerProfile } from './profileCommands';
import { movePlayerToTable } from './seatingCommands';
import { changePlayerSeat } from './playerSessionCommands';

const old = '2026-11-04T12:00:00.000Z';
const times = Array.from({ length: 8 }, (_, index) => `2026-11-04T13:00:00.00${index}Z`);
const player: PlayerSession = { id: 'moving', profileId: 'profile-moving', playerName: 'Canonical Session Name', tableId: 'source', gameId: 'source-game',
  seatNumber: 2, seatedAt: old, timePurchasedMinutes: 60.5, timeRemainingMinutes: 12.75, lastTimeTickAt: old, timeFeeEnabled: true,
  timeCreditAppliedMinutes: 3.5, manualEdits: { seatedAt: old } };
const sourceTable: GameSession = { id: 'source', gameId: 'source-game', label: 'Source Table', status: 'Running', maxSeats: 8, seatsFilled: 2,
  startedAt: old, tags: [], collectionMode: 'Time', timeFeeBased: true };
const targetTable: GameSession = { ...sourceTable, id: 'target', gameId: 'target-game', label: 'Target Table', collectionMode: 'Drop', timeFeeBased: false, seatsFilled: 1 };
const state = (): AppState => ({ ...structuredClone(seedState), games: [
  { id: 'source-game', name: 'Source Game', maxSeats: 8, minInRoomForLikely: 1, minFlexibleForLikely: 2, minTotalForViable: 3 },
  { id: 'target-game', name: 'Target Game', maxSeats: 8, minInRoomForLikely: 1, minFlexibleForLikely: 2, minTotalForViable: 3 }],
  sessions: [{ ...sourceTable }, { ...targetTable }],
  profiles: [buildPlayerProfile(seedState, 'Different Current Profile Name', 'source-game', {}, {
    createProfileId: () => player.profileId || 'profile-moving', todayDate: () => '2026-11-04', nextYearDate: () => '2027-11-04' })],
  playerSessions: [{ ...player }, { ...player, id: 'source-peer', profileId: 'source-peer-profile', seatNumber: 4 },
    { ...player, id: 'target-peer', profileId: 'target-peer-profile', tableId: 'target', gameId: 'target-game', seatNumber: 2 }],
  interests: [{ id: 'retained-interest', profileId: player.profileId, playerName: 'Retained Display', gameId: 'source-game', status: 'Seated', timestamp: old,
    interestedAt: old, seatedAt: old, notes: 'Keep this metadata', manualEdits: { notes: old } }],
  buyIns: [{ id: 'historical-buy', profileId: player.profileId, playerName: player.playerName, tableId: 'source', gameId: 'source-game', amount: 75.005, timestamp: old }],
  playerLedger: [{ id: 'historical-ledger', type: 'Buy-In', profileId: player.profileId, playerName: player.playerName, tableId: 'source', gameId: 'source-game', amount: 75.005, timestamp: old }],
  timeFeeLogs: [{ id: 'historical-time', playerSessionId: player.id, playerName: player.playerName, tableId: 'source', gameId: 'source-game', minutes: 60.5, amount: 12.1, timestamp: old }],
  tableEvents: [{ id: 'old-event', type: 'Started', gameId: 'source-game', tableId: 'source', timestamp: old, playerCount: 2, note: 'Retain event order' }],
  correctionLog: [{ id: 'old-correction', entity: 'unrelated', field: 'notes', timestamp: old, note: 'Retain correction' }] });
const clock = () => {
  const calls: string[] = []; let nextTime = 0, nextId = 0;
  return { calls, nowIso: () => { calls.push(`iso-${nextTime}`); return times[nextTime++]; }, createId: () => { calls.push(`id-${++nextId}`); return `generated-${nextId}`; } };
};
const unchangedMoney = (after: AppState, before: AppState) => {
  for (const key of ['buyIns', 'playerLedger', 'timeFeeLogs', 'interests', 'profiles'] as const) expect(after[key]).toBe(before[key]);
};

describe('M5 movement before any risky refactor', () => {
  it('preserves original game/financial history above2MB across a cross-game and cross-mode move, with exact clock/ID/event order', () => {
    const before = state(); before.playerLedger[0].note = '♠'.repeat(700_000); const snapshot = structuredClone(before), dependencies = clock();
    const result = movePlayerToTable(before, before.playerSessions[0], 'target', dependencies);
    if (!result.ok) throw Error('Expected current move behavior.');
    expect(dependencies.calls).toEqual(['iso-0', 'iso-1', 'id-1', 'iso-2']);
    expect(result.state.playerSessions[0]).toEqual({ ...before.playerSessions[0], tableId: 'target', seatNumber: 1,
      manualEdits: { seatedAt: old, tableId: times[0], seatNumber: times[1] } });
    expect(result.state.playerSessions[0].gameId).toBe('source-game');
    expect(result.state.playerSessions.slice(1)).toEqual(before.playerSessions.slice(1));
    expect(result.state.playerSessions[1]).toBe(before.playerSessions[1]); expect(result.state.playerSessions[2]).toBe(before.playerSessions[2]);
    expect(result.state.sessions.map(row => row.seatsFilled)).toEqual([1, 2]);
    expect(result.state.tableEvents).toEqual([before.tableEvents[0], { id: 'generated-1', type: 'Merged', gameId: 'target-game', tableId: 'target',
      timestamp: times[2], playerCount: 2, reason: 'player moved', profileId: 'profile-moving', note: 'Canonical Session Name moved from Source Table to Target Table' }]);
    expect(result.state.correctionLog).toBe(before.correctionLog); unchangedMoney(result.state, before);
    expect(Buffer.byteLength(JSON.stringify(result.state))).toBeGreaterThan(2_000_000); expect(before).toEqual(snapshot);
  });
  it('prefers the old slot, then falls back to the first open slot, independently of unrelated free seats', () => {
    const before = state(); before.playerSessions[2].seatNumber = 1;
    const preferred = movePlayerToTable(before, player, 'target', clock());
    expect(preferred).toMatchObject({ ok: true, seatNumber: 2 });
    before.playerSessions[2].seatNumber = 2;
    expect(movePlayerToTable(before, player, 'target', clock())).toMatchObject({ ok: true, seatNumber: 1 });
    const noSeat: PlayerSession = { ...player }; delete noSeat.seatNumber; before.playerSessions[0] = noSeat;
    expect(movePlayerToTable(before, noSeat, 'target', clock())).toMatchObject({ ok: true, seatNumber: 1 });
  });
  it.each(['Forming', 'Paused', 'Closed', 'Failed to Start'] as const)('currently accepts a %s target helper call without changing target lifecycle', (status) => {
    const before = state(); before.sessions[1].status = status;
    const result = movePlayerToTable(before, player, 'target', clock());
    expect(result).toMatchObject({ ok: true }); if (!result.ok) return;
    expect(result.state.sessions[1]).toEqual({ ...before.sessions[1], seatsFilled: 2 });
    expect(result.state.sessions[1].startedAt).toBe(old); unchangedMoney(result.state, before);
  });
  it('retains cached event count even when final source/target counts are recomputed from canonical active rows', () => {
    const before = state(); before.sessions[0].seatsFilled = 70; before.sessions[1].seatsFilled = 90;
    const result = movePlayerToTable(before, player, 'target', clock()); if (!result.ok) throw Error('Expected move.');
    expect(result.state.tableEvents.at(-1)?.playerCount).toBe(91); expect(result.state.sessions.map(row => row.seatsFilled)).toEqual([1, 2]);
  });
  it.each(['same', 'missing', 'full', 'zero-capacity', 'negative-capacity'] as const)('keeps %s target rejection before all clocks/IDs and effects', (kind) => {
    const before = state(), dependencies = clock();
    if (kind === 'full') { before.sessions[1].maxSeats = 1; before.playerSessions[2].seatNumber = 1; }
    if (kind === 'zero-capacity') before.sessions[1].maxSeats = 0;
    if (kind === 'negative-capacity') before.sessions[1].maxSeats = -2;
    const snapshot = structuredClone(before);
    const result = movePlayerToTable(before, player, kind === 'same' ? 'source' : kind === 'missing' ? 'absent' : 'target', dependencies);
    expect(result).toEqual(kind === 'same' ? { ok: false, reason: 'same-table' } : kind === 'missing' ? { ok: false, reason: 'missing-target' }
      : { ok: false, reason: 'full-target', error: 'No open seats on the target table.' });
    expect(dependencies.calls).toEqual([]); expect(before).toEqual(snapshot);
  });
  it('currently floors fractional capacity for available slots and ignores malformed occupied slot numbers without normalization', () => {
    const before = state(); before.sessions[1].maxSeats = 2.5; before.playerSessions[2].seatNumber = 1.5;
    const result = movePlayerToTable(before, player, 'target', clock()); if (!result.ok) throw Error('Expected legacy allocation.');
    expect(result.seatNumber).toBe(2); expect(result.state.playerSessions[2].seatNumber).toBe(1.5); expect(result.state.sessions[1].maxSeats).toBe(2.5);
  });
  it('preserves raw optional field absence and redacts an unlinked event name rather than adopting a matching profile', () => {
    const before = state(); const unlinked: PlayerSession = { id: 'moving', playerName: 'Different Current Profile Name', tableId: 'source', gameId: 'source-game', seatedAt: old };
    before.playerSessions[0] = unlinked;
    const result = movePlayerToTable(before, unlinked, 'target', clock()); if (!result.ok) throw Error('Expected unlinked move.');
    expect(result.state.playerSessions[0]).not.toHaveProperty('profileId'); expect(result.state.playerSessions[0]).not.toHaveProperty('timeCreditAppliedMinutes');
    expect(result.state.playerSessions[0]).not.toHaveProperty('leftAt');
    expect(result.state.tableEvents.at(-1)).toMatchObject({ note: 'Player moved from Source Table to Target Table' });
    expect(result.state.tableEvents.at(-1)).not.toHaveProperty('profileId'); expect(result.state.profiles).toBe(before.profiles);
  });
  it('currently uses stale passed context for allocation/event/source count while patching the canonical row by ID', () => {
    const before = state(); const stale = { ...player, tableId: 'old-missing-source', profileId: 'stale-profile', playerName: 'Stale Display', seatNumber: 3 };
    const result = movePlayerToTable(before, stale, 'target', clock()); if (!result.ok) throw Error('Expected current stale DTO behavior.');
    expect(result.state.playerSessions[0]).toMatchObject({ profileId: 'profile-moving', playerName: 'Canonical Session Name', gameId: 'source-game', tableId: 'target', seatNumber: 3 });
    expect(result.state.sessions[0].seatsFilled).toBe(2); // The old missing source is synchronized, not this canonical source.
    expect(result.state.tableEvents.at(-1)).toMatchObject({ profileId: 'stale-profile', note: 'Stale Display moved from unknown table to Target Table' });
  });
  it('currently records a missing-row move event without a row change, and moves a closed row without reopening it', () => {
    const before = state(), dependencies = clock();
    const missing = movePlayerToTable(before, { ...player, id: 'missing' }, 'target', dependencies); if (!missing.ok) throw Error('Expected current missing row behavior.');
    expect(dependencies.calls).toEqual(['id-1', 'iso-0']); expect(missing.state.playerSessions).toEqual(before.playerSessions); expect(missing.state.tableEvents).toHaveLength(2);
    const closed = { ...player, leftAt: old }; before.playerSessions[0] = closed;
    const moved = movePlayerToTable(before, closed, 'target', clock()); if (!moved.ok) throw Error('Expected current closed row behavior.');
    expect(moved.state.playerSessions[0]).toMatchObject({ tableId: 'target', leftAt: old }); expect(moved.state.sessions[1].seatsFilled).toBe(1);
  });
  it('currently patches every duplicate ID, preserving their own identity fields but assigning the same allocated slot', () => {
    const before = state(); before.playerSessions.push({ ...player, profileId: 'second-canonical-profile', playerName: 'Second Canonical Name', seatNumber: 3 });
    const dependencies = clock(), result = movePlayerToTable(before, player, 'target', dependencies); if (!result.ok) throw Error('Expected duplicate-ID characterization.');
    expect(result.state.playerSessions.filter(row => row.id === player.id).map(row => [row.profileId, row.playerName, row.seatNumber])).toEqual([
      ['profile-moving', 'Canonical Session Name', 1], ['second-canonical-profile', 'Second Canonical Name', 1] ]);
    expect(dependencies.calls).toEqual(['iso-0', 'iso-1', 'iso-2', 'iso-3', 'id-1', 'iso-4']);
    expect(result.state.sessions[1].seatsFilled).toBe(3);
  });
});

describe('M5 seat correction before any risky refactor', () => {
  it('preserves distinct manual/correction clocks, prepends one audited same-seat correction and retains only50 entries', () => {
    const before = state(); before.correctionLog = Array.from({ length: 50 }, (_, index) => ({ id: `old-${index}`, entity: 'retained', field: 'notes', note: 'Retain audit order', timestamp: old }));
    const dependencies = clock(), result = changePlayerSeat(before, player, player.seatNumber || 2, dependencies); if (!result.ok) throw Error('Expected same-seat correction.');
    expect(dependencies.calls).toEqual(['iso-0', 'id-1', 'iso-1']);
    expect(result.state.playerSessions[0]).toEqual({ ...before.playerSessions[0], manualEdits: { seatedAt: old, seatNumber: times[0] } });
    expect(result.state.correctionLog).toEqual([{ id: 'generated-1', entity: player.id, field: 'seatNumber', note: 'Player session corrected', timestamp: times[1] }, ...before.correctionLog.slice(0, 49)]);
    expect(result.state.sessions).toBe(before.sessions); expect(result.state.tableEvents).toBe(before.tableEvents); unchangedMoney(result.state, before);
  });
  it.each([0, -1, 1.5, 9, NaN])('rejects invalid seat %s without audit/clocks', (seatNumber) => {
    const before = state(), dependencies = clock(); expect(changePlayerSeat(before, player, seatNumber, dependencies)).toEqual({ ok: false, error: 'Choose a valid seat number.' }); expect(dependencies.calls).toEqual([]);
  });
  it('rejects active occupancy, ignores a closed occupant, and does not add missing optional fields', () => {
    const before = state(), dependencies = clock(); expect(changePlayerSeat(before, player, 4, dependencies)).toEqual({ ok: false, error: 'Seat 4 is already occupied.' }); expect(dependencies.calls).toEqual([]);
    before.playerSessions[1].leftAt = old;
    const selected: PlayerSession = { id: player.id, playerName: player.playerName, tableId: 'source', gameId: 'source-game', seatedAt: old };
    before.playerSessions[0] = selected;
    const result = changePlayerSeat(before, selected, 4, clock()); if (!result.ok) throw Error('Expected free seat.');
    expect(result.state.playerSessions[0]).not.toHaveProperty('profileId'); expect(result.state.playerSessions[0]).not.toHaveProperty('timeCreditAppliedMinutes');
    expect(result.state.playerSessions[0]).toMatchObject({ seatNumber: 4, manualEdits: { seatNumber: times[0] } });
  });
  it('currently accepts a closed session/table, and audits a missing target when its passed table context is valid', () => {
    const before = state(); before.sessions[0].status = 'Closed'; before.playerSessions[0].leftAt = old;
    expect(changePlayerSeat(before, before.playerSessions[0], 3, clock())).toMatchObject({ ok: true });
    const dependencies = clock(), missing = changePlayerSeat(before, { ...player, id: 'missing' }, 3, dependencies); if (!missing.ok) throw Error('Expected missing-target audit.');
    expect(missing.state.playerSessions).toEqual(before.playerSessions); expect(dependencies.calls).toEqual(['id-1', 'iso-0']); expect(missing.state.correctionLog[0]).toMatchObject({ entity: 'missing', field: 'seatNumber' });
    expect(changePlayerSeat(before, { ...player, tableId: 'absent' }, 3, clock())).toEqual({ ok: false, error: 'Choose a valid seat number.' });
  });
  it('validates against the passed table context then patches only the canonical ID, retaining canonical name/profile/game', () => {
    const before = state(); before.sessions[1].maxSeats = 1; const stale = { ...player, tableId: 'target', profileId: 'wrong-profile', playerName: 'Wrong Name' };
    expect(changePlayerSeat(before, stale, 3, clock())).toEqual({ ok: false, error: 'Choose a valid seat number.' });
    before.sessions[1].maxSeats = 8;
    const result = changePlayerSeat(before, stale, 3, clock()); if (!result.ok) throw Error('Expected current stale-context correction.');
    expect(result.state.playerSessions[0]).toMatchObject({ tableId: 'source', gameId: 'source-game', profileId: 'profile-moving', playerName: 'Canonical Session Name', seatNumber: 3 });
  });
});
