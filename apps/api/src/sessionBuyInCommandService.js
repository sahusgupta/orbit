const support = require('./recordingCommandSupport');
const { cancelParsedCommand } = require('./managementCommandRuntime');
const { failManagementCommand: fail } = require('./managementCommandRuntime');
const { recordingCommandEnabled } = require('./db/managementProtocol');
/** @returns {import('./shared/managementRecordingCommandTypes.mjs', {with:{'resolution-mode':'import'}}).BuyInCommand} */
function parseSessionBuyIn(input, accountKey) {
  const base = support.parseBase(input, accountKey, 'session.buyIn', ['playerSessionId', 'amount', 'note', 'precondition']);
  if (!support.id(input.playerSessionId) || !support.positive(input.amount) || typeof input.note !== 'string'
    || !support.exact(input.precondition, ['session'])) support.invalid();
  if (Buffer.byteLength(input.note, 'utf8') > 2048) fail(413, 'MANAGEMENT_NOTE_LIMIT', 'New recording notes are limited to 2048 UTF-8 bytes.');
  return { ...base, playerSessionId: input.playerSessionId, amount: input.amount, note: input.note,
    precondition: { session: support.parseBinding(input.precondition.session) } };
}
async function executeSessionBuyIn(input, accountKey, options = {}) {
  return support.executePrototype(parseSessionBuyIn(input, accountKey), options,
    async () => (await import('./shared/managementRecordingCommandTransitions.mjs')).purchaseBuyIn);
}
async function cancelSessionBuyIn(input, accountKey, operationId) { support.assertPrototypeTestRuntime(); return cancelParsedCommand(parseSessionBuyIn(input, accountKey), operationId); }
async function executeRegisteredSessionBuyIn(input, accountKey, options = {}) {
  return support.executeRecordingCommand(parseSessionBuyIn(input, accountKey), options,
    async () => (await import('./shared/managementRecordingCommandTransitions.mjs')).purchaseBuyIn,
    () => recordingCommandEnabled(accountKey, 'session.buyIn'));
}
async function cancelRegisteredSessionBuyIn(input, accountKey, operationId) { return cancelParsedCommand(parseSessionBuyIn(input, accountKey), operationId); }
module.exports = { parseSessionBuyIn, executeSessionBuyIn, cancelSessionBuyIn, executeRegisteredSessionBuyIn, cancelRegisteredSessionBuyIn };
