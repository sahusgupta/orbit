import { seatPlayerInState } from './managementSeating.mjs';
import { ensureWaitlistInterestRecords } from './managementClubEntry.mjs';
import { getProfileReferenceMatches, findUniqueProfileReference, hasProfileReference } from './managementProfileRelationships.mjs';
import { getCollectionProfile } from './managementCollection.mjs';
import { conflict, recovery, unique, id, date, finite, matches, newIds, buyInDto, buyInLedgerDto } from './managementRecordingCommandValidation.mjs';

const active = (interest) => ['Interested', 'Confirmed Coming', 'Arrived'].includes(interest.status);
const note = 'Checked in from table seat picker';

/** @param {import('./managementClubEntry.mjs').ClubInterest|undefined} before @param {import('./managementClubEntry.mjs').ClubInterest} after @returns {import('./managementRecordingCommandTypes.mjs').SeatDelta['interest']} */
function interestDto(before, after) {
  if (!after) return null;
  if (!before) return { mode: 'created', record: { id: after.id, profileId: after.profileId, playerName: after.playerName,
    gameId: after.gameId, status: 'Seated', timestamp: after.timestamp, interestedAt: after.interestedAt,
    arrivedAt: after.arrivedAt, seatedAt: after.seatedAt, notes: 'Checked in from table seat picker' } };
  return { mode: 'updated', record: { id: after.id, gameId: after.gameId,
    ...(after.profileId !== before.profileId ? { profileId: after.profileId } : {}),
    ...(after.status !== before.status ? { status: 'Seated' } : {}),
    ...(after.timestamp !== before.timestamp ? { timestamp: after.timestamp } : {}),
    ...(after.interestedAt !== before.interestedAt ? { interestedAt: after.interestedAt } : {}),
    ...(after.arrivedAt !== before.arrivedAt ? { arrivedAt: after.arrivedAt } : {}),
    ...(after.seatedAt !== before.seatedAt ? { seatedAt: after.seatedAt } : {}),
    ...(after.notes !== before.notes ? { notes: 'Checked in from table seat picker' } : {}) } };
}

/** @param {import('./managementRecordingCommandTypes.mjs').CommandState} state @param {import('./managementRecordingCommandTypes.mjs').SeatCommand} command @param {import('./managementRecordingCommandTypes.mjs').Clock} clock @returns {import('./managementRecordingCommandTypes.mjs').Transition<import('./managementRecordingCommandTypes.mjs').SeatDelta>} */
export function seatProfile(state, command, clock) {
  const tables = unique(state.sessions, command.tableId), profiles = unique(state.profiles, command.profileId);
  if (tables.length !== 1 || profiles.length !== 1) return conflict();
  const table = tables[0], profile = profiles[0];
  if (state.profiles.some((row) => !row || typeof row.name !== 'string') || state.interests.some((row) => !row || typeof row.playerName !== 'string')
    || state.playerSessions.some((row) => !row || typeof row.playerName !== 'string')) return recovery();
  if (!id(table.gameId) || !['Running', 'Forming', 'Paused', 'Closed', 'Failed to Start'].includes(table.status)
    || !Number.isSafeInteger(table.maxSeats) || table.maxSeats < 1 || table.maxSeats > 1000
    || !finite(table.seatsFilled) || typeof profile.name !== 'string' || !Array.isArray(profile.preferredGameIds)) return recovery();
  if (table.gameId !== command.precondition.tableGameId) return conflict();
  if (command.initialTimeMinutes !== undefined && (!(table.timeFeeBased || table.collectionMode === 'Time')
    || getCollectionProfile(state, table.gameId).hourlyFee !== command.precondition.initialTimePrice.hourlyFee)) return conflict();
  const activeSeats = state.playerSessions.filter((session) => session.tableId === table.id && !session.leftAt);
  if (activeSeats.some((session) => !Number.isSafeInteger(session.seatNumber) || session.seatNumber < 1 || session.seatNumber > table.maxSeats)
    || new Set(activeSeats.map((session) => session.seatNumber)).size !== activeSeats.length) return recovery();
  // Match the existing-profile picker, including its unconditional preparation
  // clock and its narrower active-interest predicate (Seated is excluded).
  const timestamp = clock.nowIso();
  const alreadyInClub = hasProfileReference(state.interests, state.profiles, profile, active);
  if (alreadyInClub !== command.precondition.hadActiveInterest) return conflict();
  const checked = alreadyInClub ? state : { ...state,
    interests: ensureWaitlistInterestRecords(state, profile, table.gameId, 'Arrived', note, timestamp, clock.createId) };
  const interest = findUniqueProfileReference(checked.interests, checked.profiles, profile, (row) => row.gameId === table.gameId && active(row))
    ?? findUniqueProfileReference(checked.interests, checked.profiles, profile, active);
  const fallback = checked.interests.filter((row) => row.gameId === table.gameId && active(row) && row.profileId === profile.id);
  if (!interest && fallback.length > 1) return conflict();
  const affected = interest ?? fallback[0] ?? (!alreadyInClub ? checked.interests.find((row) => !state.interests.includes(row)) : undefined);
  const prior = affected ? unique(state.interests, affected.id) : [];
  if (prior.length > 1 || (affected && unique(checked.interests, affected.id).length !== 1)) return conflict();
  const observed = command.precondition.interest;
  if (observed === null ? prior.length !== 0 : prior.length !== 1 || !matches(prior[0], observed, ['id', 'profileId', 'gameId', 'status', 'timestamp'])) return conflict();
  // The canonical selected profile has already been resolved uniquely. Ambiguous
  // active legacy references are rejected rather than assigned a new identity.
  const relatedSessions = getProfileReferenceMatches(state.playerSessions, state.profiles, profile, (row) => !row.leftAt);
  if (relatedSessions.length) return conflict();
  const result = seatPlayerInState(checked, table.id, { profileId: profile.id, playerName: profile.name, interestId: interest?.id,
    ...(command.requestedSeatNumber === undefined ? {} : { requestedSeatNumber: command.requestedSeatNumber }),
    ...(command.initialTimeMinutes === undefined ? {} : { initialTimeMinutes: command.initialTimeMinutes }),
    ...(command.initialBuyIn === undefined ? {} : { initialBuyIn: command.initialBuyIn }), note: alreadyInClub ? 'Seated' : 'Checked in and seated' }, clock);
  if (!result.ok) return conflict();
  const after = result.state;
  if (!newIds(state, after, ['interests', 'playerSessions', 'buyIns', 'playerLedger', 'timeFeeLogs'])) return conflict();
  const playerSession = after.playerSessions.at(-1), nextTable = after.sessions.find((row) => row.id === table.id), nextProfile = after.profiles.find((row) => row.id === profile.id);
  const nextInterest = affected ? after.interests.find((row) => row.id === affected.id) : undefined;
  if (!date(playerSession.seatedAt) || !date(playerSession.lastTimeTickAt) || !finite(nextProfile.gamePlayCounts[table.gameId]) || !id(nextProfile.mostPlayedGameId)) return recovery();
  if (nextInterest && (!id(nextInterest.id) || !date(nextInterest.timestamp) || !date(nextInterest.interestedAt)
    || (nextInterest.arrivedAt !== undefined && !date(nextInterest.arrivedAt)) || (nextInterest.seatedAt !== undefined && !date(nextInterest.seatedAt)))) return recovery();
  if (nextInterest && prior[0] && nextInterest.notes !== prior[0].notes && nextInterest.notes !== note) return recovery();
  const checkIn = after.playerLedger[command.initialBuyIn === undefined ? 0 : 1];
  /** @type {import('./managementRecordingCommandTypes.mjs').NewCheckIn} */
  const checkInDto = { id: checkIn.id, type: 'Check-In', profileId: profile.id, playerName: checkIn.playerName, tableId: table.id, gameId: table.gameId,
    timestamp: checkIn.timestamp, note: checkIn.note };
  /** @type {import('./managementRecordingCommandTypes.mjs').SeatDelta} */
  const delta = { type: 'player.seat', playerSession: { id: playerSession.id, playerName: playerSession.playerName, profileId: profile.id,
    gameId: playerSession.gameId, tableId: playerSession.tableId, seatNumber: playerSession.seatNumber, seatedAt: playerSession.seatedAt,
    timePurchasedMinutes: playerSession.timePurchasedMinutes, timeRemainingMinutes: playerSession.timeRemainingMinutes,
    lastTimeTickAt: playerSession.lastTimeTickAt, timeFeeEnabled: playerSession.timeFeeEnabled },
    table: { id: table.id, gameId: table.gameId, seatsFilled: nextTable.seatsFilled,
      ...(nextTable.status !== table.status ? { status: nextTable.status } : {}), ...(nextTable.startedAt !== table.startedAt ? { startedAt: nextTable.startedAt } : {}) },
    profile: { id: profile.id, gameId: table.gameId, gamePlayCount: nextProfile.gamePlayCounts[table.gameId], mostPlayedGameId: nextProfile.mostPlayedGameId,
      preferredGames: { ensureGameId: table.gameId, deduplicate: true } },
    interest: interestDto(prior[0], nextInterest), buyIn: command.initialBuyIn === undefined ? null : buyInDto(after.buyIns[0]),
    ledger: command.initialBuyIn === undefined ? [checkInDto] : [buyInLedgerDto(after.playerLedger[0]), checkInDto],
    timeFee: after.timeFeeLogs.length > state.timeFeeLogs.length ? after.timeFeeLogs.at(-1) : null };
  return { ok: true, state: after, delta };
}
