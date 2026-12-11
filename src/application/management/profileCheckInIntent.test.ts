import { describe, expect, it } from 'vitest';
import { seedState } from '../../domain/state';
import type { AppState, Interest } from '../../domain/types';
import { buildPlayerProfile } from './profileCommands';
import { buildProfileCheckInIntent } from './profileCheckInIntent';

const timestamp = '2026-11-04T12:00:00.000Z';
const state = (): AppState => {
  const source = structuredClone(seedState);
  source.games = [{ id: 'preferred', name: 'Synthetic game', maxSeats: 8, minInRoomForLikely: 1, minFlexibleForLikely: 2, minTotalForViable: 6 }];
  source.profiles = [buildPlayerProfile(source, 'Synthetic private name', 'preferred', {}, {
    createProfileId: () => 'profile-one', todayDate: () => '2026-11-04', nextYearDate: () => '2027-11-04'
  })];
  return source;
};
const interest = (): Interest => ({ id: 'interest-one', profileId: 'profile-one', gameId: 'prior-game', playerName: 'Synthetic private name',
  status: 'Interested', timestamp, interestedAt: timestamp, notes: 'private'.repeat(200000), manualEdits: { notes: timestamp } });

describe('bounded profile check-in intent', () => {
  it('keeps the canonical relationship precondition and distinct preferred game without transporting customer metadata or retained history', () => {
    const source = state(); source.interests = [interest()];
    source.playerLedger = [{ id: 'history', type: 'Buy-In', playerName: 'Synthetic historical name', timestamp, note: '♠'.repeat(700000) }];
    const oldInterests = source.interests; const oldLedger = source.playerLedger;
    const result = buildProfileCheckInIntent(source, 'profile-one');
    expect(result).toEqual({ preferredGameId: 'preferred', precondition: { activeSessionId: null,
      activeInterest: { id: 'interest-one', gameId: 'prior-game', status: 'Interested', timestamp } } });
    expect(new TextEncoder().encode(JSON.stringify(result)).length).toBeLessThan(300);
    expect(JSON.stringify(result)).not.toMatch(/private|historical|notes|manualEdits|playerLedger/);
    expect(source.interests).toBe(oldInterests); expect(source.playerLedger).toBe(oldLedger);
  });

  it('does not even inspect the historical ledger when preparing bounded admission', () => {
    const source = state();
    Object.defineProperty(source, 'playerLedger', { get: () => { throw new Error('Historical ledger must not be inspected.'); } });
    expect(buildProfileCheckInIntent(source, 'profile-one').precondition).toEqual({ activeSessionId: null, activeInterest: null });
  });

  it('rejects missing or duplicate canonical identities without creating local business effects', () => {
    const source = state();
    expect(() => buildProfileCheckInIntent(source, 'missing')).toThrow('changed or is unavailable');
    source.profiles.push({ ...source.profiles[0] });
    expect(() => buildProfileCheckInIntent(source, 'profile-one')).toThrow('changed or is unavailable');
    expect(source.interests).toHaveLength(0); expect(source.playerLedger).toHaveLength(0);
  });

  it('ignores closed interest and does not guess an ambiguous unlinked name relationship', () => {
    const source = state(); source.interests = [{ ...interest(), status: 'Removed' }];
    expect(buildProfileCheckInIntent(source, 'profile-one').precondition.activeInterest).toBeNull();
    source.interests = [{ ...interest(), profileId: undefined }]; source.profiles.push({ ...source.profiles[0], id: 'profile-two' });
    expect(buildProfileCheckInIntent(source, 'profile-one').precondition.activeInterest).toBeNull();
  });
});
