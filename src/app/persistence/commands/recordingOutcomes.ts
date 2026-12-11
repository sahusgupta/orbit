import { isCanonicalCommandType, type CanonicalCommand, type RecordingConfirmation } from '../../../domain/managementCommands';
import type { DurableManagementCommand } from './journal';
import { maximumPendingCommands } from './storage';
import { ManagementCommandError } from './protocol';

export type RecordingOutcome = { confirmed: boolean; serverCommitted: boolean; cancelled: boolean; conflict: boolean; error?: string };
type OwnIntent = { type: CanonicalCommand['type']; submitting: boolean };
type Waiting = { serverCommitted: boolean; listeners: Set<(outcome: RecordingOutcome) => void> };
const stopped = (serverCommitted = false): RecordingOutcome => ({ confirmed: false, serverCommitted, cancelled: false, conflict: false,
  error: 'This recording session changed. The original intent remains protected; review it in its original venue.' });

/** Bounded local completion observation, independent of transport workers and business authority. */
export function createRecordingOutcomeObserver(options: {
  isLive: () => boolean; snapshotPending: () => boolean; revision: () => number;
  getOperation: (operationId: string) => Promise<DurableManagementCommand | undefined>;
  onConfirmed?: (event: RecordingConfirmation) => void | Promise<void>;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const own = new Map<string, OwnIntent>(); const waiting = new Map<string, Waiting>();
  const completed = new Map<string, { outcome: RecordingOutcome; expiresAt: number }>();
  let disposed = false; let inspecting: Promise<boolean> | undefined; let inspectAgain = false; let timer: ReturnType<typeof setTimeout> | undefined;
  const live = () => !disposed && options.isLive();
  const prune = () => {
    for (const [id, result] of completed) if (result.expiresAt <= now()) completed.delete(id);
    while (completed.size > 128) { const first = completed.keys().next().value; if (first === undefined) break; completed.delete(first); }
  };
  const stopWaiting = () => {
    for (const row of waiting.values()) for (const finish of row.listeners) finish(stopped(row.serverCommitted));
    waiting.clear(); own.clear(); completed.clear();
  };
  const schedule = () => {
    if (timer) clearTimeout(timer); timer = undefined;
    if (disposed || (!waiting.size && !own.size && !completed.size)) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (!live()) { stopWaiting(); return; }
      prune();
      if (waiting.size || own.size) void inspect();
      else schedule();
    }, waiting.size || own.size ? 1000 : 60_000);
    if (typeof timer === 'object' && 'unref' in timer) timer.unref();
  };
  const capacity = (id: string) => {
    if (!own.has(id) && !waiting.has(id) && new Set([...own.keys(), ...waiting.keys()]).size >= maximumPendingCommands) {
      throw new ManagementCommandError('COMMAND_OBSERVER_CAPACITY', 'Finish or review current recording requests before opening another confirmation wait.');
    }
  };
  const complete = (id: string, outcome: RecordingOutcome) => {
    const owned = own.get(id); own.delete(id);
    const listeners = waiting.get(id); waiting.delete(id);
    if (listeners) for (const finish of listeners.listeners) finish(outcome);
    else if (owned) { completed.set(id, { outcome, expiresAt: now() + 60_000 }); prune(); }
    if (owned && outcome.confirmed && live()) {
      try { void Promise.resolve(options.onConfirmed?.({ operationId: id, type: owned.type })).catch(() => undefined); }
      catch { /* A draft callback cannot change or roll back a confirmed business operation. */ }
    }
    schedule();
  };
  const inspect = () => {
    if (inspecting) { inspectAgain = true; return inspecting; }
    const task = (async () => {
      do {
      inspectAgain = false;
      if (!live()) { stopWaiting(); return false; }
      prune();
      for (const id of new Set([...own.keys(), ...waiting.keys()])) {
        const row = await options.getOperation(id);
        if (!live()) { stopWaiting(); return false; }
        const owned = own.get(id); const wait = waiting.get(id);
        if (!row) {
          if (owned?.submitting) continue;
          own.delete(id);
          if (wait) complete(id, { ...stopped(), error: 'The local receipt is no longer available. Review its original server outcome.' });
          continue;
        }
        if (!isCanonicalCommandType(row.command.type) || (owned && owned.type !== row.command.type)) {
          complete(id, { ...stopped(), error: 'This operation is not the original recording request.' }); continue;
        }
        const committed = row.acknowledgement?.status === 'committed' || row.privacyReceipt !== undefined;
        if (wait) wait.serverCommitted ||= committed;
        if (row.state === 'cancelled' || row.state === 'conflict') {
          const conflict = row.state === 'conflict' || row.acknowledgement?.status === 'conflict';
          complete(id, { confirmed: false, serverCommitted: committed, cancelled: !conflict, conflict }); continue;
        }
        const receiptRevision = row.acknowledgement?.revision ?? row.privacyReceipt?.revision;
        if (row.state === 'applied' && !row.needsReceiptVerification && committed && receiptRevision !== undefined
          && options.revision() >= receiptRevision && !options.snapshotPending()) {
          complete(id, { confirmed: true, serverCommitted: true, cancelled: false, conflict: false });
        }
      }
      } while (inspectAgain);
      return true;
    })().catch(() => false); // Temporary local-read failure leaves every wait and intent intact.
    inspecting = task.finally(() => { inspecting = undefined; schedule(); }); return inspecting;
  };
  return {
    async registerOwn(command: CanonicalCommand) {
      if (!live()) throw new ManagementCommandError('COMMAND_PRINCIPAL_MISMATCH', stopped().error ?? 'The recording session changed.');
      const existing = await options.getOperation(command.operationId);
      if (!live()) throw new ManagementCommandError('COMMAND_PRINCIPAL_MISMATCH', stopped().error ?? 'The recording session changed.');
      if (existing || own.has(command.operationId)) return () => undefined;
      capacity(command.operationId); const marker: OwnIntent = { type: command.type, submitting: true }; own.set(command.operationId, marker);
      return () => { if (own.get(command.operationId) === marker) marker.submitting = false; void inspect(); };
    },
    inspect,
    async inspectBeforeCompaction() {
      if (!await inspect()) throw new ManagementCommandError('COMMAND_LOCAL_OBSERVATION_REQUIRED', 'Protected recording confirmation is waiting for its local receipt. Existing work remains retained.');
    },
    consume(operationId: string) { prune(); const result = completed.get(operationId); completed.delete(operationId); schedule(); return result?.outcome; },
    wait(operationId: string): Promise<RecordingOutcome> {
      if (!live()) return Promise.resolve(stopped());
      if (!/^[A-Za-z0-9._:-]{1,128}$/.test(operationId)) return Promise.resolve({ ...stopped(), error: 'A valid recording operation ID is required.' });
      prune(); const result = completed.get(operationId); completed.delete(operationId);
      if (result) { schedule(); return Promise.resolve(result.outcome); }
      capacity(operationId); const row: Waiting = waiting.get(operationId) ?? { serverCommitted: false, listeners: new Set<(outcome: RecordingOutcome) => void>() };
      if (row.listeners.size >= 8) throw new ManagementCommandError('COMMAND_OBSERVER_CAPACITY', 'This recording already has its maximum number of confirmation waits.');
      const promise = new Promise<RecordingOutcome>((finish) => row.listeners.add(finish));
      waiting.set(operationId, row); schedule(); void inspect(); return promise;
    },
    sizes: () => ({ own: own.size, waiting: waiting.size, completed: completed.size }),
    dispose() { disposed = true; if (timer) clearTimeout(timer); stopWaiting(); }
  };
}
