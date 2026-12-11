import type { AppState } from '../../../domain/types';
import type { MovementDelta } from '../../../domain/managementCommands';
import { canonicalizeSeatAssignments } from '../../../../apps/api/src/shared/managementSeatNormalizationRecipe.mjs';
import { captureSeatAllocationContext, type SeatAllocationContext } from '../seatAllocationContext';

export type MovementEntityState = Pick<AppState, 'sessions' | 'playerSessions'>;
export class MovementProjectionError extends Error {}
const changed = (): never => { throw new MovementProjectionError('The canonical movement target requires checkpoint recovery.'); };
const unique = <T extends { id: string }>(rows: readonly T[], id: string): T => {
  const found = rows.filter(row => row.id === id); return found.length === 1 ? found[0] : changed();
};
const sameOptional = (left: object, right: object, key: 'profileId' | 'leftAt') => Object.hasOwn(left, key) === Object.hasOwn(right, key)
  && Reflect.get(left, key) === Reflect.get(right, key);

/** A verified ordered delta owns the allocated seat/counts; UI-normalized seats are not raw preconditions. */
export function applyMovementEntities<T extends MovementEntityState>(state: T, delta: MovementDelta, allocation?: SeatAllocationContext): T {
  if (delta.normalization) {
    const expected = delta.type === 'session.move' ? [delta.session.sourceTableId, delta.session.tableId] : [delta.session.tableId];
    if (!allocation || delta.normalization.protocol !== 'management-seat-slots-v1' || delta.normalization.tableIds.length !== expected.length
      || !delta.normalization.tableIds.every((id, index) => id === expected[index])) return changed();
    const normalized = canonicalizeSeatAssignments({ ...allocation, ...state }, delta.normalization.tableIds);
    state = { ...state, playerSessions: normalized.state.playerSessions };
  }
  const previous = unique(state.playerSessions, delta.session.id);
  if (previous.gameId !== delta.session.gameId || previous.seatedAt !== delta.session.seatedAt
    || !sameOptional(previous, delta.session, 'profileId') || !sameOptional(previous, delta.session, 'leftAt')) return changed();
  if (delta.type === 'session.move') {
    if (previous.tableId !== delta.session.sourceTableId) return changed();
    const target = unique(state.sessions, delta.session.tableId);
    if (target.gameId !== delta.tableEvent.gameId) return changed();
    const sources = state.sessions.filter(row => row.id === delta.session.sourceTableId);
    if (sources.length > 1 || delta.tables.length !== (sources.length ? 2 : 1)) return changed();
    for (const effect of delta.tables) if (unique(state.sessions, effect.id).gameId !== effect.gameId) return changed();
  } else if (previous.tableId !== delta.session.tableId) return changed();
  const effect = delta.session;
  const next = { ...previous, tableId: effect.tableId, seatNumber: effect.seatNumber,
    manualEdits: { ...previous.manualEdits, ...effect.manualEdits } };
  return { ...state, playerSessions: state.playerSessions.map(row => row === previous ? next : row),
    sessions: delta.type === 'session.move' ? state.sessions.map(row => {
      const update = delta.tables.find(table => table.id === row.id); return update ? { ...row, seatsFilled: update.seatsFilled } : row;
    }) : state.sessions };
}
export function applyMovementDelta(state: AppState, delta: MovementDelta): AppState {
  const entities = applyMovementEntities(state, delta, captureSeatAllocationContext(state));
  if (delta.type === 'session.move') {
    if (state.tableEvents.some(row => row.id === delta.tableEvent.id)) return changed();
    return { ...entities, tableEvents: [...state.tableEvents, delta.tableEvent] };
  }
  if (state.correctionLog.some(row => row.id === delta.correction.id)) return changed();
  return { ...entities, correctionLog: [delta.correction, ...state.correctionLog].slice(0, 50) };
}
