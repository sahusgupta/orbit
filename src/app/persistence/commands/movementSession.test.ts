import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { AppState, PersistedStateRecord, PhysicalTable, PilotAccess } from '../../../domain/types';
import { normalizeState, parsePersistedAppState } from '../../../domain/state';
import { managementCommandProtocol, managementCommandTypes, type ManagementCommand } from '../../../domain/managementCommands';
import type { ManagementCommandBackend } from './storage';
import { movementApi, movementCommands, movementState, movementStore } from './movementTestSupport';

const boundary: { backend?: ManagementCommandBackend; load: Mock<typeof import('../managementPersistence').loadDesktopManagementStateForAccount> } = vi.hoisted(() => {
  process.env.NODE_ENV = 'test'; process.env.ORBIT_FIRESTORE_MEMORY = 'true'; process.env.VITE_ENABLE_FIREBASE_SYNC = 'false';
  return { load: vi.fn<typeof import('../managementPersistence').loadDesktopManagementStateForAccount>() };
});
vi.mock('./storage', async original => ({ ...await original<typeof import('./storage')>(), createIndexedDbCommandBackend: () => {
  if (!boundary.backend) throw new Error('Expected isolated encrypted movement backend.'); return boundary.backend;
} }));
vi.mock('../managementPersistence', () => ({ loadDesktopManagementStateForAccount: (...args: Parameters<typeof import('../managementPersistence').loadDesktopManagementStateForAccount>) => boundary.load(...args),
  getManagementDurablePendingAdmission: () => ({ pending: false }) }));
import { createManagementCommandSession } from './session';

const capabilities = () => ({ ok: true, commands: { enabled: true, protocol: managementCommandProtocol, maximumCommandBytes: 16_384,
  types: Object.fromEntries(managementCommandTypes.map(type => [type, { enabled: true, onlineOnly: type !== 'waitlist.arrive' }])) } });
const deferred = <T>() => { let resolve: (value: T) => void = () => undefined; const promise = new Promise<T>(finish => { resolve = finish; }); return { promise, resolve }; };
async function fixture(source = movementState()) {
  const store = movementStore(); boundary.backend = store.backend; const api = movementApi(source);
  let current = source; let live = true; let snapshotPending = false; let failExecute = false; let capability: unknown = capabilities();
  let nextCapability: Promise<unknown> | undefined;
  const getCapabilities = vi.fn(async (_access?: PilotAccess, _options?: { supportedTypes?: readonly ManagementCommand['type'][] }) => {
    if (nextCapability) { const pending = nextCapability; nextCapability = undefined; return pending; } return capability;
  });
  boundary.load.mockReset(); boundary.load.mockImplementation(async (): Promise<PersistedStateRecord> => ({ schemaVersion: 5,
    savedAt: '', accountKey: 'recording-fixture', revision: api.revision(), authoritative: true, pending: false, state: api.state(), source: 'api' }));
  vi.stubGlobal('window', { tableManagerDesktop: { getPersistenceCapabilities: getCapabilities,
    executeManagementCommand: async ({ command }: { command: ManagementCommand }) => failExecute ? { ok: false, httpStatus: 503 } : api.transport.execute(command),
    loadManagementChanges: async ({ afterRevision, limit }: { afterRevision: number; limit?: number }) => api.transport.changes(afterRevision, limit ?? 50),
    lookupManagementCommand: async ({ operationId }: { operationId: string }) => api.transport.lookup(operationId),
    cancelManagementCommand: async ({ command }: { command: ManagementCommand }) => api.transport.cancel(command), recordClientEvent: async () => ({ ok: true }) } });
  const confirmed: string[] = [];
  const session = await createManagementCommandSession({ getState: () => current, authenticated: () => true, isLive: () => live,
    snapshotPending: () => snapshotPending, onState: state => { current = state; }, onStatus: () => undefined,
    onRecordingConfirmed: event => { confirmed.push(event.operationId); } });
  await vi.waitFor(() => { expect(session.getView().mode).toBe('active'); expect(session.getController()?.getSnapshotAdmission().ready).toBe(true); });
  return { session, api, store, confirmed, getCapabilities, current: () => current,
    nextCapability: (value: Promise<unknown>) => { nextCapability = value; }, capability: (value: unknown) => { capability = value; },
    failExecute: (value: boolean) => { failExecute = value; }, live: (value: boolean) => { live = value; },
    switchState: (value: AppState) => { current = value; }, snapshot: (value: boolean) => { snapshotPending = value; } };
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('movement session original observations and canonical completion', () => {
  it.each(['present', 'missing'] as const)('requires a raw review after an accepted canonical checkpoint and preserves %s raw seat presence', async presence => {
    const source = movementState(); const test = await fixture(source);
    try {
      await test.api.transport.execute(movementCommands(source)[1]);
      if (presence === 'missing') test.api.replaceState({ ...test.api.state(), playerSessions: test.api.state().playerSessions.map(row => {
        if (row.id !== 'session-a') return row;
        const { seatNumber: _seat, ...withoutSeat } = row; return withoutSeat;
      }) });
      const checkpoint = normalizeState(test.api.state());
      await test.session.acceptCheckpoint(checkpoint, test.api.revision());
      const sourceSeat = test.current().playerSessions.find(row => row.id === 'session-a')?.seatNumber;
      if (!sourceSeat) throw new Error('Expected a painted canonical source seat.');
      const priorSends = test.api.sent.length;
      await expect(test.session.movePlayerSession({ playerSessionId: 'session-a', targetTableId: 'table-two',
        preferredSourceSeat: sourceSeat, operationId: `checkpoint-move-${presence}` })).rejects.toMatchObject({ code: 'COMMAND_RECORDING_REVIEW' });
      expect(test.api.sent).toHaveLength(priorSends);
      expect(test.api.effects()).toBe(1);
      expect((await test.session.getController()?.journal.state())?.pendingCount).toBe(0);
      expect(boundary.load).toHaveBeenCalledTimes(2);
      expect(await test.session.movePlayerSession({ playerSessionId: 'session-a', targetTableId: 'table-two',
        preferredSourceSeat: sourceSeat, operationId: `reviewed-move-${presence}` })).toMatchObject({ confirmed: true, serverCommitted: true });
      const sent = test.api.sent.at(-1);
      if (!sent || sent.type !== 'session.move') throw new Error('Expected reviewed movement.');
      expect(Object.hasOwn(sent.precondition.session, 'seatNumber')).toBe(presence === 'present');
      if (presence === 'present') expect(sent.precondition.session.seatNumber).toBe(3);
      expect(sent.precondition.session.seatedAt).toBe(source.playerSessions[0].seatedAt);
      expect(test.api.effects()).toBe(2);
    } finally { test.session.dispose(); }
  });

  it.each(['game', 'physical', 'default', 'source', 'correction'] as const)('retains the captured allocation capacity during paused admission and rejects %s drift without effects', async kind => {
    let source = movementState();
    source.games.push({ ...source.games[0], id: 'target-game', name: 'Target Synthetic Game', maxSeats: 8 });
    source.sessions[1] = { ...source.sessions[1], gameId: 'target-game', physicalTableId: 'target-physical' };
    source.physicalTables = [{ id: 'target-physical', label: 'Physical', maxSeats: 8, createdAt: '2026-11-04T12:00:00Z' }];
    source.playerSessions[0] = { ...source.playerSessions[0], seatNumber: 8 };
    source.settings.defaultTableCap = 8;
    if (kind === 'default') {
      const { maxSeats: _cap, ...withoutCap } = source.games[1];
      const parsed = parsePersistedAppState(JSON.stringify({ ...source, games: [source.games[0], withoutCap] }));
      if (!parsed?.games) throw new Error('Synthetic legacy missing game cap must decode.');
      source = { ...source, games: parsed.games };
    }
    const test = await fixture(source); const caps = deferred<unknown>();
    try {
      const probes = test.getCapabilities.mock.calls.length; test.nextCapability(caps.promise);
      const pending = kind === 'correction' ? test.session.correctPlayerSeat({ playerSessionId: 'session-a', seatNumber: 4, operationId: `capacity-${kind}` })
        : test.session.movePlayerSession({ playerSessionId: 'session-a', targetTableId: 'table-two', preferredSourceSeat: 8, operationId: `capacity-${kind}` });
      await vi.waitFor(() => expect(test.getCapabilities.mock.calls.length).toBe(probes + 1));
      const current = test.api.state();
      if (!current.physicalTables) throw new Error('Synthetic physical table must exist.');
      const changed: AppState = kind === 'physical' ? { ...current, physicalTables: current.physicalTables.map((table): PhysicalTable => ({ ...table, maxSeats: 6 })) }
        : kind === 'default' ? { ...current, settings: { ...current.settings, defaultTableCap: 6 } }
          : { ...current, games: current.games.map((game): AppState['games'][number] => game.id === (kind === 'game' ? 'target-game' : 'game-one') ? { ...game, maxSeats: 6 } : game) };
      test.api.replaceState(changed); caps.resolve(capabilities());
      expect(await pending).toMatchObject({ confirmed: false, serverCommitted: false, conflict: true });
      const sent = test.api.sent[0];
      if (sent.type === 'session.move') {
        expect(sent.precondition.sourceTable?.allocationCapacity).toBe(8);
        expect(sent.precondition.targetTable).toMatchObject({ maxSeats: 8, allocationCapacity: 8 });
      } else expect(sent.precondition.table).toMatchObject({ maxSeats: 8, allocationCapacity: 8 });
      expect(test.api.effects()).toBe(0); expect(test.confirmed).toEqual([]);
      expect(test.api.state().playerSessions[0].seatNumber).toBe(8);
      expect((await test.session.getController()?.journal.get(sent.operationId))?.state).toBe('conflict');
    } finally { caps.resolve(capabilities()); test.session.dispose(); }
  });

  it('allows irrelevant metadata changes during paused admission when the observed allocation class is unchanged', async () => {
    const source = movementState(); source.playerSessions[0] = { ...source.playerSessions[0], seatNumber: 8 };
    const test = await fixture(source); const caps = deferred<unknown>();
    try {
      const probes = test.getCapabilities.mock.calls.length; test.nextCapability(caps.promise);
      const pending = test.session.movePlayerSession({ playerSessionId: 'session-a', targetTableId: 'table-two', preferredSourceSeat: 8, operationId: 'unchanged-capacity' });
      await vi.waitFor(() => expect(test.getCapabilities.mock.calls.length).toBe(probes + 1));
      const current = test.api.state(); test.api.replaceState({ ...current, games: current.games.map(game => ({ ...game, name: 'Renamed Synthetic Game' })),
        settings: { ...current.settings, defaultHourlyFee: 99, lowLight: !current.settings.lowLight },
        sessions: current.sessions.map(table => table.id === 'table-two' ? { ...table, label: 'Renamed Target' } : table) });
      caps.resolve(capabilities()); expect(await pending).toMatchObject({ confirmed: true });
      expect(test.api.state().playerSessions[0].seatNumber).toBe(8); expect(test.api.effects()).toBe(1);
    } finally { caps.resolve(capabilities()); test.session.dispose(); }
  });

  it.each(['table', 'session'] as const)('rejects an unsupported raw %s game alias before queue or network while unrelated work remains available', async kind => {
    const source = movementState(); source.games[0] = { ...source.games[0], name: '1/2 NLH' };
    if (kind === 'table') source.sessions[1] = { ...source.sessions[1], gameId: '1-2-nlh' };
    else source.playerSessions[0] = { ...source.playerSessions[0], gameId: '1-2-nlh' };
    const test = await fixture(source);
    try {
      const probes = test.getCapabilities.mock.calls.length;
      await expect(test.session.movePlayerSession({ playerSessionId: 'session-a', targetTableId: 'table-two', preferredSourceSeat: 1 }))
        .rejects.toMatchObject({ code: 'COMMAND_MOVEMENT_CONTEXT' });
      expect(test.getCapabilities.mock.calls.length).toBe(probes); expect(test.api.sent).toEqual([]);
      expect((await test.session.getController()?.journal.state())?.pendingCount).toBe(0);
      expect(test.api.effects()).toBe(0); expect(test.confirmed).toEqual([]);
      expect(await test.session.correctPlayerSeat({ playerSessionId: 'session-b', seatNumber: 4, operationId: `unrelated-${kind}-alias` }))
        .toMatchObject({ confirmed: true });
      expect(test.api.effects()).toBe(1); expect(test.api.state().playerSessions[1].seatNumber).toBe(4);
    } finally { test.session.dispose(); }
  });

  it('anchors affected legacy slots across successive moves and keeps the next raw seat precondition current without a checkpoint', async () => {
    const raw = movementState(); const { seatNumber: _seat, ...withoutSeat } = raw.playerSessions[1];
    const unassigned = { ...withoutSeat, id: 'source-unassigned', profileId: 'profile-c', playerName: 'Unassigned Synthetic', tableId: 'table-one' };
    raw.playerSessions.push(unassigned); const test = await fixture(raw);
    try {
      expect(test.current().playerSessions[2].seatNumber).toBe(2);
      expect(await test.session.movePlayerSession({ playerSessionId: 'session-a', targetTableId: 'table-two', preferredSourceSeat: 1, operationId: 'first-normalizing-move' }))
        .toMatchObject({ confirmed: true });
      expect(test.api.state().playerSessions[2].seatNumber).toBe(2);
      expect(test.current().playerSessions[2].seatNumber).toBe(2);
      expect(await test.session.movePlayerSession({ playerSessionId: 'session-b', targetTableId: 'table-one', preferredSourceSeat: 2, operationId: 'next-legacy-compatible-move' }))
        .toMatchObject({ confirmed: true });
      expect(test.current().playerSessions[1].seatNumber).toBe(1);
      expect(test.current().playerSessions[2].seatNumber).toBe(2);
      expect(test.current().playerSessions.map(row => [row.id, row.tableId, row.seatNumber]))
        .toEqual(normalizeState(test.api.state()).playerSessions.map(row => [row.id, row.tableId, row.seatNumber]));
      expect(await test.session.correctPlayerSeat({ playerSessionId: 'source-unassigned', seatNumber: 3, operationId: 'uses-migrated-raw-binding' }))
        .toMatchObject({ confirmed: true });
      const sent = test.api.sent[2]; expect(sent.precondition.session.seatNumber).toBe(2);
      expect(Object.hasOwn(unassigned, 'seatNumber')).toBe(false);
      expect(boundary.load).toHaveBeenCalledOnce(); expect(test.api.effects()).toBe(3);
    } finally { test.session.dispose(); }
  });

  it('captures missing raw source seat plus painted preference and catches up through a bounded feed without another full checkpoint', async () => {
    const raw = movementState(); const { seatNumber: _seat, ...missing } = raw.playerSessions[0]; raw.playerSessions[0] = missing;
    raw.playerSessions.unshift({ ...raw.playerSessions[1], id: 'preceding-source', tableId: 'table-one', seatNumber: 1 });
    const test = await fixture(raw);
    try {
      const painted = test.current().playerSessions.find(row => row.id === 'session-a');
      expect(painted?.seatNumber).toBe(2);
      const result = await test.session.movePlayerSession({ playerSessionId: 'session-a', targetTableId: 'table-two', preferredSourceSeat: 2, operationId: 'own-move' });
      expect(result).toMatchObject({ provisional: false, confirmed: true, serverCommitted: true });
      const sent = test.api.sent[0]; if (sent.type !== 'session.move') throw new Error('Expected move.');
      expect(Object.hasOwn(sent.precondition.session, 'seatNumber')).toBe(false); expect(sent.preferredSourceSeat).toBe(2);
      expect(test.current().playerSessions.find(row => row.id === 'session-a')?.seatNumber).toBe(2);
      expect(boundary.load).toHaveBeenCalledOnce(); expect(test.confirmed).toEqual(['own-move']);
      expect(test.session.getView().movementTypes?.['session.move']).toEqual({ routed: true, enabled: true });
    } finally { test.session.dispose(); }
  });

  it('locks the same entity synchronously before capability admission and preserves the captured original lifecycle if it changes while awaiting', async () => {
    const test = await fixture(); const pendingCapability = deferred<unknown>();
    try {
      test.nextCapability(pendingCapability.promise);
      const pending = test.session.movePlayerSession({ playerSessionId: 'session-a', targetTableId: 'table-two', preferredSourceSeat: 1, operationId: 'first-intent' });
      await expect(test.session.correctPlayerSeat({ playerSessionId: 'session-a', seatNumber: 4 })).rejects.toMatchObject({ code: 'COMMAND_ENTITY_PENDING' });
      test.api.replaceState({ ...test.api.state(), playerSessions: test.api.state().playerSessions.map(row => row.id === 'session-a'
        ? { ...row, tableId: 'table-three', seatNumber: 7 } : row) });
      pendingCapability.resolve(capabilities());
      expect(await pending).toMatchObject({ confirmed: false, conflict: true });
      expect(test.api.sent).toHaveLength(1); expect(test.api.sent[0].precondition.session.tableId).toBe('table-one');
      expect(test.api.effects()).toBe(0); expect(test.confirmed).toEqual([]);
    } finally { test.session.dispose(); }
  });

  it('retains pending-only seat intent and resolves its independent wait only after canonical adoption', async () => {
    const test = await fixture();
    try {
      test.failExecute(true);
      const result = await test.session.correctPlayerSeat({ playerSessionId: 'session-a', seatNumber: 4, operationId: 'waiting-seat' });
      expect(result.confirmed).toBe(false); expect(result.serverCommitted).toBe(false);
      expect(test.current().playerSessions[0].seatNumber).toBe(1);
      expect(test.session.getView().pendingPlayerSessionIds?.has('session-a')).toBe(true);
      let completed = false; const outcome = test.session.waitForRecordingOutcome(result.operationId).then(value => { completed = true; return value; });
      await Promise.resolve(); expect(completed).toBe(false);
      test.failExecute(false);
      await test.session.getController()?.journal.update(result.operationId, row => ({ ...row, nextAttemptAt: 0 }));
      await test.session.getController()?.replay();
      expect(await outcome).toMatchObject({ confirmed: true, serverCommitted: true, cancelled: false, conflict: false });
      expect(test.current().playerSessions[0].seatNumber).toBe(4); expect(test.confirmed).toEqual(['waiting-seat']);
    } finally { test.session.dispose(); }
  });

  it('keeps known movement routing sticky through unknown/disabled capabilities and rejects admission without a durable claim', async () => {
    const test = await fixture();
    try {
      test.capability(undefined); await test.session.initialize();
      expect(test.session.getView().movementTypes?.['session.move']).toEqual({ routed: true, enabled: false });
      await expect(test.session.movePlayerSession({ playerSessionId: 'session-a', targetTableId: 'table-two', preferredSourceSeat: 1 })).rejects.toThrow();
      test.capability({ ok: true, commands: { ...capabilities().commands, types: Object.fromEntries(managementCommandTypes.map(type =>
        [type, { enabled: false, onlineOnly: type !== 'waitlist.arrive' }])) } });
      await test.session.initialize(); expect(test.session.getView().movementTypes?.['session.move']).toEqual({ routed: true, enabled: false });
      expect(test.api.sent).toEqual([]); expect((await test.session.getController()?.journal.state())?.pendingCount).toBe(0);
    } finally { test.session.dispose(); }
  });

  it('rejects stale principal and snapshot contexts and resolves waiting UI failure on session disposal without clearing intent', async () => {
    const test = await fixture();
    try {
      test.snapshot(true);
      await expect(test.session.movePlayerSession({ playerSessionId: 'session-a', targetTableId: 'table-two', preferredSourceSeat: 1 })).rejects.toThrow();
      test.snapshot(false); test.failExecute(true);
      const result = await test.session.correctPlayerSeat({ playerSessionId: 'session-a', seatNumber: 4, operationId: 'preserved-seat' });
      const waiting = test.session.waitForRecordingOutcome(result.operationId);
      test.live(false);
      await expect(test.session.correctPlayerSeat({ playerSessionId: 'session-b', seatNumber: 4 })).rejects.toMatchObject({ code: 'COMMAND_PRINCIPAL_MISMATCH' });
      test.session.dispose(); expect(await waiting).toMatchObject({ confirmed: false, serverCommitted: false });
      expect((await test.session.getController()?.journal.get(result.operationId))?.command.operationId).toBe('preserved-seat');
      expect(test.api.effects()).toBe(0);
    } finally { test.session.dispose(); }
  });
});
