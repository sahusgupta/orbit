import { addPlayerBuyIn, addPlayerTime } from './managementPlayerRecording.mjs';
import { getCollectionProfile } from './managementCollection.mjs';
import { bindingKeys, timerKeys, matches, unique, validSession, conflict, recovery, finite, date, newIds, buyInDto, buyInLedgerDto } from './managementRecordingCommandValidation.mjs';

/** @param {import('./managementRecordingCommandTypes.mjs').CommandState} state @param {import('./managementRecordingCommandTypes.mjs').BuyInCommand} command @param {import('./managementRecordingCommandTypes.mjs').Clock} clock @returns {import('./managementRecordingCommandTypes.mjs').Transition<import('./managementRecordingCommandTypes.mjs').BuyInDelta>} */
export function purchaseBuyIn(state, command, clock) {
  const sessions = unique(state.playerSessions, command.playerSessionId);
  if (sessions.length !== 1) return { ok: false, code: sessions.length ? 'COMMAND_ENTITY_CONFLICT' : 'COMMAND_ENTITY_MISSING' };
  const session = sessions[0];
  if (!validSession(session)) return recovery();
  if (!matches(session, command.precondition.session, bindingKeys)) return conflict();
  const result = addPlayerBuyIn(state, session, command.amount, command.note, clock);
  if (!result.ok) return conflict();
  if (!newIds(state, result.state, ['buyIns', 'playerLedger'])) return conflict();
  const buyIn = buyInDto(result.state.buyIns[0]), ledger = buyInLedgerDto(result.state.playerLedger[0]);
  if (!date(buyIn.timestamp) || !date(ledger.timestamp)) return recovery();
  return { ok: true, state: result.state, delta: { type: 'session.buyIn', buyIn, ledger } };
}

/** @param {import('./managementRecordingCommandTypes.mjs').CommandState} state @param {import('./managementRecordingCommandTypes.mjs').TimeCommand} command @param {import('./managementRecordingCommandTypes.mjs').Clock} clock @returns {import('./managementRecordingCommandTypes.mjs').Transition<import('./managementRecordingCommandTypes.mjs').TimeDelta>} */
export function purchaseTime(state, command, clock) {
  const sessions = unique(state.playerSessions, command.playerSessionId);
  if (sessions.length !== 1) return { ok: false, code: sessions.length ? 'COMMAND_ENTITY_CONFLICT' : 'COMMAND_ENTITY_MISSING' };
  const session = sessions[0];
  if (!validSession(session)) return recovery();
  if (!matches(session, command.precondition.session, bindingKeys) || !matches(session, command.precondition.timer, timerKeys)) return conflict();
  for (const key of ['timePurchasedMinutes', 'timeRemainingMinutes', 'timeCreditAppliedMinutes']) {
    if (Object.hasOwn(session, key) && !finite(session[key])) return recovery();
  }
  if ((Object.hasOwn(session, 'lastTimeTickAt') && !date(session.lastTimeTickAt))
    || (Object.hasOwn(session, 'timeFeeEnabled') && typeof session.timeFeeEnabled !== 'boolean')) return recovery();
  const tables = unique(state.sessions, session.tableId);
  if (tables.length > 1) return conflict();
  const timeCollection = Boolean(tables[0]?.timeFeeBased || tables[0]?.collectionMode === 'Time');
  if (getCollectionProfile(state, session.gameId).hourlyFee !== command.precondition.price.hourlyFee || timeCollection !== command.precondition.price.timeCollection) return conflict();
  const result = addPlayerTime(state, session, command.minutes, clock);
  if (!result.ok) return conflict();
  if (!newIds(state, result.state, ['timeFeeLogs', 'tableEvents'])) return conflict();
  const after = result.state.playerSessions.find((row) => row.id === session.id);
  const timeFee = result.state.timeFeeLogs.at(-1), tableEvent = result.state.tableEvents.at(-1);
  if (!date(after.lastTimeTickAt) || !date(timeFee.timestamp) || !date(tableEvent.timestamp) || !finite(tableEvent.playerCount)) return recovery();
  return { ok: true, state: result.state, delta: { type: 'session.time.purchase', session: {
    id: after.id, ...(after.profileId === undefined ? {} : { profileId: after.profileId }), tableId: after.tableId, gameId: after.gameId,
    timePurchasedMinutes: after.timePurchasedMinutes, timeRemainingMinutes: after.timeRemainingMinutes,
    lastTimeTickAt: after.lastTimeTickAt, timeFeeEnabled: true }, timeFee, tableEvent: {
      id: tableEvent.id, type: 'Merged', gameId: tableEvent.gameId, tableId: tableEvent.tableId, timestamp: tableEvent.timestamp,
      playerCount: tableEvent.playerCount, reason: 'time added', ...(tableEvent.profileId === undefined ? {} : { profileId: tableEvent.profileId }), note: tableEvent.note } } };
}
