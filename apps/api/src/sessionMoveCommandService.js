const support = require('./recordingCommandSupport');
const movement = require('./sessionMovementCommandSupport');
const { cancelParsedCommand } = require('./managementCommandRuntime');
const { recordingCommandEnabled } = require('./db/managementProtocol');
/** @returns {import('./shared/managementSessionMovementCommands.mjs', {with:{'resolution-mode':'import'}}).MoveCommand} */
function parseSessionMove(input, accountKey) {
  const base = support.parseBase(input, accountKey, 'session.move', ['playerSessionId', 'targetTableId', 'preferredSourceSeat', 'precondition']);
  if (!support.id(input.playerSessionId) || !support.id(input.targetTableId) || !Number.isSafeInteger(input.preferredSourceSeat) || input.preferredSourceSeat < 1
    || !support.exact(input.precondition, ['session', 'sourceTable', 'targetTable'])) support.invalid();
  return { ...base, playerSessionId: input.playerSessionId, targetTableId: input.targetTableId, preferredSourceSeat: input.preferredSourceSeat, precondition: {
    session: movement.parseSession(input.precondition.session), sourceTable: input.precondition.sourceTable === null ? null : movement.parseTable(input.precondition.sourceTable),
    targetTable: movement.parseTable(input.precondition.targetTable) } };
}
async function executeSessionMove(input, accountKey, options = {}) {
  movement.assertPrototypeRuntime();
  return movement.executeMovement(parseSessionMove(input, accountKey), options, async () => (await import('./shared/managementSessionMovementCommands.mjs')).moveSession);
}
async function cancelSessionMove(input, accountKey, operationId) {
  movement.assertPrototypeRuntime();
  return cancelParsedCommand(parseSessionMove(input, accountKey), operationId);
}
async function executeRegisteredSessionMove(input, accountKey, options = {}) {
  return movement.executeRegisteredMovement(parseSessionMove(input, accountKey), options,
    async () => (await import('./shared/managementSessionMovementCommands.mjs')).moveSession,
    () => recordingCommandEnabled(accountKey, 'session.move'));
}
async function cancelRegisteredSessionMove(input, accountKey, operationId) {
  return cancelParsedCommand(parseSessionMove(input, accountKey), operationId);
}
module.exports = { parseSessionMove, executeSessionMove, cancelSessionMove, executeRegisteredSessionMove, cancelRegisteredSessionMove };
