import type { ProfileCheckInCommand } from '../../domain/managementCommands';
import type { AppState } from '../../domain/types';
import { inactiveInterestStatuses } from '../../domain/participants';
import { findUniqueProfileReference } from '../../lib/profileRelationships';

/** Derive bounded intent from a clean canonical projection, never customer metadata or history. */
export function buildProfileCheckInIntent(state: AppState, profileId: string): {
  precondition: ProfileCheckInCommand['precondition']; preferredGameId: string;
} {
  const profiles = state.profiles.filter((profile) => profile.id === profileId);
  if (profiles.length !== 1) throw new Error('This profile changed or is unavailable. Recover current room updates before checking it in.');
  const profile = profiles[0];
  const interest = findUniqueProfileReference(state.interests, state.profiles, profile,
    (row) => !inactiveInterestStatuses.includes(row.status));
  let activeInterest: ProfileCheckInCommand['precondition']['activeInterest'] = null;
  if (interest) {
    const status = interest.status;
    if (status !== 'Interested' && status !== 'Confirmed Coming' && status !== 'Arrived' && status !== 'Seated') {
      throw new Error('The current waitlist relationship requires recovery before check-in.');
    }
    activeInterest = { id: interest.id, gameId: interest.gameId, status, timestamp: interest.timestamp };
  }
  return { preferredGameId: profile.preferredGameIds[0] ?? state.games[0]?.id ?? 'nlh-1-2',
    precondition: { activeSessionId: null, activeInterest } };
}
