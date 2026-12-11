import type { RecordingSession, RecordingTable, SeatClock, SeatPayload, SeatResult, SeatState } from './managementRecordingTypes.mjs';
export function getActivePlayerSessionsForTable(state: { playerSessions: RecordingSession[] }, tableId: string): RecordingSession[];
export function getAvailableSeatNumber(state: { playerSessions: RecordingSession[] }, session: Pick<RecordingTable, 'id' | 'maxSeats'>, requestedSeat?: number): number | undefined;
export function syncSessionSeatCount<T extends { sessions: RecordingTable[]; playerSessions: RecordingSession[] }>(
  state: T, tableId: string, patch?: Partial<RecordingTable>
): Omit<T, 'sessions'> & { sessions: RecordingTable[] };
export function seatPlayerInState<T extends SeatState>(state: T, tableId: string, payload: SeatPayload, dependencies: SeatClock): SeatResult<T>;
