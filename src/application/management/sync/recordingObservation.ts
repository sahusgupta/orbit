import type { AppState, PlayerSession } from '../../../domain/types';
import { tableStatusClass } from '../../../../apps/api/src/shared/managementSessionMovementCommands.mjs';

type SessionBinding = Pick<PlayerSession, 'id' | 'tableId' | 'gameId' | 'profileId' | 'seatedAt' | 'leftAt'>;
type TimerSession = SessionBinding & Pick<PlayerSession,
  'timePurchasedMinutes' | 'timeRemainingMinutes' | 'lastTimeTickAt' | 'timeFeeEnabled' | 'timeCreditAppliedMinutes'>;
type MovementSession = SessionBinding & Pick<PlayerSession, 'seatNumber'>;
type MovementTable = Pick<AppState['sessions'][number], 'id' | 'gameId' | 'status' | 'maxSeats'>;
export type RecordingActionObservation =
  | { type: 'session.buyIn'; playerSession: SessionBinding }
  | { type: 'session.time.purchase'; playerSession: TimerSession; hourlyFee: number; timeCollection: boolean }
  | { type: 'player.seat'; tableId: string; gameId: string; timeCollection: boolean; hourlyFee?: number }
  | { type: 'session.move'; playerSession: MovementSession; sourceTable: MovementTable | null; targetTable: MovementTable }
  | { type: 'session.seat.correct'; playerSession: MovementSession; table: MovementTable };

export const recordingObservationChangedMessage = 'Room values changed; review the current player and price.';
export const movementObservationChangedMessage = 'Room values changed; review the current player, table and seat.';
export const observationChangedMessage = (observation: RecordingActionObservation) =>
  observation.type === 'session.move' || observation.type === 'session.seat.correct' ? movementObservationChangedMessage : recordingObservationChangedMessage;
const sameMovementTable = (observed: MovementTable, current: AppState['sessions'][number]) => {
  const status = tableStatusClass(observed.status);
  return observed.id === current.id && observed.gameId === current.gameId && observed.maxSeats === current.maxSeats
    && status !== undefined && status === tableStatusClass(current.status);
};
const sameBinding = (observed: SessionBinding, current: PlayerSession) =>
  (['id', 'tableId', 'gameId', 'profileId', 'seatedAt', 'leftAt'] as const).every(key => observed[key] === current[key]);
// These are the existing renderer normalization meanings. Raw own-property
// presence remains the recording intent builder's separate responsibility.
const timer = (session: TimerSession) => ({
  timePurchasedMinutes: session.timePurchasedMinutes ?? 0,
  timeRemainingMinutes: session.timeRemainingMinutes ?? 0,
  timeCreditAppliedMinutes: Math.max(0, Number(session.timeCreditAppliedMinutes) || 0),
  lastTimeTickAt: session.lastTimeTickAt ?? session.seatedAt,
  timeFeeEnabled: session.timeFeeEnabled ?? Boolean(Reflect.get(session, 'timeRakeEnabled'))
});
const isTimeCollection = (table: AppState['sessions'][number] | undefined) => Boolean(table?.timeFeeBased || table?.collectionMode === 'Time');

/** Check only what this form observed; do not bind unrelated totals or seats. */
export function recordingObservationMatches(state: AppState, observation: RecordingActionObservation): boolean {
  if (observation.type === 'player.seat') {
    const tables = state.sessions.filter(row => row.id === observation.tableId), table = tables[0];
    return tables.length === 1 && table.gameId === observation.gameId && isTimeCollection(table) === observation.timeCollection
      && (observation.hourlyFee === undefined || state.settings.defaultHourlyFee === observation.hourlyFee);
  }
  const sessions = state.playerSessions.filter(row => row.id === observation.playerSession.id), current = sessions[0];
  if (sessions.length !== 1 || !sameBinding(observation.playerSession, current)) return false;
  if (observation.type === 'session.move' || observation.type === 'session.seat.correct') {
    if (current.seatNumber !== observation.playerSession.seatNumber) return false;
    const sources = state.sessions.filter(row => row.id === current.tableId);
    if (observation.type === 'session.seat.correct') return sources.length === 1 && sameMovementTable(observation.table, sources[0]);
    const targets = state.sessions.filter(row => row.id === observation.targetTable.id);
    return (observation.sourceTable === null ? sources.length === 0 : sources.length === 1 && sameMovementTable(observation.sourceTable, sources[0]))
      && targets.length === 1 && sameMovementTable(observation.targetTable, targets[0]);
  }
  if (observation.type === 'session.buyIn') return true;
  const tables = state.sessions.filter(row => row.id === current.tableId);
  if (tables.length > 1 || isTimeCollection(tables[0]) !== observation.timeCollection || state.settings.defaultHourlyFee !== observation.hourlyFee) return false;
  const observedTimer = timer(observation.playerSession), currentTimer = timer(current);
  return (['timePurchasedMinutes', 'timeRemainingMinutes', 'lastTimeTickAt', 'timeFeeEnabled', 'timeCreditAppliedMinutes'] as const)
    .every(key => observedTimer[key] === currentTimer[key]);
}
