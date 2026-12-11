/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ManagementSyncStatus from './ManagementSyncStatus';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(() => { act(() => roots.splice(0).forEach((root) => root.unmount())); document.body.innerHTML = ''; });
const mount = (element: React.ReactNode) => { const root = createRoot(document.body.appendChild(document.createElement('div'))); roots.push(root); act(() => root.render(element)); };

describe('shared management confirmation indicator', () => {
  it.each([[undefined, 'Not yet saved'], ['saving', 'Saving to server'], ['saved', 'Server saved'], ['error', 'Sync issue']] as const)('preserves the %s confirmation label', (saveState, label) => {
    mount(<ManagementSyncStatus saveState={saveState} />);
    expect(document.querySelector('[role="status"]')?.textContent).toBe(label);
    expect(document.querySelector('i')?.classList.contains('error')).toBe(saveState === 'error');
    expect(document.querySelector('button')).toBeNull();
  });
  it('keeps pending work separate from an older save and opens its recovery controls', () => {
    const review = vi.fn(); mount(<ManagementSyncStatus saveState="saved" syncLabel="2 updates pending" syncWarning onReviewSync={review} />);
    expect(document.querySelector('[role="status"]')?.textContent).toBe('2 updates pendingReview');
    expect(document.querySelector('[role="status"]')?.getAttribute('aria-live')).toBe('polite');
    expect(document.querySelector('i')?.classList.contains('error')).toBe(true);
    act(() => document.querySelector<HTMLButtonElement>('button')?.click()); expect(review).toHaveBeenCalledOnce();
  });
});
