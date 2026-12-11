import type { AppState, PersistedAppState, PlayerSession } from '../../domain/types';
import { managementCommandProtocol, type ManagementCommandDelta, type PlayerSeatCommand, type SessionTimePurchaseCommand, type SessionBuyInCommand } from '../../domain/managementCommands';
import { findUniqueProfileReference, hasProfileReference } from '../../../apps/api/src/shared/managementProfileRelationships.mjs';
import { applyRecordingEntities, type RecordingEntityState } from './sync/recordingProjection';
import { applyMovementEntities } from './sync/movementProjection';
import { captureSeatAllocationContext, type SeatAllocationContext } from './seatAllocationContext';

export type SeatProfileInput = { profileId: string; tableId: string; requestedSeatNumber?: number; initialTimeMinutes?: number; initialBuyIn?: number; operationId?: string };
export type PurchaseTimeInput = { playerSessionId: string; minutes: number; operationId?: string };
export type RecordBuyInInput = { playerSessionId: string; amount: number; note: string; operationId?: string };
export type RecordingCanonicalBasis = { entities: RecordingEntityState; hourlyFee: number; allocation?: SeatAllocationContext };
export class RecordingIntentError extends Error { readonly code = 'COMMAND_RECORDING_CONTEXT'; }
const unavailable = (): never => { throw new RecordingIntentError('Recover the current canonical recording data before accepting this update.'); };
const single = <T extends { id: string }>(rows: readonly T[], id: string): T => {
  const matches = rows.filter((row) => row.id === id); return matches.length === 1 ? matches[0] : unavailable();
};

/** Read raw optional-field presence before renderer normalization, without copying history. */
export function createRecordingCanonicalBasis(raw: PersistedAppState): RecordingCanonicalBasis {
  if (!Array.isArray(raw.profiles) || !Array.isArray(raw.interests) || !Array.isArray(raw.sessions) || !Array.isArray(raw.playerSessions)
    || typeof raw.settings?.defaultHourlyFee !== 'number' || !Number.isFinite(raw.settings.defaultHourlyFee)) return unavailable();
  return { entities: { profiles: raw.profiles, interests: raw.interests, sessions: raw.sessions, playerSessions: raw.playerSessions },
    hourlyFee: raw.settings.defaultHourlyFee, allocation: captureSeatAllocationContext(raw) };
}
export function advanceRecordingCanonicalBasis(basis: RecordingCanonicalBasis, delta: ManagementCommandDelta): RecordingCanonicalBasis {
  if (delta.type === 'waitlist.arrive') {
    const previous = single(basis.entities.interests, delta.interestId);
    if (previous.gameId !== delta.gameId || previous.profileId !== delta.profileId) return unavailable();
    return { ...basis, entities: { ...basis.entities, interests: basis.entities.interests.map((row) => row === previous
      ? { ...row, status: 'Arrived', arrivedAt: delta.arrivedAt, timestamp: delta.timestamp, manualEdits: { ...row.manualEdits, ...delta.manualEdits } } : row) } };
  }
  if (delta.type === 'profile.checkIn') {
    const effect = delta.interest;
    const interests = effect.mode === 'created' ? [effect.record, ...basis.entities.interests]
      : basis.entities.interests.map((row) => row.id === effect.record.id ? { ...row, ...effect.record } : row);
    return { ...basis, entities: { ...basis.entities, interests } };
  }
  return { ...basis, entities: delta.type === 'session.move' || delta.type === 'session.seat.correct'
    ? applyMovementEntities(basis.entities, delta, basis.allocation) : applyRecordingEntities(basis.entities, delta) };
}
const binding = (session: PlayerSession): SessionBuyInCommand['precondition']['session'] => ({ tableId: session.tableId, gameId: session.gameId,
  seatedAt: session.seatedAt, ...(Object.hasOwn(session, 'profileId') ? { profileId: session.profileId } : {}),
  ...(Object.hasOwn(session, 'leftAt') ? { leftAt: session.leftAt } : {}) });
const base = (accountKey: string, operationId: string) => ({ protocol: managementCommandProtocol, accountKey, operationId });

/** Capture every observation synchronously before capability/feed requests. */
export function buildSeatProfileIntent(basis: RecordingCanonicalBasis, input: SeatProfileInput, accountKey: string, operationId: string): PlayerSeatCommand {
  const state = basis.entities; const table = single(state.sessions, input.tableId); const profile = single(state.profiles, input.profileId);
  const active = (interest: AppState['interests'][number]) => ['Interested', 'Confirmed Coming', 'Arrived'].includes(interest.status);
  const hadActiveInterest = hasProfileReference(state.interests, state.profiles, profile, active);
  let observed: AppState['interests'][number] | undefined;
  if (hadActiveInterest) {
    const selected = findUniqueProfileReference(state.interests, state.profiles, profile, (row) => row.gameId === table.gameId && active(row))
      ?? findUniqueProfileReference(state.interests, state.profiles, profile, active);
    const fallback = state.interests.filter((row) => row.gameId === table.gameId && active(row) && row.profileId === profile.id);
    if (!selected && fallback.length > 1) return unavailable();
    observed = selected ?? fallback[0];
  } else {
    const relationship = findUniqueProfileReference(state.interests, state.profiles, profile,
      (row) => !['Declined', 'No-Show', 'Left Before Seated', 'Removed'].includes(row.status));
    if (relationship?.gameId === table.gameId) observed = relationship;
  }
  const time = input.initialTimeMinutes === 0 ? undefined : input.initialTimeMinutes;
  const buyIn = input.initialBuyIn === 0 ? undefined : input.initialBuyIn;
  if (time !== undefined && !(table.timeFeeBased || table.collectionMode === 'Time')) return unavailable();
  return { ...base(accountKey, operationId), type: 'player.seat', source: 'profile-seat-picker', tableId: table.id, profileId: profile.id,
    ...(input.requestedSeatNumber === undefined ? {} : { requestedSeatNumber: input.requestedSeatNumber }),
    ...(time === undefined ? {} : { initialTimeMinutes: time }), ...(buyIn === undefined ? {} : { initialBuyIn: buyIn }),
    precondition: { tableGameId: table.gameId, hadActiveInterest, interest: observed ? { id: observed.id,
      ...(Object.hasOwn(observed, 'profileId') ? { profileId: observed.profileId } : {}), gameId: observed.gameId,
      status: observed.status === 'Interested' || observed.status === 'Confirmed Coming' || observed.status === 'Arrived' || observed.status === 'Seated'
        ? observed.status : unavailable(), timestamp: observed.timestamp } : null,
      ...(time === undefined ? {} : { initialTimePrice: { timeCollection: true, hourlyFee: basis.hourlyFee } }) } };
}
export function buildTimePurchaseIntent(basis: RecordingCanonicalBasis, input: PurchaseTimeInput, accountKey: string, operationId: string): SessionTimePurchaseCommand {
  const session = single(basis.entities.playerSessions, input.playerSessionId);
  const tables = basis.entities.sessions.filter((row) => row.id === session.tableId);
  if (tables.length > 1) return unavailable();
  return { ...base(accountKey, operationId), type: 'session.time.purchase', playerSessionId: session.id, minutes: input.minutes,
    precondition: { session: binding(session), timer: {
      ...(Object.hasOwn(session, 'timePurchasedMinutes') ? { timePurchasedMinutes: session.timePurchasedMinutes } : {}),
      ...(Object.hasOwn(session, 'timeRemainingMinutes') ? { timeRemainingMinutes: session.timeRemainingMinutes } : {}),
      ...(Object.hasOwn(session, 'lastTimeTickAt') ? { lastTimeTickAt: session.lastTimeTickAt } : {}),
      ...(Object.hasOwn(session, 'timeFeeEnabled') ? { timeFeeEnabled: session.timeFeeEnabled } : {}),
      ...(Object.hasOwn(session, 'timeCreditAppliedMinutes') ? { timeCreditAppliedMinutes: session.timeCreditAppliedMinutes } : {}) },
    price: { hourlyFee: basis.hourlyFee, timeCollection: Boolean(tables[0]?.timeFeeBased || tables[0]?.collectionMode === 'Time') } } };
}
export function buildBuyInIntent(basis: RecordingCanonicalBasis, input: RecordBuyInInput, accountKey: string, operationId: string): SessionBuyInCommand {
  const session = single(basis.entities.playerSessions, input.playerSessionId);
  return { ...base(accountKey, operationId), type: 'session.buyIn', playerSessionId: session.id,
    amount: input.amount, note: input.note, precondition: { session: binding(session) } };
}
