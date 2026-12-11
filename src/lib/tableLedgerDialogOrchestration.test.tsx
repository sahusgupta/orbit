/** @vitest-environment jsdom */
// Characterize the actual Root ledger shell before optional presentation extraction.
import React, { act, type ComponentProps } from 'react';
import type { RootOptions } from 'react-dom/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppState } from '../domain/types';
import type { ManagementSaveResult } from '../domain/managementSaveResult';
import { seedState } from '../domain/state';

type FloorProps = ComponentProps<typeof import('../components/FloorView').default>;
const boundary = vi.hoisted(() => ({ root: undefined as { unmount: () => void } | undefined,
  floor: undefined as FloorProps | undefined, save: vi.fn<(state: AppState) => Promise<ManagementSaveResult>>(),
  chunkReady: undefined as Promise<void> | undefined }));
vi.mock('../components/TableLedgerDialog', async original => {
  await boundary.chunkReady; return original<typeof import('../components/TableLedgerDialog')>();
});
vi.mock('react-dom/client', async original => {
  const actual = await original<typeof import('react-dom/client')>();
  return { ...actual, createRoot(container: Element | DocumentFragment, options?: RootOptions) {
    const root = actual.createRoot(container, options); boundary.root = root; return root;
  } };
});
vi.mock('../components/FloorView', () => ({ default: (props: FloorProps) => {
  boundary.floor = props;
  return <main><input aria-label="Retained ledger floor input" defaultValue="Floor draft" />
    <button aria-label="Open current table ledger" onClick={() => props.setTableLedgerSessionId('ledger-table')}>Read ledger</button>
    {props.tableLedgerModal}</main>;
} }));
vi.mock('../application/management/sync/useManagementCommands', () => ({ useManagementCommands: () => ({
  enabled: false, mode: 'disabled', isCurrentBinding: () => true, profileCheckInEnabled: false, profileCheckInRouted: false,
  pendingInterestIds: new Set(), pendingProfileIds: new Set(), pendingPlayerSessionIds: new Set(), retainedCount: 0,
  getSession: () => undefined, getSnapshotContext: () => undefined
}) }));
vi.mock('../app/persistence/managementPersistence', async original => ({ ...await original<typeof import('../app/persistence/managementPersistence')>(),
  saveManagementState: (state: AppState) => boundary.save(state) }));
vi.mock('./firebaseConfig', () => ({ rendererFirebaseSyncEnabled: false }));
vi.mock('./firebaseClubSync', () => ({ signOutOfFirebase: vi.fn(async () => undefined) }));

const floor = () => { if (!boundary.floor) throw Error('Expected actual Root floor props.'); return boundary.floor; };
const element = <T extends HTMLElement,>(selector: string) => { const value = document.querySelector<T>(selector); if (!value) throw Error(`Expected ${selector}`); return value; };
const open = async () => {
  const opener = element<HTMLButtonElement>('[aria-label="Open current table ledger"]');
  await act(async () => { opener.focus(); opener.click(); });
  await vi.waitFor(async () => { await act(async () => undefined); expect(document.querySelector('.cash-ledger-modal .cash-ledger-log')).not.toBeNull(); });
  return opener;
};

describe('actual Root buy-in ledger dialog characterization', () => {
  beforeAll(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const source = structuredClone(seedState), at = '2026-11-04T12:00:00.000Z';
    source.games = [{ id: 'ledger-game', name: 'Synthetic ledger game', maxSeats: 8,
      minInRoomForLikely: 1, minFlexibleForLikely: 2, minTotalForViable: 6 }];
    source.settings.pilotAccess = { authorized: true, authorizationCode: 'SYNTHETIC-LEDGER-READ', licenseId: 'ledger-read-fixture',
      activatedAt: at, expiresAt: '2099-12-31' };
    source.settings.accountLogin = { username: 'synthetic@example.test', passwordHash: 'synthetic-hash', passwordSalt: 'synthetic-salt', createdAt: at };
    source.sessions = [{ id: 'ledger-table', gameId: 'ledger-game', label: 'Synthetic ledger table', status: 'Running', maxSeats: 8,
      seatsFilled: 0, tags: [], startedAt: at, collectionMode: 'Drop', timeFeeBased: false }];
    source.playerSessions = []; source.profiles = []; source.interests = []; source.timeFeeLogs = []; source.tableEvents = [];
    source.buyIns = [
      { id: 'ledger-original', playerName: 'Synthetic repeated player', tableId: 'ledger-table', gameId: 'ledger-game', amount: 100.5, timestamp: at, note: 'Original buy-in' },
      { id: 'ledger-reload', playerName: 'Synthetic repeated player', tableId: 'ledger-table', gameId: 'ledger-game', amount: 50.25, timestamp: '2026-11-04T12:01:00.000Z', note: 'Separate reload' },
      { id: 'other-table-buy', playerName: 'Excluded other table', tableId: 'other-table', gameId: 'ledger-game', amount: 999, timestamp: at }
    ];
    source.playerLedger = [{ id: 'ledger-cash-out', type: 'Cash-Out', playerName: 'Synthetic cash-out player', tableId: 'ledger-table',
      gameId: 'ledger-game', amount: 25, timestamp: '2026-11-04T12:02:00.000Z', note: 'Retained cash-out' }];
    source.dropLogs = [{ id: 'ledger-drop', tableId: 'ledger-table', gameId: 'ledger-game', amount: 10, timestamp: '2026-11-04T12:03:00.000Z' }];
    localStorage.clear(); const key = 'table-manager-state-v1:ledger-read-fixture';
    localStorage.setItem(key, JSON.stringify(source)); localStorage.setItem('table-manager-state-v1:last-account', key);
    localStorage.setItem('table-manager-state-v1:auth:ledger-read-fixture', JSON.stringify({ expiresAt: '2099-12-31T23:59:59Z' }));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    boundary.save.mockResolvedValue({ ok: true, path: 'synthetic-api', cloud: 'server-pending', revision: 1 });
    window.location.hash = ''; document.body.innerHTML = '<div id="root"></div>';
    await act(async () => { await import('../components/FloorView'); await import('../main'); });
    await vi.waitFor(() => expect(boundary.floor).toBeDefined());
  });
  beforeEach(() => boundary.save.mockClear());
  afterAll(() => { act(() => boundary.root?.unmount()); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); window.location.hash = ''; document.body.innerHTML = ''; });

  it('loads only the optional ledger child while preserving the operating floor and its draft', async () => {
    let release: () => void = () => undefined;
    boundary.chunkReady = new Promise<void>(finish => { release = finish; });
    const before = floor().state, draft = element<HTMLInputElement>('[aria-label="Retained ledger floor input"]');
    draft.value = 'Retained while ledger loads'; const opener = element<HTMLButtonElement>('[aria-label="Open current table ledger"]');
    try {
      await act(async () => { opener.focus(); opener.click(); });
      expect(document.querySelector('.cash-ledger-modal')).toBeNull(); expect(document.body.textContent).toContain('Opening buy-in ledger');
      expect(element<HTMLInputElement>('[aria-label="Retained ledger floor input"]')).toBe(draft); expect(draft.value).toBe('Retained while ledger loads');
      expect(floor().state).toBe(before); expect(boundary.save).not.toHaveBeenCalled();
      await act(async () => release());
      await vi.waitFor(async () => { await act(async () => undefined); expect(document.querySelector('.cash-ledger-modal .cash-ledger-log')).not.toBeNull(); });
      expect(document.activeElement).toBe(element('[aria-label="Close buy-in ledger"]'));
      await act(async () => element<HTMLButtonElement>('[aria-label="Close buy-in ledger"]').click());
      await vi.waitFor(() => expect(document.activeElement).toBe(opener));
      expect(element<HTMLInputElement>('[aria-label="Retained ledger floor input"]')).toBe(draft); expect(draft.value).toBe('Retained while ledger loads');
      expect(floor().state).toBe(before); expect(boundary.save).not.toHaveBeenCalled();
    } finally { release(); boundary.chunkReady = undefined; }
  });

  it('opens the actual shell and reads separate scoped ledger events without saving or replacing the operating floor', async () => {
    const before = floor().state, draft = element<HTMLInputElement>('[aria-label="Retained ledger floor input"]');
    draft.value = 'Retained operating draft'; const opener = await open();
    expect(element('.cash-ledger-head h2').textContent).toBe('Synthetic ledger table buy-in ledger');
    expect(element('.cash-ledger-head').textContent).toContain('Synthetic ledger game');
    expect(Array.from(document.querySelectorAll('.cash-ledger-entry-copy strong'), row => row.textContent)).toEqual(['Drop', 'Cash-out', 'Buy-in', 'Buy-in']);
    expect(Array.from(document.querySelectorAll('.cash-ledger-entry em'), row => row.textContent)).toEqual(['−$10', '−$25', '+$50.25', '+$100.5']);
    expect(element('.cash-ledger-log').textContent).toContain('Separate reload');
    expect(element('.cash-ledger-log').textContent).toContain('Original buy-in');
    expect(element('.cash-ledger-log').textContent).not.toContain('Excluded other table');
    expect(Array.from(document.querySelectorAll('.cash-ledger-summary strong'), row => row.textContent)).toEqual(['$150.75', '$25', '$10', '$115.75']);
    expect(document.activeElement).toBe(element('[aria-label="Close buy-in ledger"]'));
    expect(element<HTMLInputElement>('[aria-label="Retained ledger floor input"]')).toBe(draft); expect(draft.value).toBe('Retained operating draft');
    await act(async () => element<HTMLButtonElement>('[aria-label="Close buy-in ledger"]').click());
    expect(document.querySelector('.cash-ledger-modal')).toBeNull(); await vi.waitFor(() => expect(document.activeElement).toBe(opener));
    expect(floor().state).toBe(before); expect(boundary.save).not.toHaveBeenCalled();
    expect(element<HTMLInputElement>('[aria-label="Retained ledger floor input"]')).toBe(draft); expect(draft.value).toBe('Retained operating draft');
  });

  it('dismisses with Escape and returns focus to its actual opener without a state mutation or save', async () => {
    const before = floor().state, opener = await open();
    await act(async () => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(document.querySelector('.cash-ledger-modal')).toBeNull(); await vi.waitFor(() => expect(document.activeElement).toBe(opener));
    expect(floor().state).toBe(before); expect(boundary.save).not.toHaveBeenCalled();
  });
});
