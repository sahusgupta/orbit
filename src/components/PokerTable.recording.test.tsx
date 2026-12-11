/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PokerTable, { type Player } from './PokerTable';
import type { ManagementMutationResult } from '../application/management/mutationResult';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const mounted: ReturnType<typeof createRoot>[] = [];
afterEach(() => { act(() => mounted.splice(0).forEach((root) => root.unmount())); document.body.innerHTML = ''; });
const player: Player = { id: 'session-one', name: 'Synthetic One', seatNumber: 1, membershipId: 'profile-one', joinedAt: Date.now(), timeRemainingSeconds: 3600, buyInTotal: 75 };
const button = (label: string) => {
  const found = label === 'Record buy-in' ? document.querySelector<HTMLButtonElement>('.buyin-action-panel .poker-seat-submit-action')
    : Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((element) => element.getAttribute('aria-label') === label || element.textContent?.trim() === label);
  if (!found) throw new Error(`Expected button: ${label}`);
  return found;
};
const click = (label: string) => act(() => button(label).click());
const input = (selector: string, value: string) => {
  const element = document.querySelector<HTMLInputElement>(selector); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!element || !setter) throw new Error('Expected editable recording input.');
  act(() => { setter.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); });
  return element;
};

describe('recording forms while server confirmation is pending', () => {
  it.each(['time', 'buy-in'] as const)('retains the %s form across closing/reopening, then clears only after canonical confirmation', async (kind) => {
    let finish: ((value: ManagementMutationResult) => void) | undefined;
    const save = vi.fn(() => new Promise<ManagementMutationResult>((resolve) => { finish = resolve; }));
    const root = createRoot(document.body.appendChild(document.createElement('div'))); mounted.push(root);
    const render = (pending: boolean) => root.render(<PokerTable players={[{ ...player, recordingPending: pending }]} showTimeRemaining onAddTime={save} onAddBuyIn={save} />);
    act(() => render(false)); click('Open details for Synthetic One at seat 1');
    click(kind === 'time' ? 'Show add time controls for Synthetic One' : 'Show buy-in form for Synthetic One');
    const selector = kind === 'time' ? '.time-action-panel input' : '.buyin-action-panel input[type="number"]';
    const draft = input(selector, kind === 'time' ? '30.5' : '75.25');
    if (kind === 'buy-in') input('.buyin-action-panel input:not([type])', 'Synthetic retained note');
    click(kind === 'time' ? 'Add custom time' : 'Record buy-in');
    act(() => render(true));
    expect(document.querySelector(selector)).toBe(draft); expect(draft.disabled).toBe(true);
    expect(document.body.textContent).toContain('Pending server confirmation');
    expect(document.body.textContent).not.toContain('minutes added.'); expect(document.body.textContent).not.toContain('buy-in recorded.');
    click('Close player details'); click('Open details for Synthetic One at seat 1');
    expect(document.querySelector<HTMLInputElement>(selector)?.value).toBe(kind === 'time' ? '30.5' : '75.25');
    expect(button('Cash out and leave table').disabled).toBe(true);
    expect(button('Close player details').disabled).toBe(false);
    expect(save).toHaveBeenCalledOnce();
    if (!finish) throw new Error('Expected unresolved recording.');
    await act(async () => { render(false); finish?.({ ok: true, status: 'authoritative-saved', cloud: 'server-pending' }); });
    expect(document.querySelector(selector)).toBeNull();
    expect(document.body.textContent).toContain('Server saved; player projection pending.');
  });

  it('retains amount and note after cancellation and permits deliberate review and resubmission', async () => {
    let finish: ((value: ManagementMutationResult) => void) | undefined;
    const save = vi.fn(() => new Promise<ManagementMutationResult>((resolve) => { finish = resolve; }));
    const root = createRoot(document.body.appendChild(document.createElement('div'))); mounted.push(root);
    act(() => root.render(<PokerTable players={[player]} onAddBuyIn={save} />));
    click('Open details for Synthetic One at seat 1'); click('Show buy-in form for Synthetic One');
    const amount = input('.buyin-action-panel input[type="number"]', '75.25');
    const note = input('.buyin-action-panel input:not([type])', 'Keep this note'); click('Record buy-in');
    if (!finish) throw new Error('Expected unresolved buy-in.');
    await act(async () => finish?.({ ok: false, status: 'save-failed', error: 'The pending operation was cancelled. Your input has been retained.' }));
    expect(amount.value).toBe('75.25'); expect(note.value).toBe('Keep this note');
    expect(amount.disabled).toBe(false); expect(save).toHaveBeenCalledOnce();
    expect(document.body.textContent).toContain('cancelled'); expect(document.body.textContent).not.toContain('buy-in recorded.');
  });

  it('blocks only the affected player while another player remains usable and rejects a pending player drag', () => {
    const save = vi.fn(() => true); const move = vi.fn();
    const root = createRoot(document.body.appendChild(document.createElement('div'))); mounted.push(root);
    act(() => root.render(<PokerTable players={[{ ...player, recordingPending: true }, { ...player, id: 'session-two', name: 'Synthetic Two', seatNumber: 2 }]} onAddBuyIn={save} onChangeSeat={move} />));
    click('Open details for Synthetic One at seat 1'); expect(button('Show buy-in form for Synthetic One').disabled).toBe(true);
    expect(button('Open details for Synthetic One at seat 1').draggable).toBe(false);
    const drag = new Event('dragstart', { bubbles: true, cancelable: true });
    act(() => button('Open details for Synthetic One at seat 1').dispatchEvent(drag)); expect(drag.defaultPrevented).toBe(true);
    click('Open details for Synthetic Two at seat 2'); expect(button('Show buy-in form for Synthetic Two').disabled).toBe(false);
    click('Show buy-in form for Synthetic Two'); input('.buyin-action-panel input[type="number"]', '10'); click('Record buy-in');
    expect(save).toHaveBeenCalledExactlyOnceWith('session-two', 10, ''); expect(move).not.toHaveBeenCalled();
  });
  it('checks the original session again after a confirmed result reaches the final form consumer', async () => {
    let current = true; let finish: ((value: ManagementMutationResult) => void) | undefined;
    const saved: ManagementMutationResult = { ok: true, status: 'authoritative-saved', cloud: 'published', isCurrent: () => current };
    const save = vi.fn(() => new Promise<ManagementMutationResult>((resolve) => { finish = resolve; }));
    const root = createRoot(document.body.appendChild(document.createElement('div'))); mounted.push(root);
    act(() => root.render(<PokerTable players={[player]} onAddBuyIn={save} />));
    click('Open details for Synthetic One at seat 1'); click('Show buy-in form for Synthetic One');
    const amount = input('.buyin-action-panel input[type="number"]', '75.25'); const note = input('.buyin-action-panel input:not([type])', 'Original account draft');
    click('Record buy-in');
    if (!finish) throw new Error('Expected unresolved original-account request.');
    await act(async () => { finish?.(saved); current = false; });
    expect(amount.value).toBe('75.25'); expect(note.value).toBe('Original account draft');
    expect(document.querySelector('.buyin-action-panel')).not.toBeNull();
    expect(document.body.textContent).not.toContain('buy-in recorded.');
    expect(document.body.textContent).toContain('The original account is no longer active');
  });
});
