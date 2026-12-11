const crypto = require('crypto');
const support = require('./recordingCommandSupport');
const { getAccountKeyFromState } = require('./orbitCore');
const { playerDeletionMarkerPath } = require('./playerDeletionGuard');
const { failManagementCommand: fail, managementResult, runManagementCommand } = require('./managementCommandRuntime');
const { managementLimits } = require('./db/managementProtocol');
const statuses = ['Running', 'Forming', 'Paused', 'Closed', 'Failed to Start'];
/** @returns {import('./shared/managementSessionMovementCommands.mjs', {with:{'resolution-mode':'import'}}).SessionObservation} */
function parseSession(value) {
  if (!support.exact(value, ['tableId', 'gameId', 'seatedAt'], ['profileId', 'leftAt', 'seatNumber'])
    || (Object.hasOwn(value, 'seatNumber') && !support.finite(value.seatNumber))) support.invalid();
  return { ...support.parseBinding(support.present(value, ['tableId', 'gameId', 'seatedAt', 'profileId', 'leftAt'])), ...support.present(value, ['seatNumber']) };
}
/** @returns {import('./shared/managementSessionMovementCommands.mjs', {with:{'resolution-mode':'import'}}).TableObservation} */
function parseTable(value) {
  if (!support.exact(value, ['gameId', 'status', 'maxSeats', 'allocationCapacity']) || !support.id(value.gameId) || !statuses.includes(value.status)
    || !support.finite(value.maxSeats) || ![6, 8, 10].includes(value.allocationCapacity)) support.invalid();
  return { gameId: value.gameId, status: value.status, maxSeats: value.maxSeats, allocationCapacity: value.allocationCapacity };
}
function assertPrototypeRuntime() {
  if (process.env.NODE_ENV !== 'test') fail(503, 'MANAGEMENT_COMMAND_TYPE_DISABLED', 'Movement prototypes are available only in isolated tests.');
}
async function executeMovement(command, options, loadTransition) {
  assertPrototypeRuntime();
  return executeMovementCommand(command, options, loadTransition, () => options.enableUnregisteredPrototype === true);
}
async function executeRegisteredMovement(command, options, loadTransition, isEnabled) {
  return executeMovementCommand(command, options, loadTransition, isEnabled, true);
}
async function executeMovementCommand(command, options, loadTransition, isEnabled, typedFeed = false) {
  return runManagementCommand(command, {
    isEnabled,
    disabledCode: 'MANAGEMENT_COMMAND_TYPE_DISABLED', disabledMessage: typedFeed
      ? 'This movement command is not enabled for this venue.' : 'This movement command is not registered for clients.',
    storageMessage: 'The canonical storage budget requires recovery before movement can commit.',
    contentionMessage: 'The venue changed repeatedly; retry the original movement command.',
    allocationMessage: 'Authoritative recovery is busy; retry the original movement command.',
    loadTransition: async scope => {
      const transition = await loadTransition();
      return async ({ currentState, transaction, currentRevision, nextRevision }) => {
        const conflict = code => ({ terminalResult: { ...managementResult(command, currentRevision, 'conflict'), code } });
        if (!currentState) return conflict('COMMAND_ENTITY_MISSING');
        if (getAccountKeyFromState(currentState) !== command.accountKey) fail(403, 'MANAGEMENT_COMMAND_TENANT', 'The authoritative checkpoint tenant binding requires recovery.');
        for (const key of ['profiles', 'sessions', 'playerSessions', 'tableEvents', 'correctionLog']) if (!Array.isArray(currentState[key])) support.recovery();
        for (const key of ['sessions', 'playerSessions']) {
          if (currentState[key].some(row => !row || typeof row !== 'object' || Array.isArray(row))) support.recovery();
        }
        const selected = support.unique(currentState.playerSessions, command.playerSessionId);
        if (selected.length !== 1) return conflict(selected.length ? 'COMMAND_ENTITY_CONFLICT' : 'COMMAND_ENTITY_MISSING');
        const profileId = selected[0].profileId, profiles = profileId ? support.unique(currentState.profiles, profileId) : [];
        if (profiles.length > 1) return conflict('COMMAND_ENTITY_CONFLICT');
        for (const playerId of new Set([profileId, profiles[0]?.orbitPlayerId].filter(value => typeof value === 'string' && value && !value.includes('/')))) {
          if (await transaction.getDocument(playerDeletionMarkerPath(playerId))) return conflict('COMMAND_PRIVACY_BLOCKED');
        }
        let sequence = 0;
        const clock = { nowIso: options.nowIso || (() => new Date((options.nowMs || Date.now)()).toISOString()),
          createId: options.createId || (() => `move-${crypto.createHash('sha256').update(`${scope}:${++sequence}`).digest('hex')}`) };
        const result = transition(currentState, command, clock);
        if (!result.ok) { if (result.code === 'COMMAND_CHECKPOINT_REQUIRED') support.recovery(); return conflict(result.code); }
        if (result.noop) return { terminalResult: { ...managementResult(command, currentRevision, 'committed'), noop: true } };
        const delta = support.eventBudget(command, result.delta);
        const original = { ...managementResult(command, nextRevision, 'committed'), delta };
        if (Buffer.byteLength(JSON.stringify(original), 'utf8') > managementLimits.maximumEventBytes) fail(413, 'MANAGEMENT_EVENT_LIMIT', 'The original movement result exceeds its byte budget.');
        return { nextState: result.state, result: { globalMutationResult: original,
          managementChange: typedFeed ? { kind: command.type, operationId: command.operationId, delta } : { kind: 'checkpoint-required' } } };
      };
    }
  });
}
module.exports = { parseSession, parseTable, executeMovement, executeRegisteredMovement, assertPrototypeRuntime };
