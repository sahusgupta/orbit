const { getDatabase } = require('./db/connection');
const stateStore = require('./db/state');
const { managementProtocol } = require('./db/managementProtocol');
const { withBoundedStateAllocation } = require('./db/stateResourceBudget');

class ManagementCommandError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.name = 'ManagementCommandError'; this.status = status; this.code = code;
    Object.assign(this, details);
  }
}
const failManagementCommand = (status, code, message, details = {}) => { throw new ManagementCommandError(status, code, message, details); };
const commandScope = (accountKey, operationId) => `management-command:${accountKey}:${operationId}`;
const fingerprint = (command) => JSON.stringify(command);
const managementResult = (command, revision, status) => ({ ok: true, protocol: managementProtocol,
  accountKey: command.accountKey, operationId: command.operationId, status, revision });

function verifyReceipt(receipt, command) {
  if (receipt.fingerprintRef !== stateStore.opaqueReference(fingerprint(command))) {
    failManagementCommand(409, 'IDEMPOTENCY_CONFLICT', 'The operation ID was already used for different content.');
  }
}
async function publicReceipt(receipt, accountKey, operationId, duplicate = true) {
  const publication = receipt.result?.status === 'committed'
    ? await stateStore.getPublicationStatus(accountKey, receipt.revision) : undefined;
  const database = await getDatabase();
  const header = await database.getDocument(stateStore.accountPath(accountKey));
  if (receipt.privacyInvalidated || (receipt.result?.delta && header && Number(receipt.revision) < Number(header.minimumPublishableRevision || 1))) {
    failManagementCommand(409, 'COMMAND_CHECKPOINT_REQUIRED', 'Recover the current checkpoint before reconciling this receipt.', {
      checkpointRequired: true, operationStatus: receipt.result?.status, operationId, revision: Number(receipt.revision)
    });
  }
  return { ...receipt.result, ...(publication ? { publication } : {}), duplicate };
}
async function lookupCommandReceipt(accountKey, operationId) {
  if (typeof operationId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(operationId)) {
    failManagementCommand(400, 'MANAGEMENT_OPERATION_INVALID', 'A valid operation ID is required.');
  }
  const receipt = await stateStore.loadGlobalMutationReceipt(commandScope(accountKey, operationId));
  if (!receipt) failManagementCommand(404, 'COMMAND_RECEIPT_NOT_FOUND', 'This operation has no durable server result yet.');
  return publicReceipt(receipt, accountKey, operationId);
}

// Each strict service supplies its existing parser, admission policy, domain
// transform and error wording. Authority remains the single state transaction.
async function runManagementCommand(command, configuration) {
  const accountKey = command.accountKey;
  const scope = commandScope(accountKey, command.operationId);
  const prior = await stateStore.loadGlobalMutationReceipt(scope);
  if (prior) { verifyReceipt(prior, command); return publicReceipt(prior, accountKey, command.operationId); }
  if (!configuration.isEnabled()) failManagementCommand(503, configuration.disabledCode, configuration.disabledMessage);
  const transition = await configuration.loadTransition(scope);
  try {
    return await withBoundedStateAllocation(async () => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const database = await getDatabase();
        const header = await database.getDocument(stateStore.accountPath(accountKey));
        if (!header) failManagementCommand(404, 'COMMAND_STATE_NOT_FOUND', 'The venue state was not found.');
        configuration.checkHeader?.(header);
        const skeleton = { games: [], sessions: [], playerSessions: [], settings: { pilotAccess: { licenseId: accountKey } } };
        try {
          const result = await stateStore.saveState(skeleton, {
            expectedRevision: Number(header.revision), mutationId: `command:${command.operationId}`, mutationType: command.type,
            globalMutationScope: scope, globalMutationFingerprint: fingerprint(command), mutationFingerprint: stateStore.opaqueReference(fingerprint(command)),
            maximumSourceBytes: 33_554_432, activateManagementProtocol: managementProtocol, commandProtocol: managementProtocol,
            transactionPrecondition: transition
          });
          if (result.duplicate) return lookupCommandReceipt(accountKey, command.operationId);
          return { ...result.idempotencyResult, ...(result.idempotencyResult?.status === 'committed' ? { publication: result.publication } : {}), duplicate: false };
        } catch (error) {
          if (error.code === 'STATE_REVISION_CONFLICT') continue;
          if (error.code === 'IDEMPOTENCY_CONFLICT') failManagementCommand(409, error.code, 'The operation ID was already used for different content.');
          if (['STATE_SOURCE_LIMIT', 'STATE_COMPRESSED_LIMIT'].includes(error.code)) failManagementCommand(413, 'MANAGEMENT_STORAGE_LIMIT', configuration.storageMessage);
          throw error;
        }
      }
      failManagementCommand(429, 'MANAGEMENT_COMMAND_BUSY', configuration.contentionMessage);
    });
  } catch (error) {
    if (error.code === 'STATE_ALLOCATION_BUSY') failManagementCommand(429, 'MANAGEMENT_COMMAND_BUSY', configuration.allocationMessage);
    throw error;
  }
}

async function cancelParsedCommand(command, operationId, mismatchMessage = 'The cancellation operation ID does not match.') {
  if (command.operationId !== operationId) failManagementCommand(400, 'MANAGEMENT_OPERATION_INVALID', mismatchMessage);
  const database = await getDatabase();
  const accountKey = command.accountKey;
  const scope = commandScope(accountKey, operationId);
  const result = await database.runTransaction(async (transaction) => {
    const path = stateStore.globalMutationPath(scope);
    const existing = await transaction.getDocument(path);
    if (existing) { verifyReceipt(existing, command); return { receipt: existing, duplicate: true }; }
    const header = await transaction.getDocument(stateStore.accountPath(accountKey));
    const revision = Number(header?.revision || 0);
    const receipt = { scopeRef: stateStore.opaqueReference(scope), fingerprintRef: stateStore.opaqueReference(fingerprint(command)),
      accountKey, revision, result: { ...managementResult(command, revision, 'cancelled'), code: 'COMMAND_CANCELLED' },
      commandProtocol: managementProtocol, createdAt: new Date().toISOString() };
    transaction.createDocument(path, receipt);
    return { receipt, duplicate: false };
  });
  return publicReceipt(result.receipt, accountKey, operationId, result.duplicate);
}

module.exports = { ManagementCommandError, failManagementCommand, managementResult, commandScope,
  lookupCommandReceipt, runManagementCommand, cancelParsedCommand };
