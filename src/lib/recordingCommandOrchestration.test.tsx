/** @vitest-environment jsdom */
import React, { act, type ComponentProps } from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RootOptions } from 'react-dom/client';
import { seedState } from '../domain/state';
import type { AppState } from '../domain/types';
import type { RecordingCommandResult, RecordingCommandType } from '../domain/managementCommands';
import { buildPlayerProfile } from '../application/management/profileCommands';
import { runRecordingAction, type RecordingActionObservation } from '../application/management/sync/recordingAction';

type FloorProps = ComponentProps<typeof import('../components/FloorView').default>;
type Outcome = { confirmed: boolean; serverCommitted: boolean; cancelled: boolean; conflict: boolean; error?: string };
const boundary = vi.hoisted(() => ({
  root: undefined as { unmount: () => void } | undefined, props: undefined as FloorProps | undefined,
  pickerProps: undefined as ComponentProps<typeof import('../components/SeatPickerDialog').default> | undefined,
  project: undefined as ((state: AppState) => void) | undefined,
  seat: vi.fn<(input: unknown) => Promise<RecordingCommandResult>>(), time: vi.fn<(input: unknown) => Promise<RecordingCommandResult>>(),
  buyIn: vi.fn<(input: unknown) => Promise<RecordingCommandResult>>(), wait: vi.fn<(id: string) => Promise<Outcome>>(),
  fetch: vi.fn<typeof fetch>(), renderedRouted: true, currentRouted: true, currentSession: true, bindingCurrent: true, staleAfterAction: false
}));
vi.mock('react-dom/client', async (original) => {
  const actual = await original<typeof import('react-dom/client')>();
  return { ...actual, createRoot(container: Element | DocumentFragment, options?: RootOptions) {
    const root = actual.createRoot(container, options); boundary.root = root; return root;
  } };
});
vi.mock('../components/FloorView', () => ({ default: (props: FloorProps) => { boundary.props = props; return <main>{props.seatPickerModal}</main>; } }));
vi.mock('../components/SeatPickerDialog', async (original) => {
  const actual = await original<typeof import('../components/SeatPickerDialog')>();
  return { ...actual, default: (props: ComponentProps<typeof actual.default>) => { boundary.pickerProps = props; return <actual.default {...props} />; } };
});
vi.mock('./firebaseConfig', () => ({ rendererFirebaseSyncEnabled: false }));
vi.mock('./firebaseClubSync', () => ({ signOutOfFirebase: vi.fn(async () => undefined) }));
vi.mock('../application/management/sync/useManagementCommands', () => ({ useManagementCommands: (options: {
  state: AppState; getState: () => AppState; authenticated: () => boolean; onState: (state: AppState) => void;
}) => {
  boundary.project = options.onState;
  const principal = (state: AppState) => `${state.settings.pilotAccess?.licenseId}\u0000${state.settings.accountLogin?.username.trim().toLowerCase()}`;
  const binding = principal(options.state);
  const isCurrentBinding = () => boundary.bindingCurrent && binding === principal(options.getState()) && options.authenticated();
  const types = (routed: boolean): Record<RecordingCommandType, { routed: boolean; enabled: boolean }> => ({
    'player.seat': { routed, enabled: routed }, 'session.time.purchase': { routed, enabled: routed }, 'session.buyIn': { routed, enabled: routed }
  });
  const session = { isCurrent: () => boundary.currentSession && isCurrentBinding(), getView: () => ({ recordingTypes: types(boundary.currentRouted), status: { publicationStatus: 'pending' as const } }),
    seatProfile: boundary.seat, purchaseTime: boundary.time, recordBuyIn: boundary.buyIn, waitForRecordingOutcome: boundary.wait,
    getController: () => undefined,
    getCanonicalState: options.getState, getPreservationContext: () => ({ expectedRevision: 1 }), beforePreserve: async () => undefined };
  return { enabled: true, mode: 'active', profileCheckInEnabled: true, profileCheckInRouted: true, pendingInterestIds: new Set(), pendingProfileIds: new Set(),
    recordingTypes: types(boundary.renderedRouted), pendingPlayerSessionIds: new Set(), retainedCount: 0, label: 'Room updates confirmed',
    isCurrentBinding,
    getSession: () => ({ ...session, requestRecordingAction: async (submit: () => Promise<RecordingCommandResult>, observation?: RecordingActionObservation) => {
      const result = await runRecordingAction(session, submit, observation);
      if (boundary.staleAfterAction) boundary.currentSession = false;
      return result;
    } }),
    getSnapshotContext: () => ({ expectedRevision: 1 }) };
} }));
const props = () => { if (!boundary.props) throw new Error('Expected the real root callbacks.'); return boundary.props; };
const accepted = (id: string): RecordingCommandResult => ({ queued: true, provisional: false, operationId: id, confirmed: false, serverCommitted: false, noop: false });
const confirmed: Outcome = { confirmed: true, serverCommitted: true, cancelled: false, conflict: false };
const pickerCandidates = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.seat-picker-card'))
  .filter((button) => button.querySelector('small')?.textContent?.toLowerCase().includes('checked in'));
const candidateNames = () => pickerCandidates().map((button) => button.querySelector('strong')?.textContent);
const searchPicker = async (value: string) => {
  const input = document.querySelector<HTMLInputElement>('[aria-label="Player name or search"]');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!input || !setter) throw new Error('Expected the actual controlled picker search.');
  await act(async () => { setter.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
};
const queryProfile = (state: AppState, id: string, name: string, gameId = 'game-one') => ({ ...buildPlayerProfile(state, name, gameId, {}, {
  createProfileId: () => id, todayDate: () => '2026-11-04', nextYearDate: () => '2027-11-04'
}), preferredGameIds: [gameId], preferredGameId: gameId });
const openQueryPicker = async (state: AppState) => {
  await act(async () => { boundary.project?.(state); });
  await act(async () => { props().openSeatPicker(state.sessions[0], 2); await import('../components/SeatPickerDialog'); });
};
const restoreQueryRoom = async (state: AppState) => {
  await act(async () => { document.querySelector<HTMLButtonElement>('[title="Close player picker"]')?.click(); boundary.project?.(state); });
};

describe('root ordinary recording command orchestration', () => {
  beforeAll(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const source = structuredClone(seedState); const at = '2026-11-04T12:00:00.000Z';
    source.games = [{ id: 'game-one', name: 'Synthetic game', maxSeats: 8, minInRoomForLikely: 1, minFlexibleForLikely: 2, minTotalForViable: 6 }];
    source.settings.pilotAccess = { authorized: true, authorizationCode: 'SYNTHETIC-RECORDING', licenseId: 'recording-fixture', activatedAt: at, expiresAt: '2099-12-31' };
    source.settings.accountLogin = { username: 'synthetic@example.test', passwordHash: 'synthetic-hash', passwordSalt: 'synthetic-salt', createdAt: at };
    source.profiles = ['one', 'two'].map((id) => buildPlayerProfile(source, `Synthetic ${id}`, source.games[0].id, {}, {
      createProfileId: () => `profile-${id}`, todayDate: () => '2026-11-04', nextYearDate: () => '2027-11-04'
    }));
    source.sessions = [{ id: 'table-one', gameId: source.games[0].id, label: 'Synthetic Table', status: 'Running', seatsFilled: 1, maxSeats: 8,
      collectionMode: 'Time', timeFeeBased: true, tags: [], startedAt: at }];
    source.playerSessions = [{ id: 'session-one', profileId: 'profile-one', playerName: 'Synthetic one', tableId: 'table-one', gameId: 'game-one', seatNumber: 1,
      seatedAt: at, timePurchasedMinutes: 30, timeRemainingMinutes: 30, lastTimeTickAt: at, timeFeeEnabled: true }];
    source.playerLedger = [{ id: 'retained-history', type: 'Buy-In', amount: 75, playerName: 'Historical', timestamp: at, note: '♠'.repeat(700000) }];
    localStorage.clear(); const key = 'table-manager-state-v1:recording-fixture';
    localStorage.setItem(key, JSON.stringify(source)); localStorage.setItem('table-manager-state-v1:last-account', key);
    localStorage.setItem('table-manager-state-v1:auth:recording-fixture', JSON.stringify({ expiresAt: '2099-12-31T23:59:59.000Z' }));
    window.location.hash = ''; document.body.innerHTML = '<div id="root"></div>';
    boundary.fetch.mockResolvedValue(new Response(null, { status: 404 })); vi.stubGlobal('fetch', boundary.fetch);
    vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    await act(async () => { await import('../components/FloorView'); await import('../main'); });
    await vi.waitFor(() => expect(boundary.props).toBeDefined());
  });
  afterAll(() => { act(() => boundary.root?.unmount()); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); window.location.hash = ''; document.body.innerHTML = ''; });

  it('keeps time and buy-in promises pending without adding money, time or historical rows locally', async () => {
    const before = props().state; let release: ((value: Outcome) => void) | undefined;
    boundary.time.mockResolvedValue(accepted('time-original')); boundary.buyIn.mockResolvedValue(accepted('buy-in-original'));
    boundary.wait.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    let pending: ReturnType<FloorProps['addPlayerTime']>;
    await act(async () => { pending = props().addPlayerTime(before.playerSessions[0], 30.5); });
    expect(boundary.time).toHaveBeenCalledExactlyOnceWith({ playerSessionId: 'session-one', minutes: 30.5 });
    expect(boundary.wait).toHaveBeenLastCalledWith('time-original'); expect(props().state).toBe(before);
    if (!release) throw new Error('Expected pending time confirmation.');
    await act(async () => { release?.({ ...confirmed, confirmed: false, serverCommitted: false, conflict: true }); await pending; });
    expect(await pending!).toMatchObject({ ok: false, conflict: true }); expect(props().state).toBe(before);
    let buyIn: ReturnType<FloorProps['addBuyIn']>;
    await act(async () => { buyIn = props().addBuyIn(before.playerSessions[0], 75.25, 'Retained note'); });
    expect(boundary.buyIn).toHaveBeenCalledExactlyOnceWith({ playerSessionId: 'session-one', amount: 75.25, note: 'Retained note' });
    expect(boundary.wait).toHaveBeenLastCalledWith('buy-in-original'); expect(props().state).toBe(before);
    await act(async () => { release?.({ ...confirmed, confirmed: false, serverCommitted: false, cancelled: true }); await buyIn; });
    expect(await buyIn!).toMatchObject({ ok: false }); expect(props().state.playerLedger).toHaveLength(1);
    expect(boundary.fetch.mock.calls.some((call) => call[1]?.method === 'POST')).toBe(false);
  });

  it('uses the live route even when the last rendered capability says legacy, and rejects offline admission without a snapshot fallback', async () => {
    boundary.renderedRouted = false; boundary.currentRouted = true;
    await act(async () => { boundary.project?.({ ...props().state }); });
    const before = props().state;
    boundary.time.mockRejectedValueOnce(new Error('Online confirmation required. No purchase was accepted.'));
    let result: unknown;
    await act(async () => { result = await props().addPlayerTime(before.playerSessions[0], 15); });
    expect(result).toMatchObject({ ok: false, status: 'preflight-rejected' }); expect(props().state).toBe(before);
    expect(boundary.fetch.mock.calls.some((call) => call[1]?.method === 'POST')).toBe(false);
  });

  it('accepts only the projected authoritative buy-in and reports committed management state while publication remains delayed', async () => {
    const before = props().state; const retained = before.playerLedger[0];
    const entry = { id: 'server-buy-in', profileId: 'profile-one', playerName: 'Synthetic one', tableId: 'table-one', gameId: 'game-one',
      amount: 75.25, note: 'Authoritative note', timestamp: '2026-11-04T12:01:00.000Z' };
    boundary.buyIn.mockImplementationOnce(async () => {
      boundary.project?.({ ...before, buyIns: [entry, ...before.buyIns], playerLedger: [{ ...entry, id: 'server-ledger', type: 'Buy-In' }, ...before.playerLedger] });
      return { ...accepted('confirmed-buy-in'), confirmed: true, serverCommitted: true };
    });
    let result: unknown;
    await act(async () => { result = await props().addBuyIn(before.playerSessions[0], 75.25, 'Authoritative note'); });
    expect(result).toEqual({ ok: true, status: 'authoritative-saved', cloud: 'server-pending', isCurrent: expect.any(Function) });
    expect(props().state.buyIns[0]).toEqual(entry); expect(props().state.playerLedger[1]).toBe(retained);
    expect(props().state.playerLedger[0].id).toBe('server-ledger');
    expect(boundary.fetch.mock.calls.some((call) => call[1]?.method === 'POST')).toBe(false);
  });

  it('does not clear a newer action error when an older recording confirms later', async () => {
    const before = props().state; let release: ((value: Outcome) => void) | undefined;
    boundary.time.mockResolvedValueOnce(accepted('older-time'));
    boundary.wait.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    let pending: ReturnType<FloorProps['addPlayerTime']>;
    await act(async () => { pending = props().addPlayerTime(before.playerSessions[0], 15); });
    boundary.buyIn.mockRejectedValueOnce(new Error('Newer action needs operator review.'));
    await act(async () => { await props().addBuyIn(before.playerSessions[0], 25, 'Newer action'); });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Newer action needs operator review.');
    if (!release) throw new Error('Expected the older recording to remain pending.');
    await act(async () => { release?.(confirmed); await pending; });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Newer action needs operator review.');
  });

  it('retains the original seat form while pending and does not close a newly opened picker after late confirmation', async () => {
    const before = props().state; let release: ((value: Outcome) => void) | undefined;
    boundary.seat.mockResolvedValue(accepted('seat-original'));
    boundary.wait.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    await act(async () => { props().openSeatPicker(before.sessions[0], 2); await import('../components/SeatPickerDialog'); });
    const candidate = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.seat-picker-card')).find((button) => button.textContent?.includes('Synthetic two'));
    expect(candidate()).toBeDefined();
    await act(async () => { candidate()?.click(); });
    expect(boundary.seat).toHaveBeenCalledExactlyOnceWith({ profileId: 'profile-two', tableId: 'table-one', requestedSeatNumber: 2 });
    expect(props().state).toBe(before); expect(candidate()?.disabled).toBe(true);
    expect(document.querySelector('.seat-picker-modal')?.textContent).toContain('Seating pending; server confirmation required');
    await act(async () => { props().openSeatPicker(before.sessions[0], 3); });
    if (!release) throw new Error('Expected pending seat confirmation.');
    await act(async () => { release?.(confirmed); });
    await vi.waitFor(() => expect(props().seatPicker?.seatNumber).toBe(3));
    expect(document.querySelector('.seat-picker-modal')).not.toBeNull();
    expect(props().state.playerSessions).toHaveLength(1);
    expect(boundary.fetch.mock.calls.some((call) => call[1]?.method === 'POST')).toBe(false);
  });

  it('fences account loss at the final Root promise boundary before any form can accept success', async () => {
    const before = props().state; boundary.staleAfterAction = true;
    boundary.time.mockResolvedValueOnce({ ...accepted('late-account-time'), confirmed: true, serverCommitted: true });
    let result: unknown;
    try {
      await act(async () => { result = await props().addPlayerTime(before.playerSessions[0], 15); });
      expect(result).toMatchObject({ ok: false, status: 'save-failed', error: 'The original account is no longer active. Its pending work remains protected.' });
      expect(props().state).toBe(before);
    } finally { boundary.currentSession = true; boundary.staleAfterAction = false; }
  });

  it.each(['moved', 'closed'] as const)('rejects a buy-in from the painted %s predecessor before submitting to newer canonical context', async (change) => {
    const before = props().state, original = before.playerSessions[0], captured = props().addBuyIn;
    const nextSession = change === 'closed' ? { ...original, leftAt: '2026-11-04T12:02:00.000Z' } : { ...original, tableId: 'table-two' };
    const next = { ...before, playerSessions: before.playerSessions.map((row) => row.id === original.id ? nextSession : row),
      sessions: change === 'moved' ? [...before.sessions, { ...before.sessions[0], id: 'table-two', label: 'Other table' }] : before.sessions };
    const calls = boundary.buyIn.mock.calls.length;
    boundary.buyIn.mockResolvedValue({ ...accepted('should-not-submit'), confirmed: true, serverCommitted: true });
    try {
      await act(async () => boundary.project?.(next));
      let result: unknown; await act(async () => { result = await captured(original, 25, 'Original painted session'); });
      expect(result).toMatchObject({ ok: false, status: 'preflight-rejected', error: 'Room values changed; review the current player and price.' });
      expect(boundary.buyIn.mock.calls).toHaveLength(calls); expect(props().state).toBe(next);
      expect(boundary.fetch.mock.calls.some((call) => call[1]?.method === 'POST')).toBe(false);
    } finally { await act(async () => boundary.project?.(before)); }
  });

  it('rejects the painted time price after canonical repricing before the old callback starts', async () => {
    const before = props().state, original = before.playerSessions[0], captured = props().addPlayerTime;
    const next = { ...before, settings: { ...before.settings, defaultHourlyFee: before.settings.defaultHourlyFee + 12 } };
    const calls = boundary.time.mock.calls.length;
    boundary.time.mockResolvedValue({ ...accepted('should-not-reprice'), confirmed: true, serverCommitted: true });
    try {
      await act(async () => boundary.project?.(next));
      let result: unknown; await act(async () => { result = await captured(original, 30); });
      expect(result).toMatchObject({ ok: false, status: 'preflight-rejected', error: 'Room values changed; review the current player and price.' });
      expect(boundary.time.mock.calls).toHaveLength(calls); expect(props().state).toBe(next);
    } finally { await act(async () => boundary.project?.(before)); }
  });

  it('retains the explicit closed-session buy-in behavior when the rendered and canonical bindings agree', async () => {
    const before = props().state, closed = { ...before.playerSessions[0], leftAt: '2026-11-04T12:03:00.000Z' };
    const next = { ...before, playerSessions: before.playerSessions.map((row) => row.id === closed.id ? closed : row) };
    const calls = boundary.buyIn.mock.calls.length;
    boundary.buyIn.mockResolvedValue({ ...accepted('observed-closed'), confirmed: true, serverCommitted: true });
    try {
      await act(async () => boundary.project?.(next));
      let result: unknown; await act(async () => { result = await props().addBuyIn(closed, 25, 'Explicitly observed closed'); });
      expect(result).toMatchObject({ ok: true, status: 'authoritative-saved' });
      expect(boundary.buyIn.mock.calls).toHaveLength(calls + 1);
      expect(boundary.buyIn).toHaveBeenLastCalledWith({ playerSessionId: closed.id, amount: 25, note: 'Explicitly observed closed' });
      expect(boundary.fetch.mock.calls.some((call) => call[1]?.method === 'POST')).toBe(false);
    } finally { await act(async () => boundary.project?.(before)); }
  });

  it('rejects an obsolete caller before a disabled command can fall back to a legacy financial save', async () => {
    const before = props().state, renderedRouted = boundary.renderedRouted, currentRouted = boundary.currentRouted;
    boundary.renderedRouted = false; boundary.currentRouted = false;
    await act(async () => boundary.project?.({ ...before }));
    const selected = props().state, captured = props().addBuyIn, calls = boundary.buyIn.mock.calls.length;
    boundary.bindingCurrent = false;
    try {
      let result: unknown; await act(async () => { result = await captured(selected.playerSessions[0], 25, 'Obsolete caller'); });
      expect(result).toMatchObject({ ok: false, status: 'preflight-rejected', error: 'The original account is no longer active. Its pending work remains protected.' });
      expect(props().state).toBe(selected); expect(boundary.buyIn.mock.calls).toHaveLength(calls);
      expect(boundary.fetch.mock.calls.some((call) => call[1]?.method === 'POST')).toBe(false);
    } finally {
      boundary.bindingCurrent = true; boundary.renderedRouted = renderedRouted; boundary.currentRouted = currentRouted;
      await act(async () => boundary.project?.(before));
    }
  });

  it('rejects an older picker game without replacing the requested time or submitting a different seat command', async () => {
    const before = props().state;
    await act(async () => { props().openSeatPicker(before.sessions[0], 2); await import('../components/SeatPickerDialog'); });
    const time = Array.from(document.querySelectorAll('label')).find((label) => label.textContent?.trim() === 'Time bought')?.querySelector('input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!time || !setter) throw new Error('Expected purchased-time draft.');
    await act(async () => { setter.call(time, '30'); time.dispatchEvent(new Event('input', { bubbles: true })); });
    const picker = boundary.pickerProps; if (!picker) throw new Error('Expected the actual rendered picker callback.');
    const selectedTable = picker.tables.find((table) => table.id === picker.seatPicker.sessionId); if (!selectedTable) throw new Error('Expected the original picker table.');
    const next = { ...before, games: [...before.games, { ...before.games[0], id: 'other-game', name: 'Other game' }],
      sessions: before.sessions.map((row) => row.id === selectedTable.id ? { ...row, gameId: 'other-game' } : row) };
    const calls = boundary.seat.mock.calls.length;
    boundary.seat.mockResolvedValue({ ...accepted('should-not-seat-another-game'), confirmed: true, serverCommitted: true });
    try {
      await act(async () => boundary.project?.(next));
      let result: unknown;
      await act(async () => { result = await picker.seatProfileAtTable(selectedTable, picker.seatPicker.seatNumber, before.profiles[1], 30); });
      expect(result).toMatchObject({ ok: false, status: 'preflight-rejected', error: 'Room values changed; review the current player and price.' });
      expect(boundary.seat.mock.calls).toHaveLength(calls); expect(time.value).toBe('30'); expect(props().state).toBe(next);
    } finally {
      await act(async () => { document.querySelector<HTMLButtonElement>('[title="Close player picker"]')?.click(); boundary.project?.(before); });
    }
  });

  it('queries the actual picker by excluding active seated IDs and normalized aliases, retaining departed players, and sorting arrivals before names', async () => {
    const before = props().state; const state = { ...before, profiles: [
      queryProfile(before, 'zulu-waiting', 'Zulu Waiting'), queryProfile(before, 'seated-id', 'Seated Identity'),
      queryProfile(before, 'zulu-arrived', 'Zulu Arrived'), queryProfile(before, 'alias', '  Legacy Alias  '),
      queryProfile(before, 'alpha-arrived', 'Alpha Arrived'), queryProfile(before, 'returned', 'Returned Player')],
      interests: [{ id: 'zulu-interest', profileId: 'zulu-arrived', gameId: 'game-one', playerName: 'Zulu Arrived', status: 'Arrived' as const,
        timestamp: '2026-11-04T12:00:00Z', interestedAt: '2026-11-04T12:00:00Z', notes: '' },
      { id: 'alpha-interest', profileId: 'alpha-arrived', gameId: 'game-one', playerName: 'Alpha Arrived', status: 'Arrived' as const,
        timestamp: '2026-11-04T12:00:00Z', interestedAt: '2026-11-04T12:00:00Z', notes: '' }],
      playerSessions: [{ ...before.playerSessions[0], id: 'id-seat', profileId: 'seated-id', playerName: 'Different seat label' },
        { ...before.playerSessions[0], id: 'legacy-seat', profileId: undefined, playerName: 'legacy alias', seatNumber: 3 },
        { ...before.playerSessions[0], id: 'departed-seat', profileId: 'returned', playerName: 'Returned Player', leftAt: '2026-11-04T12:10:00Z' }] };
    try {
      await openQueryPicker(state); expect(candidateNames()).toEqual(['Alpha Arrived', 'Zulu Arrived', 'Returned Player', 'Zulu Waiting']);
      expect(pickerCandidates()[0].textContent).toContain('Checked in - Arrived');
      expect(pickerCandidates().at(-1)?.textContent).toContain('Not checked in - will check in now');
      expect(props().state).toBe(state);
    } finally { await restoreQueryRoom(before); }
  });

  it('matches all case-insensitive query words across name, phone, notes, stakes and preferred game without business writes', async () => {
    const before = props().state; const target = { ...queryProfile(before, 'query-target', 'Query Target', 'omaha'), phone: '312-555-0199',
      notes: 'Quiet corner', preferredStakes: '$2/$5' };
    const state = { ...before, profiles: [target, queryProfile(before, 'unrelated', 'Unrelated Player')], interests: [], playerSessions: [],
      games: [...before.games, { ...before.games[0], id: 'omaha', name: 'Omaha Split' }] };
    const submissions = [boundary.seat.mock.calls.length, boundary.time.mock.calls.length, boundary.buyIn.mock.calls.length];
    try {
      await openQueryPicker(state); await searchPicker('  QUERY 0199 quiet $2/$5 OMAHA  '); expect(candidateNames()).toEqual(['Query Target']);
      await searchPicker('query 0199 quiet $2/$5 missing-word'); expect(candidateNames()).toEqual([]);
      await searchPicker('  '); expect(candidateNames()).toEqual(['Query Target', 'Unrelated Player']);
      expect(props().state).toBe(state); expect([boundary.seat.mock.calls.length, boundary.time.mock.calls.length, boundary.buyIn.mock.calls.length]).toEqual(submissions);
      expect(boundary.fetch.mock.calls.some((call) => call[1]?.method === 'POST')).toBe(false);
    } finally { await restoreQueryRoom(before); }
  });

  it('shows active-interest game context before preferred game and preserves the table fallback for an unknown active game', async () => {
    const before = props().state; const state = { ...before, profiles: [queryProfile(before, 'active', 'Active Player'),
      queryProfile(before, 'preferred', 'Preferred Player', 'omaha'), queryProfile(before, 'unknown', 'Unknown Active Player', 'omaha')],
      playerSessions: [], games: [...before.games, { ...before.games[0], id: 'omaha', name: 'Omaha Split' }],
      interests: [{ id: 'active-interest', profileId: 'active', gameId: 'omaha', playerName: 'Active Player', status: 'Interested' as const,
        timestamp: '2026-11-04T12:00:00Z', interestedAt: '2026-11-04T12:00:00Z', notes: '' },
      { id: 'unknown-interest', profileId: 'unknown', gameId: 'unknown-game', playerName: 'Unknown Active Player', status: 'Confirmed Coming' as const,
        timestamp: '2026-11-04T12:00:00Z', interestedAt: '2026-11-04T12:00:00Z', notes: '' }] };
    try {
      await openQueryPicker(state);
      expect(pickerCandidates().map((button) => [button.querySelector('strong')?.textContent, button.querySelector('span')?.textContent]))
        .toEqual([['Active Player', 'Omaha Split'], ['Preferred Player', 'Omaha Split'], ['Unknown Active Player', 'Synthetic game']]);
      expect(props().state).toBe(state);
    } finally { await restoreQueryRoom(before); }
  });

  it('recognizes a trimmed exact typed profile even when its seated identity excludes it from candidate results', async () => {
    const before = props().state; const profile = queryProfile(before, 'exact-seated', 'Exact Player');
    const state = { ...before, profiles: [profile], interests: [], playerSessions: [{ ...before.playerSessions[0], profileId: profile.id, playerName: profile.name }] };
    try {
      await openQueryPicker(state); await searchPicker('  eXaCt pLaYeR  ');
      expect(candidateNames()).toEqual([]); expect(document.querySelector('.seat-picker-list')?.textContent).toContain('Load existing profile and seat');
      expect(document.querySelector('.seat-picker-list')?.textContent).not.toContain('Create profile automatically and seat'); expect(props().state).toBe(state);
    } finally { await restoreQueryRoom(before); }
  });

  it.each(['missing', 'Closed', 'Failed to Start'] as const)('hides the actual picker when its selected table becomes %s without a business write', async (kind) => {
    const before = props().state; const posts = boundary.fetch.mock.calls.filter((call) => call[1]?.method === 'POST').length;
    const calls = [boundary.seat.mock.calls.length, boundary.time.mock.calls.length, boundary.buyIn.mock.calls.length];
    try {
      await openQueryPicker(before); expect(document.querySelector('.seat-picker-modal')).not.toBeNull();
      const state = { ...before, sessions: kind === 'missing' ? [] : before.sessions.map((row) => row.id === before.sessions[0].id ? { ...row, status: kind } : row) };
      await act(async () => boundary.project?.(state)); expect(document.querySelector('.seat-picker-modal')).toBeNull();
      expect(props().state).toBe(state); expect([boundary.seat.mock.calls.length, boundary.time.mock.calls.length, boundary.buyIn.mock.calls.length]).toEqual(calls);
      expect(boundary.fetch.mock.calls.filter((call) => call[1]?.method === 'POST')).toHaveLength(posts);
    } finally {
      await act(async () => boundary.project?.(before));
      await act(async () => document.querySelector<HTMLButtonElement>('[title="Close player picker"]')?.click());
    }
  });

  it.each([
    { mode: 'Time' as const, flag: false, game: true, time: true },
    { mode: 'Drop' as const, flag: true, game: true, time: true },
    { mode: 'Drop' as const, flag: false, game: true, time: false },
    { mode: undefined, flag: undefined, game: false, time: false }
  ])('preserves actual picker game and time context for mode=$mode flag=$flag game=$game', async ({ mode, flag, game, time }) => {
    const before = props().state; const table = { ...before.sessions[0], collectionMode: mode, timeFeeBased: flag,
      gameId: game ? 'context-game' : 'missing-context-game' };
    const state = { ...before, sessions: [table], games: game ? [...before.games, { ...before.games[0], id: 'context-game', name: 'Context game' }] : before.games };
    try {
      await openQueryPicker(state);
      expect(document.querySelector('.seat-picker-head')?.textContent).toContain(`${table.label} - ${game ? 'Context game' : 'Table'}`);
      expect(Array.from(document.querySelectorAll('.seat-picker-controls label')).some((label) => label.textContent?.includes('Time bought'))).toBe(time);
      expect(props().state).toBe(state);
    } finally { await restoreQueryRoom(before); }
  });

  it('opens protected recovery directly from the actual immersive table route', async () => {
    boundary.buyIn.mockResolvedValueOnce({ ...accepted('current-context-before-navigation'), confirmed: true, serverCommitted: true });
    await act(async () => {
      expect(await props().addBuyIn(props().state.playerSessions[0], 1, 'Current context verified')).toMatchObject({ ok: true });
    });
    await act(async () => { props().openTableView(props().state.sessions[0].id); await import('../components/TableView'); await import('../components/ManagementPendingWork'); });
    const status = document.querySelector('.table-view-topbar .orbit-sync-state');
    expect(status?.textContent).toContain('Room updates confirmed');
    const review = status?.querySelector<HTMLButtonElement>('button'); expect(review?.textContent).toBe('Review');
    await act(async () => review?.click());
    expect(document.querySelector('.pending-work-dialog')?.textContent).toContain('Pending work');
    const close = Array.from(document.querySelectorAll<HTMLButtonElement>('.pending-work-dialog button')).find((button) => button.textContent === 'Close');
    await act(async () => close?.click());
    expect(document.querySelector('.pending-work-dialog')).toBeNull();
    expect(document.querySelector('.table-view-shell')).not.toBeNull();
  });
});
