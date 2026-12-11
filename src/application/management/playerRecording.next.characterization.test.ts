import { describe, expect, it } from 'vitest';
import { seedState } from '../../domain/state';
import type { AppState, PlayerProfile, PlayerSession } from '../../domain/types';
import { seatPlayerInState } from './seatingCommands';
import { addPlayerBuyIn, addPlayerTime } from './playerSessionCommands';

const oldTime = '2026-11-04T15:00:00.000Z';
const nowTime = '2026-11-04T15:00:45.000Z';
const laterTime = '2026-11-04T15:00:46.000Z';
const retainedNote = '♠'.repeat(700_000);
const profile: PlayerProfile = {
  id: 'profile', name: 'Synthetic Player', phone: '', birthday: '', membershipStartDate: '', membershipExpirationDate: '',
  totalTimePlayedHours: 0, lastSessionTimePlayedHours: 0, commonlyPlaysWithProfileIds: [], preferredGameId: 'game',
  preferredGameIds: ['game'], gamePlayCounts: { game: 3 }, mostPlayedGameId: 'game', preferredStakes: '',
  typicalBuyInMin: 0, typicalBuyInMax: 0, willingnessToMove: false, typicalAvailability: '', usualCompanions: [], preferredTags: [], notes: ''
};
const player: PlayerSession = { id: 'player-session', profileId: profile.id, playerName: profile.name, gameId: 'game', tableId: 'table',
  seatNumber: 1, seatedAt: oldTime, timePurchasedMinutes: 30, timeRemainingMinutes: 30, lastTimeTickAt: oldTime, timeFeeEnabled: true };
const state = (): AppState => ({
  ...structuredClone(seedState), games: [{ id: 'game', name: 'Synthetic Game', maxSeats: 8, minInRoomForLikely: 2, minFlexibleForLikely: 3, minTotalForViable: 4 }],
  profiles: [{ ...profile }], interests: [{ id: 'interest', profileId: profile.id, playerName: profile.name, gameId: 'game',
    status: 'Arrived', timestamp: oldTime, interestedAt: oldTime, arrivedAt: oldTime, notes: 'Retained note', manualEdits: { notes: oldTime } }],
  sessions: [{ id: 'table', gameId: 'game', label: 'Synthetic Table', status: 'Running', maxSeats: 8, seatsFilled: 1,
    collectionMode: 'Time', timeFeeBased: true, startedAt: oldTime, tags: [] }],
  playerSessions: [{ ...player }], buyIns: [], timeFeeLogs: [], tableEvents: [],
  playerLedger: [{ id: 'retained-history', type: 'Buy-In', amount: 75, playerName: 'Historical Player', timestamp: oldTime, note: retainedNote }],
  settings: { ...structuredClone(seedState.settings), defaultHourlyFee: 12,
    collectionProfiles: [{ gameId: 'game', collectionMode: 'Time', hourlyFee: 99, estimatedDropPerSeatHour: 0 }] }
});
const dependencies = () => {
  const calls: string[] = [];
  let nextId = 0;
  let nextTime = 0;
  return { calls,
    createId: () => { calls.push('id'); return `generated-${++nextId}`; },
    nowIso: () => { calls.push('iso'); return nextTime++ === 0 ? nowTime : laterTime; },
    nowMs: () => { calls.push('milliseconds'); return Date.parse(nowTime); }
  };
};

describe('next ordinary player-recording commands before any shared extraction', () => {
  it('seats with one clock then session/buy-in/ledger/check-in/time IDs, exact ordering and retained history above2MB', () => {
    const source = state();
    source.sessions[0] = { ...source.sessions[0], status: 'Forming', startedAt: '' };
    source.playerSessions = [{ ...player, id: 'other-session', profileId: 'other-profile', playerName: 'Other Player' }];
    const dependency = dependencies();
    const result = seatPlayerInState(source, 'table', { profileId: profile.id, interestId: 'interest', requestedSeatNumber: 2,
      initialTimeMinutes: 30.5, initialBuyIn: 75.25, note: 'Seat picker' }, dependency);
    if (!result.ok) throw new Error(result.error);
    expect(dependency.calls).toEqual(['iso', 'id', 'id', 'id', 'id', 'id']);
    expect(result.state.playerSessions[1]).toEqual({ id: 'generated-1', playerName: profile.name, profileId: profile.id, gameId: 'game', tableId: 'table',
      seatNumber: 2, seatedAt: nowTime, timePurchasedMinutes: 30.5, timeRemainingMinutes: 30.5, lastTimeTickAt: nowTime, timeFeeEnabled: true });
    expect(result.state.buyIns[0]).toMatchObject({ id: 'generated-2', amount: 75.25, timestamp: nowTime, note: 'Initial buy-in' });
    expect(result.state.playerLedger.slice(0, 2)).toEqual([
      { id: 'generated-3', type: 'Buy-In', profileId: profile.id, playerName: profile.name, tableId: 'table', gameId: 'game', amount: 75.25, timestamp: nowTime, note: 'Initial buy-in' },
      { id: 'generated-4', type: 'Check-In', profileId: profile.id, playerName: profile.name, tableId: 'table', gameId: 'game', timestamp: nowTime, note: 'Seat picker: seat 2' }
    ]);
    expect(result.state.playerLedger[2]).toBe(source.playerLedger[0]);
    expect(result.state.timeFeeLogs[0]).toMatchObject({ id: 'generated-5', playerSessionId: 'generated-1', minutes: 30.5, timestamp: nowTime });
    expect(result.state.timeFeeLogs[0].amount).toBeCloseTo(6.1);
    expect(result.state.interests[0]).toEqual({ ...source.interests[0], status: 'Seated', seatedAt: nowTime, timestamp: nowTime });
    expect(result.state.interests[0].manualEdits).toBe(source.interests[0].manualEdits);
    expect(result.state.sessions[0]).toMatchObject({ status: 'Running', seatsFilled: 2, startedAt: nowTime });
    expect(result.state.profiles[0].gamePlayCounts.game).toBe(4);
    expect(new TextEncoder().encode(source.playerLedger[0].note).byteLength).toBeGreaterThan(2_000_000);
    expect(source.sessions[0].status).toBe('Forming');
    expect(source.interests[0].status).toBe('Arrived');
  });

  it('performs no allocation for a closed table and only the initial clock for duplicate player or occupied requested seat', () => {
    const closed = state(); closed.sessions[0].status = 'Closed';
    const missingDependencies = dependencies();
    expect(seatPlayerInState(closed, 'table', { profileId: profile.id }, missingDependencies)).toEqual({ ok: false, error: 'This table is no longer open.' });
    expect(missingDependencies.calls).toEqual([]);
    const duplicateDependencies = dependencies();
    expect(seatPlayerInState(state(), 'table', { profileId: profile.id }, duplicateDependencies)).toMatchObject({ ok: false, error: `${profile.name} is already seated.` });
    expect(duplicateDependencies.calls).toEqual(['iso']);
    const occupied = state(); occupied.playerSessions[0].profileId = 'other-profile';
    const occupiedDependencies = dependencies();
    expect(seatPlayerInState(occupied, 'table', { profileId: profile.id, requestedSeatNumber: 1 }, occupiedDependencies)).toEqual({ ok: false, error: 'Table full. No open seats remain.' });
    expect(occupiedDependencies.calls).toEqual(['iso']);
  });

  it('captures helper-versus-wrapper policy: explicit interest IDs may target another game/status and zero initial buy-in simply has no effect', () => {
    const source = state(); source.playerSessions = [];
    source.interests[0] = { ...source.interests[0], gameId: 'old-game', status: 'Declined' };
    const result = seatPlayerInState(source, 'table', { profileId: profile.id, interestId: 'interest', requestedSeatNumber: 1, initialBuyIn: 0 }, dependencies());
    if (!result.ok) throw new Error(result.error);
    expect(result.state.interests[0]).toMatchObject({ gameId: 'old-game', status: 'Seated' });
    expect(result.state.playerSessions[0].gameId).toBe('game');
    expect(result.state.buyIns).toBe(source.buyIns);
    expect(result.state.playerLedger[0]).toMatchObject({ type: 'Check-In' });
  });

  it('time purchase resolves the current session, keeps fractional elapsed seconds, and appends fee then Merged time-added event using global hourly fee', () => {
    const source = state();
    const dependency = dependencies();
    const selected = { ...player, playerName: 'Stale Name', tableId: 'stale-table', gameId: 'stale-game' };
    const result = addPlayerTime(source, selected, 2.5, dependency);
    if (!result.ok) throw new Error(result.error || 'Expected a current session');
    expect(dependency.calls).toEqual(['milliseconds', 'iso', 'id', 'id']);
    expect(result.state.playerSessions[0]).toMatchObject({ timePurchasedMinutes: 32.5, timeRemainingMinutes: 31.75, lastTimeTickAt: nowTime, timeFeeEnabled: true });
    expect(result.state.timeFeeLogs).toEqual([{ id: 'generated-1', playerSessionId: player.id, tableId: 'table', gameId: 'game', playerName: profile.name,
      minutes: 2.5, amount: 0.5, timestamp: nowTime }]);
    expect(result.state.tableEvents).toEqual([{ id: 'generated-2', type: 'Merged', gameId: 'game', tableId: 'table', timestamp: nowTime, playerCount: 1,
      reason: 'time added', profileId: profile.id, note: `2.5 minutes added for ${profile.name}` }]);
    expect(result.state.playerLedger).toBe(source.playerLedger);
    expect(result.state.profiles).toBe(source.profiles);
    expect(source.playerSessions[0].timeRemainingMinutes).toBe(30);
  });

  it('time helper rejects invalid/missing/closed sessions before clocks but does not itself reject a closed or Drop table', () => {
    for (const minutes of [0, -1, NaN, Infinity]) {
      const dependency = dependencies();
      expect(addPlayerTime(state(), player, minutes, dependency).ok).toBe(false);
      expect(dependency.calls).toEqual([]);
    }
    const missing = state(); missing.playerSessions = [];
    expect(addPlayerTime(missing, player, 30, dependencies())).toEqual({ ok: false, error: 'This player session no longer exists.' });
    const closedPlayer = state(); closedPlayer.playerSessions[0].leftAt = oldTime;
    expect(addPlayerTime(closedPlayer, player, 30, dependencies())).toEqual({ ok: false, error: 'This player session is already closed.' });
    const closedTable = state(); closedTable.sessions[0] = { ...closedTable.sessions[0], status: 'Closed', collectionMode: 'Drop', timeFeeBased: false };
    const allowedByHelper = addPlayerTime(closedTable, player, 30, dependencies());
    expect(allowedByHelper.ok).toBe(true);
  });

  it('buy-in creates buy-in ID/time then ledger ID/time, preserving fractional amount/note and prepending history without time or profile effects', () => {
    const source = state();
    const dependency = dependencies();
    const result = addPlayerBuyIn(source, player, 0.005, '  Exact supplied note  ', dependency);
    if (!result.ok) throw new Error(result.error || 'Expected positive buy-in');
    expect(dependency.calls).toEqual(['id', 'iso', 'id', 'iso']);
    expect(result.state.buyIns).toEqual([{ id: 'generated-1', profileId: profile.id, playerName: profile.name, tableId: 'table', gameId: 'game',
      amount: 0.005, timestamp: nowTime, note: '  Exact supplied note  ' }]);
    expect(result.state.playerLedger[0]).toEqual({ id: 'generated-2', type: 'Buy-In', profileId: profile.id, playerName: profile.name, tableId: 'table', gameId: 'game',
      amount: 0.005, timestamp: laterTime, note: '  Exact supplied note  ' });
    expect(result.state.playerLedger[1]).toBe(source.playerLedger[0]);
    expect(result.state.playerSessions).toBe(source.playerSessions);
    expect(result.state.profiles).toBe(source.profiles);
    expect(result.state.timeFeeLogs).toBe(source.timeFeeLogs);
  });

  it('buy-in validates finite positive amounts before clocks, but uses the supplied stale/closed session rather than resolving canonical state', () => {
    for (const amount of [0, -1, NaN, Infinity]) {
      const dependency = dependencies();
      expect(addPlayerBuyIn(state(), player, amount, '', dependency)).toEqual({ ok: false, error: 'Enter a buy-in amount.' });
      expect(dependency.calls).toEqual([]);
    }
    const source = state(); source.playerSessions = [];
    const stale = { ...player, tableId: 'previous-table', gameId: 'previous-game', playerName: 'Previous Name', leftAt: oldTime };
    const result = addPlayerBuyIn(source, stale, 125, '', dependencies());
    if (!result.ok) throw new Error(result.error || 'Expected current helper behavior');
    expect(result.state.buyIns[0]).toMatchObject({ tableId: 'previous-table', gameId: 'previous-game', playerName: 'Previous Name' });
    expect(result.state.playerLedger[0]).toMatchObject({ tableId: 'previous-table', amount: 125 });
  });
});
