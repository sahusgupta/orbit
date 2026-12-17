import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedState } from '../../../domain/state';
import type { AppState } from '../../../domain/types';
import type { ManagementCommandSessionStatus } from './session';
import { buildPlayerProfile } from '../../../application/management/profileCommands';

const boundary = vi.hoisted(() => ({
  state: { cursor: 2, pendingCount: 1, knownCommandTypes: [] as Array<'waitlist.arrive' | 'profile.checkIn'> },
  capabilities: vi.fn(), loadCheckpoint: vi.fn(), execute: vi.fn(),
  initialize: vi.fn(), enqueue: vi.fn(), createController: vi.fn(),
  replay: vi.fn(), receipt: vi.fn(),
  submitProfile: vi.fn(), catchUp: vi.fn(),
  acceptCheckpoint: vi.fn<(revision: number) => Promise<void>>(),
  resumeAfterSignIn: vi.fn<() => Promise<void>>(),
  admission: { ready: true, pending: false, revision: 2 },
  m1Pending: false,
  controllerOptions: undefined as Parameters<typeof import('./controller').createManagementCommandController>[0] | undefined
}));
vi.mock('./storage', () => ({ createIndexedDbCommandBackend: () => ({ heads: async () => [] }) }));
vi.mock('./journal', () => ({ createManagementCommandJournal: async () => ({ state: async () => boundary.state }) }));
vi.mock('../managementPersistence', () => ({ loadDesktopManagementStateForAccount: (...args: unknown[]) => boundary.loadCheckpoint(...args),
  getManagementDurablePendingAdmission: () => ({ pending: boundary.m1Pending }) }));
vi.mock('./controller', () => ({ createManagementCommandController: async (options: Parameters<typeof import('./controller').createManagementCommandController>[0]) => {
  boundary.createController(); boundary.controllerOptions = options;
  return { initialize: async () => { options.onStatus?.({ ready: true, pendingCount: boundary.state.pendingCount,
    queueBytes: 1024, capacityWarning: false, oldestPendingAgeMs: 0, authRequired: false, conflicts: [], operations: [], publicationDelayed: false, publicationStatus: 'unknown', revision: 2 }); await boundary.initialize(); },
    enqueueArrival: boundary.enqueue, replay: boundary.replay, catchUp: boundary.catchUp, journal: { get: boundary.receipt },
    submitProfileCheckIn: async (input: unknown) => {
      const permission = await options.admitProfileCheckIn?.();
      if (permission !== true && (!permission || typeof permission !== 'object' || !permission.allowed)) throw new Error('Current online profile support is required.');
      return boundary.submitProfile(input);
    },
    getSnapshotAdmission: () => boundary.admission,
    acceptCheckpoint: boundary.acceptCheckpoint, resumeAfterSignIn: boundary.resumeAfterSignIn,
    pause: vi.fn(), dispose: vi.fn(), flushLocalWrites: async () => undefined };
} }));

import { createManagementCommandSession } from './session';

const state = (): AppState => ({ ...structuredClone(seedState), settings: { ...structuredClone(seedState.settings),
  pilotAccess: { authorized: true, authorizationCode: 'LOCAL-SYNTHETIC-ACCESS', licenseId: 'command-fixture',
    activatedAt: '2026-11-03T12:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z' },
  accountLogin: { username: 'staff@example.test', passwordHash: 'synthetic-hash', passwordSalt: 'synthetic-salt', createdAt: '2026-11-03T12:00:00.000Z' } },
  interests: [{ id: 'arrival-one', gameId: 'game-one', status: 'Interested', timestamp: '2026-11-03T12:00:00.000Z',
    interestedAt: '2026-11-03T12:00:00.000Z', playerName: 'Synthetic', notes: '' }] });

async function start(onArrivalConfirmed?: (interestId: string) => void | Promise<void>) {
  let current = state(); let view: ManagementCommandSessionStatus | undefined;
  const session = await createManagementCommandSession({ getState: () => current, authenticated: () => true, isLive: () => true,
    snapshotPending: () => false, onState: (next) => { current = next; }, onStatus: (next) => { view = next; }, onArrivalConfirmed });
  await vi.waitFor(() => expect(view?.mode).not.toBe('loading'));
  return session;
}

describe('command session retained-capability startup', () => {
  beforeEach(() => {
    vi.clearAllMocks(); boundary.initialize.mockReset(); boundary.state = { cursor: 2, pendingCount: 1, knownCommandTypes: [] }; boundary.controllerOptions = undefined;
    boundary.enqueue.mockResolvedValue({ queued: true, provisional: true, operationId: 'foreground-arrival' });
    boundary.replay.mockResolvedValue(undefined); boundary.receipt.mockResolvedValue(undefined);
    boundary.catchUp.mockResolvedValue(undefined);
    boundary.admission = { ready: true, pending: false, revision: 2 };
    boundary.acceptCheckpoint.mockReset();
    boundary.acceptCheckpoint.mockImplementation(async (revision) => { boundary.admission.revision = revision; });
    boundary.resumeAfterSignIn.mockReset(); boundary.resumeAfterSignIn.mockResolvedValue(undefined);
    boundary.m1Pending = false;
    boundary.submitProfile.mockResolvedValue({ queued: true, provisional: false, operationId: 'profile-check-in', confirmed: false, serverCommitted: false, noop: false });
    boundary.capabilities.mockRejectedValue(new Error('Synthetic offline negotiation.'));
    boundary.loadCheckpoint.mockImplementation(async () => ({ schemaVersion: 5, savedAt: '', accountKey: 'command-fixture', state: state(),
      revision: 1, authoritative: false, pending: false, source: 'offline-cache' }));
    vi.stubGlobal('window', { tableManagerDesktop: { getPersistenceCapabilities: boundary.capabilities, executeManagementCommand: boundary.execute,
      loadManagementChanges: async () => ({ ok: false, httpStatus: 0 }), lookupManagementCommand: async () => ({ ok: false, httpStatus: 0 }),
      cancelManagementCommand: async () => ({ ok: false, httpStatus: 0 }), recordClientEvent: vi.fn(async () => ({ ok: true })) } });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('confirms startup recovery only from the live canonical controller with every snapshot/admission barrier clear', async () => {
    boundary.state.pendingCount = 0;
    let current = state(); let authenticated = true; let live = true; let snapshotPending = false;
    const session = await createManagementCommandSession({ getState: () => current, authenticated: () => authenticated,
      isLive: () => live, snapshotPending: () => snapshotPending, onState: (next) => { current = next; }, onStatus: () => undefined });
    try {
      await vi.waitFor(() => expect(session.getView().mode).toBe('active'));
      expect(session.canConfirmStartupState()).toBe(true);
      boundary.admission.pending = true; expect(session.canConfirmStartupState()).toBe(false); boundary.admission.pending = false;
      boundary.admission.ready = false; expect(session.canConfirmStartupState()).toBe(false); boundary.admission.ready = true;
      boundary.admission.revision = 0; expect(session.canConfirmStartupState()).toBe(false); boundary.admission.revision = 2;
      snapshotPending = true; expect(session.canConfirmStartupState()).toBe(false); snapshotPending = false;
      boundary.m1Pending = true; expect(session.canConfirmStartupState()).toBe(false); boundary.m1Pending = false;
      const status = session.getView().status; const options = boundary.controllerOptions;
      if (!status || !options) throw new Error('Expected the current canonical controller status.');
      options.onStatus?.({ ...status, ready: false }); expect(session.canConfirmStartupState()).toBe(false);
      options.onStatus?.(status);
      authenticated = false; expect(session.canConfirmStartupState()).toBe(false); authenticated = true;
      live = false; expect(session.canConfirmStartupState()).toBe(false); live = true;
      const original = current; const login = current.settings.accountLogin;
      if (!login) throw new Error('Expected the synthetic principal.');
      current = { ...current, settings: { ...current.settings, accountLogin: { ...login, username: 'other@example.test' } } };
      expect(session.canConfirmStartupState()).toBe(false); current = original;
      expect(session.canConfirmStartupState()).toBe(true);
      session.getSnapshotContext(); expect(session.canConfirmStartupState()).toBe(false);
    } finally { session.dispose(); }
    expect(session.canConfirmStartupState()).toBe(false);
  });

  it('starts retained offline work against its labelled cached baseline without authorizing network execution', async () => {
    const session = await start();
    try {
      expect(boundary.initialize).toHaveBeenCalledOnce();
      expect(boundary.controllerOptions?.getContext().baselineRevision).toBe(1);
      expect(session.getView()).toMatchObject({ mode: 'active', retainedCount: 1 });
      await session.enqueueArrival('arrival-one'); expect(boundary.enqueue).toHaveBeenCalledOnce();
      const result = await boundary.controllerOptions?.transport.execute({ protocol: 'management-commands-v1', accountKey: 'command-fixture',
        operationId: 'arrival-test', type: 'waitlist.arrive', interestId: 'arrival-one', precondition: { status: 'Interested', gameId: 'game-one', timestamp: '2026-11-03T12:00:00.000Z' } });
      expect(result).toMatchObject({ ok: false, code: 'COMMAND_CAPABILITY_UNAVAILABLE' });
      expect(boundary.execute).not.toHaveBeenCalled();
    } finally { session.dispose(); }
  });

  it('keeps a prior command cursor and per-window snapshot CAS when the feature is explicitly disabled with no pending work', async () => {
    boundary.state = { cursor: 2, pendingCount: 0, knownCommandTypes: [] }; boundary.capabilities.mockResolvedValue({ ok: true, commands: { enabled: false } });
    const session = await start();
    try {
      expect(session.getView().mode).toBe('active');
      await expect(session.enqueueArrival('arrival-one')).rejects.toThrow('Compatible command support');
      expect(session.getSnapshotContext()).toEqual({ expectedRevision: 2 });
      expect(boundary.enqueue).not.toHaveBeenCalled();
    } finally { session.dispose(); }
  });

  it('captures per-window CAS for a disabled venue without prior commands and preserves only its canonical room', async () => {
    boundary.state = { cursor: 0, pendingCount: 0, knownCommandTypes: [] }; boundary.capabilities.mockResolvedValue({ ok: true, commands: null });
    const session = await start();
    try {
      expect(session.getView().mode).toBe('disabled'); expect(session.getSnapshotContext()).toEqual({ expectedRevision: 1 });
      expect(() => session.getSnapshotContext()).toThrow('previous room save');
      expect(boundary.createController).not.toHaveBeenCalled();
      const adopted = { ...state(), scriptTemplates: ['Verified canonical server data'] };
      await session.acceptCheckpoint(adopted, 7);
      expect(session.getView().mode).toBe('disabled'); expect(session.getCanonicalState()).toBe(adopted);
      await session.beforePreserve(); expect(session.getPreservationContext()).toEqual({ expectedRevision: 7 });
      expect(session.getSnapshotContext()).toEqual({ expectedRevision: 7 });
    } finally { session.dispose(); }
  });

  it('keeps a recovery controller accessible but rejects update preservation when no verified baseline exists', async () => {
    boundary.loadCheckpoint.mockResolvedValue(undefined); boundary.initialize.mockRejectedValue(new Error('No matching checkpoint.'));
    const session = await start();
    try {
      expect(session.getView()).toMatchObject({ mode: 'unavailable', retainedCount: 1 });
      expect(session.getController()).toBeDefined();
      await expect(session.beforePreserve()).rejects.toThrow('Complete pending-work recovery');
      expect(() => session.getPreservationContext()).toThrow('verified canonical room');
    } finally { session.dispose(); }
  });

  it('uses create-only CAS zero when a disabled venue has no verified checkpoint and recovers after its snapshot', async () => {
    boundary.state = { cursor: 0, pendingCount: 0, knownCommandTypes: [] }; boundary.capabilities.mockResolvedValue({ ok: true, commands: null });
    boundary.loadCheckpoint.mockResolvedValue(undefined);
    const session = await start();
    try {
      expect(session.getSnapshotContext()).toEqual({ expectedRevision: 0 });
      await expect(session.beforePreserve()).rejects.toThrow('Complete pending-work recovery');
      boundary.loadCheckpoint.mockResolvedValue({ accountKey: 'command-fixture', state: state(), revision: 4, pending: false, authoritative: true });
      await session.snapshotFinished(false);
      expect(session.getView().mode).toBe('disabled');
      expect(session.getSnapshotContext()).toEqual({ expectedRevision: 4 });
      expect(boundary.createController).not.toHaveBeenCalled();
    } finally { session.dispose(); }
  });

  it('renegotiates disabled support after its bounded interval and activates compatible commands without dropping per-window CAS', async () => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    boundary.state = { cursor: 0, pendingCount: 0, knownCommandTypes: [] }; boundary.capabilities.mockResolvedValue({ ok: true, commands: null });
    const session = await start();
    try {
      const callback = timer.mock.calls.find((call) => call[1] === 5000)?.[0];
      if (typeof callback !== 'function') throw new Error('Capability renegotiation was not scheduled.');
      boundary.capabilities.mockResolvedValue({ ok: true, commands: { enabled: true, protocol: 'management-commands-v1', maximumCommandBytes: 16384 } });
      callback();
      await vi.waitFor(() => expect(boundary.createController).toHaveBeenCalledOnce());
      expect(session.getView().mode).toBe('active');
      expect(session.getSnapshotContext()).toEqual({ expectedRevision: 2 });
    } finally { session.dispose(); }
  });

  it('retains the snapshot barrier while pending and releases it only after the next checkpoint read', async () => {
    boundary.state = { cursor: 0, pendingCount: 0, knownCommandTypes: [] };
    boundary.capabilities.mockResolvedValue({ ok: true, commands: null });
    const session = await start();
    try {
      expect(session.getSnapshotContext()).toEqual({ expectedRevision: 1 });
      const reads = boundary.loadCheckpoint.mock.calls.length;
      await session.snapshotFinished(true);
      expect(boundary.loadCheckpoint).toHaveBeenCalledTimes(reads);
      expect(() => session.getSnapshotContext()).toThrow('previous room save');
      const committed = { ...state(), scriptTemplates: ['Confirmed room mutation'] };
      boundary.loadCheckpoint.mockResolvedValue({ accountKey: 'command-fixture', state: committed,
        revision: 2, pending: false, authoritative: true });
      await session.snapshotFinished(false);
      expect(session.getCanonicalState().scriptTemplates).toEqual(committed.scriptTemplates);
      expect(session.getView().mode).toBe('disabled');
      expect(session.getSnapshotContext()).toEqual({ expectedRevision: 2 });
    } finally { session.dispose(); }
  });

  it('does not revert a completed snapshot to the labelled offline cache', async () => {
    boundary.state = { cursor: 0, pendingCount: 0, knownCommandTypes: [] };
    boundary.capabilities.mockResolvedValue({ ok: true, commands: null });
    const session = await start();
    try {
      const canonical = session.getCanonicalState();
      session.getSnapshotContext();
      boundary.loadCheckpoint.mockResolvedValue({ accountKey: 'command-fixture', state: state(),
        revision: 1, pending: false, authoritative: false, source: 'offline-cache' });
      await session.snapshotFinished(false);
      expect(session.getView().mode).toBe('unavailable');
      expect(session.getCanonicalState()).toBe(canonical);
      expect(() => session.getSnapshotContext()).toThrow();
    } finally { session.dispose(); }
  });

  it('keeps canonical state and CAS monotonic when post-save recovery returns an older revision', async () => {
    boundary.state = { cursor: 0, pendingCount: 0, knownCommandTypes: [] };
    boundary.capabilities.mockResolvedValue({ ok: true, commands: null });
    const session = await start();
    try {
      const current = { ...state(), scriptTemplates: ['Canonical revision seven'] };
      await session.acceptCheckpoint(current, 7);
      expect(session.getSnapshotContext()).toEqual({ expectedRevision: 7 });
      boundary.loadCheckpoint.mockResolvedValue({ accountKey: 'command-fixture', state: state(),
        revision: 6, pending: false, authoritative: true });
      await session.snapshotFinished(false);
      expect(session.getView().mode).toBe('unavailable');
      expect(session.getCanonicalState()).toBe(current);
      expect(session.getPreservationContext()).toEqual({ expectedRevision: 7 });
    } finally { session.dispose(); }
  });

  it('retries protected post-save recovery after a failed read and accepts the next action with current CAS', async () => {
    boundary.state = { cursor: 0, pendingCount: 0, knownCommandTypes: [] };
    boundary.capabilities.mockResolvedValue({ ok: true, commands: null });
    const session = await start();
    try {
      session.getSnapshotContext();
      boundary.loadCheckpoint.mockRejectedValueOnce(new Error('Synthetic transient recovery failure'));
      await session.snapshotFinished(false);
      expect(session.getView().mode).toBe('unavailable');
      expect(() => session.getSnapshotContext()).toThrow();
      const committed = { ...state(), scriptTemplates: ['Recovered confirmed action'] };
      boundary.loadCheckpoint.mockResolvedValue({ accountKey: 'command-fixture', state: committed,
        revision: 2, pending: false, authoritative: true });
      await session.initialize();
      expect(session.getView().mode).toBe('disabled');
      expect(session.getCanonicalState().scriptTemplates).toEqual(committed.scriptTemplates);
      expect(session.getSnapshotContext()).toEqual({ expectedRevision: 2 });
    } finally { session.dispose(); }
  });

  it('discards an older recovery read overtaken by a separately verified checkpoint', async () => {
    boundary.state = { cursor: 0, pendingCount: 0, knownCommandTypes: [] };
    boundary.capabilities.mockResolvedValue({ ok: true, commands: null });
    const session = await start();
    try {
      session.getSnapshotContext();
      let finish: ((record: { accountKey: string; state: AppState; revision: number; authoritative: boolean }) => void) | undefined;
      boundary.loadCheckpoint.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      const pending = session.snapshotFinished(false);
      const newer = { ...state(), scriptTemplates: ['Newer verified room'] };
      await session.acceptCheckpoint(newer, 3);
      if (!finish) throw new Error('Expected the paused recovery read.');
      finish({ accountKey: 'command-fixture', state: state(), revision: 2, authoritative: true });
      await pending;
      expect(session.getCanonicalState()).toBe(newer);
      expect(session.getView().mode).toBe('disabled');
      expect(session.getSnapshotContext()).toEqual({ expectedRevision: 3 });
    } finally { session.dispose(); }
  });

  it('uses the scheduled retry after a controller checkpoint failure while keeping new actions blocked', async () => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    boundary.state.pendingCount = 0;
    const session = await start();
    try {
      const retry = timer.mock.calls.find((call) => call[1] === 5000)?.[0];
      if (typeof retry !== 'function') throw new Error('Expected the bounded recovery timer.');
      session.getSnapshotContext();
      boundary.loadCheckpoint.mockResolvedValue({ accountKey: 'command-fixture', state: state(), revision: 3, authoritative: true });
      boundary.acceptCheckpoint.mockRejectedValueOnce(new Error('Synthetic journal persistence failure'));
      await session.snapshotFinished(false);
      expect(session.getView().mode).toBe('unavailable');
      expect(() => session.getSnapshotContext()).toThrow();
      expect(boundary.resumeAfterSignIn).not.toHaveBeenCalled();
      retry();
      await vi.waitFor(() => expect(session.getView().mode).toBe('active'));
      expect(boundary.acceptCheckpoint).toHaveBeenCalledTimes(2);
      expect(boundary.resumeAfterSignIn).toHaveBeenCalledOnce();
      expect(session.getSnapshotContext()).toEqual({ expectedRevision: 3 });
    } finally { session.dispose(); }
  });

  it('coalesces concurrent recovery calls for the same snapshot into one authoritative read', async () => {
    boundary.state = { cursor: 0, pendingCount: 0, knownCommandTypes: [] };
    boundary.capabilities.mockResolvedValue({ ok: true, commands: null });
    const session = await start();
    try {
      session.getSnapshotContext();
      let finish: ((record: { accountKey: string; state: AppState; revision: number; authoritative: boolean }) => void) | undefined;
      boundary.loadCheckpoint.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      const first = session.snapshotFinished(false), second = session.snapshotFinished(false);
      expect(boundary.loadCheckpoint).toHaveBeenCalledTimes(2);
      if (!finish) throw new Error('Expected the single paused recovery read.');
      finish({ accountKey: 'command-fixture', state: state(), revision: 2, authoritative: true });
      await Promise.all([first, second]);
      expect(session.getSnapshotContext()).toEqual({ expectedRevision: 2 });
    } finally { session.dispose(); }
  });

  it('does not lend a superseded recovery promise to a newly admitted snapshot', async () => {
    boundary.state = { cursor: 0, pendingCount: 0, knownCommandTypes: [] };
    boundary.capabilities.mockResolvedValue({ ok: true, commands: null });
    const session = await start();
    try {
      session.getSnapshotContext();
      let finishOld: ((record: { accountKey: string; state: AppState; revision: number; authoritative: boolean }) => void) | undefined;
      boundary.loadCheckpoint.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }));
      const oldRecovery = session.snapshotFinished(false);
      await session.acceptCheckpoint(state(), 3);
      expect(session.getSnapshotContext()).toEqual({ expectedRevision: 3 });
      boundary.loadCheckpoint.mockResolvedValue({ accountKey: 'command-fixture', state: state(), revision: 4, authoritative: true });
      await session.snapshotFinished(false);
      expect(session.getPreservationContext()).toEqual({ expectedRevision: 4 });
      if (!finishOld) throw new Error('Expected the obsolete paused recovery read.');
      finishOld({ accountKey: 'command-fixture', state: state(), revision: 2, authoritative: true });
      await oldRecovery;
      expect(session.getView().mode).toBe('disabled');
      expect(session.getSnapshotContext()).toEqual({ expectedRevision: 4 });
    } finally { session.dispose(); }
  });

  it('does not reopen a newer snapshot while an old controller resume finishes', async () => {
    boundary.state.pendingCount = 0;
    const session = await start();
    try {
      session.getSnapshotContext();
      boundary.loadCheckpoint.mockResolvedValue({ accountKey: 'command-fixture', state: state(), revision: 3, authoritative: true });
      let resumeOld: (() => void) | undefined;
      boundary.resumeAfterSignIn.mockImplementationOnce(() => new Promise<void>((resolve) => { resumeOld = resolve; }));
      const oldRecovery = session.snapshotFinished(false);
      await vi.waitFor(() => expect(boundary.resumeAfterSignIn).toHaveBeenCalledOnce());
      await session.acceptCheckpoint(state(), 4);
      expect(session.getSnapshotContext()).toEqual({ expectedRevision: 4 });
      if (!resumeOld) throw new Error('Expected the obsolete paused controller resume.');
      resumeOld(); await oldRecovery;
      expect(session.getView().mode).toBe('loading');
      expect(() => session.getSnapshotContext()).toThrow();
      boundary.loadCheckpoint.mockResolvedValue({ accountKey: 'command-fixture', state: state(), revision: 5, authoritative: true });
      await session.snapshotFinished(false);
      expect(session.getView().mode).toBe('active');
      expect(session.getSnapshotContext()).toEqual({ expectedRevision: 5 });
    } finally { session.dispose(); }
  });

  it('observes one healthy foreground confirmation after durable enqueue, and suppresses prompting after the session closes', async () => {
    let release!: () => void; const confirmation = new Promise<void>((resolve) => { release = resolve; });
    boundary.replay.mockReturnValue(confirmation);
    boundary.receipt.mockResolvedValue({ state: 'applied', acknowledgement: { status: 'committed', noop: false } });
    const prompt = vi.fn(); const session = await start(prompt);
    try {
      await expect(session.enqueueArrival('arrival-one')).resolves.toMatchObject({ queued: true });
      expect(prompt).not.toHaveBeenCalled(); release();
      await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce());
      expect(prompt).toHaveBeenCalledWith('arrival-one');
      await session.getController()?.replay(); expect(prompt).toHaveBeenCalledOnce();
      let finish!: () => void; boundary.replay.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
      await session.enqueueArrival('arrival-one'); session.dispose(); finish(); await Promise.resolve(); await Promise.resolve();
      expect(prompt).toHaveBeenCalledOnce();
    } finally { session.dispose(); }
  });

  it('does not promote an offline or semantic-noop arrival into a prompt during a later background replay', async () => {
    boundary.receipt.mockResolvedValue({ state: 'retry' });
    const prompt = vi.fn(); const session = await start(prompt);
    try {
      await session.enqueueArrival('arrival-one');
      await vi.waitFor(() => expect(boundary.receipt).toHaveBeenCalledOnce());
      boundary.receipt.mockResolvedValue({ state: 'applied', acknowledgement: { status: 'committed', noop: false } });
      await session.getController()?.replay(); expect(prompt).not.toHaveBeenCalled();
      boundary.receipt.mockResolvedValue({ state: 'applied', acknowledgement: { status: 'committed', noop: true } });
      await session.enqueueArrival('arrival-one');
      await vi.waitFor(() => expect(boundary.receipt).toHaveBeenCalledTimes(2));
      expect(prompt).not.toHaveBeenCalled();
    } finally { session.dispose(); }
  });

  it('checks fresh per-type capabilities and passes only bounded canonical preconditions without provisional club/ledger effects', async () => {
    const canonical = state();
    canonical.games = [{ ...canonical.games[0], id: 'game-one' }];
    canonical.profiles = [buildPlayerProfile(canonical, 'Synthetic', 'game-one', { id: 'profile-one', preferredGameIds: ['game-one'] },
      { createProfileId: () => 'profile-one', todayDate: () => '2026-11-04', nextYearDate: () => '2027-11-04' })];
    boundary.loadCheckpoint.mockResolvedValue({ accountKey: 'command-fixture', state: canonical, revision: 1, pending: false, authoritative: true });
    boundary.capabilities.mockResolvedValue({ ok: true, commands: { enabled: true, protocol: 'management-commands-v1', maximumCommandBytes: 16384,
      types: { 'profile.checkIn': { enabled: true, onlineOnly: true } } } });
    const session = await start();
    try {
      const source = session.getCanonicalState(); const reads = boundary.capabilities.mock.calls.length;
      const result = await session.checkInProfile('profile-one');
      expect(result).toMatchObject({ queued: true, provisional: false, confirmed: false, foreground: false });
      expect(boundary.capabilities.mock.calls.length).toBe(reads + 1);
      expect(boundary.catchUp).toHaveBeenCalledOnce();
      expect(boundary.submitProfile).toHaveBeenCalledWith({ profileId: 'profile-one', precondition: { activeSessionId: null,
        activeInterest: { id: 'arrival-one', gameId: 'game-one', status: 'Interested', timestamp: '2026-11-03T12:00:00.000Z' } } });
      expect(session.getCanonicalState()).toBe(source);
      expect(source.playerLedger).toHaveLength(0); expect(source.interests[0].status).toBe('Interested');
    } finally { session.dispose(); }
  });

  it('does not accept profile check-in when fresh negotiation disables that type after startup', async () => {
    const canonical = state();
    canonical.games = [{ ...canonical.games[0], id: 'game-one' }];
    canonical.profiles = [buildPlayerProfile(canonical, 'Synthetic', 'game-one', { id: 'profile-one' },
      { createProfileId: () => 'profile-one', todayDate: () => '2026-11-04', nextYearDate: () => '2027-11-04' })];
    boundary.loadCheckpoint.mockResolvedValue({ accountKey: 'command-fixture', state: canonical, revision: 1, pending: false, authoritative: true });
    boundary.capabilities.mockResolvedValue({ ok: true, commands: { enabled: true, protocol: 'management-commands-v1', maximumCommandBytes: 16384,
      types: { 'profile.checkIn': { enabled: true, onlineOnly: true } } } });
    const session = await start();
    try {
      expect(session.getView().profileCheckInEnabled).toBe(true);
      boundary.capabilities.mockResolvedValue({ ok: true, commands: { enabled: true, protocol: 'management-commands-v1', maximumCommandBytes: 16384,
        types: { 'profile.checkIn': { enabled: false, onlineOnly: true } } } });
      await expect(session.checkInProfile('profile-one')).rejects.toThrow('online profile support');
      expect(boundary.submitProfile).not.toHaveBeenCalled();
      expect(session.getView().profileCheckInEnabled).toBe(false);
      expect(session.getView().profileCheckInRouted).toBe(true);
      expect(session.getCanonicalState().playerLedger).toHaveLength(0);
    } finally { session.dispose(); }
  });

  it('keeps profile commands routed after a failed capability lookup instead of allowing a legacy retry', async () => {
    const canonical = state();
    canonical.games = [{ ...canonical.games[0], id: 'game-one' }];
    canonical.profiles = [buildPlayerProfile(canonical, 'Synthetic', 'game-one', { id: 'profile-one' },
      { createProfileId: () => 'profile-one', todayDate: () => '2026-11-04', nextYearDate: () => '2027-11-04' })];
    boundary.loadCheckpoint.mockResolvedValue({ accountKey: 'command-fixture', state: canonical, revision: 1, pending: false, authoritative: true });
    boundary.capabilities.mockResolvedValue({ ok: true, commands: { enabled: true, protocol: 'management-commands-v1', maximumCommandBytes: 16384,
      types: { 'profile.checkIn': { enabled: true, onlineOnly: true } } } });
    const session = await start();
    try {
      expect(session.getView().profileCheckInRouted).toBe(true);
      boundary.capabilities.mockRejectedValue(new Error('Synthetic disconnected capability lookup.'));
      await expect(session.checkInProfile('profile-one')).rejects.toThrow('online profile support');
      expect(session.getView()).toMatchObject({ profileCheckInEnabled: false, profileCheckInRouted: true });
      expect(boundary.submitProfile).not.toHaveBeenCalled();
      expect(session.getCanonicalState().playerLedger).toHaveLength(0);
    } finally { session.dispose(); }
  });

  it('restores routing knowledge after all profile operations were compacted and negotiation is unavailable', async () => {
    boundary.state = { cursor: 800, pendingCount: 0, knownCommandTypes: ['profile.checkIn'] };
    const session = await start();
    try {
      expect(session.getView()).toMatchObject({ mode: 'active', profileCheckInEnabled: false, profileCheckInRouted: true });
      await expect(session.checkInProfile('missing-profile')).rejects.toThrow('profile');
      expect(boundary.submitProfile).not.toHaveBeenCalled();
    } finally { session.dispose(); }
  });

  it('leaves an unused, explicitly disabled profile workflow eligible for its compatibility path', async () => {
    boundary.state = { cursor: 0, pendingCount: 0, knownCommandTypes: [] };
    boundary.capabilities.mockResolvedValue({ ok: true, commands: { enabled: false } });
    const session = await start();
    try { expect(session.getView()).toMatchObject({ mode: 'disabled', profileCheckInEnabled: false, profileCheckInRouted: false }); }
    finally { session.dispose(); }
  });

  it('confirms the committed check-in but suppresses a foreground table prompt while unrelated work is still pending', async () => {
    const canonical = state();
    canonical.games = [{ ...canonical.games[0], id: 'game-one' }];
    canonical.profiles = [buildPlayerProfile(canonical, 'Synthetic', 'game-one', { id: 'profile-one' },
      { createProfileId: () => 'profile-one', todayDate: () => '2026-11-04', nextYearDate: () => '2027-11-04' })];
    boundary.loadCheckpoint.mockResolvedValue({ accountKey: 'command-fixture', state: canonical, revision: 1, pending: false, authoritative: true });
    boundary.capabilities.mockResolvedValue({ ok: true, commands: { enabled: true, protocol: 'management-commands-v1', maximumCommandBytes: 16384,
      types: { 'profile.checkIn': { enabled: true, onlineOnly: true } } } });
    boundary.submitProfile.mockResolvedValue({ queued: true, provisional: false, operationId: 'profile-check-in', confirmed: true, serverCommitted: true, noop: false });
    boundary.admission = { ready: true, pending: true, revision: 2 };
    const session = await start();
    try { await expect(session.checkInProfile('profile-one')).resolves.toMatchObject({ confirmed: true, foreground: false }); }
    finally { session.dispose(); }
  });

  it('learns a newly enabled profile type in an open healthy window without reinitializing its active replay controller', async () => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const capability = (enabled: boolean) => ({ ok: true, commands: { enabled: true, protocol: 'management-commands-v1', maximumCommandBytes: 16384,
      types: { 'profile.checkIn': { enabled, onlineOnly: true } } } });
    boundary.capabilities.mockResolvedValue(capability(false));
    const session = await start();
    try {
      expect(session.getView()).toMatchObject({ mode: 'active', profileCheckInRouted: false });
      expect(boundary.initialize).toHaveBeenCalledOnce();
      const canonical = session.getCanonicalState();
      const refresh = timer.mock.calls.find((call) => call[1] === 5000)?.[0];
      if (typeof refresh !== 'function') throw new Error('Healthy command capability refresh was not scheduled.');
      boundary.capabilities.mockResolvedValue(capability(true)); refresh();
      await vi.waitFor(() => expect(session.getView().profileCheckInRouted).toBe(true));
      expect(session.getView()).toMatchObject({ mode: 'active', profileCheckInEnabled: true });
      expect(boundary.createController).toHaveBeenCalledOnce(); expect(boundary.initialize).toHaveBeenCalledOnce();
      expect(session.getCanonicalState()).toBe(canonical);
      boundary.capabilities.mockRejectedValue(new Error('Synthetic refresh outage.')); refresh();
      await vi.waitFor(() => expect(session.getView().profileCheckInEnabled).toBe(false));
      expect(session.getView().profileCheckInRouted).toBe(true);
      expect(boundary.initialize).toHaveBeenCalledOnce();
    } finally { session.dispose(); }
  });

  it('requires online admission during unknown capability without making a never-used disabled profile type permanently active', async () => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const disabled = { ok: true, commands: { enabled: true, protocol: 'management-commands-v1', maximumCommandBytes: 16384,
      types: { 'profile.checkIn': { enabled: false, onlineOnly: true } } } };
    boundary.capabilities.mockResolvedValue(disabled);
    const session = await start();
    try {
      expect(session.getView().profileCheckInRouted).toBe(false);
      const refresh = timer.mock.calls.find((call) => call[1] === 5000)?.[0];
      if (typeof refresh !== 'function') throw new Error('Capability refresh was not scheduled.');
      boundary.capabilities.mockRejectedValue(new Error('Synthetic unknown profile capabilities.')); refresh();
      await vi.waitFor(() => expect(session.getView().profileCheckInRouted).toBe(true));
      expect(session.getView().profileCheckInEnabled).toBe(false);
      expect(boundary.enqueue).not.toHaveBeenCalled(); expect(boundary.submitProfile).not.toHaveBeenCalled();
      boundary.capabilities.mockResolvedValue(disabled); refresh();
      await vi.waitFor(() => expect(session.getView().profileCheckInRouted).toBe(false));
      expect(boundary.initialize).toHaveBeenCalledOnce();
    } finally { session.dispose(); }
  });
});
