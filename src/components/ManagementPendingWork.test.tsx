/** @vitest-environment jsdom */
import React, { act, useLayoutEffect, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { seedState } from '../domain/state';
import type { DurableManagementCommand } from '../app/persistence/commands/journal';
import ManagementPendingWork from './ManagementPendingWork';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const before = '2026-11-03T12:00:00.000Z'; const after = '2026-11-03T12:01:00.000Z';
const operation: DurableManagementCommand = { schemaVersion: 1, state: 'retry', createdAt: before, attempts: 1, nextAttemptAt: 0, dependencies: [],
  command: { protocol: 'management-commands-v1', accountKey: 'synthetic-venue', operationId: 'arrival:retained', type: 'waitlist.arrive', interestId: 'interest-one',
    precondition: { status: 'Interested', gameId: 'game-one', timestamp: before } },
  projection: { operationId: 'arrival:retained', interestId: 'interest-one', order: 1, before: { status: 'Interested', timestamp: before },
    delta: { type: 'waitlist.arrive', interestId: 'interest-one', gameId: 'game-one', status: 'Arrived', arrivedAt: after, timestamp: after, manualEdits: { status: after } } } };
const profileOperation: DurableManagementCommand = { schemaVersion: 1, state: 'retry', createdAt: before, attempts: 1, nextAttemptAt: 0, dependencies: [],
  command: { protocol: 'management-commands-v1', accountKey: 'synthetic-venue', operationId: 'profile:retained', type: 'profile.checkIn', profileId: 'profile-one',
    precondition: { activeSessionId: null, activeInterest: null } },
  projection: { type: 'profile.checkIn', profileId: 'profile-one', operationId: 'profile:retained', order: 2 } };
const seatOperation: DurableManagementCommand = { schemaVersion: 1, state: 'retry', createdAt: before, attempts: 1, nextAttemptAt: 0, dependencies: [],
  command: { protocol: 'management-commands-v1', accountKey: 'synthetic-venue', operationId: 'seat:retained', type: 'player.seat', source: 'profile-seat-picker',
    tableId: 'table-one', profileId: 'profile-one', requestedSeatNumber: 2, initialTimeMinutes: 30.5, initialBuyIn: 0.005,
    precondition: { tableGameId: 'game-one', hadActiveInterest: false, interest: null, initialTimePrice: { timeCollection: true, hourlyFee: 12 } } },
  projection: { type: 'player.seat', operationId: 'seat:retained', profileId: 'profile-one', tableId: 'table-one', order: 3 } };
const timeOperation: DurableManagementCommand = { schemaVersion: 1, state: 'retry', createdAt: before, attempts: 1, nextAttemptAt: 0, dependencies: [],
  command: { protocol: 'management-commands-v1', accountKey: 'synthetic-venue', operationId: 'time:retained', type: 'session.time.purchase', playerSessionId: 'session-one', minutes: 0.5,
    precondition: { session: { profileId: 'profile-one', tableId: 'table-one', gameId: 'game-one', seatedAt: before },
      timer: { timePurchasedMinutes: 60, timeRemainingMinutes: 60, lastTimeTickAt: before, timeFeeEnabled: false }, price: { hourlyFee: 12, timeCollection: true } } },
  projection: { type: 'session.time.purchase', operationId: 'time:retained', playerSessionId: 'session-one', order: 4 } };
const buyOperation: DurableManagementCommand = { schemaVersion: 1, state: 'retry', createdAt: before, attempts: 1, nextAttemptAt: 0, dependencies: [],
  command: { protocol: 'management-commands-v1', accountKey: 'synthetic-venue', operationId: 'buy:retained', type: 'session.buyIn', playerSessionId: 'session-one', amount: 0.005,
    note: ' retained explicit note ', precondition: { session: { profileId: 'profile-one', tableId: 'table-one', gameId: 'game-one', seatedAt: before } } },
  projection: { type: 'session.buyIn', operationId: 'buy:retained', playerSessionId: 'session-one', order: 5 } };
const recordingCases = [
  { operation: seatOperation, heading: 'Seating · Synthetic Profile', pending: 'Seating pending; server confirmation required', cancel: 'Cancel pending seating' },
  { operation: timeOperation, heading: 'Time purchase · Current Session Player', pending: 'Time purchase pending; server confirmation required', cancel: 'Cancel pending time purchase' },
  { operation: buyOperation, heading: 'Buy-in · Current Session Player', pending: 'Buy-in pending; server confirmation required', cancel: 'Cancel pending buy-in' }
];
const moveOperation: DurableManagementCommand = { schemaVersion: 1, state: 'retry', createdAt: before, attempts: 1, nextAttemptAt: 0, dependencies: [],
  command: { protocol: 'management-commands-v1', accountKey: 'synthetic-venue', operationId: 'move:retained', type: 'session.move', playerSessionId: 'session-one',
    targetTableId: 'table-two', preferredSourceSeat: 2, precondition: {
      session: { profileId: 'profile-one', tableId: 'table-one', gameId: 'game-one', seatedAt: before, seatNumber: 1 },
      sourceTable: { gameId: 'game-one', status: 'Running', maxSeats: 8, allocationCapacity: 8 }, targetTable: { gameId: 'game-two', status: 'Forming', maxSeats: 6, allocationCapacity: 6 } } },
  projection: { type: 'session.move', operationId: 'move:retained', playerSessionId: 'session-one', order: 6 } };
const correctionOperation: DurableManagementCommand = { schemaVersion: 1, state: 'retry', createdAt: before, attempts: 1, nextAttemptAt: 0, dependencies: [],
  command: { protocol: 'management-commands-v1', accountKey: 'synthetic-venue', operationId: 'correction:retained', type: 'session.seat.correct', playerSessionId: 'session-one',
    seatNumber: 3, precondition: { session: { profileId: 'profile-one', tableId: 'table-one', gameId: 'game-one', seatedAt: before, seatNumber: 1 },
      table: { gameId: 'game-one', status: 'Running', maxSeats: 8, allocationCapacity: 8 } } },
  projection: { type: 'session.seat.correct', operationId: 'correction:retained', playerSessionId: 'session-one', order: 7 } };
const movementCases = [
  { operation: moveOperation, heading: 'Move · Current Session Player', pending: 'Move pending; server confirmation required', cancel: 'Cancel pending move', target: 'to table table-two (table-two) · preferred seat 2' },
  { operation: correctionOperation, heading: 'Seat correction · Current Session Player', pending: 'Seat correction pending; server confirmation required', cancel: 'Cancel pending seat correction', target: 'requested seat 3' }
];
type PendingSession = NonNullable<ReturnType<ComponentProps<typeof ManagementPendingWork>['getSession']>>;
type PendingController = NonNullable<ReturnType<PendingSession['getController']>>;
const createController = (operations: () => Promise<DurableManagementCommand[]>): PendingController => ({ journal: { operations },
  lookup: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined), pause: vi.fn(), resume: vi.fn(async () => undefined),
  resumeAfterSignIn: vi.fn(async () => undefined), refreshPublication: vi.fn(async () => undefined),
  retryConflict: vi.fn(async () => ({ queued: true as const, provisional: true as const, operationId: 'replacement' })),
  retryProfileCheckIn: vi.fn(async () => ({ queued: true as const, provisional: false as const, operationId: 'profile-replacement', confirmed: false, serverCommitted: false, noop: false })),
  exportProtected: vi.fn(async () => 'encrypted'), importProtected: vi.fn(async () => ({ imported: 0, alreadyPresent: 0 })) });
const profileState = () => { const state = structuredClone(seedState); state.interests = []; state.playerLedger = [];
  state.profiles = [{ id: 'profile-one', name: 'Synthetic Profile', phone: '', birthday: '', membershipStartDate: '', membershipExpirationDate: '',
    totalTimePlayedHours: 0, lastSessionTimePlayedHours: 0, commonlyPlaysWithProfileIds: [], preferredGameId: 'game-one', preferredGameIds: ['game-one'],
    gamePlayCounts: {}, mostPlayedGameId: '', preferredStakes: '', typicalBuyInMin: 0, typicalBuyInMax: 0, willingnessToMove: true,
    typicalAvailability: '', usualCompanions: [], preferredTags: [], notes: '' }]; return state; };
const recordingState = () => { const state = profileState(); state.buyIns = []; state.timeFeeLogs = []; state.tableEvents = [];
  state.sessions = [{ id: 'table-one', label: 'Current Table', gameId: 'game-one', status: 'Running', maxSeats: 8, seatsFilled: 1, tags: [], startedAt: before, collectionMode: 'Time' }];
  state.playerSessions = [{ id: 'session-one', profileId: 'profile-one', playerName: 'Current Session Player', gameId: 'game-one', tableId: 'table-one', seatNumber: 1,
    seatedAt: before, timePurchasedMinutes: 60, timeRemainingMinutes: 60, lastTimeTickAt: before, timeFeeEnabled: false }]; return state; };
const button = (text: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')).find(item => item.textContent === text);
const deferred = <T,>() => { let resolve: (value: T) => void = () => undefined; const promise = new Promise<T>((finish) => { resolve = finish; }); return { promise, resolve }; };

describe('protected pending-work controls', () => {
  it('announces loading until the current journal proves an empty result', async () => {
    const pending = deferred<DurableManagementCommand[]>(); const controller = createController(() => pending.promise); const state = profileState();
    const container = document.body.appendChild(document.createElement('div')); const root = createRoot(container);
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={() => ({ getController: () => controller, getCanonicalState: () => state })} state={state} onClose={vi.fn()} />));
      expect(document.querySelector('[role=dialog]')?.textContent).not.toContain('No unresolved');
      expect(document.querySelector('[role=dialog]')?.textContent).toContain('Loading protected pending work');
      await act(async () => pending.resolve([])); expect(document.querySelector('[role=dialog]')?.textContent).toContain('No unresolved');
    } finally { pending.resolve([]); act(() => root.unmount()); container.remove(); }
  });

  it('retains read failure guidance without claiming an empty protected queue', async () => {
    const controller = createController(async () => { throw new Error('Synthetic protected read failure.'); }); const state = profileState();
    const container = document.body.appendChild(document.createElement('div')); const root = createRoot(container);
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={() => ({ getController: () => controller, getCanonicalState: () => state })} state={state} onClose={vi.fn()} />));
      expect(document.querySelector('[role=dialog]')?.textContent).toContain('Protected pending work is unavailable');
      expect(document.querySelector('[role=dialog]')?.textContent).not.toContain('No unresolved');
    } finally { act(() => root.unmount()); container.remove(); }
  });

  it('never replaces a newer current read with an older empty result from the same controller', async () => {
    vi.useFakeTimers(); const olderRead = deferred<DurableManagementCommand[]>(); let reads = 0;
    const controller = createController(() => ++reads === 2 ? olderRead.promise : Promise.resolve([profileOperation])); const state = profileState();
    const container = document.body.appendChild(document.createElement('div')); const root = createRoot(container);
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={() => ({ getController: () => controller, getCanonicalState: () => state })} state={state} onClose={vi.fn()} />));
      await act(async () => button('Check receipt')?.click());
      await act(async () => vi.advanceTimersByTimeAsync(2000)); expect(reads).toBe(3);
      await act(async () => olderRead.resolve([]));
      expect(document.querySelectorAll('.pending-work-dialog li')).toHaveLength(1);
      expect(document.querySelector('.pending-work-dialog')?.textContent).not.toContain('No unresolved');
    } finally { olderRead.resolve([]); act(() => root.unmount()); container.remove(); vi.useRealTimers(); }
  });

  it('hides the prior controller rows on the first replacement render and ignores its late action completion', async () => {
    const oldAction = deferred<void>(); const nextRead = deferred<DurableManagementCommand[]>();
    const a = createController(async () => [profileOperation]); const b = createController(() => nextRead.promise);
    vi.mocked(a.lookup).mockImplementation(() => oldAction.promise);
    const state = profileState(); let selected = a; const snapshots: Array<{ rows: number; text: string }> = [];
    const getSession = () => ({ getController: () => selected, getCanonicalState: () => state });
    function Harness({ controller }: { controller: PendingController }) {
      selected = controller;
      useLayoutEffect(() => { snapshots.push({ rows: document.querySelectorAll('.pending-work-dialog li').length, text: document.querySelector('.pending-work-dialog')?.textContent || '' }); });
      return <ManagementPendingWork getSession={getSession} state={state} onClose={vi.fn()} />;
    }
    const container = document.body.appendChild(document.createElement('div')); const root = createRoot(container);
    try {
      await act(async () => root.render(<Harness controller={a} />)); expect(document.querySelectorAll('.pending-work-dialog li')).toHaveLength(1);
      await act(async () => button('Check receipt')?.click()); snapshots.length = 0;
      await act(async () => root.render(<Harness controller={b} />));
      expect(snapshots[0].rows).toBe(0); expect(snapshots[0].text).not.toContain('No unresolved');
      expect(button('Resume')?.disabled).toBe(false);
      await act(async () => { nextRead.resolve([]); oldAction.resolve(); });
      expect(document.querySelector('.pending-work-dialog')?.textContent).toContain('No unresolved');
      expect(document.querySelector('.pending-work-dialog')?.textContent).not.toContain('Original server receipt checked');
      expect(b.lookup).not.toHaveBeenCalled();
    } finally { oldAction.resolve(); nextRead.resolve([]); act(() => root.unmount()); container.remove(); }
  });

  it('does not download or clear a replacement context after an old protected export resolves', async () => {
    vi.useFakeTimers(); const exported = deferred<string>(); const a = createController(async () => [operation]); const b = createController(async () => []);
    vi.mocked(a.exportProtected).mockImplementation(() => exported.promise);
    const createURL = vi.fn(() => 'blob:synthetic'); const revokeURL = vi.fn();
    const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL'), revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createURL }); Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined); let selected = a; const state = profileState();
    const getSession = () => ({ getController: () => selected, getCanonicalState: () => state });
    const container = document.body.appendChild(document.createElement('div')); const root = createRoot(container);
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={getSession} state={state} onClose={vi.fn()} />));
      const input = document.querySelector<HTMLInputElement>('input[type=password]'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (!input || !setter) throw new Error('Expected protected recovery passphrase.');
      await act(async () => { setter.call(input, 'synthetic recovery phrase'); input.dispatchEvent(new Event('input', { bubbles: true })); });
      await act(async () => button('Export protected work')?.click()); selected = b;
      await act(async () => root.render(<ManagementPendingWork getSession={getSession} state={state} onClose={vi.fn()} />));
      await act(async () => exported.resolve('encrypted original context'));
      expect(createURL).not.toHaveBeenCalled(); expect(click).not.toHaveBeenCalled();
      expect(document.querySelector('.pending-work-dialog')?.textContent).not.toContain('Encrypted recovery file prepared');
      const currentInput = document.querySelector<HTMLInputElement>('input[type=password]'); if (!currentInput) throw new Error('Expected current recovery input.');
      expect(currentInput.value).toBe('');
      await act(async () => { setter.call(currentInput, 'current synthetic recovery phrase'); currentInput.dispatchEvent(new Event('input', { bubbles: true })); });
      await act(async () => button('Export protected work')?.click());
      expect(b.exportProtected).toHaveBeenCalledWith('current synthetic recovery phrase'); expect(createURL).toHaveBeenCalledOnce(); expect(click).toHaveBeenCalledOnce();
      expect(currentInput.value).toBe(''); expect(document.querySelector('.pending-work-dialog')?.textContent).toContain('Encrypted recovery file prepared');
    } finally {
      exported.resolve('encrypted'); await act(async () => { await vi.advanceTimersByTimeAsync(1000); root.unmount(); }); container.remove(); click.mockRestore(); vi.useRealTimers();
      if (createDescriptor) Object.defineProperty(URL, 'createObjectURL', createDescriptor); else Reflect.deleteProperty(URL, 'createObjectURL');
      if (revokeDescriptor) Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor); else Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  it('retains the operation identity for receipt checks and cancellation without showing a local retry as committed', async () => {
    const container = document.createElement('div'); document.body.appendChild(container); const root = createRoot(container);
    const lookup = vi.fn(async () => undefined); const cancel = vi.fn(async () => undefined);
    const controller = { ...createController(async () => [operation]), lookup, cancel };
    const state = structuredClone(seedState);
    const props: ComponentProps<typeof ManagementPendingWork> = { getSession: () => ({ getController: () => controller, getCanonicalState: () => state }), state, onClose: vi.fn() };
    try {
      await act(async () => root.render(<ManagementPendingWork {...props} />));
      expect(document.querySelector('[role=dialog]')?.textContent).toContain('Pending server confirmation');
      expect(document.querySelector('[role=dialog]')?.textContent).not.toContain('Server committed; room recovery pending');
      await act(async () => button('Check receipt')?.click()); expect(lookup).toHaveBeenCalledWith('arrival:retained');
      await act(async () => button('Cancel pending arrival')?.click()); expect(cancel).toHaveBeenCalledWith('arrival:retained');
      expect(button('Retry against current room')).toBeUndefined();
      expect(button('Export protected work')?.disabled).toBe(true);
    } finally { act(() => root.unmount()); container.remove(); }
  });

  it('labels retained profile intent as pending and changes to committed only after checking its original receipt', async () => {
    const container = document.createElement('div'); document.body.appendChild(container); const root = createRoot(container);
    const state = profileState(); let rows = [profileOperation]; const controller = createController(async () => rows);
    vi.mocked(controller.lookup).mockImplementation(async () => { rows = [{ ...profileOperation, state: 'acknowledged',
      acknowledgement: { ok: true, protocol: 'management-commands-v1', accountKey: 'synthetic-venue', operationId: 'profile:retained',
        status: 'committed', revision: 2, duplicate: true, noop: true } }]; });
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={() => ({ getController: () => controller, getCanonicalState: () => state })} state={state} onClose={vi.fn()} />));
      expect(document.querySelector('[role=dialog]')?.textContent).toContain('Synthetic Profile');
      expect(document.querySelector('[role=dialog]')?.textContent).toContain('Check-in pending; server confirmation required');
      expect(document.querySelector('[role=dialog]')?.textContent).not.toContain('Server committed; room recovery pending');
      await act(async () => button('Cancel pending check-in')?.click());
      expect(controller.cancel).toHaveBeenCalledWith('profile:retained');
      expect(button('Cancel pending arrival')).toBeUndefined();
      await act(async () => button('Check receipt')?.click());
      expect(controller.lookup).toHaveBeenCalledWith('profile:retained');
      expect(document.querySelector('[role=dialog]')?.textContent).toContain('Server committed; room recovery pending');
      expect(state.interests).toEqual([]); expect(state.playerLedger).toEqual([]);
    } finally { act(() => root.unmount()); container.remove(); }
  });

  it('retries profile intent from the current canonical state instead of its visible or captured precondition', async () => {
    const container = document.createElement('div'); document.body.appendChild(container); const root = createRoot(container);
    const visible = profileState(); let canonical = profileState();
    const controller = createController(async () => [{ ...profileOperation, state: 'conflict' }]);
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={() => ({ getController: () => controller, getCanonicalState: () => canonical })} state={visible} onClose={vi.fn()} />));
      canonical = { ...canonical, interests: [{ id: 'current-interest', profileId: 'profile-one', playerName: 'Synthetic Profile', gameId: 'current-game',
        status: 'Confirmed Coming', timestamp: after, interestedAt: before, notes: 'Canonical retained metadata' }] };
      await act(async () => button('Retry check-in against current room')?.click());
      expect(controller.retryProfileCheckIn).toHaveBeenCalledWith('profile:retained', { activeSessionId: null,
        activeInterest: { id: 'current-interest', gameId: 'current-game', status: 'Confirmed Coming', timestamp: after } });
      expect(controller.retryConflict).not.toHaveBeenCalled();
      expect(document.querySelector('[role=dialog]')?.textContent).toContain('Server confirmation is pending');
      expect(visible.interests).toEqual([]); expect(visible.playerLedger).toEqual([]);
    } finally { act(() => root.unmount()); container.remove(); }
  });

  it('retains profile review controls when fresh online admission rejects retry', async () => {
    const container = document.createElement('div'); document.body.appendChild(container); const root = createRoot(container);
    const state = profileState(); const controller = createController(async () => [{ ...profileOperation, state: 'conflict' }]);
    vi.mocked(controller.retryProfileCheckIn).mockRejectedValueOnce(new Error('Fresh online confirmation is required before check-in.'));
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={() => ({ getController: () => controller, getCanonicalState: () => state })} state={state} onClose={vi.fn()} />));
      await act(async () => button('Retry check-in against current room')?.click());
      expect(document.querySelector('[role=dialog]')?.textContent).toContain('Fresh online confirmation is required');
      expect(document.querySelector('[role=dialog] li')?.textContent).toContain('Synthetic Profile');
      expect(document.querySelector('[role=dialog]')?.textContent).not.toContain('Server committed; room recovery pending');
      expect(state.interests).toEqual([]); expect(state.playerLedger).toEqual([]);
    } finally { act(() => root.unmount()); container.remove(); }
  });

  it('preserves operator pause and uses resume without asking for a new sign-in', async () => {
    const container = document.createElement('div'); document.body.appendChild(container); const root = createRoot(container);
    const state = profileState(); const controller = createController(async () => [operation, profileOperation]);
    const status: ComponentProps<typeof ManagementPendingWork>['status'] = { ready: false, pendingCount: 2, queueBytes: 1024, capacityWarning: false,
      oldestPendingAgeMs: 1000, authRequired: false, paused: true, pausedReason: 'operator', conflicts: [], operations: [], publicationDelayed: false,
      publicationStatus: 'unknown', revision: 1 };
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={() => ({ getController: () => controller, getCanonicalState: () => state })} state={state} status={status} onClose={vi.fn()} />));
      await act(async () => button('Pause sending')?.click()); expect(controller.pause).toHaveBeenCalledOnce();
      await act(async () => button('Resume')?.click()); expect(controller.resume).toHaveBeenCalledOnce();
      expect(controller.resumeAfterSignIn).not.toHaveBeenCalled();
      expect(button('Export protected work')?.disabled).toBe(true);
    } finally { act(() => root.unmount()); container.remove(); }
  });

  it('offers recovery guidance and disables sending controls when the original protected journal is unavailable', async () => {
    const container = document.createElement('div'); document.body.appendChild(container); const root = createRoot(container);
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={() => undefined} state={structuredClone(seedState)} onClose={vi.fn()} />));
      expect(document.querySelector('[role=dialog]')?.textContent).toContain('Restore the original venue and account');
      expect(Array.from(document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')).find((button) => button.textContent === 'Resume')?.disabled).toBe(true);
    } finally { act(() => root.unmount()); container.remove(); }
  });
  it('keeps the arrival retry control and its exact entity precondition separate from profile retry', async () => {
    const container = document.createElement('div'); document.body.appendChild(container); const root = createRoot(container);
    const state = profileState(); state.interests = [{ id: 'interest-one', playerName: 'Synthetic Arrival', gameId: 'game-one', status: 'Interested',
      timestamp: before, interestedAt: before, notes: '' }];
    const controller = createController(async () => [{ ...operation, state: 'conflict' }]);
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={() => ({ getController: () => controller, getCanonicalState: () => state })} state={state} onClose={vi.fn()} />));
      await act(async () => button('Retry against current room')?.click());
      expect(controller.retryConflict).toHaveBeenCalledWith('arrival:retained', { precondition: {
        status: 'Interested', gameId: 'game-one', profileId: undefined, timestamp: before },
      before: { status: 'Interested', timestamp: before, arrivedAt: undefined, manualStatus: undefined } });
      expect(controller.retryProfileCheckIn).not.toHaveBeenCalled();
      expect(button('Cancel pending arrival')).toBeDefined();
    } finally { act(() => root.unmount()); container.remove(); }
  });

  it.each(recordingCases)('retains the original $operation.command.type identity and quantity through receipt/cancellation without a financial effect', async ({ operation: original, heading, pending, cancel }) => {
    const container = document.createElement('div'); document.body.appendChild(container); const root = createRoot(container);
    const state = recordingState(), snapshot = structuredClone(state); let rows = [structuredClone(original)];
    const controller = createController(async () => rows);
    vi.mocked(controller.lookup).mockImplementation(async () => { rows = [{ ...rows[0], state: 'acknowledged', privacyReceipt: { operationId: original.command.operationId, revision: 2 } }]; });
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={() => ({ getController: () => controller, getCanonicalState: () => state })} state={state} onClose={vi.fn()} />));
      const panel = document.querySelector('[role=dialog]');
      expect(panel?.textContent).toContain(heading); expect(panel?.textContent).toContain(pending);
      expect(panel?.textContent).toContain('Current Table (table-one)'); expect(panel?.textContent).toContain('profile profile-one');
      expect(panel?.textContent).toContain(original.command.type === 'player.seat' ? 'requested seat 2' : 'session session-one');
      if (original.command.type === 'session.buyIn' || original.command.type === 'player.seat') expect(panel?.textContent).toContain('buy-in 0.005');
      expect(panel?.textContent).not.toContain('Server committed; room recovery pending');
      expect(Array.from(panel?.querySelectorAll('button') || []).some(item => /retry|reprice/i.test(item.textContent || ''))).toBe(false);
      await act(async () => button('Check receipt')?.click()); expect(controller.lookup).toHaveBeenCalledWith(original.command.operationId);
      expect(panel?.textContent).toContain('Server committed; room recovery pending');
      await act(async () => button(cancel)?.click()); expect(controller.cancel).toHaveBeenCalledWith(original.command.operationId);
      expect(rows[0].command).toEqual(original.command); expect(rows[0].projection).toEqual(original.projection);
      expect(controller.retryConflict).not.toHaveBeenCalled(); expect(controller.retryProfileCheckIn).not.toHaveBeenCalled();
      expect(state).toEqual(snapshot);
    } finally { act(() => root.unmount()); container.remove(); }
  });

  it.each(movementCases)('keeps the original $operation.command.type target through receipt and cancellation without changing seats', async ({ operation: original, heading, pending, cancel, target }) => {
    const container = document.body.appendChild(document.createElement('div')); const root = createRoot(container);
    const state = recordingState(), snapshot = structuredClone(state); let rows = [structuredClone(original)];
    const controller = createController(async () => rows);
    vi.mocked(controller.lookup).mockImplementation(async () => { rows = [{ ...rows[0], state: 'acknowledged', privacyReceipt: { operationId: original.command.operationId, revision: 2 } }]; });
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={() => ({ getController: () => controller, getCanonicalState: () => state })} state={state} onClose={vi.fn()} />));
      const panel = document.querySelector('[role=dialog]');
      expect(panel?.textContent).toContain(heading); expect(panel?.textContent).toContain(pending); expect(panel?.textContent).toContain(target);
      expect(panel?.textContent).toContain('session session-one'); expect(panel?.textContent).toContain('Current Table (table-one)');
      expect(Array.from(panel?.querySelectorAll('button') || []).some(item => /retry|reprice/i.test(item.textContent || ''))).toBe(false);
      await act(async () => button('Check receipt')?.click()); expect(controller.lookup).toHaveBeenCalledExactlyOnceWith(original.command.operationId);
      expect(panel?.textContent).toContain('Server committed; room recovery pending');
      await act(async () => button(cancel)?.click()); expect(controller.cancel).toHaveBeenCalledExactlyOnceWith(original.command.operationId);
      expect(rows[0].command).toEqual(original.command); expect(rows[0].projection).toEqual(original.projection); expect(state).toEqual(snapshot);
      expect(controller.retryConflict).not.toHaveBeenCalled(); expect(controller.retryProfileCheckIn).not.toHaveBeenCalled();
    } finally { act(() => root.unmount()); container.remove(); }
  });

  it('retains movement conflicts for explicit source/target review without replay or changing the room', async () => {
    const container = document.body.appendChild(document.createElement('div')); const root = createRoot(container);
    const state = recordingState(), snapshot = structuredClone(state);
    const rows = movementCases.map(({ operation }) => ({ ...operation, state: 'conflict' as const }));
    const controller = createController(async () => rows);
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={() => ({ getController: () => controller, getCanonicalState: () => state })} state={state} onClose={vi.fn()} />));
      const items = Array.from(document.querySelectorAll('[role=dialog] li')); expect(items).toHaveLength(2);
      for (const [index, item] of items.entries()) {
        expect(item.textContent).toContain(movementCases[index].heading); expect(item.textContent).toContain(movementCases[index].target);
        expect(item.textContent).toContain('Needs review'); expect(item.textContent).toContain('current source table, target table and seat');
        expect(Array.from(item.querySelectorAll('button')).map(item => item.textContent)).toEqual(['Check receipt', movementCases[index].cancel]);
      }
      expect(state).toEqual(snapshot); expect(controller.retryConflict).not.toHaveBeenCalled(); expect(controller.retryProfileCheckIn).not.toHaveBeenCalled();
    } finally { act(() => root.unmount()); container.remove(); }
  });

  it('keeps original movement IDs and choices available when current rows have disappeared', async () => {
    const container = document.body.appendChild(document.createElement('div')); const root = createRoot(container);
    const state = recordingState(); state.sessions = []; state.playerSessions = [];
    const controller = createController(async () => movementCases.map(({ operation }) => ({ ...operation, state: 'conflict' })));
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={() => ({ getController: () => controller, getCanonicalState: () => state })} state={state} onClose={vi.fn()} />));
      const content = document.querySelector('[role=dialog]')?.textContent;
      expect(content).toContain('Move · Player session session-one'); expect(content).toContain('Seat correction · Player session session-one');
      expect(content).toContain('from table table-one (table-one)'); expect(content).toContain('to table table-two (table-two)');
      expect(content).toContain('preferred seat 2'); expect(content).toContain('requested seat 3');
    } finally { act(() => root.unmount()); container.remove(); }
  });

  it('shows all three financial conflicts with manual-review guidance and no retry/reprice or compensating action', async () => {
    const container = document.createElement('div'); document.body.appendChild(container); const root = createRoot(container);
    const state = recordingState(), snapshot = structuredClone(state);
    const rows = recordingCases.map(({ operation }) => ({ ...operation, state: 'conflict' as const, error: 'COMMAND_ENTITY_CONFLICT' }));
    const controller = createController(async () => rows);
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={() => ({ getController: () => controller, getCanonicalState: () => state })} state={state} onClose={vi.fn()} />));
      const items = Array.from(document.querySelectorAll('[role=dialog] li')); expect(items).toHaveLength(3);
      for (const [index, item] of items.entries()) {
        expect(item.textContent).toContain(recordingCases[index].heading); expect(item.textContent).toContain('Needs review');
        expect(item.textContent).toContain('Check the original receipt or request cancellation first');
        expect(item.textContent).toContain('manually review the current form, session and price');
        expect(item.textContent).toContain('Cancellation does not reverse a committed record');
        expect(Array.from(item.querySelectorAll('button')).map(button => button.textContent)).toEqual(['Check receipt', recordingCases[index].cancel]);
      }
      expect(controller.retryConflict).not.toHaveBeenCalled(); expect(controller.retryProfileCheckIn).not.toHaveBeenCalled(); expect(state).toEqual(snapshot);
    } finally { act(() => root.unmount()); container.remove(); }
  });

  it('keeps original target IDs available for review when current profiles, sessions and tables have disappeared', async () => {
    const container = document.createElement('div'); document.body.appendChild(container); const root = createRoot(container);
    const state = recordingState(); state.profiles = []; state.sessions = []; state.playerSessions = [];
    const controller = createController(async () => recordingCases.map(({ operation }) => ({ ...operation, state: 'conflict' })));
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={() => ({ getController: () => controller, getCanonicalState: () => state })} state={state} onClose={vi.fn()} />));
      const content = document.querySelector('[role=dialog]')?.textContent;
      expect(content).toContain('Seating · Profile profile-one'); expect(content).toContain('Time purchase · Player session session-one');
      expect(content).toContain('Buy-in · Player session session-one'); expect(content).toContain('table table-one (table-one)');
      expect(button('Cancel pending seating')).toBeDefined(); expect(button('Cancel pending time purchase')).toBeDefined(); expect(button('Cancel pending buy-in')).toBeDefined();
      expect(button('Retry against current room')).toBeUndefined();
    } finally { act(() => root.unmount()); container.remove(); }
  });

  it('keeps protected import/export and passphrase gating for retained financial envelopes without rebuilding or sending them', async () => {
    const container = document.createElement('div'); document.body.appendChild(container); const root = createRoot(container);
    const state = recordingState(), snapshot = structuredClone(state), rows = recordingCases.map(({ operation }) => ({ ...operation, state: 'verify-import' as const }));
    const controller = createController(async () => rows);
    vi.mocked(controller.exportProtected).mockRejectedValueOnce(new Error('Protected export unavailable; retain the original data.'));
    try {
      await act(async () => root.render(<ManagementPendingWork getSession={() => ({ getController: () => controller, getCanonicalState: () => state })} state={state} onClose={vi.fn()} />));
      expect(button('Export protected work')?.disabled).toBe(true);
      const passphrase = document.querySelector<HTMLInputElement>('input[type=password]'), input = document.querySelector<HTMLInputElement>('input[type=file]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (!passphrase || !input || !setter) throw new Error('Protected recovery inputs are required.');
      await act(async () => { setter.call(passphrase, 'separate recovery phrase'); passphrase.dispatchEvent(new Event('input', { bubbles: true })); });
      expect(button('Export protected work')?.disabled).toBe(false); expect(input.disabled).toBe(false);
      await act(async () => button('Export protected work')?.click()); expect(controller.exportProtected).toHaveBeenCalledWith('separate recovery phrase');
      expect(document.querySelector('[role=dialog]')?.textContent).toContain('Protected export unavailable');
      const file = new File(['encrypted original financial envelopes'], 'pending.json', { type: 'application/json' });
      Object.defineProperty(file, 'text', { value: async () => 'encrypted original financial envelopes' }); Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
      expect(controller.importProtected).toHaveBeenCalledWith('encrypted original financial envelopes', 'separate recovery phrase');
      expect(button('Export protected work')?.disabled).toBe(true); expect(document.querySelector('[role=dialog]')?.textContent).toContain('Receipts will be verified before replay');
      expect(rows.map(row => row.command)).toEqual(recordingCases.map(({ operation }) => operation.command));
      expect(controller.lookup).not.toHaveBeenCalled(); expect(controller.cancel).not.toHaveBeenCalled();
      expect(controller.retryConflict).not.toHaveBeenCalled(); expect(controller.retryProfileCheckIn).not.toHaveBeenCalled(); expect(state).toEqual(snapshot);
    } finally { act(() => root.unmount()); container.remove(); }
  });
});
