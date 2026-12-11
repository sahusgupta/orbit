import { createCommandSmokeState } from './management-command-state.mjs';

export const recordingAccount = 'recording-command-smoke';
export const recordingKey = 'synthetic-recording-command-key';
export const recordingOtherKey = 'synthetic-recording-other-key';
export const recordingExpiredKey = 'synthetic-recording-expired-key';
export const recordingTimestamp = '2026-11-04T04:00:00.000Z';
export const recordingAccess = { authorized: true, licenseId: recordingAccount, authorizationCode: recordingKey,
  activatedAt: recordingTimestamp, expiresAt: '2099-12-31T00:00:00.000Z' };
export const recordingTypes = ['waitlist.arrive', 'profile.checkIn', 'player.seat', 'session.time.purchase', 'session.buyIn'];
export const recordingProfileName = number => `Synthetic Recording ${number}`;
export const historicalLedger = () => [
  ...Array.from({ length: 5000 }, (_, index) => ({ id: `history-check-in-${index}`, type: 'Check-In', profileId: `history-profile-${index}`,
    playerName: `Synthetic Historical ${index}`, gameId: 'synthetic-game', tableId: 'history-table', timestamp: '2025-01-01T04:00:00.000Z',
    note: `Retained audit event ${index}: ${'♠'.repeat(120)}` })),
  { id: 'history-buy-in', type: 'Buy-In', playerName: 'Synthetic Historical', gameId: 'synthetic-game', tableId: 'history-table',
    timestamp: '2025-01-01T04:00:00.000Z', amount: 75, note: 'Retained financial history' }
];
export const recordingInterest = number => number === 2 ? { id: 'legacy-recording-interest', profileId: 'recording-profile-2', gameId: 'legacy-game',
  status: 'Interested', timestamp: recordingTimestamp } : number === 3 ? { id: 'orphan-recording-interest', profileId: 'recording-profile-3', gameId: 'synthetic-game',
  status: 'Seated', timestamp: recordingTimestamp } : null;
export const createRecordingState = () => {
  const state = createCommandSmokeState(), template = state.profiles[0];
  state.profiles = Array.from({ length: 12 }, (_, index) => ({ ...template, id: `recording-profile-${index + 1}`, name: recordingProfileName(index + 1),
    notes: '', preferredGameIds: ['synthetic-game', 'synthetic-game'], gamePlayCounts: { 'synthetic-game': 3 } }));
  state.games.push({ ...state.games[0], id: 'legacy-game', name: 'Legacy Recording Game' });
  state.sessions[0] = { ...state.sessions[0], label: 'Synthetic Recording Table', status: 'Forming', maxSeats: 12, seatsFilled: 1,
    collectionMode: 'Time', timeFeeBased: true, startedAt: '' };
  state.physicalTables[0] = { ...state.physicalTables[0], label: 'Synthetic Recording Table', maxSeats: 12 };
  state.playerSessions = [{ id: 'recording-existing-session', profileId: 'recording-profile-12', playerName: recordingProfileName(12),
    gameId: 'synthetic-game', tableId: 'synthetic-session', seatNumber: 1, seatedAt: recordingTimestamp,
    timePurchasedMinutes: 60, timeRemainingMinutes: 60, lastTimeTickAt: recordingTimestamp, timeFeeEnabled: false }];
  state.interests = [2, 3].map(number => ({ ...recordingInterest(number), playerName: `Synthetic Legacy Recording ${number}`, interestedAt: recordingTimestamp,
    ...(number === 3 ? { arrivedAt: recordingTimestamp } : {}), notes: number === 2 ? '♣'.repeat(7000) : '',
    manualEdits: { notes: '♦'.repeat(7000) }, futureCanonicalField: 'retained' }));
  state.playerLedger = historicalLedger(); state.buyIns = []; state.timeFeeLogs = []; state.tableEvents = [];
  state.settings = { ...state.settings, pilotAccess: recordingAccess, defaultHourlyFee: 12, defaultCollectionMode: 'Time', defaultEstimatedDropPerSeatHour: 0,
    collectionProfiles: [{ gameId: 'synthetic-game', collectionMode: 'Time', hourlyFee: 99, estimatedDropPerSeatHour: 0 }],
    accountLogin: { username: 'synthetic-recording-owner', passwordSalt: 'synthetic-fixture-salt', passwordHash: 'synthetic-fixture-hash', createdAt: recordingTimestamp },
    clubAccount: { ...state.settings.clubAccount, clubName: 'Synthetic Recording Room' } };
  return state;
};
const observed = (value, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
export const recordingBinding = row => observed(row, ['profileId', 'tableId', 'gameId', 'seatedAt', 'leftAt']);
export const recordingTimer = row => observed(row, ['timePurchasedMinutes', 'timeRemainingMinutes', 'lastTimeTickAt', 'timeFeeEnabled', 'timeCreditAppliedMinutes']);
const base = (type, operationId) => ({ protocol: 'management-commands-v1', accountKey: recordingAccount, operationId, type });
export const recordingSeat = (operationId, number, requestedSeatNumber, options = {}) => ({ ...base('player.seat', operationId), source: 'profile-seat-picker',
  tableId: 'synthetic-session', profileId: `recording-profile-${number}`, ...(requestedSeatNumber === undefined ? {} : { requestedSeatNumber }),
  ...(options.minutes === undefined ? {} : { initialTimeMinutes: options.minutes }), ...(options.amount === undefined ? {} : { initialBuyIn: options.amount }),
  precondition: { tableGameId: 'synthetic-game', hadActiveInterest: number === 2, interest: recordingInterest(number),
    ...(options.minutes === undefined ? {} : { initialTimePrice: { timeCollection: true, hourlyFee: options.hourlyFee ?? 12 } }) } });
export const recordingTime = (operationId, row, minutes = 0.5, hourlyFee = 12) => ({ ...base('session.time.purchase', operationId), playerSessionId: row.id,
  minutes, precondition: { session: recordingBinding(row), timer: recordingTimer(row), price: { hourlyFee, timeCollection: true } } });
export const recordingBuy = (operationId, row, amount = 0.005, note = ' explicit recording note ') => ({ ...base('session.buyIn', operationId),
  playerSessionId: row.id, amount, note, precondition: { session: recordingBinding(row) } });
