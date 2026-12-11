// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedState } from '../../../domain/state';
import type { AppState } from '../../../domain/types';
import { useManagementStorageSync, useManagementUpdatePreservation, type ManagementUpdatePreservationHookOptions } from './useManagementPersistenceEvents';

const mocks = vi.hoisted(() => ({ register: vi.fn(), load: vi.fn(), dispose: vi.fn() }));
vi.mock('../../../app/persistence/managementPersistence', () => ({ registerManagementUpdatePreservation: mocks.register, loadManagementState: mocks.load }));
vi.mock('../../../app/persistence/browserStateRepository', () => ({ isManagementStateStorageEvent: (event: StorageEvent) => event.key === 'table-manager-state-v1' }));

describe('management persistence event admission', () => {
  let root: Root;
  let container: HTMLDivElement;
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    mocks.register.mockReturnValue(mocks.dispose);
    container = document.createElement('div');
    root = createRoot(container);
  });
  afterEach(async () => { await act(async () => root.unmount()); });

  it('preserves legacy registration and forwards canonical getters and flush/context options', async () => {
    const state = structuredClone(seedState);
    let current = state;
    const getState = () => current;
    const options = { getState, beforePreserve: vi.fn(async () => undefined), getContext: () => ({ expectedRevision: 9 }) };
    function Harness({ value }: { value?: ManagementUpdatePreservationHookOptions }) {
      useManagementUpdatePreservation(state, value);
      return null;
    }
    await act(async () => root.render(<Harness />));
    expect(mocks.register).toHaveBeenLastCalledWith(expect.any(Function));
    expect(mocks.register.mock.calls[0][0]()).toBe(state);
    await act(async () => root.render(<Harness value={options} />));
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
    expect(mocks.register).toHaveBeenLastCalledWith(getState, options);
    current = { ...state, scriptTemplates: ['Latest canonical projection'] };
    expect(mocks.register.mock.calls[1][0]()).toBe(current);
  });

  it('ignores shared snapshot storage events while command projection owns this window', async () => {
    const setState = vi.fn();
    const clearUndo = vi.fn();
    mocks.load.mockReturnValue(seedState);
    function Harness({ enabled }: { enabled: boolean }) {
      useManagementStorageSync(setState, clearUndo, enabled);
      return null;
    }
    await act(async () => root.render(<Harness enabled />));
    await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: 'table-manager-state-v1' })));
    expect(setState).toHaveBeenCalledWith(seedState);
    expect(clearUndo).toHaveBeenCalledTimes(1);
    await act(async () => root.render(<Harness enabled={false} />));
    await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: 'table-manager-state-v1' })));
    expect(setState).toHaveBeenCalledTimes(1);
    expect(mocks.load).toHaveBeenCalledTimes(1);
  });

  it('waits for durable local command writes before capturing the canonical state and its cursor', async () => {
    const actual = await vi.importActual<typeof import('../../../app/persistence/managementPersistence')>('../../../app/persistence/managementPersistence');
    let prepare: (requestId: string) => void = () => { throw new Error('The preservation callback was not registered.'); };
    let flush: () => void = () => { throw new Error('The flush barrier was not created.'); };
    const pendingFlush = new Promise<void>((resolve) => { flush = resolve; });
    let current: AppState = structuredClone(seedState);
    let revision = 8;
    const preserveStateForUpdate = vi.fn(async () => ({ ok: true }));
    const persistence = actual.createManagementPersistence({ bridgeBaseUrl: 'http://127.0.0.1:1', fetchState: vi.fn(), firebaseEnabled: false,
      getDesktopPersistence: () => ({ saveState: vi.fn(), onPrepareForUpdate: (callback) => { prepare = callback; return () => undefined; }, preserveStateForUpdate }),
      saveFirebaseState: vi.fn(), storage: localStorage });
    persistence.registerUpdatePreservation(() => current, { beforePreserve: () => pendingFlush, getContext: () => ({ expectedRevision: revision }) });
    prepare('synthetic-update');
    expect(preserveStateForUpdate).not.toHaveBeenCalled();
    current = { ...current, scriptTemplates: ['Confirmed canonical data'] };
    revision = 9;
    flush();
    await Promise.resolve(); await Promise.resolve();
    expect(preserveStateForUpdate).toHaveBeenCalledWith('synthetic-update', current, { expectedRevision: 9 });
  });
});
