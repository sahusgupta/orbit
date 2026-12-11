/** @typedef {{id:string,name:string}} ProfileIdentity */
/** @typedef {{profileId?:string,playerName:string}} ProfileReference */

/** @param {string} name */
export const normalizeProfileName = (name) => name.trim().toLowerCase();
/** @param {ProfileReference} reference */
const hasAuthoritativeProfileId = (reference) => reference.profileId !== undefined;

/**
 * @template {ProfileIdentity} TProfile
 * @param {ProfileReference} reference
 * @param {TProfile[]} profiles
 * @returns {TProfile|undefined}
 */
export function resolveProfileForReference(reference, profiles) {
  if (hasAuthoritativeProfileId(reference)) return profiles.find((profile) => profile.id === reference.profileId);
  const normalizedName = normalizeProfileName(reference.playerName);
  const matches = profiles.filter((profile) => normalizeProfileName(profile.name) === normalizedName);
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * @template {ProfileReference} TReference
 * @template {ProfileIdentity} TProfile
 * @param {TReference[]} references
 * @param {TProfile[]} profiles
 * @param {TProfile} profile
 * @param {(reference:TReference)=>boolean} [isEligible]
 * @returns {TReference[]}
 */
export function getProfileReferenceMatches(references, profiles, profile, isEligible = () => true) {
  const eligibleReferences = references.filter(isEligible);
  const authoritativeMatches = eligibleReferences.filter((reference) => reference.profileId === profile.id);
  if (authoritativeMatches.length) return authoritativeMatches;
  const normalizedName = normalizeProfileName(profile.name);
  const matchingProfiles = profiles.filter((candidate) => normalizeProfileName(candidate.name) === normalizedName);
  if (matchingProfiles.length !== 1 || matchingProfiles[0].id !== profile.id) return [];
  const unlinkedNameMatches = eligibleReferences.filter(
    (reference) => !hasAuthoritativeProfileId(reference) && normalizeProfileName(reference.playerName) === normalizedName
  );
  return unlinkedNameMatches.length === 1 ? unlinkedNameMatches : [];
}

/**
 * @template {ProfileReference} TReference
 * @template {ProfileIdentity} TProfile
 * @param {TReference[]} references
 * @param {TProfile[]} profiles
 * @param {TProfile} profile
 * @param {(reference:TReference)=>boolean} [isEligible]
 * @returns {TReference|undefined}
 */
export function findUniqueProfileReference(references, profiles, profile, isEligible = () => true) {
  const matches = getProfileReferenceMatches(references, profiles, profile, isEligible);
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * @template {ProfileReference} TReference
 * @template {ProfileIdentity} TProfile
 * @param {TReference[]} references
 * @param {TProfile[]} profiles
 * @param {TProfile} profile
 * @param {(reference:TReference)=>boolean} [isEligible]
 */
export function hasProfileReference(references, profiles, profile, isEligible = () => true) {
  return getProfileReferenceMatches(references, profiles, profile, isEligible).length > 0;
}
