const support = require('./recordingCommandSupport');
const { cancelParsedCommand } = require('./managementCommandRuntime');
const { recordingCommandEnabled } = require('./db/managementProtocol');
/** @returns {import('./shared/managementRecordingCommandTypes.mjs', {with:{'resolution-mode':'import'}}).TimeCommand} */
function parseSessionTimePurchase(input, accountKey) {
  const base = support.parseBase(input, accountKey, 'session.time.purchase', ['playerSessionId', 'minutes', 'precondition']);
  const precondition = input.precondition;
  if (!support.id(input.playerSessionId) || !support.positive(input.minutes) || !support.exact(precondition, ['session', 'timer', 'price'])
    || !support.exact(precondition.timer, [], support.timerKeys) || !support.exact(precondition.price, ['hourlyFee', 'timeCollection'])
    || !support.finite(precondition.price.hourlyFee) || typeof precondition.price.timeCollection !== 'boolean') support.invalid();
  for (const key of support.timerKeys) {
    if (!Object.hasOwn(precondition.timer, key)) continue;
    if (key === 'lastTimeTickAt' ? !support.date(precondition.timer[key]) : key === 'timeFeeEnabled'
      ? typeof precondition.timer[key] !== 'boolean' : !support.finite(precondition.timer[key])) support.invalid();
  }
  return { ...base, playerSessionId: input.playerSessionId, minutes: input.minutes, precondition: {
    session: support.parseBinding(precondition.session), timer: support.present(precondition.timer, support.timerKeys),
    price: { hourlyFee: precondition.price.hourlyFee, timeCollection: precondition.price.timeCollection } } };
}
async function executeSessionTimePurchase(input, accountKey, options = {}) {
  return support.executePrototype(parseSessionTimePurchase(input, accountKey), options,
    async () => (await import('./shared/managementRecordingCommandTransitions.mjs')).purchaseTime);
}
async function cancelSessionTimePurchase(input, accountKey, operationId) { support.assertPrototypeTestRuntime(); return cancelParsedCommand(parseSessionTimePurchase(input, accountKey), operationId); }
async function executeRegisteredSessionTimePurchase(input, accountKey, options = {}) {
  return support.executeRecordingCommand(parseSessionTimePurchase(input, accountKey), options,
    async () => (await import('./shared/managementRecordingCommandTransitions.mjs')).purchaseTime,
    () => recordingCommandEnabled(accountKey, 'session.time.purchase'));
}
async function cancelRegisteredSessionTimePurchase(input, accountKey, operationId) { return cancelParsedCommand(parseSessionTimePurchase(input, accountKey), operationId); }
module.exports = { parseSessionTimePurchase, executeSessionTimePurchase, cancelSessionTimePurchase, executeRegisteredSessionTimePurchase, cancelRegisteredSessionTimePurchase };
