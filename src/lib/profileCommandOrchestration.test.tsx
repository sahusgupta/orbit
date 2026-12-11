/** @vitest-environment jsdom */
import React, { act } from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RootOptions } from 'react-dom/client';
import { seedState } from '../domain/state';
import type { AppState } from '../domain/types';
import { buildPlayerProfile } from '../application/management/profileCommands';
import { runProfileCheckInAction, type ProfileCheckInActions } from '../application/management/sync/profileCheckInAction';

const boundary = vi.hoisted(() => ({
  root: undefined as { unmount: () => void } | undefined,
  state: undefined as AppState | undefined,
  project: undefined as ((state: AppState) => void) | undefined,
  addProfile: undefined as unknown,
  submit: vi.fn(), fetch: vi.fn<typeof fetch>(), profileEnabled: true, renderedProfileRoute: true
}));
vi.mock('react-dom/client', async (original) => {
  const actual = await original<typeof import('react-dom/client')>();
  return { ...actual, createRoot(container: Element | DocumentFragment, options?: RootOptions) {
    const root = actual.createRoot(container, options); boundary.root = root; return root;
  } };
});
vi.mock('../components/ProfilesView', () => ({ default: (props: { state: AppState; addProfileToClub: unknown }) => {
  boundary.state = props.state; boundary.addProfile = props.addProfileToClub; return <main>Profile command fixture</main>;
} }));
vi.mock('./firebaseConfig', () => ({ rendererFirebaseSyncEnabled: false }));
vi.mock('./firebaseClubSync', () => ({ signOutOfFirebase: vi.fn(async () => undefined) }));
vi.mock('../application/management/sync/useManagementCommands', () => ({ useManagementCommands: (options: { onState: (state: AppState) => void }) => {
  boundary.project = options.onState;
  const session = { checkInProfile: boundary.submit, isCurrent: () => true, getView: () => ({ mode: 'active', profileCheckInRouted: true }),
    getCanonicalState: () => boundary.state, getPreservationContext: () => ({ expectedRevision: 1 }), beforePreserve: async () => undefined };
  return { enabled: true, mode: 'active', profileCheckInEnabled: boundary.profileEnabled, profileCheckInRouted: boundary.renderedProfileRoute, pendingInterestIds: new Set(), pendingProfileIds: new Set(),
    retainedCount: 0, label: 'Room updates confirmed', getSession: () => ({ ...session,
      requestProfileCheckIn: (profileId: string, actions: ProfileCheckInActions) => runProfileCheckInAction(session, profileId, actions) }),
    getSnapshotContext: () => ({ expectedRevision: 1 }) };
} }));

const current = () => { if (!boundary.state) throw new Error('Expected the real root canonical state.'); return boundary.state; };
const invokeCheckIn = () => {
  if (typeof boundary.addProfile !== 'function') throw new Error('Expected the real root check-in callback.');
  return Reflect.apply(boundary.addProfile, undefined, [current().profiles[0]]);
};

describe('root bounded profile check-in orchestration', () => {
  beforeAll(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const source = structuredClone(seedState); const at = '2026-11-04T12:00:00.000Z';
    source.games = [{ id: 'game-one', name: 'Synthetic game', maxSeats: 8, minInRoomForLikely: 1, minFlexibleForLikely: 2, minTotalForViable: 6 }];
    source.settings.pilotAccess = { authorized: true, authorizationCode: 'SYNTHETIC-PROFILE-COMMAND', licenseId: 'profile-command-fixture', activatedAt: at, expiresAt: '2099-12-31' };
    source.settings.accountLogin = { username: 'synthetic@example.test', passwordHash: 'synthetic-hash', passwordSalt: 'synthetic-salt', createdAt: at };
    source.profiles = [buildPlayerProfile(source, 'Synthetic Profile', source.games[0].id, {}, {
      createProfileId: () => 'profile-one', todayDate: () => '2026-11-04', nextYearDate: () => '2027-11-04'
    })];
    source.interests = [{ id: 'interest-one', profileId: 'profile-one', playerName: 'Synthetic Profile', gameId: source.games[0].id,
      status: 'Interested', interestedAt: at, timestamp: at, notes: '' }];
    source.playerLedger = [{ id: 'retained-history', type: 'Buy-In', playerName: 'Synthetic historical player', timestamp: at, note: '♠'.repeat(700000) }];
    localStorage.clear(); const key = 'table-manager-state-v1:profile-command-fixture';
    localStorage.setItem(key, JSON.stringify(source)); localStorage.setItem('table-manager-state-v1:last-account', key);
    localStorage.setItem('table-manager-state-v1:auth:profile-command-fixture', JSON.stringify({ expiresAt: '2099-12-31T23:59:59.000Z' }));
    window.location.hash = '#profiles'; document.body.innerHTML = '<div id="root"></div>';
    boundary.fetch.mockResolvedValue(new Response(null, { status: 404 })); vi.stubGlobal('fetch', boundary.fetch);
    vi.spyOn(window, 'prompt').mockReturnValue('');
    await act(async () => { await import('../components/ProfilesView'); await import('../main'); });
    await vi.waitFor(() => expect(typeof boundary.addProfile).toBe('function'));
  });
  afterAll(() => { act(() => boundary.root?.unmount()); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); window.location.hash = ''; document.body.innerHTML = ''; });

  it('retains uncertain intent without a local check-in ledger, presence claim or whole-state write', async () => {
    const before = current(); let resolve: ((result: { confirmed: boolean; serverCommitted: boolean; foreground: boolean; preferredGameId: string }) => void) | undefined;
    boundary.submit.mockReturnValue(new Promise((finish) => { resolve = finish; }));
    let outcome: unknown;
    await act(async () => { outcome = invokeCheckIn(); });
    expect(boundary.submit).toHaveBeenCalledWith('profile-one');
    expect(current() === before).toBe(true); expect(current().playerLedger.length).toBe(1); expect(current().interests[0].status).toBe('Interested');
    if (!resolve) throw new Error('Expected a pending command admission.');
    await act(async () => { resolve?.({ confirmed: false, serverCommitted: false, foreground: false, preferredGameId: before.games[0].id }); await outcome; });
    expect(await outcome).toBe(false); expect(current().playerLedger.length).toBe(1);
    expect(boundary.fetch.mock.calls.some((call) => call[1]?.method === 'POST')).toBe(false);
  });

  it('reports success only after the command session applies the authoritative check-in and its single ledger row', async () => {
    const before = current(); const retained = before.playerLedger[0]; const timestamp = '2026-11-04T12:01:00.000Z';
    boundary.submit.mockImplementation(async () => {
      boundary.project?.({ ...before, interests: before.interests.map((row) => ({ ...row, status: 'Arrived', arrivedAt: timestamp, timestamp })),
        playerLedger: [{ id: 'server-check-in', type: 'Check-In', profileId: 'profile-one', playerName: 'Synthetic Profile', gameId: before.games[0].id,
          timestamp, note: 'Checked in at club entry' }, ...before.playerLedger] });
      return { confirmed: true, serverCommitted: true, foreground: true, preferredGameId: before.games[0].id };
    });
    let outcome: unknown; await act(async () => { outcome = await invokeCheckIn(); });
    expect(outcome).toBe(true); expect(current().interests[0].status).toBe('Arrived');
    expect(current().playerLedger.map((row) => row.id)).toEqual(['server-check-in', 'retained-history']);
    expect(current().playerLedger[1] === retained).toBe(true);
    expect(boundary.fetch.mock.calls.some((call) => call[1]?.method === 'POST')).toBe(false);
  });

  it('explains failed online admission without claiming queued work or manufacturing another ledger effect', async () => {
    boundary.profileEnabled = false;
    boundary.renderedProfileRoute = false;
    await act(async () => { boundary.project?.({ ...current() }); });
    const before = current(); const count = before.playerLedger.length; const attempts = boundary.submit.mock.calls.length;
    boundary.submit.mockRejectedValue(new Error('Current online support is unavailable. No check-in was accepted.'));
    let result: unknown; await act(async () => { result = await invokeCheckIn(); });
    expect(result).toBe(false); expect(current() === before).toBe(true); expect(current().playerLedger.length).toBe(count);
    expect(boundary.submit.mock.calls.length).toBe(attempts + 1);
    expect(document.querySelector('[role=alert]')?.textContent).toContain('No check-in was accepted');
    expect(boundary.fetch.mock.calls.some((call) => call[1]?.method === 'POST')).toBe(false);
  });
});
