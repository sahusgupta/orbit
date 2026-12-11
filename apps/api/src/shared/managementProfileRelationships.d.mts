export type ProfileIdentity = { id: string; name: string };
export type ProfileReference = { profileId?: string; playerName: string };
export function normalizeProfileName(name: string): string;
export function resolveProfileForReference<TProfile extends ProfileIdentity>(reference: ProfileReference, profiles: TProfile[]): TProfile | undefined;
export function getProfileReferenceMatches<TReference extends ProfileReference, TProfile extends ProfileIdentity>(
  references: TReference[], profiles: TProfile[], profile: TProfile, isEligible?: (reference: TReference) => boolean
): TReference[];
export function findUniqueProfileReference<TReference extends ProfileReference, TProfile extends ProfileIdentity>(
  references: TReference[], profiles: TProfile[], profile: TProfile, isEligible?: (reference: TReference) => boolean
): TReference | undefined;
export function hasProfileReference<TReference extends ProfileReference, TProfile extends ProfileIdentity>(
  references: TReference[], profiles: TProfile[], profile: TProfile, isEligible?: (reference: TReference) => boolean
): boolean;
