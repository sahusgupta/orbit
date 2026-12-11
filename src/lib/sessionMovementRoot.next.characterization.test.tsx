/** @vitest-environment jsdom */
import React, { act, type ComponentProps } from 'react';
import type { RootOptions } from 'react-dom/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedState } from '../domain/state';
import type { AppState } from '../domain/types';
import { buildPlayerProfile } from '../application/management/profileCommands';

type FloorProps = ComponentProps<typeof import('../components/FloorView').default>;
const boundary = vi.hoisted(() => ({ root: undefined as { unmount: () => void } | undefined,
  props: undefined as FloorProps | undefined, project: undefined as ((state: AppState) => void) | undefined,
  fetch: vi.fn<typeof fetch>() }));
vi.mock('react-dom/client', async (original) => {
  const actual = await original<typeof import('react-dom/client')>();
  return { ...actual, createRoot(container: Element | DocumentFragment, options?: RootOptions) {
    const root = actual.createRoot(container, options); boundary.root = root; return root;
  } };
});
vi.mock('../components/FloorView', () => ({ default: (props: FloorProps) => {
  boundary.props = props; return <main>Session movement characterization</main>;
} }));
vi.mock('./firebaseConfig', () => ({ rendererFirebaseSyncEnabled: false }));
vi.mock('./firebaseClubSync', () => ({ loadClubStateFromFirebase: async () => null, saveClubStateToFirebase: async () => undefined,
  signInOrCreateFirebaseEmailAccount: async () => undefined, signOutOfFirebase: async () => undefined,
  subscribeToPlayerRequestUpdates: () => () => undefined, syncPlayerUpdatesToClubState: async <T,>(state: T) => state }));
vi.mock('../application/management/sync/useManagementCommands', () => ({ useManagementCommands: (options: { onState: (state: AppState) => void }) => {
  boundary.project = options.onState;
  return { enabled: false, mode: 'disabled', isCurrentBinding: () => true, profileCheckInEnabled: false, profileCheckInRouted: false,
    movementTypes: { 'session.move': { routed: false, enabled: false }, 'session.seat.correct': { routed: false, enabled: false } },
    pendingInterestIds: new Set(), pendingProfileIds: new Set(), retainedCount: 0,
    getSession: () => undefined, getSnapshotContext: () => undefined };
} }));
const at = '2026-11-04T12:00:00.000Z';
const fixture = (): AppState => {
  const source = structuredClone(seedState);
  source.games = ['source-game', 'target-game'].map(id => ({ id, name: id, maxSeats: 8, minInRoomForLikely: 1, minFlexibleForLikely: 2, minTotalForViable: 6 }));
  source.settings.pilotAccess = { authorized: true, authorizationCode: 'SYNTHETIC-MOVEMENT', licenseId: 'movement-fixture', activatedAt: at, expiresAt: '2099-12-31' };
  source.settings.accountLogin = { username: 'synthetic@example.test', passwordHash: 'synthetic-hash', passwordSalt: 'synthetic-salt', createdAt: at };
  source.sessions = ['source', 'target'].map((id, index) => ({ id, gameId: source.games[index].id, label: id, status: 'Running', maxSeats: 8,
    seatsFilled: index === 0 ? 1 : 0, startedAt: at, tags: [], collectionMode: index === 0 ? 'Time' : 'Drop', timeFeeBased: index === 0 }));
  source.profiles = [buildPlayerProfile(source, 'Current Profile Display', 'source-game', {}, {
    createProfileId: () => 'profile-one', todayDate: () => '2026-11-04', nextYearDate: () => '2027-11-04' })];
  source.playerSessions = [{ id: 'player-one', profileId: 'profile-one', playerName: 'Canonical Session Display', tableId: 'source', gameId: 'source-game',
    seatNumber: 2, seatedAt: at, timePurchasedMinutes: 60.5, timeRemainingMinutes: 12.75, lastTimeTickAt: at, timeFeeEnabled: true, timeCreditAppliedMinutes: 3.5 }];
  source.buyIns = [{ id: 'original-buy', playerName: 'Canonical Session Display', profileId: 'profile-one', tableId: 'source', gameId: 'source-game', timestamp: at, amount: 75.005 }];
  source.playerLedger = [{ id: 'original-ledger', type: 'Buy-In', playerName: 'Canonical Session Display', profileId: 'profile-one', tableId: 'source', gameId: 'source-game', timestamp: at, amount: 75.005 }];
  source.timeFeeLogs = [{ id: 'original-time', playerSessionId: 'player-one', playerName: 'Canonical Session Display', tableId: 'source', gameId: 'source-game', timestamp: at, minutes: 60.5, amount: 12.1 }];
  source.interests = []; source.tableEvents = []; source.correctionLog = [];
  return source;
};
const floor = () => { if (!boundary.props) throw Error('Expected the actual Root FloorView boundary.'); return boundary.props; };
const project = async (state: AppState) => { await act(async () => { boundary.project?.(state); }); };
const writes = () => boundary.fetch.mock.calls.filter(([url, options]) => String(url).endsWith('/state') && options?.method === 'POST');
const waitForWrite = async () => { await vi.waitFor(() => expect(writes()).toHaveLength(1)); };
const savedState = (): unknown => {
  const body = writes()[0]?.[1]?.body; if (typeof body !== 'string') throw Error('Expected a serialized legacy persistence envelope.');
  const decoded: unknown = JSON.parse(body);
  if (!decoded || typeof decoded !== 'object' || !('state' in decoded)) throw Error('Expected the whole-state persistence envelope.');
  return decoded.state;
};

describe('M5 actual Root move and seat-change boundary before refactoring', () => {
  beforeAll(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const key = 'table-manager-state-v1:movement-fixture'; localStorage.clear();
    localStorage.setItem(key, JSON.stringify(fixture())); localStorage.setItem('table-manager-state-v1:last-account', key);
    localStorage.setItem('table-manager-state-v1:auth:movement-fixture', JSON.stringify({ expiresAt: '2099-12-31T23:59:59.000Z' }));
    window.location.hash = ''; document.body.innerHTML = '<div id="root"></div>';
    boundary.fetch.mockImplementation(async (_url, options) => options?.method === 'POST'
      ? new Response(JSON.stringify({ ok: true, revision: 1 }), { status: 200, headers: { 'content-type': 'application/json' } }) : new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', boundary.fetch); vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    await act(async () => { await import('../components/FloorView'); await import('../main'); });
    await vi.waitFor(() => expect(boundary.props).toBeDefined());
  });
  beforeEach(async () => { await project(fixture()); boundary.fetch.mockClear(); vi.mocked(window.alert).mockClear(); });
  afterAll(() => { act(() => boundary.root?.unmount()); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); window.location.hash = ''; document.body.innerHTML = ''; });

  it('moves across games/modes through legacy whole-state persistence without migrating financial or session game bindings', async () => {
    const before = floor().state;
    await act(async () => { expect(floor().movePlayerToTable(before.playerSessions[0], 'target')).toBeUndefined(); }); await waitForWrite();
    expect(floor().state.playerSessions[0]).toMatchObject({ tableId: 'target', gameId: 'source-game', profileId: 'profile-one', playerName: 'Canonical Session Display', seatNumber: 2,
      timePurchasedMinutes: 60.5, timeRemainingMinutes: 12.75, timeCreditAppliedMinutes: 3.5 });
    for (const key of ['buyIns', 'playerLedger', 'timeFeeLogs', 'interests', 'profiles'] as const) expect(floor().state[key]).toBe(before[key]);
    expect(floor().state.tableEvents).toMatchObject([{ type: 'Merged', gameId: 'target-game', tableId: 'target', reason: 'player moved', profileId: 'profile-one' }]);
    expect(floor().state.correctionLog).toEqual([]); expect(savedState()).toMatchObject({ playerSessions: [{ tableId: 'target', gameId: 'source-game' }], buyIns: before.buyIns });
    expect(window.alert).not.toHaveBeenCalled();
  });
  it('filters closed/failed/full targets in the picker but a late direct callback still accepts a now-closed table', async () => {
    const before = floor().state; await project({ ...before, sessions: [...before.sessions.map(row => row.id === 'target' ? { ...row, status: 'Closed' as const } : row),
      { ...before.sessions[1], id: 'failed', status: 'Failed to Start' }, { ...before.sessions[1], id: 'full', maxSeats: 0 }] });
    expect(floor().getMoveTargets('source')).toEqual([]);
    await act(async () => { floor().movePlayerToTable(floor().state.playerSessions[0], 'target'); }); await waitForWrite();
    expect(floor().state.sessions.find(row => row.id === 'target')).toMatchObject({ status: 'Closed', seatsFilled: 1 });
    expect(floor().state.playerSessions[0].tableId).toBe('target');
  });
  it('does not persist same/missing/full targets, and only full target has the existing alert', async () => {
    const selected = floor().state.playerSessions[0];
    await act(async () => { floor().movePlayerToTable(selected, 'source'); floor().movePlayerToTable(selected, 'missing'); });
    expect(writes()).toEqual([]); expect(window.alert).not.toHaveBeenCalled();
    const before = floor().state; await project({ ...before, sessions: before.sessions.map(row => row.id === 'target' ? { ...row, maxSeats: 0 } : row) });
    await act(async () => { floor().movePlayerToTable(selected, 'target'); });
    expect(writes()).toEqual([]); expect(window.alert).toHaveBeenCalledExactlyOnceWith('No open seats on the target table.');
  });
  it('preserves the current late-render callback behavior: it attempts an older whole state after a newer canonical projection', async () => {
    const before = floor().state, lateMove = floor().movePlayerToTable;
    const newer = { ...before, buyIns: [{ ...before.buyIns[0], id: 'newer-independent-buy' }, ...before.buyIns] };
    await project(newer); expect(floor().state.buyIns).toHaveLength(2);
    await act(async () => { lateMove(before.playerSessions[0], 'target'); }); await waitForWrite();
    expect(floor().state.buyIns).toBe(before.buyIns); expect(savedState()).toMatchObject({ buyIns: [{ id: 'original-buy' }] });
    // This characterizes the attempted Root save, not an authorized stale server commit.
  });
  it('retains canonical row identity but uses a stale passed DTO in the move event', async () => {
    const before = floor().state, stale = { ...before.playerSessions[0], profileId: 'old-profile', playerName: 'Old Display', seatNumber: 3 };
    await act(async () => { floor().movePlayerToTable(stale, 'target'); }); await waitForWrite();
    expect(floor().state.playerSessions[0]).toMatchObject({ profileId: 'profile-one', playerName: 'Canonical Session Display', gameId: 'source-game', seatNumber: 3 });
    expect(floor().state.tableEvents[0]).toMatchObject({ profileId: 'old-profile', note: 'Old Display moved from source to target' });
  });
  it('audits a same-seat correction, rejects current occupancy, and retains the captured-render occupancy behavior', async () => {
    const before = floor().state;
    await act(async () => { floor().changePlayerSeat(before.playerSessions[0], 2); }); await waitForWrite();
    expect(floor().state.correctionLog).toMatchObject([{ entity: 'player-one', field: 'seatNumber', note: 'Player session corrected' }]);
    expect(floor().state.tableEvents).toEqual([]); expect(floor().state.playerLedger).toBe(before.playerLedger);
    boundary.fetch.mockClear();
    const older = floor().state, lateChange = floor().changePlayerSeat;
    await project({ ...older, playerSessions: [...older.playerSessions, { ...older.playerSessions[0], id: 'new-peer', profileId: 'new-peer-profile', seatNumber: 3 }] });
    await act(async () => { floor().changePlayerSeat(floor().state.playerSessions[0], 3); });
    expect(writes()).toEqual([]); expect(window.alert).toHaveBeenCalledExactlyOnceWith('Seat 3 is already occupied.');
    await act(async () => { lateChange(older.playerSessions[0], 3); }); await waitForWrite();
    expect(floor().state.playerSessions).toHaveLength(1); expect(floor().state.playerSessions[0].seatNumber).toBe(3);
    expect(savedState()).toMatchObject({ playerSessions: [{ id: 'player-one', seatNumber: 3 }] });
  });
});
