const crypto = require('crypto');
const { managementProtocol, managementLimits, profileCheckInEnabled } = require('./db/managementProtocol');
const { sanitizeAccountKey, getAccountKeyFromState } = require('./orbitCore');
const { playerDeletionMarkerPath } = require('./playerDeletionGuard');
const { failManagementCommand: fail, managementResult: base, runManagementCommand, cancelParsedCommand } = require('./managementCommandRuntime');

// Per-type admission is off by default and online-only, independently of arrival.
const profileCheckInDescriptor = Object.freeze({ type: 'profile.checkIn', protocol: managementProtocol, enabled: false, onlineOnly: true });

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, required, optional = []) => object(value) && required.every((key) => Object.hasOwn(value, key))
  && Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
const validId = (value) => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const validTimestamp = (value) => typeof value === 'string' && value.length >= 10 && value.length <= 40 && Number.isFinite(Date.parse(value));
const activeStatuses = ['Interested', 'Confirmed Coming', 'Arrived', 'Seated'];
let shared;
const helpers = () => shared ||= Promise.all([import('./shared/managementClubEntry.mjs'), import('./shared/managementProfileRelationships.mjs')]);

function parseProfileCheckIn(input, accountKey) {
  if (Buffer.byteLength(JSON.stringify(input ?? null), 'utf8') > managementLimits.maximumCommandBytes) fail(413, 'MANAGEMENT_COMMAND_LIMIT', 'The command exceeds its complete envelope byte budget.');
  if (!exact(input, ['protocol', 'accountKey', 'operationId', 'type', 'profileId', 'precondition'])
    || input.protocol !== managementProtocol || input.type !== 'profile.checkIn' || !validId(input.operationId) || !validId(input.profileId)
    || !exact(input.precondition, ['activeSessionId', 'activeInterest']) || input.precondition.activeSessionId !== null) {
    fail(400, 'MANAGEMENT_COMMAND_INVALID', 'A valid bounded profile check-in is required.');
  }
  const interest = input.precondition.activeInterest;
  if (interest !== null && (!exact(interest, ['id', 'gameId', 'status', 'timestamp']) || !validId(interest.id) || !validId(interest.gameId)
    || !activeStatuses.includes(interest.status) || !validTimestamp(interest.timestamp))) fail(400, 'MANAGEMENT_COMMAND_INVALID', 'A valid canonical interest precondition is required.');
  if (!accountKey || accountKey !== sanitizeAccountKey(accountKey) || input.accountKey !== accountKey) fail(403, 'MANAGEMENT_COMMAND_TENANT', 'Authenticated tenant does not match this command.');
  return { protocol: managementProtocol, accountKey, operationId: input.operationId, type: 'profile.checkIn', profileId: input.profileId,
    precondition: { activeSessionId: null, activeInterest: interest === null ? null
      : { id: interest.id, gameId: interest.gameId, status: interest.status, timestamp: interest.timestamp } } };
}

function checkInDelta(command, before, after, ledgerEntry) {
  const required = before ? ['id', 'profileId', 'gameId', 'status', 'timestamp']
    : ['id', 'profileId', 'playerName', 'gameId', 'status', 'timestamp', 'interestedAt', 'arrivedAt', 'notes'];
  if (!after || required.some((key) => typeof after[key] !== 'string') || after.profileId !== command.profileId
    || after.status !== 'Arrived' || !validId(after.id) || !validId(after.gameId)
    || !validTimestamp(after.timestamp)) {
    fail(409, 'COMMAND_CHECKPOINT_REQUIRED', 'The canonical check-in requires checkpoint reconciliation.', { checkpointRequired: true });
  }
  const record = {};
  for (const key of required) record[key] = after[key];
  for (const key of ['interestedAt', 'arrivedAt']) {
    if (before && after[key] === before[key]) continue;
    if (!validTimestamp(after[key])) fail(409, 'COMMAND_CHECKPOINT_REQUIRED', 'The canonical check-in date requires reconciliation.', { checkpointRequired: true });
    record[key] = after[key];
  }
  if (before && after.notes !== before.notes) record.notes = after.notes;
  if (record.notes !== undefined && record.notes !== 'Checked in at club entry') {
    fail(409, 'COMMAND_CHECKPOINT_REQUIRED', 'The canonical check-in note requires reconciliation.', { checkpointRequired: true });
  }
  const delta = { type: 'profile.checkIn', profileId: command.profileId,
    interest: { mode: before ? 'updated' : 'created', record }, ledgerEntry };
  // Reserve metadata room so the authoritative event is <=8 KiB, not just delta.
  if (Buffer.byteLength(JSON.stringify({ revision: Number.MAX_SAFE_INTEGER, kind: command.type, operationId: command.operationId,
    delta, createdAt: '9999-12-31T23:59:59.999Z' }), 'utf8') > managementLimits.maximumEventBytes) {
    fail(413, 'MANAGEMENT_EVENT_LIMIT', 'This check-in metadata exceeds the bounded command result budget.');
  }
  return delta;
}

async function executeProfileCheckIn(input, accountKey, options = {}) {
  const command = parseProfileCheckIn(input, accountKey);
  return runManagementCommand(command, {
    isEnabled: () => profileCheckInEnabled(accountKey),
    disabledCode: 'MANAGEMENT_COMMAND_TYPE_DISABLED',
    disabledMessage: 'This command type requires a compatible online client and server.',
    storageMessage: 'The canonical storage budget requires recovery before check-in can commit.',
    contentionMessage: 'The venue changed repeatedly; retry the original check-in.',
    allocationMessage: 'Authoritative recovery is busy; retry the original check-in.',
    loadTransition: async (scope) => {
      const [club, relationships] = await helpers();
      return async ({ currentState, transaction, currentRevision, nextRevision }) => {
        const conflict = (code) => ({ terminalResult: { ...base(command, currentRevision, 'conflict'), code } });
        if (!currentState) return conflict('COMMAND_ENTITY_MISSING');
        if (getAccountKeyFromState(currentState) !== accountKey) fail(403, 'MANAGEMENT_COMMAND_TENANT', 'The authoritative checkpoint tenant binding requires recovery.');
        const profiles = Array.isArray(currentState.profiles) ? currentState.profiles.filter((item) => item?.id === command.profileId) : [];
        if (profiles.length !== 1) return conflict(profiles.length ? 'COMMAND_ENTITY_CONFLICT' : 'COMMAND_ENTITY_MISSING');
        const profile = profiles[0];
        if (typeof profile.name !== 'string' || !Array.isArray(profile.preferredGameIds)
          || !Array.isArray(currentState.interests) || !Array.isArray(currentState.playerLedger)) {
          fail(409, 'COMMAND_CHECKPOINT_REQUIRED', 'The canonical profile requires checkpoint reconciliation.', { checkpointRequired: true });
        }
        for (const playerId of [...new Set([profile.id, profile.orbitPlayerId].filter((value) => typeof value === 'string' && value && !value.includes('/')))]) {
          if (await transaction.getDocument(playerDeletionMarkerPath(playerId))) return conflict('COMMAND_PRIVACY_BLOCKED');
        }
        if (club.isProfileCheckedIntoClub(currentState, profile)) return { terminalResult: { ...base(command, currentRevision, 'committed'), noop: true } };
        const existing = relationships.findUniqueProfileReference(currentState.interests, currentState.profiles, profile,
          (interest) => !club.inactiveInterestStatuses.includes(interest.status));
        const expected = command.precondition.activeInterest;
        if (expected === null ? Boolean(existing) : !existing || existing.id !== expected.id || existing.gameId !== expected.gameId
          || existing.status !== expected.status || existing.timestamp !== expected.timestamp) return conflict('COMMAND_ENTITY_CONFLICT');
        if (existing && currentState.interests.filter((interest) => interest.id === existing.id).length !== 1) return conflict('COMMAND_ENTITY_CONFLICT');
        const nowIso = new Date((options.nowMs || Date.now)()).toISOString();
        let generated = 0;
        const createId = options.createId || (() => `checkin-${crypto.createHash('sha256').update(`${scope}:${++generated}`).digest('hex')}`);
        const transition = club.checkProfileIntoClubRecords(currentState, profile, { nowIso: () => nowIso, createId });
        const after = existing ? transition.state.interests.find((item) => item.id === existing.id) : transition.state.interests[0];
        const ledgerEntry = transition.state.playerLedger[0];
        if (!validId(ledgerEntry.id) || currentState.playerLedger.some((item) => item.id === ledgerEntry.id)
          || (!existing && currentState.interests.some((item) => item.id === after.id))) return conflict('COMMAND_ENTITY_CONFLICT');
        const delta = checkInDelta(command, existing, after, ledgerEntry);
        return { nextState: transition.state, result: { globalMutationResult: { ...base(command, nextRevision, 'committed'), delta },
          managementChange: { kind: command.type, operationId: command.operationId, delta } } };
      };
    }
  });
}

async function cancelProfileCheckIn(input, accountKey, operationId) {
  const command = parseProfileCheckIn(input, accountKey);
  return cancelParsedCommand(command, operationId, 'Cancellation identity does not match.');
}

module.exports = { profileCheckInDescriptor, parseProfileCheckIn, executeProfileCheckIn, cancelProfileCheckIn };
