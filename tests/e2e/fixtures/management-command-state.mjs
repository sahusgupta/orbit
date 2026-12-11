export const commandSmokeAccount = 'command-transport-smoke';
export const commandSmokeKey = 'synthetic-command-transport-key';
export const commandSmokeOtherKey = 'synthetic-command-other-tenant-key';
export const commandSmokeExpiredKey = 'synthetic-command-expired-key';
export const commandSmokeTimestamp = '2026-11-04T04:00:00.000Z';
export const commandSmokeAccess = {
  authorized: true, licenseId: commandSmokeAccount, authorizationCode: commandSmokeKey,
  activatedAt: commandSmokeTimestamp, expiresAt: '2099-12-31T00:00:00.000Z'
};
export const commandSmokeCommand = (operationId, interestId) => ({
  protocol: 'management-commands-v1', accountKey: commandSmokeAccount, operationId,
  type: 'waitlist.arrive', interestId,
  precondition: { status: 'Interested', gameId: 'synthetic-game', profileId: 'synthetic-profile', timestamp: commandSmokeTimestamp }
});
export const createCommandSmokeState = () => ({
  games: [{ id: 'synthetic-game', name: 'Synthetic Game', maxSeats: 8, minInRoomForLikely: 2, minFlexibleForLikely: 2, minTotalForViable: 4 }],
  physicalTables: [{ id: 'synthetic-table', label: 'Synthetic Command Table', maxSeats: 8, createdAt: commandSmokeTimestamp }],
  sessions: [{ id: 'synthetic-session', physicalTableId: 'synthetic-table', label: 'Synthetic Command Table', gameId: 'synthetic-game',
    status: 'Running', seatsFilled: 0, maxSeats: 8, collectionMode: 'Drop', tags: [], startedAt: commandSmokeTimestamp }], playerSessions: [],
  profiles: [{ id: 'synthetic-profile', name: 'Synthetic Historical Player', phone: '', birthday: '', membershipStartDate: '', membershipExpirationDate: '',
    totalTimePlayedHours: 0, lastSessionTimePlayedHours: 0, commonlyPlaysWithProfileIds: [], preferredGameId: 'synthetic-game', preferredGameIds: ['synthetic-game'],
    gamePlayCounts: {}, mostPlayedGameId: 'synthetic-game', preferredStakes: '', typicalBuyInMin: 0, typicalBuyInMax: 0, willingnessToMove: true,
    typicalAvailability: '', usualCompanions: [], preferredTags: [], notes: '♠'.repeat(710_000) }],
  interests: Array.from({ length: 8 }, (_, index) => ({ id: `interest-${index + 1}`, profileId: 'synthetic-profile', gameId: 'synthetic-game',
    playerName: `Synthetic Arrival ${index + 1}`, status: 'Interested', timestamp: commandSmokeTimestamp })),
  playerLedger: [{ id: 'historical-ledger', type: 'Buy-In', playerName: 'Synthetic Historical Player', amount: 75, timestamp: commandSmokeTimestamp }],
  settings: { pilotAccess: commandSmokeAccess, staffAccounts: [],
    clubAccount: { clubName: 'Synthetic Command Room', accountName: 'Synthetic Command Owner', email: 'synthetic@example.test' },
    accountLogin: { username: 'synthetic-command-owner', passwordSalt: 'synthetic-fixture-salt', passwordHash: 'synthetic-fixture-hash', createdAt: commandSmokeTimestamp } }
});
