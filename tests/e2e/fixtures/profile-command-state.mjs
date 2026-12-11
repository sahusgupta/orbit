import { createCommandSmokeState } from './management-command-state.mjs';

export const profileSmokeAccount = 'profile-command-smoke';
export const profileSmokeKey = 'synthetic-profile-command-key';
export const profileSmokeOtherKey = 'synthetic-profile-other-key';
export const profileSmokeExpiredKey = 'synthetic-profile-expired-key';
export const profileSmokeTimestamp = '2026-11-04T04:00:00.000Z';
export const profileSmokeAccess = { authorized: true, licenseId: profileSmokeAccount, authorizationCode: profileSmokeKey,
  activatedAt: profileSmokeTimestamp, expiresAt: '2099-12-31T00:00:00.000Z' };
export const legacyProfilePrecondition = { id: 'legacy-profile-interest', gameId: 'legacy-game', status: 'Interested', timestamp: profileSmokeTimestamp };
export const profileSmokeCommand = (operationId, number, activeInterest = null) => ({ protocol: 'management-commands-v1', accountKey: profileSmokeAccount,
  operationId, type: 'profile.checkIn', profileId: `profile-${number}`, precondition: { activeSessionId: null, activeInterest } });
export const createProfileSmokeState = () => {
  const state = createCommandSmokeState();
  const template = state.profiles[0];
  state.profiles = Array.from({ length: 6 }, (_, index) => ({ ...template, id: `profile-${index + 1}`, name: `Synthetic Profile ${index + 1}`,
    notes: index === 0 ? template.notes : '' }));
  state.games.push({ ...state.games[0], id: 'legacy-game', name: 'Legacy Game' });
  state.interests = [{ ...legacyProfilePrecondition, profileId: 'profile-2', playerName: 'Synthetic Legacy Display Name',
    interestedAt: profileSmokeTimestamp, notes: '♣'.repeat(7000), manualEdits: { notes: '♦'.repeat(7000) }, futureCanonicalField: 'retained' }];
  state.settings.pilotAccess = profileSmokeAccess;
  state.settings.accountLogin = { username: 'synthetic-profile-owner', passwordSalt: 'synthetic-fixture-salt', passwordHash: 'synthetic-fixture-hash', createdAt: profileSmokeTimestamp };
  state.settings.clubAccount.clubName = 'Synthetic Profile Room';
  return state;
};
