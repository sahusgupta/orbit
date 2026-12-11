import {
  managementChangesProtocol, managementCommandProtocol, maximumManagementCommandBytes,
  type ManagementChangeEvent, type ManagementChangesPage, type ManagementCommandAcknowledgement,
  type ArrivalCommandProjection, type ManagementCommand, type ManagementCommandDelta, type ManagementCommandProjection,
  type ManagementPublicationObservation, type ProfileCheckInCommand, type ProfileCheckInDelta, type ProfileCheckInPendingProjection,
  type WaitlistArrivalCommand, type WaitlistArrivalDelta, type RecordingProjectionInput, type RecordingCommand,
  type MovementProjectionInput, isMovementCommandType, isRecordingCommandType
} from '../../../domain/managementCommands';
import { validateRecordingCommand, decodeRecordingDelta, recordingDeltaMatchesCommand, validRecordingProjection } from './recordingProtocol';
import { validateMovementCommand, decodeMovementDelta, movementDeltaMatchesCommand, validMovementProjection } from './movementProtocol';

export class ManagementCommandError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'ManagementCommandError'; }
}

export const commandRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
export const commandJsonBytes = (value: unknown) => {
  try { return new TextEncoder().encode(JSON.stringify(value)).byteLength; } catch { return Infinity; }
};
export const commandIdentifier = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
export const commandOperationId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
export const commandTimestamp = (value: unknown): value is string => typeof value === 'string' && value.length <= 40
  && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
const exactKeys = (value: Record<string, unknown>, allowed: string[]) => Object.keys(value).every((key) => allowed.includes(key));
export function decodePublicationObservation(value: unknown): ManagementPublicationObservation | null {
  if (!commandRecord(value) || !exactKeys(value, ['status', 'observedRevision'])
    || !Number.isSafeInteger(value.observedRevision) || Number(value.observedRevision) < 0) return null;
  const status = value.status;
  return status === 'failed' || status === 'pending' || status === 'published' || status === 'unknown'
    ? { status, observedRevision: Number(value.observedRevision) } : null;
}

export function validateArrivalCommand(value: unknown): value is WaitlistArrivalCommand {
  if (!commandRecord(value) || !exactKeys(value, ['protocol', 'accountKey', 'operationId', 'type', 'interestId', 'precondition'])
    || value.protocol !== managementCommandProtocol || value.type !== 'waitlist.arrive'
    || typeof value.accountKey !== 'string' || !/^[a-z0-9._-]{1,96}$/.test(value.accountKey)
    || !commandOperationId(value.operationId) || !commandIdentifier(value.interestId) || !commandRecord(value.precondition)
    || commandJsonBytes(value) > maximumManagementCommandBytes) return false;
  const precondition = value.precondition;
  return exactKeys(precondition, ['status', 'gameId', 'profileId', 'timestamp'])
    && typeof precondition.status === 'string' && ['Interested', 'Confirmed Coming', 'Arrived'].includes(precondition.status)
    && commandIdentifier(precondition.gameId) && (precondition.profileId === undefined || commandIdentifier(precondition.profileId))
    && commandTimestamp(precondition.timestamp);
}

export function validateProfileCheckInCommand(value: unknown): value is ProfileCheckInCommand {
  if (!commandRecord(value) || !exactKeys(value, ['protocol', 'accountKey', 'operationId', 'type', 'profileId', 'precondition'])
    || value.protocol !== managementCommandProtocol || value.type !== 'profile.checkIn'
    || typeof value.accountKey !== 'string' || !/^[a-z0-9._-]{1,96}$/.test(value.accountKey)
    || !commandOperationId(value.operationId) || !commandIdentifier(value.profileId) || !commandRecord(value.precondition)
    || !exactKeys(value.precondition, ['activeSessionId', 'activeInterest']) || value.precondition.activeSessionId !== null
    || commandJsonBytes(value) > maximumManagementCommandBytes) return false;
  const interest = value.precondition.activeInterest;
  return interest === null || (commandRecord(interest) && exactKeys(interest, ['id', 'gameId', 'status', 'timestamp'])
    && commandIdentifier(interest.id) && commandIdentifier(interest.gameId) && commandTimestamp(interest.timestamp)
    && typeof interest.status === 'string' && ['Interested', 'Confirmed Coming', 'Arrived', 'Seated'].includes(interest.status));
}
export const validateManagementCommand = (value: unknown): value is ManagementCommand => validateArrivalCommand(value) || validateProfileCheckInCommand(value) || validateRecordingCommand(value) || validateMovementCommand(value);

export function decodeProfileCheckInDelta(value: unknown): ProfileCheckInDelta | null {
  if (!commandRecord(value) || value.type !== 'profile.checkIn' || !commandIdentifier(value.profileId)
    || !exactKeys(value, ['type', 'profileId', 'interest', 'ledgerEntry']) || !commandRecord(value.interest)
    || !exactKeys(value.interest, ['mode', 'record']) || !commandRecord(value.interest.record) || !commandRecord(value.ledgerEntry)
    || commandJsonBytes(value) > 8192) return null;
  const record = value.interest.record; const entry = value.ledgerEntry;
  if (!commandIdentifier(record.id) || record.profileId !== value.profileId || !commandIdentifier(record.gameId)
    || record.status !== 'Arrived' || !commandTimestamp(record.timestamp)
    || !exactKeys(entry, ['id', 'type', 'profileId', 'playerName', 'gameId', 'timestamp', 'note'])
    || !commandIdentifier(entry.id) || entry.type !== 'Check-In' || entry.profileId !== value.profileId || typeof entry.playerName !== 'string'
    || entry.gameId !== record.gameId || entry.timestamp !== record.timestamp || entry.note !== 'Checked in at club entry') return null;
  const ledgerEntry: ProfileCheckInDelta['ledgerEntry'] = { id: entry.id, type: 'Check-In', profileId: value.profileId,
    playerName: entry.playerName, gameId: record.gameId, timestamp: record.timestamp, note: 'Checked in at club entry' };
  if (value.interest.mode === 'created') {
    if (!exactKeys(record, ['id', 'profileId', 'playerName', 'gameId', 'status', 'timestamp', 'interestedAt', 'arrivedAt', 'notes'])
      || typeof record.playerName !== 'string' || record.playerName !== entry.playerName || record.interestedAt !== record.timestamp
      || record.arrivedAt !== record.timestamp || record.notes !== 'Checked in at club entry') return null;
    return { type: 'profile.checkIn', profileId: value.profileId, interest: { mode: 'created', record: {
      id: record.id, profileId: value.profileId, playerName: record.playerName, gameId: record.gameId, status: 'Arrived', timestamp: record.timestamp,
      interestedAt: record.timestamp, arrivedAt: record.timestamp, notes: 'Checked in at club entry' } }, ledgerEntry };
  }
  if (value.interest.mode !== 'updated' || !exactKeys(record, ['id', 'profileId', 'gameId', 'status', 'timestamp', 'interestedAt', 'arrivedAt', 'notes'])
    || (record.interestedAt !== undefined && record.interestedAt !== record.timestamp)
    || (record.arrivedAt !== undefined && record.arrivedAt !== record.timestamp)
    || (record.notes !== undefined && record.notes !== 'Checked in at club entry')) return null;
  return { type: 'profile.checkIn', profileId: value.profileId, interest: { mode: 'updated', record: {
    id: record.id, profileId: value.profileId, gameId: record.gameId, status: 'Arrived', timestamp: record.timestamp,
    ...(record.interestedAt === undefined ? {} : { interestedAt: record.timestamp }),
    ...(record.arrivedAt === undefined ? {} : { arrivedAt: record.timestamp }),
    ...(record.notes === undefined ? {} : { notes: 'Checked in at club entry' }) } }, ledgerEntry };
}
export const decodeManagementCommandDelta = (value: unknown): ManagementCommandDelta | null => decodeArrivalDelta(value) ?? decodeProfileCheckInDelta(value) ?? decodeRecordingDelta(value) ?? decodeMovementDelta(value);

export function decodeArrivalDelta(value: unknown): WaitlistArrivalDelta | null {
  if (!commandRecord(value) || value.type !== 'waitlist.arrive' || value.status !== 'Arrived'
    || !commandIdentifier(value.interestId) || !commandIdentifier(value.gameId)
    || (value.profileId !== undefined && !commandIdentifier(value.profileId))
    || !commandTimestamp(value.arrivedAt) || !commandTimestamp(value.timestamp)
    || !commandRecord(value.manualEdits) || !commandTimestamp(value.manualEdits.status)
    || !exactKeys(value, ['type', 'interestId', 'gameId', 'profileId', 'status', 'arrivedAt', 'timestamp', 'manualEdits'])
    || !exactKeys(value.manualEdits, ['status']) || commandJsonBytes(value) > 8192) return null;
  return { type: 'waitlist.arrive', interestId: value.interestId, gameId: value.gameId,
    ...(value.profileId === undefined ? {} : { profileId: value.profileId }), status: 'Arrived',
    arrivedAt: value.arrivedAt, timestamp: value.timestamp, manualEdits: { status: value.manualEdits.status } };
}

export function validArrivalProjection(value: unknown): value is Omit<ArrivalCommandProjection, 'order'> & { order?: number } {
  if (!commandRecord(value) || !commandOperationId(value.operationId) || !commandIdentifier(value.interestId)
    || !commandRecord(value.before) || !decodeArrivalDelta(value.delta) || commandJsonBytes(value) > 8192) return false;
  const before = value.before;
  return exactKeys(value, ['operationId', 'interestId', 'before', 'delta', 'order'])
    && exactKeys(before, ['status', 'timestamp', 'arrivedAt', 'manualStatus'])
    && typeof before.status === 'string' && ['Interested', 'Confirmed Coming', 'Arrived'].includes(before.status) && commandTimestamp(before.timestamp)
    && (before.arrivedAt === undefined || commandTimestamp(before.arrivedAt)) && (before.manualStatus === undefined || commandTimestamp(before.manualStatus));
}

export function validProfileCheckInProjection(value: unknown): value is Omit<ProfileCheckInPendingProjection, 'order'> & { order?: number } {
  return commandRecord(value) && exactKeys(value, ['operationId', 'type', 'profileId', 'order'])
    && value.type === 'profile.checkIn' && commandOperationId(value.operationId) && commandIdentifier(value.profileId)
    && (value.order === undefined || (Number.isSafeInteger(value.order) && Number(value.order) >= 0));
}
export type ManagementCommandProjectionInput = Omit<ArrivalCommandProjection, 'order'> | Omit<ProfileCheckInPendingProjection, 'order'> | RecordingProjectionInput | MovementProjectionInput;
export const validManagementCommandProjection = (value: unknown): value is ManagementCommandProjectionInput & { order?: number } =>
  validArrivalProjection(value) || validProfileCheckInProjection(value) || validRecordingProjection(value) || validMovementProjection(value);
export const isArrivalProjection = (value: ManagementCommandProjection): value is ArrivalCommandProjection => 'delta' in value;
export function projectionMatchesCommand(command: ManagementCommand, projection: ManagementCommandProjectionInput) {
  if (projection.operationId !== command.operationId) return false;
  if (command.type === 'player.seat') return 'type' in projection && projection.type === command.type
    && 'tableId' in projection && projection.tableId === command.tableId && projection.profileId === command.profileId;
  if (command.type === 'session.time.purchase' || command.type === 'session.buyIn' || command.type === 'session.move' || command.type === 'session.seat.correct') return 'type' in projection && projection.type === command.type
    && 'playerSessionId' in projection && projection.playerSessionId === command.playerSessionId;
  if (command.type === 'profile.checkIn') return 'type' in projection && projection.type === 'profile.checkIn' && projection.profileId === command.profileId;
  return 'delta' in projection && projection.interestId === command.interestId
    && projection.before.status === command.precondition.status && projection.before.timestamp === command.precondition.timestamp
    && projection.delta.interestId === command.interestId && projection.delta.gameId === command.precondition.gameId
    && projection.delta.profileId === command.precondition.profileId;
}
export function deltaMatchesCommand(delta: ManagementCommandDelta, command: ManagementCommand) {
  if (command.type === 'session.move' || command.type === 'session.seat.correct') {
    return (delta.type === 'session.move' || delta.type === 'session.seat.correct') && movementDeltaMatchesCommand(delta, command);
  }
  if (command.type === 'waitlist.arrive') return delta.type === command.type && delta.interestId === command.interestId
    && delta.gameId === command.precondition.gameId && delta.profileId === command.precondition.profileId;
  if (command.type === 'player.seat' || command.type === 'session.time.purchase' || command.type === 'session.buyIn') {
    return (delta.type === 'player.seat' || delta.type === 'session.time.purchase' || delta.type === 'session.buyIn') && recordingDeltaMatchesCommand(delta, command);
  }
  if (delta.type !== command.type || delta.profileId !== command.profileId) return false;
  const interest = command.precondition.activeInterest;
  return delta.interest.mode === 'created' ? interest === null : interest !== null
    && delta.interest.record.id === interest.id && delta.interest.record.gameId === interest.gameId;
}
export function commandsOverlap(left: ManagementCommand, right: ManagementCommand) {
  if (left.type === 'session.move' || left.type === 'session.seat.correct' || right.type === 'session.move' || right.type === 'session.seat.correct') {
    if ('playerSessionId' in left && 'playerSessionId' in right && left.playerSessionId === right.playerSessionId) return true;
    const profile = (command: ManagementCommand) => 'playerSessionId' in command ? command.precondition.session.profileId
      : command.type === 'waitlist.arrive' ? command.precondition.profileId : command.profileId;
    return Boolean(profile(left) && profile(left) === profile(right));
  }
  if (left.type === 'session.buyIn' || right.type === 'session.buyIn') return false;
  if (left.type === 'session.time.purchase' || right.type === 'session.time.purchase') return left.type === 'session.time.purchase'
    && right.type === 'session.time.purchase' && left.playerSessionId === right.playerSessionId;
  if (left.type === 'player.seat' || right.type === 'player.seat') {
    const profile = (command: WaitlistArrivalCommand | ProfileCheckInCommand | Extract<RecordingCommand, { type: 'player.seat' }>) =>
      command.type === 'waitlist.arrive' ? command.precondition.profileId : command.profileId;
    const interest = (command: WaitlistArrivalCommand | ProfileCheckInCommand | Extract<RecordingCommand, { type: 'player.seat' }>) =>
      command.type === 'waitlist.arrive' ? command.interestId : command.type === 'player.seat' ? command.precondition.interest?.id : command.precondition.activeInterest?.id;
    return Boolean(profile(left) && profile(left) === profile(right)) || Boolean(interest(left) && interest(left) === interest(right));
  }
  if (left.type === 'waitlist.arrive' && right.type === 'waitlist.arrive') return left.interestId === right.interestId;
  if (left.type === 'profile.checkIn' && right.type === 'profile.checkIn') return left.profileId === right.profileId
    || (left.precondition.activeInterest !== null && right.precondition.activeInterest !== null
      && left.precondition.activeInterest.id === right.precondition.activeInterest.id);
  if (left.type === 'profile.checkIn' && right.type === 'waitlist.arrive') return left.profileId === right.precondition.profileId
    || left.precondition.activeInterest?.id === right.interestId;
  if (left.type === 'waitlist.arrive' && right.type === 'profile.checkIn') return right.profileId === left.precondition.profileId
    || right.precondition.activeInterest?.id === left.interestId;
  return false;
}
export const commandsShareSeatTable = (left: ManagementCommand, right: ManagementCommand) => {
  const tables = (command: ManagementCommand): string[] => command.type === 'player.seat' ? [command.tableId]
    : command.type === 'session.move' ? [command.precondition.session.tableId, command.targetTableId]
      : command.type === 'session.seat.correct' ? [command.precondition.session.tableId] : [];
  const other = tables(right); return tables(left).some(id => other.includes(id));
};
export function sameCommandTarget(left: ManagementCommand, right: ManagementCommand) {
  if (left.type === 'waitlist.arrive') return right.type === left.type && left.interestId === right.interestId;
  if (left.type === 'profile.checkIn') return right.type === left.type && left.profileId === right.profileId;
  if (left.type === 'player.seat') return right.type === left.type && left.profileId === right.profileId && left.tableId === right.tableId;
  if (left.type === 'session.move') return right.type === left.type && left.playerSessionId === right.playerSessionId && left.targetTableId === right.targetTableId;
  return right.type === left.type && left.playerSessionId === right.playerSessionId;
}
export function managementEventFromDelta(revision: number, operationId: string, delta: ManagementCommandDelta): ManagementChangeEvent {
  switch (delta.type) {
    case 'waitlist.arrive': return { revision, operationId, kind: delta.type, delta };
    case 'profile.checkIn': return { revision, operationId, kind: delta.type, delta };
    case 'player.seat': return { revision, operationId, kind: delta.type, delta };
    case 'session.time.purchase': return { revision, operationId, kind: delta.type, delta };
    case 'session.buyIn': return { revision, operationId, kind: delta.type, delta };
    case 'session.move': return { revision, operationId, kind: delta.type, delta };
    case 'session.seat.correct': return { revision, operationId, kind: delta.type, delta };
  }
}

export function decodeCommandAcknowledgement(value: unknown, command: ManagementCommand): ManagementCommandAcknowledgement | null {
  if (!commandRecord(value) || value.ok !== true || value.protocol !== managementCommandProtocol
    || value.accountKey !== command.accountKey || value.operationId !== command.operationId
    || !['committed', 'conflict', 'cancelled'].includes(String(value.status))
    || !Number.isSafeInteger(value.revision) || Number(value.revision) < 0 || typeof value.duplicate !== 'boolean'
    || !exactKeys(value, ['ok', 'protocol', 'accountKey', 'operationId', 'status', 'revision', 'duplicate', 'code', 'delta', 'publication', 'noop'])
    || (value.noop !== undefined && typeof value.noop !== 'boolean') || commandJsonBytes(value) > 16_384) return null;
  const delta = value.delta === undefined ? null : decodeManagementCommandDelta(value.delta);
  if ((value.status === 'committed' && ((!delta && value.noop !== true) || Number(value.revision) < 1 || value.code !== undefined))
    || (value.noop === true && value.delta !== undefined)
    || (value.delta !== undefined && !delta)
    || (delta && !deltaMatchesCommand(delta, command))) return null;
  const status = value.status;
  if (status !== 'committed' && status !== 'conflict' && status !== 'cancelled') return null;
  if (status === 'committed' && isRecordingCommandType(command.type) && (value.noop !== undefined || !delta)) return null;
  if (status === 'committed' && command.type === 'session.seat.correct' && (value.noop !== undefined || !delta)) return null;
  if (status === 'committed' && command.type === 'session.move' && value.noop === true
    && command.targetTableId !== command.precondition.session.tableId) return null;
  if ((status === 'conflict' && (value.delta !== undefined || value.noop !== undefined || typeof value.code !== 'string' || !['COMMAND_ENTITY_CONFLICT', 'COMMAND_ENTITY_MISSING', 'COMMAND_PRIVACY_BLOCKED'].includes(value.code)))
    || (status === 'cancelled' && (value.delta !== undefined || value.noop !== undefined || value.code !== 'COMMAND_CANCELLED'))) return null;
  if (value.publication !== undefined && (!commandRecord(value.publication) || typeof value.publication.status !== 'string'
    || !['not-queued', 'pending', 'publishing', 'failed', 'published', 'cancelled', 'compensating', 'compensation-pending'].includes(value.publication.status))) return null;
  const publication = commandRecord(value.publication) && typeof value.publication.status === 'string' ? { status: value.publication.status } : undefined;
  return { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey, operationId: command.operationId,
    status, revision: Number(value.revision), duplicate: value.duplicate,
    ...(typeof value.noop === 'boolean' ? { noop: value.noop } : {}), ...(delta ? { delta } : {}),
    ...(typeof value.code === 'string' && value.code.length <= 128 ? { code: value.code } : {}), ...(publication ? { publication } : {}) };
}

export function decodeChangesPage(value: unknown, accountKey: string, supportedTypes?: readonly ManagementCommand['type'][]): ManagementChangesPage | null {
  if (!commandRecord(value) || value.ok !== true || value.protocol !== managementChangesProtocol || value.accountKey !== accountKey
    || !Number.isSafeInteger(value.afterRevision) || Number(value.afterRevision) < 0 || !Number.isSafeInteger(value.currentRevision)
    || !Number.isSafeInteger(value.nextRevision) || Number(value.nextRevision) < Number(value.afterRevision)
    || Number(value.currentRevision) < Number(value.nextRevision) || typeof value.hasMore !== 'boolean'
    || !exactKeys(value, ['ok', 'protocol', 'accountKey', 'afterRevision', 'currentRevision', 'nextRevision', 'hasMore', 'events', 'publication'])
    || !Array.isArray(value.events) || value.events.length > 50 || commandJsonBytes(value) > 262_144) return null;
  const publication = value.publication === undefined ? null : decodePublicationObservation(value.publication);
  if (value.publication !== undefined && !publication) return null;
  const events: ManagementChangeEvent[] = [];
  for (const event of value.events) {
    if (!commandRecord(event) || !Number.isSafeInteger(event.revision) || Number(event.revision) < 1 || commandJsonBytes(event) > 8192
      || (event.createdAt !== undefined && !commandTimestamp(event.createdAt))) return null;
    if (event.kind === 'checkpoint-required' && exactKeys(event, ['revision', 'kind', 'createdAt'])) events.push({ revision: Number(event.revision), kind: 'checkpoint-required' });
    else if (event.kind === 'waitlist.arrive' || event.kind === 'profile.checkIn' || isRecordingCommandType(event.kind) || isMovementCommandType(event.kind)) {
      if (supportedTypes && !supportedTypes.some((type) => type === event.kind)) return null;
      const delta = decodeManagementCommandDelta(event.delta);
      if (!delta || delta.type !== event.kind || !commandOperationId(event.operationId) || !exactKeys(event, ['revision', 'kind', 'operationId', 'delta', 'createdAt'])) return null;
      events.push(managementEventFromDelta(Number(event.revision), event.operationId, delta));
    } else return null;
  }
  return { ok: true, protocol: managementChangesProtocol, accountKey, afterRevision: Number(value.afterRevision),
    currentRevision: Number(value.currentRevision), nextRevision: Number(value.nextRevision), hasMore: value.hasMore, events,
    ...(publication ? { publication: publication.observedRevision < Number(value.currentRevision) ? { ...publication, status: 'unknown' } : publication } : {}) };
}
