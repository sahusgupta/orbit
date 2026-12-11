const crypto = require('crypto');
const { managementProtocol, managementLimits } = require('./db/managementProtocol');
const { sanitizeAccountKey, getAccountKeyFromState } = require('./orbitCore');
const { playerDeletionMarkerPath } = require('./playerDeletionGuard');
const { failManagementCommand: fail, managementResult, runManagementCommand } = require('./managementCommandRuntime');

const exact = (value, required, optional = []) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && required.every((key) => Object.hasOwn(value, key)) && Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
const id = (value) => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const date = (value) => typeof value === 'string' && value.length >= 10 && value.length <= 40 && Number.isFinite(Date.parse(value));
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const positive = (value) => finite(value) && value > 0;
const invalid = () => fail(400, 'MANAGEMENT_COMMAND_INVALID', 'A valid bounded recording command is required.');
const recovery = () => fail(409, 'COMMAND_CHECKPOINT_REQUIRED', 'The canonical recording data requires checkpoint recovery.', { checkpointRequired: true });
const present = (object, keys) => Object.fromEntries(keys.filter((key) => Object.hasOwn(object, key)).map((key) => [key, object[key]]));
const timerKeys = ['timePurchasedMinutes', 'timeRemainingMinutes', 'lastTimeTickAt', 'timeFeeEnabled', 'timeCreditAppliedMinutes'];
/** @template {string} T @param {T} type @returns {import('./shared/managementRecordingCommandTypes.mjs', {with:{'resolution-mode':'import'}}).CommandBase<T>} */
function parseBase(input, accountKey, type, required, optional = []) {
  if (Buffer.byteLength(JSON.stringify(input ?? null), 'utf8') > managementLimits.maximumCommandBytes) fail(413, 'MANAGEMENT_COMMAND_LIMIT', 'The complete command exceeds its byte budget.');
  if (!exact(input, ['protocol', 'accountKey', 'operationId', 'type', ...required], optional)
    || input.protocol !== managementProtocol || input.type !== type || !id(input.operationId)) invalid();
  if (!accountKey || accountKey !== sanitizeAccountKey(accountKey) || input.accountKey !== accountKey) fail(403, 'MANAGEMENT_COMMAND_TENANT', 'Authenticated tenant does not match this command.');
  return { protocol: 'management-commands-v1', accountKey, operationId: input.operationId, type };
}
/** @returns {import('./shared/managementRecordingCommandTypes.mjs', {with:{'resolution-mode':'import'}}).Binding} */
function parseBinding(value) {
  if (!exact(value, ['tableId', 'gameId', 'seatedAt'], ['profileId', 'leftAt']) || !id(value.tableId) || !id(value.gameId) || !date(value.seatedAt)
    || (Object.hasOwn(value, 'profileId') && !id(value.profileId)) || (Object.hasOwn(value, 'leftAt') && !date(value.leftAt))) invalid();
  return { tableId: value.tableId, gameId: value.gameId, seatedAt: value.seatedAt,
    ...(Object.hasOwn(value, 'profileId') ? { profileId: value.profileId } : {}), ...(Object.hasOwn(value, 'leftAt') ? { leftAt: value.leftAt } : {}) };
}
const unique = (rows, key) => rows.filter((row) => row?.id === key);
function eventBudget(command, delta) {
  if (Buffer.byteLength(JSON.stringify({ revision: Number.MAX_SAFE_INTEGER, kind: command.type, operationId: command.operationId,
    delta, createdAt: '9999-12-31T23:59:59.999Z' }), 'utf8') > managementLimits.maximumEventBytes) {
    fail(413, 'MANAGEMENT_EVENT_LIMIT', 'The complete recording event exceeds its byte budget.');
  }
  // JSON must not convert nonfinite financial/timer values into null.
  const valid = (value) => typeof value === 'number' ? finite(value) : value && typeof value === 'object' ? Object.values(value).every(valid) : true;
  if (!valid(delta)) recovery();
  return delta;
}
function dependencies(scope, options) {
  let sequence = 0;
  return { nowMs: options.nowMs || Date.now, nowIso: options.nowIso || (() => new Date((options.nowMs || Date.now)()).toISOString()),
    createId: options.createId || (() => `record-${crypto.createHash('sha256').update(`${scope}:${++sequence}`).digest('hex')}`) };
}

// No route, environment flag or capability admits these prototypes. The explicit
// in-process test option cannot be supplied by a production HTTP command body.
async function executePrototype(command, options, loadTransition) {
  assertPrototypeTestRuntime();
  return executeRecordingCommand(command, options, loadTransition,
    () => process.env.NODE_ENV === 'test' && options.enableUnregisteredPrototype === true,
    'This recording command is not registered for clients.');
}
// Registered entrypoints supply only the server-owned per-tenant flag predicate.
// The original guarded prototype entrypoints remain available for characterization.
async function executeRecordingCommand(command, options, loadTransition, isEnabled, disabledMessage = 'This recording command is not enabled for this venue.') {
  return runManagementCommand(command, {
    isEnabled,
    disabledCode: 'MANAGEMENT_COMMAND_TYPE_DISABLED', disabledMessage,
    storageMessage: 'The canonical storage budget requires recovery before recording can commit.',
    contentionMessage: 'The venue changed repeatedly; retry the original recording command.',
    allocationMessage: 'Authoritative recovery is busy; retry the original recording command.',
    loadTransition: async (scope) => {
      const transition = await loadTransition();
      return async ({ currentState, transaction, currentRevision, nextRevision }) => {
        const conflict = (code) => ({ terminalResult: { ...managementResult(command, currentRevision, 'conflict'), code } });
        if (!currentState) return conflict('COMMAND_ENTITY_MISSING');
        if (getAccountKeyFromState(currentState) !== command.accountKey) fail(403, 'MANAGEMENT_COMMAND_TENANT', 'The authoritative checkpoint tenant binding requires recovery.');
        for (const key of ['profiles', 'interests', 'sessions', 'playerSessions', 'buyIns', 'playerLedger', 'timeFeeLogs', 'tableEvents', 'games']) {
          if (!Array.isArray(currentState[key])) recovery();
        }
        if (!Array.isArray(currentState.settings?.collectionProfiles) || !finite(currentState.settings.defaultHourlyFee)) recovery();
        const selected = command.profileId ? unique(currentState.profiles, command.profileId) : unique(currentState.playerSessions, command.playerSessionId);
        if (selected.length !== 1) return conflict(selected.length ? 'COMMAND_ENTITY_CONFLICT' : 'COMMAND_ENTITY_MISSING');
        const profileId = command.profileId || selected[0].profileId;
        const profiles = profileId ? unique(currentState.profiles, profileId) : [];
        if (profiles.length > 1) return conflict('COMMAND_ENTITY_CONFLICT');
        for (const playerId of new Set([profileId, profiles[0]?.orbitPlayerId].filter((value) => typeof value === 'string' && value && !value.includes('/')))) {
          if (await transaction.getDocument(playerDeletionMarkerPath(playerId))) return conflict('COMMAND_PRIVACY_BLOCKED');
        }
        const result = transition(currentState, command, dependencies(scope, options));
        if (!result.ok) { if (result.code === 'COMMAND_CHECKPOINT_REQUIRED') recovery(); return conflict(result.code); }
        const delta = eventBudget(command, result.delta);
        return { nextState: result.state, result: { globalMutationResult: { ...managementResult(command, nextRevision, 'committed'), delta },
          managementChange: { kind: command.type, operationId: command.operationId, delta } } };
      };
    }
  });
}
function assertPrototypeTestRuntime() {
  if (process.env.NODE_ENV !== 'test') fail(503, 'MANAGEMENT_COMMAND_TYPE_DISABLED', 'This recording prototype is available only in isolated tests.');
}
module.exports = { exact, id, date, finite, positive, invalid, recovery, present, timerKeys, parseBase, parseBinding, unique, eventBudget, executePrototype, executeRecordingCommand, assertPrototypeTestRuntime };
