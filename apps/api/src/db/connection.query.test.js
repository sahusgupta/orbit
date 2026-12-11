import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(__filename);
function adminQueryHarness() {
  const calls = [];
  const snapshot = { docs: [{ id: 'one', data: () => ({ status: 'failed' }) }] };
  const query = {
    where(...args) { calls.push(['where', ...args]); return query; },
    orderBy(...args) { calls.push(['orderBy', ...args]); return query; },
    startAfter(...args) { calls.push(['startAfter', ...args]); return query; },
    limit(...args) { calls.push(['limit', ...args]); return query; },
    async get() { calls.push(['query.get']); return snapshot; }
  };
  const transaction = { async get(reference) { calls.push(['transaction.get', reference === query ? 'query' : reference]); return snapshot; } };
  const firestore = {
    collection: (path) => { calls.push(['collection', path]); return query; },
    doc: (path) => path,
    runTransaction: (operation) => operation(transaction)
  };
  const admin = { firestore: Object.assign(() => firestore, { FieldPath: { documentId: () => 'document-id-field' } }) };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('./connection.js'), 'utf8'), {
    module, Buffer, structuredClone, process: { env: { NODE_ENV: 'isolated-adapter-characterization' } },
    require(name) {
      if (name === '../services/firebaseAdmin') return { getAdminSdk: () => admin, getAdminApp: () => ({}), readServiceAccount: () => null };
      throw new Error(`Unexpected adapter dependency: ${name}`);
    }
  });
  return { connection: module.exports, calls };
}

describe('native Firestore adapter query characterization', () => {
  it('preserves tenant/status filters, explicit ordering, cursor, bounded limit and decoded result', async () => {
    const harness = adminQueryHarness();
    const database = await harness.connection.getDatabase();
    const result = await database.queryCollection('orbitPublicationOutbox', {
      filters: [{ field: 'accountKey', op: '==', value: 'synthetic' }, { field: 'status', op: 'in', value: ['pending', 'failed'] }],
      orders: [{ field: '__name__', direction: 'desc' }], startAfter: ['cursor'], limit: 1
    });
    expect(result).toEqual([{ id: 'one', data: { status: 'failed' } }]);
    expect(harness.calls).toEqual([
      ['collection', 'orbitPublicationOutbox'], ['where', 'accountKey', '==', 'synthetic'], ['where', 'status', 'in', ['pending', 'failed']],
      ['orderBy', 'document-id-field', 'desc'], ['startAfter', 'cursor'], ['limit', 1], ['query.get']
    ]);
  });

  it('keeps the existing default document ordering and finite default/minimum limit', async () => {
    const harness = adminQueryHarness();
    const database = await harness.connection.getDatabase();
    await database.queryCollection('orbitPublicationOutbox');
    expect(harness.calls).toEqual([['collection', 'orbitPublicationOutbox'], ['orderBy', 'document-id-field', 'asc'], ['limit', 100], ['query.get']]);
    harness.calls.length = 0;
    await database.queryCollection('orbitPublicationOutbox', { limit: -1 });
    expect(harness.calls).toContainEqual(['limit', 1]);
  });

  it('executes bounded queries through native transaction.get so documents and queries share its snapshot', async () => {
    const harness = adminQueryHarness();
    const database = await harness.connection.getDatabase();
    const result = await database.runTransaction((transaction) => transaction.queryCollection('orbitPublicationOutbox', {
      filters: [{ field: 'accountKey', op: '==', value: 'synthetic' }, { field: 'status', op: '==', value: 'failed' }], limit: 1
    }));
    expect(result).toEqual([{ id: 'one', data: { status: 'failed' } }]);
    expect(harness.calls).toEqual([
      ['collection', 'orbitPublicationOutbox'], ['where', 'accountKey', '==', 'synthetic'], ['where', 'status', '==', 'failed'],
      ['orderBy', 'document-id-field', 'asc'], ['limit', 1], ['transaction.get', 'query']
    ]);
  });
});
