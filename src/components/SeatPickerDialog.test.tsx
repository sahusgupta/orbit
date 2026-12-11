/** @vitest-environment jsdom */
import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SeatPickerDialog from './SeatPickerDialog';
import { buildPlayerProfile } from '../application/management/profileCommands';
import { seedState } from '../domain/state';
import type { GameSession } from '../domain/types';
import type { SeatPickerState } from '../features/floor/floorWorkspace';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(() => { act(() => roots.splice(0).forEach((root) => root.unmount())); document.body.innerHTML = ''; });
const session: GameSession = { id: 'table', gameId: 'game', label: 'Synthetic Table', status: 'Running', maxSeats: 8, seatsFilled: 1, startedAt: '2026-11-04T12:00:00.000Z', tags: [], collectionMode: 'Time' };
const profile = buildPlayerProfile(seedState, 'Synthetic Profile', 'game', {}, {
  createProfileId: () => 'profile', todayDate: () => '2026-11-04', nextYearDate: () => '2027-11-04'
});
const fill = (label: string, value: string) => {
  const input = label === 'Player name or search' ? document.querySelector<HTMLInputElement>('[aria-label="Player name or search"]')
    : Array.from(document.querySelectorAll('label')).find((element) => element.textContent?.trim() === label)?.querySelector('input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!input || !setter) throw new Error(`Expected input: ${label}`);
  act(() => { setter.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
  return input;
};
const setup = (pendingProfileIds: ReadonlySet<string> = new Set()) => {
  const seatProfile = vi.fn(async () => undefined), seatTyped = vi.fn(async () => undefined);
  const closed = vi.fn(); let updatePending: ((value: boolean) => void) | undefined;
  function Harness() {
    const [picker, setPicker] = useState<SeatPickerState | null>({ sessionId: session.id, seatNumber: 2, search: '', timeMinutes: '', initialBuyIn: '' });
    const [pending, setPending] = useState(false); updatePending = setPending;
    if (!picker) { closed(); return null; }
    return <SeatPickerDialog seatPicker={picker} tables={[session]} state={{ profiles: [profile], interests: [], playerSessions: [], games: [] }}
      seatPickerRecordingPending={pending} tableMutationPending={false} pendingProfileIds={pendingProfileIds} setSeatPicker={setPicker}
      seatProfileAtTable={seatProfile} seatTypedNameAtTable={seatTyped} formatHours={() => '0.0h'} />;
  }
  const root = createRoot(document.body.appendChild(document.createElement('div'))); roots.push(root);
  act(() => root.render(<Harness />));
  return { seatProfile, seatTyped, closed, setPending(value: boolean) { if (!updatePending) throw new Error('Expected picker state.'); act(() => updatePending?.(value)); } };
};

describe('focused seat picker after lazy extraction', () => {
  it.each(['missing', 'Closed', 'Failed to Start'] as const)('returns no picker for a %s selected table without querying profiles or changing the draft', (kind) => {
    const picker: SeatPickerState = { sessionId: session.id, seatNumber: 2, search: 'Retained name', timeMinutes: '30.5', initialBuyIn: '75.25' };
    const before = { ...picker }; const seatProfile = vi.fn(async () => undefined), seatTyped = vi.fn(async () => undefined), setPicker = vi.fn();
    const state = new Proxy({ profiles: [], interests: [], playerSessions: [], games: [] }, { get: () => { throw new Error('An unavailable picker must not query profiles or games.'); } });
    const tables = kind === 'missing' ? [] : [{ ...session, status: kind }];
    const root = createRoot(document.body.appendChild(document.createElement('div'))); roots.push(root);
    act(() => root.render(<SeatPickerDialog seatPicker={picker} tables={tables} state={state} seatPickerRecordingPending={false}
      tableMutationPending={false} pendingProfileIds={new Set()} setSeatPicker={setPicker}
      seatProfileAtTable={seatProfile} seatTypedNameAtTable={seatTyped} formatHours={() => '0.0h'} />));
    expect(document.querySelector('.seat-picker-modal')).toBeNull(); expect(picker).toEqual(before);
    expect(setPicker).not.toHaveBeenCalled(); expect(seatProfile).not.toHaveBeenCalled(); expect(seatTyped).not.toHaveBeenCalled();
  });

  it('forwards existing-profile selection and the exact fractional time/buy-in draft without invoking the typed-name path', () => {
    const actions = setup(); fill('Time bought', '30.5'); fill('Initial buy-in', '75.25');
    act(() => document.querySelector<HTMLButtonElement>('.seat-picker-card')?.click());
    expect(actions.seatProfile).toHaveBeenCalledExactlyOnceWith(session, 2, profile, 30.5, 75.25);
    expect(actions.seatTyped).not.toHaveBeenCalled();
    expect(document.querySelector('.seat-picker-modal')?.textContent).toContain('Not checked in - will check in now');
  });
  it('keeps typed-name submission as its existing separate callback', () => {
    const actions = setup(); fill('Player name or search', 'New Synthetic Player'); fill('Time bought', '30');
    act(() => document.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(actions.seatTyped).toHaveBeenCalledExactlyOnceWith(session, 2, 'New Synthetic Player', 30, undefined);
    expect(actions.seatProfile).not.toHaveBeenCalled();
  });
  it('retains pending inputs and allows closing, while blocking any duplicate submission', () => {
    const actions = setup(); const amount = fill('Initial buy-in', '75.25'); const time = fill('Time bought', '30.5');
    actions.setPending(true);
    expect(amount.value).toBe('75.25'); expect(time.value).toBe('30.5'); expect(amount.disabled).toBe(true); expect(time.disabled).toBe(true);
    const candidate = document.querySelector<HTMLButtonElement>('.seat-picker-card'); expect(candidate?.disabled).toBe(true);
    act(() => candidate?.click()); expect(actions.seatProfile).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('server confirmation required');
    actions.setPending(false); expect(amount.value).toBe('75.25'); expect(amount.disabled).toBe(false);
    const close = document.querySelector<HTMLButtonElement>('[title="Close player picker"]'); expect(close?.disabled).toBe(false);
    act(() => close?.click()); expect(actions.closed).toHaveBeenCalledOnce();
  });
  it('blocks typed-name submission for an existing profile with retained pending intent', () => {
    const actions = setup(new Set([profile.id])); fill('Player name or search', profile.name);
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    act(() => document.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(actions.seatTyped).not.toHaveBeenCalled(); expect(actions.seatProfile).not.toHaveBeenCalled();
  });
});
