import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppState, PersistedStateRecord, PilotAccess } from '../../../domain/types';
import { managementCommandProtocol, managementCommandTypes, type ManagementCommand } from '../../../domain/managementCommands';
import type { ManagementCommandBackend } from './storage';
import { recordingApi, recordingCommands, recordingState, recordingStore } from './recordingTestSupport';
import { normalizeState } from '../../../domain/state';

const boundaries = vi.hoisted(() => ({ backend: undefined as ManagementCommandBackend | undefined, load: vi.fn() }));
vi.mock('./storage', async (original) => ({ ...await original<typeof import('./storage')>(), createIndexedDbCommandBackend: () => {
  if (!boundaries.backend) throw new Error('Expected the isolated synthetic command backend.'); return boundaries.backend;
} }));
vi.mock('../managementPersistence', () => ({ loadDesktopManagementStateForAccount: (...args: unknown[]) => boundaries.load(...args),
  getManagementDurablePendingAdmission: () => ({ pending: false }) }));
import { createManagementCommandSession } from './session';

const capabilities = (types: readonly ManagementCommand['type'][] = managementCommandTypes) => ({ ok: true, commands: { enabled: true,
  protocol: managementCommandProtocol, maximumCommandBytes: 16_384,
  types: Object.fromEntries(types.map((type) => [type, { enabled: true, onlineOnly: type !== 'waitlist.arrive' }])) } });
const deferred = <T>() => { let resolve: (value: T) => void = () => undefined; const promise = new Promise<T>((finish) => { resolve = finish; }); return { promise, resolve }; };
async function fixture(options: { authoritative?: boolean; store?: ReturnType<typeof recordingStore>; source?: AppState; api?: ReturnType<typeof recordingApi> } = {}) {
  const store = options.store ?? recordingStore(); boundaries.backend = store.backend; const api = options.api ?? recordingApi(options.source);
  let current = options.source ?? recordingState(); let live = true; let authenticated = true; let authoritative = options.authoritative ?? true;
  let failExecute = false; let capability: unknown = capabilities(); let nextCaps: Promise<unknown> | undefined;
  const getCaps = vi.fn(async (_access?: PilotAccess, _options?: { supportedTypes?: readonly ManagementCommand['type'][] }) => {
    if (nextCaps) { const pending = nextCaps; nextCaps = undefined; return pending; } return capability;
  });
  const loadChanges = vi.fn(async (payload: { afterRevision: number; limit?: number; supportedTypes?: readonly ManagementCommand['type'][] }) => api.transport.changes(payload.afterRevision, payload.limit ?? 50));
  const execute = vi.fn(async (payload: { command: ManagementCommand }) => failExecute ? { ok: false, httpStatus: 503 } : api.transport.execute(payload.command));
  boundaries.load.mockReset(); boundaries.load.mockImplementation(async (): Promise<PersistedStateRecord> => ({ schemaVersion: 5, savedAt: '', accountKey: 'recording-fixture', revision: api.revision(),
    authoritative, pending: false, state: api.state(), source: authoritative ? 'api' : 'offline-cache' }));
  vi.stubGlobal('window', { tableManagerDesktop: { getPersistenceCapabilities: getCaps, executeManagementCommand: execute,
    loadManagementChanges: loadChanges, lookupManagementCommand: async ({ operationId }: { operationId: string }) => api.transport.lookup(operationId),
    cancelManagementCommand: async ({ command }: { command: ManagementCommand }) => api.transport.cancel(command), recordClientEvent: async () => ({ ok: true }) } });
  const confirmations: string[] = [];
  const session = await createManagementCommandSession({ getState: () => current, authenticated: () => authenticated, isLive: () => live,
    snapshotPending: () => false, onState: (state) => { current = state; }, onStatus: () => undefined,
    onRecordingConfirmed: ({ operationId }) => { confirmations.push(operationId); } });
  await vi.waitFor(() => {
    expect(session.getView().mode).toBe('active'); expect(session.getController()?.getSnapshotAdmission().ready).toBe(true);
  });
  return { session, store, api, execute, getCaps, loadChanges, confirmations, current: () => current,
    authoritative: (value: boolean) => { authoritative = value; }, failExecute: (value: boolean) => { failExecute = value; },
    cap: (value: unknown) => { capability = value; }, nextCap: (value: Promise<unknown>) => { nextCaps = value; },
    switchState: (value: AppState) => { current = value; }, live: (value: boolean) => { live = value; }, authenticated: (value: boolean) => { authenticated = value; } };
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('session recording admission, observation and completion', () => {
  it('rejects an older checkpoint without changing the canonical frame, cursor, raw timer proof or pending admission', async () => {
    const test = await fixture();
    try {
      expect(await test.session.recordBuyIn({ playerSessionId: 'session-a', amount: 25, note: '', operationId: 'newer-canonical' }))
        .toMatchObject({ confirmed: true });
      const canonical = test.session.getCanonicalState();
      const visible = test.current();
      const admission = test.session.getController()?.getSnapshotAdmission();
      const journal = await test.session.getController()?.journal.state();
      await expect(test.session.acceptCheckpoint(normalizeState(recordingState()), 1)).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_INVALID' });
      expect(test.session.getCanonicalState()).toBe(canonical);
      expect(test.current()).toBe(visible);
      expect(test.session.getController()?.getSnapshotAdmission()).toEqual(admission);
      expect(await test.session.getController()?.journal.state()).toEqual(journal);
      expect(await test.session.purchaseTime({ playerSessionId: 'session-a', minutes: 30, operationId: 'unchanged-timer-proof' }))
        .toMatchObject({ confirmed: true });
      const sent = test.api.sent.at(-1);
      if (!sent || sent.type !== 'session.time.purchase') throw new Error('Expected unchanged raw timer proof.');
      expect(Object.hasOwn(sent.precondition.timer, 'timeCreditAppliedMinutes')).toBe(false);
      expect(boundaries.load).toHaveBeenCalledOnce();
      expect(test.api.effects()).toBe(2);
    } finally { test.session.dispose(); }
  });

  it('requires raw timer review after adopting a normalized canonical checkpoint and then accepts the next current recording', async () => {
    const test = await fixture();
    try {
      await test.api.transport.execute(recordingCommands(test.api.state())[2]);
      await test.session.acceptCheckpoint(normalizeState(test.api.state()), test.api.revision());
      const sends = test.api.sent.length;
      await expect(test.session.purchaseTime({ playerSessionId: 'session-a', minutes: 30, operationId: 'checkpoint-time' }))
        .rejects.toMatchObject({ code: 'COMMAND_RECORDING_REVIEW' });
      expect(test.api.sent).toHaveLength(sends);
      expect((await test.session.getController()?.journal.state())?.pendingCount).toBe(0);
      expect(await test.session.purchaseTime({ playerSessionId: 'session-a', minutes: 30, operationId: 'reviewed-time' }))
        .toMatchObject({ confirmed: true });
      const sent = test.api.sent.at(-1);
      if (!sent || sent.type !== 'session.time.purchase') throw new Error('Expected reviewed time.');
      expect(Object.hasOwn(sent.precondition.timer, 'timeCreditAppliedMinutes')).toBe(false);
      expect(test.api.effects()).toBe(2);
    } finally { test.session.dispose(); }
  });

  it('uses the raw authoritative timer presence although renderer normalization adds credit zero', async () => {
    const test = await fixture();
    try {
      expect(test.current().playerSessions[0].timeCreditAppliedMinutes).toBe(0);
      const accepted = await test.session.purchaseTime({ playerSessionId: 'session-a', minutes: 30, operationId: 'session-time' });
      expect(accepted).toMatchObject({ confirmed: true, serverCommitted: true, provisional: false });
      const sent = test.api.sent[0]; if (sent.type !== 'session.time.purchase') throw new Error('Expected time.');
      expect(Object.hasOwn(sent.precondition.timer, 'timeCreditAppliedMinutes')).toBe(false);
      expect(test.api.effects()).toBe(1); expect(test.current().timeFeeLogs).toHaveLength(1);
      expect(boundaries.load).toHaveBeenCalledOnce(); // Normal recording admission uses a bounded feed, never another full checkpoint.
    } finally { test.session.dispose(); }
  });

  it('requires an authoritative raw reload after update-preservation cache and review before accepting financial intent', async () => {
    const normalized = recordingState(); normalized.playerSessions[0].timeCreditAppliedMinutes = 0;
    const api = recordingApi(recordingState()); const test = await fixture({ authoritative: false, source: normalized, api });
    try {
      await expect(test.session.purchaseTime({ playerSessionId: 'session-a', minutes: 30 })).rejects.toMatchObject({ code: 'COMMAND_RECORDING_CONTEXT' });
      expect(test.api.sent).toEqual([]); expect((await test.session.getController()?.journal.state())?.pendingCount).toBe(0);
      test.authoritative(true);
      await expect(test.session.purchaseTime({ playerSessionId: 'session-a', minutes: 30 })).rejects.toMatchObject({ code: 'COMMAND_RECORDING_REVIEW' });
      expect(test.api.sent).toEqual([]); const accepted = await test.session.purchaseTime({ playerSessionId: 'session-a', minutes: 30 });
      expect(accepted.confirmed).toBe(true); const sent = test.api.sent[0];
      if (sent.type !== 'session.time.purchase') throw new Error('Expected time.'); expect(Object.hasOwn(sent.precondition.timer, 'timeCreditAppliedMinutes')).toBe(false);
    } finally { test.session.dispose(); }
  });

  it('keeps safe offline arrival available while non-authoritative cache cannot admit a new financial observation', async () => {
    const state = recordingState(); state.interests = [{ id: 'offline-interest', gameId: 'game-one', status: 'Interested',
      playerName: 'Synthetic offline', notes: '', timestamp: '2026-11-04T12:00:00Z', interestedAt: '2026-11-04T12:00:00Z' }];
    const test = await fixture({ source: state, authoritative: false });
    try {
      test.cap(undefined); await test.session.initialize();
      const accepted = await test.session.enqueueArrival('offline-interest'); expect(accepted).toMatchObject({ queued: true, provisional: true });
      expect(test.current().interests[0].status).toBe('Arrived');
      await expect(test.session.purchaseTime({ playerSessionId: 'session-a', minutes: 30 })).rejects.toMatchObject({ code: 'COMMAND_ONLINE_REQUIRED' });
      expect(test.api.effects()).toBe(0); expect(test.current().timeFeeLogs).toEqual([]);
    } finally { test.session.dispose(); }
  });

  it('captures financial observations before the fresh capability await and prevents synchronous duplicate admissions', async () => {
    const test = await fixture(); const gate = deferred<unknown>(); test.nextCap(gate.promise);
    try {
      const pending = test.session.purchaseTime({ playerSessionId: 'session-a', minutes: 30, operationId: 'original-price' });
      await expect(test.session.purchaseTime({ playerSessionId: 'session-a', minutes: 60, operationId: 'double-click' })).rejects.toMatchObject({ code: 'COMMAND_ENTITY_PENDING' });
      test.api.change((state) => ({ ...state, settings: { ...state.settings, defaultHourlyFee: 48 },
        playerSessions: state.playerSessions.map((row) => ({ ...row, timeCreditAppliedMinutes: 0 })) }));
      gate.resolve(capabilities()); expect(await pending).toMatchObject({ confirmed: false, conflict: true });
      const sent = test.api.sent[0]; if (sent.type !== 'session.time.purchase') throw new Error('Expected time.');
      expect(sent.precondition.price.hourlyFee).toBe(12); expect(Object.hasOwn(sent.precondition.timer, 'timeCreditAppliedMinutes')).toBe(false);
      expect(test.api.effects()).toBe(0); expect(test.execute).toHaveBeenCalledOnce();
    } finally { gate.resolve(capabilities()); test.session.dispose(); }
  });

  it('retains pending-only financial intent and resolves a separate screen wait only after canonical replay', async () => {
    const test = await fixture(); test.failExecute(true);
    try {
      const accepted = await test.session.recordBuyIn({ playerSessionId: 'session-a', amount: 125, note: 'Keep draft', operationId: 'draft-buyin' });
      expect(accepted).toMatchObject({ queued: true, confirmed: false, serverCommitted: false }); expect(test.current().buyIns).toEqual([]);
      expect(test.session.getView().pendingPlayerSessionIds?.has('session-a')).toBe(true);
      const pending = test.session.waitForRecordingOutcome(accepted.operationId); let resolved = false; void pending.then(() => { resolved = true; });
      await test.session.getController()?.flushLocalWrites(); expect(resolved).toBe(false); expect(test.confirmations).toEqual([]);
      test.failExecute(false); const controller = test.session.getController(); if (!controller) throw new Error('Expected controller.');
      await controller.journal.update(accepted.operationId, (row) => ({ ...row, nextAttemptAt: 0 })); await controller.replay();
      expect(await pending).toMatchObject({ confirmed: true, serverCommitted: true }); expect(test.current().buyIns).toHaveLength(1);
      expect(test.confirmations).toEqual([accepted.operationId]);
    } finally { test.session.dispose(); }
  });

  it('accepts a legacy two-type capability subset and requests only those recognized feed kinds', async () => {
    const test = await fixture();
    try {
      test.cap(capabilities(['waitlist.arrive', 'profile.checkIn'])); await test.session.initialize();
      expect(test.session.getView().recordingTypes?.['session.buyIn']).toEqual({ routed: true, enabled: false }); // Previously enabled routing is sticky.
      await test.session.getController()?.catchUp();
      expect(test.loadChanges.mock.calls.at(-1)?.[0].supportedTypes).toEqual(['waitlist.arrive', 'profile.checkIn']);
      expect(test.getCaps.mock.calls[0]?.[1]).toEqual({ supportedTypes: managementCommandTypes });
      await expect(test.session.recordBuyIn({ playerSessionId: 'session-a', amount: 50, note: '' })).rejects.toMatchObject({ code: 'COMMAND_ONLINE_REQUIRED' });
      expect(test.api.effects()).toBe(0);
    } finally { test.session.dispose(); }
  });

  it('keeps persisted type routing during unknown negotiation after restart and never falls back to a financial snapshot', async () => {
    const store = recordingStore(); const first = await fixture({ store });
    const accepted = await first.session.recordBuyIn({ playerSessionId: 'session-a', amount: 50, note: '', operationId: 'known-buyin' });
    expect(accepted.confirmed).toBe(true); await first.session.getController()?.replay(); first.session.dispose();
    const second = await fixture({ store, api: first.api });
    try {
      second.cap(undefined);
      // Controller readiness can precede completion of the initial negotiation.
      // Retry the refresh if it overlaps that in-flight initialization.
      await vi.waitFor(async () => {
        await second.session.initialize();
        expect(second.session.getView().recordingTypes?.['session.buyIn']).toEqual({ routed: true, enabled: false });
      });
      await expect(second.session.recordBuyIn({ playerSessionId: 'session-a', amount: 75, note: '' })).rejects.toMatchObject({ code: 'COMMAND_ONLINE_REQUIRED' });
      expect(second.api.effects()).toBe(1);
    } finally { second.session.dispose(); }
  });

  it('never sends a captured recording after principal change and resolves existing waits without confirmation', async () => {
    const test = await fixture(); const gate = deferred<unknown>(); test.nextCap(gate.promise);
    try {
      const pending = test.session.recordBuyIn({ playerSessionId: 'session-a', amount: 50, note: '', operationId: 'old-principal' });
      await vi.waitFor(() => expect(test.getCaps).toHaveBeenCalledTimes(2));
      const current = test.current(); const login = current.settings.accountLogin; if (!login) throw new Error('Expected synthetic account.');
      test.switchState({ ...current, settings: { ...current.settings, accountLogin: { ...login, username: 'another@example.test' } } });
      gate.resolve(capabilities()); await expect(pending).rejects.toMatchObject({ code: 'COMMAND_PRINCIPAL_MISMATCH' });
      expect(test.execute).not.toHaveBeenCalled(); expect(await test.session.waitForRecordingOutcome('old-principal')).toMatchObject({ confirmed: false });
    } finally { gate.resolve(capabilities()); test.session.dispose(); }
  });
});
