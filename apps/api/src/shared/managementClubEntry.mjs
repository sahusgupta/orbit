import { findUniqueProfileReference, hasProfileReference } from './managementProfileRelationships.mjs';

/** @typedef {import('./managementClubEntry.mjs').ClubInterestStatus} ClubInterestStatus */
/** @typedef {import('./managementClubEntry.mjs').ClubInterest} ClubInterest */
/** @typedef {import('./managementClubEntry.mjs').ClubProfile} ClubProfile */
/** @typedef {import('./managementClubEntry.mjs').ClubPlayerSession} ClubPlayerSession */
/** @typedef {import('./managementClubEntry.mjs').ClubRelationshipState} ClubRelationshipState */
/** @typedef {import('./managementClubEntry.mjs').ClubEntryState} ClubEntryState */
/** @typedef {import('./managementClubEntry.mjs').ClubPresenceState} ClubPresenceState */
/** @typedef {import('./managementClubEntry.mjs').ClubLedgerEntry} ClubLedgerEntry */

/** @type {ClubInterestStatus[]} */
export const inactiveInterestStatuses = ['Declined', 'No-Show', 'Left Before Seated', 'Removed'];

/**
 * @param {ClubRelationshipState} state
 * @param {{id:string,name:string}} profile
 * @param {string} gameId
 * @param {ClubInterestStatus} status
 * @param {string} note
 * @param {string} timestamp
 * @param {()=>string} createId
 * @returns {ClubInterest[]}
 */
export function ensureWaitlistInterestRecords(state, profile, gameId, status, note, timestamp, createId) {
  const existingRelationship = findUniqueProfileReference(state.interests, state.profiles, profile,
    (interest) => !inactiveInterestStatuses.includes(interest.status));
  const existing = existingRelationship?.gameId === gameId ? existingRelationship : undefined;
  if (existing) {
    return state.interests.map((interest) => interest.id === existing.id ? {
      ...interest,
      status: interest.status === 'Seated' ? interest.status : status,
      profileId: profile.id,
      timestamp,
      interestedAt: interest.interestedAt ?? timestamp,
      arrivedAt: status === 'Arrived' ? interest.arrivedAt ?? timestamp : interest.arrivedAt,
      notes: interest.notes || note
    } : interest);
  }
  return [{ id: createId(), profileId: profile.id, playerName: profile.name, gameId, status, timestamp,
    interestedAt: timestamp, arrivedAt: status === 'Arrived' ? timestamp : undefined, notes: note }, ...state.interests];
}

/**
 * @template {ClubPlayerSession} TSession
 * @param {ClubRelationshipState & {playerSessions:TSession[]}} state
 * @param {{id:string,name:string}} profile
 * @returns {TSession|undefined}
 */
export function getActivePlayerSessionForProfile(state, profile) {
  return state.playerSessions.find((session) => session.profileId === profile.id && !session.leftAt)
    ?? findUniqueProfileReference(state.playerSessions, state.profiles, profile, (session) => !session.leftAt);
}

/** @param {ClubPresenceState} state @param {{id:string,name:string}} profile */
export function isProfileCheckedIntoClub(state, profile) {
  return Boolean(getActivePlayerSessionForProfile(state, profile))
    || hasProfileReference(state.interests.filter((interest) => interest.status === 'Arrived' || interest.status === 'Seated'), state.profiles, profile);
}

/**
 * @template {ClubEntryState} TState
 * @param {TState} state
 * @param {ClubProfile} profile
 * @param {{createId:()=>string,nowIso:()=>string}} dependencies
 * @returns {{preferredGameId:string,state:Omit<TState,'interests'|'playerLedger'>&{interests:ClubInterest[],playerLedger:ClubLedgerEntry[]}}}
 */
export function checkProfileIntoClubRecords(state, profile, dependencies) {
  const existingInterest = findUniqueProfileReference(state.interests, state.profiles, profile,
    (interest) => !inactiveInterestStatuses.includes(interest.status));
  const preferredGameId = profile.preferredGameIds[0] ?? state.games[0]?.id ?? 'nlh-1-2';
  const gameId = existingInterest?.gameId || preferredGameId;
  const timestamp = dependencies.nowIso();
  return { preferredGameId, state: { ...state,
    interests: ensureWaitlistInterestRecords(state, profile, gameId, 'Arrived', 'Checked in at club entry', timestamp, dependencies.createId),
    playerLedger: [{ id: dependencies.createId(), type: 'Check-In', profileId: profile.id, playerName: profile.name,
      gameId, timestamp, note: 'Checked in at club entry' }, ...state.playerLedger]
  } };
}
