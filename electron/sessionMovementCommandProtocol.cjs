const { isRecord } = require('./runtimeUtils.cjs');

const movementTypes = Object.freeze(['session.move', 'session.seat.correct']);
const id = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const date = value => typeof value === 'string' && value.length >= 10 && value.length <= 40 && Number.isFinite(Date.parse(value));
const finite = value => typeof value === 'number' && Number.isFinite(value);
const seat = value => Number.isSafeInteger(value) && value > 0;
const own = (value, key) => Object.hasOwn(value, key);
const exact = (value, required, optional = []) => isRecord(value) && required.every(key => own(value, key))
  && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const optional = (value, key, validate) => !own(value, key) || validate(value[key]);
const sameOptional = (left, right, key) => own(left, key) === own(right, key) && left[key] === right[key];
const statuses = ['Running', 'Forming', 'Paused', 'Closed', 'Failed to Start'];
const observedSession = value => exact(value, ['tableId', 'gameId', 'seatedAt'], ['profileId', 'leftAt', 'seatNumber'])
  && id(value.tableId) && id(value.gameId) && date(value.seatedAt) && optional(value, 'profileId', id)
  && optional(value, 'leftAt', date) && optional(value, 'seatNumber', finite);
const observedTable = value => exact(value, ['gameId', 'status', 'maxSeats', 'allocationCapacity']) && id(value.gameId)
  && typeof value.status === 'string' && statuses.includes(value.status) && finite(value.maxSeats)
  && typeof value.allocationCapacity === 'number' && [6, 8, 10].includes(value.allocationCapacity);

function validNormalization(delta, expectedTableIds) {
  if (!own(delta, 'normalization')) return true;
  const value = delta.normalization;
  return exact(value, ['protocol', 'tableIds']) && value.protocol === 'management-seat-slots-v1'
    && Array.isArray(value.tableIds) && value.tableIds.length === expectedTableIds.length
    && value.tableIds.length >= 1 && value.tableIds.length <= 2
    && !Object.keys(value.tableIds).some(key => !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.tableIds.length)
    && Array.from(value.tableIds).every((tableId, index) => id(tableId) && tableId === expectedTableIds[index]);
}

function validMovementCommand(command) {
  const common = ['protocol', 'accountKey', 'operationId', 'type', 'playerSessionId', 'precondition'];
  if (!isRecord(command) || command.protocol !== 'management-commands-v1'
    || typeof command.accountKey !== 'string' || !/^[a-z0-9._-]{1,96}$/.test(command.accountKey)
    || !id(command.operationId) || !id(command.playerSessionId)
    || Buffer.byteLength(JSON.stringify(command), 'utf8') > 16_384) return false;
  const context = command.precondition;
  if (!isRecord(context)) return false;
  if (command.type === 'session.move') return exact(command, [...common, 'targetTableId', 'preferredSourceSeat']) && id(command.targetTableId) && seat(command.preferredSourceSeat)
    && exact(context, ['session', 'sourceTable', 'targetTable']) && observedSession(context.session)
    && (context.sourceTable === null || observedTable(context.sourceTable)) && observedTable(context.targetTable);
  return command.type === 'session.seat.correct' && exact(command, [...common, 'seatNumber']) && seat(command.seatNumber)
    && exact(context, ['session', 'table']) && observedSession(context.session) && observedTable(context.table);
}

function effectSession(value, move) {
  return exact(value, ['id', 'tableId', 'gameId', 'seatedAt', 'seatNumber', 'manualEdits', ...(move ? ['sourceTableId'] : [])], ['profileId', 'leftAt'])
    && id(value.id) && id(value.tableId) && id(value.gameId) && date(value.seatedAt) && seat(value.seatNumber)
    && optional(value, 'profileId', id) && optional(value, 'leftAt', date)
    && exact(value.manualEdits, move ? ['tableId', 'seatNumber'] : ['seatNumber'])
    && date(value.manualEdits.seatNumber) && (!move || (id(value.sourceTableId) && date(value.manualEdits.tableId)));
}
const originalBinding = (row, command) => row.id === command.playerSessionId && row.gameId === command.precondition.session.gameId
  && row.seatedAt === command.precondition.session.seatedAt && sameOptional(row, command.precondition.session, 'profileId')
  && sameOptional(row, command.precondition.session, 'leftAt');

function moveDelta(delta, command) {
  if (!exact(delta, ['type', 'session', 'tables', 'tableEvent'], ['normalization']) || !effectSession(delta.session, true)) return false;
  const row = delta.session;
  if (row.sourceTableId === row.tableId || !Array.isArray(delta.tables)
    || delta.tables.length < 1 || delta.tables.length > 2 || !validNormalization(delta, [row.sourceTableId, row.tableId])) return false;
  const tableIds = new Set();
  for (const table of delta.tables) {
    if (!exact(table, ['id', 'gameId', 'seatsFilled']) || !id(table.id) || !id(table.gameId) || !finite(table.seatsFilled)
      || (table.id !== row.tableId && table.id !== row.sourceTableId) || tableIds.has(table.id)) return false;
    tableIds.add(table.id);
  }
  const target = delta.tables.find(table => table.id === row.tableId);
  const source = delta.tables.find(table => table.id === row.sourceTableId);
  const event = delta.tableEvent;
  if (!target || !exact(event, ['id', 'type', 'tableId', 'gameId', 'timestamp', 'playerCount', 'reason', 'note'], ['profileId'])
    || !id(event.id) || event.type !== 'Merged' || event.reason !== 'player moved' || event.tableId !== row.tableId
    || event.gameId !== target.gameId || !date(event.timestamp) || !finite(event.playerCount) || typeof event.note !== 'string'
    || !sameOptional(event, row, 'profileId')) return false;
  if (!command) return true;
  const context = command.precondition;
  return command.type === 'session.move' && originalBinding(row, command) && row.tableId === command.targetTableId
    && row.sourceTableId === context.session.tableId && target.gameId === context.targetTable.gameId
    && row.seatNumber <= context.targetTable.allocationCapacity
    && (context.sourceTable === null ? source === undefined : source?.gameId === context.sourceTable.gameId);
}

function correctionDelta(delta, command) {
  if (!exact(delta, ['type', 'session', 'correction'], ['normalization']) || !effectSession(delta.session, false)
    || !validNormalization(delta, [delta.session.tableId])) return false;
  const row = delta.session, entry = delta.correction;
  if (!exact(entry, ['id', 'entity', 'field', 'note', 'timestamp']) || !id(entry.id) || entry.entity !== row.id
    || entry.field !== 'seatNumber' || entry.note !== 'Player session corrected' || !date(entry.timestamp)) return false;
  return !command || (command.type === 'session.seat.correct' && originalBinding(row, command)
    && row.tableId === command.precondition.session.tableId && row.seatNumber === command.seatNumber
    && row.seatNumber <= command.precondition.table.allocationCapacity);
}

function validMovementDelta(delta, command) {
  if (!isRecord(delta) || typeof delta.type !== 'string' || !movementTypes.includes(delta.type)
    || (command && command.type !== delta.type)) return false;
  return delta.type === 'session.move' ? moveDelta(delta, command) : correctionDelta(delta, command);
}

function validMovementNoop(command) {
  return !command || (command.type === 'session.move' && command.targetTableId === command.precondition.session.tableId);
}

module.exports = { movementTypes, validMovementCommand, validMovementDelta, validMovementNoop };
