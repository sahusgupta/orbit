// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedState } from '../../../domain/state';
import type { AppState } from '../../../domain/types';
import * as persistence from '../../../app/persistence/managementPersistence';
import { useManagementPlayerUpdateSync } from './useManagementPlayerUpdateSync';

vi.mock('../../../app/persistence/managementPersistence', () => ({
  hasManagementDesktopPersistence: vi.fn(),
  loadDesktopManagementStateForAccount: vi.fn(),
  subscribeToDesktopManagementStateForAccount: vi.fn(),
  loadManagementStateFromLocalBridge: vi.fn(),
  publishStateToLocalOrbitBridge: vi.fn()
}));

describe.each(['desktop', 'browser'] as const)('%s poll ordering', (mode) => {
  let root: Root;
  let container: HTMLDivElement;
  let stateRef: { current: AppState };
  let savePending: boolean;
  let readOwned: boolean;
  let resolveLoad: (state: AppState, authoritative?: boolean) => void;
  const setState = vi.fn();
  const clearUndo = vi.fn();
  const setSaveStatus = vi.fn();
  const onAuthoritativeState = vi.fn();
  const acceptReadRevision = vi.fn(() => true);
  const loader = mode === 'desktop' ? persistence.loadDesktopManagementStateForAccount : persistence.loadManagementStateFromLocalBridge;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    savePending = false;
    readOwned = true;
    stateRef = { current: structuredClone(seedState) };
    stateRef.current.settings.pilotAccess = { authorized: true, licenseId: 'sync-test', authorizationCode: 'test-only', activatedAt: '2026-09-10', expiresAt: '2099-12-31' };
    stateRef.current.playerSessions = [{ id: 'player', playerName: 'Test', tableId: 'table', gameId: 'game', seatedAt: '2026-09-10T00:00:00.000Z', timePurchasedMinutes: 60, timeRemainingMinutes: 60, timeFeeEnabled: true }];
    vi.mocked(persistence.hasManagementDesktopPersistence).mockReturnValue(mode === 'desktop');
    vi.mocked(persistence.loadDesktopManagementStateForAccount).mockImplementation(() => new Promise((resolve) => {
      resolveLoad = (state, authoritative = true) => resolve({ state, authoritative, revision: 42, schemaVersion: 5, savedAt: '2026-09-10T00:00:00.000Z' });
    }));
    vi.mocked(persistence.loadManagementStateFromLocalBridge).mockImplementation(() => new Promise((resolve) => {
      resolveLoad = (state) => resolve({ status: 'available', state, revision: 42,
        canAcceptReadRevision: () => readOwned, acceptReadRevision });
    }));
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.useRealTimers(); localStorage.clear(); });
  const mount = async (pollEnabled = true) => {
    function Harness() {
      useManagementPlayerUpdateSync({ activeAccountKey: 'sync-test', announceIncomingPlayerRequest: vi.fn(), hasAuthenticated: true,
        isManagementSavePending: () => savePending, setSaveStatus, setState, clearUndo, state: stateRef.current, stateRef, pollEnabled, onAuthoritativeState });
      return null;
    }
    await act(async () => root.render(<Harness />));
  };
  const withBalance = (minutes: number): AppState => ({ ...stateRef.current, playerSessions: stateRef.current.playerSessions.map((p) => ({ ...p, timeRemainingMinutes: minutes })) });
  if (mode === 'browser') {
    it('rejects lost read ownership before adopting a command checkpoint or accepting its revision', async () => {
      await mount();
      readOwned = false;
      await act(async () => resolveLoad(withBalance(90)));
      expect(onAuthoritativeState).not.toHaveBeenCalled();
      expect(acceptReadRevision).not.toHaveBeenCalled();
      expect(setState).not.toHaveBeenCalled();
      expect(stateRef.current.playerSessions[0].timeRemainingMinutes).toBe(60);
    });
    it('does not accept a revision when read ownership is lost during command checkpoint adoption', async () => {
      let finishAdoption: () => void = () => { throw new Error('Expected pending checkpoint adoption.'); };
      onAuthoritativeState.mockImplementationOnce(() => new Promise<void>((resolve) => { finishAdoption = resolve; }));
      await mount();
      await act(async () => resolveLoad(withBalance(90)));
      expect(onAuthoritativeState).toHaveBeenCalledOnce();
      readOwned = false;
      await act(async () => finishAdoption());
      expect(acceptReadRevision).not.toHaveBeenCalled();
      expect(setState).not.toHaveBeenCalled();
      expect(setSaveStatus).not.toHaveBeenCalled();
      expect(stateRef.current.playerSessions[0].timeRemainingMinutes).toBe(60);
    });
  }
  it('accepts a fresh authoritative response', async () => {
    await mount();
    await act(async () => resolveLoad(withBalance(90)));
    expect(stateRef.current.playerSessions[0].timeRemainingMinutes).toBe(90);
    expect(setState).toHaveBeenCalledTimes(1);
    expect(clearUndo).toHaveBeenCalledTimes(1);
    expect(onAuthoritativeState).toHaveBeenCalledWith(stateRef.current, 42);
  });
  it('does not poll while command mode owns canonical recovery', async () => {
    await mount(false);
    await act(async () => vi.advanceTimersByTime(6000));
    expect(loader).not.toHaveBeenCalled();
    expect(onAuthoritativeState).not.toHaveBeenCalled();
  });
  it('awaits durable checkpoint adoption and retries a local journal failure without confirming or replacing the screen', async () => {
    onAuthoritativeState.mockRejectedValueOnce(new Error('Synthetic protected-storage failure'));
    await mount();
    await act(async () => resolveLoad(withBalance(90)));
    expect(stateRef.current.playerSessions[0].timeRemainingMinutes).toBe(60);
    expect(setState).not.toHaveBeenCalled();
    expect(setSaveStatus).not.toHaveBeenCalled();
    if (mode === 'browser') expect(acceptReadRevision).not.toHaveBeenCalled();
    const readsBeforeRetry = vi.mocked(loader).mock.calls.length;
    await act(async () => vi.advanceTimersByTime(3000));
    if (mode === 'desktop') {
      expect(loader).toHaveBeenCalledTimes(readsBeforeRetry);
      await act(async () => vi.advanceTimersByTime(57_000));
    }
    expect(vi.mocked(loader).mock.calls.length).toBeGreaterThan(readsBeforeRetry);
    await act(async () => resolveLoad(withBalance(90)));
    expect(stateRef.current.playerSessions[0].timeRemainingMinutes).toBe(90);
    if (mode === 'browser') expect(acceptReadRevision).toHaveBeenCalledOnce();
  });
  it('discards a canonical response if the visible state changes while durable checkpoint adoption is pending', async () => {
    let finishAdoption: () => void = () => { throw new Error('The checkpoint callback did not start.'); };
    onAuthoritativeState.mockImplementationOnce(() => new Promise<void>((resolve) => { finishAdoption = resolve; }));
    await mount();
    await act(async () => resolveLoad(withBalance(90)));
    expect(setState).not.toHaveBeenCalled();
    stateRef.current = withBalance(120);
    await act(async () => finishAdoption());
    expect(stateRef.current.playerSessions[0].timeRemainingMinutes).toBe(120);
    expect(setState).not.toHaveBeenCalled();
    expect(setSaveStatus).not.toHaveBeenCalled();
    if (mode === 'browser') expect(acceptReadRevision).not.toHaveBeenCalled();
  });
  it('discards an in-flight legacy poll after command mode disables it', async () => {
    await mount();
    await mount(false);
    await act(async () => resolveLoad(withBalance(90)));
    expect(setState).not.toHaveBeenCalled();
    expect(onAuthoritativeState).not.toHaveBeenCalled();
  });
  it('adopts omitted authoritative settings with the revision instead of overwriting them in the next snapshot', async () => {
    await mount();
    const canonical = structuredClone(stateRef.current);
    canonical.settings.lowLight = true;
    await act(async () => resolveLoad(canonical));
    expect(stateRef.current.settings.lowLight).toBe(true);
    const nextLocalSave = { ...stateRef.current, scriptTemplates: [...stateRef.current.scriptTemplates, 'new local action'] };
    expect(nextLocalSave.settings.lowLight).toBe(true);
    expect(setState).toHaveBeenCalledTimes(1);
  });
  it('adopts omitted authoritative settings with the revision instead of overwriting them in the next snapshot', async () => {
    await mount();
    const canonical = structuredClone(stateRef.current);
    canonical.settings.lowLight = true;
    await act(async () => resolveLoad(canonical));
    expect(stateRef.current.settings.lowLight).toBe(true);
    const nextLocalSave = { ...stateRef.current, scriptTemplates: [...stateRef.current.scriptTemplates, 'new local action'] };
    expect(nextLocalSave.settings.lowLight).toBe(true);
    expect(setState).toHaveBeenCalledTimes(1);
  });
  it('discards a read started before a newer local action', async () => {
    await mount();
    const oldState = stateRef.current;
    stateRef.current = withBalance(90);
    await act(async () => resolveLoad(oldState));
    expect(stateRef.current.playerSessions[0].timeRemainingMinutes).toBe(90);
    expect(setState).not.toHaveBeenCalled();
    expect(clearUndo).not.toHaveBeenCalled();
  });
  it('does not poll while an account save is pending', async () => {
    savePending = true;
    await mount();
    expect(loader).not.toHaveBeenCalled();
  });
  it('does not overlap slow polls', async () => {
    await mount();
    await act(async () => vi.advanceTimersByTime(6000));
    expect(loader).toHaveBeenCalledTimes(1);
  });
  it('discards an in-flight response when a save starts before it completes', async () => {
    await mount();
    savePending = true;
    await act(async () => resolveLoad(withBalance(90)));
    expect(stateRef.current.playerSessions[0].timeRemainingMinutes).toBe(60);
    expect(setState).not.toHaveBeenCalled();
    expect(clearUndo).not.toHaveBeenCalled();
  });
  it('does not merge or poll again after unmount', async () => {
    await mount();
    await act(async () => root.unmount());
    await act(async () => {
      resolveLoad(withBalance(90));
      vi.advanceTimersByTime(600_000);
    });
    expect(stateRef.current.playerSessions[0].timeRemainingMinutes).toBe(60);
    expect(setState).not.toHaveBeenCalled();
    expect(clearUndo).not.toHaveBeenCalled();
    expect(loader).toHaveBeenCalledTimes(1);
  });
  if (mode === 'desktop') it('rejects offline cache snapshots', async () => {
    await mount();
    await act(async () => resolveLoad(withBalance(0), false));
    expect(stateRef.current.playerSessions[0].timeRemainingMinutes).toBe(60);
    expect(setState).not.toHaveBeenCalled();
    expect(setSaveStatus).not.toHaveBeenCalled();
  });
});
