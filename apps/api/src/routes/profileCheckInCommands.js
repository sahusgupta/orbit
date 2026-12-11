const { asyncRoute } = require('../http/auth');
const { requireManagementTenant } = require('./managementCommands');
const { executeProfileCheckIn, cancelProfileCheckIn } = require('../profileCheckInCommandService');
const { schedulePublicationDrain } = require('../db/publicationOutbox');
const { logDomainChange } = require('../http/domainEvents');
const { protectedIdentifier } = require('../http/dataProtection');

// Focused factory retained for route characterization and reusable handlers.
// The registered managementCommands dispatcher calls the strict services
// directly; this factory does not register an additional endpoint.
function createProfileCheckInHandlers(options = {}) {
  return {
    authorize: requireManagementTenant,
    execute: asyncRoute(async (request, response) => {
      const result = await executeProfileCheckIn(request.body, request.orbitAuth.accountKey, options);
      logDomainChange('management-command-result', { tenantRef: protectedIdentifier(request.orbitAuth.accountKey),
        operationRef: protectedIdentifier(result.operationId), commandType: 'profile.checkIn', result: result.status,
        revision: result.revision, duplicate: result.duplicate });
      if (result.status === 'committed') void schedulePublicationDrain().catch(() => undefined);
      response.json(result);
    }),
    cancel: asyncRoute(async (request, response) => {
      response.json(await cancelProfileCheckIn(request.body, request.orbitAuth.accountKey, request.params.operationId));
    })
  };
}
module.exports = { createProfileCheckInHandlers };
