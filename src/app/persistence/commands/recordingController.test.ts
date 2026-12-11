import { describe, expect, it, vi } from 'vitest';
import { managementCommandTypes, type ManagementCommandProjection, type ManagementCommandTransport, type RecordingCommand } from '../../../domain/managementCommands';
import { projectManagementCommands } from '../../../application/management/sync/commandProjection';
import { buildBuyInIntent, buildSeatProfileIntent, createRecordingCanonicalBasis } from '../../../application/management/recordingIntents';
import { createManagementCommandController, type ManagementCommandStatus } from './controller';
import { createManagementCommandJournal } from './journal';
import { commandRecord, ManagementCommandError } from './protocol';
import { recordingApi, recordingAt, recordingCommands, recordingContext, recordingState, recordingStore } from './recordingTestSupport';

const marker = (command: RecordingCommand) => command.type === 'player.seat'
  ? { operationId: command.operationId, type: command.type, profileId: command.profileId, tableId: command.tableId }
  : { operationId: command.operationId, type: command.type, playerSessionId: command.playerSessionId };
const deferred = <T>() => { let resolve: (value: T) => void = () => undefined; const promise = new Promise<T>((finish) => { resolve = finish; }); return { promise, resolve }; };

async function fixture(options: { store?: ReturnType<typeof recordingStore>; api?: ReturnType<typeof recordingApi>;
  transport?: ManagementCommandTransport; admit?: () => Promise<boolean | { allowed: boolean; retryAfterMs?: number }>;
  afterProjection?: () => void | Promise<void> } = {}) {
  const store = options.store ?? recordingStore(); const api = options.api ?? recordingApi(); let clock = recordingAt;
  let source = { state: recordingState(), revision: 1 }; let visible = source.state; const overlays: ManagementCommandProjection[][] = [];
  const statuses: ManagementCommandStatus[] = []; let recoveries = 0;
  const journal = await createManagementCommandJournal({ context: recordingContext(), backend: store.backend, now: () => clock });
  const controller = await createManagementCommandController({ journal, getContext: recordingContext, transport: options.transport ?? api.transport,
    now: () => clock, random: () => 0.5, autoReplay: false, supportedTypes: () => managementCommandTypes,
    admitRecordingCommand: options.admit ?? (async () => true), onStatus: (status) => statuses.push(status),
    recoverCheckpoint: async () => { recoveries += 1; source = { state: api.state(), revision: api.revision() }; return { revision: source.revision }; },
    onProjection: async (update) => { overlays.push(update.overlays); const result = projectManagementCommands(source, update);
      source = { state: result.canonical, revision: result.revision }; visible = result.visible; await options.afterProjection?.(); } });
  await controller.initialize();
  return { controller, journal, api, store, statuses, overlays, visible: () => visible, source: () => source,
    recoveries: () => recoveries, advance: (ms = 60_000) => { clock += ms; } };
}

describe('durable canonical-only player recording workflow', () => {
  it.each(recordingCommands())('confirms $type only through the actual server transition and ordered feed', async (command) => {
    const test = await fixture();
    try {
      const accepted = await test.controller.submitRecordingCommand(command);
      await test.controller.replay();
      expect(accepted).toMatchObject({ queued: true, provisional: false, confirmed: true, serverCommitted: true, noop: false });
      expect(test.visible()).toEqual(test.api.state()); expect(test.api.effects()).toBe(1);
      expect((await test.journal.get(command.operationId))?.state).toBe('applied');
      expect(test.overlays.some((rows) => rows.some((row) => row.operationId === command.operationId))).toBe(true);
      expect(test.statuses.at(-1)?.publicationDelayed).toBe(true);
      expect(test.controller.getSnapshotAdmission()).toMatchObject({ ready: true, pending: false, revision: 2 });
    } finally { test.controller.dispose(); }
  });

  it('default-denies initial offline financial admission with no durable claim or business effects', async () => {
    const test = await fixture({ admit: async () => false });
    try {
      await expect(test.controller.submitRecordingCommand(recordingCommands()[2])).rejects.toMatchObject({ code: 'COMMAND_ONLINE_REQUIRED' });
      expect(await test.journal.operations()).toEqual([]); expect(test.api.sent).toEqual([]); expect(test.visible().buyIns).toEqual([]);
    } finally { test.controller.dispose(); }
  });

  it('rejects invalid financial input at the controller boundary before any admission, persistence or network effect', async () => {
    let probes = 0; const test = await fixture({ admit: async () => { probes += 1; return true; } });
    try {
      const commands = recordingCommands();
      for (const command of commands) {
        const invalid = command.type === 'session.buyIn' ? { ...command, note: '♠'.repeat(683) }
          : command.type === 'session.time.purchase' ? { ...command, minutes: Infinity } : { ...command, requestedSeatNumber: 0 };
        await expect(test.controller.submitRecordingCommand(invalid)).rejects.toMatchObject({ code: 'COMMAND_INVALID' });
      }
      expect(probes).toBe(0); expect(await test.journal.operations()).toEqual([]); expect(test.api.effects()).toBe(0);
    } finally { test.controller.dispose(); }
  });

  it('retains completed receipts when local draft observation fails, then retries the observation without downloading a checkpoint', async () => {
    const api = recordingApi(); let failed = false; const test = await fixture({ api, afterProjection: () => {
      if (failed && api.effects() > 0) throw new ManagementCommandError('COMMAND_LOCAL_OBSERVATION_REQUIRED', 'Synthetic temporary local receipt read failure.');
    } });
    const observations: number[] = []; const originalCompact = test.journal.compactCompletedReceipts;
    const compact = vi.spyOn(test.journal, 'compactCompletedReceipts').mockImplementation(async () => { observations.push(api.effects()); return originalCompact(); }); failed = true;
    try {
      const command = recordingCommands()[2]; await test.controller.submitRecordingCommand(command);
      expect(observations.every((effects) => effects === 0)).toBe(true); expect(test.recoveries()).toBe(0);
      expect(await test.journal.get(command.operationId)).toMatchObject({ state: 'applied', acknowledgement: { status: 'committed' } });
      failed = false; test.advance(); await test.controller.catchUp();
      expect(observations.at(-1)).toBe(1); expect(test.recoveries()).toBe(0); expect(test.visible().buyIns).toHaveLength(1);
    } finally { compact.mockRestore(); test.controller.dispose(); }
  });

  it('retains a transient accepted request without projecting money and backs off denied replay instead of probing in a loop', async () => {
    const api = recordingApi(); let allowed = true; let probes = 0;
    const test = await fixture({ api, admit: async () => { probes += 1; return { allowed, retryAfterMs: 15_000 }; },
      transport: { ...api.transport, execute: async () => ({ ok: false, httpStatus: 503, retryAfterMs: 12_000 }) } });
    try {
      const command = recordingCommands()[2]; expect(await test.controller.submitRecordingCommand(command)).toMatchObject({ queued: true, confirmed: false, serverCommitted: false });
      expect(test.visible().buyIns).toEqual([]); expect(test.visible().playerLedger).toEqual([]);
      allowed = false; test.advance(); await test.controller.replay(); const attempts = probes;
      const row = await test.journal.get(command.operationId); expect(row?.nextAttemptAt).toBeGreaterThan(recordingAt + 60_000);
      for (let index = 0; index < 20; index += 1) await test.controller.replay();
      expect(probes).toBe(attempts); expect(await test.journal.state()).toMatchObject({ pendingCount: 1 });
    } finally { test.controller.dispose(); }
  });

  it('captures rate and optional timer observations before admission, retaining conflict instead of silently repricing', async () => {
    const api = recordingApi(); const gate = deferred<boolean>(); const test = await fixture({ api, admit: () => gate.promise });
    try {
      const command = recordingCommands()[1]; const original = structuredClone(command);
      const pending = test.controller.submitRecordingCommand(command);
      api.change((state) => ({ ...state, settings: { ...state.settings, defaultHourlyFee: 99 },
        playerSessions: state.playerSessions.map((row) => ({ ...row, timeCreditAppliedMinutes: 0 })) }));
      if (command.type === 'session.time.purchase') command.precondition.price.hourlyFee = 99;
      gate.resolve(true); const result = await pending;
      expect(result).toMatchObject({ confirmed: false, serverCommitted: false, conflict: true });
      expect(api.sent[0]).toEqual(original); expect(api.effects()).toBe(0); expect(test.visible().timeFeeLogs).toEqual([]);
      expect((await test.journal.get(original.operationId))?.command).toEqual(original);
    } finally { test.controller.dispose(); }
  });

  it('recovers a lost-ACK request after restart with its exact immutable ID and only one authoritative effect', async () => {
    const store = recordingStore(); const api = recordingApi(); let feedOnline = false;
    const transport: ManagementCommandTransport = { ...api.transport, changes: (...args) => feedOnline ? api.transport.changes(...args) : Promise.resolve({ ok: false, httpStatus: 0 }) };
    // Initial bounded admission succeeds; only the post-commit feed is lost.
    let calls = 0; transport.changes = (...args) => ++calls <= 2 || feedOnline ? api.transport.changes(...args) : Promise.resolve({ ok: false, httpStatus: 0 });
    const first = await fixture({ store, api, transport }); const command = recordingCommands()[2]; api.loseAck();
    expect(await first.controller.submitRecordingCommand(command)).toMatchObject({ confirmed: false });
    expect((await first.journal.get(command.operationId))?.command).toEqual(command); expect(api.effects()).toBe(1); first.controller.dispose();
    feedOnline = true; const second = await fixture({ store, api });
    try {
      second.advance(); await second.controller.replay();
      expect((await second.journal.get(command.operationId))?.state).toBe('applied'); expect(api.effects()).toBe(1);
      expect(second.visible().buyIns).toHaveLength(1); expect(second.visible().playerLedger).toHaveLength(1);
      expect(api.sent.every((sent) => JSON.stringify(sent) === JSON.stringify(command))).toBe(true);
    } finally { second.controller.dispose(); }
  });

  it('retains an ACK mismatch for review and never accepts a forged financial canonical effect', async () => {
    const api = recordingApi(); const test = await fixture({ api, transport: { ...api.transport,
      execute: async (command) => { const receipt = await api.transport.execute(command); if (!commandRecord(receipt)) throw new Error('Expected synthetic response.');
        return { ...receipt, operationId: 'wrong-operation' }; }, changes: async (afterRevision) => ({
        ok: true, protocol: 'management-changes-v1', accountKey: recordingContext().accountKey, afterRevision, currentRevision: 1, nextRevision: 1, hasMore: false, events: [] }) } });
    try {
      const command = recordingCommands()[2]; expect(await test.controller.submitRecordingCommand(command)).toMatchObject({ confirmed: false });
      expect(await test.journal.get(command.operationId)).toMatchObject({ state: 'conflict', error: 'COMMAND_ACK_MISMATCH' });
      expect(test.visible().buyIns).toEqual([]); expect(test.controller.getSnapshotAdmission().pending).toBe(true);
    } finally { test.controller.dispose(); }
  });

  it('allows two independent buy-ins against the same unchanged session with two workers and distinct stable receipts', async () => {
    const api = recordingApi(); const gate = deferred<void>(); const entered = deferred<void>(); let concurrent = 0; let maximum = 0;
    const test = await fixture({ api, transport: { ...api.transport, execute: async (command) => {
      concurrent += 1; maximum = Math.max(maximum, concurrent); if (concurrent === 2) entered.resolve(); await gate.promise;
      try { return await api.transport.execute(command); } finally { concurrent -= 1; }
    } } });
    try {
      const basis = createRecordingCanonicalBasis(recordingState()); const a = buildBuyInIntent(basis, { playerSessionId: 'session-a', amount: 40, note: 'First' }, recordingContext().accountKey, 'buy-a');
      const b = buildBuyInIntent(basis, { playerSessionId: 'session-a', amount: 60, note: 'Second' }, recordingContext().accountKey, 'buy-b');
      const first = test.controller.submitRecordingCommand(a); const second = test.controller.submitRecordingCommand(b);
      await entered.promise; expect((await test.journal.operations()).map((row) => row.dependencies)).toEqual([[], []]);
      expect(test.visible().buyIns).toEqual([]); gate.resolve(); await Promise.all([first, second]); await test.controller.replay();
      expect(maximum).toBe(2); expect(api.effects()).toBe(2); expect(test.visible().buyIns.map((row) => row.amount).sort()).toEqual([40, 60]);
      expect(new Set(test.visible().playerLedger.map((row) => row.id)).size).toBe(2);
    } finally { gate.resolve(); test.controller.dispose(); }
  });

  it('orders seat requests for the same table while allowing unrelated profiles after a prior terminal conflict', async () => {
    const test = await fixture(); const basis = createRecordingCanonicalBasis(recordingState()); const context = recordingContext();
    const a = buildSeatProfileIntent(basis, { profileId: 'profile-b', tableId: 'table-one' }, context.accountKey, 'seat-a');
    const b = buildSeatProfileIntent(basis, { profileId: 'profile-c', tableId: 'table-one' }, context.accountKey, 'seat-b');
    await test.journal.enqueue(a, marker(a)); await test.journal.enqueue(b, marker(b));
    try {
      expect((await test.journal.get(b.operationId))?.dependencies).toEqual([a.operationId]);
      await test.journal.update(a.operationId, (row) => ({ ...row, state: 'conflict', error: 'COMMAND_ENTITY_CONFLICT' }));
      await test.controller.replay(); expect(test.api.sent.map((row) => row.operationId)).toEqual([b.operationId]);
      expect((await test.journal.get(a.operationId))?.state).toBe('conflict'); expect((await test.journal.get(b.operationId))?.state).toBe('applied');
    } finally { test.controller.dispose(); }
  });

  it('rejects overlapping profile/interest intents but retains independent recording markers separately', async () => {
    const test = await fixture(); const command = recordingCommands()[0]; await test.journal.enqueue(command, marker(command));
    try {
      const overlap = { ...command, operationId: 'same-player' }; await expect(test.journal.enqueue(overlap, marker(overlap))).rejects.toMatchObject({ code: 'COMMAND_ENTITY_PENDING' });
      const a = recordingCommands()[2]; const b = { ...a, operationId: 'independent-buy' };
      await test.journal.enqueue(a, marker(a)); await test.journal.enqueue(b, marker(b));
      expect(await test.journal.state()).toMatchObject({ pendingCount: 3 });
      expect([...test.store.rows.values()][0].size).toBe(6);
    } finally { test.controller.dispose(); }
  });

  it('atomically retains review intent through denied replacement and quota, then commits a distinct replacement once', async () => {
    const store = recordingStore(); const api = recordingApi(); let allowed = true; const test = await fixture({ store, api, admit: async () => allowed });
    const original = recordingCommands()[1]; api.change((state) => ({ ...state, settings: { ...state.settings, defaultHourlyFee: 24 } }));
    await test.controller.submitRecordingCommand(original); const replacement = { ...structuredClone(original), operationId: 'replacement-time' };
    if (replacement.type !== 'session.time.purchase') throw new Error('Expected time command.'); replacement.precondition.price.hourlyFee = 24;
    try {
      allowed = false; await expect(test.controller.retryRecordingCommand(original.operationId, replacement)).rejects.toMatchObject({ code: 'COMMAND_ONLINE_REQUIRED' });
      allowed = true; store.quota(true); await expect(test.controller.retryRecordingCommand(original.operationId, replacement)).rejects.toThrow(); store.quota(false);
      test.controller.dispose(); const restored = await createManagementCommandJournal({ context: recordingContext(), backend: store.backend });
      expect(await restored.get(original.operationId)).toMatchObject({ state: 'conflict', command: original }); expect(await restored.get(replacement.operationId)).toBeUndefined();
      expect(api.effects()).toBe(0); expect(await test.controller.journal.state()).toMatchObject({ pendingCount: 1 });
    } finally { store.quota(false); test.controller.dispose(); }
    const restarted = await fixture({ store, api });
    try {
      expect(await restarted.controller.retryRecordingCommand(original.operationId, replacement)).toMatchObject({ confirmed: true });
      expect(await restarted.journal.get(original.operationId)).toMatchObject({ state: 'cancelled' });
      expect(await restarted.journal.get(replacement.operationId)).toMatchObject({ state: 'applied', replacementOf: original.operationId });
      expect(api.effects()).toBe(1); expect(restarted.visible().timeFeeLogs).toHaveLength(1);
    } finally { restarted.controller.dispose(); }
  });
});
