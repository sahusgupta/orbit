/** @param {import('./managementRecordingTypes.mjs').CollectionState} state @param {string} gameId */
export function getCollectionProfile(state, gameId) {
  const configuredProfile = state.settings.collectionProfiles.find((profile) => profile.gameId === gameId);
  return {
    ...configuredProfile,
    gameId,
    collectionMode: configuredProfile?.collectionMode ?? state.settings.defaultCollectionMode,
    hourlyFee: state.settings.defaultHourlyFee,
    estimatedDropPerSeatHour: configuredProfile?.estimatedDropPerSeatHour ?? state.settings.defaultEstimatedDropPerSeatHour
  };
}
