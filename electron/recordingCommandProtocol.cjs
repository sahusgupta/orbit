const { isRecord } = require('./runtimeUtils.cjs');

const recordingTypes = Object.freeze(['player.seat', 'session.time.purchase', 'session.buyIn']);
const id = (value) => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const date = (value) => typeof value === 'string' && value.length >= 10 && value.length <= 40 && Number.isFinite(Date.parse(value));
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const positive = (value) => finite(value) && value > 0;
const own = (value, key) => Object.hasOwn(value, key);
const exact = (value, required, optional = []) => isRecord(value) && required.every((key) => own(value, key))
  && Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
const optional = (value, key, validate) => !own(value, key) || validate(value[key]);
const sameOptional = (left, right, key) => own(left, key) === own(right, key) && left[key] === right[key];
const bindingKeys = ['tableId', 'gameId', 'seatedAt'];
const timerKeys = ['timePurchasedMinutes', 'timeRemainingMinutes', 'lastTimeTickAt', 'timeFeeEnabled', 'timeCreditAppliedMinutes'];
const binding = (value) => exact(value, bindingKeys, ['profileId', 'leftAt']) && id(value.tableId) && id(value.gameId) && date(value.seatedAt)
  && optional(value, 'profileId', id) && optional(value, 'leftAt', date);
const note = (value) => typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= 2048;

function validRecordingCommand(command) {
  const common = ['protocol', 'accountKey', 'operationId', 'type', 'precondition'];
  if (command.type === 'player.seat') {
    const context = command.precondition;
    if (!exact(command, [...common, 'source', 'tableId', 'profileId'], ['requestedSeatNumber', 'initialTimeMinutes', 'initialBuyIn'])
      || command.source !== 'profile-seat-picker' || !id(command.tableId) || !id(command.profileId)
      || !optional(command, 'requestedSeatNumber', (value) => Number.isSafeInteger(value) && value >= 1)
      || !optional(command, 'initialTimeMinutes', positive) || !optional(command, 'initialBuyIn', positive)
      || !exact(context, ['tableGameId', 'hadActiveInterest', 'interest'], ['initialTimePrice'])
      || !id(context.tableGameId) || typeof context.hadActiveInterest !== 'boolean') return false;
    const interest = context.interest;
    if (interest !== null && (!exact(interest, ['id', 'gameId', 'status', 'timestamp'], ['profileId'])
      || !id(interest.id) || !id(interest.gameId) || !optional(interest, 'profileId', id)
      || !['Interested', 'Confirmed Coming', 'Arrived', 'Seated'].includes(interest.status) || !date(interest.timestamp))) return false;
    return own(command, 'initialTimeMinutes') === own(context, 'initialTimePrice') && (!own(context, 'initialTimePrice')
      || (exact(context.initialTimePrice, ['timeCollection', 'hourlyFee']) && context.initialTimePrice.timeCollection === true && finite(context.initialTimePrice.hourlyFee)));
  }
  if (command.type === 'session.buyIn') return exact(command, [...common, 'playerSessionId', 'amount', 'note'])
    && id(command.playerSessionId) && positive(command.amount) && note(command.note)
    && exact(command.precondition, ['session']) && binding(command.precondition.session);
  if (command.type !== 'session.time.purchase' || !exact(command, [...common, 'playerSessionId', 'minutes'])
    || !id(command.playerSessionId) || !positive(command.minutes) || !exact(command.precondition, ['session', 'timer', 'price'])
    || !binding(command.precondition.session) || !exact(command.precondition.timer, [], timerKeys)
    || !exact(command.precondition.price, ['hourlyFee', 'timeCollection']) || !finite(command.precondition.price.hourlyFee)
    || typeof command.precondition.price.timeCollection !== 'boolean') return false;
  return timerKeys.every((key) => optional(command.precondition.timer, key, key === 'lastTimeTickAt' ? date : key === 'timeFeeEnabled'
    ? (value) => typeof value === 'boolean' : finite));
}

const rowIdentity = (row) => id(row.id) && typeof row.playerName === 'string' && id(row.tableId) && id(row.gameId)
  && date(row.timestamp) && optional(row, 'profileId', id);
function buyInRow(row, ledger = false) {
  return exact(row, ['id', 'playerName', 'tableId', 'gameId', 'amount', 'timestamp', 'note', ...(ledger ? ['type'] : [])], ['profileId'])
    && rowIdentity(row) && positive(row.amount) && note(row.note) && (!ledger || row.type === 'Buy-In');
}
const matchingRows = (left, right) => ['playerName', 'tableId', 'gameId', 'amount', 'note'].every((key) => left[key] === right[key])
  && sameOptional(left, right, 'profileId');
const commandRowBinding = (row, command) => row.tableId === command.precondition.session.tableId
  && row.gameId === command.precondition.session.gameId && sameOptional(row, command.precondition.session, 'profileId');
function timeFee(row) {
  return exact(row, ['id', 'playerSessionId', 'tableId', 'gameId', 'playerName', 'minutes', 'amount', 'timestamp'])
    && rowIdentity(row) && id(row.playerSessionId) && positive(row.minutes) && finite(row.amount);
}
function seatInterest(value, session, command) {
  if (value === null) return !command || command.precondition.interest === null;
  if (!exact(value, ['mode', 'record'])) return false;
  const row = value.record;
  const created = value.mode === 'created';
  if (created ? !exact(row, ['id', 'profileId', 'playerName', 'gameId', 'status', 'timestamp', 'interestedAt', 'arrivedAt', 'seatedAt', 'notes'])
    : value.mode !== 'updated' || !exact(row, ['id', 'gameId'], ['profileId', 'status', 'timestamp', 'interestedAt', 'arrivedAt', 'seatedAt', 'notes'])) return false;
  if (!id(row.id) || !id(row.gameId) || !optional(row, 'profileId', (value) => value === session.profileId)
    || !optional(row, 'status', (value) => value === 'Seated')
    || !optional(row, 'notes', (value) => value === 'Checked in from table seat picker')
    || !['timestamp', 'interestedAt', 'arrivedAt', 'seatedAt'].every((key) => optional(row, key, date))
    || ((created || own(row, 'status')) && own(row, 'timestamp') && row.timestamp !== session.seatedAt)) return false;
  if (created && (typeof row.playerName !== 'string' || row.gameId !== session.gameId || row.seatedAt !== session.seatedAt)) return false;
  if (!command) return true;
  const observed = command.precondition.interest;
  return created ? observed === null : observed !== null && observed.id === row.id && observed.gameId === row.gameId;
}

function seatDelta(delta, command) {
  if (!exact(delta, ['type', 'playerSession', 'table', 'profile', 'interest', 'buyIn', 'ledger', 'timeFee'])) return false;
  const row = delta.playerSession, table = delta.table, profile = delta.profile;
  if (!exact(row, ['id', 'playerName', 'profileId', 'gameId', 'tableId', 'seatNumber', 'seatedAt', 'timePurchasedMinutes', 'timeRemainingMinutes', 'lastTimeTickAt', 'timeFeeEnabled'])
    || !id(row.id) || !id(row.profileId) || !id(row.tableId) || !id(row.gameId) || typeof row.playerName !== 'string'
    || !Number.isSafeInteger(row.seatNumber) || row.seatNumber < 1 || row.seatNumber > 1000 || !date(row.seatedAt)
    || row.lastTimeTickAt !== row.seatedAt || !finite(row.timePurchasedMinutes) || row.timePurchasedMinutes < 0
    || row.timeRemainingMinutes !== row.timePurchasedMinutes || row.timeFeeEnabled !== (row.timePurchasedMinutes > 0)
    || !exact(table, ['id', 'gameId', 'seatsFilled'], ['status', 'startedAt']) || table.id !== row.tableId || table.gameId !== row.gameId
    || !Number.isSafeInteger(table.seatsFilled) || table.seatsFilled < 1 || table.seatsFilled > 1000
    || !optional(table, 'status', (value) => value === 'Running') || !optional(table, 'startedAt', (value) => value === row.seatedAt)
    || !exact(profile, ['id', 'gameId', 'gamePlayCount', 'mostPlayedGameId', 'preferredGames']) || profile.id !== row.profileId
    || profile.gameId !== row.gameId || !finite(profile.gamePlayCount) || !id(profile.mostPlayedGameId)
    || !exact(profile.preferredGames, ['ensureGameId', 'deduplicate']) || profile.preferredGames.ensureGameId !== row.gameId || profile.preferredGames.deduplicate !== true
    || !seatInterest(delta.interest, row, command) || !Array.isArray(delta.ledger)) return false;
  const bought = delta.buyIn !== null;
  if (delta.ledger.length !== (bought ? 2 : 1)) return false;
  const checkIn = delta.ledger[bought ? 1 : 0];
  if (!exact(checkIn, ['id', 'type', 'profileId', 'playerName', 'tableId', 'gameId', 'timestamp', 'note']) || !rowIdentity(checkIn)
    || checkIn.type !== 'Check-In' || checkIn.profileId !== row.profileId || checkIn.playerName !== row.playerName
    || checkIn.tableId !== row.tableId || checkIn.gameId !== row.gameId || checkIn.timestamp !== row.seatedAt
    || ![`Seated: seat ${row.seatNumber}`, `Checked in and seated: seat ${row.seatNumber}`].includes(checkIn.note)) return false;
  if (bought && (!buyInRow(delta.buyIn) || !buyInRow(delta.ledger[0], true) || !matchingRows(delta.buyIn, delta.ledger[0])
    || delta.buyIn.profileId !== row.profileId || delta.buyIn.playerName !== row.playerName || delta.buyIn.tableId !== row.tableId
    || delta.buyIn.gameId !== row.gameId || delta.buyIn.note !== 'Initial buy-in' || delta.buyIn.timestamp !== row.seatedAt
    || delta.ledger[0].timestamp !== row.seatedAt || delta.ledger[0].id === checkIn.id)) return false;
  const purchasedTime = delta.timeFee !== null;
  if (purchasedTime !== row.timeFeeEnabled || (purchasedTime && (!timeFee(delta.timeFee)
    || delta.timeFee.playerSessionId !== row.id || delta.timeFee.tableId !== row.tableId || delta.timeFee.gameId !== row.gameId
    || delta.timeFee.playerName !== row.playerName || delta.timeFee.timestamp !== row.seatedAt || delta.timeFee.minutes !== row.timePurchasedMinutes))) return false;
  if (!command) return true;
  return command.tableId === row.tableId && command.profileId === row.profileId && command.precondition.tableGameId === row.gameId
    && (!own(command, 'requestedSeatNumber') || row.seatNumber === command.requestedSeatNumber)
    && row.timePurchasedMinutes === (command.initialTimeMinutes ?? 0) && bought === own(command, 'initialBuyIn')
    && (!bought || delta.buyIn.amount === command.initialBuyIn)
    && (!purchasedTime || delta.timeFee.amount === (command.initialTimeMinutes / 60) * command.precondition.initialTimePrice.hourlyFee)
    && checkIn.note === `${command.precondition.hadActiveInterest ? 'Seated' : 'Checked in and seated'}: seat ${row.seatNumber}`;
}

function timeDelta(delta, command) {
  if (!exact(delta, ['type', 'session', 'timeFee', 'tableEvent'])) return false;
  const row = delta.session, fee = delta.timeFee, event = delta.tableEvent;
  if (!exact(row, ['id', 'tableId', 'gameId', 'timePurchasedMinutes', 'timeRemainingMinutes', 'lastTimeTickAt', 'timeFeeEnabled'], ['profileId'])
    || !id(row.id) || !id(row.tableId) || !id(row.gameId) || !optional(row, 'profileId', id)
    || !finite(row.timePurchasedMinutes) || !finite(row.timeRemainingMinutes) || !date(row.lastTimeTickAt) || row.timeFeeEnabled !== true
    || !timeFee(fee) || fee.playerSessionId !== row.id || fee.tableId !== row.tableId || fee.gameId !== row.gameId || fee.timestamp !== row.lastTimeTickAt
    || !exact(event, ['id', 'type', 'gameId', 'tableId', 'timestamp', 'playerCount', 'reason', 'note'], ['profileId'])
    || !id(event.id) || event.type !== 'Merged' || event.reason !== 'time added' || event.gameId !== row.gameId
    || event.tableId !== row.tableId || event.timestamp !== row.lastTimeTickAt || !finite(event.playerCount)
    || !sameOptional(event, row, 'profileId') || event.note !== `${fee.minutes} minutes added for ${row.profileId ? fee.playerName : 'player'}`) return false;
  return !command || (row.id === command.playerSessionId && commandRowBinding(row, command) && fee.minutes === command.minutes
    && fee.amount === (command.minutes / 60) * command.precondition.price.hourlyFee
    && row.timePurchasedMinutes === (command.precondition.timer.timePurchasedMinutes ?? 0) + command.minutes);
}

function validRecordingDelta(delta, command) {
  if (!isRecord(delta) || typeof delta.type !== 'string' || !recordingTypes.includes(delta.type) || (command && command.type !== delta.type)) return false;
  if (delta.type === 'player.seat') return seatDelta(delta, command);
  if (delta.type === 'session.time.purchase') return timeDelta(delta, command);
  return exact(delta, ['type', 'buyIn', 'ledger']) && isRecord(delta.buyIn) && isRecord(delta.ledger)
    && buyInRow(delta.buyIn) && buyInRow(delta.ledger, true)
    && matchingRows(delta.buyIn, delta.ledger) && (!command || (commandRowBinding(delta.buyIn, command)
      && delta.buyIn.amount === command.amount && delta.buyIn.note === command.note));
}

module.exports = { recordingTypes, validRecordingCommand, validRecordingDelta };
