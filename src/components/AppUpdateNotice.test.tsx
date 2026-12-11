/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AppUpdateNotice from './AppUpdateNotice';

type UpdateApi = Pick<NonNullable<Window['tableManagerDesktop']>, 'getUpdateStatus' | 'installDownloadedUpdate' | 'onUpdateStatus'>;
type UpdateStatus = Awaited<ReturnType<UpdateApi['getUpdateStatus']>>;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function fixture(initialStatus: UpdateStatus = { state: 'idle' }) {
  let listener: ((status: UpdateStatus) => void) | undefined;
  const dispose = vi.fn();
  const api: UpdateApi = {
    getUpdateStatus: vi.fn(async () => initialStatus),
    installDownloadedUpdate: vi.fn(async () => ({ ok: true })),
    onUpdateStatus: vi.fn((callback) => { listener = callback; return dispose; })
  };
  const descriptor = Object.getOwnPropertyDescriptor(window, 'tableManagerDesktop');
  Object.defineProperty(window, 'tableManagerDesktop', { configurable: true, value: api });
  cleanups.push(() => {
    if (descriptor) Object.defineProperty(window, 'tableManagerDesktop', descriptor);
    else Reflect.deleteProperty(window, 'tableManagerDesktop');
  });
  return { api, dispose, emit: (status: UpdateStatus) => {
    if (!listener) throw new Error('Expected the mounted desktop update subscription.');
    listener(status);
  } };
}

async function mount() {
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container); let mounted = true;
  const unmount = () => { if (mounted) { act(() => root.unmount()); mounted = false; } };
  cleanups.push(() => { unmount(); container.remove(); });
  await act(async () => root.render(<AppUpdateNotice />));
  return { container, unmount, button: () => {
    const button = container.querySelector<HTMLButtonElement>('button');
    if (!button) throw new Error('Expected the explicit update install control.'); return button;
  } };
}

describe('desktop update notice', () => {
  it('waits for explicit installation approval and preserves the workspace-preservation and installing messages', async () => {
    const desktop = fixture({ state: 'downloaded', version: '2.0.0' }); const view = await mount();
    expect(view.container.querySelector('section')?.getAttribute('role')).toBe('status');
    expect(view.container.textContent).toContain('Orbit 2.0.0 is ready');
    expect(view.container.textContent).toContain('Install when the floor can restart safely.');
    expect(desktop.api.installDownloadedUpdate).not.toHaveBeenCalled();
    await act(async () => view.button().click());
    expect(desktop.api.installDownloadedUpdate).toHaveBeenCalledExactlyOnceWith();
    await act(async () => desktop.emit({ state: 'preserving-state' }));
    expect(view.container.textContent).toContain('Preserving workspace');
    expect(view.container.textContent).toContain('Orbit will restart only after the workspace is saved.');
    expect(view.container.querySelector('button')).toBeNull();
    await act(async () => desktop.emit({ state: 'installing' }));
    expect(view.container.textContent).toContain('Installing update');
    expect(view.container.textContent).toContain('Orbit will restart momentarily.');
    expect(view.container.querySelector('button')).toBeNull();
    expect(desktop.api.installDownloadedUpdate).toHaveBeenCalledOnce();
  });

  it('retains the retry control and exact server-preservation error when installation returns false', async () => {
    const desktop = fixture({ state: 'downloaded' });
    vi.mocked(desktop.api.installDownloadedUpdate).mockResolvedValueOnce({ ok: false, error: 'The workspace is not yet confirmed saved.' });
    const view = await mount(); expect(view.container.textContent).toContain('Orbit update is ready');
    await act(async () => view.button().click());
    expect(view.container.querySelector('section')?.getAttribute('role')).toBe('alert');
    expect(view.container.textContent).toContain('Update paused');
    expect(view.container.textContent).toContain('The workspace is not yet confirmed saved.');
    expect(view.button().textContent).toBe('Install update and restart');
    expect(desktop.api.installDownloadedUpdate).toHaveBeenCalledOnce();
    await act(async () => view.button().click());
    expect(desktop.api.installDownloadedUpdate).toHaveBeenCalledTimes(2);
  });

  it('retains the safe-restart explanation and retry control when installation throws', async () => {
    const desktop = fixture({ state: 'downloaded' });
    vi.mocked(desktop.api.installDownloadedUpdate).mockRejectedValueOnce(new Error('Synthetic IPC failure'));
    const view = await mount(); await act(async () => view.button().click());
    expect(view.container.querySelector('section')?.getAttribute('role')).toBe('alert');
    expect(view.container.textContent).toContain('Orbit could not start the update. Try again when the floor can restart safely.');
    expect(view.container.textContent).not.toContain('Synthetic IPC failure');
    expect(view.button().textContent).toBe('Install update and restart');
  });

  it('keeps failed background status requests unobtrusive and continues receiving actionable subscription updates', async () => {
    const desktop = fixture(); vi.mocked(desktop.api.getUpdateStatus).mockRejectedValueOnce(new Error('Synthetic status unavailable'));
    const view = await mount(); expect(view.container.querySelector('section')).toBeNull();
    expect(desktop.api.onUpdateStatus).toHaveBeenCalledOnce();
    await act(async () => desktop.emit({ state: 'downloaded', version: '2.0.1' }));
    expect(view.container.textContent).toContain('Orbit 2.0.1 is ready');
    await act(async () => desktop.emit({ state: 'error', message: 'Background check failed.' }));
    expect(view.container.querySelector('section')).toBeNull();
    await act(async () => desktop.emit({ state: 'error', updateReady: true }));
    expect(view.container.textContent).toContain('The update was not installed.');
    expect(view.button()).toBeTruthy();
  });

  it.each(['resolve', 'reject'] as const)('disposes once and ignores late subscription/status %s after unmount', async (outcome) => {
    const desktop = fixture();
    let resolveStatus: ((status: UpdateStatus) => void) | undefined;
    let rejectStatus: ((reason: Error) => void) | undefined;
    vi.mocked(desktop.api.getUpdateStatus).mockReturnValueOnce(new Promise((resolve, reject) => { resolveStatus = resolve; rejectStatus = reject; }));
    const view = await mount(); expect(desktop.api.onUpdateStatus).toHaveBeenCalledOnce();
    view.unmount(); expect(desktop.dispose).toHaveBeenCalledOnce();
    await act(async () => {
      desktop.emit({ state: 'downloaded', version: 'old-subscription' });
      if (!resolveStatus || !rejectStatus) throw new Error('Expected the pending desktop status request.');
      if (outcome === 'resolve') resolveStatus({ state: 'downloaded', version: 'old-request' });
      else rejectStatus(new Error('Synthetic late failure'));
    });
    expect(view.container.childElementCount).toBe(0); expect(desktop.dispose).toHaveBeenCalledOnce();
    expect(desktop.api.installDownloadedUpdate).not.toHaveBeenCalled();
  });
});
