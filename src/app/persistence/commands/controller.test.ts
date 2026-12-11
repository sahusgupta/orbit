import { describe, expect, it } from 'vitest';
import { managementChangesProtocol, managementCommandProtocol, type ManagementChangeEvent, type ManagementCommandAcknowledgement,
  type ManagementCommandContext, type ManagementCommandTransport, type ManagementProjectionUpdate, type WaitlistArrivalCommand, type WaitlistArrivalDelta } from '../../../domain/managementCommands';
import { createManagementCommandController, type ManagementCommandStatus } from './controller';
import { createManagementCommandJournal, type ManagementCommandJournal } from './journal';
import { commandRecord, isArrivalProjection, ManagementCommandError } from './protocol';
import { maximumCanonicalCommandProofs, maximumCommandQueueBytes, maximumPendingCommands, type CommandScopeHead, type CommandCipher, type ManagementCommandBackend } from './storage';

const initialTime = Date.parse('2026-11-03T12:00:00.000Z');
const context = (): ManagementCommandContext => ({ accountKey: 'command-fixture', principalId: 'stable-license\u0000staff@example.test', authenticated: true, baselineRevision: 1, stableIdentity: true });
const input = (interestId = 'interest-one', operationId = `arrival:${interestId}`) => ({ interestId, operationId,
  precondition: { status: 'Interested' as const, gameId: 'game-one', profileId: `profile:${interestId}`, timestamp: new Date(initialTime).toISOString() } });

function durableStore() {
  const heads = new Map<string, CommandScopeHead>();
  const records = new Map<string, Map<string, CommandCipher>>();
  let key: CryptoKey | undefined;
  let quotaFailure = false;
  const backend: ManagementCommandBackend = {
    getKey: async () => key, ensureKey: async (candidate) => key ??= candidate,
    head: async (scope) => structuredClone(heads.get(scope)),
    heads: async () => [...heads].map(([scope, head]) => ({ scope, head: structuredClone(head) })),
    get: async (scope, recordKey) => structuredClone(records.get(scope)?.get(recordKey)),
    list: async (scope, prefix) => [...(records.get(scope) ?? new Map<string, CommandCipher>())]
      .filter(([key]) => !prefix || key.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })),
    commit: async (scope, version, head, puts, deletes) => {
      if (quotaFailure) throw new DOMException('Synthetic disk quota failure.', 'QuotaExceededError');
      const current = heads.get(scope);
      if ((current?.version ?? null) !== version) return false;
      const pending = [...heads.values()].reduce((sum, row) => sum + row.pendingCount, 0) - (current?.pendingCount ?? 0) + head.pendingCount;
      const bytes = [...heads.values()].reduce((sum, row) => sum + row.byteCount, 0) - (current?.byteCount ?? 0) + head.byteCount;
      if (pending > maximumPendingCommands || bytes > maximumCommandQueueBytes) throw new ManagementCommandError('COMMAND_QUEUE_CAPACITY', 'Synthetic queue capacity reached.');
      const scoped = records.get(scope) ?? new Map<string, CommandCipher>();
      for (const row of puts) scoped.set(row.key, structuredClone(row.value));
      for (const deleted of deletes) scoped.delete(deleted);
      records.set(scope, scoped); heads.set(scope, structuredClone(head)); return true;
    }
  };
  return { backend, heads, records, setQuotaFailure: (value: boolean) => { quotaFailure = value; } };
}

function server() {
  let revision = 1;
  let effects = 0;
  let loseNext = false;
  let executeFailure: { ok: false; httpStatus: number; retryAfterMs?: number } | undefined;
  let feedTransform: ((events: ManagementChangeEvent[]) => ManagementChangeEvent[]) | undefined;
  let forceCheckpoint = false;
  let conflictInterest = '';
  const arrived = new Set<string>();
  const events: ManagementChangeEvent[] = [];
  const receipts = new Map<string, ManagementCommandAcknowledgement>();
  const sent: WaitlistArrivalCommand[] = [];
  const transport: ManagementCommandTransport = {
    execute: async (command) => {
      if (command.type !== 'waitlist.arrive') throw new Error('This arrival fixture cannot execute a profile check-in.');
      sent.push(structuredClone(command));
      if (executeFailure) return executeFailure;
      const duplicate = receipts.get(command.operationId);
      if (duplicate) return { ...duplicate, duplicate: true };
      if (command.interestId === conflictInterest) {
        const ack: ManagementCommandAcknowledgement = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey,
          operationId: command.operationId, status: 'conflict', revision, duplicate: false, code: 'COMMAND_ENTITY_CONFLICT' };
        receipts.set(command.operationId, ack); return ack;
      }
      if (arrived.has(command.interestId)) {
        const ack: ManagementCommandAcknowledgement = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey,
          operationId: command.operationId, status: 'committed', revision, duplicate: false, noop: true };
        receipts.set(command.operationId, ack); return ack;
      }
      revision += 1; effects += 1; arrived.add(command.interestId);
      const timestamp = new Date(initialTime + revision * 1000).toISOString();
      const delta: WaitlistArrivalDelta = { type: 'waitlist.arrive', interestId: command.interestId, gameId: command.precondition.gameId,
        profileId: command.precondition.profileId, status: 'Arrived', timestamp, arrivedAt: timestamp, manualEdits: { status: timestamp } };
      const ack: ManagementCommandAcknowledgement = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey,
        operationId: command.operationId, status: 'committed', revision, duplicate: false, delta, publication: { status: 'failed' } };
      receipts.set(command.operationId, ack); events.push({ kind: 'waitlist.arrive', revision, operationId: command.operationId, delta });
      if (loseNext) { loseNext = false; throw new Error('Synthetic response lost after commit.'); }
      return ack;
    },
    changes: async (afterRevision) => {
      if (forceCheckpoint) { forceCheckpoint = false; return { ok: false, httpStatus: 409, checkpointRequired: true, code: 'COMMAND_CHECKPOINT_REQUIRED' }; }
      const page = events.filter((event) => event.revision > afterRevision);
      const visible = feedTransform ? feedTransform(structuredClone(page)) : page;
      return { ok: true, protocol: managementChangesProtocol, accountKey: 'command-fixture', afterRevision, currentRevision: revision,
        nextRevision: page.at(-1)?.revision ?? afterRevision, hasMore: false, events: visible };
    },
    lookup: async (id) => receipts.get(id) ?? { ok: false, httpStatus: 404 },
    cancel: async (command) => {
      const existing = receipts.get(command.operationId);
      if (existing) return { ...existing, duplicate: true };
      const ack: ManagementCommandAcknowledgement = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey,
        operationId: command.operationId, status: 'cancelled', revision, duplicate: false, code: 'COMMAND_CANCELLED' };
      receipts.set(command.operationId, ack); return ack;
    }
  };
  return { transport, sent, receipts, events, get revision() { return revision; }, get effects() { return effects; },
    loseAcknowledgement: () => { loseNext = true; }, failExecute: (value?: typeof executeFailure) => { executeFailure = value; },
    conflict: (interestId: string) => { conflictInterest = interestId; }, transformFeed: (value?: typeof feedTransform) => { feedTransform = value; },
    requireCheckpoint: () => { forceCheckpoint = true; },
    checkpointMarker: () => { revision += 1; events.push({ kind: 'checkpoint-required', revision }); } };
}

async function fixture(options: { store?: ReturnType<typeof durableStore>; api?: ReturnType<typeof server>; ctx?: ManagementCommandContext } = {}) {
  const store = options.store ?? durableStore();
  const api = options.api ?? server();
  const ctx = options.ctx ?? context();
  let now = initialTime;
  let checkpoints = 0;
  const projections: ManagementProjectionUpdate[] = [];
  const statuses: ManagementCommandStatus[] = [];
  const controller = await createManagementCommandController({ backend: store.backend, transport: api.transport, getContext: () => ctx,
    now: () => now, random: () => 0.5, autoReplay: false,
    onStatus: (status) => { statuses.push(status); },
    onProjection: (update) => { projections.push(structuredClone(update)); },
    recoverCheckpoint: async () => { checkpoints += 1; ctx.baselineRevision = api.revision; return { revision: api.revision }; } });
  await controller.initialize();
  return { controller, store, api, ctx, projections, statuses, advance: (milliseconds: number) => { now += milliseconds; }, get checkpoints() { return checkpoints; } };
}

async function enqueueJournal(journal: ManagementCommandJournal, ctx: ManagementCommandContext, interestId: string) {
  const selected = input(interestId);
  const command: WaitlistArrivalCommand = { protocol: managementCommandProtocol, accountKey: ctx.accountKey, operationId: selected.operationId,
    type: 'waitlist.arrive', interestId, precondition: selected.precondition };
  return journal.enqueue(command, { operationId: command.operationId, interestId,
    before: { status: command.precondition.status, timestamp: command.precondition.timestamp }, delta: { type: 'waitlist.arrive', interestId,
      gameId: command.precondition.gameId, profileId: command.precondition.profileId, status: 'Arrived', arrivedAt: command.precondition.timestamp,
      timestamp: command.precondition.timestamp, manualEdits: { status: command.precondition.timestamp } } });
}

describe('durable bounded arrival command workflow', () => {
  it('atomically preserves bounded intent and its provisional projection without accessing retained whole-venue state', async () => {
    const ctx = context();
    Object.defineProperty(ctx, 'retainedAppState', { enumerable: true, get: () => { throw new Error('Whole venue serialization is forbidden.'); } });
    const test = await fixture({ ctx });
    expect(await test.controller.enqueueArrival(input())).toMatchObject({ queued: true, provisional: true });
    expect(test.api.sent).toEqual([]);
    expect((await test.controller.journal.operations())[0]).toMatchObject({ state: 'pending', projection: { delta: { status: 'Arrived' } } });
    const stored = [...test.store.records.values()][0];
    expect([...stored.keys()].filter((key) => key.startsWith('command:'))).toHaveLength(1);
    expect([...stored.keys()].filter((key) => key.startsWith('projection:'))).toHaveLength(1);
    expect(test.controller.getSnapshotAdmission().pending).toBe(true);
    await test.controller.replay();
    expect(test.api.sent).toHaveLength(1);
    expect(new TextEncoder().encode(JSON.stringify(test.api.sent[0])).length).toBeLessThan(16384);
    expect(test.api.effects).toBe(1);
    expect(test.controller.getSnapshotAdmission()).toEqual({ ready: true, pending: false, revision: 2 });
  });

  it('restores offline intent across recreation and safely resolves a committed response lost before acknowledgement', async () => {
    const store = durableStore(); const api = server();
    const first = await fixture({ store, api });
    await first.controller.enqueueArrival(input());
    first.controller.dispose();
    const restarted = await fixture({ store, api, ctx: context() });
    expect(restarted.projections.at(-1)?.overlays).toHaveLength(1);
    api.loseAcknowledgement();
    await restarted.controller.replay();
    expect(api.effects).toBe(1);
    // The ordered feed itself acknowledges a lost business response.
    expect((await restarted.controller.journal.get('arrival:interest-one'))?.state).toBe('applied');
    await restarted.controller.replay();
    expect(api.effects).toBe(1);
    expect(api.sent.every((command) => command.operationId === 'arrival:interest-one')).toBe(true);
  });

  it('orders same-entity dependencies while unrelated operations continue past a permanent conflict', async () => {
    const test = await fixture();
    test.api.conflict('blocked');
    await test.controller.enqueueArrival(input('blocked', 'blocked:first'));
    await test.controller.enqueueArrival(input('blocked', 'blocked:dependent'));
    await test.controller.enqueueArrival(input('unrelated', 'unrelated:one'));
    await test.controller.replay();
    const records = await test.controller.journal.operations();
    expect(records.find((row) => row.command.operationId === 'blocked:dependent')).toMatchObject({ dependencies: ['blocked:first'], state: 'conflict', error: 'COMMAND_DEPENDENCY_BLOCKED' });
    expect(records.find((row) => row.command.operationId === 'unrelated:one')?.state).toBe('applied');
    expect(test.api.sent.map((command) => command.operationId)).not.toContain('blocked:dependent');
    expect(test.api.effects).toBe(1);
  });

  it('deduplicates reordered feed events and recovers a gap without discarding queued intent', async () => {
    const test = await fixture();
    await test.controller.enqueueArrival(input('one'));
    await test.controller.enqueueArrival(input('two'));
    test.api.transformFeed((events) => events.length ? [...events].reverse().concat(events[0]) : events);
    await test.controller.replay();
    expect(test.controller.getSnapshotAdmission()).toEqual({ ready: true, pending: false, revision: 3 });
    expect(test.api.effects).toBe(2);
    await test.controller.enqueueArrival(input('retained'));
    test.api.transformFeed((events) => events.filter((event) => event.revision !== 4));
    await test.controller.replay();
    expect(test.checkpoints).toBe(1);
    expect((await test.controller.journal.get('arrival:retained'))?.state).toBe('applied');
    expect(test.api.effects).toBe(3);
  });

  it('retains wrong-account/user work and pauses authentication without replaying under another principal', async () => {
    const test = await fixture();
    await test.controller.enqueueArrival(input());
    test.api.failExecute({ ok: false, httpStatus: 401 });
    await test.controller.replay();
    const sent = test.api.sent.length;
    await test.controller.replay();
    expect(test.api.sent).toHaveLength(sent);
    expect((await test.controller.journal.get('arrival:interest-one'))?.state).toBe('auth-paused');
    test.ctx.principalId = 'another-account';
    await expect(test.controller.enqueueArrival(input('another'))).rejects.toMatchObject({ code: 'COMMAND_PRINCIPAL_MISMATCH' });
    await expect(createManagementCommandJournal({ backend: test.store.backend, context: { ...context(), principalId: 'another-account' } }))
      .rejects.toMatchObject({ code: 'COMMAND_PRINCIPAL_MISMATCH' });
    test.ctx.principalId = context().principalId;
    test.api.failExecute();
    await test.controller.resumeAfterSignIn();
    expect(test.api.effects).toBe(1);
  });

  it('uses bounded retry delays and Retry-After without duplicate effects or permanent-error retry storms', async () => {
    const test = await fixture();
    await test.controller.enqueueArrival(input());
    test.api.failExecute({ ok: false, httpStatus: 429, retryAfterMs: 10000 });
    await test.controller.replay();
    expect(test.api.sent).toHaveLength(1);
    test.advance(9999); await test.controller.replay();
    expect(test.api.sent).toHaveLength(1);
    test.advance(1); test.api.failExecute({ ok: false, httpStatus: 503 }); await test.controller.replay();
    expect(test.api.sent).toHaveLength(2);
    test.advance(1999); await test.controller.replay(); expect(test.api.sent).toHaveLength(2);
    test.advance(1); test.api.failExecute(); await test.controller.replay();
    expect(test.api.effects).toBe(1);
  });

  it('never claims enqueue after quota failure and preserves already protected operations', async () => {
    const test = await fixture();
    await test.controller.enqueueArrival(input());
    const before = await test.controller.journal.operations();
    test.store.setQuotaFailure(true);
    await expect(test.controller.enqueueArrival(input('second'))).rejects.toMatchObject({ name: 'QuotaExceededError' });
    expect(await test.controller.journal.operations()).toEqual(before);
    expect(test.api.sent).toEqual([]);
  });

  it('requires a server cancellation receipt and retains the original command record', async () => {
    const test = await fixture();
    await test.controller.enqueueArrival(input());
    await test.controller.cancel('arrival:interest-one');
    expect((await test.controller.journal.get('arrival:interest-one'))?.state).toBe('cancelled');
    expect(test.projections.at(-1)?.overlays).toEqual([]);
    expect(test.api.receipts.get('arrival:interest-one')?.status).toBe('cancelled');
    await test.controller.replay();
    expect(test.api.effects).toBe(0);
  });

  it('handles a semantic noop without manufacturing absent arrival fields or a second publication', async () => {
    const test = await fixture();
    await test.controller.enqueueArrival(input()); await test.controller.replay();
    const published = test.api.receipts.get('arrival:interest-one')!;
    test.api.receipts.set(published.operationId, { ...published, publication: { status: 'published' } }); await test.controller.refreshPublication();
    await test.controller.enqueueArrival(input('interest-one', 'arrival:second-noop')); await test.controller.replay();
    expect(test.api.effects).toBe(1);
    expect(test.api.events).toHaveLength(1);
    expect(test.api.receipts.get('arrival:second-noop')).toMatchObject({ noop: true, status: 'committed' });
    expect(test.api.receipts.get('arrival:second-noop')).not.toHaveProperty('delta');
    expect(test.controller.getSnapshotAdmission().pending).toBe(false);
    expect(test.statuses.at(-1)?.publicationDelayed).toBe(false);
  });

  it('retains all 1000 queued commands and rejects only the command that cannot fit', async () => {
    const store = durableStore();
    const journal = await createManagementCommandJournal({ backend: store.backend, context: context(), now: () => initialTime });
    for (let index = 0; index < maximumPendingCommands; index += 1) {
      const selected = input(`capacity-${index}`);
      const command: WaitlistArrivalCommand = { protocol: managementCommandProtocol, accountKey: context().accountKey, type: 'waitlist.arrive',
        operationId: selected.operationId, interestId: selected.interestId, precondition: selected.precondition };
      await journal.enqueue(command, { operationId: command.operationId, interestId: command.interestId,
        before: { status: command.precondition.status, timestamp: command.precondition.timestamp },
        delta: { type: 'waitlist.arrive', interestId: command.interestId, gameId: command.precondition.gameId,
          profileId: command.precondition.profileId, status: 'Arrived', timestamp: command.precondition.timestamp,
          arrivedAt: command.precondition.timestamp, manualEdits: { status: command.precondition.timestamp } } });
    }
    const selected = input('capacity-overflow');
    const command: WaitlistArrivalCommand = { protocol: managementCommandProtocol, accountKey: context().accountKey, type: 'waitlist.arrive', operationId: selected.operationId, interestId: selected.interestId, precondition: selected.precondition };
    await expect(journal.enqueue(command, { operationId: command.operationId, interestId: command.interestId,
      before: { status: command.precondition.status, timestamp: command.precondition.timestamp },
      delta: { type: 'waitlist.arrive', interestId: command.interestId, gameId: command.precondition.gameId, profileId: command.precondition.profileId,
        status: 'Arrived', timestamp: command.precondition.timestamp, arrivedAt: command.precondition.timestamp, manualEdits: { status: command.precondition.timestamp } } }))
      .rejects.toMatchObject({ code: 'COMMAND_QUEUE_CAPACITY' });
    expect(await journal.operations()).toHaveLength(1000);
    expect((await journal.state()).pendingCount).toBe(1000);
  }, 20000);

  it('reconstructs a proven cached checkpoint plus committed deltas and pending overlays while offline after restart', async () => {
    const store = durableStore(); const api = server();
    const first = await fixture({ store, api });
    await first.controller.enqueueArrival(input('committed-B')); await first.controller.replay();
    await first.controller.enqueueArrival(input('offline-A')); first.controller.dispose();
    api.transport.changes = async () => ({ ok: false, httpStatus: 0 });
    const updates: ManagementProjectionUpdate[] = [];
    let canonicalRevision = 1;
    const restarted = await createManagementCommandController({ backend: store.backend, transport: api.transport,
      getContext: context, autoReplay: false, now: () => initialTime,
      onProjection: (update) => {
        for (const event of update.canonical) { expect(event.revision).toBe(canonicalRevision + 1); canonicalRevision = event.revision; }
        expect(update.cursor).toBe(canonicalRevision); updates.push(update);
      }, recoverCheckpoint: async () => { throw new Error('Offline checkpoint unavailable.'); } });
    await restarted.initialize();
    expect(canonicalRevision).toBe(2);
    expect(updates[0].canonical[0]).toMatchObject({ delta: { type: 'waitlist.arrive', interestId: 'committed-B' } });
    expect(updates.at(-1)?.overlays.filter(isArrivalProjection).map((row) => row.interestId)).toEqual(['offline-A']);
    expect((await restarted.journal.get('arrival:offline-A'))?.state).toBe('pending');
    expect(restarted.getSnapshotAdmission()).toEqual({ ready: false, pending: true, revision: 2 });
    expect(api.sent).toHaveLength(1);
  });

  it('retains visible pending descriptors when a matching checkpoint cannot be proved offline', async () => {
    const test = await fixture(); await test.controller.enqueueArrival(input()); test.controller.dispose();
    let latestPending = -1; let projections = 0;
    const restarted = await createManagementCommandController({ backend: test.store.backend, transport: test.api.transport,
      getContext: () => ({ ...context(), baselineRevision: 0 }), autoReplay: false,
      onStatus: (status) => { latestPending = status.pendingCount; }, onProjection: () => { projections += 1; },
      recoverCheckpoint: async () => { throw new Error('Offline.'); } });
    await expect(restarted.initialize()).rejects.toThrow('Offline.');
    expect(latestPending).toBe(1); expect(projections).toBe(0);
    expect(restarted.getSnapshotAdmission()).toMatchObject({ ready: false, pending: true });
    expect((await restarted.journal.operations())[0].command.operationId).toBe('arrival:interest-one');
  });

  it('repairs a renderer projection failure after a durable feed cursor before allowing any snapshot', async () => {
    const store = durableStore(); const api = server(); let now = initialTime; let revision = 1; let checkpointCount = 0; let rejectNext = true;
    const controller = await createManagementCommandController({ backend: store.backend, transport: api.transport, getContext: context,
      now: () => now, random: () => 0.5, autoReplay: false,
      onProjection: (update) => {
        if (update.canonical.length && rejectNext) { rejectNext = false; throw new ManagementCommandError('COMMAND_FEED_GAP', 'Synthetic projection failure.'); }
        for (const event of update.canonical) { if (event.revision !== revision + 1) throw new ManagementCommandError('COMMAND_FEED_GAP', 'Missing canonical event.'); revision = event.revision; }
        if (update.cursor !== revision) throw new ManagementCommandError('COMMAND_FEED_GAP', 'Cursor advanced before projection.');
      }, recoverCheckpoint: async () => { checkpointCount += 1; revision = api.revision; return { revision }; } });
    await controller.initialize(); await controller.enqueueArrival(input()); await controller.replay();
    expect((await controller.journal.state()).cursor).toBe(2); expect(revision).toBe(1);
    expect(controller.getSnapshotAdmission().ready).toBe(false);
    now += 10_000; await controller.replay();
    expect(checkpointCount).toBe(1); expect(revision).toBe(2);
    expect(controller.getSnapshotAdmission()).toEqual({ ready: true, pending: false, revision: 2 });
    expect(api.effects).toBe(1);
  });

  it('looks up an incompatible startup overlay and preserves a later seated canonical state after lost acknowledgement', async () => {
    const test = await fixture(); await test.controller.enqueueArrival(input());
    const original = (await test.controller.journal.operations())[0].command;
    if (original.type !== 'waitlist.arrive') throw new Error('The fixture must retain an arrival.');
    await test.api.transport.execute(original); test.api.checkpointMarker(); test.controller.dispose();
    let projectedOverlays = -1;
    const restarted = await createManagementCommandController({ backend: test.store.backend, transport: test.api.transport,
      getContext: () => ({ ...context(), baselineRevision: 3 }), autoReplay: false,
      onProjection: (update) => {
        const overlay = update.overlays.find((row) => isArrivalProjection(row) && row.interestId === original.interestId);
        if (overlay) throw Object.assign(new ManagementCommandError('COMMAND_ENTITY_CHANGED', 'The player is now seated.'), { operationId: overlay.operationId });
        projectedOverlays = update.overlays.length;
      }, recoverCheckpoint: async () => ({ revision: 3 }) });
    await restarted.initialize();
    expect(projectedOverlays).toBe(0);
    expect((await restarted.journal.get(original.operationId))?.state).toBe('applied');
    expect(test.api.sent).toHaveLength(1); expect(test.api.effects).toBe(1);
    expect(restarted.getSnapshotAdmission()).toEqual({ ready: true, pending: false, revision: 3 });
  });

  it('isolates an incompatible unknown startup arrival while unrelated retained work can continue', async () => {
    const test = await fixture(); await test.controller.enqueueArrival(input('changed')); await test.controller.enqueueArrival(input('safe')); test.controller.dispose();
    const restarted = await createManagementCommandController({ backend: test.store.backend, transport: test.api.transport,
      getContext: context, autoReplay: false,
      onProjection: (update) => {
        const overlay = update.overlays.find((row) => isArrivalProjection(row) && row.interestId === 'changed');
        if (overlay) throw Object.assign(new ManagementCommandError('COMMAND_ENTITY_CHANGED', 'The player is now seated.'), { operationId: overlay.operationId });
      }, recoverCheckpoint: async () => ({ revision: test.api.revision }) });
    await restarted.initialize(); await restarted.replay();
    expect((await restarted.journal.get('arrival:changed'))?.state).toBe('conflict');
    expect((await restarted.journal.get('arrival:safe'))?.state).toBe('applied');
    expect(test.api.sent.map((row) => row.interestId)).toEqual(['safe']);
  });

  it('exports only encrypted bounded recovery data and rejects a wrong password or principal without changing local intent', async () => {
    const source = await fixture(); await source.controller.enqueueArrival(input());
    const passphrase = 'synthetic recovery passphrase';
    const bundle = await source.controller.exportProtected(passphrase);
    expect(bundle).not.toContain('interest-one'); expect(bundle).not.toContain(context().principalId); expect(bundle).not.toContain(context().accountKey);
    const storedCiphertext = [...source.store.records.values()].flatMap((scope) => [...scope.values()]).map((cipher) => new TextDecoder().decode(cipher.ciphertext)).join('');
    expect(storedCiphertext).not.toContain('interest-one');
    const target = await fixture(); await target.controller.enqueueArrival(input('existing'));
    const before = await target.controller.journal.operations();
    await expect(target.controller.importProtected(bundle, 'incorrect password')).rejects.toMatchObject({ code: 'COMMAND_RECOVERY_UNVERIFIED' });
    expect(await target.controller.journal.operations()).toEqual(before);
    const foreign = await fixture({ ctx: { ...context(), principalId: 'other-license\u0000other@example.test' } });
    await expect(foreign.controller.importProtected(bundle, passphrase)).rejects.toMatchObject({ code: 'COMMAND_RECOVERY_IDENTITY' });
    expect(await foreign.controller.journal.operations()).toEqual([]);
  }, 15000);

  it('atomically merges recovery without promoting its cursor or trusting receipts and never blindly replays imported unknown work', async () => {
    const source = await fixture(); await source.controller.enqueueArrival(input());
    const passphrase = 'synthetic recovery passphrase'; const bundle = await source.controller.exportProtected(passphrase);
    const target = await fixture();
    expect(await target.controller.importProtected(bundle, passphrase)).toEqual({ imported: 1, alreadyPresent: 0 });
    expect(await target.controller.importProtected(bundle, passphrase)).toEqual({ imported: 0, alreadyPresent: 1 });
    expect((await target.controller.journal.get('arrival:interest-one'))).toMatchObject({ state: 'verify-import', needsReceiptVerification: true });
    expect(target.projections.at(-1)?.overlays).toEqual([]);
    expect((await target.controller.journal.state()).cursor).toBe(1);
    await target.controller.replay();
    expect(target.api.sent).toEqual([]);
    expect((await target.controller.journal.get('arrival:interest-one'))?.state).toBe('conflict');
    expect(target.controller.getSnapshotAdmission().pending).toBe(true);
    const rollback = await fixture(); rollback.store.setQuotaFailure(true);
    await expect(rollback.controller.importProtected(bundle, passphrase)).rejects.toMatchObject({ name: 'QuotaExceededError' });
    expect(await rollback.controller.journal.operations()).toEqual([]);
  }, 15000);

  it('retains a mismatched acknowledgement and its provisional intent until an authenticated receipt or feed reconciles it', async () => {
    const test = await fixture(); const execute = test.api.transport.execute; const changes = test.api.transport.changes;
    test.api.transport.execute = async (command) => ({ ...await execute(command) as object, accountKey: 'wrong-venue' });
    test.api.transport.changes = async () => ({ ok: false, httpStatus: 0 });
    await test.controller.enqueueArrival(input()); await test.controller.replay();
    expect((await test.controller.journal.get('arrival:interest-one'))).toMatchObject({ state: 'conflict', error: 'COMMAND_ACK_MISMATCH' });
    expect(test.projections.at(-1)?.overlays).toHaveLength(1);
    expect(test.controller.getSnapshotAdmission()).toMatchObject({ ready: false, pending: true });
    test.api.transport.changes = changes; test.advance(1000);
    await test.controller.lookup('arrival:interest-one');
    expect((await test.controller.journal.get('arrival:interest-one'))?.state).toBe('applied');
    expect(test.api.effects).toBe(1);
  });

  it('limits independent sends to two and preserves cancellation against an execute that arrives late', async () => {
    const test = await fixture(); const execute = test.api.transport.execute;
    let release!: () => void; const held = new Promise<void>((resolve) => { release = resolve; });
    let firstTwo!: () => void; const started = new Promise<void>((resolve) => { firstTwo = resolve; });
    let active = 0; let maximum = 0;
    test.api.transport.execute = async (command) => {
      active += 1; maximum = Math.max(active, maximum); if (active === 2) firstTwo();
      await held;
      try { return await execute(command); } finally { active -= 1; }
    };
    await test.controller.enqueueArrival(input('late')); await test.controller.enqueueArrival(input('parallel')); await test.controller.enqueueArrival(input('third'));
    const sending = test.controller.replay(); await started;
    expect(maximum).toBe(2); expect(test.api.sent).toHaveLength(0);
    await test.controller.cancel('arrival:late');
    release(); await sending;
    expect(maximum).toBe(2); expect(test.api.effects).toBe(2);
    expect(test.api.receipts.get('arrival:late')?.status).toBe('cancelled');
    expect((await test.controller.journal.get('arrival:late'))?.state).toBe('cancelled');
  });

  it('keeps publication recovery separate from immutable business acknowledgement and does not resend the arrival', async () => {
    const test = await fixture(); await test.controller.enqueueArrival(input()); await test.controller.replay();
    const original = test.api.receipts.get('arrival:interest-one')!;
    test.api.receipts.set(original.operationId, { ...original, publication: { status: 'published' } });
    await test.controller.refreshPublication();
    expect((await test.controller.journal.get(original.operationId))?.acknowledgement?.publication?.status).toBe('published');
    expect(test.api.sent).toHaveLength(1); expect(test.api.effects).toBe(1);
    expect(test.controller.getSnapshotAdmission()).toMatchObject({ ready: true, pending: false });
  });

  it('rejects a protected recovery projection targeting a different entity before any merge commits', async () => {
    const source = await fixture(); await source.controller.enqueueArrival(input());
    const passphrase = 'synthetic recovery passphrase';
    const { decryptCommandRecovery, encryptCommandRecovery } = await import('./recovery');
    const exported = await source.controller.exportProtected(passphrase);
    const value = await decryptCommandRecovery(exported, passphrase, crypto);
    if (typeof value !== 'object' || value === null || !('operations' in value) || !Array.isArray(value.operations)) throw new Error('Fixture recovery missing operations.');
    const [operation] = value.operations;
    if (!commandRecord(operation) || !commandRecord(operation.projection) || !commandRecord(operation.projection.delta)) throw new Error('Fixture recovery is not an arrival.');
    operation.projection.delta.profileId = 'different-profile';
    const changed = await encryptCommandRecovery(value, passphrase, crypto);
    const target = await fixture();
    await expect(target.controller.importProtected(changed, passphrase)).rejects.toMatchObject({ code: 'COMMAND_STORAGE_INVALID' });
    expect(await target.controller.journal.operations()).toEqual([]);
  }, 15000);

  it('retains cancellation intent through authentication failure and restart instead of executing the original arrival', async () => {
    const test = await fixture(); await test.controller.enqueueArrival(input());
    const cancel = test.api.transport.cancel; let cancellations = 0;
    test.api.transport.cancel = async () => { cancellations += 1; return { ok: false, httpStatus: 401 }; };
    await test.controller.cancel('arrival:interest-one');
    expect((await test.controller.journal.get('arrival:interest-one'))?.state).toBe('cancel-requested');
    expect(test.statuses.at(-1)?.authRequired).toBe(true);
    test.controller.dispose(); test.api.transport.cancel = async (command) => { cancellations += 1; return cancel(command); };
    const restarted = await fixture({ store: test.store, api: test.api }); restarted.advance(1000);
    await restarted.controller.resumeAfterSignIn();
    expect(cancellations).toBe(2); expect(test.api.sent).toEqual([]); expect(test.api.effects).toBe(0);
    expect((await restarted.controller.journal.get('arrival:interest-one'))?.state).toBe('cancelled');
  });

  it('retains bounded tenant publication evidence after its receipt is compacted and replaces it only with a verified aggregate', async () => {
    const test = await fixture(); await test.controller.enqueueArrival(input()); await test.controller.replay();
    const original = (await test.controller.journal.operations())[0];
    for (let index = 0; index < 130; index += 1) {
      const command = { ...original.command, operationId: `compaction:${index}` };
      await test.controller.journal.enqueue(command, { ...original.projection, operationId: command.operationId });
      await test.controller.journal.update(command.operationId, (row) => ({ ...row, state: 'applied', acknowledgement: {
        ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey, operationId: command.operationId,
        status: 'committed', revision: 2, duplicate: false, noop: true } }));
    }
    await test.controller.journal.compactCompletedReceipts();
    expect(await test.controller.journal.operations()).toHaveLength(128);
    expect(await test.controller.journal.get(original.command.operationId)).toBeUndefined();
    await test.controller.catchUp();
    expect(test.statuses.at(-1)).toMatchObject({ publicationStatus: 'failed', publicationDelayed: true });
    const changes = test.api.transport.changes;
    test.api.transport.changes = async (afterRevision, limit) => {
      const page = await changes(afterRevision, limit);
      if (typeof page !== 'object' || page === null) throw new Error('Fixture feed unavailable.');
      return { ...page, publication: { status: 'published', observedRevision: 2 } };
    };
    await test.controller.catchUp();
    expect(test.statuses.at(-1)).toMatchObject({ publicationStatus: 'published', publicationDelayed: false });
    expect((await test.controller.journal.state()).publication).toEqual({ status: 'published', observedRevision: 2 });
    test.api.transport.changes = async (afterRevision, limit) => {
      const page = await changes(afterRevision, limit);
      if (typeof page !== 'object' || page === null) throw new Error('Fixture feed unavailable.');
      return { ...page, publication: { status: 'published', observedRevision: 1 } };
    };
    await test.controller.catchUp();
    expect(test.statuses.at(-1)?.publicationStatus).toBe('published'); // Older observations cannot overwrite newer evidence.
    expect(test.api.sent).toHaveLength(1);
  }, 20000);

  it('uses a newer publication observation as a catch-up requirement without inventing an applied room cursor', async () => {
    const test = await fixture(); const changes = test.api.transport.changes;
    test.api.transport.changes = async (afterRevision, limit) => {
      const page = await changes(afterRevision, limit);
      if (typeof page !== 'object' || page === null) throw new Error('Fixture feed unavailable.');
      return { ...page, publication: { status: 'pending', observedRevision: 2 } };
    };
    await test.controller.catchUp();
    expect(test.controller.getSnapshotAdmission()).toEqual({ ready: false, pending: false, revision: 1 });
    expect((await test.controller.journal.state()).cursor).toBe(1);
    expect(test.statuses.at(-1)).toMatchObject({ publicationStatus: 'pending', publicationDelayed: true });
  });

  it('retries the exact orphan sending intent after local storage recovers from a failed network-result transaction', async () => {
    const test = await fixture(); await test.controller.enqueueArrival(input());
    const execute = test.api.transport.execute;
    test.api.transport.execute = async () => { test.store.setQuotaFailure(true); throw new Error('Synthetic network failure during quota exhaustion.'); };
    await test.controller.replay();
    expect((await test.controller.journal.get('arrival:interest-one'))?.state).toBe('sending');
    test.store.setQuotaFailure(false); test.api.transport.execute = execute; test.advance(10_000);
    await test.controller.replay();
    expect(test.api.sent.map((row) => row.operationId)).toEqual(['arrival:interest-one']);
    expect(test.api.effects).toBe(1);
    expect((await test.controller.journal.get('arrival:interest-one'))?.state).toBe('applied');
  });

  it('bounds canonical proof growth to500 while preserving all pending intent and recovering an older offline baseline', async () => {
    const store = durableStore(); const api = server();
    const journal = await createManagementCommandJournal({ backend: store.backend, context: context(), now: () => initialTime });
    const enqueue = async (id: string) => {
      const selected = input(id);
      const command: WaitlistArrivalCommand = { protocol: managementCommandProtocol, accountKey: context().accountKey, operationId: selected.operationId,
        type: 'waitlist.arrive', interestId: id, precondition: selected.precondition };
      await journal.enqueue(command, { operationId: command.operationId, interestId: id,
        before: { status: 'Interested', timestamp: command.precondition.timestamp }, delta: { type: 'waitlist.arrive', interestId: id,
          gameId: command.precondition.gameId, profileId: command.precondition.profileId, status: 'Arrived', arrivedAt: command.precondition.timestamp,
          timestamp: command.precondition.timestamp, manualEdits: { status: command.precondition.timestamp } } });
      return command;
    };
    await enqueue('protected-never-evict'); const preserved = await journal.get('arrival:protected-never-evict');
    for (let index = 0; index < 600; index += 1) {
      const command = await enqueue(`growth-${index}`); await api.transport.execute(command);
      await journal.applyEvents([api.events.at(-1)!], api.revision, { status: 'pending', observedRevision: api.revision });
      if (index % 50 === 49) await journal.compactCompletedReceipts();
    }
    const keys = [...store.records.values()].flatMap((scope) => [...scope.keys()]);
    expect(keys.filter((key) => key.startsWith('canonical:'))).toHaveLength(maximumCanonicalCommandProofs);
    expect(keys.filter((key) => key.startsWith('projection:'))).toHaveLength(1);
    expect(keys.filter((key) => key.startsWith('command:'))).toHaveLength(129);
    expect(await journal.get('arrival:protected-never-evict')).toEqual(preserved);
    expect((await journal.state()).pendingCount).toBe(1);
    expect(await journal.canonicalChangesSince(1)).toBeNull();
    expect(await journal.canonicalChangesSince(101)).toHaveLength(500);
    let offline = true; let recoveries = 0; const projections: ManagementProjectionUpdate[] = [];
    const restarted = await createManagementCommandController({ journal, transport: api.transport, getContext: context, autoReplay: false,
      onProjection: (update) => { projections.push(update); }, recoverCheckpoint: async () => { recoveries += 1;
        if (offline) throw new Error('Matching old checkpoint is unavailable offline.'); return { revision: api.revision }; } });
    await expect(restarted.initialize()).rejects.toThrow('unavailable offline');
    expect(projections).toEqual([]); expect(await journal.get('arrival:protected-never-evict')).toEqual(preserved);
    offline = false; await restarted.initialize();
    expect(recoveries).toBe(2); expect(projections.at(-1)?.overlays.filter(isArrivalProjection).map((row) => row.interestId)).toEqual(['protected-never-evict']);
    expect([...store.records.values()].flatMap((scope) => [...scope.keys()]).filter((key) => key.startsWith('canonical:'))).toEqual([]);
    await restarted.enqueueArrival(input('healthy-after-growth')); await restarted.replay();
    expect(api.effects).toBe(602); expect(restarted.getSnapshotAdmission()).toEqual({ ready: true, pending: false, revision: 603 });
    expect(await journal.operations()).toHaveLength(128);
  }, 30000);

  it('pauses operator sending without requiring sign-in, permits durable local arrivals, and resumes with the same authenticated context', async () => {
    const test = await fixture(); test.controller.pause();
    await test.controller.enqueueArrival(input()); await test.controller.replay();
    expect(test.statuses.at(-1)).toMatchObject({ paused: true, pausedReason: 'operator', authRequired: false, pendingCount: 1 });
    expect(test.api.sent).toEqual([]); expect(test.controller.getSnapshotAdmission().ready).toBe(false);
    await test.controller.resume();
    expect(test.api.effects).toBe(1);
    expect(test.statuses.at(-1)).toMatchObject({ paused: false, authRequired: false, pendingCount: 0 });
    await test.controller.enqueueArrival(input('needs-auth')); test.api.failExecute({ ok: false, httpStatus: 401 });
    await test.controller.replay(); test.controller.pause();
    await expect(test.controller.resume()).rejects.toMatchObject({ code: 'COMMAND_AUTH_REQUIRED' });
    expect(test.statuses.at(-1)?.authRequired).toBe(true);
    const attempts = test.api.sent.length; await test.controller.replay(); expect(test.api.sent).toHaveLength(attempts);
    test.api.failExecute(); await test.controller.resumeAfterSignIn();
    expect(test.api.effects).toBe(2); expect(test.statuses.at(-1)?.authRequired).toBe(false);
  });

  it('retains runtime pause intent without pretending an already in-flight request was cancelled', async () => {
    const test = await fixture(); const execute = test.api.transport.execute;
    let started!: () => void; const sending = new Promise<void>((resolve) => { started = resolve; });
    let release!: () => void; const held = new Promise<void>((resolve) => { release = resolve; });
    test.api.transport.execute = async (command) => { started(); await held; return execute(command); };
    await test.controller.enqueueArrival(input()); const replay = test.controller.replay(); await sending;
    test.controller.pause(); release(); await replay;
    expect(test.api.effects).toBe(1); expect(test.statuses.at(-1)).toMatchObject({ paused: true, authRequired: false });
    test.controller.dispose(); test.api.transport.execute = execute;
    const restarted = await fixture({ store: test.store, api: test.api });
    expect(restarted.statuses.at(-1)).toMatchObject({ paused: false, authRequired: false });
    expect(test.api.effects).toBe(1);
  });

  it('ignores an old in-flight feed across snapshot pause and canonical adoption, then resumes from the adopted cursor', async () => {
    const test = await fixture(); const changes = test.api.transport.changes;
    const selected = input('other-window');
    await test.api.transport.execute({ protocol: managementCommandProtocol, accountKey: context().accountKey, type: 'waitlist.arrive', ...selected });
    const stalePage = await changes(1, 50);
    let started!: () => void; const requested = new Promise<void>((resolve) => { started = resolve; });
    let release!: () => void; const held = new Promise<void>((resolve) => { release = resolve; });
    test.api.transport.changes = async () => { started(); await held; return stalePage; };
    const feed = test.controller.catchUp(); await requested;
    const before = test.projections.length;
    test.controller.pause('snapshot'); test.api.checkpointMarker(); await test.controller.acceptCheckpoint(3);
    await expect(test.controller.resume()).rejects.toMatchObject({ code: 'COMMAND_SNAPSHOT_PENDING' });
    release(); await feed;
    expect(test.projections).toHaveLength(before);
    expect((await test.controller.journal.state()).cursor).toBe(3);
    expect(test.controller.getSnapshotAdmission()).toEqual({ ready: false, pending: false, revision: 3 });
    test.api.transport.changes = changes; await test.controller.resumeAfterSignIn();
    expect(test.projections.at(-1)).toMatchObject({ cursor: 3, canonical: [] });
    expect(test.controller.getSnapshotAdmission()).toEqual({ ready: true, pending: false, revision: 3 });
  });

  it('warns from validated global capacity across scopes and rejects quota or global overflow without evicting either account', async () => {
    const store = durableStore(); const first = context(); const second = { ...context(), accountKey: 'other-venue' };
    const a = await createManagementCommandJournal({ backend: store.backend, context: first, now: () => initialTime });
    const b = await createManagementCommandJournal({ backend: store.backend, context: second, now: () => initialTime });
    for (let index = 0; index < 375; index += 1) {
      await enqueueJournal(a, first, `scope-a-${index}`); await enqueueJournal(b, second, `scope-b-${index}`);
    }
    const test = await fixture({ store, ctx: first });
    const state = await a.state();
    expect(state).toMatchObject({ pendingCount: 375, globalPendingCount: 750 });
    expect(test.statuses.at(-1)).toMatchObject({ pendingCount: 375, capacityWarning: true, queueBytes: state.globalByteCount });
    expect(state.globalByteCount).toBeGreaterThan(state.byteCount);
    const protectedA = await a.get('arrival:scope-a-0'); const protectedB = await b.get('arrival:scope-b-0');
    store.setQuotaFailure(true);
    await expect(test.controller.enqueueArrival(input('disk-quota-rejected'))).rejects.toMatchObject({ name: 'QuotaExceededError' });
    store.setQuotaFailure(false);
    for (let index = 375; index < 625; index += 1) await enqueueJournal(b, second, `scope-b-${index}`);
    expect((await a.state()).globalPendingCount).toBe(1000);
    await expect(test.controller.enqueueArrival(input('global-capacity-rejected'))).rejects.toMatchObject({ code: 'COMMAND_QUEUE_CAPACITY' });
    expect(await a.operations()).toHaveLength(375); expect(await b.operations()).toHaveLength(625);
    expect(await a.get('arrival:scope-a-0')).toEqual(protectedA); expect(await b.get('arrival:scope-b-0')).toEqual(protectedB);
    expect(await a.get('arrival:disk-quota-rejected')).toBeUndefined(); expect(await a.get('arrival:global-capacity-rejected')).toBeUndefined();
  }, 20000);

  it.each([
    ['pendingCount', Number.NaN], ['pendingCount', -1], ['pendingCount', 1001],
    ['byteCount', Number.NaN], ['byteCount', -1], ['byteCount', maximumCommandQueueBytes + 1]
  ] as const)('fails closed on corrupt foreign %s=%s without mutating any retained operation', async (field, value) => {
    const store = durableStore(); const first = context(); const second = { ...context(), accountKey: 'other-venue' };
    const a = await createManagementCommandJournal({ backend: store.backend, context: first });
    const b = await createManagementCommandJournal({ backend: store.backend, context: second });
    await enqueueJournal(a, first, 'protected-a'); await enqueueJournal(b, second, 'protected-b');
    const originalA = await a.operations(); const originalB = await b.operations();
    const foreign = [...store.heads].find(([, head]) => head.accountRef !== [...store.heads.values()][0].accountRef);
    if (!foreign) throw new Error('Foreign head missing from fixture.');
    const [scope, valid] = foreign; store.heads.set(scope, { ...valid, [field]: value });
    await expect(a.state()).rejects.toMatchObject({ code: 'COMMAND_STORAGE_INVALID' });
    await expect(enqueueJournal(a, first, 'must-not-commit')).rejects.toMatchObject({ code: 'COMMAND_STORAGE_INVALID' });
    await expect(createManagementCommandJournal({ backend: store.backend, context: first })).rejects.toMatchObject({ code: 'COMMAND_STORAGE_INVALID' });
    expect(await a.operations()).toEqual(originalA); expect(await b.operations()).toEqual(originalB);
    store.heads.set(scope, valid);
    expect((await a.state()).globalPendingCount).toBe(2);
  });
});
