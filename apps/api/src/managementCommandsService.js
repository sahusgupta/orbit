const { ManagementCommandError, failManagementCommand: fail, managementResult: baseResult, commandScope, lookupCommandReceipt, runManagementCommand, cancelParsedCommand } = require('./managementCommandRuntime');
const { managementProtocol, managementLimits, commandsEnabled } = require('./db/managementProtocol');
const { playerDeletionMarkerPath } = require('./playerDeletionGuard');
const { sanitizeAccountKey, getAccountKeyFromState } = require('./orbitCore');

const identifier = /^[A-Za-z0-9._:-]{1,128}$/;
const validIdentifier = (value) => typeof value === 'string' && identifier.test(value);
const arrivalStatuses = ['Interested', 'Confirmed Coming', 'Arrived'];
let sharedWaitlist;
const waitlistHelpers = () => sharedWaitlist ||= import('./shared/managementWaitlist.mjs');

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, required, optional = []) => object(value) && required.every((key) => Object.hasOwn(value, key))
  && Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
const timestamp = (value) => typeof value === 'string' && value.length >= 10 && value.length <= 40 && Number.isFinite(Date.parse(value));

function parseCommand(input, accountKey) {
  if (Buffer.byteLength(JSON.stringify(input ?? null), 'utf8') > managementLimits.maximumCommandBytes) fail(413, 'MANAGEMENT_COMMAND_LIMIT', 'The command exceeds its complete envelope byte budget.');
  if (!exact(input, ['protocol', 'accountKey', 'operationId', 'type', 'interestId', 'precondition'])
    || input.protocol !== managementProtocol || input.type !== 'waitlist.arrive'
    || !validIdentifier(input.operationId) || !validIdentifier(input.interestId)
    || !exact(input.precondition, ['status', 'gameId', 'timestamp'], ['profileId'])
    || !arrivalStatuses.includes(input.precondition.status) || !validIdentifier(input.precondition.gameId)
    || (Object.hasOwn(input.precondition, 'profileId') && !validIdentifier(input.precondition.profileId))
    || !timestamp(input.precondition.timestamp)) fail(400, 'MANAGEMENT_COMMAND_INVALID', 'A valid bounded arrival command is required.');
  if (!accountKey || accountKey !== sanitizeAccountKey(accountKey) || input.accountKey !== accountKey) fail(403, 'MANAGEMENT_COMMAND_TENANT', 'Authenticated tenant does not match this command.');
  return { protocol: managementProtocol, accountKey, operationId: input.operationId, type: 'waitlist.arrive', interestId: input.interestId,
    precondition: { status: input.precondition.status, gameId: input.precondition.gameId,
      ...(Object.hasOwn(input.precondition, 'profileId') ? { profileId: input.precondition.profileId } : {}), timestamp: input.precondition.timestamp } };
}

function arrivalDelta(interest) {
  if (!timestamp(interest.arrivedAt) || !timestamp(interest.timestamp)) fail(409, 'MANAGEMENT_ARRIVAL_INVALID', 'The current arrival requires checkpoint reconciliation.');
  return { type: 'waitlist.arrive', interestId: interest.id, gameId: interest.gameId,
    ...(interest.profileId === undefined ? {} : { profileId: interest.profileId }), status: 'Arrived',
    arrivedAt: interest.arrivedAt, timestamp: interest.timestamp,
    manualEdits: { status: timestamp(interest.manualEdits?.status) ? interest.manualEdits.status : interest.timestamp } };
}

async function executeManagementCommand(input, accountKey, options = {}) {
  const command = parseCommand(input, accountKey);
  return runManagementCommand(command, {
    isEnabled: () => commandsEnabled(accountKey),
    disabledCode: 'MANAGEMENT_COMMANDS_DISABLED',
    disabledMessage: 'Command support is not enabled for this venue; retained work requires a compatible server.',
    checkHeader: (header) => {
      if (Number(header.stateSourceBytes) > 33_554_432) fail(413, 'MANAGEMENT_STORAGE_LIMIT', 'The venue exceeds the current bounded command storage budget.');
    },
    storageMessage: 'The authoritative storage budget requires recovery before this command can commit.',
    contentionMessage: 'The venue changed repeatedly; retry the retained command after one second.',
    allocationMessage: 'Authoritative recovery is busy; retry this retained command after one second.',
    loadTransition: async () => {
      const helpers = await waitlistHelpers();
      return async ({ currentState, transaction, currentRevision, nextRevision }) => {
        const conflict = (code) => ({ terminalResult: { ...baseResult(command, currentRevision, 'conflict'), code } });
        if (!currentState) return conflict('COMMAND_ENTITY_MISSING');
        if (getAccountKeyFromState(currentState) !== accountKey) fail(403, 'MANAGEMENT_COMMAND_TENANT', 'The authoritative checkpoint tenant binding requires recovery before commands can commit.');
        const matches = Array.isArray(currentState.interests) ? currentState.interests.filter((item) => item?.id === command.interestId) : [];
        if (matches.length > 1) return conflict('COMMAND_ENTITY_CONFLICT');
        const interest = matches[0];
        if (!interest) return conflict('COMMAND_ENTITY_MISSING');
        const profiles = interest.profileId && Array.isArray(currentState.profiles)
          ? currentState.profiles.filter((item) => item?.id === interest.profileId) : [];
        if (profiles.length > 1) return conflict('COMMAND_ENTITY_CONFLICT');
        const profile = profiles[0];
        for (const playerId of [...new Set([interest.profileId, profile?.id, profile?.orbitPlayerId].filter((value) => typeof value === 'string' && value && !value.includes('/')))]) {
          if (await transaction.getDocument(playerDeletionMarkerPath(playerId))) return conflict('COMMAND_PRIVACY_BLOCKED');
        }
        if (interest.gameId !== command.precondition.gameId || interest.profileId !== command.precondition.profileId) return conflict('COMMAND_ENTITY_CONFLICT');
        if (interest.status === 'Arrived') {
          return { terminalResult: { ...baseResult(command, currentRevision, 'committed'), noop: true } };
        }
        if (interest.status !== command.precondition.status || interest.timestamp !== command.precondition.timestamp) return conflict('COMMAND_ENTITY_CONFLICT');
        const nowIso = new Date((options.nowMs || Date.now)()).toISOString();
        const arrived = helpers.patchWaitlistInterestRecord(interest, { status: 'Arrived' }, { arrivedAt: nowIso }, () => nowIso);
        const delta = arrivalDelta(arrived);
        const acknowledgement = { ...baseResult(command, nextRevision, 'committed'), delta };
        return { nextState: { ...currentState, interests: currentState.interests.map((item) => item === interest ? arrived : item) },
          result: { globalMutationResult: acknowledgement, managementChange: { kind: 'waitlist.arrive', operationId: command.operationId, delta } } };
      };
    }
  });
}

async function cancelManagementCommand(input, accountKey, operationId) {
  const command = parseCommand(input, accountKey);
  return cancelParsedCommand(command, operationId);
}
module.exports = { ManagementCommandError, parseCommand, executeManagementCommand, cancelManagementCommand, lookupCommandReceipt, commandScope };
