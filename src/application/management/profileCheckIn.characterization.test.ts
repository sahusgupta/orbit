import { describe, expect, it } from 'vitest';
import { seedState } from '../../domain/state';
import type { AppState, Interest, PlayerProfile } from '../../domain/types';
import { checkProfileIntoClub } from './profileCommands';

const before = '2026-11-04T10:00:00.000Z';
const arrival = '2026-11-04T11:00:00.000Z';
const profile = (patch: Partial<PlayerProfile> = {}): PlayerProfile => ({
  id: 'profile-target', name: 'Synthetic Player', phone: '', birthday: '',
  membershipStartDate: '', membershipExpirationDate: '', totalTimePlayedHours: 0, lastSessionTimePlayedHours: 0,
  commonlyPlaysWithProfileIds: [], preferredGameId: 'preferred-legacy', preferredGameIds: ['preferred-game'],
  gamePlayCounts: {}, mostPlayedGameId: '', preferredStakes: '', typicalBuyInMin: 0, typicalBuyInMax: 0,
  willingnessToMove: false, typicalAvailability: '', usualCompanions: [], preferredTags: [], notes: '', ...patch
});
const interest = (patch: Partial<Interest> = {}): Interest => ({
  id: 'interest-existing', profileId: 'profile-target', playerName: 'Preserved Old Name', gameId: 'existing-game',
  status: 'Confirmed Coming', timestamp: before, interestedAt: before, notes: 'Preserved original note',
  manualEdits: { notes: before }, ...patch
});
const source = (target: PlayerProfile, patch: Partial<AppState> = {}): AppState => ({
  ...structuredClone(seedState), profiles: [target], interests: [], playerSessions: [],
  games: [{ id: 'first-game', name: 'Synthetic Game', maxSeats: 8, minInRoomForLikely: 2, minFlexibleForLikely: 3, minTotalForViable: 4 }],
  playerLedger: [{ id: 'history', type: 'Buy-In', amount: 75, playerName: 'Historical Player', timestamp: before,
    note: '♠'.repeat(700_000) }], ...patch
});
const dependencies = () => {
  const calls: string[] = [];
  let id = 0;
  return { calls, nowIso: () => { calls.push('clock'); return arrival; }, createId: () => { calls.push('id'); return `generated-${++id}`; } };
};

describe('profile club-entry characterization before sharing runtime logic', () => {
  it('calls the clock once before interest/ledger IDs and prepends both effects without rewriting retained history', () => {
    const target = profile();
    const original = source(target);
    const originalSnapshot = structuredClone(original);
    const dependency = dependencies();
    const result = checkProfileIntoClub(original, target, dependency);
    expect(dependency.calls).toEqual(['clock', 'id', 'id']);
    expect(result.preferredGameId).toBe('preferred-game');
    expect(result.state.interests).toEqual([{ id: 'generated-1', profileId: target.id, playerName: target.name,
      gameId: 'preferred-game', status: 'Arrived', timestamp: arrival, interestedAt: arrival, arrivedAt: arrival,
      notes: 'Checked in at club entry' }]);
    expect(result.state.playerLedger[0]).toEqual({ id: 'generated-2', type: 'Check-In', profileId: target.id,
      playerName: target.name, gameId: 'preferred-game', timestamp: arrival, note: 'Checked in at club entry' });
    expect(result.state.playerLedger[1]).toBe(original.playerLedger[0]);
    expect(result.state.profiles).toBe(original.profiles);
    expect(result.state.playerSessions).toBe(original.playerSessions);
    expect(new TextEncoder().encode(original.playerLedger[0].note).byteLength).toBeGreaterThan(2_000_000);
    expect(original).toEqual(originalSnapshot);
  });

  it('uses the existing active relationship game, retains order/old arrival/manual edits, and only allocates a ledger ID', () => {
    const target = profile();
    const existing = interest({ arrivedAt: before });
    const sibling = interest({ id: 'unrelated', profileId: 'another-profile' });
    const original = source(target, { interests: [sibling, existing] });
    const dependency = dependencies();
    const result = checkProfileIntoClub(original, target, dependency);
    expect(dependency.calls).toEqual(['clock', 'id']);
    expect(result.preferredGameId).toBe('preferred-game');
    expect(result.state.interests).toEqual([sibling, { ...existing, status: 'Arrived', timestamp: arrival }]);
    expect(result.state.interests[0]).toBe(sibling);
    expect(result.state.interests[1].manualEdits).toBe(existing.manualEdits);
    expect(result.state.playerLedger[0]).toMatchObject({ id: 'generated-1', gameId: 'existing-game', timestamp: arrival });
  });

  it('fills only absent interest lifecycle dates and preserves the note fallback and sibling references', () => {
    const target = profile();
    const existing = interest({ notes: '' });
    const result = checkProfileIntoClub(source(target, { interests: [existing] }), target, dependencies());
    expect(result.state.interests[0]).toEqual({ ...existing, status: 'Arrived', timestamp: arrival, arrivedAt: arrival,
      notes: 'Checked in at club entry' });
    expect(result.state.interests[0].interestedAt).toBe(before);
    expect(result.state.playerLedger[0].type).toBe('Check-In');
  });

  it('direct helper calls still create a ledger entry for Arrived/Seated; the main wrapper owns already-checked-in noops', () => {
    for (const status of ['Arrived', 'Seated'] as const) {
      const target = profile();
      const existing = interest({ status, arrivedAt: before });
      const original = source(target, { interests: [existing] });
      const result = checkProfileIntoClub(original, target, dependencies());
      expect(result.state.interests[0]).toMatchObject({ status, arrivedAt: before, timestamp: arrival });
      expect(result.state.playerLedger).toHaveLength(original.playerLedger.length + 1);
      expect(result.state.playerLedger[0]).toMatchObject({ type: 'Check-In', gameId: existing.gameId });
    }
  });

  it('ignores closed relationships and prepends a fresh active interest without removing old lifecycle history', () => {
    for (const status of ['Declined', 'No-Show', 'Left Before Seated', 'Removed'] as const) {
      const target = profile();
      const historical = interest({ status, closedAt: before });
      const original = source(target, { interests: [historical] });
      const result = checkProfileIntoClub(original, target, dependencies());
      expect(result.state.interests[0]).toMatchObject({ id: 'generated-1', gameId: 'preferred-game', status: 'Arrived' });
      expect(result.state.interests[1]).toBe(historical);
    }
  });

  it('adopts only a unique unlinked normalized name and never falls back from a broken authoritative profile link', () => {
    const target = profile();
    const unlinked = interest({ profileId: undefined, playerName: '  SYNTHETIC PLAYER  ' });
    const adopted = checkProfileIntoClub(source(target, { interests: [unlinked] }), target, dependencies());
    expect(adopted.state.interests).toHaveLength(1);
    expect(adopted.state.interests[0]).toMatchObject({ id: unlinked.id, profileId: target.id, playerName: unlinked.playerName, gameId: unlinked.gameId });
    const broken = { ...unlinked, profileId: 'missing-profile' };
    const unadopted = checkProfileIntoClub(source(target, { interests: [broken] }), target, dependencies());
    expect(unadopted.state.interests).toHaveLength(2);
    expect(unadopted.state.interests[1]).toBe(broken);
  });

  it('does not infer an ambiguous name relationship or replace several active authoritative relationships', () => {
    const target = profile();
    const first = interest({ id: 'first', profileId: undefined, playerName: target.name });
    const second = interest({ id: 'second', profileId: undefined, playerName: target.name });
    for (const records of [[first, second], [{ ...first, profileId: target.id }, { ...second, profileId: target.id }]]) {
      const result = checkProfileIntoClub(source(target, { interests: records }), target, dependencies());
      expect(result.state.interests).toHaveLength(3);
      expect(result.state.interests.slice(1)).toEqual(records);
      expect(result.state.interests[0]).toMatchObject({ id: 'generated-1', profileId: target.id, gameId: 'preferred-game' });
    }
    const sameNameProfile = profile({ id: 'another-profile' });
    const ambiguousProfile = checkProfileIntoClub(source(target, { profiles: [target, sameNameProfile], interests: [first] }), target, dependencies());
    expect(ambiguousProfile.state.interests).toHaveLength(2);
    expect(ambiguousProfile.state.interests[1]).toBe(first);
  });

  it('falls back to first game then the historical default, without reading preferredGameId legacy alias', () => {
    const target = profile({ preferredGameIds: [] });
    const fromFirstGame = checkProfileIntoClub(source(target), target, dependencies());
    expect(fromFirstGame.preferredGameId).toBe('first-game');
    const fromDefault = checkProfileIntoClub(source(target, { games: [] }), target, dependencies());
    expect(fromDefault.preferredGameId).toBe('nlh-1-2');
    expect(fromDefault.state.playerLedger[0].gameId).toBe('nlh-1-2');
  });
});
