import type { AppState, GameSession } from '../domain/types';
import { activeInterestStatuses } from '../domain/participants';
import { findUniqueProfileReference } from '../lib/profileRelationships';

export type SeatPickerQueryState = Pick<AppState, 'profiles' | 'interests' | 'playerSessions' | 'games'>;

export const getSeatPickerCandidates = (state: SeatPickerQueryState, session: GameSession, query = '') => {
  const seatedProfileIds = new Set(
    state.playerSessions
      .filter((playerSession) => !playerSession.leftAt)
      .map((playerSession) => playerSession.profileId)
      .filter(Boolean)
  );
  const seatedNames = new Set(
    state.playerSessions
      .filter((playerSession) => !playerSession.leftAt)
      .map((playerSession) => playerSession.playerName.trim().toLowerCase())
      .filter(Boolean)
  );
  const queryParts = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return state.profiles
    .filter((profile) => {
      if (seatedProfileIds.has(profile.id) || seatedNames.has(profile.name.trim().toLowerCase())) return false;
      if (!queryParts.length) return true;
      const haystack = [
        profile.name,
        profile.phone,
        profile.preferredStakes,
        profile.notes,
        ...(profile.preferredGameIds || []).map((gameId) => state.games.find((game) => game.id === gameId)?.name || gameId)
      ].join(' ').toLowerCase();
      return queryParts.every((part) => haystack.includes(part));
    })
    .map((profile) => {
      const activeInterest = findUniqueProfileReference(
        state.interests,
        state.profiles,
        profile,
        (interest) => activeInterestStatuses.includes(interest.status)
      );
      const preferredGame = state.games.find((game) => game.id === (profile.preferredGameIds?.[0] || profile.preferredGameId));
      const isCheckedIn = Boolean(activeInterest?.status === 'Arrived' || activeInterest?.status === 'Seated');
      const gameContext = activeInterest
        ? state.games.find((game) => game.id === activeInterest.gameId)?.name
        : preferredGame?.name;
      return {
        profile,
        activeInterest,
        isCheckedIn,
        gameContext: gameContext || state.games.find((game) => game.id === session.gameId)?.name || 'Any game'
      };
    })
    .sort((left, right) => Number(right.isCheckedIn) - Number(left.isCheckedIn) || left.profile.name.localeCompare(right.profile.name));
};

export const getSeatPickerTypedProfile = (state: Pick<SeatPickerQueryState, 'profiles'>, query: string) => query.trim()
  ? state.profiles.find((profile) => profile.name.trim().toLowerCase() === query.trim().toLowerCase()) : undefined;
