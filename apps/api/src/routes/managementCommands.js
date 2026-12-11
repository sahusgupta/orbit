const { asyncRoute } = require('../http/auth');
const { managementProtocol, managementLimits, parseSupportedCommandTypes } = require('../db/managementProtocol');
const { listManagementChanges } = require('../db/managementChanges');
const { readManagementPublication } = require('../db/managementPublication');
const { executeManagementCommand, cancelManagementCommand, lookupCommandReceipt, ManagementCommandError } = require('../managementCommandsService');
const { executeProfileCheckIn, cancelProfileCheckIn } = require('../profileCheckInCommandService');
const { executeRegisteredPlayerSeat, cancelRegisteredPlayerSeat } = require('../playerSeatCommandService');
const { executeRegisteredSessionTimePurchase, cancelRegisteredSessionTimePurchase } = require('../sessionTimePurchaseCommandService');
const { executeRegisteredSessionBuyIn, cancelRegisteredSessionBuyIn } = require('../sessionBuyInCommandService');
const { executeRegisteredSessionMove, cancelRegisteredSessionMove } = require('../sessionMoveCommandService');
const { executeRegisteredSessionSeatCorrection, cancelRegisteredSessionSeatCorrection } = require('../sessionSeatCorrectionCommandService');
const { schedulePublicationDrain } = require('../db/publicationOutbox');
const { logDomainChange } = require('../http/domainEvents');
const { protectedIdentifier } = require('../http/dataProtection');

function requireManagementTenant(request, response, next) {
  if (!request.orbitAuth?.accountKey || !request.orbitAuth.scopes?.includes('client:write')) {
    response.status(403).json({ ok: false, code: 'MANAGEMENT_COMMAND_TENANT', error: 'Tenant-scoped client write access is required.' });
    return;
  }
  next();
}
function cursor(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,15})$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new ManagementCommandError(400, 'MANAGEMENT_CURSOR_INVALID', 'A valid bounded change cursor is required.');
  }
  return Number(value);
}
function supportedCommandTypes(value) {
  return parseSupportedCommandTypes(value, ['waitlist.arrive']);
}
const handlers = new Map([
  ['waitlist.arrive', { execute: executeManagementCommand, cancel: cancelManagementCommand }],
  ['profile.checkIn', { execute: executeProfileCheckIn, cancel: cancelProfileCheckIn }],
  ['player.seat', { execute: executeRegisteredPlayerSeat, cancel: cancelRegisteredPlayerSeat }],
  ['session.time.purchase', { execute: executeRegisteredSessionTimePurchase, cancel: cancelRegisteredSessionTimePurchase }],
  ['session.buyIn', { execute: executeRegisteredSessionBuyIn, cancel: cancelRegisteredSessionBuyIn }],
  ['session.move', { execute: executeRegisteredSessionMove, cancel: cancelRegisteredSessionMove }],
  ['session.seat.correct', { execute: executeRegisteredSessionSeatCorrection, cancel: cancelRegisteredSessionSeatCorrection }]
]);
function commandHandler(type) {
  const handler = handlers.get(type);
  if (!handler) throw new ManagementCommandError(400, 'MANAGEMENT_COMMAND_INVALID', 'A recognized management command is required.');
  return handler;
}
function registerManagementCommandRoutes(app) {
  app.post('/management/commands', requireManagementTenant, asyncRoute(async (request, response) => {
    const accountKey = request.orbitAuth.accountKey;
    const commandType = request.body?.type;
    const result = await commandHandler(commandType).execute(request.body, accountKey);
    logDomainChange('management-command-result', {
      tenantRef: protectedIdentifier(accountKey), operationRef: protectedIdentifier(result.operationId),
      protocol: managementProtocol, commandType, result: result.status, revision: result.revision, duplicate: result.duplicate
    });
    if (result.status === 'committed') void schedulePublicationDrain().catch(() => undefined);
    response.json(result);
  }));
  app.get('/management/commands/:operationId/receipt', requireManagementTenant, asyncRoute(async (request, response) => {
    response.json(await lookupCommandReceipt(request.orbitAuth.accountKey, request.params.operationId));
  }));
  app.post('/management/commands/:operationId/cancel', requireManagementTenant, asyncRoute(async (request, response) => {
    const cancel = commandHandler(request.body?.type).cancel;
    response.json(await cancel(request.body, request.orbitAuth.accountKey, request.params.operationId));
  }));
  app.get('/management/changes', requireManagementTenant, asyncRoute(async (request, response) => {
    const afterRevision = cursor(request.query.afterRevision, 0);
    const limit = cursor(request.query.limit, managementLimits.maximumPageEvents);
    const supportedTypes = supportedCommandTypes(request.query.supportedTypes);
    const publication = await readManagementPublication(request.orbitAuth.accountKey);
    response.json(await listManagementChanges(request.orbitAuth.accountKey,
      afterRevision, limit, Date.now(), publication, supportedTypes));
  }));
}
module.exports = { registerManagementCommandRoutes, requireManagementTenant, supportedCommandTypes };
