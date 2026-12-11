const { getDatabase } = require('./connection');
const { accountPath, publicationPath, publicationCollection } = require('./state');
const { sanitizeAccountKey } = require('../orbitCore');

const pendingPublicationStatuses = ['pending', 'publishing', 'compensation-pending', 'compensating'];

// A revision watermark cannot prove publication: an older remote claim can
// require compensation after a later revision already published. These bounded
// queries and the current item must share the authoritative read snapshot.
async function readManagementPublication(accountKey, options = {}) {
  if (typeof accountKey !== 'string' || !accountKey || sanitizeAccountKey(accountKey) !== accountKey) {
    throw Object.assign(new Error('An authenticated normalized tenant is required.'), { status: 403, code: 'MANAGEMENT_COMMAND_TENANT' });
  }
  let observedRevision = 0;
  try {
    const database = options.database || await getDatabase();
    return await database.runTransaction(async (transaction) => {
      const header = await transaction.getDocument(accountPath(accountKey));
      const revision = Number(header?.revision);
      if (!Number.isSafeInteger(revision) || revision < 1) return { status: 'unknown', observedRevision: 0 };
      observedRevision = revision;
      const tenantFilter = { field: 'accountKey', op: '==', value: accountKey };
      const failed = await transaction.queryCollection(publicationCollection, {
        filters: [tenantFilter, { field: 'status', op: '==', value: 'failed' }], limit: 1
      });
      if (failed.length) return { status: 'failed', observedRevision: revision };
      const pending = await transaction.queryCollection(publicationCollection, {
        filters: [tenantFilter, { field: 'status', op: 'in', value: pendingPublicationStatuses }], limit: 1
      });
      if (pending.length) return { status: 'pending', observedRevision: revision };
      const current = await transaction.getDocument(publicationPath(accountKey, revision));
      return { status: current?.accountKey === accountKey && current?.revision === revision && current?.status === 'published'
        ? 'published' : 'unknown', observedRevision: revision };
    });
  } catch {
    // Status inspection must never change business delivery/retry outcomes.
    // No exception payload or private outbox record leaves this boundary.
    return { status: 'unknown', observedRevision };
  }
}

module.exports = { pendingPublicationStatuses, readManagementPublication };
