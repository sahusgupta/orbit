import { managementCommandProtocol, maximumManagementCommandBytes,
  type PlayerSeatCommand, type SessionTimePurchaseCommand, type SessionBuyInCommand,
  type PlayerSeatDelta, type SessionTimePurchaseDelta, type SessionBuyInDelta,
  type RecordingCommand, type RecordingDelta, type RecordingProjectionInput } from '../../../domain/managementCommands';

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: unknown, required: readonly string[], optional: readonly string[] = []): value is Record<string, unknown> => object(value)
  && required.every((key) => Object.hasOwn(value, key)) && Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
const id = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const date = (value: unknown): value is string => typeof value === 'string' && value.length >= 10 && value.length <= 40 && Number.isFinite(Date.parse(value));
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const positive = (value: unknown): value is number => finite(value) && value > 0;
const optional = (value: Record<string, unknown>, key: string, valid: (field: unknown) => boolean) => !Object.hasOwn(value, key) || valid(value[key]);
const bytes = (value: unknown) => { try { return new TextEncoder().encode(JSON.stringify(value)).byteLength; } catch { return Infinity; } };
const statuses = ['Interested', 'Confirmed Coming', 'Arrived', 'Seated'];
const binding = (value: unknown) => exact(value, ['tableId', 'gameId', 'seatedAt'], ['profileId', 'leftAt'])
  && id(value.tableId) && id(value.gameId) && date(value.seatedAt) && optional(value, 'profileId', id) && optional(value, 'leftAt', date);
const timerKeys = ['timePurchasedMinutes', 'timeRemainingMinutes', 'lastTimeTickAt', 'timeFeeEnabled', 'timeCreditAppliedMinutes'];
const timer = (value: unknown) => exact(value, [], timerKeys) && timerKeys.every((key) => optional(value, key,
  key === 'lastTimeTickAt' ? date : key === 'timeFeeEnabled' ? (field) => typeof field === 'boolean' : finite));
const base = (value: unknown, type: string, required: string[], allowed: string[] = []): value is Record<string, unknown> =>
  exact(value, ['protocol', 'accountKey', 'operationId', 'type', ...required], allowed) && value.protocol === managementCommandProtocol
  && value.type === type && typeof value.accountKey === 'string' && /^[a-z0-9._-]{1,96}$/.test(value.accountKey)
  && id(value.operationId) && bytes(value) <= maximumManagementCommandBytes;

export function validatePlayerSeatCommand(value: unknown): value is PlayerSeatCommand {
  if (!base(value, 'player.seat', ['source', 'tableId', 'profileId', 'precondition'], ['requestedSeatNumber', 'initialTimeMinutes', 'initialBuyIn'])
    || value.source !== 'profile-seat-picker' || !id(value.tableId) || !id(value.profileId)
    || !optional(value, 'requestedSeatNumber', (field) => Number.isSafeInteger(field) && Number(field) >= 1)
    || !optional(value, 'initialTimeMinutes', positive) || !optional(value, 'initialBuyIn', positive)
    || !exact(value.precondition, ['tableGameId', 'hadActiveInterest', 'interest'], ['initialTimePrice'])
    || !id(value.precondition.tableGameId) || typeof value.precondition.hadActiveInterest !== 'boolean') return false;
  const precondition = value.precondition; const interest = precondition.interest;
  if (interest !== null && (!exact(interest, ['id', 'gameId', 'status', 'timestamp'], ['profileId'])
    || !id(interest.id) || !id(interest.gameId) || typeof interest.status !== 'string' || !statuses.includes(interest.status) || !date(interest.timestamp)
    || !optional(interest, 'profileId', id))) return false;
  return Object.hasOwn(value, 'initialTimeMinutes') === Object.hasOwn(precondition, 'initialTimePrice')
    && (!Object.hasOwn(precondition, 'initialTimePrice') || (exact(precondition.initialTimePrice, ['timeCollection', 'hourlyFee'])
      && precondition.initialTimePrice.timeCollection === true && finite(precondition.initialTimePrice.hourlyFee)));
}
export function validateSessionTimePurchaseCommand(value: unknown): value is SessionTimePurchaseCommand {
  return base(value, 'session.time.purchase', ['playerSessionId', 'minutes', 'precondition']) && id(value.playerSessionId) && positive(value.minutes)
    && exact(value.precondition, ['session', 'timer', 'price']) && binding(value.precondition.session) && timer(value.precondition.timer)
    && exact(value.precondition.price, ['hourlyFee', 'timeCollection']) && finite(value.precondition.price.hourlyFee)
    && typeof value.precondition.price.timeCollection === 'boolean';
}
export function validateSessionBuyInCommand(value: unknown): value is SessionBuyInCommand {
  return base(value, 'session.buyIn', ['playerSessionId', 'amount', 'note', 'precondition']) && id(value.playerSessionId) && positive(value.amount)
    && typeof value.note === 'string' && new TextEncoder().encode(value.note).byteLength <= 2048
    && exact(value.precondition, ['session']) && binding(value.precondition.session);
}
export const validateRecordingCommand = (value: unknown): value is RecordingCommand =>
  validatePlayerSeatCommand(value) || validateSessionTimePurchaseCommand(value) || validateSessionBuyInCommand(value);

const buyIn = (value: unknown, ledger = false) => exact(value,
  ['id', 'playerName', 'tableId', 'gameId', 'amount', 'timestamp', 'note', ...(ledger ? ['type'] : [])], ['profileId'])
  && id(value.id) && typeof value.playerName === 'string' && id(value.tableId) && id(value.gameId) && positive(value.amount)
  && date(value.timestamp) && typeof value.note === 'string' && new TextEncoder().encode(value.note).byteLength <= 2048
  && optional(value, 'profileId', id) && (!ledger || value.type === 'Buy-In');
const timeFee = (value: unknown) => exact(value, ['id', 'playerSessionId', 'tableId', 'gameId', 'playerName', 'minutes', 'amount', 'timestamp'])
  && id(value.id) && id(value.playerSessionId) && id(value.tableId) && id(value.gameId) && typeof value.playerName === 'string'
  && positive(value.minutes) && finite(value.amount) && date(value.timestamp);
const same = (left: Record<string, unknown>, right: Record<string, unknown>, keys: readonly string[]) => keys.every((key) =>
  Object.hasOwn(left, key) === Object.hasOwn(right, key) && left[key] === right[key]);
const rowBinding = (row: Record<string, unknown>, session: Record<string, unknown>) => row.tableId === session.tableId && row.gameId === session.gameId
  && row.profileId === session.profileId && row.playerName === session.playerName;

function validSeatDelta(value: unknown): value is PlayerSeatDelta {
  if (!exact(value, ['type', 'playerSession', 'table', 'profile', 'interest', 'buyIn', 'ledger', 'timeFee']) || value.type !== 'player.seat'
    || !exact(value.playerSession, ['id', 'playerName', 'profileId', 'gameId', 'tableId', 'seatNumber', 'seatedAt',
      'timePurchasedMinutes', 'timeRemainingMinutes', 'lastTimeTickAt', 'timeFeeEnabled'])) return false;
  const session = value.playerSession;
  if (!id(session.id) || typeof session.playerName !== 'string' || !id(session.profileId) || !id(session.gameId) || !id(session.tableId)
    || !Number.isSafeInteger(session.seatNumber) || Number(session.seatNumber) < 1 || !date(session.seatedAt)
    || !finite(session.timePurchasedMinutes) || session.timePurchasedMinutes < 0 || session.timeRemainingMinutes !== session.timePurchasedMinutes
    || session.lastTimeTickAt !== session.seatedAt || session.timeFeeEnabled !== (session.timePurchasedMinutes > 0)
    || !exact(value.table, ['id', 'gameId', 'seatsFilled'], ['status', 'startedAt'])
    || value.table.id !== session.tableId || value.table.gameId !== session.gameId
    || !Number.isSafeInteger(value.table.seatsFilled) || Number(value.table.seatsFilled) < 1
    || !optional(value.table, 'status', (field) => typeof field === 'string' && ['Running', 'Forming', 'Paused', 'Closed', 'Failed to Start'].includes(field))
    || !optional(value.table, 'startedAt', date)
    || !exact(value.profile, ['id', 'gameId', 'gamePlayCount', 'mostPlayedGameId', 'preferredGames'])
    || value.profile.id !== session.profileId || value.profile.gameId !== session.gameId || !finite(value.profile.gamePlayCount)
    || !id(value.profile.mostPlayedGameId) || !exact(value.profile.preferredGames, ['ensureGameId', 'deduplicate'])
    || value.profile.preferredGames.ensureGameId !== session.gameId || value.profile.preferredGames.deduplicate !== true) return false;
  if (value.interest !== null) {
    if (!exact(value.interest, ['mode', 'record'])) return false;
    const record = value.interest.record;
    if (value.interest.mode === 'created') {
      if (!exact(record, ['id', 'profileId', 'playerName', 'gameId', 'status', 'timestamp', 'interestedAt', 'arrivedAt', 'seatedAt', 'notes'])
        || record.profileId !== session.profileId || typeof record.playerName !== 'string' || record.playerName.trim() !== session.playerName || record.status !== 'Seated'
        || record.notes !== 'Checked in from table seat picker' || !date(record.timestamp) || !date(record.interestedAt)
        || !date(record.arrivedAt) || record.seatedAt !== session.seatedAt || !id(record.id) || record.gameId !== session.gameId) return false;
    } else if (value.interest.mode !== 'updated' || !exact(record, ['id', 'gameId'], ['profileId', 'status', 'timestamp', 'interestedAt', 'arrivedAt', 'seatedAt', 'notes'])
      || !id(record.id) || !id(record.gameId) || !optional(record, 'profileId', (field) => field === session.profileId)
      || !optional(record, 'status', (field) => field === 'Seated') || !optional(record, 'notes', (field) => field === 'Checked in from table seat picker')
      || !['timestamp', 'interestedAt', 'arrivedAt', 'seatedAt'].every((key) => optional(record, key, date))) return false;
  }
  if (!Array.isArray(value.ledger) || (value.ledger.length !== 1 && value.ledger.length !== 2)) return false;
  const checkIn = value.ledger.at(-1);
  if (!exact(checkIn, ['id', 'type', 'profileId', 'playerName', 'tableId', 'gameId', 'timestamp', 'note']) || checkIn.type !== 'Check-In'
    || !id(checkIn.id) || !rowBinding(checkIn, session) || checkIn.timestamp !== session.seatedAt || typeof checkIn.note !== 'string'
    || ![`Seated: seat ${session.seatNumber}`, `Checked in and seated: seat ${session.seatNumber}`].includes(checkIn.note)) return false;
  if (value.buyIn === null) { if (value.ledger.length !== 1) return false; }
  else {
    const ledger = value.ledger[0];
    if (!buyIn(value.buyIn) || !object(value.buyIn) || !buyIn(ledger, true) || !object(ledger) || value.ledger.length !== 2
      || !rowBinding(value.buyIn, session) || !rowBinding(ledger, session) || ledger.id === checkIn.id
      || !same(value.buyIn, ledger, ['profileId', 'playerName', 'tableId', 'gameId', 'amount', 'timestamp', 'note'])
      || value.buyIn.timestamp !== session.seatedAt || value.buyIn.note !== 'Initial buy-in') return false;
  }
  if (value.timeFee !== null && (!timeFee(value.timeFee) || !object(value.timeFee) || value.timeFee.playerSessionId !== session.id
    || value.timeFee.tableId !== session.tableId || value.timeFee.gameId !== session.gameId || value.timeFee.playerName !== session.playerName
    || value.timeFee.minutes !== session.timePurchasedMinutes || value.timeFee.timestamp !== session.seatedAt)) return false;
  return (value.timeFee !== null) === (session.timePurchasedMinutes > 0);
}
function validTimeDelta(value: unknown): value is SessionTimePurchaseDelta {
  if (!exact(value, ['type', 'session', 'timeFee', 'tableEvent']) || value.type !== 'session.time.purchase'
    || !exact(value.session, ['id', 'tableId', 'gameId', 'timePurchasedMinutes', 'timeRemainingMinutes', 'lastTimeTickAt', 'timeFeeEnabled'], ['profileId'])
    || !id(value.session.id) || !id(value.session.tableId) || !id(value.session.gameId) || !optional(value.session, 'profileId', id)
    || !finite(value.session.timePurchasedMinutes) || !finite(value.session.timeRemainingMinutes) || !date(value.session.lastTimeTickAt)
    || value.session.timeFeeEnabled !== true || !timeFee(value.timeFee) || !object(value.timeFee)
    || value.timeFee.playerSessionId !== value.session.id || value.timeFee.tableId !== value.session.tableId
    || value.timeFee.gameId !== value.session.gameId || value.timeFee.timestamp !== value.session.lastTimeTickAt
    || !exact(value.tableEvent, ['id', 'type', 'gameId', 'tableId', 'timestamp', 'playerCount', 'reason', 'note'], ['profileId'])) return false;
  const event = value.tableEvent;
  return id(event.id) && event.type === 'Merged' && event.reason === 'time added' && event.gameId === value.session.gameId
    && event.tableId === value.session.tableId && event.timestamp === value.session.lastTimeTickAt && finite(event.playerCount)
    && optional(event, 'profileId', id) && event.profileId === value.session.profileId && typeof event.note === 'string'
    && event.note === `${value.timeFee.minutes} minutes added for ${value.session.profileId ? value.timeFee.playerName : 'player'}`;
}
function validBuyInDelta(value: unknown): value is SessionBuyInDelta {
  return exact(value, ['type', 'buyIn', 'ledger']) && value.type === 'session.buyIn' && buyIn(value.buyIn) && object(value.buyIn)
    && buyIn(value.ledger, true) && object(value.ledger)
    && same(value.buyIn, value.ledger, ['profileId', 'playerName', 'tableId', 'gameId', 'amount', 'note']);
}
export function decodeRecordingDelta(value: unknown): RecordingDelta | null {
  return bytes(value) <= 8192 && (validSeatDelta(value) || validTimeDelta(value) || validBuyInDelta(value)) ? structuredClone(value) : null;
}
export function recordingDeltaMatchesCommand(delta: RecordingDelta, command: RecordingCommand): boolean {
  if (command.type === 'player.seat') return delta.type === command.type && delta.playerSession.profileId === command.profileId
    && delta.playerSession.tableId === command.tableId && delta.playerSession.gameId === command.precondition.tableGameId
    && (command.requestedSeatNumber === undefined || delta.playerSession.seatNumber === command.requestedSeatNumber)
    && delta.playerSession.timePurchasedMinutes === (command.initialTimeMinutes ?? 0)
    && (command.initialBuyIn === undefined ? delta.buyIn === null : delta.buyIn?.amount === command.initialBuyIn)
    && (command.initialTimeMinutes === undefined ? delta.timeFee === null : delta.timeFee?.minutes === command.initialTimeMinutes
      && delta.timeFee.amount === (command.initialTimeMinutes / 60) * (command.precondition.initialTimePrice?.hourlyFee ?? NaN))
    && (delta.interest === null ? command.precondition.interest === null : (command.precondition.interest === null ? delta.interest.mode === 'created'
      : delta.interest.mode === 'updated' && delta.interest.record.id === command.precondition.interest.id
        && delta.interest.record.gameId === command.precondition.interest.gameId));
  if (command.type === 'session.time.purchase') return delta.type === command.type && delta.session.id === command.playerSessionId
    && delta.session.tableId === command.precondition.session.tableId && delta.session.gameId === command.precondition.session.gameId
    && delta.session.profileId === command.precondition.session.profileId && delta.timeFee.minutes === command.minutes
    && delta.timeFee.amount === (command.minutes / 60) * command.precondition.price.hourlyFee
    && delta.session.timePurchasedMinutes === (command.precondition.timer.timePurchasedMinutes ?? 0) + command.minutes;
  return delta.type === command.type && delta.buyIn.amount === command.amount && delta.buyIn.note === command.note
    && delta.buyIn.tableId === command.precondition.session.tableId && delta.buyIn.gameId === command.precondition.session.gameId
    && delta.buyIn.profileId === command.precondition.session.profileId;
}
export function validRecordingProjection(value: unknown): value is RecordingProjectionInput & { order?: number } {
  if (!object(value) || !id(value.operationId) || !optional(value, 'order', (field) => Number.isSafeInteger(field) && Number(field) >= 0)) return false;
  return value.type === 'player.seat' ? exact(value, ['operationId', 'type', 'profileId', 'tableId'], ['order']) && id(value.profileId) && id(value.tableId)
    : (value.type === 'session.time.purchase' || value.type === 'session.buyIn') && exact(value, ['operationId', 'type', 'playerSessionId'], ['order']) && id(value.playerSessionId);
}
