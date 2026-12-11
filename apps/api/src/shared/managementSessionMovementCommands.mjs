import { movePlayerToTable, changePlayerSeat } from './managementSessionMovement.mjs';
import { id, date, finite, validSession, matches, unique } from './managementRecordingCommandValidation.mjs';
import { hasMovementAllocationContext, movementGameIdsSupported, restoreMoveAllocationEffects, restoreSeatCorrectionAllocationEffects } from './managementSessionMovementShadow.mjs';
import { canonicalizeSeatAssignments } from './managementSeatNormalizationRecipe.mjs';
const bindingKeys = ['tableId', 'gameId', 'seatedAt', 'profileId', 'leftAt', 'seatNumber'];
/** @returns {import('./managementSessionMovementCommands.mjs').MovementFailure} */
const conflict = () => ({ ok: false, code: 'COMMAND_ENTITY_CONFLICT' });
/** @returns {import('./managementSessionMovementCommands.mjs').MovementFailure} */
const recovery = () => ({ ok: false, code: 'COMMAND_CHECKPOINT_REQUIRED' });
/** @param {import('./managementRecordingTypes.mjs').GameStatus} status */
export function tableStatusClass(status) {
  if (['Forming', 'Running', 'Paused'].includes(status)) return 'selectable';
  if (status === 'Closed' || status === 'Failed to Start') return status;
  return undefined;
}
const validTable = row => id(row.id) && id(row.gameId) && typeof row.label === 'string'
  && tableStatusClass(row.status) !== undefined && finite(row.maxSeats) && finite(row.seatsFilled);
const tableMatches = (row, observed) => row.gameId === observed.gameId && row.maxSeats === observed.maxSeats
  && tableStatusClass(row.status) === tableStatusClass(observed.status);
/** @param {import('./managementRecordingTypes.mjs').RecordingSession} row */
const effectBinding = row => ({ id: row.id, tableId: row.tableId, gameId: row.gameId, seatedAt: row.seatedAt,
  ...(Object.hasOwn(row, 'profileId') ? { profileId: row.profileId } : {}), ...(Object.hasOwn(row, 'leftAt') ? { leftAt: row.leftAt } : {}) });

/** @param {import('./managementSessionMovementCommands.mjs').MovementCommandState} state @param {import('./managementSessionMovementCommands.mjs').MoveCommand} command @param {import('./managementRecordingTypes.mjs').SeatClock} clock @returns {import('./managementSessionMovementCommands.mjs').Transition<import('./managementSessionMovementCommands.mjs').MoveDelta>} */
export function moveSession(state, command, clock) {
  const selected = unique(state.playerSessions, command.playerSessionId);
  if (selected.length !== 1) return { ok: false, code: selected.length ? 'COMMAND_ENTITY_CONFLICT' : 'COMMAND_ENTITY_MISSING' };
  const current = selected[0];
  if (!validSession(current) || (Object.hasOwn(current, 'seatNumber') && !finite(current.seatNumber))) return recovery();
  if (!matches(current, command.precondition.session, bindingKeys)) return conflict();
  if (current.tableId === command.targetTableId) return { ok: true, noop: true };
  const sources = unique(state.sessions, current.tableId), targets = unique(state.sessions, command.targetTableId);
  if (!targets.length) return { ok: false, code: 'COMMAND_ENTITY_MISSING' };
  if (sources.length > 1 || targets.length > 1) return conflict();
  const source = sources[0], target = targets[0];
  if ((source && !validTable(source)) || !validTable(target)) return recovery();
  if ((command.precondition.sourceTable === null ? Boolean(source) : !source || !tableMatches(source, command.precondition.sourceTable))
    || !tableMatches(target, command.precondition.targetTable)) return conflict();
  // Allocation admission budget only: preserve finite legacy fractions/zero.
  if (target.maxSeats > 1000) return recovery();
  const tableIds = [current.tableId, command.targetTableId];
  if (!hasMovementAllocationContext(state, tableIds)) return recovery();
  if (!movementGameIdsSupported(state.games, current.gameId, source ? [source.gameId, target.gameId] : [target.gameId])) return conflict();
  const prepared = canonicalizeSeatAssignments(state, tableIds);
  if ((source && prepared.allocationState.sessions.find(row => row.id === source.id)?.maxSeats !== command.precondition.sourceTable?.allocationCapacity)
    || prepared.allocationState.sessions.find(row => row.id === target.id)?.maxSeats !== command.precondition.targetTable.allocationCapacity) return conflict();
  const result = movePlayerToTable(prepared.allocationState, { ...current, seatNumber: command.preferredSourceSeat }, command.targetTableId, clock);
  if (!result.ok) return conflict();
  const restored = restoreMoveAllocationEffects(prepared.state, result.state, current.id, current.tableId, command.targetTableId); if (!restored) return recovery();
  const moved = restored.playerSessions.find(row => row.id === current.id), event = restored.tableEvents.at(-1);
  if (!moved || !id(event?.id) || state.tableEvents.some(row => row?.id === event.id) || !date(event.timestamp)
    || !date(moved.manualEdits?.tableId) || !date(moved.manualEdits?.seatNumber) || !finite(event.playerCount)
    || !Number.isSafeInteger(moved.seatNumber) || moved.seatNumber < 1) return recovery();
  /** @type {import('./managementSessionMovementCommands.mjs').MoveDelta} */
  const delta = { type: 'session.move', ...(prepared.normalization ? { normalization: prepared.normalization } : {}), session: { ...effectBinding(moved), sourceTableId: current.tableId, seatNumber: moved.seatNumber,
    manualEdits: { tableId: moved.manualEdits.tableId, seatNumber: moved.manualEdits.seatNumber } },
  tables: restored.sessions.filter(row => row.id === current.tableId || row.id === command.targetTableId)
    .map(row => ({ id: row.id, gameId: row.gameId, seatsFilled: row.seatsFilled })),
  tableEvent: { id: event.id, type: 'Merged', tableId: event.tableId, gameId: event.gameId, timestamp: event.timestamp, playerCount: event.playerCount,
    reason: 'player moved', ...(Object.hasOwn(event, 'profileId') ? { profileId: event.profileId } : {}), note: event.note } };
  return { ok: true, state: restored, delta };
}

/** @param {import('./managementSessionMovementCommands.mjs').MovementCommandState} state @param {import('./managementSessionMovementCommands.mjs').SeatCorrectionCommand} command @param {import('./managementRecordingTypes.mjs').SeatClock} clock @returns {import('./managementSessionMovementCommands.mjs').Transition<import('./managementSessionMovementCommands.mjs').SeatCorrectionDelta>} */
export function correctSessionSeat(state, command, clock) {
  const selected = unique(state.playerSessions, command.playerSessionId);
  if (selected.length !== 1) return { ok: false, code: selected.length ? 'COMMAND_ENTITY_CONFLICT' : 'COMMAND_ENTITY_MISSING' };
  const current = selected[0];
  if (!validSession(current) || (Object.hasOwn(current, 'seatNumber') && !finite(current.seatNumber))) return recovery();
  if (!matches(current, command.precondition.session, bindingKeys)) return conflict();
  const tables = unique(state.sessions, current.tableId);
  if (!tables.length) return { ok: false, code: 'COMMAND_ENTITY_MISSING' };
  if (tables.length !== 1) return conflict();
  if (!validTable(tables[0])) return recovery();
  if (!tableMatches(tables[0], command.precondition.table)) return conflict();
  const tableIds = [current.tableId];
  if (!hasMovementAllocationContext(state, tableIds)) return recovery();
  if (!movementGameIdsSupported(state.games, current.gameId, [tables[0].gameId])) return conflict();
  const prepared = canonicalizeSeatAssignments(state, tableIds);
  if (prepared.allocationState.sessions.find(row => row.id === current.tableId)?.maxSeats !== command.precondition.table.allocationCapacity) return conflict();
  const result = changePlayerSeat(prepared.allocationState, current, command.seatNumber, clock);
  if (!result.ok) return conflict();
  const restored = restoreSeatCorrectionAllocationEffects(prepared.state, result.state, current.id); if (!restored) return recovery();
  const corrected = restored.playerSessions.find(row => row.id === current.id), entry = restored.correctionLog[0];
  if (!corrected || !id(entry?.id) || state.correctionLog.some(row => row?.id === entry.id) || !date(entry.timestamp)
    || !date(corrected.manualEdits?.seatNumber)) return recovery();
  /** @type {import('./managementSessionMovementCommands.mjs').SeatCorrectionDelta} */
  const delta = { type: 'session.seat.correct', ...(prepared.normalization ? { normalization: prepared.normalization } : {}), session: { ...effectBinding(corrected), seatNumber: corrected.seatNumber,
    manualEdits: { seatNumber: corrected.manualEdits.seatNumber } },
  correction: { id: entry.id, entity: entry.entity, field: 'seatNumber', note: 'Player session corrected', timestamp: entry.timestamp } };
  return { ok: true, state: restored, delta };
}
