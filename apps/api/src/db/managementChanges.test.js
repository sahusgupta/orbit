import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(__filename);

function harness(revisions = 1, padding = '') {
  const nowMs = Date.now();
  const documents = new Map();
  documents.set('orbitAccountStates/feed-test', { revision: revisions, managementFeedStartRevision: 1, minimumPublishableRevision: 1 });
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('./managementChanges.js'), 'utf8'), {
    module, Buffer, Date,
    require(name) {
      if (name === './connection') return { firestoreDocumentId: encodeURIComponent, getDatabase: async () => ({ getDocument: async (path) => documents.get(path) || null }) };
      return require(name);
    }
  });
  const service = module.exports;
  for (let revision = 1; revision <= revisions; revision += 1) documents.set(service.changePath('feed-test', revision), {
    ...service.createChangeEvent('feed-test', revision, padding ? { kind: 'waitlist.arrive', operationId: `op-${revision}`, delta: { padding } } : undefined),
    expiresAt: { toMillis: () => nowMs + 60_000 }
  });
  return { service, documents, nowMs };
}

describe('bounded change feed provider boundary', () => {
  it('reads Firestore Timestamp expiry correctly and refuses expired or malformed provider timestamps', async () => {
    const { service, documents, nowMs } = harness();
    expect(await service.listManagementChanges('feed-test', 0, 50, nowMs)).toMatchObject({ nextRevision: 1, hasMore: false });
    const path = service.changePath('feed-test', 1);
    const event = documents.get(path);
    documents.set(path, { ...event, expiresAt: { toMillis: () => nowMs - 1 } });
    await expect(service.listManagementChanges('feed-test', 0, 50, nowMs)).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_REQUIRED' });
    documents.set(path, { ...event, expiresAt: { toMillis: () => NaN } });
    await expect(service.listManagementChanges('feed-test', 0, 50, nowMs)).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_REQUIRED' });
  });

  it('stops by complete page bytes, resumes contiguously, and respects the maximum event count', async () => {
    const { service, nowMs } = harness(60, 'x'.repeat(7_500));
    const first = await service.listManagementChanges('feed-test', 0, 50, nowMs);
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(262_144);
    expect(first.events.length).toBeLessThan(50);
    expect(first.hasMore).toBe(true);
    const second = await service.listManagementChanges('feed-test', first.nextRevision, 50, nowMs);
    expect(second.events[0].revision).toBe(first.nextRevision + 1);
    expect(second.nextRevision).toBe(60);
    expect(second.hasMore).toBe(false);
    const small = harness(60);
    expect((await small.service.listManagementChanges('feed-test', 0, 50, small.nowMs)).events).toHaveLength(50);
  });

  it('counts the publication descriptor inside the complete page budget and preserves contiguous continuation', async () => {
    const { service, documents, nowMs } = harness(50, 'x'.repeat(5_100));
    const first = await service.listManagementChanges('feed-test', 0, 50, nowMs);
    expect(first.events).toHaveLength(50);
    const slack = 262_144 - Buffer.byteLength(JSON.stringify(first));
    const last = documents.get(service.changePath('feed-test', 50));
    last.delta.padding += 'x'.repeat(slack);
    expect(Buffer.byteLength(JSON.stringify(last)) - Buffer.byteLength(JSON.stringify(last.expiresAt))).toBeLessThan(8_192);
    const exact = await service.listManagementChanges('feed-test', 0, 50, nowMs);
    expect(Buffer.byteLength(JSON.stringify(exact))).toBe(262_144);
    const observed = await service.listManagementChanges('feed-test', 0, 50, nowMs, { status: 'pending', observedRevision: 50 });
    expect(observed.publication).toEqual({ status: 'pending', observedRevision: 50 });
    expect(Buffer.byteLength(JSON.stringify(observed))).toBeLessThanOrEqual(262_144);
    expect(observed.events).toHaveLength(49);
    expect(observed.nextRevision).toBe(49);
    expect(observed.hasMore).toBe(true);
  });

  it('keeps valid events and reports unknown when the publication snapshot predates the feed header', async () => {
    const { service, nowMs } = harness(2);
    const page = await service.listManagementChanges('feed-test', 0, 50, nowMs, { status: 'published', observedRevision: 1 });
    expect(page.nextRevision).toBe(2);
    expect(page.publication).toEqual({ status: 'unknown', observedRevision: 1 });
    const unknown = await service.listManagementChanges('feed-test', 2, 50, nowMs, { status: 'unknown', observedRevision: 0 });
    expect(unknown.events).toEqual([]);
    expect(unknown.publication).toEqual({ status: 'unknown', observedRevision: 0 });
  });

  it('turns an unsupported typed event into a checkpoint marker for legacy readers without changing its stored revision or payload', async () => {
    const { service, documents, nowMs } = harness(2);
    const path = service.changePath('feed-test', 2);
    const event = service.createChangeEvent('feed-test', 2, { kind: 'profile.checkIn', operationId: 'profile-command', delta: { type: 'profile.checkIn', retained: 'private-typed-details' } });
    documents.set(path, { ...event, expiresAt: { toMillis: () => nowMs + 60_000 } });
    const legacy = await service.listManagementChanges('feed-test', 0, 50, nowMs, { status: 'pending', observedRevision: 2 });
    expect(legacy.events[1]).toEqual({ revision: 2, kind: 'checkpoint-required', createdAt: event.createdAt });
    expect(legacy.nextRevision).toBe(2);
    expect(legacy.publication).toEqual({ status: 'pending', observedRevision: 2 });
    expect(JSON.stringify(legacy)).not.toContain('private-typed-details');
    const typed = await service.listManagementChanges('feed-test', 1, 50, nowMs, undefined, ['waitlist.arrive', 'profile.checkIn']);
    expect(typed.events).toEqual([{ revision: 2, kind: 'profile.checkIn', createdAt: event.createdAt, operationId: 'profile-command', delta: event.delta }]);
    expect(documents.get(path).delta).toEqual(event.delta);
    expect(Buffer.byteLength(JSON.stringify(typed))).toBeLessThanOrEqual(262_144);
  });
});
