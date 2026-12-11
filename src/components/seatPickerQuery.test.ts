import { describe, expect, it } from 'vitest';
import { seedState } from '../domain/state';
import type { GameSession, Interest } from '../domain/types';
import { buildPlayerProfile } from '../application/management/profileCommands';
import { getSeatPickerCandidates, getSeatPickerTypedProfile, type SeatPickerQueryState } from './seatPickerQuery';

const games = [{ id: 'holdem', name: 'Holdem', maxSeats: 8, minInRoomForLikely: 1, minFlexibleForLikely: 2, minTotalForViable: 6 },
  { id: 'omaha', name: 'Omaha Split', maxSeats: 8, minInRoomForLikely: 1, minFlexibleForLikely: 2, minTotalForViable: 6 }];
const table: GameSession = { id: 'table', gameId: 'holdem', label: 'Synthetic table', status: 'Running', seatsFilled: 0, maxSeats: 8, tags: [], startedAt: '2026-11-04T12:00:00Z' };
const profile = (id: string, name: string) => buildPlayerProfile({ ...seedState, games }, name, 'holdem', {}, {
  createProfileId: () => id, todayDate: () => '2026-11-04', nextYearDate: () => '2027-11-04'
});
const interest = (id: string, playerName: string, status: Interest['status'], profileId?: string): Interest => ({ id, playerName, status, profileId,
  gameId: 'omaha', timestamp: '2026-11-04T12:00:00Z', interestedAt: '2026-11-04T12:00:00Z', notes: '' });

describe('lazy seat-picker query parity', () => {
  it('preserves original profile/interest references and query ordering without mutating the supplied collections', () => {
    const alpha = profile('alpha', 'Alpha'), zulu = profile('zulu', 'Zulu'), arrived = interest('arrived', 'Zulu', 'Arrived', zulu.id);
    const state: SeatPickerQueryState = { profiles: [alpha, zulu], interests: [arrived], games, playerSessions: [] };
    const before = structuredClone(state); const result = getSeatPickerCandidates(state, table);
    expect(result.map((row) => row.profile.name)).toEqual(['Zulu', 'Alpha']); expect(result[0].profile).toBe(zulu); expect(result[0].activeInterest).toBe(arrived);
    expect(result[0].gameContext).toBe('Omaha Split'); expect(state).toEqual(before);
  });
  it('does not assign an ambiguous legacy name reference to either duplicate profile', () => {
    const state: SeatPickerQueryState = { profiles: [profile('one', 'Same Name'), profile('two', 'same name')],
      interests: [interest('legacy', 'Same Name', 'Arrived')], games, playerSessions: [] };
    const results = getSeatPickerCandidates(state, table);
    expect(results).toHaveLength(2); expect(results.every((row) => !row.isCheckedIn && row.activeInterest === undefined)).toBe(true);
  });
  it('ignores inactive and orphan Seated interests in the candidate checked-in indicator', () => {
    const player = profile('player', 'Synthetic');
    for (const status of ['Removed', 'Declined', 'Seated'] as const) {
      const state: SeatPickerQueryState = { profiles: [player], interests: [interest(status, player.name, status, player.id)], games, playerSessions: [] };
      expect(getSeatPickerCandidates(state, table)[0]).toMatchObject({ profile: player, activeInterest: undefined, isCheckedIn: false, gameContext: 'Holdem' });
    }
  });
  it('matches only an exact trimmed name for the typed-profile path, preserving first-match behavior', () => {
    const first = profile('first', '  Synthetic Player  '), duplicate = profile('second', 'synthetic player');
    const state = { profiles: [first, duplicate] };
    expect(getSeatPickerTypedProfile(state, ' SYNTHETIC PLAYER ')).toBe(first);
    expect(getSeatPickerTypedProfile(state, 'Synthetic')).toBeUndefined(); expect(getSeatPickerTypedProfile(state, '   ')).toBeUndefined();
  });
  it('reads only the narrow four collections and skips large note traversal for an empty query', () => {
    const player = profile('notes', 'Synthetic'); Object.defineProperty(player, 'notes', { get: () => { throw new Error('Empty search must not read retained profile notes.'); } });
    const source = { ...seedState, profiles: [player], games, interests: [], playerSessions: [] };
    const allowed = new Set(['profiles', 'games', 'interests', 'playerSessions']);
    const state = new Proxy(source, { get(target, key, receiver) {
      if (typeof key === 'string' && !allowed.has(key)) throw new Error(`Unexpected picker read: ${key}`); return Reflect.get(target, key, receiver);
    } });
    expect(getSeatPickerCandidates(state, table, '')[0].profile).toBe(player);
    expect(getSeatPickerTypedProfile(state, player.name)).toBe(player);
  });
  it('uses the current supplied arrays by reference after canonical replacement', () => {
    const original = profile('old', 'Old'), latest = profile('latest', 'Latest');
    const state: SeatPickerQueryState = { profiles: [original], interests: [], games, playerSessions: [] };
    expect(getSeatPickerCandidates(state, table)[0].profile).toBe(original);
    state.profiles = [latest]; expect(getSeatPickerCandidates(state, table)[0].profile).toBe(latest);
  });
});
