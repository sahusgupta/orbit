export type ClubInterestStatus = 'Interested' | 'Confirmed Coming' | 'Arrived' | 'Seated' | 'Declined' | 'No-Show' | 'Left Before Seated' | 'Removed';
export type ClubProfile = { id: string; name: string; preferredGameIds: string[] };
export type ClubInterest = {
  id: string; profileId?: string; playerName: string; gameId: string; status: ClubInterestStatus;
  timestamp: string; interestedAt: string; confirmedAt?: string; arrivedAt?: string; seatedAt?: string; closedAt?: string;
  expectedArrivalTime?: string; availabilityStartTime?: string; availabilityEndTime?: string; tableId?: string;
  notes: string; manualEdits?: Record<string, string>;
};
export type ClubPlayerSession = { id: string; profileId?: string; playerName: string; leftAt?: string };
export type ClubLedgerEntry = {
  id: string; type: 'Check-In' | 'Buy-In' | 'Cash-Out'; profileId?: string; playerName: string;
  tableId?: string; gameId?: string; amount?: number; timestamp: string; note?: string;
};
export type ClubRelationshipState = { profiles: Array<{ id: string; name: string }>; interests: ClubInterest[] };
export type ClubEntryState = ClubRelationshipState & { games: Array<{ id: string }>; playerLedger: ClubLedgerEntry[] };
export type ClubPresenceState = ClubRelationshipState & { playerSessions: ClubPlayerSession[] };
export const inactiveInterestStatuses: ClubInterestStatus[];
export function ensureWaitlistInterestRecords(
  state: ClubRelationshipState, profile: { id: string; name: string }, gameId: string, status: ClubInterestStatus,
  note: string, timestamp: string, createId: () => string
): ClubInterest[];
export function getActivePlayerSessionForProfile<TSession extends ClubPlayerSession>(
  state: ClubRelationshipState & { playerSessions: TSession[] }, profile: { id: string; name: string }
): TSession | undefined;
export function isProfileCheckedIntoClub(state: ClubPresenceState, profile: { id: string; name: string }): boolean;
export function checkProfileIntoClubRecords<TState extends ClubEntryState>(
  state: TState, profile: ClubProfile, dependencies: { createId: () => string; nowIso: () => string }
): { preferredGameId: string; state: Omit<TState, 'interests' | 'playerLedger'> & { interests: ClubInterest[]; playerLedger: ClubLedgerEntry[] } };
