import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(__filename);
const connection = require('./connection');
const state = require('./state');
const { readManagementPublication, pendingPublicationStatuses } = require('./managementPublication');
const accountKey = 'synthetic-publication-club';
let database;
const putPublication = (revision, status, tenant = accountKey, extra = {}) => database.setDocument(state.publicationPath(tenant, revision), {
  accountKey: tenant, revision, status, ...extra
});
beforeEach(async () => {
  await connection.resetDatabaseForTests();
  database = await connection.getDatabase();
  await database.setDocument(state.accountPath(accountKey), { accountKey, revision: 200 });
  await putPublication(200, 'published');
});

describe('bounded tenant publication observation', () => {
  it('requires a published current revision and no active item, rather than treating missing/cancelled metadata as proof', async () => {
    expect(await readManagementPublication(accountKey)).toEqual({ status: 'published', observedRevision: 200 });
    await putPublication(199, 'cancelled');
    expect((await readManagementPublication(accountKey)).status).toBe('published');
    for (const status of ['cancelled', 'unrecognized']) {
      await putPublication(200, status);
      expect(await readManagementPublication(accountKey)).toEqual({ status: 'unknown', observedRevision: 200 });
    }
    await database.deleteDocument(state.publicationPath(accountKey, 200));
    expect((await readManagementPublication(accountKey)).status).toBe('unknown');
  });

  it('reports any older active publication/compensation regardless of a later published revision and invalidation floor', async () => {
    for (const status of pendingPublicationStatuses) {
      await putPublication(1, status, accountKey, { invalidationRequested: true });
      await database.setDocument(state.accountPath(accountKey), { accountKey, revision: 200, minimumPublishableRevision: 200 });
      expect(await readManagementPublication(accountKey)).toEqual({ status: 'pending', observedRevision: 200 });
    }
    await putPublication(1, 'failed');
    expect(await readManagementPublication(accountKey)).toEqual({ status: 'failed', observedRevision: 200 });
  });

  it('prioritizes failed tenant items, excludes foreign failures, and returns only bounded nonprivate metadata', async () => {
    await putPublication(1, 'failed', 'foreign-club', { error: 'private provider detail' });
    expect((await readManagementPublication(accountKey)).status).toBe('published');
    await putPublication(2, 'pending');
    await putPublication(3, 'failed', accountKey, { error: 'private customer detail' });
    const result = await readManagementPublication(accountKey);
    expect(result).toEqual({ status: 'failed', observedRevision: 200 });
    expect(JSON.stringify(result)).not.toContain('private');
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(100);
  });

  it('uses one snapshot transaction and at most two tenant/status limit-one queries without state/history reads', async () => {
    const queryCalls = [];
    const documentReads = [];
    const transactionOnly = {
      runTransaction: async (operation) => database.runTransaction((transaction) => operation({
        getDocument: (path) => { documentReads.push(path); return transaction.getDocument(path); },
        queryCollection: (collection, options) => { queryCalls.push({ collection, options }); return transaction.queryCollection(collection, options); }
      })),
      getDocument: vi.fn(() => { throw new Error('Snapshot escape'); }),
      queryCollection: vi.fn(() => { throw new Error('Snapshot escape'); })
    };
    expect(await readManagementPublication(accountKey, { database: transactionOnly })).toEqual({ status: 'published', observedRevision: 200 });
    expect(queryCalls).toHaveLength(2);
    for (const call of queryCalls) {
      expect(call.collection).toBe(state.publicationCollection);
      expect(call.options.limit).toBe(1);
      expect(call.options.filters[0]).toEqual({ field: 'accountKey', op: '==', value: accountKey });
    }
    expect(documentReads).toEqual([state.accountPath(accountKey), state.publicationPath(accountKey, 200)]);
    expect(transactionOnly.getDocument).not.toHaveBeenCalled();
    expect(transactionOnly.queryCollection).not.toHaveBeenCalled();
  });

  it('degrades query failure to unknown without logging or exposing provider data', async () => {
    const errorLog = vi.spyOn(console, 'error');
    const warningLog = vi.spyOn(console, 'warn');
    const broken = { runTransaction: async (operation) => operation({
      getDocument: async () => ({ revision: 200 }),
      queryCollection: async () => { throw new Error('secret provider response'); }
    }) };
    expect(await readManagementPublication(accountKey, { database: broken })).toEqual({ status: 'unknown', observedRevision: 200 });
    expect(errorLog).not.toHaveBeenCalled();
    expect(warningLog).not.toHaveBeenCalled();
    errorLog.mockRestore(); warningLog.mockRestore();
  });

  it('fails closed for missing/corrupt headers and rejects nonnormalized tenant input before querying', async () => {
    await database.deleteDocument(state.accountPath(accountKey));
    expect(await readManagementPublication(accountKey)).toEqual({ status: 'unknown', observedRevision: 0 });
    await database.setDocument(state.accountPath(accountKey), { revision: 'corrupt' });
    expect(await readManagementPublication(accountKey)).toEqual({ status: 'unknown', observedRevision: 0 });
    for (const tenant of ['', 'UPPERCASE', 'foreign/account']) {
      await expect(readManagementPublication(tenant)).rejects.toMatchObject({ status: 403, code: 'MANAGEMENT_COMMAND_TENANT' });
    }
  });
});
