// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAccountKeyFromState } from '../../../domain/licensing';
import { normalizeState, seedState } from '../../../domain/state';
import type { AppState, PersistedStateRecord } from '../../../domain/types';
import * as persistence from '../../../app/persistence/managementPersistence';
import { adoptCanonicalManagementState, useManagementPlayerUpdateSync,
  type ManagementCanonicalAdoption, type ManagementCanonicalReadContext } from './useManagementPlayerUpdateSync';
import type { ManagementCommandBackend } from '../../../app/persistence/commands/storage';
import { managementCommandProtocol, managementCommandTypes } from '../../../domain/managementCommands';
import { recordingState, recordingStore } from '../../../app/persistence/commands/recordingTestSupport';

const commandStorage = vi.hoisted(() => ({ backend: undefined as ManagementCommandBackend | undefined }));
vi.mock('../../../app/persistence/commands/storage', async importOriginal => ({
  ...await importOriginal<typeof import('../../../app/persistence/commands/storage')>(),
  createIndexedDbCommandBackend: () => {
    if (!commandStorage.backend) throw new Error('Expected isolated command storage.');
    return commandStorage.backend;
  }
}));
vi.mock('../../../app/persistence/managementPersistence', async importOriginal => ({
  ...await importOriginal<typeof import('../../../app/persistence/managementPersistence')>(),
  getManagementDurablePendingAdmission: () => ({ pending: false }),
  hasManagementDesktopPersistence: vi.fn(),
  loadDesktopManagementStateForAccount: vi.fn(),
  subscribeToDesktopManagementStateForAccount: vi.fn(),
  loadManagementStateFromLocalBridge: vi.fn(),
  publishStateToLocalOrbitBridge: vi.fn()
}));

const source = readFileSync(resolve(process.cwd(), 'src/main.tsx'), 'utf8');
const parsed = ts.createSourceFile('main.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function actualMainAdoption(scope: Record<string, unknown>) {
  let callback: string | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'useManagementPlayerUpdateSync') {
      const options = node.arguments[0];
      if (options && ts.isObjectLiteralExpression(options)) {
        for (const property of options.properties) {
          if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === 'onAuthoritativeState') {
            callback = property.initializer.getText(parsed);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  if (!callback) throw new Error('Actual Main canonical-adoption callback missing');
  const compiled = ts.transpileModule(`const invoke = ${callback};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const value: unknown = Function(...Object.keys(scope), `${compiled}; return invoke;`)(...Object.values(scope));
  if (typeof value !== 'function') throw new Error('Actual Main canonical-adoption callback did not compose');
  return async (canonical: AppState, revision?: number, context?: ManagementCanonicalReadContext): Promise<void | ManagementCanonicalAdoption> =>
    value(canonical, revision, context);
}

function isolatedBrowserBridge(initial: AppState, initialRevision: number) {
  const accountKey = getAccountKeyFromState(initial);
  let canonical = initial;
  let revision = initialRevision;
  const saves: Array<{ expectedRevision: number }> = [];
  const fetchState: typeof fetch = async (_input, init) => {
    if (init?.method === 'POST') {
      const envelope: { state: AppState; expectedRevision: number } = JSON.parse(String(init.body));
      saves.push(envelope);
      canonical = envelope.state;
      revision += 1;
      return Response.json({ ok: true, accountKey, revision });
    }
    if (String(_input).endsWith('/capabilities')) return Response.json({}, { status: 404 });
    return Response.json({ accountKey, revision, state: canonical });
  };
  const adapter = persistence.createManagementPersistence({ bridgeBaseUrl: 'http://127.0.0.1:9', fetchState,
    firebaseEnabled: false, getDesktopPersistence: () => undefined, saveFirebaseState: async () => undefined, storage: localStorage });
  vi.mocked(persistence.hasManagementDesktopPersistence).mockReturnValue(false);
  vi.mocked(persistence.loadManagementStateFromLocalBridge).mockImplementation(adapter.loadStateFromLocalBridge);
  return { adapter, saves, advance: (state: AppState, nextRevision: number) => { canonical = state; revision = nextRevision; } };
}

describe('desktop canonical adoption retains explicit recovery admission', () => {
  let root: Root;
  let container: HTMLDivElement;
  let stateRef: { current: AppState };
  let finishLoad: (record: PersistedStateRecord) => void;
  let originalActEnvironment: unknown;
  const load = vi.mocked(persistence.loadDesktopManagementStateForAccount);
  const setState = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    originalActEnvironment = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const initial = normalizeState({
      ...structuredClone(seedState),
      settings: { ...structuredClone(seedState.settings), pilotAccess: {
        authorized: true, licenseId: 'admission-test', authorizationCode: 'synthetic-only-access',
        activatedAt: '2026-11-05', expiresAt: '2099-12-31'
      } }
    });
    initial.playerLedger = [{ id: 'retained-financial-marker', type: 'Buy-In', playerName: 'Synthetic', amount: 125.75, timestamp: '2026-11-05T00:00:00.000Z' }];
    stateRef = { current: adoptCanonicalManagementState(initial, initial) };
    finishLoad = () => { throw new Error('The actual desktop read did not start'); };
    vi.mocked(persistence.hasManagementDesktopPersistence).mockReturnValue(true);
    vi.mocked(persistence.subscribeToDesktopManagementStateForAccount).mockReturnValue(() => undefined);
    load.mockImplementation(() => new Promise((resolve) => { finishLoad = resolve; }));
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    if (originalActEnvironment === undefined) Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    else Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', originalActEnvironment);
  });

  async function mount(announce: (latest: AppState, remote: AppState) => void,
    acceptCheckpoint?: (state: AppState, revision?: number) => Promise<void>,
    commandSession?: { acceptCheckpoint: (state: AppState, revision?: number) => Promise<void> },
    ownedProjection?: { current: AppState | null }) {
    const accountKey = getAccountKeyFromState(stateRef.current);
    const durablePendingStatesRef = { current: new Map([[accountKey, stateRef.current]]) };
    const authResumeCanonicalRequiredAccountsRef = { current: new Set([accountKey]) };
    const saveSequenceRef = { current: 0 };
    const commandProjectionRef = ownedProjection ?? { current: null as AppState | null };
    const session = commandSession ?? (acceptCheckpoint ? { acceptCheckpoint } : undefined);
    const onAuthoritativeState = vi.fn(actualMainAdoption({
      durablePendingStatesRef, authResumeCanonicalRequiredAccountsRef, getAccountKeyFromState, setSaveStatus: vi.fn(),
      stateRef, saveSequenceRef, commandProjectionRef, commandSync: { getSession: () => session }
    }));
    function Harness() {
      useManagementPlayerUpdateSync({
        activeAccountKey: accountKey, hasAuthenticated: true, state: stateRef.current, stateRef,
        announceIncomingPlayerRequest: announce, isManagementSavePending: () => false,
        setSaveStatus: vi.fn(), setState, clearUndo: vi.fn(), onAuthoritativeState
      });
      return null;
    }
    await act(async () => root.render(<Harness />));
    const loader = persistence.hasManagementDesktopPersistence() ? load : persistence.loadManagementStateFromLocalBridge;
    expect(loader).toHaveBeenCalledOnce();
    return { accountKey, durablePendingStatesRef, authResumeCanonicalRequiredAccountsRef, saveSequenceRef, commandProjectionRef, onAuthoritativeState };
  }

  it.each(['announcer', 'announcement-storage'] as const)('retains the hold when %s fails before canonical adoption', async (failure) => {
    const announce = vi.fn(() => {
      if (failure === 'announcer') throw new Error('Synthetic announcement failure');
      localStorage.setItem('synthetic-announcement-marker', 'synthetic-only');
    });
    const h = await mount(announce);
    const original = stateRef.current;
    const originalLedger = structuredClone(original.playerLedger);
    if (failure === 'announcement-storage') {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Synthetic announcement storage failure'); });
    }
    const canonical: AppState = { ...structuredClone(original), staffRequests: [{
      id: 'synthetic-incoming-request', type: 'self-check-in-assistance', playerName: 'Synthetic',
      reason: 'not-found', status: 'pending', createdAt: '2026-11-05T00:01:00.000Z'
    }] };

    await act(async () => finishLoad({ state: canonical, authoritative: true, revision: 2, schemaVersion: 5, savedAt: '2026-11-05T00:01:00.000Z' }));

    expect(announce).toHaveBeenCalledOnce();
    expect(stateRef.current).toBe(original);
    expect(setState).not.toHaveBeenCalled();
    expect(stateRef.current.playerLedger).toEqual(originalLedger);
    expect(h.onAuthoritativeState).not.toHaveBeenCalled();
    expect(h.durablePendingStatesRef.current.get(h.accountKey)).toBe(original);
    expect(h.authResumeCanonicalRequiredAccountsRef.current.has(h.accountKey)).toBe(true);
  });

  it('releases the hold on the actual same-JSON canonical branch without repainting or announcing', async () => {
    const announce = vi.fn();
    const h = await mount(announce);
    const original = stateRef.current;
    const canonical = structuredClone(original);
    expect(JSON.stringify(adoptCanonicalManagementState(original, canonical))).toBe(JSON.stringify(original));

    await act(async () => finishLoad({ state: canonical, authoritative: true, revision: 2, schemaVersion: 5, savedAt: '2026-11-05T00:01:00.000Z' }));

    expect(h.onAuthoritativeState).toHaveBeenCalledOnce();
    expect(h.durablePendingStatesRef.current.has(h.accountKey)).toBe(false);
    expect(stateRef.current).toBe(original);
    expect(setState).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
  });

  it('retains explicit recovery admission until the command journal accepts the canonical revision', async () => {
    const acceptCheckpoint = vi.fn(async (_state: AppState, _revision?: number) => undefined)
      .mockRejectedValueOnce(new Error('Synthetic protected journal failure'));
    const h = await mount(vi.fn(), acceptCheckpoint);
    const original = stateRef.current;
    const record = { state: structuredClone(original), authoritative: true, revision: 2, schemaVersion: 5,
      savedAt: '2026-11-05T00:01:00.000Z' };

    await act(async () => finishLoad(record));
    expect(acceptCheckpoint).toHaveBeenCalledWith(expect.any(Object), 2);
    expect(h.durablePendingStatesRef.current.get(h.accountKey)).toBe(original);
    expect(h.authResumeCanonicalRequiredAccountsRef.current.has(h.accountKey)).toBe(true);
    expect(setState).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(3000));
    expect(load).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTime(57_000));
    expect(load).toHaveBeenCalledTimes(2);
    await act(async () => finishLoad(record));
    expect(acceptCheckpoint).toHaveBeenCalledTimes(2);
    expect(h.durablePendingStatesRef.current.has(h.accountKey)).toBe(false);
    expect(h.authResumeCanonicalRequiredAccountsRef.current.has(h.accountKey)).toBe(false);
    expect(stateRef.current).toBe(original);
    expect(setState).not.toHaveBeenCalled();
  });

  it('keeps the explicit recovery holds when a newer local save supersedes pending journal adoption', async () => {
    let finishAdoption: () => void = () => { throw new Error('Expected pending command checkpoint adoption.'); };
    const h = await mount(vi.fn(), () => new Promise<void>((resolve) => { finishAdoption = resolve; }));
    const original = stateRef.current;
    await act(async () => finishLoad({ state: structuredClone(original), authoritative: true, revision: 2, schemaVersion: 5,
      savedAt: '2026-11-05T00:01:00.000Z' }));
    stateRef.current = { ...original, scriptTemplates: ['newer local intent'] };
    h.saveSequenceRef.current += 1;
    await act(async () => finishAdoption());
    expect(h.durablePendingStatesRef.current.get(h.accountKey)).toBe(original);
    expect(h.authResumeCanonicalRequiredAccountsRef.current.has(h.accountKey)).toBe(true);
    expect(setState).not.toHaveBeenCalled();
    expect(stateRef.current.scriptTemplates).toEqual(['newer local intent']);
  });

  it('accepts a real command-controller projection and uses its canonical revision for the next browser save', async () => {
    // Node Web Crypto and the isolated backend's structuredClone use Node buffers.
    // Match their constructor in this jsdom harness without changing validation.
    vi.stubGlobal('ArrayBuffer', structuredClone(new ArrayBuffer(0)).constructor);
    stateRef.current = recordingState();
    commandStorage.backend = recordingStore().backend;
    const initial = stateRef.current;
    const key = getAccountKeyFromState(initial);
    let serverRevision = 1;
    const projectionRef = { current: null as AppState | null };
    const previousDesktop = window.tableManagerDesktop;
    Reflect.set(window, 'tableManagerDesktop', {
      getPersistenceCapabilities: async () => ({ ok: true, commands: { enabled: true, protocol: managementCommandProtocol,
        maximumCommandBytes: 16_384, types: Object.fromEntries(managementCommandTypes.map(type => [type, { enabled: true, onlineOnly: type !== 'waitlist.arrive' }])) } }),
      executeManagementCommand: async () => ({ ok: false, httpStatus: 503 }),
      loadManagementChanges: async ({ afterRevision }: { afterRevision: number }) => ({ ok: true, protocol: 'management-changes-v1',
        accountKey: key, afterRevision, currentRevision: serverRevision, nextRevision: serverRevision, hasMore: false, events: [] }),
      lookupManagementCommand: async () => ({ ok: false, httpStatus: 404 }),
      cancelManagementCommand: async () => ({ ok: false, httpStatus: 404 }), recordClientEvent: async () => ({ ok: true })
    });
    load.mockResolvedValueOnce({ state: initial, accountKey: key, authoritative: true, revision: 1, schemaVersion: 5, savedAt: '' });
    const { createManagementCommandSession } = await import('../../../app/persistence/commands/session');
    let disposeSession: () => void = () => undefined;
    try {
      const session = await createManagementCommandSession({ getState: () => stateRef.current, authenticated: () => true,
        isLive: () => true, snapshotPending: () => false, onStatus: () => undefined,
        onState: state => { projectionRef.current = state; stateRef.current = state; } });
      disposeSession = session.dispose;
      await vi.waitFor(() => expect(session.getController()?.getSnapshotAdmission().ready).toBe(true));
      load.mockClear();
      const canonical = { ...stateRef.current, profiles: stateRef.current.profiles.map(profile => ({ ...profile, notes: 'canonical controller projection' })) };
      serverRevision = 2;
      const bridge = isolatedBrowserBridge(canonical, 2);
      const h = await mount(vi.fn(), undefined, session, projectionRef);
      // The browser read resolves asynchronously; let its real journal/projection finish.
      await vi.waitFor(() => expect(h.durablePendingStatesRef.current.has(h.accountKey)).toBe(false));
      expect(h.authResumeCanonicalRequiredAccountsRef.current.has(h.accountKey)).toBe(false);
      expect(stateRef.current.profiles[0].notes).toBe('canonical controller projection');
      expect(setState).not.toHaveBeenCalled();
      await bridge.adapter.publishStateToLocalBridge(stateRef.current);
      expect(bridge.saves).toHaveLength(1);
      expect(bridge.saves[0].expectedRevision).toBe(2);

      // A separate adapter has no cursor knowledge of the live command session.
      // Its older canonical frame must fail Main adoption and retain both holds.
      const accepted = stateRef.current;
      const cursor = await session.getController()?.journal.state();
      h.durablePendingStatesRef.current.set(h.accountKey, accepted);
      h.authResumeCanonicalRequiredAccountsRef.current.add(h.accountKey);
      isolatedBrowserBridge({ ...initial, scriptTemplates: ['older independent canonical read'] }, 1);
      await act(async () => vi.advanceTimersByTimeAsync(1500));
      expect(h.onAuthoritativeState).toHaveBeenCalledTimes(2);
      expect(stateRef.current).toBe(accepted);
      expect(setState).not.toHaveBeenCalled();
      expect(h.durablePendingStatesRef.current.get(h.accountKey)).toBe(accepted);
      expect(h.authResumeCanonicalRequiredAccountsRef.current.has(h.accountKey)).toBe(true);
      expect(await session.getController()?.journal.state()).toEqual(cursor);
    } finally {
      disposeSession();
      Reflect.set(window, 'tableManagerDesktop', previousDesktop);
      vi.unstubAllGlobals();
    }
  });

  it('retains both holds if an independent same-account browser read advances while journal adoption is pending', async () => {
    let finishAdoption: () => void = () => { throw new Error('Expected pending journal adoption.'); };
    const original = stateRef.current;
    const bridge = isolatedBrowserBridge(structuredClone(original), 2);
    const h = await mount(vi.fn(), () => new Promise<void>(resolve => { finishAdoption = resolve; }));
    await vi.waitFor(() => expect(h.onAuthoritativeState).toHaveBeenCalledOnce());
    bridge.advance({ ...original, scriptTemplates: ['independently accepted revision'] }, 3);
    expect((await bridge.adapter.loadStateFromLocalBridge(h.accountKey)).status).toBe('available');
    await act(async () => finishAdoption());
    expect(h.durablePendingStatesRef.current.get(h.accountKey)).toBe(original);
    expect(h.authResumeCanonicalRequiredAccountsRef.current.has(h.accountKey)).toBe(true);
    expect(stateRef.current).toBe(original);
    expect(setState).not.toHaveBeenCalled();
  });
});
