// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedState } from '../../../domain/state';
import type { AppState } from '../../../domain/types';
import type { CommandSessionOptions, ManagementCommandSessionStatus } from '../../../app/persistence/commands/session';
import { useManagementCommands } from './useManagementCommands';

const boundary = vi.hoisted(() => ({ getSnapshotContext: vi.fn(() => ({ expectedRevision: 9 })), dispose: vi.fn(), sessionReady: vi.fn<() => Promise<void>>(),
  view: undefined as ManagementCommandSessionStatus | undefined, statusCallbacks: [] as CommandSessionOptions['onStatus'][] }));
vi.mock('../../../app/persistence/commands/session', () => ({ createManagementCommandSession: async (options: Pick<CommandSessionOptions, 'onStatus' | 'isLive'>) => {
  boundary.statusCallbacks.push(options.onStatus);
  await boundary.sessionReady();
  options.onStatus(boundary.view ?? { mode: 'disabled', pendingInterestIds: new Set(), pendingProfileIds: new Set(), profileCheckInEnabled: false, profileCheckInRouted: false, retainedCount: 0 });
  return { getSnapshotContext: boundary.getSnapshotContext, dispose: boundary.dispose, isCurrent: options.isLive };
} }));

describe('eligible command session snapshot admission', () => {
  let root: Root;
  let current: ReturnType<typeof useManagementCommands> | undefined;
  let renders: Array<{ venue: string; authenticated: boolean; value: ReturnType<typeof useManagementCommands>; session: ReturnType<ReturnType<typeof useManagementCommands>['getSession']> }>;
  const state = (): AppState => ({ ...structuredClone(seedState), settings: { ...structuredClone(seedState.settings),
    pilotAccess: { authorized: true, authorizationCode: 'SYNTHETIC-ACCESS', licenseId: 'stable-fixture', activatedAt: '2026-11-03T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z' },
    accountLogin: { username: 'staff@example.test', passwordHash: 'synthetic', passwordSalt: 'synthetic', createdAt: '2026-11-03T00:00:00.000Z' } } });
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true; vi.clearAllMocks(); current = undefined; renders = []; boundary.view = undefined; boundary.statusCallbacks = [];
    boundary.sessionReady.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('indexedDB', {}); vi.stubGlobal('crypto', { subtle: {} });
    root = createRoot(document.createElement('div'));
  });
  afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
  function Harness({ authenticated = true, venue = 'stable-fixture', username = 'staff@example.test' }: { authenticated?: boolean; venue?: string; username?: string }) {
    const value = state();
    value.settings.pilotAccess = { ...value.settings.pilotAccess!, licenseId: venue }; value.settings.accountLogin = { ...value.settings.accountLogin!, username };
    current = useManagementCommands({ state: value, hasAuthenticated: authenticated, getState: () => value,
      authenticated: () => authenticated, snapshotPending: () => false, onState: () => undefined });
    renders.push({ venue, authenticated, value: current, session: current.getSession() });
    return null;
  }

  const readyView = (label: string): ManagementCommandSessionStatus => ({ mode: 'active', pendingInterestIds: new Set(['private-interest']), pendingProfileIds: new Set(),
    profileCheckInEnabled: true, profileCheckInRouted: true, retainedCount: 7, label,
    status: { ready: true, pendingCount: 7, queueBytes: 4096, capacityWarning: false, oldestPendingAgeMs: 1000, authRequired: false,
      conflicts: [], operations: [], publicationDelayed: false, publicationStatus: 'published', revision: 9 } });

  it.each(['venue', 'principal'] as const)('never lends A session or ready status to the first render of a new %s before passive cleanup', async (changed) => {
    boundary.view = readyView('A room confirmed'); await act(async () => root.render(<Harness />));
    expect(current?.getSession()).toBeDefined(); expect(current?.label).toBe('A room confirmed'); const oldCallback = boundary.statusCallbacks[0];
    const oldGetter = current?.getSession, oldSnapshotContext = current?.getSnapshotContext, oldBinding = current?.isCurrentBinding;
    expect(oldBinding?.()).toBe(true);
    let release: () => void = () => undefined; boundary.sessionReady.mockReturnValue(new Promise<void>((finish) => { release = finish; }));
    renders = [];
    try {
      await act(async () => root.render(<Harness venue={changed === 'venue' ? 'another-venue' : undefined} username={changed === 'principal' ? 'other@example.test' : undefined} />));
      const first = renders[0]; expect(first.session).toBeUndefined(); expect(first.value.mode).toBe('loading');
      expect(first.value.label).toBeUndefined(); expect(first.value.status).toBeUndefined(); expect(first.value.retainedCount).toBe(0);
      expect(first.value.pendingInterestIds.size).toBe(0);
      boundary.view = readyView('B room confirmed'); await act(async () => release());
      expect(current?.label).toBe('B room confirmed');
      expect(oldGetter?.()).toBeUndefined();
      expect(oldBinding?.()).toBe(false); expect(current?.isCurrentBinding()).toBe(true);
      expect(() => oldSnapshotContext?.()).toThrow('original venue or account'); expect(boundary.getSnapshotContext).not.toHaveBeenCalled();
      await act(async () => oldCallback?.(readyView('A late room confirmed'))); expect(current?.label).toBe('B room confirmed');
    } finally { await act(async () => release()); }
  });

  it('clears the first signed-out render atomically rather than retaining authenticated ready status or a session', async () => {
    boundary.view = readyView('Authenticated room confirmed'); await act(async () => root.render(<Harness />));
    renders = []; await act(async () => root.render(<Harness authenticated={false} />));
    const first = renders[0]; expect(first.session).toBeUndefined(); expect(first.value.enabled).toBe(false);
    expect(first.value.isCurrentBinding()).toBe(false);
    expect(first.value.status).toBeUndefined(); expect(first.value.label).toBeUndefined(); expect(first.value.retainedCount).toBe(0);
  });

  it('keeps a live authenticated legacy caller bound even when command storage is unsupported', async () => {
    vi.stubGlobal('crypto', {}); await act(async () => root.render(<Harness />));
    expect(current?.isCurrentBinding()).toBe(true); expect(current?.enabled).toBe(false); expect(current?.getSession()).toBeUndefined();
    expect(current?.getSnapshotContext()).toBeUndefined();
  });

  it('does not revive earlier ready proof when compatible browser support is lost and restored in the same account', async () => {
    boundary.view = readyView('Earlier room confirmed'); await act(async () => root.render(<Harness />));
    vi.stubGlobal('crypto', {}); await act(async () => root.render(<Harness />)); expect(current?.mode).toBe('disabled');
    let release: () => void = () => undefined; boundary.sessionReady.mockReturnValue(new Promise<void>((finish) => { release = finish; })); renders = [];
    try {
      vi.stubGlobal('crypto', { subtle: {} }); await act(async () => root.render(<Harness />));
      expect(renders[0].value.mode).toBe('loading'); expect(renders[0].value.label).toBeUndefined(); expect(renders[0].value.status).toBeUndefined();
    } finally { await act(async () => release()); }
  });

  it('forwards snapshot admission to an eligible disabled session so another window cannot lend it a newer revision', async () => {
    await act(async () => root.render(<Harness />));
    expect(current?.mode).toBe('disabled'); expect(current?.enabled).toBe(false);
    expect(current?.getSnapshotContext()).toEqual({ expectedRevision: 9 });
    expect(boundary.getSnapshotContext).toHaveBeenCalledOnce();
  });

  it('preserves legacy admission for an unauthenticated ineligible screen', async () => {
    await act(async () => root.render(<Harness authenticated={false} />));
    expect(current?.getSnapshotContext()).toBeUndefined();
    expect(boundary.getSnapshotContext).not.toHaveBeenCalled();
  });

  it('requires protected routing while an eligible command session is still opening', async () => {
    let release: () => void = () => undefined;
    boundary.sessionReady.mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
    try {
      await act(async () => root.render(<Harness />));
      expect(current?.mode).toBe('loading'); expect(current?.profileCheckInRouted).toBe(true);
      expect(() => current?.getSnapshotContext()).toThrow('Preparing protected pending work');
    } finally { await act(async () => { release(); }); }
    expect(current?.mode).toBe('disabled'); expect(current?.profileCheckInRouted).toBe(false);
  });

  it('retains protected routing when opening local storage fails instead of selecting a legacy check-in', async () => {
    boundary.sessionReady.mockRejectedValue(new Error('Synthetic protected storage is unavailable.'));
    await act(async () => root.render(<Harness />));
    expect(current?.mode).toBe('unavailable'); expect(current?.profileCheckInRouted).toBe(true);
    expect(current?.error).toContain('protected storage');
    expect(() => current?.getSnapshotContext()).toThrow('Preparing protected pending work');
    expect(boundary.getSnapshotContext).not.toHaveBeenCalled();
  });
});
