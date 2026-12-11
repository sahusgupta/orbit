const { getAccountKeyFromAccess, isRecord, sanitizeAccountKey } = require('./runtimeUtils.cjs');
const { recordingTypes, validRecordingCommand, validRecordingDelta } = require('./recordingCommandProtocol.cjs');
const { movementTypes, validMovementCommand, validMovementDelta, validMovementNoop } = require('./sessionMovementCommandProtocol.cjs');

const commandProtocol = 'management-commands-v1';
const legacyCommandTypes = Object.freeze(['waitlist.arrive', 'profile.checkIn']);
const commandTypes = Object.freeze([...legacyCommandTypes, ...recordingTypes, ...movementTypes]);
const commandLimits = Object.freeze({
  maximumCommandBytes: 16_384, maximumEventBytes: 8_192,
  maximumPageBytes: 262_144, maximumPageEvents: 50, maximumCursorLag: 500
});
const identifier = (value) => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const timestamp = (value) => typeof value === 'string' && value.length >= 10 && value.length <= 40 && Number.isFinite(Date.parse(value));
const revision = (value) => Number.isSafeInteger(value) && value >= 0;
const bytes = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8');
const exactKeys = (value, required, optional = []) => isRecord(value)
  && required.every((key) => Object.hasOwn(value, key))
  && Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
const failure = (code, error, httpStatus = 400, extra = {}) => ({ ok: false, code, error, httpStatus, ...extra });

function normalizeSupportedTypes(value = legacyCommandTypes) {
  if (!Array.isArray(value) || value.length < 1 || value.length > commandTypes.length
    || Object.keys(value).some((key) => !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length)
    || Array.from(value).some((type) => !commandTypes.includes(type))) return null;
  return commandTypes.filter((type) => value.includes(type));
}

function supportedCommands(value, requestedTypes = legacyCommandTypes) {
  return value?.protocol === commandProtocol && typeof value.enabled === 'boolean'
    && Object.entries(commandLimits).every(([key, limit]) => value[key] === limit)
    && (value.types === undefined || (isRecord(value.types) && Object.keys(value.types).length > 0
      && Object.keys(value.types).every((type) => requestedTypes.includes(type))
      && Object.entries(value.types).every(([type, descriptor]) => exactKeys(descriptor, ['enabled', 'onlineOnly'])
        && typeof descriptor.enabled === 'boolean' && descriptor.onlineOnly === (type !== 'waitlist.arrive')
        && (!descriptor.enabled || value.enabled))
      && (!value.types['waitlist.arrive'] || value.types['waitlist.arrive'].enabled === value.enabled)));
}

function commandInput(command, accountKey) {
  if (!isRecord(command) || command.protocol !== commandProtocol || command.accountKey !== accountKey
    || !identifier(command.operationId) || !isRecord(command.precondition) || bytes(command) > commandLimits.maximumCommandBytes) return false;
  if (typeof command.type === 'string' && recordingTypes.includes(command.type)) return validRecordingCommand(command);
  if (typeof command.type === 'string' && movementTypes.includes(command.type)) return validMovementCommand(command);
  if (command.type === 'profile.checkIn') {
    if (!exactKeys(command, ['protocol', 'accountKey', 'operationId', 'type', 'profileId', 'precondition'])
      || !identifier(command.profileId) || !exactKeys(command.precondition, ['activeSessionId', 'activeInterest'])
      || command.precondition.activeSessionId !== null) return false;
    const interest = command.precondition.activeInterest;
    return interest === null || (isRecord(interest) && exactKeys(interest, ['id', 'gameId', 'status', 'timestamp'])
      && identifier(interest.id) && identifier(interest.gameId)
      && typeof interest.status === 'string' && ['Interested', 'Confirmed Coming', 'Arrived', 'Seated'].includes(interest.status) && timestamp(interest.timestamp));
  }
  if (!exactKeys(command, ['protocol', 'accountKey', 'operationId', 'type', 'interestId', 'precondition'])
    || command.type !== 'waitlist.arrive' || !identifier(command.interestId)
    || !exactKeys(command.precondition, ['status', 'gameId', 'timestamp'], ['profileId'])
    || typeof command.precondition.status !== 'string' || !['Interested', 'Confirmed Coming', 'Arrived'].includes(command.precondition.status)
    || !identifier(command.precondition.gameId) || !timestamp(command.precondition.timestamp)
    || (command.precondition.profileId !== undefined && !identifier(command.precondition.profileId))) return false;
  return true;
}

function boundContext(payload, requireCommand = false) {
  if (!isRecord(payload) || !isRecord(payload.access) || bytes(payload) > 32_768) {
    return failure('COMMAND_IPC_INVALID', 'The management command request is invalid or exceeds its local byte budget.');
  }
  const accountKey = getAccountKeyFromAccess(payload.access);
  const authKey = typeof payload.access.authorizationCode === 'string' ? payload.access.authorizationCode.trim() : '';
  if (!accountKey || sanitizeAccountKey(accountKey) !== accountKey || !authKey) {
    return failure('COMMAND_AUTH_REQUIRED', 'Sign in with the current venue key before sending retained commands.', 401);
  }
  if (requireCommand && !commandInput(payload.command, accountKey)) {
    return failure('COMMAND_INPUT_INVALID', 'The bounded management command must match the authenticated venue and its supported entity precondition.');
  }
  return { accountKey, authKey };
}

function validDelta(delta, command) {
  if (movementTypes.includes(delta?.type)) return validMovementDelta(delta, command);
  if (recordingTypes.includes(delta?.type)) return validRecordingDelta(delta, command);
  if (delta?.type === 'profile.checkIn') return validProfileCheckInDelta(delta, command);
  return exactKeys(delta, ['type', 'interestId', 'gameId', 'status', 'arrivedAt', 'timestamp', 'manualEdits'], ['profileId'])
    && delta.type === 'waitlist.arrive' && identifier(delta.interestId) && identifier(delta.gameId)
    && (delta.profileId === undefined || identifier(delta.profileId)) && delta.status === 'Arrived'
    && timestamp(delta.arrivedAt) && timestamp(delta.timestamp)
    && exactKeys(delta.manualEdits, ['status']) && timestamp(delta.manualEdits.status)
    && (!command || (command.type === 'waitlist.arrive' && delta.interestId === command.interestId && delta.gameId === command.precondition.gameId
      && delta.profileId === command.precondition.profileId));
}

function validProfileCheckInDelta(delta, command) {
  if (!exactKeys(delta, ['type', 'profileId', 'interest', 'ledgerEntry']) || !identifier(delta.profileId)
    || (command && (command.type !== 'profile.checkIn' || command.profileId !== delta.profileId))
    || !exactKeys(delta.interest, ['mode', 'record']) || bytes(delta) > commandLimits.maximumEventBytes) return false;
  const { mode, record } = delta.interest;
  const created = mode === 'created';
  if (created ? !exactKeys(record, ['id', 'profileId', 'playerName', 'gameId', 'status', 'timestamp', 'interestedAt', 'arrivedAt', 'notes'])
    : mode !== 'updated' || !exactKeys(record, ['id', 'profileId', 'gameId', 'status', 'timestamp'], ['interestedAt', 'arrivedAt', 'notes'])) return false;
  if (!identifier(record.id) || record.profileId !== delta.profileId || !identifier(record.gameId)
    || record.status !== 'Arrived' || !timestamp(record.timestamp)
    || (record.interestedAt !== undefined && !timestamp(record.interestedAt))
    || (record.arrivedAt !== undefined && !timestamp(record.arrivedAt))
    || (record.notes !== undefined && record.notes !== 'Checked in at club entry')
    || (created && (typeof record.playerName !== 'string' || record.notes !== 'Checked in at club entry'
      || !timestamp(record.interestedAt) || !timestamp(record.arrivedAt)))) return false;
  if (command) {
    const expected = command.precondition.activeInterest;
    if (created ? expected !== null : !expected || expected.id !== record.id || expected.gameId !== record.gameId) return false;
  }
  const ledger = delta.ledgerEntry;
  return exactKeys(ledger, ['id', 'type', 'profileId', 'playerName', 'gameId', 'timestamp', 'note'])
    && identifier(ledger.id) && ledger.type === 'Check-In' && ledger.profileId === delta.profileId
    && typeof ledger.playerName === 'string' && ledger.gameId === record.gameId && ledger.timestamp === record.timestamp
    && ledger.note === 'Checked in at club entry';
}

function validPublication(value) {
  return value === undefined || (isRecord(value) && typeof value.status === 'string' && ['not-queued', 'pending', 'publishing', 'failed', 'published',
    'cancelled', 'compensating', 'compensation-pending'].includes(value.status));
}

function boundAcknowledgement(result, accountKey, operationId, command) {
  if (!result?.ok) return result || failure('COMMAND_TRANSPORT_UNCONFIRMED', 'The server response was not confirmed. Retain this operation and retry its original ID.', 0);
  if (result.ok !== true || !exactKeys(result, ['ok', 'protocol', 'accountKey', 'operationId', 'status', 'revision', 'duplicate'],
    ['code', 'delta', 'publication', 'noop']) || result.protocol !== commandProtocol || result.accountKey !== accountKey
    || result.operationId !== operationId || !revision(result.revision) || typeof result.duplicate !== 'boolean'
    || (result.noop !== undefined && typeof result.noop !== 'boolean') || !validPublication(result.publication)) {
    return failure('COMMAND_ACK_INVALID', 'The command acknowledgement did not match this venue and operation. Retain it for reconciliation.', 409);
  }
  if (result.status === 'committed') {
    const deltaValid = result.noop === true ? result.delta === undefined : validDelta(result.delta, command);
    const recording = recordingTypes.includes(command?.type) || recordingTypes.includes(result.delta?.type);
    const movement = movementTypes.includes(command?.type) || movementTypes.includes(result.delta?.type);
    const event = { revision: Number.MAX_SAFE_INTEGER, kind: result.delta?.type, operationId,
      delta: result.delta, createdAt: '9999-12-31T23:59:59.999Z' };
    if (result.revision < 1 || result.code !== undefined || !deltaValid || (recording && result.noop === true)
      || (movement && result.noop !== undefined && (result.noop !== true || !validMovementNoop(command)))
      || ((recording || movement) && (bytes(result) > commandLimits.maximumCommandBytes
        || (result.noop !== true && bytes(event) > commandLimits.maximumEventBytes)))) {
      return failure('COMMAND_ACK_INVALID', 'The committed command delta did not match its original operation. Retain it for reconciliation.', 409);
    }
  } else if (result.status === 'conflict') {
    if (result.noop !== undefined || result.delta !== undefined || !['COMMAND_ENTITY_CONFLICT', 'COMMAND_ENTITY_MISSING', 'COMMAND_PRIVACY_BLOCKED'].includes(result.code)) {
      return failure('COMMAND_ACK_INVALID', 'The command conflict acknowledgement is invalid. Retain it for reconciliation.', 409);
    }
  } else if (result.status === 'cancelled') {
    if (result.noop !== undefined || result.delta !== undefined || result.code !== 'COMMAND_CANCELLED') return failure('COMMAND_ACK_INVALID', 'The command cancellation acknowledgement is invalid. Retain it for reconciliation.', 409);
  } else return failure('COMMAND_ACK_INVALID', 'The command acknowledgement has an unsupported status. Retain it for reconciliation.', 409);
  return result;
}

function boundChanges(result, accountKey, afterRevision, limit, supportedTypes) {
  if (!result?.ok) return result || failure('COMMAND_TRANSPORT_UNCONFIRMED', 'The change feed is unavailable. Retain its cursor and retry.', 0);
  const invalid = () => failure('COMMAND_CHANGE_FEED_INVALID', 'The change feed contains a gap or invalid event. Recover a canonical checkpoint before reconciling retained commands.', 409, { checkpointRequired: true });
  if (result.ok !== true || !exactKeys(result, ['ok', 'protocol', 'accountKey', 'afterRevision', 'currentRevision', 'nextRevision', 'hasMore', 'events'], ['publication'])
    || result.protocol !== 'management-changes-v1' || result.accountKey !== accountKey || result.afterRevision !== afterRevision
    || !revision(result.currentRevision) || !revision(result.nextRevision) || result.currentRevision < afterRevision
    || typeof result.hasMore !== 'boolean' || !Array.isArray(result.events) || result.events.length > limit
    || bytes(result) > commandLimits.maximumPageBytes) return invalid();
  if (result.publication !== undefined && (!exactKeys(result.publication, ['status', 'observedRevision'])
    || !['failed', 'pending', 'published', 'unknown'].includes(result.publication.status)
    || !revision(result.publication.observedRevision))) return invalid();
  let expectedRevision = afterRevision + 1;
  for (const event of result.events) {
    if (!isRecord(event) || event.revision !== expectedRevision || !revision(event.revision)
      || bytes(event) > commandLimits.maximumEventBytes || (event.createdAt !== undefined && !timestamp(event.createdAt))) return invalid();
    if (supportedTypes.includes(event.kind)) {
      if (!exactKeys(event, ['revision', 'kind', 'operationId', 'delta'], ['createdAt']) || !identifier(event.operationId)
        || !isRecord(event.delta) || event.delta.type !== event.kind || !validDelta(event.delta)) return invalid();
    } else if (event.kind !== 'checkpoint-required' || !exactKeys(event, ['revision', 'kind'], ['createdAt'])) return invalid();
    expectedRevision += 1;
  }
  const nextRevision = expectedRevision - 1;
  if (result.nextRevision !== nextRevision || nextRevision > result.currentRevision
    || result.hasMore !== (nextRevision < result.currentRevision) || (!result.events.length && result.hasMore)) return invalid();
  // Publication is a separately observed aggregate. An older observation cannot
  // confirm player visibility for the newer page, but its events remain valid.
  if (result.publication && result.publication.observedRevision < result.currentRevision) {
    return { ...result, publication: { ...result.publication, status: 'unknown' } };
  }
  return result;
}

// The renderer owns the one durable command journal and optimistic projection.
// This boundary validates and transports bounded commands; it never rewrites a
// venue, stores a competing queue, chooses a new ID, or retries a business action.
function createManagementCommandTransport(dependencies) {
  const request = dependencies.request;
  /** @param {string} authKey @param {number} [maximumResponseBytes] */
  const options = (authKey, maximumResponseBytes = commandLimits.maximumCommandBytes) => ({
    authKey, returnFailurePayload: true, timeoutMs: 15_000, maximumResponseBytes,
    headers: { 'x-orbit-management-protocol': commandProtocol }
  });
  return {
    async executeManagementCommand(payload) {
      const context = boundContext(payload, true);
      if ('ok' in context) return context;
      if (dependencies.hasSnapshotPending?.(context.accountKey)) return failure('SNAPSHOT_PENDING', 'A full-state save is retained or in progress. Confirm or reconcile it before sending a management command.', 409);
      const result = await request('/management/commands', { ...options(context.authKey), method: 'POST', body: payload.command });
      return boundAcknowledgement(result, context.accountKey, payload.command.operationId, payload.command);
    },
    async lookupManagementCommand(payload) {
      const context = boundContext(payload);
      if ('ok' in context) return context;
      if (!identifier(payload.operationId)) return failure('COMMAND_INPUT_INVALID', 'A stable operation ID is required to look up its receipt.');
      const result = await request(`/management/commands/${encodeURIComponent(payload.operationId)}/receipt`, options(context.authKey));
      return boundAcknowledgement(result, context.accountKey, payload.operationId);
    },
    async cancelManagementCommand(payload) {
      const context = boundContext(payload, true);
      if ('ok' in context) return context;
      const result = await request(`/management/commands/${encodeURIComponent(payload.command.operationId)}/cancel`, {
        ...options(context.authKey), method: 'POST', body: payload.command
      });
      return boundAcknowledgement(result, context.accountKey, payload.command.operationId, payload.command);
    },
    async loadManagementChanges(payload) {
      const context = boundContext(payload);
      if ('ok' in context) return context;
      const limit = payload.limit ?? commandLimits.maximumPageEvents;
      if (!revision(payload.afterRevision) || !Number.isSafeInteger(limit) || limit < 1 || limit > commandLimits.maximumPageEvents) {
        return failure('COMMAND_CURSOR_INVALID', 'A non-negative revision and a change-page limit from 1 to 50 are required.');
      }
      const supportedTypes = Object.hasOwn(payload, 'supportedTypes')
        ? Array.isArray(payload.supportedTypes) && normalizeSupportedTypes(payload.supportedTypes) : normalizeSupportedTypes();
      if (!supportedTypes) return failure('COMMAND_TYPES_INVALID', 'A bounded list of recognized command types is required.');
      const result = await request(`/management/changes?afterRevision=${payload.afterRevision}&limit=${limit}&supportedTypes=${supportedTypes.join(',')}`,
        options(context.authKey, commandLimits.maximumPageBytes));
      return boundChanges(result, context.accountKey, payload.afterRevision, limit, supportedTypes);
    }
  };
}

module.exports = { commandLimits, commandProtocol, commandTypes, legacyCommandTypes, normalizeSupportedTypes, createManagementCommandTransport, supportedCommands };
