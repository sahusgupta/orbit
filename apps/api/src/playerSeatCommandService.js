const support = require('./recordingCommandSupport');
const { cancelParsedCommand } = require('./managementCommandRuntime');
const { recordingCommandEnabled } = require('./db/managementProtocol');
/** @returns {import('./shared/managementRecordingCommandTypes.mjs', {with:{'resolution-mode':'import'}}).SeatCommand} */
function parsePlayerSeat(input, accountKey) {
  const base = support.parseBase(input, accountKey, 'player.seat', ['source', 'tableId', 'profileId', 'precondition'], ['requestedSeatNumber', 'initialTimeMinutes', 'initialBuyIn']);
  const p = input.precondition;
  if (input.source !== 'profile-seat-picker' || !support.id(input.tableId) || !support.id(input.profileId)
    || !support.exact(p, ['tableGameId', 'hadActiveInterest', 'interest'], ['initialTimePrice']) || !support.id(p.tableGameId)
    || typeof p.hadActiveInterest !== 'boolean' || (Object.hasOwn(input, 'requestedSeatNumber') && (!Number.isSafeInteger(input.requestedSeatNumber) || input.requestedSeatNumber < 1))
    || ['initialTimeMinutes', 'initialBuyIn'].some((key) => Object.hasOwn(input, key) && !support.positive(input[key]))) support.invalid();
  const interest = p.interest;
  if (interest !== null && (!support.exact(interest, ['id', 'gameId', 'status', 'timestamp'], ['profileId']) || !support.id(interest.id)
    || !support.id(interest.gameId) || !['Interested', 'Confirmed Coming', 'Arrived', 'Seated'].includes(interest.status)
    || !support.date(interest.timestamp) || (Object.hasOwn(interest, 'profileId') && !support.id(interest.profileId)))) support.invalid();
  if (Object.hasOwn(input, 'initialTimeMinutes') !== Object.hasOwn(p, 'initialTimePrice') || (Object.hasOwn(p, 'initialTimePrice')
    && (!support.exact(p.initialTimePrice, ['timeCollection', 'hourlyFee']) || p.initialTimePrice.timeCollection !== true || !support.finite(p.initialTimePrice.hourlyFee)))) support.invalid();
  return { ...base, source: 'profile-seat-picker', tableId: input.tableId, profileId: input.profileId,
    ...support.present(input, ['requestedSeatNumber', 'initialTimeMinutes', 'initialBuyIn']),
    precondition: { tableGameId: p.tableGameId, hadActiveInterest: p.hadActiveInterest,
      interest: interest === null ? null : { id: interest.id, ...(Object.hasOwn(interest, 'profileId') ? { profileId: interest.profileId } : {}), gameId: interest.gameId, status: interest.status, timestamp: interest.timestamp },
      ...(p.initialTimePrice ? { initialTimePrice: { timeCollection: true, hourlyFee: p.initialTimePrice.hourlyFee } } : {}) } };
}
async function executePlayerSeat(input, accountKey, options = {}) {
  return support.executePrototype(parsePlayerSeat(input, accountKey), options,
    async () => (await import('./shared/managementPlayerSeatTransition.mjs')).seatProfile);
}
async function cancelPlayerSeat(input, accountKey, operationId) { support.assertPrototypeTestRuntime(); return cancelParsedCommand(parsePlayerSeat(input, accountKey), operationId); }
async function executeRegisteredPlayerSeat(input, accountKey, options = {}) {
  return support.executeRecordingCommand(parsePlayerSeat(input, accountKey), options,
    async () => (await import('./shared/managementPlayerSeatTransition.mjs')).seatProfile,
    () => recordingCommandEnabled(accountKey, 'player.seat'));
}
async function cancelRegisteredPlayerSeat(input, accountKey, operationId) { return cancelParsedCommand(parsePlayerSeat(input, accountKey), operationId); }
module.exports = { parsePlayerSeat, executePlayerSeat, cancelPlayerSeat, executeRegisteredPlayerSeat, cancelRegisteredPlayerSeat };
