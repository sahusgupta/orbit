/** @vitest-environment jsdom */
import React, { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PokerTable, { type Player } from './PokerTable';
import type { ManagementMutationResult } from '../application/management/mutationResult';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(() => { act(() => roots.splice(0).forEach(root => root.unmount())); document.body.innerHTML = ''; });
const first: Player = { id: 'session-one', name: 'Synthetic One', seatNumber: 1, membershipId: 'profile-one', joinedAt: Date.now(), buyInTotal: 75 };
const second: Player = { ...first, id: 'session-two', name: 'Synthetic Two', seatNumber: 3, membershipId: 'profile-two' };
const deferred = <T,>() => { let resolve: (value: T) => void = () => undefined; const promise = new Promise<T>(finish => { resolve = finish; }); return { promise, resolve }; };
const saved: ManagementMutationResult = { ok: true, status: 'authoritative-saved', cloud: 'server-pending' };
const button = (label: string) => {
  const element = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(row => row.getAttribute('aria-label') === label || row.textContent?.trim() === label);
  if (!element) throw new Error(`Expected ${label}`); return element;
};
const click = (label: string) => act(() => button(label).click());
const select = (prefix: string, id = first.id) => {
  const element = document.getElementById(`${prefix}-${id}`);
  if (!(element instanceof HTMLSelectElement)) throw new Error(`Expected ${prefix} control`); return element;
};
const choose = (element: HTMLSelectElement, value: string) => act(() => { element.value = value; element.dispatchEvent(new Event('change', { bubbles: true })); });
function mount(props: Partial<Omit<ComponentProps<typeof PokerTable>, 'players'>> = {}) {
  const root = createRoot(document.body.appendChild(document.createElement('div'))); roots.push(root);
  const render = (pending = false, seatNumber = 1) => root.render(<PokerTable maxPlayers={6} players={[{ ...first, seatNumber, recordingPending: pending }, second]}
    moveTargets={[{ id: 'table-two', label: 'Target table', openSeats: 3 }]} {...props} />);
  act(() => render()); return render;
}

describe('movement controls wait for their canonical outcome', () => {
  it('retains the target across closing and reopening without a move or duplicate submission', async () => {
    const pending = deferred<ManagementMutationResult>(), move = vi.fn(() => pending.promise); const render = mount({ onMovePlayer: move, onRemovePlayer: vi.fn() });
    click('Open details for Synthetic One at seat 1'); choose(select('move-player'), 'table-two'); act(() => render(true));
    expect(move).toHaveBeenCalledExactlyOnceWith(first.id, 'table-two'); expect(select('move-player').value).toBe('table-two');
    expect(select('move-player').disabled).toBe(true); expect(select('change-seat').disabled).toBe(true);
    expect(button('Open details for Synthetic One at seat 1')).toBeDefined(); expect(button('Close player details').disabled).toBe(false);
    expect(document.body.textContent).toContain('Pending server confirmation');
    click('Close player details'); click('Open details for Synthetic One at seat 1');
    expect(select('move-player').value).toBe('table-two'); expect(move).toHaveBeenCalledOnce();
    await act(async () => pending.resolve({ ok: false, status: 'save-failed', error: 'The pending operation was cancelled. Your input has been retained.' }));
    act(() => render(false)); expect(select('move-player').value).toBe('table-two'); expect(select('move-player').disabled).toBe(false);
    expect(document.body.textContent).toContain('cancelled'); expect(move).toHaveBeenCalledOnce();
  });

  it('does not close a different player opened before an older move finishes', async () => {
    const pending = deferred<ManagementMutationResult>(), move = vi.fn(() => pending.promise); const render = mount({ onMovePlayer: move });
    click('Open details for Synthetic One at seat 1'); choose(select('move-player'), 'table-two');
    click('Open details for Synthetic Two at seat 3'); const other = select('move-player', second.id); expect(other.disabled).toBe(false);
    await act(async () => { render(false); pending.resolve(saved); });
    expect(select('move-player', second.id)).toBe(other);
    expect(select('move-player', second.id).disabled).toBe(false); expect(move).toHaveBeenCalledOnce();
  });

  it('keeps the canonical seat while a correction is pending and adopts the confirmed seat', async () => {
    const pending = deferred<ManagementMutationResult>(), correction = vi.fn(() => pending.promise); const render = mount({ onChangeSeat: correction });
    click('Open details for Synthetic One at seat 1'); choose(select('change-seat'), '2'); act(() => render(true));
    expect(correction).toHaveBeenCalledExactlyOnceWith(first.id, 2); expect(select('change-seat').value).toBe('1');
    expect(select('change-seat').disabled).toBe(true); expect(button('Open details for Synthetic One at seat 1').draggable).toBe(false);
    await act(async () => { render(false, 2); pending.resolve(saved); });
    expect(select('change-seat').value).toBe('2'); expect(select('change-seat').disabled).toBe(false);
    expect(button('Open details for Synthetic One at seat 2')).toBeDefined(); expect(correction).toHaveBeenCalledOnce();
  });

  it('retains a correction conflict without moving a seat or manufacturing a retry', async () => {
    const pending = deferred<ManagementMutationResult>(), correction = vi.fn(() => pending.promise); mount({ onChangeSeat: correction });
    click('Open details for Synthetic One at seat 1'); choose(select('change-seat'), '2');
    await act(async () => pending.resolve({ ok: false, status: 'revision-conflict', conflict: true, error: 'Review the original pending seat correction.' }));
    expect(select('change-seat').value).toBe('1'); expect(document.body.textContent).toContain('Review the original pending seat correction');
    expect(correction).toHaveBeenCalledExactlyOnceWith(first.id, 2); expect(button('Open details for Synthetic One at seat 1')).toBeDefined();
  });

  it('preserves immediate completion for a legacy void move callback', () => {
    const move = vi.fn(() => undefined); mount({ onMovePlayer: move });
    click('Open details for Synthetic One at seat 1'); choose(select('move-player'), 'table-two');
    expect(move).toHaveBeenCalledExactlyOnceWith(first.id, 'table-two'); expect(document.getElementById(`move-player-${first.id}`)).toBeNull();
  });
});
