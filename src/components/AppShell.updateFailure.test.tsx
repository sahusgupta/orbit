/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import AppShell from './AppShell';

const updateModule = vi.hoisted(() => {
  type NoticeModule = { default: () => never };
  let resolve: ((module: NoticeModule) => void) | undefined;
  const ready = new Promise<NoticeModule>((finish) => { resolve = finish; });
  return { ready, fail: () => {
    if (!resolve) throw new Error('Expected the deferred optional updater module.');
    resolve({ default: () => { throw new Error('Synthetic optional update view failure'); } });
  } };
});
vi.mock('./AppUpdateNotice', () => updateModule.ready);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe('optional update view failure containment', () => {
  it('keeps the floor draft, selection, focus and navigation when the lazy update child fails', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'tableManagerDesktop');
    const desktop: Pick<NonNullable<Window['tableManagerDesktop']>, 'getUpdateStatus' | 'onUpdateStatus' | 'installDownloadedUpdate'> = {
      getUpdateStatus: vi.fn(async () => ({ state: 'downloaded' })),
      onUpdateStatus: vi.fn(() => vi.fn()), installDownloadedUpdate: vi.fn(async () => ({ ok: true }))
    };
    Object.defineProperty(window, 'tableManagerDesktop', { configurable: true, value: desktop });
    const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
    const navigate = vi.fn(); const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await act(async () => root.render(<AppShell active="floor" clubName="Synthetic venue" onNavigate={navigate} onSignOut={vi.fn()}>
        <main><input aria-label="Floor player draft" defaultValue="Alice Smith" /></main>
      </AppShell>));
      const input = container.querySelector<HTMLInputElement>('[aria-label="Floor player draft"]');
      if (!input) throw new Error('Expected the floor while its optional updater chunk loads.');
      act(() => { input.focus(); input.setSelectionRange(1, 5, 'backward'); });
      expect(container.querySelector('.recovery-state')).toBeNull();
      await act(async () => updateModule.fail());
      await vi.waitFor(() => expect(container.querySelector('.recovery-state')?.textContent).toContain('Desktop update notice could not be displayed.'));
      expect(container.querySelector('[aria-label="Floor player draft"]')).toBe(input);
      expect(input.value).toBe('Alice Smith'); expect(document.activeElement).toBe(input);
      expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([1, 5, 'backward']);
      expect(desktop.installDownloadedUpdate).not.toHaveBeenCalled();
      expect(desktop.getUpdateStatus).not.toHaveBeenCalled(); expect(desktop.onUpdateStatus).not.toHaveBeenCalled();
      const players = Array.from(container.querySelectorAll<HTMLButtonElement>('.orbit-sidebar-nav button')).find((button) => button.textContent === 'Players');
      if (!players) throw new Error('Expected the operating navigation outside updater recovery.');
      act(() => players.click()); expect(navigate).toHaveBeenCalledExactlyOnceWith('players');
      expect(consoleError).toHaveBeenCalledWith('[orbit-render-incident]', expect.objectContaining({ errorName: 'Error' }));
    } finally {
      act(() => root.unmount()); container.remove(); consoleError.mockRestore();
      if (descriptor) Object.defineProperty(window, 'tableManagerDesktop', descriptor);
      else Reflect.deleteProperty(window, 'tableManagerDesktop');
    }
  });
});
