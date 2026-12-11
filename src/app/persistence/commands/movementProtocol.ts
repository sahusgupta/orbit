import { managementCommandProtocol, maximumManagementCommandBytes, type MovementCommand, type MovementDelta,
  type MovementProjectionInput, type SessionMoveCommand, type SessionSeatCorrectionCommand } from '../../../domain/managementCommands';

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: unknown, required: readonly string[], optional: readonly string[] = []): value is Record<string, unknown> => object(value)
  && required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const id = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const date = (value: unknown): value is string => typeof value === 'string' && value.length >= 10 && value.length <= 40 && Number.isFinite(Date.parse(value));
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const seat = (value: unknown): value is number => finite(value) && Number.isSafeInteger(value) && value > 0;
const normalization = (value: unknown, expected: readonly unknown[]) => exact(value, ['protocol', 'tableIds'])
  && value.protocol === 'management-seat-slots-v1' && Array.isArray(value.tableIds) && value.tableIds.length === expected.length
  && value.tableIds.length >= 1 && value.tableIds.length <= 2 && value.tableIds.every((tableId, index) => id(tableId) && tableId === expected[index]);
const optional = (value: Record<string, unknown>, key: string, valid: (field: unknown) => boolean) => !Object.hasOwn(value, key) || valid(value[key]);
const bytes = (value: unknown) => { try { return new TextEncoder().encode(JSON.stringify(value)).byteLength; } catch { return Infinity; } };
const binding = (value: unknown, observed = false): value is Record<string, unknown> => exact(value,
  ['tableId', 'gameId', 'seatedAt'], ['profileId', 'leftAt', ...(observed ? ['seatNumber'] : [])]) && id(value.tableId) && id(value.gameId)
  && date(value.seatedAt) && optional(value, 'profileId', id) && optional(value, 'leftAt', date) && optional(value, 'seatNumber', finite);
const table = (value: unknown) => exact(value, ['gameId', 'status', 'maxSeats', 'allocationCapacity']) && id(value.gameId)
  && typeof value.status === 'string' && ['Forming', 'Running', 'Paused', 'Closed', 'Failed to Start'].includes(value.status) && finite(value.maxSeats)
  && (value.allocationCapacity === 6 || value.allocationCapacity === 8 || value.allocationCapacity === 10);
const base = (value: unknown, type: string, required: readonly string[]): value is Record<string, unknown> =>
  exact(value, ['protocol', 'accountKey', 'operationId', 'type', 'playerSessionId', 'precondition', ...required])
  && value.protocol === managementCommandProtocol && value.type === type && typeof value.accountKey === 'string'
  && /^[a-z0-9._-]{1,96}$/.test(value.accountKey) && id(value.operationId) && id(value.playerSessionId)
  && bytes(value) <= maximumManagementCommandBytes;

export function validateSessionMoveCommand(value: unknown): value is SessionMoveCommand {
  return base(value, 'session.move', ['targetTableId', 'preferredSourceSeat']) && id(value.targetTableId) && seat(value.preferredSourceSeat)
    && exact(value.precondition, ['session', 'sourceTable', 'targetTable']) && binding(value.precondition.session, true)
    && (value.precondition.sourceTable === null || table(value.precondition.sourceTable)) && table(value.precondition.targetTable);
}
export function validateSessionSeatCorrectionCommand(value: unknown): value is SessionSeatCorrectionCommand {
  return base(value, 'session.seat.correct', ['seatNumber']) && seat(value.seatNumber)
    && exact(value.precondition, ['session', 'table']) && binding(value.precondition.session, true) && table(value.precondition.table);
}
export const validateMovementCommand = (value: unknown): value is MovementCommand => validateSessionMoveCommand(value) || validateSessionSeatCorrectionCommand(value);
const effect = (value: unknown, move: boolean): value is Record<string, unknown> => exact(value,
  ['id', 'tableId', 'gameId', 'seatedAt', 'seatNumber', 'manualEdits', ...(move ? ['sourceTableId'] : [])], ['profileId', 'leftAt'])
  && id(value.id) && id(value.tableId) && id(value.gameId) && date(value.seatedAt) && seat(value.seatNumber)
  && optional(value, 'profileId', id) && optional(value, 'leftAt', date) && (!move || id(value.sourceTableId))
  && exact(value.manualEdits, move ? ['tableId', 'seatNumber'] : ['seatNumber'])
  && date(value.manualEdits.seatNumber) && (!move || date(value.manualEdits.tableId));

export function validMovementDelta(value: unknown): value is MovementDelta {
  if (!object(value) || bytes(value) > 8192) return false;
  if (value.type === 'session.seat.correct') return exact(value, ['type', 'session', 'correction'], ['normalization']) && effect(value.session, false)
    && exact(value.correction, ['id', 'entity', 'field', 'note', 'timestamp']) && id(value.correction.id)
    && value.correction.entity === value.session.id && value.correction.field === 'seatNumber'
    && value.correction.note === 'Player session corrected' && date(value.correction.timestamp)
    && (!Object.hasOwn(value, 'normalization') || normalization(value.normalization, [value.session.tableId]));
  if (value.type !== 'session.move' || !exact(value, ['type', 'session', 'tables', 'tableEvent'], ['normalization']) || !effect(value.session, true)
    || value.session.sourceTableId === value.session.tableId || !Array.isArray(value.tables) || value.tables.length < 1 || value.tables.length > 2
    || !value.tables.every(row => exact(row, ['id', 'gameId', 'seatsFilled']) && id(row.id) && id(row.gameId) && finite(row.seatsFilled))
    || new Set(value.tables.map(row => row.id)).size !== value.tables.length) return false;
  const session = value.session;
  if (Object.hasOwn(value, 'normalization') && !normalization(value.normalization, [session.sourceTableId, session.tableId])) return false;
  if (!value.tables.every(row => row.id === session.tableId || row.id === session.sourceTableId)) return false;
  const target = value.tables.find(row => row.id === session.tableId);
  return target !== undefined && exact(value.tableEvent, ['id', 'type', 'gameId', 'tableId', 'timestamp', 'playerCount', 'reason', 'note'], ['profileId'])
    && id(value.tableEvent.id) && value.tableEvent.type === 'Merged' && value.tableEvent.tableId === session.tableId
    && value.tableEvent.gameId === target.gameId && date(value.tableEvent.timestamp) && finite(value.tableEvent.playerCount)
    && value.tableEvent.reason === 'player moved' && typeof value.tableEvent.note === 'string'
    && Object.hasOwn(value.tableEvent, 'profileId') === Object.hasOwn(session, 'profileId') && value.tableEvent.profileId === session.profileId;
}
export const decodeMovementDelta = (value: unknown): MovementDelta | null => validMovementDelta(value) ? value : null;
const sameOptional = (left: object, right: object, key: 'profileId' | 'leftAt') => Object.hasOwn(left, key) === Object.hasOwn(right, key)
  && Reflect.get(left, key) === Reflect.get(right, key);
export function movementDeltaMatchesCommand(delta: MovementDelta, command: MovementCommand): boolean {
  if (delta.type !== command.type || delta.session.id !== command.playerSessionId) return false;
  const observed = command.precondition.session;
  if (delta.session.gameId !== observed.gameId || delta.session.seatedAt !== observed.seatedAt
    || !sameOptional(delta.session, observed, 'profileId') || !sameOptional(delta.session, observed, 'leftAt')) return false;
  if (delta.type === 'session.seat.correct' && command.type === 'session.seat.correct') {
    return delta.session.tableId === observed.tableId && delta.session.seatNumber === command.seatNumber;
  }
  if (delta.type !== 'session.move' || command.type !== 'session.move' || delta.session.sourceTableId !== observed.tableId
    || delta.session.tableId !== command.targetTableId || delta.tableEvent.gameId !== command.precondition.targetTable.gameId) return false;
  const source = delta.tables.find(row => row.id === observed.tableId);
  return (command.precondition.sourceTable === null ? source === undefined : source?.gameId === command.precondition.sourceTable.gameId)
    && delta.tables.length === (command.precondition.sourceTable === null ? 1 : 2);
}
export function validMovementProjection(value: unknown): value is MovementProjectionInput & { order?: number } {
  return exact(value, ['operationId', 'type', 'playerSessionId'], ['order']) && id(value.operationId) && id(value.playerSessionId)
    && (value.type === 'session.move' || value.type === 'session.seat.correct')
    && optional(value, 'order', field => finite(field) && Number.isSafeInteger(field) && field >= 0);
}
