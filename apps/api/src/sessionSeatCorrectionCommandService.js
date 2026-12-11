const support = require('./recordingCommandSupport');
const movement = require('./sessionMovementCommandSupport');
const { cancelParsedCommand } = require('./managementCommandRuntime');
const { recordingCommandEnabled } = require('./db/managementProtocol');
/** @returns {import('./shared/managementSessionMovementCommands.mjs', {with:{'resolution-mode':'import'}}).SeatCorrectionCommand} */
function parseSessionSeatCorrection(input, accountKey) {
  const base = support.parseBase(input, accountKey, 'session.seat.correct', ['playerSessionId', 'seatNumber', 'precondition']);
  if (!support.id(input.playerSessionId) || !Number.isSafeInteger(input.seatNumber) || input.seatNumber < 1 || !support.exact(input.precondition, ['session', 'table'])) support.invalid();
  return { ...base, playerSessionId: input.playerSessionId, seatNumber: input.seatNumber,
    precondition: { session: movement.parseSession(input.precondition.session), table: movement.parseTable(input.precondition.table) } };
}
async function executeSessionSeatCorrection(input, accountKey, options = {}) {
  movement.assertPrototypeRuntime();
  return movement.executeMovement(parseSessionSeatCorrection(input, accountKey), options, async () => (await import('./shared/managementSessionMovementCommands.mjs')).correctSessionSeat);
}
async function cancelSessionSeatCorrection(input, accountKey, operationId) {
  movement.assertPrototypeRuntime();
  return cancelParsedCommand(parseSessionSeatCorrection(input, accountKey), operationId);
}
async function executeRegisteredSessionSeatCorrection(input, accountKey, options = {}) {
  return movement.executeRegisteredMovement(parseSessionSeatCorrection(input, accountKey), options,
    async () => (await import('./shared/managementSessionMovementCommands.mjs')).correctSessionSeat,
    () => recordingCommandEnabled(accountKey, 'session.seat.correct'));
}
async function cancelRegisteredSessionSeatCorrection(input, accountKey, operationId) {
  return cancelParsedCommand(parseSessionSeatCorrection(input, accountKey), operationId);
}
module.exports = { parseSessionSeatCorrection, executeSessionSeatCorrection, cancelSessionSeatCorrection, executeRegisteredSessionSeatCorrection, cancelRegisteredSessionSeatCorrection };
