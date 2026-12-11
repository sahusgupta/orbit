import { describe, expect, it, vi } from 'vitest';
import { managementCommandTypes, type ManagementCommandProjection, type ManagementCommandTransport, type MovementCommand } from '../../../domain/managementCommands';
import { projectManagementCommands } from '../../../application/management/sync/commandProjection';
import { buildMovePlayerSessionIntent, createMovementCanonicalBasis } from '../../../application/management/movementIntents';
import { createManagementCommandController, type ManagementCommandStatus } from './controller';
import { createManagementCommandJournal } from './journal';
import { movementApi, movementAt, movementCommands, movementContext, movementState, movementStore } from './movementTestSupport';

vi.hoisted(() => { process.env.NODE_ENV = 'test'; process.env.ORBIT_FIRESTORE_MEMORY = 'true'; process.env.VITE_ENABLE_FIREBASE_SYNC = 'false'; });
async function fixture(options: { store?: ReturnType<typeof movementStore>; api?: ReturnType<typeof movementApi>; transport?: ManagementCommandTransport;
  admit?: () => Promise<boolean | { allowed: boolean; retryAfterMs?: number }> } = {}) {
  const store = options.store ?? movementStore(); const api = options.api ?? movementApi(); let now = movementAt;
  let source = { state: movementState(), revision: 1 }; let visible = source.state; let recoveries = 0;
  const statuses: ManagementCommandStatus[] = []; const overlays: ManagementCommandProjection[][] = [];
  const journal = await createManagementCommandJournal({ context: movementContext(), backend: store.backend, now: () => now });
  const controller = await createManagementCommandController({ journal, transport: options.transport ?? api.transport, getContext: movementContext,
    admitMovementCommand: options.admit ?? (async () => true), supportedTypes: () => managementCommandTypes, autoReplay: false,
    now: () => now, random: () => 0.5, onStatus: status => statuses.push(status),
    recoverCheckpoint: async () => { recoveries += 1; source = { state: api.state(), revision: api.revision() }; return { revision: source.revision }; },
    onProjection: update => { overlays.push(update.overlays); const result = projectManagementCommands(source, update);
      source = { state: result.canonical, revision: result.revision }; visible = result.visible; } });
  await controller.initialize();
  return { api, store, controller, journal, statuses, overlays, visible: () => visible, recoveries: () => recoveries,
    advance: (ms = 60_000) => { now += ms; } };
}
const marker = (command: MovementCommand) => ({ operationId: command.operationId, type: command.type, playerSessionId: command.playerSessionId });
const deferred = <T>() => { let resolve: (value: T) => void = () => undefined; const promise = new Promise<T>(finish => { resolve = finish; }); return { promise, resolve }; };

describe('durable canonical-only movement delivery', () => {
  it.each(movementCommands())('confirms $type through the real transition and ordered feed, preserving more than 2 MB retained history', async command => {
    const test = await fixture(); const history = test.visible().playerLedger;
    try {
      expect(new TextEncoder().encode(history[0].note).byteLength).toBeGreaterThan(2_000_000);
      const accepted = await test.controller.submitRecordingCommand(command);
      await test.controller.replay();
      expect(accepted).toMatchObject({ queued: true, provisional: false, confirmed: true, serverCommitted: true, noop: false });
      expect(test.api.effects()).toBe(1); expect(test.visible().playerSessions).toEqual(test.api.state().playerSessions);
      expect(test.visible().playerLedger).toBe(history); expect(test.recoveries()).toBe(0);
      expect((await test.journal.get(command.operationId))?.state).toBe('applied');
      expect(test.overlays.some(rows => rows.some(row => row.operationId === command.operationId))).toBe(true);
      expect(new TextEncoder().encode(JSON.stringify(test.api.sent[0])).byteLength).toBeLessThan(1024);
      expect(test.controller.getSnapshotAdmission()).toMatchObject({ ready: true, pending: false, revision: 2 });
    } finally { test.controller.dispose(); }
  });

  it('default-denies offline admission and rejects quota with no provisional occupancy or queued claim', async () => {
    const offline = await fixture({ admit: async () => false });
    try {
      await expect(offline.controller.submitRecordingCommand(movementCommands()[0])).rejects.toMatchObject({ code: 'COMMAND_ONLINE_REQUIRED' });
      expect(await offline.journal.operations()).toEqual([]); expect(offline.api.sent).toEqual([]);
    } finally { offline.controller.dispose(); }
    const quota = await fixture();
    try {
      const before = quota.visible(); quota.store.quota(true);
      await expect(quota.controller.submitRecordingCommand(movementCommands()[0])).rejects.toThrow(); quota.store.quota(false);
      expect(quota.visible()).toBe(before); expect(await quota.journal.operations()).toEqual([]); expect(quota.api.effects()).toBe(0);
    } finally { quota.controller.dispose(); }
  });

  it('retains an unconfirmed request across restart and retries the same immutable operation after a lost acknowledgement', async () => {
    const api = movementApi(); api.loseNextAck(); let feed = true; let blockAfterFirst = true;
    const transport: ManagementCommandTransport = { ...api.transport, execute: async command => {
      const result = await api.transport.execute(command); if (blockAfterFirst) { feed = false; blockAfterFirst = false; } return result;
    }, changes: async (after, limit) => feed
      ? api.transport.changes(after, limit) : { ok: false, httpStatus: 0 } };
    const first = await fixture({ api, transport }); const command = movementCommands()[0];
    try {
      const before = first.visible();
      expect(await first.controller.submitRecordingCommand(command)).toMatchObject({ confirmed: false, serverCommitted: false });
      expect(first.visible()).toBe(before); expect(api.effects()).toBe(1);
      expect((await first.journal.get(command.operationId))?.command).toEqual(command);
    } finally { first.controller.dispose(); }
    const second = await fixture({ api, transport, store: first.store });
    try {
      feed = true; second.advance(); await second.controller.replay();
      expect(api.sent.map(row => row.operationId)).toEqual([command.operationId, command.operationId]);
      expect(api.sent[1]).toEqual(api.sent[0]); expect(api.effects()).toBe(1);
      expect((await second.journal.get(command.operationId))?.state).toBe('applied');
      expect(second.visible().playerSessions[0].tableId).toBe('table-two');
    } finally { second.controller.dispose(); }
  });

  it('retains wrong-tenant acknowledgements for review and later reconciles the original receipt without repeating the effect', async () => {
    const api = movementApi(); api.wrongNextTenant(); let feed = true;
    const test = await fixture({ api, transport: { ...api.transport, execute: async command => {
      const receipt = await api.transport.execute(command); feed = false; return receipt;
    }, changes: async (after, limit) => feed ? api.transport.changes(after, limit) : { ok: false, httpStatus: 0 } } });
    const command = movementCommands()[0];
    try {
      expect(await test.controller.submitRecordingCommand(command)).toMatchObject({ confirmed: false });
      expect(api.effects()).toBe(1);
      expect((await test.journal.get(command.operationId))?.command).toEqual(command);
      expect((await test.journal.get(command.operationId))?.state).toBe('conflict');
      await test.controller.lookup(command.operationId);
      expect((await test.journal.get(command.operationId))?.acknowledgement?.status).toBe('committed');
      expect(test.controller.getSnapshotAdmission().pending).toBe(true); expect(api.effects()).toBe(1);
    } finally { test.controller.dispose(); }
  });

  it('pauses only the conflicting session while an unrelated movement commits', async () => {
    const api = movementApi(); api.replaceState({ ...api.state(), playerSessions: api.state().playerSessions.map(row => row.id === 'session-a' ? { ...row, seatNumber: 7 } : row) });
    const test = await fixture({ api });
    try {
      const conflicted = movementCommands()[0];
      expect(await test.controller.submitRecordingCommand(conflicted)).toMatchObject({ confirmed: false, conflict: true });
      const independent = buildMovePlayerSessionIntent(createMovementCanonicalBasis(api.state()), { playerSessionId: 'session-b',
        targetTableId: 'table-four', preferredSourceSeat: 2 }, movementContext().accountKey, 'unrelated-move');
      expect(await test.controller.submitRecordingCommand(independent)).toMatchObject({ confirmed: true });
      expect((await test.journal.get(conflicted.operationId))?.state).toBe('conflict');
      expect(test.visible().playerSessions.find(row => row.id === 'session-b')?.tableId).toBe('table-four');
      expect(api.effects()).toBe(1);
    } finally { test.controller.dispose(); }
  });

  it('persists denied replay backoff and Retry-After instead of creating a capability probe storm', async () => {
    let allowed = true; let probes = 0; const api = movementApi();
    const test = await fixture({ api, admit: async () => { probes += 1; return { allowed, retryAfterMs: 20_000 }; },
      transport: { ...api.transport, execute: async () => ({ ok: false, httpStatus: 503, retryAfterMs: 15_000 }) } });
    try {
      const command = movementCommands()[0]; await test.controller.submitRecordingCommand(command); allowed = false; test.advance();
      await test.controller.replay(); const count = probes;
      for (let index = 0; index < 20; index += 1) await test.controller.replay();
      expect(probes).toBe(count); expect((await test.journal.get(command.operationId))?.nextAttemptAt).toBeGreaterThan(movementAt + 60_000);
      expect(test.visible().playerSessions[0].tableId).toBe('table-one'); expect(api.effects()).toBe(0);
    } finally { test.controller.dispose(); }
  });

  it('preserves cancellation intent through authentication expiry and restart without executing the original move', async () => {
    const api = movementApi(); let denied = true;
    const transport: ManagementCommandTransport = { ...api.transport, cancel: async command => denied
      ? { ok: false, httpStatus: 401 } : api.transport.cancel(command) };
    const first = await fixture({ api, transport }); const command = movementCommands()[0];
    try {
      await first.journal.enqueue(command, marker(command)); await first.controller.cancel(command.operationId);
      expect((await first.journal.get(command.operationId))?.state).toBe('cancel-requested');
      expect(first.statuses.at(-1)?.authRequired).toBe(true);
    } finally { first.controller.dispose(); }
    const second = await fixture({ api, transport, store: first.store });
    try {
      denied = false; second.advance(1000); await second.controller.resumeAfterSignIn();
      expect(api.sent).toEqual([]); expect(api.cancelled).toEqual([command]);
      expect((await second.journal.get(command.operationId))?.state).toBe('cancelled'); expect(api.effects()).toBe(0);
    } finally { second.controller.dispose(); }
  });

  it('allows a second independent worker to reach canonical confirmation while the first movement request is still in flight', async () => {
    const api = movementApi(); const gate = deferred<void>(); const started: string[] = []; const firstCommand = movementCommands()[0];
    const transport: ManagementCommandTransport = { ...api.transport, execute: async command => {
      started.push(command.operationId); if (command.operationId === firstCommand.operationId) await gate.promise;
      return api.transport.execute(command);
    } };
    const test = await fixture({ api, transport });
    const first = test.controller.submitRecordingCommand(firstCommand);
    try {
      await vi.waitFor(() => expect(started).toContain(firstCommand.operationId));
      const independent = buildMovePlayerSessionIntent(createMovementCanonicalBasis(api.state()), { playerSessionId: 'session-b',
        targetTableId: 'table-four', preferredSourceSeat: 2 }, movementContext().accountKey, 'independent-inflight');
      expect(await test.controller.submitRecordingCommand(independent)).toMatchObject({ confirmed: true, serverCommitted: true });
      expect(api.effects()).toBe(1); expect(test.visible().playerSessions[0].tableId).toBe('table-one');
      expect(test.visible().playerSessions[1].tableId).toBe('table-four');
      expect(test.controller.getSnapshotAdmission().pending).toBe(true);
      gate.resolve(undefined); expect(await first).toMatchObject({ confirmed: true }); await test.controller.replay();
      expect(api.effects()).toBe(2); expect((await test.journal.state()).pendingCount).toBe(0);
    } finally { gate.resolve(undefined); await first.catch(() => undefined); test.controller.dispose(); }
  });

  it('reconciles an opaque privacy receipt through the current checkpoint without applying its obsolete private delta or resubmitting', async () => {
    const api = movementApi(); api.loseNextAck(); let feed = true;
    const transport: ManagementCommandTransport = { ...api.transport, execute: async command => {
      const result = await api.transport.execute(command); feed = false; return result;
    }, changes: async (after, limit) => feed ? api.transport.changes(after, limit) : { ok: false, httpStatus: 0 } };
    const test = await fixture({ api, transport }); const command = movementCommands()[0];
    try {
      expect(await test.controller.submitRecordingCommand(command)).toMatchObject({ confirmed: false });
      api.privacyReceipts(); api.replaceState({ ...api.state(), playerSessions: api.state().playerSessions.filter(row => row.id !== 'session-a') });
      await test.controller.lookup(command.operationId);
      expect((await test.journal.get(command.operationId))?.privacyReceipt).toEqual({ operationId: command.operationId, revision: 2 });
      expect((await test.journal.get(command.operationId))?.state).toBe('applied');
      expect(test.visible().playerSessions.some(row => row.id === 'session-a')).toBe(false);
      expect(test.recoveries()).toBe(1); expect(api.sent).toHaveLength(1); expect(api.effects()).toBe(1);
    } finally { test.controller.dispose(); }
  });

  it('retains the original review intent across failed replacement admission/quota and restart, then atomically commits a distinct replacement once', async () => {
    const api = movementApi(); let allowed = true;
    api.replaceState({ ...api.state(), playerSessions: api.state().playerSessions.map(row => row.id === 'session-a' ? { ...row, seatNumber: 7 } : row) });
    const test = await fixture({ api, admit: async () => allowed }); const original = movementCommands()[0];
    try {
      expect(await test.controller.submitRecordingCommand(original)).toMatchObject({ conflict: true, confirmed: false });
      const replacement = buildMovePlayerSessionIntent(createMovementCanonicalBasis(api.state()), { playerSessionId: 'session-a',
        targetTableId: 'table-two', preferredSourceSeat: 7 }, movementContext().accountKey, 'reviewed-replacement');
      allowed = false;
      await expect(test.controller.retryRecordingCommand(original.operationId, replacement)).rejects.toMatchObject({ code: 'COMMAND_ONLINE_REQUIRED' });
      expect((await test.journal.get(original.operationId))?.state).toBe('conflict');
      allowed = true;
      const replace = test.journal.replaceConflict;
      const quotaAtAtomicReplace = vi.spyOn(test.journal, 'replaceConflict').mockImplementationOnce((...args) => {
        test.store.quota(true); return replace(...args).finally(() => test.store.quota(false));
      });
      await expect(test.controller.retryRecordingCommand(original.operationId, replacement)).rejects.toThrow();
      expect(quotaAtAtomicReplace).toHaveBeenCalledOnce(); quotaAtAtomicReplace.mockRestore();
      expect(api.cancelled).toEqual([original]);
      const reopened = await createManagementCommandJournal({ context: movementContext(), backend: test.store.backend });
      expect((await reopened.get(original.operationId))?.state).toBe('conflict');
      expect(await reopened.get(replacement.operationId)).toBeUndefined(); expect(api.effects()).toBe(0);
      expect(await test.controller.retryRecordingCommand(original.operationId, replacement)).toMatchObject({ confirmed: true });
      await test.controller.replay();
      expect((await test.journal.get(original.operationId))?.state).toBe('cancelled');
      expect(await test.journal.get(replacement.operationId)).toMatchObject({ state: 'applied', replacementOf: original.operationId });
      expect(api.effects()).toBe(1); expect(api.state().playerLedger).toHaveLength(1);
    } finally { test.store.quota(false); test.controller.dispose(); }
  });
});
