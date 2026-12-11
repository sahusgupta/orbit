import type { RecordingSession, RecordingTable, RecordingTableEvent, SeatClock } from './managementRecordingTypes.mjs';

export type MovementCorrection = { id: string; entity: string; field: string; note: string; timestamp: string };
export type SessionCorrectionState = { playerSessions: RecordingSession[]; correctionLog: MovementCorrection[] };
export type MovementState = { sessions: RecordingTable[]; playerSessions: RecordingSession[]; tableEvents: RecordingTableEvent[] };
export type CorrectedState<T extends SessionCorrectionState> = Omit<T, 'playerSessions' | 'correctionLog'> & {
  playerSessions: RecordingSession[]; correctionLog: MovementCorrection[];
};
export type MovedState<T extends MovementState> = Omit<T, 'sessions' | 'playerSessions' | 'tableEvents'> & {
  sessions: RecordingTable[]; playerSessions: RecordingSession[]; tableEvents: RecordingTableEvent[];
};
// Match the existing seat-count helper's precise generic result on both calls.
type SeatCountedState<T extends { sessions: RecordingTable[] }> = Omit<T, 'sessions'> & { sessions: RecordingTable[] };
export type MovementResult<T extends MovementState> = { ok: true; state: SeatCountedState<SeatCountedState<MovedState<T>>>; sourceTableId: string; targetTableId: string; seatNumber: number }
  | { ok: false; reason: 'same-table' | 'missing-target' | 'full-target'; error?: string };
export function movePlayerToTable<T extends MovementState>(state: T, playerSession: RecordingSession, targetTableId: string, dependencies: SeatClock): MovementResult<T>;
export function correctPlayerSession<T extends SessionCorrectionState>(state: T, sessionId: string, patch: Partial<RecordingSession>, editKey: string, dependencies: SeatClock): CorrectedState<T>;
export function getPlayerSeatChangeError(state: Pick<MovementState, 'sessions' | 'playerSessions'>, playerSession: RecordingSession, seatNumber: number): string | null;
export function changePlayerSeat<T extends SessionCorrectionState & Pick<MovementState, 'sessions'>>(state: T, playerSession: RecordingSession, seatNumber: number, dependencies: SeatClock):
  { ok: true; state: CorrectedState<T> } | { ok: false; error?: string };
