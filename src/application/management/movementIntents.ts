import type { AppState, PersistedAppState, PlayerSession } from '../../domain/types';
import { managementCommandProtocol, type ManagementCommandDelta, type SessionMoveCommand, type SessionSeatCorrectionCommand } from '../../domain/managementCommands';
import { applyMovementEntities, type MovementEntityState } from './sync/movementProjection';
import { captureSeatAllocationContext, type SeatAllocationContext } from './seatAllocationContext';
import { createLogicalSeatAllocationState } from '../../../apps/api/src/shared/managementSeatAllocation.mjs';
import { movementGameIdsSupported } from '../../../apps/api/src/shared/managementSessionMovementShadow.mjs';

export type MovePlayerSessionInput = { playerSessionId: string; targetTableId: string; preferredSourceSeat: number; operationId?: string };
export type CorrectPlayerSeatInput = { playerSessionId: string; seatNumber: number; operationId?: string };
export type MovementCanonicalBasis = { entities: MovementEntityState; allocation?: SeatAllocationContext };
export class MovementIntentError extends Error {
  readonly code = 'COMMAND_MOVEMENT_CONTEXT';
  constructor() { super('Recover the original canonical session and table observations before accepting this movement.'); }
}
const unavailable = (): never => { throw new MovementIntentError(); };
const single = <T extends { id: string }>(rows: readonly T[], id: string): T => {
  const found = rows.filter(row => row.id === id); return found.length === 1 ? found[0] : unavailable();
};
const sessionObservation = (row: PlayerSession): SessionMoveCommand['precondition']['session'] => ({
  tableId: row.tableId, gameId: row.gameId, seatedAt: row.seatedAt,
  ...(Object.hasOwn(row, 'profileId') ? { profileId: row.profileId } : {}),
  ...(Object.hasOwn(row, 'leftAt') ? { leftAt: row.leftAt } : {}),
  ...(Object.hasOwn(row, 'seatNumber') ? { seatNumber: row.seatNumber } : {})
});
const tableObservation = (row: AppState['sessions'][number], allocated: AppState['sessions'][number]): SessionSeatCorrectionCommand['precondition']['table'] => {
  const capacity = allocated.maxSeats;
  if (capacity !== 6 && capacity !== 8 && capacity !== 10) return unavailable();
  return { gameId: row.gameId, status: row.status, maxSeats: row.maxSeats, allocationCapacity: capacity };
};
const observeAllocation = (basis: MovementCanonicalBasis, current: PlayerSession, tables: AppState['sessions']) => {
  if (!basis.allocation || !movementGameIdsSupported(basis.allocation.games, current.gameId, tables.map(row => row.gameId))) return unavailable();
  return createLogicalSeatAllocationState({ ...basis.allocation, ...basis.entities }, tables.map(row => row.id));
};
const base = (accountKey: string, operationId: string) => ({ protocol: managementCommandProtocol, accountKey, operationId });
export function createMovementCanonicalBasis(raw: PersistedAppState): MovementCanonicalBasis {
  if (!Array.isArray(raw.sessions) || !Array.isArray(raw.playerSessions)) return unavailable();
  return { entities: { sessions: raw.sessions, playerSessions: raw.playerSessions }, allocation: captureSeatAllocationContext(raw) };
}
/** Keep raw lifecycle/seat observations current without materializing or scanning historical collections. */
export function advanceMovementCanonicalBasis(basis: MovementCanonicalBasis, delta: ManagementCommandDelta): MovementCanonicalBasis {
  if (delta.type === 'session.move' || delta.type === 'session.seat.correct') return { ...basis, entities: applyMovementEntities(basis.entities, delta, basis.allocation) };
  if (delta.type !== 'player.seat') return basis;
  const table = single(basis.entities.sessions, delta.table.id);
  if (table.gameId !== delta.table.gameId || basis.entities.playerSessions.some(row => row.id === delta.playerSession.id)) return unavailable();
  return { ...basis, entities: { sessions: basis.entities.sessions.map(row => row === table ? { ...row, ...delta.table } : row),
    playerSessions: [...basis.entities.playerSessions, delta.playerSession] } };
}

/** Capture the raw source binding and the independent painted allocation hint before admission awaits. */
export function buildMovePlayerSessionIntent(basis: MovementCanonicalBasis, input: MovePlayerSessionInput,
  accountKey: string, operationId: string): SessionMoveCommand {
  if (!basis.allocation) return unavailable();
  const current = single(basis.entities.playerSessions, input.playerSessionId);
  const sources = basis.entities.sessions.filter(row => row.id === current.tableId);
  if (sources.length > 1) return unavailable();
  const target = single(basis.entities.sessions, input.targetTableId);
  const allocated = observeAllocation(basis, current, sources[0] ? [sources[0], target] : [target]);
  return { ...base(accountKey, operationId), type: 'session.move', playerSessionId: current.id,
    targetTableId: target.id, preferredSourceSeat: input.preferredSourceSeat,
    precondition: { session: sessionObservation(current), sourceTable: sources[0] ? tableObservation(sources[0], single(allocated.sessions, sources[0].id)) : null,
      targetTable: tableObservation(target, single(allocated.sessions, target.id)) } };
}
export function buildCorrectPlayerSeatIntent(basis: MovementCanonicalBasis, input: CorrectPlayerSeatInput,
  accountKey: string, operationId: string): SessionSeatCorrectionCommand {
  if (!basis.allocation) return unavailable();
  const current = single(basis.entities.playerSessions, input.playerSessionId);
  const table = single(basis.entities.sessions, current.tableId);
  const allocated = observeAllocation(basis, current, [table]);
  return { ...base(accountKey, operationId), type: 'session.seat.correct', playerSessionId: current.id, seatNumber: input.seatNumber,
    precondition: { session: sessionObservation(current), table: tableObservation(table, single(allocated.sessions, table.id)) } };
}
