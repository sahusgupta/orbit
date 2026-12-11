/**
 * @vitest-environment jsdom
 */
import React, { act, type ComponentProps, type ComponentType, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { seedState } from '../domain/state';
import type { AppState, PersistedStateRecord, PlayerProfile } from '../domain/types';
import { createHash, webcrypto } from 'node:crypto';
type PickerProps = ComponentProps<typeof import('../components/SeatPickerDialog').default>;

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const harness = vi.hoisted(() => ({
  appComponent: undefined as unknown,
  cloudError: false,
  cloudResult: null as unknown,
  commandMode: false,
  commandReady: false,
  commandAdmissionReady: false,
  commandAdmissionPending: false,
  commandCurrent: true,
  commandProjection: vi.fn<(state: AppState) => void>(),
  commandViewMode: 'active' as 'active' | 'loading',
  commandAcceptCheckpoint: vi.fn(async (_state: AppState, _revision?: number) => undefined),
  desktopLoadCalls: 0,
  desktopLoadMarkers: [] as string[],
  desktopLoadResult: null as unknown,
  desktopPollError: false,
  desktopPollResult: null as unknown,
  desktopSaveError: false,
  desktopSaveResult: undefined as { ok: boolean; conflict?: boolean; pending?: boolean; error?: string } | undefined,
  saveStatusCallback: undefined as ((status: { accountKey: string; sourceHash: string; ok: boolean; pending: boolean; revision: number; publication: { status: string } }) => void) | undefined,
  desktopSaveStates: [] as AppState[],
  fetchCalls: [] as string[],
  floorProps: undefined as unknown,
  pickerProps: undefined as PickerProps | undefined,
  latestState: undefined as unknown,
  loadCloudCalls: [] as string[],
  loadForAccountCalls: [] as unknown[],
  loadForAccountTimes: [] as number[],
  prepareCallback: undefined as ((requestId: string) => void) | undefined,
  prepareCleanup: vi.fn(),
  preserveCalls: [] as Array<{ requestId: string; state: AppState }>,
  root: undefined as { unmount: () => void } | undefined,
  saveCloudStates: [] as AppState[],
  shellProps: undefined as unknown,
  stateSetter: undefined as unknown,
  subscriptionCallback: undefined as (() => void) | undefined,
  syncCalls: [] as AppState[],
  syncQueue: [] as Array<{ error?: boolean; state?: AppState }>,
  unsubscribe: vi.fn()
}));

const isAppState = (value: unknown): value is AppState =>
  typeof value === 'object' && value !== null && Array.isArray(Reflect.get(value, 'profiles')) && Array.isArray(Reflect.get(value, 'tournaments'));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState<S>(initialState: S | (() => S)): [S, Dispatch<SetStateAction<S>>] {
      const result = actual.useState(initialState);
      if (isAppState(result[0])) {
        harness.latestState = result[0];
        harness.stateSetter = result[1];
      }
      return result;
    }
  };

});

vi.mock('react-dom/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom/client')>();
  return {
    ...actual,
    createRoot(container: Element | DocumentFragment) {
      const root = actual.createRoot(container);
      const render = root.render.bind(root);
      root.render = (children: ReactNode) => {
        const pending: unknown[] = [children];
        while (pending.length) {
          const child = pending.pop();
          if (typeof child !== 'object' || child === null) continue;
          if ('type' in child && typeof child.type === 'function' && child.type.name === 'App') {
            harness.appComponent = child.type;
            break;
          }
          if ('props' in child && typeof child.props === 'object' && child.props !== null && 'children' in child.props) {
            const nested: unknown = child.props.children;
            pending.push(...(Array.isArray(nested) ? nested : [nested]));
          }
        }
        render(children);
      };
      harness.root = root;
      return root;
    }
  };
});

vi.mock('../components/AppShell', () => ({
  default: (props: { children?: ReactNode }) => {
    harness.shellProps = props;
    return props.children ?? null;
  }
}));
vi.mock('../components/FloorView', () => ({
  default: (props: { seatPickerModal?: ReactNode }) => {
    harness.floorProps = props;
    return props.seatPickerModal ?? null;
  }
}));
vi.mock('../components/SeatPickerDialog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../components/SeatPickerDialog')>();
  return { ...actual, default: (props: PickerProps) => { harness.pickerProps = props; return <actual.default {...props} />; } };
});
vi.mock('../application/management/sync/useManagementCommands', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../application/management/sync/useManagementCommands')>();
  return { ...actual, useManagementCommands: (options: Parameters<typeof actual.useManagementCommands>[0]) => {
    const result = actual.useManagementCommands(options);
    if (!harness.commandMode) return result;
    harness.commandProjection.mockImplementation(options.onState);
    const session = {
      getView: () => ({ mode: harness.commandViewMode }),
      acceptCheckpoint: harness.commandAcceptCheckpoint,
      snapshotFinished: async (pending: boolean) => { harness.commandViewMode = pending ? 'loading' : 'active'; },
      getCanonicalState: options.getState,
      getPreservationContext: () => ({ expectedRevision: 1 }),
      beforePreserve: async () => undefined,
      canConfirmStartupState: () => harness.commandCurrent && harness.commandAdmissionReady
        && !harness.commandAdmissionPending && !options.snapshotPending()
    };
    return { ...result, enabled: true, mode: harness.commandViewMode, getSession: () => session,
      label: 'Room updates confirmed', status: { ready: harness.commandReady, pendingCount: 0, queueBytes: 0,
        capacityWarning: false, oldestPendingAgeMs: 0, authRequired: false, conflicts: [], operations: [],
        publicationDelayed: false, publicationStatus: 'published', revision: 2 },
      getSnapshotContext: () => ({ expectedRevision: 1 }) };
  } };
});
vi.mock('./firebaseConfig', () => ({ rendererFirebaseSyncEnabled: true }));
vi.mock('./firebaseClubSync', () => ({
  loadClubStateFromFirebase: vi.fn(async (accountKey: string) => {
    harness.loadCloudCalls.push(accountKey);
    if (harness.cloudError) throw new Error('isolated cloud offline');
    return harness.cloudResult;
  }),
  saveClubStateToFirebase: vi.fn(async (state: AppState) => {
    harness.saveCloudStates.push(state);
  }),
  signInOrCreateFirebaseEmailAccount: vi.fn(async () => undefined),
  signOutOfFirebase: vi.fn(async () => undefined),
  subscribeToPlayerRequestUpdates: vi.fn((_accountKey: string, callback: () => void) => {
    harness.subscriptionCallback = callback;
    return harness.unsubscribe;
  }),
  syncPlayerUpdatesToClubState: vi.fn(async (state: AppState) => {
    harness.syncCalls.push(state);
    const result = harness.syncQueue.shift();
    if (result?.error) throw new Error('isolated reconciliation failure');
    return result?.state ?? state;
  })
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const now = '2026-08-08T22:00:00.000Z';
const access = {
  authorized: true,
  authorizationCode: 'REF-018-DESKTOP-AUTH',
  expiresAt: '2099-12-31T23:59:59.000Z',
  activatedAt: '2026-08-08T12:00:00.000Z',
  licenseId: 'REF-018-DESKTOP'
};
const accountKey = 'ref-018-desktop';
const accountStorageKey = `table-manager-state-v1:${accountKey}`;

const profile = (id: string, name: string, overrides: Partial<PlayerProfile> = {}): PlayerProfile => ({
  id, name, phone: '', birthday: '', membershipStartDate: '', membershipExpirationDate: '', totalTimePlayedHours: 0,
  lastSessionTimePlayedHours: 0, commonlyPlaysWithProfileIds: [], preferredGameId: 'game-desktop', preferredGameIds: ['game-desktop'],
  gamePlayCounts: {}, mostPlayedGameId: 'game-desktop', preferredStakes: '', typicalBuyInMin: 100, typicalBuyInMax: 300,
  willingnessToMove: true, typicalAvailability: '', usualCompanions: [], preferredTags: [], notes: '', ...overrides
});

const buildState = (marker: string): AppState => ({
  ...structuredClone(seedState),
  games: [{ id: 'game-desktop', name: marker, maxSeats: 8, minInRoomForLikely: 2, minFlexibleForLikely: 3, minTotalForViable: 6 }],
  profiles: [profile('profile-shared', `${marker} Player`)],
  interests: [{ id: 'interest-delete', profileId: 'profile-shared', playerName: `${marker} Player`, gameId: 'game-desktop', status: 'Arrived', timestamp: now, interestedAt: now, arrivedAt: now, notes: marker }],
  tournaments: [],
  revenueTransactions: [],
  usageEvents: [],
  settings: { ...structuredClone(seedState.settings), pilotAccess: access, accountLogin: { username: 'desktop@example.test', passwordSalt: 'salt', passwordHash: 'hash', createdAt: now } }
});

const record = (marker: string, savedAt: string): PersistedStateRecord => ({ schemaVersion: 4, savedAt, state: buildState(marker) });

const getState = () => {
  if (!isAppState(harness.latestState)) throw new Error('Expected application state');
  return harness.latestState;
};

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const advance = async (milliseconds: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
  await flush();
};

const setLocalState = (state: AppState, authenticated = true) => {
  localStorage.clear();
  localStorage.setItem(accountStorageKey, JSON.stringify(state));
  localStorage.setItem('table-manager-state-v1:last-account', accountStorageKey);
  if (authenticated) {
    localStorage.setItem(`table-manager-state-v1:auth:${accountKey}`, JSON.stringify({ expiresAt: access.expiresAt }));
  }
};

const remount = async (localState: AppState, authenticated = true) => {
  if (harness.root) act(() => harness.root?.unmount());
  setLocalState(localState, authenticated);
  document.body.innerHTML = '<div id="root"></div>';
  const component = harness.appComponent;
  if (typeof component !== 'function') throw new Error('Expected captured App component');
  await act(async () => {
    createRoot(document.querySelector('#root')!).render(
      <React.StrictMode>{React.createElement(component as ComponentType)}</React.StrictMode>
    );
  });
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  await advance(1);
  await flush();
};

const invokeFloor = async (name: string, ...args: unknown[]) => {
  if (typeof harness.floorProps !== 'object' || harness.floorProps === null) throw new Error('Expected Floor props');
  const callback: unknown = Reflect.get(harness.floorProps, name);
  if (typeof callback !== 'function') throw new Error(`Expected ${name}`);
  let result: unknown;
  await act(async () => {
    result = await Reflect.apply(callback, undefined, args);
    if (name === 'openSeatPicker') await import('../components/SeatPickerDialog');
  });
  return result;
};

describe('management desktop authoritative API persistence orchestration', () => {
  beforeAll(async () => {
    await import('../components/SeatPickerDialog');
    vi.useFakeTimers();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    vi.setSystemTime(new Date(now));
    window.location.hash = '#floor';
    setLocalState(buildState('initial-local'));
    harness.desktopLoadResult = record('desktop-older', '2026-08-08T20:00:00.000Z');
    harness.desktopPollResult = harness.desktopLoadResult;
    harness.cloudResult = record('cloud-newer', '2026-08-08T21:00:00.000Z');
    Reflect.set(window, 'tableManagerDesktop', {
      getBackendStatus: vi.fn(async () => ({ mode: 'local' })),
      loadState: vi.fn(async () => {
        harness.desktopLoadCalls += 1;
        const state = typeof harness.desktopLoadResult === 'object' && harness.desktopLoadResult !== null
          ? Reflect.get(harness.desktopLoadResult, 'state')
          : undefined;
        const games = typeof state === 'object' && state !== null ? Reflect.get(state, 'games') : undefined;
        harness.desktopLoadMarkers.push(Array.isArray(games) ? String(Reflect.get(games[0], 'name')) : 'missing');
        return harness.desktopLoadResult;
      }),
      loadStateForAccount: vi.fn(async (pilotAccess: unknown) => {
        harness.loadForAccountCalls.push(pilotAccess);
        harness.loadForAccountTimes.push(Date.now());
        if (harness.desktopPollError) throw new Error('isolated desktop API offline');
        return harness.desktopPollResult;
      }),
      onPrepareForUpdate: vi.fn((callback: (requestId: string) => void) => {
        harness.prepareCallback = callback;
        return harness.prepareCleanup;
      }),
      onManagementSaveStatus: vi.fn((callback) => { harness.saveStatusCallback = callback; return () => undefined; }),
      openWindow: vi.fn(async () => undefined),
      preserveStateForUpdate: vi.fn(async (requestId: string, state: AppState) => {
        harness.preserveCalls.push({ requestId, state });
        return { ok: true };
      }),
      recordClientError: vi.fn(async () => ({ ok: true })),
      recordClientEvent: vi.fn(async () => ({ ok: true })),
      saveState: vi.fn(async (state: AppState) => {
        harness.desktopSaveStates.push(state);
        if (harness.desktopSaveError) throw new Error('isolated desktop save failure');
        return { ...(harness.desktopSaveResult ?? { ok: true }), path: 'fixture' };
      }),
      sendTextMessages: vi.fn(async () => ({ ok: true })),
      submitAnalyticalReport: vi.fn(async () => ({ ok: true })),
      validatePilotAccess: vi.fn(async () => ({ ok: true, managed: true, active: true, license: { expiresAt: access.expiresAt, licenseId: access.licenseId } }))
    });
    vi.stubGlobal('confirm', vi.fn(() => true));
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      harness.fetchCalls.push(String(input));
      return new Response(null, { status: 404 });
    }));
    document.body.innerHTML = '<div id="root"></div>';
    await act(async () => {
      await import('../main');
    });
    await flush();
  });

  afterAll(() => {
    if (harness.root) act(() => harness.root?.unmount());
    Reflect.deleteProperty(window, 'tableManagerDesktop');
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
    window.location.hash = '';
    document.body.innerHTML = '';
  });

  it('pins API/cache startup, server save, authoritative polling, preservation, notifications, and cleanup', async () => {
    expect(getState().games[0].name).toBe('desktop-older');
    expect(harness.loadCloudCalls).toEqual([]);

    harness.desktopLoadResult = record('desktop-newer', '2026-08-08T21:30:00.000Z');
    harness.desktopPollResult = harness.desktopLoadResult;
    harness.cloudResult = record('cloud-stale', '2026-08-08T21:00:00.000Z');
    const loadsBeforeStaleMount = harness.desktopLoadCalls;
    await remount(buildState('stale-local'), false);
    expect(harness.desktopLoadCalls).toBeGreaterThan(loadsBeforeStaleMount);
    expect(harness.desktopLoadMarkers.at(-1)).toBe('desktop-newer');
    expect(JSON.parse(localStorage.getItem(accountStorageKey) ?? '{}')).toMatchObject({ games: [{ name: 'desktop-newer' }] });
    expect(getState().games[0].name).toBe('desktop-newer');

    harness.desktopLoadResult = record('desktop-offline-cloud', '2026-08-08T21:45:00.000Z');
    harness.desktopPollResult = harness.desktopLoadResult;
    harness.cloudError = true;
    await remount(buildState('offline-cloud-local'), false);
    expect(getState().games[0].name).toBe('desktop-offline-cloud');
    harness.cloudError = false;
    harness.cloudResult = null;

    harness.desktopLoadResult = record('runtime-desktop', '2026-08-08T21:50:00.000Z');
    harness.desktopPollResult = harness.desktopLoadResult;
    await remount(buildState('runtime-local'));

    harness.desktopSaveStates.length = 0;
    harness.saveCloudStates.length = 0;
    harness.fetchCalls.length = 0;
    await invokeFloor('deleteInterest', 'interest-delete');
    const checkedOutInterests = getState().interests;
    expect(checkedOutInterests).toEqual([
      expect.objectContaining({ id: 'interest-delete', status: 'Removed', closedAt: expect.any(String) })
    ]);
    expect(JSON.parse(localStorage.getItem(accountStorageKey) ?? '{}')).toMatchObject({
      interests: [expect.objectContaining({
        id: 'interest-delete',
        status: 'Removed',
        closedAt: checkedOutInterests[0]?.closedAt,
        timestamp: checkedOutInterests[0]?.timestamp
      })]
    });
    expect(harness.desktopSaveStates.at(-1)?.interests).toEqual(checkedOutInterests);
    expect(harness.saveCloudStates).toEqual([]);
    expect(harness.fetchCalls).toEqual([]);

    const stateAtPrepare = getState();
    harness.prepareCallback?.('update-request');
    await flush();
    expect(harness.preserveCalls.at(-1)).toEqual({ requestId: 'update-request', state: stateAtPrepare });

    harness.desktopPollResult = {
      schemaVersion: 4,
      savedAt: '2026-08-08T22:00:03.000Z',
      state: {
        ...getState(),
        profiles: [
          { ...getState().profiles[0], name: 'Desktop Replacement' },
          profile('profile-desktop-new', 'Desktop New')
        ],
        interests: [{ id: 'interest-desktop-new', profileId: 'profile-desktop-new', playerName: 'Desktop New', gameId: 'game-desktop', status: 'Interested', timestamp: '2026-08-08T21:59:00.000Z', interestedAt: '2026-08-08T21:59:00.000Z', notes: '' }]
      }
    } satisfies PersistedStateRecord;
    await advance(3_000);
    expect(getState().profiles.map((candidate) => candidate.name)).toEqual(['Desktop Replacement', 'Desktop New']);
    expect(getState().interests.map((interest) => interest.id)).toEqual(['interest-desktop-new']);
    const persistedNotifications = JSON.parse(
      localStorage.getItem('table-manager-state-v1:staff-notifications') ?? '[]'
    ) as Array<Record<string, unknown>>;
    expect(persistedNotifications).toEqual([
      {
        id: 'seat-interest-desktop-new',
        kind: 'seat',
        createdAt: '2026-08-08T22:00:03.002Z',
        read: false
      }
    ]);
    expect(JSON.stringify(persistedNotifications)).not.toContain('Desktop New');

    const afterDesktopMerge = getState();
    const pollsBeforeFailure = harness.loadForAccountCalls.length;
    harness.desktopPollError = true;
    await advance(3_000);
    expect(harness.loadForAccountCalls).toHaveLength(pollsBeforeFailure + 1);
    expect(getState()).toBe(afterDesktopMerge);
    harness.desktopPollError = false;
    harness.desktopPollResult = { schemaVersion: 4, savedAt: now, state: afterDesktopMerge };

    const pollsBeforeRecovery = harness.loadForAccountCalls.length;
    // The mount helper already advanced one millisecond past the poll's timer slot.
    const failedPollAt = harness.loadForAccountTimes.at(-1);
    if (failedPollAt === undefined) throw new Error('Missing failed poll timestamp');
    const untilRetry = failedPollAt + 60_000 - Date.now();
    await advance(untilRetry - 1);
    expect(harness.loadForAccountCalls).toHaveLength(pollsBeforeRecovery);
    await advance(1);
    expect(harness.loadForAccountCalls).toHaveLength(pollsBeforeRecovery + 1);
    expect(getState()).toBe(afterDesktopMerge);
    expect(harness.syncCalls).toEqual([]);
    expect(harness.subscriptionCallback).toBeUndefined();

    const pollsBeforeCleanup = harness.loadForAccountCalls.length;
    const syncsBeforeCleanup = harness.syncCalls.length;
    const unsubscribeBeforeCleanup = harness.unsubscribe.mock.calls.length;
    const prepareCleanupBefore = harness.prepareCleanup.mock.calls.length;
    act(() => harness.root?.unmount());
    await advance(30_000);
    expect(harness.loadForAccountCalls).toHaveLength(pollsBeforeCleanup);
    expect(harness.syncCalls).toHaveLength(syncsBeforeCleanup);
    expect(harness.unsubscribe).toHaveBeenCalledTimes(unsubscribeBeforeCleanup);
    expect(harness.prepareCleanup).toHaveBeenCalledTimes(prepareCleanupBefore + 1);
  });
  it('propagates payload preflight rejection before the desktop bridge', async () => {
    const state = buildState('payload-characterization');
    state.sessions = [{ id: 'table-test', gameId: 'game-desktop', label: 'Table test', status: 'Running', seatsFilled: 1, maxSeats: 8, timeFeeBased: true, collectionMode: 'Time', tags: [], startedAt: now }];
    state.playerSessions = [{ id: 'player-test', playerName: state.profiles[0].name, profileId: state.profiles[0].id, gameId: 'game-desktop', tableId: 'table-test', seatNumber: 1, seatedAt: now, timePurchasedMinutes: 60, timeRemainingMinutes: 60, lastTimeTickAt: now, timeFeeEnabled: true }];
    state.profiles[0].notes = 'x'.repeat(1_999_900 - new TextEncoder().encode(JSON.stringify(state)).byteLength);
    harness.desktopLoadResult = null;
    harness.desktopPollResult = null;
    await remount(state);
    harness.desktopSaveStates.length = 0;
    const result = await invokeFloor('addPlayerTime', getState().playerSessions[0], 30);
    expect(result).toMatchObject({ ok: false, status: 'preflight-rejected' });
    expect(harness.desktopSaveStates).toHaveLength(0);
    expect(getState().playerSessions[0].timePurchasedMinutes).toBe(60);
    expect(Reflect.get(harness.shellProps as object, 'saveState')).toBe('error');
  });

  const tableState = (): AppState => ({
    ...buildState('mutation'),
    sessions: [{ id: 'table-test', gameId: 'game-desktop', label: 'Table test', status: 'Running', seatsFilled: 0, maxSeats: 8, timeFeeBased: true, collectionMode: 'Time', tags: [], startedAt: now }],
    playerSessions: []
  });
  const replaceState = async (state: AppState) => {
    const setter = harness.stateSetter;
    if (typeof setter !== 'function') throw new Error('Missing state setter');
    await act(async () => { Reflect.apply(setter, undefined, [state]); });
  };

  const shellSaveState = () => {
    if (typeof harness.shellProps !== 'object' || harness.shellProps === null) throw new Error('Expected current shell status.');
    return Reflect.get(harness.shellProps, 'saveState');
  };
  const startOfflineCommandRecovery = async (pending = false, cached = tableState()) => {
    harness.commandMode = true; harness.commandReady = false; harness.commandAdmissionReady = false;
    harness.commandAdmissionPending = false; harness.commandCurrent = true;
    harness.desktopLoadResult = { schemaVersion: 5, savedAt: now, state: cached, authoritative: false, pending, revision: 1 };
    harness.desktopPollError = true; harness.desktopPollResult = null;
    await remount(cached); expect(shellSaveState()).toBe('error');
  };
  const finishOfflineCommandRecovery = () => {
    harness.commandMode = false; harness.commandReady = false; harness.commandAdmissionReady = false;
    harness.commandAdmissionPending = false; harness.commandCurrent = true; harness.desktopPollError = false;
  };

  it('clears only the original offline-cache notice after current canonical command recovery, never from ACK or provisional state', async () => {
    try {
      await startOfflineCommandRecovery(); const cached = getState(); const saves = harness.desktopSaveStates.length;
      expect(document.body.textContent).toContain('Offline cache loaded; server reconciliation required');
      harness.commandAdmissionReady = true;
      await act(async () => harness.commandProjection({ ...cached, scriptTemplates: ['Provisional command overlay'] }));
      expect(shellSaveState()).toBe('error');
      const acknowledgement = harness.saveStatusCallback;
      if (!acknowledgement) throw new Error('Expected the desktop save-status subscription.');
      await act(async () => acknowledgement({ accountKey, sourceHash: '0'.repeat(64), ok: true, pending: false, revision: 2, publication: { status: 'published' } }));
      expect(shellSaveState()).toBe('error');
      harness.commandReady = true; harness.commandAdmissionPending = true;
      await replaceState({ ...getState() }); expect(shellSaveState()).toBe('error');
      harness.commandAdmissionPending = false; harness.commandCurrent = false;
      await replaceState({ ...getState() }); expect(shellSaveState()).toBe('error');
      harness.commandCurrent = true;
      await act(async () => harness.commandProjection(cached));
      expect(shellSaveState()).toBe('saved');
      expect(document.body.textContent).not.toContain('Offline cache loaded; server reconciliation required');
      expect(harness.desktopSaveStates).toHaveLength(saves);
    } finally { finishOfflineCommandRecovery(); }
  });

  it.each(['tenant', 'principal'] as const)('invalidates the startup notice across a %s generation change, even after returning to the old room', async (change) => {
    try {
      await startOfflineCommandRecovery(); const original = getState(); const login = original.settings.accountLogin;
      if (!login) throw new Error('Expected the synthetic principal.');
      const changed = change === 'tenant' ? { ...original, settings: { ...original.settings,
        pilotAccess: { ...access, licenseId: 'different-room' } } } : { ...original, settings: { ...original.settings,
          accountLogin: { ...login, username: 'different@example.test' } } };
      await replaceState(changed); await replaceState(original);
      harness.commandReady = true; harness.commandAdmissionReady = true;
      await replaceState({ ...original }); expect(shellSaveState()).toBe('error');
      expect(document.body.textContent).toContain('Offline cache loaded; server reconciliation required');
    } finally { finishOfflineCommandRecovery(); }
  });

  it('does not replace a newer preflight error with a startup recovery success', async () => {
    const cached = tableState(); cached.profiles[0].notes = 'x'.repeat(2_000_100);
    cached.playerSessions = [{ id: 'active-player', profileId: cached.profiles[0].id, playerName: cached.profiles[0].name,
      gameId: cached.games[0].id, tableId: cached.sessions[0].id, seatedAt: now, timePurchasedMinutes: 30,
      timeRemainingMinutes: 30, timeFeeEnabled: true, lastTimeTickAt: now }];
    try {
      await startOfflineCommandRecovery(false, cached);
      const saves = harness.desktopSaveStates.length;
      expect(await invokeFloor('addPlayerTime', getState().playerSessions[0], 30)).toMatchObject({ status: 'preflight-rejected' });
      expect(document.body.textContent).not.toContain('Offline cache loaded; server reconciliation required');
      harness.commandReady = true; harness.commandAdmissionReady = true;
      await replaceState({ ...getState() }); expect(shellSaveState()).toBe('error');
      expect(harness.desktopSaveStates).toHaveLength(saves);
    } finally { finishOfflineCommandRecovery(); }
  });

  it('retains a pending-snapshot startup error after unrelated command readiness', async () => {
    try {
      await startOfflineCommandRecovery(true);
      harness.commandReady = true; harness.commandAdmissionReady = true;
      await replaceState({ ...getState() }); expect(shellSaveState()).toBe('error');
      expect(document.body.textContent).toContain('Pending locally; server confirmation required');
    } finally {
      harness.desktopPollResult = { schemaVersion: 5, savedAt: now, state: getState(), authoritative: true, pending: false, revision: 2 };
      harness.desktopPollError = false;
      const persistence = await import('../app/persistence/managementPersistence');
      await advance(60_000);
      expect(persistence.getManagementDurablePendingAdmission(accountKey)).toEqual({ pending: false });
      finishOfflineCommandRecovery();
    }
  });
  const pad = (state: AppState, bytes: number) => {
    const next = structuredClone(state);
    next.profiles[0].notes = '';
    next.profiles[0].notes = 'x'.repeat(bytes - new TextEncoder().encode(JSON.stringify(next)).byteLength);
    return next;
  };
  const mountTable = async () => {
    harness.pickerProps = undefined;
    harness.desktopSaveResult = undefined;
    harness.desktopLoadResult = null;
    harness.desktopPollResult = null;
    await remount(tableState());
    harness.desktopSaveStates.length = 0;
    vi.spyOn(window, 'prompt').mockReturnValue('Synthetic correction');
  };

  it('seats below the limit through the real seat picker and saves the operational records', async () => {
    await mountTable();
    await replaceState(pad(getState(), 1_998_500));
    await invokeFloor('openSeatPicker', getState().sessions[0], 1);
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>('.seat-picker-card')).find(item => item.textContent?.includes('mutation Player'));
    expect(button).toBeTruthy();
    await act(async () => { button?.click(); });
    await flush();
    expect(document.querySelector('.seat-picker-modal')).toBeNull();
    const saved = harness.desktopSaveStates.at(-1)!;
    expect(saved.sessions[0].seatsFilled).toBe(1);
    expect(saved.playerSessions[0]).toMatchObject({ profileId: 'profile-shared', seatNumber: 1 });
    expect(saved.interests[0].status).toBe('Seated');
    expect(saved.playerLedger.some(item => item.type === 'Check-In')).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(saved)).byteLength).toBeLessThanOrEqual(2_000_000);
  });

  it.each(['profile', 'typed'])('keeps the %s seat picker open when seating crosses the limit', async (kind) => {
    await mountTable();
    await replaceState(pad(getState(), 1_999_900));
    await invokeFloor('openSeatPicker', getState().sessions[0], 1);
    if (kind === 'typed') {
      const input = document.querySelector<HTMLInputElement>('.seat-picker-modal input[placeholder]')!;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => { setter.call(input, 'Typed Synthetic'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    }
    const button = kind === 'profile'
      ? Array.from(document.querySelectorAll<HTMLButtonElement>('.seat-picker-card')).find(item => item.textContent?.includes('mutation Player'))
      : document.querySelector<HTMLButtonElement>('.seat-picker-modal button[type="submit"]');
    await act(async () => { button?.click(); });
    await flush();
    expect(harness.desktopSaveStates).toHaveLength(0);
    expect(getState().playerSessions).toHaveLength(0);
    expect(document.querySelector('.seat-picker-modal')).not.toBeNull();
    expect(document.querySelector('.seat-picker-error')?.textContent).toContain('2,000,000-byte');
  });

  it.each(['addPlayerTime', 'deductPlayerTime'])('rejects %s across the limit without saving or changing balances', async (action) => {
    await mountTable();
    await invokeFloor('seatInterestAtTable', getState().interests[0], 'table-test', 1);
    await invokeFloor('addPlayerTime', getState().playerSessions[0], 60);
    await replaceState(pad(getState(), 1_999_900));
    harness.desktopSaveStates.length = 0;
    const before = getState();
    const result = await invokeFloor(action, before.playerSessions[0], 30);
    expect(result).toMatchObject({ ok: false, status: 'preflight-rejected', error: expect.stringContaining('2,000,000-byte') });
    if (!result || typeof result !== 'object') throw new Error('Missing failure outcome');
    expect(Reflect.get(result, 'error')).toMatch(/2,00[0-9],[0-9]{3} bytes/);
    expect(getState()).toBe(before);
    expect(harness.desktopSaveStates).toHaveLength(0);
  });

  it('preserves receipts, table events, and negative correction records on accepted time changes', async () => {
    await mountTable();
    await invokeFloor('seatInterestAtTable', getState().interests[0], 'table-test', 1);
    const selected = getState().playerSessions[0];
    expect(await invokeFloor('addPlayerTime', selected, 60)).toMatchObject({ ok: true, status: 'authoritative-saved' });
    expect(await invokeFloor('deductPlayerTime', selected, 30)).toMatchObject({ ok: true });
    const saved = harness.desktopSaveStates.at(-1)!;
    expect(saved.playerSessions[0].timePurchasedMinutes).toBe(30);
    expect(saved.timeFeeLogs.map(log => log.minutes)).toEqual([60, -30]);
    expect(saved.tableEvents.some(event => event.reason === 'time added')).toBe(true);
    expect(saved.correctionLog.length).toBeGreaterThan(0);
  });

  it('uses a newer sync snapshot through a previously captured seating callback', async () => {
    await mountTable();
    const captured = Reflect.get(harness.floorProps as object, 'seatInterestAtTable');
    if (typeof captured !== 'function') throw new Error('Missing seating callback');
    const stateA = getState();
    const stateB = { ...stateA, profiles: [{ ...stateA.profiles[0], notes: 'server-B' }], tableEvents: [{ id: 'event-B', type: 'Started' as const, gameId: 'game-desktop', tableId: 'table-test', timestamp: now, playerCount: 0 }] };
    harness.desktopPollResult = { schemaVersion: 4, savedAt: now, authoritative: true, revision: 2, state: stateB };
    // mountTable starts without a server record, so its first retry uses failure backoff.
    await advance(60_000);
    await act(async () => { await Reflect.apply(captured, undefined, [stateA.interests[0], 'table-test', 1]); });
    expect(harness.desktopSaveStates.at(-1)?.profiles[0].notes).toBe('server-B');
    expect(harness.desktopSaveStates.at(-1)?.tableEvents.some(item => item.id === 'event-B')).toBe(true);
  });

  it.each(['seatInterestAtTable', 'addPlayerTime', 'deductPlayerTime'])('rejects %s conflicts and reloads newer authoritative state without replay', async (action) => {
    await mountTable();
    if (action !== 'seatInterestAtTable') {
      await invokeFloor('seatInterestAtTable', getState().interests[0], 'table-test', 1);
      await invokeFloor('addPlayerTime', getState().playerSessions[0], 60);
    }
    const authoritative = { ...getState(), profiles: [{ ...getState().profiles[0], notes: 'server-N+1' }] };
    harness.desktopPollResult = { schemaVersion: 4, savedAt: now, state: authoritative, authoritative: true, revision: 2 };
    harness.desktopSaveResult = { ok: false, conflict: true, error: 'STATE_REVISION_CONFLICT' };
    harness.desktopSaveStates.length = 0;
    vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    const result = action === 'seatInterestAtTable'
      ? await invokeFloor(action, getState().interests[0], 'table-test', 1)
      : await invokeFloor(action, getState().playerSessions[0], 30);
    expect(result).toMatchObject({ ok: false, status: 'revision-conflict' });
    expect(harness.desktopSaveStates).toHaveLength(1);
    expect(getState().profiles[0].notes).toBe('server-N+1');
    expect(getState().playerSessions).toMatchObject(authoritative.playerSessions);
    expect(JSON.parse(localStorage.getItem(accountStorageKey)!)).toMatchObject({ profiles: [{ notes: 'server-N+1' }] });
    harness.desktopSaveResult = undefined;
  });

  it.each(['profile', 'typed'])('constructs %s seating from B through a picker callback captured in A', async (kind) => {
    await mountTable();
    await invokeFloor('openSeatPicker', getState().sessions[0], 1);
    if (kind === 'typed') {
      const input = document.querySelector<HTMLInputElement>('.seat-picker-modal input[placeholder]')!;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => { setter.call(input, 'Typed Synthetic'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    }
    // Capture the real Root callback at the extracted child's boundary, keeping
    // its original picker/profile inputs while the authoritative state changes.
    const captured = harness.pickerProps;
    if (!captured) throw new Error('Missing captured picker action');
    const picker = captured.seatPicker;
    const initialBuyIn = picker.initialBuyIn.trim() ? Number(picker.initialBuyIn) : undefined;
    const stateA = getState();
    const selectedProfile = stateA.profiles[0];
    const selectedTable = stateA.sessions.find((session) => session.id === picker.sessionId);
    if (!selectedTable) throw new Error('Missing original picker table');
    if (kind === 'profile') {
      const candidate = Array.from(document.querySelectorAll<HTMLButtonElement>('.seat-picker-card'))
        .find((button) => button.textContent?.includes(selectedProfile.name));
      expect(candidate).toBeDefined();
    }
    const callback = () => {
      if (kind === 'profile') {
        return captured.seatProfileAtTable(selectedTable, picker.seatNumber, selectedProfile, Number(picker.timeMinutes), initialBuyIn);
      }
      return captured.seatTypedNameAtTable(selectedTable, picker.seatNumber, picker.search.trim(), Number(picker.timeMinutes), initialBuyIn);
    };
    const stateB = { ...stateA, profiles: [{ ...stateA.profiles[0], notes: 'server-B-picker' }], tableEvents: [{ id: 'picker-event-B', type: 'Started' as const, gameId: 'game-desktop', tableId: 'table-test', timestamp: now, playerCount: 0 }] };
    harness.desktopPollResult = { schemaVersion: 4, savedAt: now, authoritative: true, revision: 2, state: stateB };
    await advance(60_000);
    await act(async () => { await Reflect.apply(callback, undefined, []); });
    expect(harness.desktopSaveStates.at(-1)?.profiles[0].notes).toBe('server-B-picker');
    expect(harness.desktopSaveStates.at(-1)?.tableEvents.some(event => event.id === 'picker-event-B')).toBe(true);
  });

  it('saves check-in, session time, and accounting corrections above the old guard with a checkpoint-capable desktop', async () => {
    const desktop = window.tableManagerDesktop!;
    const negotiate = vi.fn(async () => ({ ok: true, checkpoint: { protocol: 'checkpoint-v1', chunkBytes: 262144, maximumSourceBytes: 33554432, maximumChunks: 128, maximumEnvelopeBytes: 400000 } }));
    desktop.getPersistenceCapabilities = negotiate;
    try {
      await mountTable();
      await replaceState(pad(getState(), 2_100_000));
      const retained = getState().profiles[0].notes;
      expect(await invokeFloor('seatInterestAtTable', getState().interests[0], 'table-test', 1)).toMatchObject({ ok: true });
      expect(await invokeFloor('addPlayerTime', getState().playerSessions[0], 60)).toMatchObject({ ok: true });
      expect(await invokeFloor('deductPlayerTime', getState().playerSessions[0], 30)).toMatchObject({ ok: true });
      expect(negotiate).toHaveBeenCalled();
      const saved = harness.desktopSaveStates.at(-1)!;
      expect(saved.profiles[0].notes).toBe(retained);
      expect(saved.playerLedger.some((entry) => entry.type === 'Check-In')).toBe(true);
      expect(saved.timeFeeLogs.map((entry) => entry.minutes)).toEqual([60, -30]);
      expect(saved.correctionLog.length).toBeGreaterThan(0);
      expect(saved.playerSessions[0].timePurchasedMinutes).toBe(30);
    } finally {
      delete desktop.getPersistenceCapabilities;
    }
  });
  it('retains provisional intent, rejects a newer action before applying it, and binds background confirmation to the exact source', async () => {
    await mountTable();
    harness.desktopSaveResult = { ok: false, pending: true, error: 'Synthetic disconnected API' };
    vi.stubGlobal('crypto', webcrypto);
    try {
      const result = await invokeFloor('seatInterestAtTable', getState().interests[0], 'table-test', 1);
      expect(result).toMatchObject({ ok: false, pending: true, status: 'save-pending' });
      const provisional = getState();
      expect(provisional.playerSessions).toHaveLength(1);
      expect(provisional.playerLedger.some((entry) => entry.type === 'Check-In')).toBe(true);
      expect(await invokeFloor('addPlayerTime', provisional.playerSessions[0], 30)).toMatchObject({ ok: false, status: 'busy' });
      expect(getState()).toBe(provisional);
      expect(harness.desktopSaveStates).toHaveLength(1);
      const persistence = await import('../app/persistence/managementPersistence');
      expect(persistence.getManagementDurablePendingAdmission(accountKey)).toMatchObject({ pending: true });
      const confirmation = { accountKey, sourceHash: '0'.repeat(64), ok: true, pending: false, revision: 2, publication: { status: 'pending' } };
      await act(async () => { harness.saveStatusCallback?.(confirmation); await new Promise((resolve) => webcrypto.subtle.digest('SHA-256', new Uint8Array()).then(resolve)); });
      expect(Reflect.get(harness.shellProps as object, 'saveState')).toBe('error');
      confirmation.sourceHash = createHash('sha256').update(JSON.stringify(provisional)).digest('hex');
      await act(async () => { harness.saveStatusCallback?.(confirmation); await new Promise((resolve) => webcrypto.subtle.digest('SHA-256', new Uint8Array()).then(resolve)); });
      await flush();
      expect(Reflect.get(harness.shellProps as object, 'saveState')).toBe('saved');
      harness.desktopPollResult = { schemaVersion: 5, savedAt: now, state: provisional, authoritative: true, revision: 2 };
      const readsBeforeCanonical = harness.loadForAccountCalls.length;
      // The null startup record entered the released 60-second failure backoff.
      // Its authoritative read, rather than the IPC receipt alone, releases the adapter's pending gate.
      await advance(60_000);
      expect(harness.loadForAccountCalls.length).toBeGreaterThan(readsBeforeCanonical);
      expect(persistence.getManagementDurablePendingAdmission(accountKey)).toEqual({ pending: false });
    } finally {
      harness.desktopSaveResult = undefined;
      vi.unstubAllGlobals();
    }
  });
  it('keeps command-mode recovery polling after a matching background ACK until its canonical checkpoint commits locally', async () => {
    harness.commandMode = true;
    harness.commandViewMode = 'active';
    harness.commandAcceptCheckpoint.mockClear();
    vi.stubGlobal('crypto', webcrypto);
    try {
      await mountTable();
      harness.desktopSaveResult = { ok: false, pending: true, error: 'Synthetic disconnected API' };
      expect(await invokeFloor('seatInterestAtTable', getState().interests[0], 'table-test', 1)).toMatchObject({ pending: true });
      const provisional = getState();
      const confirmation = { accountKey, sourceHash: createHash('sha256').update(JSON.stringify(provisional)).digest('hex'),
        ok: true, pending: false, revision: 2, publication: { status: 'pending' } };
      await act(async () => { harness.saveStatusCallback?.(confirmation); await webcrypto.subtle.digest('SHA-256', new Uint8Array()); });
      await flush();
      expect(Reflect.get(harness.shellProps as object, 'saveState')).toBe('saving');
      expect(await invokeFloor('addPlayerTime', provisional.playerSessions[0], 30)).toMatchObject({ status: 'busy' });
      const canonical = { ...provisional, profiles: [{ ...provisional.profiles[0], notes: 'verified canonical room' }] };
      harness.desktopPollResult = { schemaVersion: 5, savedAt: now, state: canonical, authoritative: true, revision: 2 };
      harness.commandAcceptCheckpoint.mockRejectedValueOnce(new Error('Synthetic journal quota failure'));
      await advance(3000);
      expect(harness.commandAcceptCheckpoint).not.toHaveBeenCalled();
      const initialFailedReadAt = harness.loadForAccountTimes.at(-1);
      if (initialFailedReadAt === undefined) throw new Error('Expected the initial unavailable canonical read.');
      await advance(Math.max(0, initialFailedReadAt + 60_000 - Date.now()));
      expect(harness.commandAcceptCheckpoint).toHaveBeenCalledWith(expect.objectContaining({ profiles: canonical.profiles }), 2);
      expect(getState()).toBe(provisional);
      expect(Reflect.get(harness.shellProps as object, 'saveState')).not.toBe('saved');
      expect(await invokeFloor('addPlayerTime', provisional.playerSessions[0], 30)).toMatchObject({ status: 'busy' });
      const failedReadAt = harness.loadForAccountTimes.at(-1);
      if (failedReadAt === undefined) throw new Error('Expected the failed canonical recovery read.');
      await advance(3000);
      expect(harness.commandAcceptCheckpoint).toHaveBeenCalledOnce();
      expect(getState()).toBe(provisional);
      // Consecutive failures retain the released adaptive backoff (60s, then 120s).
      await advance(Math.max(0, failedReadAt + 120_000 - Date.now()));
      expect(harness.commandAcceptCheckpoint).toHaveBeenCalledTimes(2);
      expect(getState().profiles[0].notes).toBe('verified canonical room');
      expect(Reflect.get(harness.shellProps as object, 'saveState')).toBe('saved');
      harness.desktopSaveResult = undefined;
      expect(await invokeFloor('addPlayerTime', getState().playerSessions[0], 30)).toMatchObject({ ok: true });
    } finally {
      harness.commandMode = false;
      harness.commandViewMode = 'active';
      harness.desktopSaveResult = undefined;
      vi.unstubAllGlobals();
    }
  });
  it('does not confirm the visible account when another account save finishes after hydration', async () => {
    await mountTable();
    let acknowledge: (result: { ok: boolean; path: string }) => void = () => { throw new Error('The save did not start.'); };
    const saved = new Promise<{ ok: boolean; path: string }>((resolve) => { acknowledge = resolve; });
    const save = vi.spyOn(window.tableManagerDesktop!, 'saveState').mockReturnValueOnce(saved);
    save.mockClear();
    let action: Promise<unknown> | undefined;
    try {
      const callback = Reflect.get(harness.floorProps as object, 'seatInterestAtTable');
      if (typeof callback !== 'function') throw new Error('Missing seating callback');
      await act(async () => {
        action = Promise.resolve(Reflect.apply(callback, undefined, [getState().interests[0], 'table-test', 1]));
        await Promise.resolve();
      });
      expect(save).toHaveBeenCalledTimes(1);
      const other = buildState('other-account');
      other.settings.pilotAccess = { ...access, licenseId: 'another-authenticated-account', authorizationCode: 'another-synthetic-code' };
      await replaceState(other);
      await act(async () => { acknowledge({ ok: true, path: 'fixture' }); await action; });
      expect(getState().settings.pilotAccess?.licenseId).toBe('another-authenticated-account');
      expect(Reflect.get(harness.shellProps as object, 'saveState')).not.toBe('saved');
    } finally { save.mockRestore(); }
  });
});
