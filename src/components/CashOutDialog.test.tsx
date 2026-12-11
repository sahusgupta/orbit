/** @vitest-environment jsdom */
import React, { act, useRef, useState, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CashOutDialog from './CashOutDialog';
import type { CashOutDraft } from '../features/floor/floorWorkspace';
import type { PlayerSession } from '../domain/types';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(() => { act(() => roots.splice(0).forEach((root) => root.unmount())); document.body.innerHTML = ''; });
const player: PlayerSession = { id: 'synthetic-session', playerName: 'Synthetic player', profileId: 'synthetic-profile', tableId: 'synthetic-table',
  gameId: 'synthetic-game', seatNumber: 2, seatedAt: '2026-11-04T12:00:00Z' };
type ClosePlayer = ComponentProps<typeof CashOutDialog>['markPlayerSessionLeft'];
function setup(amount: string, close: ClosePlayer = async () => true) {
  const invoked = vi.fn(close), changes = vi.fn<(value: CashOutDraft | null) => void>();
  const opener = document.body.appendChild(document.createElement('button')); opener.textContent = 'Cash-out opener'; opener.focus();
  function Harness() {
    const [draft, setDraft] = useState<CashOutDraft | null>({ playerSessionId: player.id, amount, note: '  raw note  ' });
    const fallback = useRef<HTMLElement | null>(opener);
    if (!draft) return null;
    return <CashOutDialog cashOutDraft={draft} cashOutPlayerSession={player} cashOutFallbackFocusRef={fallback}
      markPlayerSessionLeft={invoked} setCashOutDraft={(next) => { setDraft((current) => { const value = typeof next === 'function' ? next(current) : next; changes(value); return value; }); }} />;
  }
  const root = createRoot(document.body.appendChild(document.createElement('div'))); roots.push(root); act(() => root.render(<Harness />));
  return { invoked, changes, opener };
}
const submit = async () => {
  await act(async () => { document.querySelector('.cash-out-modal')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
};

describe('lazy cash-out presentation preserves the original submission contract', () => {
  it.each([{ value: '', expected: undefined }, { value: '   ', expected: undefined }, { value: '0', expected: 0 }, { value: '12.75', expected: 12.75 }])
  ('forwards amount "$value" and the raw note without inventing a cash-out value', async ({ value, expected }) => {
    const test = setup(value); const amount = document.querySelector('.cash-out-modal input[type=number]'); expect(document.activeElement).toBe(amount);
    await submit(); expect(test.invoked).toHaveBeenCalledExactlyOnceWith(player, expected, '  raw note  ');
    expect(test.changes).toHaveBeenLastCalledWith(null); expect(document.querySelector('.cash-out-modal')).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(test.opener));
  });

  it.each(['-1', 'Infinity', 'NaN'])('does not invoke business logic for the invalid draft amount %s', async (amount) => {
    const test = setup(amount); await submit(); expect(test.invoked).not.toHaveBeenCalled(); expect(test.changes).not.toHaveBeenCalled();
    expect(document.querySelector('.cash-out-modal')).not.toBeNull();
  });

  it('retains the controlled draft when the callback resolves false', async () => {
    const test = setup('15.25', async () => false); await submit(); expect(test.invoked).toHaveBeenCalledOnce(); expect(test.changes).not.toHaveBeenCalled();
    expect(document.querySelector<HTMLInputElement>('.cash-out-modal input[type=number]')?.value).toBe('15.25');
    expect(document.querySelector<HTMLInputElement>('.cash-out-modal input:not([type=number])')?.value).toBe('  raw note  ');
  });

  it('waits for the existing boolean result before closing without adding another business invocation', async () => {
    let finish: (value: boolean) => void = () => undefined;
    const pending = new Promise<boolean>((resolve) => { finish = resolve; }); const test = setup('0', () => pending);
    await submit(); expect(document.querySelector('.cash-out-modal')).not.toBeNull(); expect(test.changes).not.toHaveBeenCalled();
    await act(async () => finish(true)); expect(document.querySelector('.cash-out-modal')).toBeNull(); expect(test.invoked).toHaveBeenCalledOnce();
    expect(test.changes).toHaveBeenLastCalledWith(null);
  });

  it.each(['Cancel', 'Close cash-out', 'Escape'])('dismisses through %s without executing the financial callback', async (kind) => {
    const test = setup('25.5');
    await act(async () => {
      if (kind === 'Escape') document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      else if (kind === 'Close cash-out') document.querySelector<HTMLButtonElement>('[aria-label="Close cash-out"]')?.click();
      else Array.from(document.querySelectorAll<HTMLButtonElement>('.cash-out-modal button')).find((button) => button.textContent === 'Cancel')?.click();
    });
    expect(test.invoked).not.toHaveBeenCalled(); expect(test.changes).toHaveBeenLastCalledWith(null); expect(document.querySelector('.cash-out-modal')).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(test.opener));
  });
});
