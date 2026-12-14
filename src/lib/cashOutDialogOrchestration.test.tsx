/** @vitest-environment jsdom */
import React, { act, type ComponentProps } from 'react';
import type { RootOptions } from 'react-dom/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppState } from '../domain/types';
import type { ManagementSaveResult } from '../domain/managementSaveResult';
import { seedState } from '../domain/state';
import { buildPlayerProfile } from '../application/management/profileCommands';

type FloorProps = ComponentProps<typeof import('../components/FloorView').default>;
const boundary = vi.hoisted(() => ({ root: undefined as { unmount: () => void } | undefined, floor: undefined as FloorProps | undefined,
  save: vi.fn<(state: AppState) => Promise<ManagementSaveResult>>(), observations: [] as Array<{ amount: number | undefined; note: string | undefined }>,
  chunkReady: undefined as Promise<void> | undefined }));
vi.mock('../components/CashOutDialog', async (original) => { await boundary.chunkReady; return original<typeof import('../components/CashOutDialog')>(); });
vi.mock('react-dom/client', async (original) => { const actual = await original<typeof import('react-dom/client')>(); return { ...actual,
  createRoot(container: Element | DocumentFragment, options?: RootOptions) { const root = actual.createRoot(container, options); boundary.root = root; return root; }
}; });
vi.mock('../components/FloorView', () => ({ default: (props: FloorProps) => {
  boundary.floor = props;
  return <main><input aria-label="Retained floor input" defaultValue="Floor input" />{props.state.playerSessions.map((player) =>
    <div className="poker-table-shell" key={player.id}>
      <button className="poker-position-marker" aria-label={`Seat ${player.seatNumber} occupied`}>Seat {player.seatNumber}</button>
      {!player.leftAt && <div className="poker-seat-card"><span className="poker-seat-number">{player.seatNumber}</span>
        <button aria-label={`Cash out ${player.id}`} onClick={() => props.requestPlayerCashOut(player)}>Cash out</button></div>}
    </div>)}{props.cashOutModal}</main>;
} }));
vi.mock('../application/management/sync/useManagementCommands', () => ({ useManagementCommands: () => ({ enabled: false, mode: 'disabled',
  isCurrentBinding: () => true, profileCheckInEnabled: false, profileCheckInRouted: false, pendingInterestIds: new Set(), pendingProfileIds: new Set(),
  pendingPlayerSessionIds: new Set(), retainedCount: 0, getSession: () => undefined, getSnapshotContext: () => undefined }) }));
vi.mock('../app/persistence/managementPersistence', async (original) => ({ ...await original<typeof import('../app/persistence/managementPersistence')>(),
  saveManagementState: (state: AppState) => boundary.save(state) }));
vi.mock('../application/management/playerSessionCommands', async (original) => { const actual = await original<typeof import('../application/management/playerSessionCommands')>();
  return { ...actual, markPlayerSessionLeft: (...args: Parameters<typeof actual.markPlayerSessionLeft>) => {
    boundary.observations.push({ amount: args[2], note: args[3] }); return actual.markPlayerSessionLeft(...args);
  } };
});
vi.mock('./firebaseConfig', () => ({ rendererFirebaseSyncEnabled: false }));
vi.mock('./firebaseClubSync', () => ({ signOutOfFirebase: vi.fn(async () => undefined) }));

const state = () => { if (!boundary.floor) throw new Error('Expected the actual Root floor.'); return boundary.floor.state; };
const input = (selector: string) => { const element = document.querySelector<HTMLInputElement>(selector); if (!element) throw new Error(`Expected ${selector}`); return element; };
const fill = async (selector: string, value: string) => {
  const target = input(selector), setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setter) throw new Error('Expected native input setter.');
  await act(async () => { setter.call(target, value); target.dispatchEvent(new Event('input', { bubbles: true })); }); return target;
};
const open = async (id: string) => {
  const opener = document.querySelector<HTMLButtonElement>(`[aria-label="Cash out ${id}"]`); if (!opener) throw new Error('Expected the active player cash-out opener.');
  await act(async () => { opener.focus(); opener.click(); });
  await vi.waitFor(async () => { await act(async () => undefined); expect(document.querySelector('.cash-out-modal')).not.toBeNull(); });
  return opener;
};
const submit = async () => {
  await act(async () => { document.querySelector<HTMLFormElement>('.cash-out-modal')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
};

describe('actual Root cash-out dialog characterization', () => {
  beforeAll(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true; const source = structuredClone(seedState), at = '2026-11-04T12:00:00Z';
    source.games = [{ id: 'cash-game', name: 'Synthetic cash game', maxSeats: 8, minInRoomForLikely: 1, minFlexibleForLikely: 2, minTotalForViable: 6 }];
    source.settings.pilotAccess = { authorized: true, authorizationCode: 'SYNTHETIC-CASH-OUT', licenseId: 'cash-out-fixture', activatedAt: at, expiresAt: '2099-12-31' };
    source.settings.accountLogin = { username: 'synthetic@example.test', passwordHash: 'synthetic-hash', passwordSalt: 'synthetic-salt', createdAt: at };
    const ids = ['blank', 'zero', 'fraction', 'failure', 'cancel', 'close'];
    source.profiles = ids.map((id) => buildPlayerProfile(source, `Synthetic ${id}`, 'cash-game', {}, { createProfileId: () => `profile-${id}`, todayDate: () => '2026-11-04', nextYearDate: () => '2027-11-04' }));
    source.sessions = [{ id: 'cash-table', gameId: 'cash-game', label: 'Synthetic cash table', status: 'Running', seatsFilled: ids.length,
      maxSeats: 8, collectionMode: 'Drop', timeFeeBased: false, tags: [], startedAt: at }];
    source.playerSessions = ids.map((id, index) => ({ id: `session-${id}`, profileId: `profile-${id}`, playerName: `Synthetic ${id}`,
      tableId: 'cash-table', gameId: 'cash-game', seatNumber: index + 1, seatedAt: at }));
    source.interests = []; source.buyIns = []; source.timeFeeLogs = []; source.tableEvents = [];
    source.playerLedger = [{ id: 'retained-cash-history', type: 'Buy-In', playerName: 'Synthetic History', amount: 40, timestamp: at, note: 'Retained operational history' }];
    localStorage.clear(); const key = 'table-manager-state-v1:cash-out-fixture'; localStorage.setItem(key, JSON.stringify(source));
    localStorage.setItem('table-manager-state-v1:last-account', key); localStorage.setItem('table-manager-state-v1:auth:cash-out-fixture', JSON.stringify({ expiresAt: '2099-12-31T23:59:59Z' }));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 }))); vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    boundary.save.mockResolvedValue({ ok: true, path: 'synthetic-api', cloud: 'server-pending', revision: 1 });
    window.location.hash = ''; document.body.innerHTML = '<div id="root"></div>';
    await act(async () => { await import('../components/FloorView'); await import('../main'); });
    await vi.waitFor(() => expect(boundary.floor).toBeDefined());
  });
  beforeEach(() => { boundary.save.mockClear(); boundary.observations = []; boundary.save.mockResolvedValue({ ok: true, path: 'synthetic-api', cloud: 'server-pending', revision: 1 }); });
  afterAll(() => { act(() => boundary.root?.unmount()); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); window.location.hash = ''; document.body.innerHTML = ''; });

  it('loads only the optional cash-out child while retaining the operating floor and its input', async () => {
    let release: () => void = () => undefined; boundary.chunkReady = new Promise<void>((finish) => { release = finish; });
    const floor = input('[aria-label="Retained floor input"]'); floor.value = 'Retained during chunk load';
    const opener = document.querySelector<HTMLButtonElement>('[aria-label="Cash out session-cancel"]'); if (!opener) throw new Error('Expected cash-out opener.');
    try {
      await act(async () => { opener.focus(); opener.click(); });
      expect(document.querySelector('.cash-out-modal')).toBeNull(); expect(document.body.textContent).toContain('Opening cash out');
      expect(input('[aria-label="Retained floor input"]')).toBe(floor); expect(floor.value).toBe('Retained during chunk load');
      expect(boundary.save).not.toHaveBeenCalled(); expect(boundary.observations).toEqual([]);
      await act(async () => { release(); await import('../components/CashOutDialog'); });
      await vi.waitFor(async () => { await act(async () => undefined); expect(document.querySelector('.cash-out-modal')).not.toBeNull(); });
      expect(document.activeElement).toBe(input('.cash-out-modal input[type=number]'));
      await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close cash-out"]')?.click());
      await vi.waitFor(() => expect(document.activeElement).toBe(opener)); expect(input('[aria-label="Retained floor input"]')).toBe(floor); expect(floor.value).toBe('Retained during chunk load');
    } finally { release(); boundary.chunkReady = undefined; }
  });

  it.each([{ id: 'blank', value: '', amount: undefined }, { id: 'zero', value: '0', amount: 0 }, { id: 'fraction', value: '12.75', amount: 12.75 }])
  ('preserves $id amount and raw note through the actual Root business callback', async ({ id, value, amount }) => {
    const retained = state().playerLedger.find((row) => row.id === 'retained-cash-history'); const floor = input('[aria-label="Retained floor input"]'); floor.value = 'Retained floor draft';
    await open(`session-${id}`); const amountInput = input('.cash-out-modal input[type=number]'); expect(document.activeElement).toBe(amountInput); expect(amountInput.required).toBe(false);
    await fill('.cash-out-modal input[type=number]', value); await fill('.cash-out-modal input:not([type=number])', '  raw note  '); await submit();
    await vi.waitFor(() => expect(document.querySelector('.cash-out-modal')).toBeNull());
    expect(boundary.observations).toEqual([{ amount, note: '  raw note  ' }]); expect(boundary.save).toHaveBeenCalledOnce();
    expect(state().playerSessions.find((row) => row.id === `session-${id}`)?.leftAt).toEqual(expect.any(String));
    expect(state().playerLedger.find((row) => row.type === 'Cash-Out' && row.profileId === `profile-${id}`)).toMatchObject({ ...(amount === undefined ? {} : { amount }) });
    if (amount === undefined) expect(state().playerLedger.find((row) => row.type === 'Cash-Out' && row.profileId === `profile-${id}`)).not.toHaveProperty('amount');
    expect(state().playerLedger.at(-1)).toBe(retained); expect(input('[aria-label="Retained floor input"]')).toBe(floor); expect(floor.value).toBe('Retained floor draft');
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe(`Seat ${id === 'blank' ? 1 : id === 'zero' ? 2 : 3} occupied`));
  });

  it('retains draft and selection when the existing business callback returns false after a rejected save', async () => {
    let finish: (result: ManagementSaveResult) => void = () => undefined;
    boundary.save.mockImplementation(() => new Promise<ManagementSaveResult>((resolve) => { finish = resolve; }));
    const before = state(); const opener = await open('session-failure'); const amount = await fill('.cash-out-modal input[type=number]', '13.25');
    const note = await fill('.cash-out-modal input:not([type=number])', ' retained failure note '); await submit();
    expect(opener.isConnected).toBe(false);
    await act(async () => finish({ ok: false, path: 'synthetic-api', cloud: 'not-committed', error: 'Synthetic save rejection.' }));
    expect(boundary.save).toHaveBeenCalledOnce(); expect(document.querySelector('.cash-out-modal')).not.toBeNull();
    expect(amount.value).toBe('13.25'); expect(note.value).toBe(' retained failure note ');
    expect(state().playerSessions.find((row) => row.id === 'session-failure')?.leftAt).toBeUndefined(); expect(state().playerLedger).toBe(before.playerLedger);
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close cash-out"]')?.click());
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Seat 4 occupied'));
  });

  it.each([{ id: 'cancel', label: 'Cancel' }, { id: 'close', label: 'Close cash-out' }])('cancels through $label without a business transition or save', async ({ id, label }) => {
    const before = state(); const opener = await open(`session-${id}`); await fill('.cash-out-modal input[type=number]', '25.5');
    const close = label === 'Cancel' ? Array.from(document.querySelectorAll<HTMLButtonElement>('.cash-out-modal button')).find((button) => button.textContent === label)
      : document.querySelector<HTMLButtonElement>('[aria-label="Close cash-out"]');
    await act(async () => close?.click()); expect(document.querySelector('.cash-out-modal')).toBeNull(); expect(state()).toBe(before);
    expect(boundary.observations).toEqual([]); expect(boundary.save).not.toHaveBeenCalled(); await vi.waitFor(() => expect(document.activeElement).toBe(opener));
  });
});
