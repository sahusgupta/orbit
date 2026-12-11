/** @vitest-environment jsdom */
// Actual Root callbacks and runRecordingAction; no service, journal or browser-run claim.
import React, { act, type ComponentProps } from 'react';
import type { RootOptions } from 'react-dom/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedState } from '../domain/state';
import type { AppState } from '../domain/types';
import type { MovementCommand, MovementCommandType, RecordingCommandResult, RecordingCommandType } from '../domain/managementCommands';
import { buildPlayerProfile } from '../application/management/profileCommands';
import { buildMovePlayerSessionIntent, buildCorrectPlayerSeatIntent, createMovementCanonicalBasis,
  type MovementCanonicalBasis, type MovePlayerSessionInput, type CorrectPlayerSeatInput } from '../application/management/movementIntents';
import { runRecordingAction, type RecordingActionObservation } from '../application/management/sync/recordingAction';

type FloorProps = ComponentProps<typeof import('../components/FloorView').default>;
type Outcome = { confirmed: boolean; serverCommitted: boolean; cancelled: boolean; conflict: boolean; error?: string };
type RoutingMode = 'enabled' | 'unknown' | 'known-used-off' | 'verified-unused-off';
type Publication = 'published' | 'pending' | 'failed' | 'unknown';
const boundary = vi.hoisted(() => ({
  root: undefined as { unmount: () => void } | undefined, props: undefined as FloorProps | undefined,
  project: undefined as ((state: AppState) => void) | undefined,
  basis: undefined as MovementCanonicalBasis | undefined, command: undefined as MovementCommand | undefined,
  move: vi.fn<(input: MovePlayerSessionInput) => Promise<RecordingCommandResult>>(),
  correct: vi.fn<(input: CorrectPlayerSeatInput) => Promise<RecordingCommandResult>>(),
  buyIn: vi.fn<(input: unknown) => Promise<RecordingCommandResult>>(), wait: vi.fn<(id: string) => Promise<Outcome>>(),
  snapshotFinished: vi.fn<(retained: boolean) => Promise<void>>(),
  fetch: vi.fn<typeof fetch>(), renderedMode: 'enabled' as RoutingMode, currentMode: 'enabled' as RoutingMode,
  publication: 'pending' as Publication, currentSession: true, bindingCurrent: true, missingSession: false
}));
vi.mock('react-dom/client', async original => {
  const actual = await original<typeof import('react-dom/client')>();
  return { ...actual, createRoot(container: Element | DocumentFragment, options?: RootOptions) {
    const root = actual.createRoot(container, options); boundary.root = root; return root;
  } };
});
vi.mock('../components/FloorView', () => ({ default: (props: FloorProps) => { boundary.props = props; return <main>Typed movement Root boundary</main>; } }));
vi.mock('./firebaseConfig', () => ({ rendererFirebaseSyncEnabled: false }));
vi.mock('./firebaseClubSync', () => ({ signOutOfFirebase: vi.fn(async () => undefined) }));
vi.mock('../application/management/sync/useManagementCommands', () => ({ useManagementCommands: (options: {
  state: AppState; getState: () => AppState; authenticated: () => boolean; onState: (state: AppState) => void;
}) => {
  boundary.project = options.onState;
  const principal = (state: AppState) => `${state.settings.pilotAccess?.licenseId}\u0000${state.settings.accountLogin?.username.trim().toLowerCase()}`;
  const binding = principal(options.state);
  const isCurrentBinding = () => boundary.bindingCurrent && binding === principal(options.getState()) && options.authenticated();
  const movementTypes = (mode: RoutingMode): Record<MovementCommandType, { routed: boolean; enabled: boolean }> => ({
    'session.move': { routed: mode !== 'verified-unused-off', enabled: mode === 'enabled' },
    'session.seat.correct': { routed: mode !== 'verified-unused-off', enabled: mode === 'enabled' }
  });
  const recordingTypes: Record<RecordingCommandType, { routed: boolean; enabled: boolean }> = {
    'player.seat': { routed: true, enabled: true }, 'session.time.purchase': { routed: true, enabled: true }, 'session.buyIn': { routed: true, enabled: true }
  };
  const session = {
    isCurrent: () => boundary.currentSession && isCurrentBinding(),
    getView: () => ({ movementTypes: movementTypes(boundary.currentMode), recordingTypes, status: { publicationStatus: boundary.publication } }),
    movePlayerSession: boundary.move, correctPlayerSeat: boundary.correct, recordBuyIn: boundary.buyIn,
    waitForRecordingOutcome: boundary.wait, getController: () => undefined, getCanonicalState: options.getState,
    getSnapshotAdmission: () => ({ ready: true, pending: false }), getSnapshotContext: () => ({ expectedRevision: 1 }),
    snapshotFinished: boundary.snapshotFinished,
    getPreservationContext: () => ({ expectedRevision: 1 }), beforePreserve: async () => undefined
  };
  return { enabled: true, mode: 'active', profileCheckInEnabled: true, profileCheckInRouted: true,
    pendingInterestIds: new Set<string>(), pendingProfileIds: new Set<string>(), pendingPlayerSessionIds: new Set<string>(),
    movementTypes: movementTypes(boundary.renderedMode), recordingTypes, retainedCount: 0, label: 'Room updates confirmed', warning: false,
    isCurrentBinding, getSession: () => boundary.missingSession ? undefined : { ...session,
      requestRecordingAction: (submit: () => Promise<RecordingCommandResult>, observation?: RecordingActionObservation) => runRecordingAction(session, submit, observation) },
    getSnapshotContext: () => ({ expectedRevision: 1 }) };
} }));

const at = '2026-11-04T12:00:00.000Z';
let originalRaw: AppState, baseline: AppState;
const fixture = (): AppState => {
  const source = structuredClone(seedState);
  source.games = ['source-game', 'target-game'].map(id => ({ id, name: id, maxSeats: 8,
    minInRoomForLikely: 1, minFlexibleForLikely: 2, minTotalForViable: 6 }));
  source.settings.pilotAccess = { authorized: true, authorizationCode: 'SYNTHETIC-MOVEMENT-COMMANDS', licenseId: 'movement-command-fixture', activatedAt: at, expiresAt: '2099-12-31' };
  source.settings.accountLogin = { username: 'synthetic@example.test', passwordHash: 'synthetic-hash', passwordSalt: 'synthetic-salt', createdAt: at };
  source.sessions = ['source', 'target'].map((id, index) => ({ id, gameId: source.games[index].id, label: id, status: 'Running', maxSeats: 8,
    seatsFilled: index === 0 ? 2 : 0, startedAt: at, tags: [], collectionMode: index === 0 ? 'Time' : 'Drop', timeFeeBased: index === 0 }));
  source.profiles = [buildPlayerProfile(source, 'Current Profile Display', 'source-game', {}, {
    createProfileId: () => 'profile-one', todayDate: () => '2026-11-04', nextYearDate: () => '2027-11-04' })];
  source.playerSessions = [
    { id: 'peer', playerName: 'Synthetic Peer', tableId: 'source', gameId: 'source-game', seatNumber: 1, seatedAt: at },
    { id: 'moving', profileId: 'profile-one', playerName: 'Canonical Session Display', tableId: 'source', gameId: 'source-game',
      seatedAt: at, timePurchasedMinutes: 60.5, timeRemainingMinutes: 12.75, lastTimeTickAt: at, timeFeeEnabled: true }
  ];
  source.buyIns = [{ id: 'original-buy', playerName: 'Canonical Session Display', profileId: 'profile-one', tableId: 'source', gameId: 'source-game', timestamp: at, amount: 75.005 }];
  source.playerLedger = Array.from({ length: 4000 }, (_, index) => ({ id: `retained-${index}`, type: 'Check-In', playerName: 'Historical Synthetic', timestamp: at, note: '保留♠'.repeat(60) }));
  source.timeFeeLogs = []; source.interests = []; source.tableEvents = []; source.correctionLog = [];
  return source;
};
const floor = () => { if (!boundary.props) throw Error('Expected the actual Root Floor callbacks.'); return boundary.props; };
const selected = (state = floor().state) => { const row = state.playerSessions.find(item => item.id === 'moving'); if (!row) throw Error('Synthetic selected row missing.'); return row; };
const project = async (state: AppState) => { await act(async () => { boundary.project?.(state); }); };
const accepted = (operationId: string): RecordingCommandResult => ({ queued: true, provisional: false, operationId, confirmed: false, serverCommitted: false, noop: false });
const confirmed: Outcome = { confirmed: true, serverCommitted: true, conflict: false, cancelled: false };
const deferred = <T,>() => {
  let release: ((value: T) => void) | undefined;
  const promise = new Promise<T>(resolve => { release = resolve; });
  return { promise, resolve: (value: T) => { if (!release) throw Error('Deferred outcome not initialized.'); release(value); } };
};
const hasPost = () => boundary.fetch.mock.calls.some(([, options]) => options?.method === 'POST');
const stateSerializations = (calls: ReadonlyArray<readonly unknown[]>, source: AppState) => calls.filter(([value]) => {
  const contains = (candidate: unknown): boolean => candidate === source || candidate === source.playerLedger
    || (candidate !== null && typeof candidate === 'object' && Reflect.get(candidate, 'playerLedger') === source.playerLedger);
  return contains(value) || (value !== null && typeof value === 'object'
    && ['state', 'payload', 'record'].some(key => contains(Reflect.get(value, key))));
});
const authoritativeMove = (state: AppState): AppState => ({ ...state,
  playerSessions: state.playerSessions.map(row => row.id === 'moving' ? { ...row, tableId: 'target', seatNumber: 2 } : row),
  sessions: state.sessions.map(row => ({ ...row, seatsFilled: 1 })) });
const movementError = 'Room values changed; review the current player, table and seat.';
const staleCases: Array<{ label: string; change: (state: AppState) => AppState }> = [
  { label: 'moved source', change: state => ({ ...state, playerSessions: state.playerSessions.map(row => row.id === 'moving' ? { ...row, tableId: 'target' } : row) }) },
  { label: 'closed lifecycle', change: state => ({ ...state, playerSessions: state.playerSessions.map(row => row.id === 'moving' ? { ...row, leftAt: '2026-11-04T12:01:00.000Z' } : row) }) },
  { label: 'source slot', change: state => ({ ...state, playerSessions: state.playerSessions.map(row => row.id === 'moving' ? { ...row, seatNumber: 3 } : row) }) },
  { label: 'session game', change: state => ({ ...state, playerSessions: state.playerSessions.map(row => row.id === 'moving' ? { ...row, gameId: 'target-game' } : row) }) },
  { label: 'source capacity', change: state => ({ ...state, sessions: state.sessions.map(row => row.id === 'source' ? { ...row, maxSeats: 6 } : row) }) },
  { label: 'target capacity', change: state => ({ ...state, sessions: state.sessions.map(row => row.id === 'target' ? { ...row, maxSeats: 6 } : row) }) },
  { label: 'source game', change: state => ({ ...state, sessions: state.sessions.map(row => row.id === 'source' ? { ...row, gameId: 'target-game' } : row) }) },
  { label: 'target game', change: state => ({ ...state, sessions: state.sessions.map(row => row.id === 'target' ? { ...row, gameId: 'source-game' } : row) }) },
  { label: 'target eligibility', change: state => ({ ...state, sessions: state.sessions.map(row => row.id === 'target' ? { ...row, status: 'Closed' } : row) }) }
];

describe('actual Root typed movement orchestration', () => {
  beforeAll(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true; originalRaw = fixture();
    const key = 'table-manager-state-v1:movement-command-fixture'; localStorage.clear();
    localStorage.setItem(key, JSON.stringify(originalRaw)); localStorage.setItem('table-manager-state-v1:last-account', key);
    localStorage.setItem('table-manager-state-v1:auth:movement-command-fixture', JSON.stringify({ expiresAt: '2099-12-31T23:59:59.000Z' }));
    window.location.hash = ''; document.body.innerHTML = '<div id="root"></div>';
    boundary.fetch.mockImplementation(async (_url, options) => {
      if (options?.method !== 'POST') return new Response(null, { status: 404 });
      const decoded: unknown = typeof options.body === 'string' ? JSON.parse(options.body) : null;
      const revision = decoded && typeof decoded === 'object' ? Reflect.get(decoded, 'expectedRevision') : undefined;
      if (typeof revision !== 'number') throw Error('Expected the characterized legacy persistence envelope.');
      return new Response(JSON.stringify({ ok: true, revision: revision + 1 }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', boundary.fetch); vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    await act(async () => { await import('../components/FloorView'); await import('../main'); });
    await vi.waitFor(() => expect(boundary.props).toBeDefined()); baseline = floor().state;
    expect(selected(baseline).seatNumber).toBe(2); expect(Object.hasOwn(selected(originalRaw), 'seatNumber')).toBe(false);
    expect(new TextEncoder().encode(JSON.stringify(baseline.playerLedger)).byteLength).toBeGreaterThan(2_000_000);
  });
  beforeEach(async () => {
    boundary.currentSession = true; boundary.bindingCurrent = true; boundary.missingSession = false;
    boundary.renderedMode = 'enabled'; boundary.currentMode = 'enabled'; boundary.publication = 'pending';
    boundary.basis = createMovementCanonicalBasis(originalRaw); boundary.command = undefined;
    boundary.move.mockReset(); boundary.correct.mockReset(); boundary.buyIn.mockReset(); boundary.wait.mockReset();
    boundary.snapshotFinished.mockReset(); boundary.snapshotFinished.mockResolvedValue(undefined);
    boundary.wait.mockResolvedValue(confirmed);
    boundary.move.mockImplementation(async input => {
      if (!boundary.basis) throw Error('Synthetic raw basis missing.');
      boundary.command = buildMovePlayerSessionIntent(boundary.basis, input, 'movement-command-fixture', 'move-original');
      return accepted('move-original');
    });
    boundary.correct.mockImplementation(async input => {
      if (!boundary.basis) throw Error('Synthetic raw basis missing.');
      boundary.command = buildCorrectPlayerSeatIntent(boundary.basis, input, 'movement-command-fixture', 'correction-original');
      return accepted('correction-original');
    });
    await project(baseline); boundary.fetch.mockClear(); vi.mocked(window.alert).mockClear();
  });
  afterAll(() => { act(() => boundary.root?.unmount()); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); window.location.hash = ''; document.body.innerHTML = ''; });

  it('retains move and correction promises without optimistic geometry, audit, snapshots or history serialization', async () => {
    const before = floor().state; const outcome = deferred<Outcome>(); boundary.wait.mockReturnValue(outcome.promise);
    const stringify = vi.spyOn(JSON, 'stringify');
    let pending: ReturnType<FloorProps['movePlayerToTable']>;
    try {
      await act(async () => { pending = floor().movePlayerToTable(selected(before), 'target'); });
      expect(boundary.move).toHaveBeenCalledExactlyOnceWith({ playerSessionId: 'moving', targetTableId: 'target', preferredSourceSeat: 2 });
      expect(boundary.wait).toHaveBeenLastCalledWith('move-original'); expect(floor().state).toBe(before);
      expect(boundary.command).toMatchObject({ type: 'session.move', preferredSourceSeat: 2 });
      if (boundary.command?.type !== 'session.move') throw Error('Expected the actual raw-basis move builder.');
      expect(Object.hasOwn(boundary.command.precondition.session, 'seatNumber')).toBe(false);
      expect(new TextEncoder().encode(JSON.stringify(boundary.command)).byteLength).toBeLessThan(16_384);
      expect(stateSerializations(stringify.mock.calls, before)).toEqual([]); expect(hasPost()).toBe(false);
      expect(boundary.snapshotFinished).not.toHaveBeenCalled();
      await act(async () => { outcome.resolve({ ...confirmed, confirmed: false, serverCommitted: false, conflict: true }); await pending; });
      expect(await pending!).toMatchObject({ ok: false, conflict: true }); expect(floor().state).toBe(before);
    } finally { stringify.mockRestore(); }
    const correction = deferred<Outcome>(); boundary.wait.mockReturnValue(correction.promise);
    let changing: ReturnType<FloorProps['changePlayerSeat']>;
    await act(async () => { changing = floor().changePlayerSeat(selected(before), 3); });
    expect(boundary.correct).toHaveBeenCalledExactlyOnceWith({ playerSessionId: 'moving', seatNumber: 3 });
    expect(floor().state).toBe(before); expect(floor().state.correctionLog).toEqual([]); expect(hasPost()).toBe(false);
    await act(async () => { correction.resolve({ ...confirmed, confirmed: false, serverCommitted: false, cancelled: true }); await changing; });
    expect(await changing!).toMatchObject({ ok: false }); expect(floor().state).toBe(before);
  });

  it('waits for canonical proof after a business ACK and reports delayed publication after actual canonical adoption', async () => {
    const before = floor().state, canonical = authoritativeMove(before), proof = deferred<Outcome>();
    boundary.move.mockResolvedValue({ ...accepted('ack-awaiting-proof'), serverCommitted: true }); boundary.wait.mockReturnValue(proof.promise);
    let pending: ReturnType<FloorProps['movePlayerToTable']>;
    await act(async () => { pending = floor().movePlayerToTable(selected(before), 'target'); });
    expect(floor().state).toBe(before); expect(boundary.wait).toHaveBeenLastCalledWith('ack-awaiting-proof');
    await act(async () => { boundary.project?.(canonical); proof.resolve(confirmed); await pending; });
    expect(await pending!).toMatchObject({ ok: true, status: 'authoritative-saved', cloud: 'server-pending', isCurrent: expect.any(Function) });
    expect(floor().state).toBe(canonical); expect(floor().state.playerLedger).toBe(before.playerLedger); expect(hasPost()).toBe(false);
  });

  it.each(staleCases)('rejects a painted predecessor after $label changes before entry, without invoking a factory', async ({ change }) => {
    const before = floor().state, captured = floor().movePlayerToTable, painted = selected(before), next = change(before);
    await project(next); let result: unknown;
    await act(async () => { result = await captured(painted, 'target'); });
    expect(result).toMatchObject({ ok: false, status: 'preflight-rejected', error: movementError });
    expect(boundary.move).not.toHaveBeenCalled(); expect(boundary.correct).not.toHaveBeenCalled(); expect(floor().state).toBe(next); expect(hasPost()).toBe(false);
  });

  it('rejects a stale correction slot before its factory and keeps same-account independent financial rows when a move is confirmed', async () => {
    const before = floor().state, painted = selected(before), capturedCorrection = floor().changePlayerSeat;
    const changed = { ...before, playerSessions: before.playerSessions.map(row => row.id === painted.id ? { ...row, seatNumber: 3 } : row) };
    await project(changed); let correction: unknown;
    await act(async () => { correction = await capturedCorrection(painted, 4); });
    expect(correction).toMatchObject({ status: 'preflight-rejected', error: movementError }); expect(boundary.correct).not.toHaveBeenCalled();
    await project(before); const capturedMove = floor().movePlayerToTable;
    const entry: AppState['buyIns'][number] = { ...before.buyIns[0], id: 'independent-buy', amount: 25 };
    const latest: AppState = { ...before, buyIns: [entry, ...before.buyIns], playerLedger: [{ ...entry, id: 'independent-ledger', type: 'Buy-In' }, ...before.playerLedger] };
    const canonical = authoritativeMove(latest); await project(latest);
    boundary.move.mockImplementationOnce(async () => { boundary.project?.(canonical); return { ...accepted('latest-preserved'), confirmed: true, serverCommitted: true }; });
    let result: unknown; await act(async () => { result = await capturedMove(painted, 'target'); });
    expect(result).toMatchObject({ ok: true, status: 'authoritative-saved', cloud: 'server-pending' });
    expect(floor().state.buyIns).toBe(latest.buyIns); expect(floor().state.playerLedger).toBe(latest.playerLedger); expect(hasPost()).toBe(false);
  });

  it.each(['unknown', 'known-used-off'] as const)('keeps %s typed routing online-only without an optimistic or snapshot fallback', async mode => {
    boundary.currentMode = mode; boundary.renderedMode = mode;
    await project({ ...baseline }); const before = floor().state;
    boundary.move.mockRejectedValueOnce(new Error('Retained movement requires current online permission.'));
    let result: unknown; await act(async () => { result = await floor().movePlayerToTable(selected(before), 'target'); });
    expect(result).toMatchObject({ status: 'preflight-rejected', error: 'Retained movement requires current online permission.' });
    expect(boundary.move).toHaveBeenCalledOnce(); expect(floor().state).toBe(before); expect(hasPost()).toBe(false);
  });

  it('uses a newly live typed route even before its rendered capability catches up', async () => {
    boundary.renderedMode = 'verified-unused-off'; await project({ ...baseline }); boundary.currentMode = 'enabled';
    const before = floor().state; boundary.move.mockRejectedValueOnce(new Error('Online admission unavailable.'));
    let result: unknown; await act(async () => { result = await floor().movePlayerToTable(selected(before), 'target'); });
    expect(result).toMatchObject({ status: 'preflight-rejected', error: 'Online admission unavailable.' });
    expect(boundary.move).toHaveBeenCalledOnce(); expect(floor().state).toBe(before); expect(hasPost()).toBe(false);
  });

  it('blocks an obsolete binding before a verified-unused-off route can enter legacy persistence', async () => {
    boundary.currentMode = 'verified-unused-off'; boundary.renderedMode = 'verified-unused-off'; await project({ ...baseline });
    const before = floor().state, captured = floor().movePlayerToTable; boundary.bindingCurrent = false;
    let result: unknown; await act(async () => { result = await captured(selected(before), 'target'); });
    expect(result).toMatchObject({ status: 'preflight-rejected', error: 'The original account is no longer active. Its pending work remains protected.' });
    expect(boundary.move).not.toHaveBeenCalled(); expect(floor().state).toBe(before); expect(hasPost()).toBe(false);
  });

  it('does not clear a newer error when an older movement confirms', async () => {
    const before = floor().state, canonical = authoritativeMove(before), proof = deferred<Outcome>(); boundary.wait.mockReturnValue(proof.promise);
    let pending: ReturnType<FloorProps['movePlayerToTable']>;
    await act(async () => { pending = floor().movePlayerToTable(selected(before), 'target'); });
    boundary.correct.mockRejectedValueOnce(new Error('Newer seat change needs operator review.'));
    await act(async () => { await floor().changePlayerSeat(selected(before), 3); });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Newer seat change needs operator review.');
    await act(async () => { boundary.project?.(canonical); proof.resolve(confirmed); await pending; });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Newer seat change needs operator review.');
    expect(floor().state).toBe(canonical); expect(hasPost()).toBe(false);
  });

  it('fences an old account completion without clearing the same-ID account B notice', async () => {
    const before = floor().state, proof = deferred<Outcome>(); boundary.wait.mockReturnValue(proof.promise);
    let pending: ReturnType<FloorProps['movePlayerToTable']>;
    await act(async () => { pending = floor().movePlayerToTable(selected(before), 'target'); });
    const next: AppState = { ...before, settings: { ...before.settings,
      pilotAccess: { ...before.settings.pilotAccess!, licenseId: 'movement-command-account-b' },
      accountLogin: { ...before.settings.accountLogin!, username: 'synthetic-b@example.test' } } };
    localStorage.setItem('table-manager-state-v1:auth:movement-command-account-b', JSON.stringify({ expiresAt: '2099-12-31T23:59:59.000Z' }));
    await project(next); boundary.correct.mockRejectedValueOnce(new Error('Account B needs current room review.'));
    await act(async () => { await floor().changePlayerSeat(selected(next), 3); });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Account B needs current room review.');
    await act(async () => { proof.resolve(confirmed); await pending; });
    expect(await pending!).toMatchObject({ status: 'save-failed', error: 'The original account is no longer active. Its pending work remains protected.' });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Account B needs current room review.');
    expect(floor().state).toBe(next); expect(hasPost()).toBe(false);
  });

  it('preserves the explicitly verified unused-off legacy move boundary', async () => {
    boundary.currentMode = 'verified-unused-off'; boundary.renderedMode = 'verified-unused-off';
    const small: AppState = { ...baseline, playerLedger: [], buyIns: [] }; await project(small);
    await act(async () => { expect(floor().movePlayerToTable(selected(small), 'target')).toBeUndefined(); });
    await vi.waitFor(() => expect(boundary.fetch.mock.calls.some(([url, options]) => String(url).endsWith('/state') && options?.method === 'POST')).toBe(true));
    await vi.waitFor(() => expect(boundary.snapshotFinished).toHaveBeenCalledExactlyOnceWith(false));
    expect(boundary.move).not.toHaveBeenCalled(); expect(selected().tableId).toBe('target');
    expect(selected().gameId).toBe('source-game'); expect(floor().state.tableEvents[0]).toMatchObject({ type: 'Merged', reason: 'player moved' });
  });
});
