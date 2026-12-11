import { afterEach, describe, expect, it, vi } from 'vitest';
import { managementCommandProtocol, type RecordingCommand, type RecordingConfirmation } from '../../../domain/managementCommands';
import type { DurableManagementCommand } from './journal';
import { createRecordingOutcomeObserver } from './recordingOutcomes';
import { recordingCommands, recordingDelta } from './recordingTestSupport';

const command = (id: string): RecordingCommand => ({ ...recordingCommands()[2], operationId: id });
const row = (intent: RecordingCommand): DurableManagementCommand => ({ schemaVersion: 1, command: intent,
  projection: intent.type === 'player.seat' ? { operationId: intent.operationId, type: intent.type, profileId: intent.profileId, tableId: intent.tableId, order: 1 }
    : { operationId: intent.operationId, type: intent.type, playerSessionId: intent.playerSessionId, order: 1 },
  dependencies: [], state: 'pending', createdAt: '2026-11-04T12:00:00Z', attempts: 0, nextAttemptAt: 0 });
const committed = (original: DurableManagementCommand, state: 'acknowledged' | 'applied' = 'applied'): DurableManagementCommand => ({ ...original, state,
  acknowledgement: { ok: true, protocol: managementCommandProtocol, accountKey: original.command.accountKey, operationId: original.command.operationId,
    status: 'committed', revision: 2, duplicate: false, delta: recordingDelta(command(original.command.operationId)) } });

function fixture() {
  const rows = new Map<string, DurableManagementCommand>(); const confirmed: RecordingConfirmation[] = [];
  let revision = 1; let live = true; let snapshot = false; let failures = 0; let time = 0;
  const observer = createRecordingOutcomeObserver({ getOperation: async (id) => {
    if (failures) { failures -= 1; throw new Error('Synthetic temporary protected read failure.'); } return rows.get(id);
  }, revision: () => revision, isLive: () => live, snapshotPending: () => snapshot, now: () => time,
  onConfirmed: (event) => { confirmed.push(event); } });
  return { observer, rows, confirmed, revision: (value: number) => { revision = value; }, live: (value: boolean) => { live = value; },
    snapshot: (value: boolean) => { snapshot = value; }, failures: (value: number) => { failures = value; }, time: (value: number) => { time = value; } };
}
afterEach(() => vi.useRealTimers());

describe('bounded original recording completion observation', () => {
  it('finishes a fresh coalesced pass after an in-flight read captured the old pending receipt', async () => {
    const intent = command('stale-read'); const rows = new Map<string, DurableManagementCommand>(); let revision = 1;
    let release: () => void = () => undefined; let entered: () => void = () => undefined;
    const gate = new Promise<void>((finish) => { release = finish; }); const captured = new Promise<void>((finish) => { entered = finish; });
    let block = false; const confirmed: string[] = [];
    const observer = createRecordingOutcomeObserver({ isLive: () => true, snapshotPending: () => false, revision: () => revision,
      getOperation: async (id) => { const value = rows.get(id); if (block) { block = false; entered(); await gate; } return value; },
      onConfirmed: (event) => { confirmed.push(event.operationId); } });
    const finish = await observer.registerOwn(intent); rows.set(intent.operationId, row(intent)); block = true; finish(); await captured;
    rows.set(intent.operationId, committed(row(intent))); revision = 2; const barrier = observer.inspectBeforeCompaction();
    expect(confirmed).toEqual([]); release(); await barrier;
    expect(confirmed).toEqual([intent.operationId]); expect(observer.consume(intent.operationId)).toMatchObject({ confirmed: true }); observer.dispose();
  });

  it('refuses compaction after a transient protected-read failure while leaving ordinary timer/status reads isolated', async () => {
    const test = fixture(); const intent = command('compaction-read'); const finish = await test.observer.registerOwn(intent);
    test.rows.set(intent.operationId, row(intent)); finish(); await test.observer.inspect();
    test.rows.set(intent.operationId, committed(row(intent))); test.revision(2); test.failures(1);
    await expect(test.observer.inspectBeforeCompaction()).rejects.toMatchObject({ code: 'COMMAND_LOCAL_OBSERVATION_REQUIRED' });
    expect(test.confirmed).toEqual([]); expect(test.observer.sizes().own).toBe(1);
    await test.observer.inspectBeforeCompaction(); expect(test.confirmed).toHaveLength(1); test.observer.dispose();
  });

  it('waits beyond a server ACK until ordered canonical adoption and the snapshot barrier are clear', async () => {
    const test = fixture(); const intent = command('own-one'); const finish = await test.observer.registerOwn(intent);
    test.rows.set(intent.operationId, committed(row(intent), 'acknowledged')); finish();
    let resolved = false; const pending = test.observer.wait(intent.operationId).then((result) => { resolved = true; return result; });
    await test.observer.inspect(); expect(resolved).toBe(false); expect(test.confirmed).toEqual([]);
    test.rows.set(intent.operationId, committed(row(intent))); test.revision(2); test.snapshot(true);
    await test.observer.inspect(); expect(resolved).toBe(false);
    test.snapshot(false); await test.observer.inspect();
    expect(await pending).toEqual({ confirmed: true, serverCommitted: true, cancelled: false, conflict: false });
    expect(test.confirmed).toEqual([{ operationId: intent.operationId, type: intent.type }]); test.observer.dispose();
  });

  it('rechecks a transient terminal receipt read failure with one bounded timer and no new projection event', async () => {
    vi.useFakeTimers(); const test = fixture(); const intent = command('retry-read');
    const finish = await test.observer.registerOwn(intent); test.rows.set(intent.operationId, row(intent)); finish();
    await test.observer.inspect(); const pending = test.observer.wait(intent.operationId); await test.observer.inspect();
    test.rows.set(intent.operationId, committed(row(intent))); test.revision(2); test.failures(1);
    await test.observer.inspect(); expect(test.confirmed).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toMatchObject({ confirmed: true, serverCommitted: true }); expect(test.confirmed).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0); test.observer.dispose();
  });

  it('lets an unrelated original wait complete while another remains uncertain, and retains cancellation inputs', async () => {
    const test = fixture(); const a = command('uncertain-a'); const b = command('complete-b');
    const finishA = await test.observer.registerOwn(a); const finishB = await test.observer.registerOwn(b);
    test.rows.set(a.operationId, row(a)); test.rows.set(b.operationId, row(b)); finishA(); finishB();
    const waitingA = test.observer.wait(a.operationId); const waitingB = test.observer.wait(b.operationId); await test.observer.inspect();
    test.rows.set(b.operationId, committed(row(b))); test.revision(2); await test.observer.inspect();
    expect(await waitingB).toMatchObject({ confirmed: true }); expect(test.observer.sizes().waiting).toBe(1);
    test.rows.set(a.operationId, { ...row(a), state: 'cancelled' }); await test.observer.inspect();
    expect(await waitingA).toMatchObject({ confirmed: false, cancelled: true }); expect(test.confirmed.map((item) => item.operationId)).toEqual([b.operationId]);
    test.observer.dispose();
  });

  it('never treats imported or another device receipt as this screen original submission', async () => {
    const test = fixture(); const intent = command('imported'); test.rows.set(intent.operationId, committed(row(intent))); test.revision(2);
    const finish = await test.observer.registerOwn(intent); finish();
    expect(await test.observer.wait(intent.operationId)).toMatchObject({ confirmed: true }); expect(test.confirmed).toEqual([]); test.observer.dispose();
  });

  it('keeps receipt verification and privacy recovery distinct from business confirmation', async () => {
    const test = fixture(); const intent = command('privacy'); const finish = await test.observer.registerOwn(intent);
    test.rows.set(intent.operationId, { ...row(intent), state: 'applied', needsReceiptVerification: true, privacyReceipt: { operationId: intent.operationId, revision: 2 } }); finish();
    const waiting = test.observer.wait(intent.operationId); test.revision(2); await test.observer.inspect(); expect(test.confirmed).toEqual([]);
    test.rows.set(intent.operationId, { ...row(intent), state: 'applied', privacyReceipt: { operationId: intent.operationId, revision: 2 } });
    await test.observer.inspect(); expect(await waiting).toMatchObject({ confirmed: true, serverCommitted: true }); test.observer.dispose();
  });

  it('resolves a waiting screen as unconfirmed on account change or disposal without altering protected intent', async () => {
    vi.useFakeTimers(); const test = fixture(); const intent = command('old-account'); test.rows.set(intent.operationId, row(intent));
    const waiting = test.observer.wait(intent.operationId); await test.observer.inspect(); test.live(false);
    await vi.advanceTimersByTimeAsync(1000); expect(await waiting).toMatchObject({ confirmed: false });
    expect(test.rows.get(intent.operationId)?.state).toBe('pending'); expect(test.confirmed).toEqual([]); test.observer.dispose();
    expect(await test.observer.wait(intent.operationId)).toMatchObject({ confirmed: false });
  });

  it('prunes 10000 completed original observers while retaining a bounded recent handoff cache', async () => {
    const test = fixture(); test.revision(2);
    for (let index = 0; index < 10_000; index += 1) {
      const intent = command(`completed:${index}`); const finish = await test.observer.registerOwn(intent);
      test.rows.set(intent.operationId, committed(row(intent))); finish(); await test.observer.inspect(); test.rows.delete(intent.operationId);
    }
    expect(test.confirmed).toHaveLength(10_000); expect(test.observer.sizes()).toEqual({ own: 0, waiting: 0, completed: 128 });
    test.time(60_001); expect(test.observer.consume('completed:9999')).toBeUndefined();
    expect(test.observer.sizes()).toEqual({ own: 0, waiting: 0, completed: 0 }); test.observer.dispose();
  });
});
