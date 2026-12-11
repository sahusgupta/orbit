import type { ClubInterest, ClubLedgerEntry } from './managementClubEntry.mjs';

export type GameStatus = 'Running' | 'Forming' | 'Paused' | 'Closed' | 'Failed to Start';
export type TableTag = 'Action' | 'Social' | 'Competitive' | 'Beginner-Friendly' | 'Deep-Stacked' | 'Relaxed' | 'Short-handed' | 'Full-ring' | 'Fast-moving' | 'Slow-moving';
export type IdentityCaptureMethod = 'id-barcode' | 'id-image-pdf417' | 'id-image-ocr' | 'player-camera-pdf417';
export type RecordingProfile = {
  id: string; name: string; orbitPlayerId?: string; email?: string; phone: string; address?: string;
  communicationPreferences?: { email: boolean; mail: boolean; sms: boolean };
  birthday: string; membershipStartDate: string; membershipExpirationDate: string; membershipExpiresAt?: string;
  membershipPlan?: 'day' | 'monthly'; membershipPaymentMethod?: 'app' | 'in-person' | 'core';
  membershipStatus?: 'Requested' | 'Approved' | 'Active' | 'Expired'; membershipRequestedAt?: string;
  membershipPriceLabel?: string; membershipPlanId?: string; membershipPlanName?: string; membershipDurationDays?: number;
  membershipPaymentStatus?: 'Not required' | 'Pending' | 'Paid' | 'Failed' | 'Refunded';
  membershipPaymentTransactionId?: string; membershipPaymentAmountCents?: number; savedTimeCreditMinutes?: number;
  archivedAt?: string; archivedReason?: string; totalTimePlayedHours: number; lastSessionTimePlayedHours: number;
  commonlyPlaysWithProfileIds: string[]; preferredGameId: string; preferredGameIds: string[];
  gamePlayCounts: Record<string, number>; mostPlayedGameId: string; preferredStakes: string;
  typicalBuyInMin: number; typicalBuyInMax: number; willingnessToMove: boolean; typicalAvailability: string;
  usualCompanions: string[]; preferredTags: TableTag[]; notes: string;
  identityReviewStatus?: 'Pending' | 'Approved' | 'Rejected' | 'Not required'; identityCaptureMethod?: IdentityCaptureMethod;
  identityCapturedAt?: string; identityReviewedAt?: string; identityReviewedByStaffId?: string;
};
export type RecordingTable = {
  id: string; physicalTableId?: string; gameId: string; label: string; status: GameStatus;
  seatsFilled: number; maxSeats: number; timeFeeBased?: boolean; collectionMode?: 'Time' | 'Drop';
  plannedPlayerIds?: string[]; tags: TableTag[]; startedAt: string; endedAt?: string; manualEdits?: Record<string, string>;
};
export type RecordingSession = {
  id: string; playerName: string; profileId?: string; gameId: string; tableId: string; seatNumber?: number;
  seatedAt: string; leftAt?: string; timePurchasedMinutes?: number; timeCreditAppliedMinutes?: number;
  timeRemainingMinutes?: number; lastTimeTickAt?: string; timeFeeEnabled?: boolean; manualEdits?: Record<string, string>;
};
export type RecordingBuyIn = {
  id: string; profileId?: string; playerName: string; tableId: string; gameId: string;
  amount: number; timestamp: string; note?: string;
};
export type RecordingTimeFee = {
  id: string; playerSessionId: string; tableId: string; gameId: string; playerName: string;
  minutes: number; amount: number; timestamp: string;
};
export type RecordingTableEvent = {
  id: string; type: 'Created' | 'Started' | 'Failed to Start' | 'Broke' | 'Merged' | 'Closed'; gameId: string;
  tableId?: string; profileId?: string; profileIds?: string[]; timestamp: string; playerCount: number; reason?: string; note: string;
};
export type CollectionProfile = { gameId: string; collectionMode: 'Time' | 'Drop'; hourlyFee: number; estimatedDropPerSeatHour: number };
export type CollectionState = { settings: {
  collectionProfiles: CollectionProfile[]; defaultCollectionMode: 'Time' | 'Drop'; defaultHourlyFee: number; defaultEstimatedDropPerSeatHour: number;
} };
export type SeatState = CollectionState & {
  games: Array<{ id: string; name: string }>; sessions: RecordingTable[]; profiles: RecordingProfile[]; interests: ClubInterest[];
  playerSessions: RecordingSession[]; buyIns: RecordingBuyIn[]; playerLedger: ClubLedgerEntry[]; timeFeeLogs: RecordingTimeFee[];
};
export type SeatPayload = { playerName?: string; profileId?: string; interestId?: string; requestedSeatNumber?: number;
  initialTimeMinutes?: number; initialBuyIn?: number; note?: string };
export type SeatClock = { createId: () => string; nowIso: () => string };
export type SeatedState<T extends SeatState> = Omit<T, 'sessions' | 'profiles' | 'interests' | 'playerSessions' | 'buyIns' | 'playerLedger' | 'timeFeeLogs'> & {
  sessions: RecordingTable[]; profiles: RecordingProfile[]; interests: ClubInterest[]; playerSessions: RecordingSession[];
  buyIns: RecordingBuyIn[]; playerLedger: ClubLedgerEntry[]; timeFeeLogs: RecordingTimeFee[];
};
export type SeatResult<T extends SeatState> = { ok: true; state: SeatedState<T>; seatNumber: number; playerName: string;
  profileId?: string; tableId: string; gameId: string } | { ok: false; error: string };
export type RecordingState = CollectionState & { sessions: RecordingTable[]; playerSessions: RecordingSession[];
  timeFeeLogs: RecordingTimeFee[]; tableEvents: RecordingTableEvent[]; buyIns: RecordingBuyIn[]; playerLedger: ClubLedgerEntry[] };
export type TimePurchaseState<T extends RecordingState> = Omit<T, 'playerSessions' | 'timeFeeLogs' | 'tableEvents'> & {
  playerSessions: RecordingSession[]; timeFeeLogs: RecordingTimeFee[]; tableEvents: RecordingTableEvent[];
};
export type BuyInState<T extends RecordingState> = Omit<T, 'buyIns' | 'playerLedger'> & { buyIns: RecordingBuyIn[]; playerLedger: ClubLedgerEntry[] };
