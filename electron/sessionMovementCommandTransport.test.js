import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import transport from './managementCommandTransport.cjs';
import movement from './sessionMovementCommandProtocol.cjs';
import api from './orbitApiClient.cjs';
import { moveSession, correctSessionSeat } from '../apps/api/src/shared/managementSessionMovementCommands.mjs';
import { createLogicalSeatAllocationState } from '../apps/api/src/shared/managementSeatAllocation.mjs';

vi.hoisted(() => {
  process.env.NODE_ENV = 'test'; process.env.ORBIT_FIRESTORE_MEMORY = 'true';
  process.env.ORBIT_API_URL = 'http://127.0.0.1:9';
  process.env.ORBIT_ENABLE_FIREBASE_SYNC = 'false'; process.env.VITE_ENABLE_FIREBASE_SYNC = 'false';
});
const accountKey = 'synthetic-movement-club', access = { licenseId: accountKey, authorizationCode: 'synthetic-movement-current-key' };
const old = '2026-11-04T12:00:00.000Z', now = '2026-11-04T13:00:00.000Z';
const source = () => ({
  games: [{ id: 'original-game', name: 'Original' }, { id: 'target-game', name: 'Target' }],
  profiles: [{ id: 'profile', name: 'Current Name', orbitPlayerId: 'synthetic-player' }], interests: [],
  sessions: [{ id: 'source', gameId: 'original-game', label: 'Source', status: 'Running', maxSeats: 8, seatsFilled: 2, tags: [], startedAt: old },
    { id: 'target', gameId: 'target-game', label: 'Target', status: 'Forming', maxSeats: 8, seatsFilled: 99, tags: [], startedAt: '' }],
  playerSessions: [{ id: 'moving', profileId: 'profile', playerName: 'Canonical Session Name', tableId: 'source', gameId: 'original-game', seatNumber: 2, seatedAt: old,
    timePurchasedMinutes: 60.5, timeRemainingMinutes: 17.25, lastTimeTickAt: old, timeFeeEnabled: true, manualEdits: { notes: 'retained' } },
  { id: 'source-peer', playerName: 'Source Peer', tableId: 'source', gameId: 'original-game', seatNumber: 4, seatedAt: old },
  { id: 'target-peer', playerName: 'Target Peer', tableId: 'target', gameId: 'target-game', seatNumber: 2, seatedAt: old }],
  buyIns: [{ id: 'retained-buy', profileId: 'profile', playerName: 'Retained', tableId: 'source', gameId: 'original-game', amount: 75.005, timestamp: old }],
  playerLedger: [], timeFeeLogs: [], tableEvents: [], correctionLog: [],
  settings: { pilotAccess: { licenseId: accountKey }, defaultHourlyFee: 12, collectionProfiles: [] }
});
const present = (value, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
const observation = row => present(row, ['tableId', 'gameId', 'seatedAt', 'profileId', 'leftAt', 'seatNumber']);
const tableObservation = (row, state) => ({ ...present(row, ['gameId', 'status', 'maxSeats']),
  allocationCapacity: createLogicalSeatAllocationState(state, [row.id]).sessions.find(item => item.id === row.id).maxSeats });
const base = (type, operationId) => ({ protocol: 'management-commands-v1', accountKey, operationId, type, playerSessionId: 'moving' });
const moveCommand = (operationId = 'movement-move', state = source()) => ({ ...base('session.move', operationId), targetTableId: 'target', preferredSourceSeat: 2, precondition: {
  session: observation(state.playerSessions[0]), sourceTable: state.sessions.some(row => row.id === 'source') ? tableObservation(state.sessions.find(row => row.id === 'source'), state) : null,
  targetTable: tableObservation(state.sessions.find(row => row.id === 'target'), state) } });
const correctionCommand = (operationId = 'movement-correct', state = source(), seatNumber = 3) => ({ ...base('session.seat.correct', operationId), seatNumber,
  precondition: { session: observation(state.playerSessions[0]), table: tableObservation(state.sessions.find(row => row.id === 'source'), state) } });
const clock = () => { let tick = 0, sequence = 0; return { nowIso: () => new Date(Date.parse(now) + tick++).toISOString(), createId: () => `movement-generated-${++sequence}` }; };
const transition = (command, state = source()) => (command.type === 'session.move' ? moveSession : correctSessionSeat)(state, command, clock());
const ack = (command, state = source()) => { const result = transition(command, state); if (!result.ok) throw Error('Synthetic movement transition failed.');
  return { ok: true, protocol: command.protocol, accountKey, operationId: command.operationId, status: 'committed', revision: 2, duplicate: false,
    ...(result.noop ? { noop: true } : { delta: result.delta }), publication: { status: 'pending' } }; };
const response = (payload, status = 200, headers = {}) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json', ...headers } });
const client = overrides => api.createOrbitApiClient({ app: { getVersion: () => 'test' }, environment: { ORBIT_API_URL: 'http://127.0.0.1:4310' },
  writeOrbitApiLog: vi.fn(), readLocalDatabase: () => { throw Error('Movement must not load or serialize venue history.'); },
  setTimeoutImpl: () => 1, clearTimeoutImpl: () => undefined, ...overrides });
const pageFor = (command, result = ack(command)) => ({ ok: true, protocol: 'management-changes-v1', accountKey,
  afterRevision: 1, currentRevision: 2, nextRevision: 2, hasMore: false,
  events: [{ revision: 2, kind: command.type, operationId: command.operationId, delta: result.delta, createdAt: now }] });
afterEach(() => vi.unstubAllEnvs());

describe('bounded movement input and actual domain DTOs', () => {
  it.each([moveCommand(), correctionCommand()])('transports exact $type intent with no venue/history or new queue', async command => {
    const result = ack(command), fetchImpl = vi.fn(async () => response(result));
    expect(await client({ fetchImpl }).executeManagementCommand({ access, command })).toEqual(result);
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:4310/management/commands'); expect(options.body).toBe(JSON.stringify(command));
    expect(Buffer.byteLength(options.body)).toBeLessThan(16_384);
    expect(options.headers).toMatchObject({ 'x-orbit-api-key': access.authorizationCode, 'x-orbit-management-protocol': command.protocol });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it.each([
    ['wrong tenant', () => ({ ...moveCommand(), accountKey: 'other' })],
    ['whole venue', () => ({ ...moveCommand(), state: source() })],
    ['arbitrary patch', () => ({ ...correctionCommand(), patch: { tableId: 'other' } })],
    ['staff authority', () => ({ ...correctionCommand(), staffRole: 'Owner' })],
    ['client timestamp', () => ({ ...moveCommand(), timestamp: now })],
    ['client normalization instruction', () => ({ ...moveCommand(), normalization: { protocol: 'management-seat-slots-v1', tableIds: ['source', 'target'] } })],
    ['zero requested correction', () => ({ ...correctionCommand(), seatNumber: 0 })],
    ['fractional requested correction', () => ({ ...correctionCommand(), seatNumber: 1.5 })],
    ['missing painted preference', () => { const c = moveCommand(); delete c.preferredSourceSeat; return c; }],
    ['zero painted preference', () => ({ ...moveCommand(), preferredSourceSeat: 0 })],
    ['fractional painted preference', () => ({ ...moveCommand(), preferredSourceSeat: 1.5 })],
    ['unsafe painted preference', () => ({ ...moveCommand(), preferredSourceSeat: Number.MAX_SAFE_INTEGER + 1 })],
    ['unrecognized command', () => ({ ...moveCommand(), type: 'session.exit' })],
    ['array table status', () => { const c = moveCommand(); c.precondition.targetTable.status = ['Running']; return c; }],
    ['nonfinite capacity', () => { const c = moveCommand(); c.precondition.targetTable.maxSeats = Infinity; return c; }],
    ['undefined observed seat', () => { const c = moveCommand(); c.precondition.session.seatNumber = undefined; return c; }],
    ['null observed seat', () => { const c = moveCommand(); c.precondition.session.seatNumber = null; return c; }],
    ['invented timer observation', () => { const c = moveCommand(); c.precondition.session.timeRemainingMinutes = 0; return c; }]
  ])('rejects %s before request', async (_name, make) => {
    const request = vi.fn(), command = make();
    expect(await transport.createManagementCommandTransport({ request }).executeManagementCommand({ access, command }))
      .toMatchObject({ ok: false, code: 'COMMAND_INPUT_INVALID' }); expect(request).not.toHaveBeenCalled();
  });

  it('preserves raw absent/fractional/zero source-seat observations and finite legacy capacities', () => {
    for (const seatNumber of [undefined, -2, 0, 1.5]) {
      const state = source(); if (seatNumber === undefined) delete state.playerSessions[0].seatNumber; else state.playerSessions[0].seatNumber = seatNumber;
      state.sessions[0].maxSeats = -0.5; state.sessions[1].maxSeats = 8.5;
      expect(movement.validMovementCommand(moveCommand('legacy-observation', state))).toBe(true);
      expect(movement.validMovementCommand(correctionCommand('legacy-correction', state))).toBe(true);
    }
  });

  it.each([
    ['move source', moveCommand, command => command.precondition.sourceTable],
    ['move target', moveCommand, command => command.precondition.targetTable],
    ['correction table', correctionCommand, command => command.precondition.table]
  ])('requires an exact primitive logical capacity on %s before request', async (_name, make, table) => {
    const request = vi.fn();
    for (const value of [undefined, null, '8', [8], { valueOf: () => 8 }, 0, -6, 6.5, 7, Infinity, NaN]) {
      const command = make(); table(command).allocationCapacity = value;
      expect(await transport.createManagementCommandTransport({ request }).executeManagementCommand({ access, command }))
        .toMatchObject({ code: 'COMMAND_INPUT_INVALID' });
    }
    const missing = make(); delete table(missing).allocationCapacity;
    expect(await transport.createManagementCommandTransport({ request }).executeManagementCommand({ access, command: missing }))
      .toMatchObject({ code: 'COMMAND_INPUT_INVALID' });
    for (const value of [6, 8, 10]) { const command = make(); table(command).allocationCapacity = value; expect(movement.validMovementCommand(command)).toBe(true); }
    expect(request).not.toHaveBeenCalled();
  });

  it.each([undefined, 1.5])('preserves raw seat %s while the explicit painted preference chooses the reviewed target slot', async rawSeat => {
    const state = source(); state.playerSessions = state.playerSessions.filter(row => row.id !== 'target-peer');
    state.playerSessions.find(row => row.id === 'source-peer').seatNumber = 1;
    if (rawSeat === undefined) delete state.playerSessions[0].seatNumber; else state.playerSessions[0].seatNumber = rawSeat;
    const command = moveCommand('painted-preference', state), result = ack(command, state);
    expect(command.preferredSourceSeat).toBe(2); expect(Object.hasOwn(command.precondition.session, 'seatNumber')).toBe(rawSeat !== undefined);
    expect(result.delta.session.seatNumber).toBe(2);
    expect(await transport.createManagementCommandTransport({ request: async () => result }).executeManagementCommand({ access, command })).toEqual(result);
    command.preferredSourceSeat = 2000;
    expect(movement.validMovementCommand(command)).toBe(true);
  });

  it('accepts cross-game logical counts over a negative raw capacity and independent cached event count with all three clocks', async () => {
    const state = source(); state.sessions[0].maxSeats = -0.5;
    const command = moveCommand('cross-game', state), result = ack(command, state);
    expect(result.delta.session.gameId).toBe('original-game'); expect(result.delta.tableEvent.gameId).toBe('target-game');
    expect(result.delta.tables).toEqual([{ id: 'source', gameId: 'original-game', seatsFilled: 1 }, { id: 'target', gameId: 'target-game', seatsFilled: 2 }]);
    expect(result.delta.tableEvent.playerCount).toBe(100);
    expect(new Set([result.delta.session.manualEdits.tableId, result.delta.session.manualEdits.seatNumber, result.delta.tableEvent.timestamp]).size).toBe(3);
    expect(await transport.createManagementCommandTransport({ request: async () => result }).executeManagementCommand({ access, command })).toEqual(result);
    const finiteLegacyCount = structuredClone(result); finiteLegacyCount.delta.tables[0].seatsFilled = -0.5;
    expect(await transport.createManagementCommandTransport({ request: async () => finiteLegacyCount }).executeManagementCommand({ access, command })).toEqual(finiteLegacyCount);
  });

  it('retains same-slot correction audit and explicit closed lifecycle with distinct clocks', async () => {
    const state = source(); state.playerSessions[0].leftAt = now; state.sessions[0].status = 'Closed';
    const command = correctionCommand('same-closed-seat', state, 2), result = ack(command, state);
    expect(result.delta.session.leftAt).toBe(now); expect(result.delta.session.manualEdits.seatNumber).not.toBe(result.delta.correction.timestamp);
    expect(result.delta.correction).toMatchObject({ entity: 'moving', field: 'seatNumber', note: 'Player session corrected' });
    expect(await transport.createManagementCommandTransport({ request: async () => result }).executeManagementCommand({ access, command })).toEqual(result);
  });

  it('accepts the actual producer fractional cached event count without equating it to recomputed table occupancy', async () => {
    const state = source(); state.sessions[1].seatsFilled = 7.5;
    const command = moveCommand('fractional-cached-count', state), result = ack(command, state);
    expect(result.delta.tableEvent.playerCount).toBe(8.5);
    expect(result.delta.tables.find(row => row.id === 'target').seatsFilled).toBe(2);
    expect(await transport.createManagementCommandTransport({ request: async () => result }).executeManagementCommand({ access, command })).toEqual(result);
  });

  it.each([moveCommand, correctionCommand])('preserves a session game that already differs from its current source table', async make => {
    const state = source(); state.sessions[0].gameId = 'target-game';
    const command = make('prior-cross-game-move', state), result = ack(command, state);
    expect(result.delta.session.gameId).toBe('original-game');
    expect(await transport.createManagementCommandTransport({ request: async () => result }).executeManagementCommand({ access, command })).toEqual(result);
  });

  it('allows only a same-table move no-op and never creates an effect or event for it', async () => {
    const command = moveCommand(); command.targetTableId = 'source'; command.precondition.targetTable = command.precondition.sourceTable;
    const result = ack(command);
    expect(result.noop).toBe(true); expect(result).not.toHaveProperty('delta');
    expect(await transport.createManagementCommandTransport({ request: async () => result }).executeManagementCommand({ access, command })).toEqual(result);
    for (const wrong of [moveCommand(), correctionCommand()]) {
      const invalid = { ...result, operationId: wrong.operationId };
      expect(await transport.createManagementCommandTransport({ request: async () => invalid }).executeManagementCommand({ access, command: wrong }))
        .toMatchObject({ code: 'COMMAND_ACK_INVALID' });
    }
  });
});

describe('movement ACK/feed binding and effect budgets', () => {
  it.each([moveCommand, correctionCommand])('binds a returned slot to the observed logical capacity rather than the raw capacity', async make => {
    const state = source(); state.games.forEach(game => { game.maxSeats = 8; });
    state.playerSessions[0].seatNumber = 8; state.playerSessions = state.playerSessions.filter(row => row.id !== 'target-peer');
    const command = make('allocated-slot-bound', state, 8); if (command.type === 'session.move') command.preferredSourceSeat = 8;
    const result = ack(command, state); expect(result.delta.session.seatNumber).toBe(8);
    expect(await transport.createManagementCommandTransport({ request: async () => result }).executeManagementCommand({ access, command })).toEqual(result);
    const reviewed = structuredClone(command);
    (reviewed.type === 'session.move' ? reviewed.precondition.targetTable : reviewed.precondition.table).allocationCapacity = 6;
    expect(movement.validMovementCommand(reviewed)).toBe(true);
    expect(await transport.createManagementCommandTransport({ request: async () => result }).executeManagementCommand({ access, command: reviewed }))
      .toMatchObject({ code: 'COMMAND_ACK_INVALID' });
  });

  it.each([moveCommand, correctionCommand])('preserves the actual producer optional normalization instruction without widening its scope', async make => {
    const state = source(); delete state.playerSessions[0].seatNumber;
    const command = make('normalization-effect', state), result = ack(command, state);
    expect(result.delta.normalization).toEqual({ protocol: 'management-seat-slots-v1', tableIds: command.type === 'session.move' ? ['source', 'target'] : ['source'] });
    expect(await transport.createManagementCommandTransport({ request: async () => result }).executeManagementCommand({ access, command })).toEqual(result);
    const page = pageFor(command, result);
    expect(await transport.createManagementCommandTransport({ request: async () => page }).loadManagementChanges({ access, afterRevision: 1, supportedTypes: [command.type] })).toEqual(page);
    expect(ack(make('already-canonical')).delta).not.toHaveProperty('normalization');
  });

  it.each([
    ['unknown version', value => { value.protocol = 'management-seat-slots-v2'; }],
    ['array protocol', value => { value.protocol = ['management-seat-slots-v1']; }],
    ['extra patch', value => { value.patch = { playerLedger: [] }; }],
    ['missing source', value => { value.tableIds = ['target']; }],
    ['wrong order', value => { value.tableIds = ['target', 'source']; }],
    ['duplicate ID', value => { value.tableIds = ['source', 'source']; }],
    ['extra table', value => { value.tableIds = ['source', 'target', 'other']; }],
    ['unrelated table', value => { value.tableIds = ['source', 'other']; }],
    ['hole', value => { value.tableIds = Array(2); value.tableIds[1] = 'target'; }],
    ['custom array key', value => { value.tableIds.state = {}; }]
  ])('rejects normalization %s in both ACK and feed', async (_name, mutate) => {
    const state = source(); delete state.playerSessions[0].seatNumber;
    const command = moveCommand('invalid-normalization', state), result = ack(command, state); mutate(result.delta.normalization);
    expect(await transport.createManagementCommandTransport({ request: async () => result }).executeManagementCommand({ access, command })).toMatchObject({ code: 'COMMAND_ACK_INVALID' });
    expect(await transport.createManagementCommandTransport({ request: async () => pageFor(command, result) }).loadManagementChanges({ access, afterRevision: 1, supportedTypes: [command.type] }))
      .toMatchObject({ code: 'COMMAND_CHANGE_FEED_INVALID', checkpointRequired: true });
  });

  it('requires the correction normalization table to match its exact session and permits no recipe on a noop', async () => {
    const state = source(); delete state.playerSessions[0].seatNumber;
    const command = correctionCommand('correction-scope', state), result = ack(command, state);
    result.delta.normalization.tableIds = ['target'];
    expect(await transport.createManagementCommandTransport({ request: async () => result }).executeManagementCommand({ access, command })).toMatchObject({ code: 'COMMAND_ACK_INVALID' });
    const noop = moveCommand(); noop.targetTableId = 'source'; noop.precondition.targetTable = noop.precondition.sourceTable;
    const receipt = ack(noop); receipt.normalization = { protocol: 'management-seat-slots-v1', tableIds: ['source'] };
    expect(await transport.createManagementCommandTransport({ request: async () => receipt }).executeManagementCommand({ access, command: noop })).toMatchObject({ code: 'COMMAND_ACK_INVALID' });
  });

  it.each([
    ['account', moveCommand, result => { result.accountKey = 'other'; }],
    ['operation', correctionCommand, result => { result.operationId = 'other'; }],
    ['revision', moveCommand, result => { result.revision = 0; }],
    ['wrong kind', moveCommand, result => { result.delta.type = 'session.seat.correct'; }],
    ['session identity', moveCommand, result => { result.delta.session.id = 'other'; }],
    ['source binding', moveCommand, result => { result.delta.session.sourceTableId = 'other'; }],
    ['target binding', moveCommand, result => { result.delta.session.tableId = 'other'; }],
    ['game migration', moveCommand, result => { result.delta.session.gameId = 'target-game'; }],
    ['missing profile', moveCommand, result => { delete result.delta.session.profileId; delete result.delta.tableEvent.profileId; }],
    ['unobserved lifecycle', correctionCommand, result => { result.delta.session.leftAt = now; }],
    ['timer reset', moveCommand, result => { result.delta.session.timeRemainingMinutes = 0; }],
    ['arbitrary manual edit', moveCommand, result => { result.delta.session.manualEdits.notes = now; }],
    ['fractional result slot', moveCommand, result => { result.delta.session.seatNumber = 1.5; }],
    ['correction fallback', correctionCommand, result => { result.delta.session.seatNumber = 2; }],
    ['missing source row', moveCommand, result => { result.delta.tables = result.delta.tables.slice(1); }],
    ['duplicate table', moveCommand, result => { result.delta.tables[0] = result.delta.tables[1]; }],
    ['unrelated table', moveCommand, result => { result.delta.tables[0].id = 'other'; }],
    ['nonfinite count', moveCommand, result => { result.delta.tables[0].seatsFilled = Infinity; }],
    ['event target game', moveCommand, result => { result.delta.tableEvent.gameId = 'original-game'; }],
    ['wrong event purpose', moveCommand, result => { result.delta.tableEvent.reason = 'merged'; }],
    ['wrong correction target', correctionCommand, result => { result.delta.correction.entity = 'other'; }],
    ['wrong correction field', correctionCommand, result => { result.delta.correction.field = 'tableId'; }],
    ['correction financial row', correctionCommand, result => { result.delta.playerLedger = []; }],
    ['false noop field', moveCommand, result => { result.noop = false; }],
    ['oversized event', moveCommand, result => { result.delta.tableEvent.note = '保留'.repeat(1500); }]
  ])('rejects malformed %s ACK for reconciliation', async (_name, make, mutate) => {
    const command = make(), result = ack(command); mutate(result);
    expect(await transport.createManagementCommandTransport({ request: async () => result }).executeManagementCommand({ access, command }))
      .toMatchObject({ ok: false, code: 'COMMAND_ACK_INVALID' });
  });

  it.each([moveCommand(), correctionCommand()])('accepts typed $type feed only when explicitly recognized, including disabled history', async command => {
    const page = pageFor(command), request = vi.fn(async () => page), adapter = transport.createManagementCommandTransport({ request });
    expect(await adapter.loadManagementChanges({ access, afterRevision: 1, supportedTypes: [command.type] })).toEqual(page);
    expect(request.mock.calls[0][0]).toContain(`supportedTypes=${command.type}`);
    expect(await adapter.loadManagementChanges({ access, afterRevision: 1 }))
      .toMatchObject({ code: 'COMMAND_CHANGE_FEED_INVALID', checkpointRequired: true });
    const marker = { ...page, events: [{ revision: 2, kind: 'checkpoint-required' }] };
    expect(await transport.createManagementCommandTransport({ request: async () => marker }).loadManagementChanges({ access, afterRevision: 1 })).toEqual(marker);
  });

  it('retains the cursor on malformed movement feed, oversized pages, and gaps', async () => {
    for (const mutate of [value => { value.events[0].delta.session.manualEdits.tableId = 'bad'; },
      value => { value.events[0].revision += 1; }, value => { value.events[0].delta.session.playerLedger = []; },
      value => { value.events = Array(51).fill(value.events[0]); }, value => { value.events[0].delta.tableEvent.note = 'x'.repeat(262_145); }]) {
      const page = pageFor(moveCommand()); mutate(page);
      expect(await transport.createManagementCommandTransport({ request: async () => page }).loadManagementChanges({ access, afterRevision: 1, supportedTypes: transport.commandTypes }))
        .toMatchObject({ code: 'COMMAND_CHANGE_FEED_INVALID', checkpointRequired: true });
    }
    const page = pageFor(moveCommand());
    page.events = Array.from({ length: 50 }, (_, index) => ({ ...structuredClone(page.events[0]), revision: index + 2,
      operationId: `bounded-event-${index}`, delta: { ...structuredClone(page.events[0].delta),
        tableEvent: { ...page.events[0].delta.tableEvent, note: 'x'.repeat(6500) } } }));
    page.currentRevision = 51; page.nextRevision = 51;
    expect(page.events.every(event => Buffer.byteLength(JSON.stringify(event)) <= 8192)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeGreaterThan(262_144);
    expect(await transport.createManagementCommandTransport({ request: async () => page }).loadManagementChanges({ access, afterRevision: 1, supportedTypes: transport.commandTypes }))
      .toMatchObject({ code: 'COMMAND_CHANGE_FEED_INVALID', checkpointRequired: true });
  });

  it('passes auth/rate-limit/privacy recovery failures without rewriting or acknowledging intent', async () => {
    const command = moveCommand();
    for (const result of [{ ok: false, code: 'CLIENT_API_KEY_INVALID', httpStatus: 401 },
      { ok: false, code: 'MANAGEMENT_COMMAND_BUSY', httpStatus: 429, retryAfterMs: 1000 },
      { ok: false, code: 'COMMAND_CHECKPOINT_REQUIRED', httpStatus: 409, checkpointRequired: true, operationStatus: 'committed', operationId: command.operationId, revision: 2 }]) {
      const request = vi.fn(async () => result);
      expect(await transport.createManagementCommandTransport({ request }).executeManagementCommand({ access, command })).toEqual(result);
      expect(request.mock.calls[0][1].body).toBe(command);
    }
    const request = vi.fn();
    expect(await transport.createManagementCommandTransport({ request, hasSnapshotPending: () => true }).executeManagementCommand({ access, command }))
      .toMatchObject({ code: 'SNAPSHOT_PENDING' }); expect(request).not.toHaveBeenCalled();
  });
});

describe('seven-type negotiation with old two/five-type peers', () => {
  const oldFive = ['waitlist.arrive', 'profile.checkIn', 'player.seat', 'session.time.purchase', 'session.buyIn'];
  const checkpoint = { protocol: 'checkpoint-v1', chunkBytes: 262_144, maximumSourceBytes: 33_554_432, maximumChunks: 128, maximumEnvelopeBytes: 400_000 };
  const descriptors = (types, enabled = true) => ({ protocol: 'management-commands-v1', ...transport.commandLimits, enabled,
    types: Object.fromEntries(types.map(type => [type, { enabled, onlineOnly: type !== 'waitlist.arrive' }])) });
  it('keeps legacy defaults and canonicalizes all seven recognized names inside the existing query budget', () => {
    expect(transport.commandTypes).toEqual([...oldFive, 'session.move', 'session.seat.correct']);
    expect(transport.normalizeSupportedTypes()).toEqual(oldFive.slice(0, 2));
    expect(transport.normalizeSupportedTypes([...transport.commandTypes].reverse())).toEqual(transport.commandTypes);
    expect(Buffer.byteLength(transport.commandTypes.join(','))).toBeLessThanOrEqual(128);
  });
  it.each([oldFive.slice(0, 2), oldFive].map(returned => ({ returned })))('accepts an older descriptor subset %j without inventing movement support', async ({ returned }) => {
    const fetchImpl = vi.fn(async () => response({ ok: true, checkpoint, commands: descriptors(returned) }));
    const result = await client({ fetchImpl }).getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes });
    expect(Object.keys(result.commands.types)).toEqual(returned); expect(result.commands.types['session.move']).toBeUndefined();
    expect(fetchImpl.mock.calls[0][0]).toBe(`http://127.0.0.1:4310/state/capabilities?supportedTypes=${transport.commandTypes.join(',')}`);
  });
  it.each([[], ['session.move', 'unknown'], Array(1), Array(8).fill('session.move'),
    Object.assign(['session.move'], { '-1': 'session.seat.correct' }), Object.assign(['session.move'], { '0.5': 'session.seat.correct' }),
    Object.assign(['session.move'], { NaN: 'session.seat.correct' }), Object.assign(['session.move'], { state: {} })].map(supportedTypes => ({ supportedTypes })))
    ('rejects malformed descriptor arrays %j before network', async ({ supportedTypes }) => {
      const fetchImpl = vi.fn(), adapter = client({ fetchImpl });
      expect(await adapter.getPersistenceCapabilities(access, { supportedTypes })).toMatchObject({ code: 'COMMAND_TYPES_INVALID' });
      expect(await adapter.loadManagementChanges({ access, afterRevision: 1, supportedTypes })).toMatchObject({ code: 'COMMAND_TYPES_INVALID' });
      expect(fetchImpl).not.toHaveBeenCalled();
    });
  it('recognizes disabled movement history but drops expired enabled admission on outage', async () => {
    let tick = 0;
    const fetchImpl = vi.fn().mockResolvedValueOnce(response({ ok: true, checkpoint, commands: descriptors(transport.commandTypes, false) }))
      .mockResolvedValueOnce(response({ ok: false }, 503, { 'retry-after': '1' }));
    const adapter = client({ fetchImpl, nowMs: () => tick });
    expect((await adapter.getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes })).commands.types['session.move'])
      .toEqual({ enabled: false, onlineOnly: true }); tick = 15_000;
    expect(await adapter.getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes }))
      .toMatchObject({ ok: false, commands: null, httpStatus: 503, retryAfterMs: 1000 });
  });
});

describe('movement transport composed with authoritative memory services', () => {
  const require = createRequire(import.meta.url);
  let connection, store, moveService, correctionService, guards;
  beforeAll(() => {
    const admin = require('../apps/api/src/services/firebaseAdmin.js');
    guards = ['getAdminApp', 'getAdminSdk', 'readServiceAccount'].map(key => vi.spyOn(admin, key).mockImplementation(() => { throw Error('Movement transport tests cannot select a provider.'); }));
    connection = require('../apps/api/src/db/connection.js');
    if (connection.getDatabaseStatus().mode !== 'memory-test') throw Error('Memory datastore required before service imports.');
    store = require('../apps/api/src/db/state.js');
    moveService = require('../apps/api/src/sessionMoveCommandService.js');
    correctionService = require('../apps/api/src/sessionSeatCorrectionCommandService.js');
  });
  beforeEach(async () => {
    vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', accountKey); vi.stubEnv('ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS', accountKey);
    vi.stubEnv('ORBIT_MANAGEMENT_SEAT_CORRECTION_ACCOUNTS', accountKey);
    await connection.resetDatabaseForTests(); await store.saveState(source(), { expectedRevision: 0, mutationId: 'movement-transport-seed' });
  });
  afterAll(() => { for (const guard of guards) { expect(guard).not.toHaveBeenCalled(); guard.mockRestore(); } });
  const execute = command => command.type === 'session.move'
    ? moveService.executeRegisteredSessionMove(command, accountKey, { nowMs: () => Date.parse(now) })
    : correctionService.executeRegisteredSessionSeatCorrection(command, accountKey, { nowMs: () => Date.parse(now) });
  const cancel = command => command.type === 'session.move'
    ? moveService.cancelRegisteredSessionMove(command, accountKey, command.operationId)
    : correctionService.cancelRegisteredSessionSeatCorrection(command, accountKey, command.operationId);

  it.each([moveCommand(), correctionCommand()])('replays original $type after a lost response and transport restart with one canonical effect', async command => {
    const state = source(); state.playerLedger = Array.from({ length: 4000 }, (_, index) => ({ id: `history-${index}`, type: 'Check-In', playerName: 'Retained', timestamp: old, note: '保留♠'.repeat(60) }));
    state.playerSessions[0].manualEdits.notes = 'x'.repeat(20_000);
    expect(Buffer.byteLength(JSON.stringify(state.playerLedger))).toBeGreaterThan(2_000_000);
    await store.saveState(state, { expectedRevision: 1, mutationId: 'movement-history' });
    const bodies = []; let lose = true;
    const request = async (_path, options) => { bodies.push(JSON.stringify(options.body)); const result = await execute(options.body);
      if (lose) { lose = false; return { ok: false, code: 'ORBIT_API_UNAVAILABLE', httpStatus: 0 }; } return result; };
    expect(await transport.createManagementCommandTransport({ request }).executeManagementCommand({ access, command })).toMatchObject({ ok: false });
    const confirmed = await transport.createManagementCommandTransport({ request }).executeManagementCommand({ access, command });
    expect(confirmed).toMatchObject({ ok: true, status: 'committed', duplicate: true, operationId: command.operationId, revision: 3 });
    expect(new Set(bodies).size).toBe(1); expect(Buffer.byteLength(bodies[0])).toBeLessThan(16_384);
    const after = await store.loadState(accountKey); expect(after.revision).toBe(3); expect(after.state.playerLedger).toEqual(state.playerLedger);
    expect(after.state.buyIns).toEqual(state.buyIns); expect(after.state.timeFeeLogs).toEqual(state.timeFeeLogs);
    expect(after.state.playerSessions[0].manualEdits.notes).toBe(state.playerSessions[0].manualEdits.notes);
    expect(after.state.tableEvents).toHaveLength(command.type === 'session.move' ? 1 : 0);
    expect(after.state.correctionLog).toHaveLength(command.type === 'session.seat.correct' ? 1 : 0);
    expect(confirmed.delta.session).not.toHaveProperty('timePurchasedMinutes'); expect(confirmed.publication.status).toBe('pending');
  });

  it('resolves original receipts and cancellation while disabled, without an extra effect', async () => {
    const command = moveCommand('before-disable'); const original = await execute(command);
    vi.stubEnv('ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS', '');
    const repeated = await transport.createManagementCommandTransport({ request: async () => execute(command) }).executeManagementCommand({ access, command });
    expect(repeated).toMatchObject({ ...original, duplicate: true });
    const pending = moveCommand('cancel-disabled');
    expect(await transport.createManagementCommandTransport({ request: async () => cancel(pending) }).cancelManagementCommand({ access, command: pending }))
      .toMatchObject({ status: 'cancelled', operationId: pending.operationId });
    expect(await execute(pending)).toMatchObject({ status: 'cancelled', duplicate: true });
    expect((await store.loadState(accountKey)).revision).toBe(2);
  });

  it.each([
    ['move game', moveCommand, 'game'], ['move physical', moveCommand, 'physical'],
    ['correction game', correctionCommand, 'game'], ['correction physical', correctionCommand, 'physical']
  ])('retains a terminal conflict when %s changes logical capacity without changing the raw table', async (_name, make, changedSource) => {
    const state = source(); state.games.forEach(game => { game.maxSeats = 8; });
    state.physicalTables = [{ id: 'source-physical', maxSeats: 8 }, { id: 'target-physical', maxSeats: 8 }];
    state.sessions.forEach(table => { table.physicalTableId = `${table.id}-physical`; });
    state.playerSessions[0].seatNumber = 8;
    await store.saveState(state, { expectedRevision: 1, mutationId: `capacity-seed-${_name.replaceAll(' ', '-')}` });
    const command = make(`capacity-${_name.replaceAll(' ', '-')}`, state, 8); if (command.type === 'session.move') command.preferredSourceSeat = 8;
    const current = structuredClone(state), tableId = command.type === 'session.move' ? 'target' : 'source';
    if (changedSource === 'game') current.games.find(game => game.id === current.sessions.find(table => table.id === tableId).gameId).maxSeats = 6;
    else current.physicalTables.find(table => table.id === `${tableId}-physical`).maxSeats = 6;
    expect(current.sessions.map(table => table.maxSeats)).toEqual(state.sessions.map(table => table.maxSeats));
    await store.saveState(current, { expectedRevision: 2, mutationId: `capacity-change-${_name.replaceAll(' ', '-')}` });
    const request = vi.fn(async () => execute(command));
    const result = await transport.createManagementCommandTransport({ request }).executeManagementCommand({ access, command });
    expect(result).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT', revision: 3 });
    expect(result).not.toHaveProperty('delta');
    expect(await transport.createManagementCommandTransport({ request }).executeManagementCommand({ access, command }))
      .toMatchObject({ ...result, duplicate: true });
    const after = await store.loadState(accountKey); expect(after.revision).toBe(3);
    expect(after.state.playerSessions).toEqual(current.playerSessions); expect(after.state.tableEvents).toEqual(current.tableEvents);
    expect(after.state.correctionLog).toEqual(current.correctionLog);
  });

  it('carries a bounded normalization recipe through lost-ACK replay and a second move without reflowing the remaining raw peer', async () => {
    const state = source();
    state.playerSessions = [{ ...state.playerSessions[0], seatNumber: 1 }, { ...state.playerSessions[1], id: 'remaining', seatNumber: undefined }];
    delete state.playerSessions[1].seatNumber;
    await store.saveState(state, { expectedRevision: 1, mutationId: 'two-step-raw-source' });
    const first = moveCommand('two-step-first', state); first.preferredSourceSeat = 1;
    let lost = true; const bodies = [];
    const request = async (_path, options) => { bodies.push(JSON.stringify(options.body)); const result = await execute(options.body);
      if (lost) { lost = false; return { ok: false, httpStatus: 0, code: 'ORBIT_API_UNAVAILABLE' }; } return result; };
    expect(await transport.createManagementCommandTransport({ request }).executeManagementCommand({ access, command: first })).toMatchObject({ ok: false });
    const receipt = await transport.createManagementCommandTransport({ request }).executeManagementCommand({ access, command: first });
    expect(receipt).toMatchObject({ status: 'committed', duplicate: true, revision: 3, delta: { normalization: { protocol: 'management-seat-slots-v1', tableIds: ['source', 'target'] } } });
    expect(new Set(bodies).size).toBe(1);
    const afterFirst = (await store.loadState(accountKey)).state, remaining = afterFirst.playerSessions.find(row => row.id === 'remaining');
    expect(remaining.seatNumber).toBe(2);
    expect(Object.fromEntries(Object.entries(remaining).filter(([key]) => key !== 'seatNumber')))
      .toEqual(Object.fromEntries(Object.entries(state.playerSessions[1]).filter(([key]) => key !== 'seatNumber')));
    const second = { ...base('session.move', 'two-step-second'), playerSessionId: 'remaining', targetTableId: 'target', preferredSourceSeat: 2,
      precondition: { session: observation(remaining), sourceTable: tableObservation(afterFirst.sessions.find(row => row.id === 'source'), afterFirst),
        targetTable: tableObservation(afterFirst.sessions.find(row => row.id === 'target'), afterFirst) } };
    const confirmed = await transport.createManagementCommandTransport({ request: async () => execute(second) }).executeManagementCommand({ access, command: second });
    expect(confirmed).toMatchObject({ status: 'committed', revision: 4, delta: { session: { id: 'remaining', tableId: 'target', seatNumber: 2 } } });
    expect(confirmed.delta).not.toHaveProperty('normalization');
    const final = await store.loadState(accountKey); expect(final.state.buyIns).toEqual(state.buyIns); expect(final.state.playerLedger).toEqual(state.playerLedger);
    expect(final.state.playerSessions.map(row => [row.id, row.tableId, row.seatNumber])).toEqual([['moving', 'target', 1], ['remaining', 'target', 2]]);
  });

  it('withholds an original recipe and business delta after a real authoritative privacy floor advances', async () => {
    const state = source(); delete state.playerSessions[0].seatNumber;
    await store.saveState(state, { expectedRevision: 1, mutationId: 'privacy-source' });
    const command = moveCommand('private-recipe', state);
    const first = await transport.createManagementCommandTransport({ request: async () => execute(command) }).executeManagementCommand({ access, command });
    expect(first.delta).toHaveProperty('normalization');
    const current = await store.loadState(accountKey);
    await store.saveState(current.state, { expectedRevision: current.revision, mutationId: 'privacy-floor', invalidatePriorRevisions: true });
    const runtime = require('../apps/api/src/managementCommandRuntime.js');
    const request = async () => { try { return await runtime.lookupCommandReceipt(accountKey, command.operationId); }
      catch (error) { return { ok: false, code: error.code, httpStatus: error.status, checkpointRequired: error.checkpointRequired,
        operationStatus: error.operationStatus, operationId: error.operationId, revision: error.revision }; } };
    const receipt = await transport.createManagementCommandTransport({ request }).lookupManagementCommand({ access, operationId: command.operationId });
    expect(receipt).toMatchObject({ ok: false, checkpointRequired: true, operationStatus: 'committed', operationId: command.operationId, revision: first.revision });
    expect(receipt).not.toHaveProperty('delta'); expect(receipt).not.toHaveProperty('normalization');
  });
});
