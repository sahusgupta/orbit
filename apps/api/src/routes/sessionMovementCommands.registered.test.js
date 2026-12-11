import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import express from 'express';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { process.env.ORBIT_FIRESTORE_MEMORY = 'true'; });
const require = createRequire(__filename);
const { registerManagementCommandRoutes } = require('./managementCommands');
const { registerCheckpointRoutes } = require('./checkpoints');
const { requireClientAuth } = require('../http/auth');
const { handleApiError } = require('../http/middleware');
const connection = require('../db/connection');
const store = require('../db/state');
const protocol = require('../db/managementProtocol');
const { getFirebasePublisherStatus } = require('../firebasePublisher');
const { playerDeletionMarkerPath } = require('../playerDeletionGuard');
const moveService = require('../sessionMoveCommandService');
const correctionService = require('../sessionSeatCorrectionCommandService');
/** @type {typeof import('../shared/managementSeatAllocation.mjs', {with:{'resolution-mode':'import'}})} */
let allocation;
beforeAll(async () => { allocation = await import('../shared/managementSeatAllocation.mjs'); });
const accountKey = 'movement-http-club', key = 'synthetic-movement-local-only-key', old = '2026-11-04T12:00:00.000Z';
const oldTypes = ['waitlist.arrive', 'profile.checkIn', 'player.seat', 'session.time.purchase', 'session.buyIn'];
let server, baseUrl;
const source = () => ({ games: [{ id: 'original-game', name: 'Original' }, { id: 'target-game', name: 'Target' }],
  sessions: [{ id: 'source', gameId: 'original-game', label: 'Source', status: 'Running', maxSeats: 8, seatsFilled: 1, tags: [], startedAt: old },
    { id: 'target', gameId: 'target-game', label: 'Target', status: 'Forming', maxSeats: 8, seatsFilled: 0, tags: [], startedAt: '' }],
  profiles: [{ id: 'profile', name: 'Synthetic Profile', orbitPlayerId: 'orbit-player' }], interests: [],
  playerSessions: [{ id: 'moving', profileId: 'profile', playerName: 'Canonical Session Name', tableId: 'source', gameId: 'original-game', seatNumber: 2, seatedAt: old,
    timePurchasedMinutes: 60.5, timeRemainingMinutes: 10.25, lastTimeTickAt: old, timeFeeEnabled: false }],
  buyIns: [], timeFeeLogs: [], tableEvents: [], correctionLog: [], selfCheckIn: { retained: true },
  playerLedger: [{ id: 'history', type: 'Buy-In', timestamp: old, playerName: 'Synthetic Retained', amount: 75.005, note: '♠'.repeat(700_000) }],
  settings: { pilotAccess: { licenseId: accountKey }, collectionProfiles: [], defaultHourlyFee: 12 } });
const common = (type, operationId) => ({ protocol: 'management-commands-v1', accountKey, operationId, type, playerSessionId: 'moving' });
const binding = { tableId: 'source', gameId: 'original-game', profileId: 'profile', seatedAt: old, seatNumber: 2 };
const table = (index = 0) => { const state = source(), row = state.sessions[index]; return { gameId: row.gameId, status: row.status, maxSeats: row.maxSeats,
  allocationCapacity: allocation.createLogicalSeatAllocationState({ games: state.games, sessions: state.sessions, playerSessions: state.playerSessions }, [row.id]).sessions[index].maxSeats }; };
const moveCommand = (operationId = 'http-move') => ({ ...common('session.move', operationId), targetTableId: 'target', preferredSourceSeat: 2,
  precondition: { session: { ...binding }, sourceTable: table(), targetTable: table(1) } });
const correctionCommand = (operationId = 'http-correct') => ({ ...common('session.seat.correct', operationId), seatNumber: 3,
  precondition: { session: { ...binding }, table: table() } });
const request = (path, body, credential = key) => fetch(`${baseUrl}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: {
  'content-type': 'application/json', ...(credential ? { 'x-orbit-api-key': credential } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function capabilities(query = '') {
  const response = await request('/state/capabilities' + query), body = await response.json();
  if (!body || typeof body !== 'object' || !('commands' in body) || !body.commands || typeof body.commands !== 'object'
    || !('types' in body.commands) || !body.commands.types || typeof body.commands.types !== 'object' || Array.isArray(body.commands.types)) throw Error('Typed capabilities are required.');
  return { body, types: body.commands.types };
}
async function feed(query) {
  const response = await request('/management/changes?' + query), body = await response.json();
  if (!body || typeof body !== 'object' || !('events' in body) || !Array.isArray(body.events)) throw Error('A bounded event page is required.');
  return { body, events: body.events };
}
beforeEach(async () => {
  expect(connection.getDatabaseStatus()).toMatchObject({ mode: 'memory-test', durable: false }); expect(getFirebasePublisherStatus().configured).toBe(false);
  await connection.resetDatabaseForTests();
  for (const flag of ['ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', 'ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS', 'ORBIT_MANAGEMENT_PLAYER_SEAT_ACCOUNTS',
    'ORBIT_MANAGEMENT_TIME_PURCHASE_ACCOUNTS', 'ORBIT_MANAGEMENT_BUY_IN_ACCOUNTS', 'ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS', 'ORBIT_MANAGEMENT_SEAT_CORRECTION_ACCOUNTS']) vi.stubEnv(flag, '');
  vi.stubEnv('ORBIT_ALLOW_INSECURE_LOOPBACK_AUTH', 'false');
  vi.stubEnv('ORBIT_MACHINE_CREDENTIALS_JSON', JSON.stringify([
    { id: 'movement-write', key, accountKey, scopes: ['client:write'], expiresAt: '2099-01-01T00:00:00Z' },
    { id: 'movement-read', key: 'synthetic-read-only', accountKey, scopes: ['client:read'], expiresAt: '2099-01-01T00:00:00Z' },
    { id: 'movement-expired', key: 'synthetic-expired', accountKey, scopes: ['client:write'], expiresAt: '2000-01-01T00:00:00Z' },
    { id: 'movement-other', key: 'synthetic-other', accountKey: 'other-club', scopes: ['client:write'], expiresAt: '2099-01-01T00:00:00Z' }
  ]));
  await store.saveState(source(), { expectedRevision: 0, mutationId: 'seed' });
  const app = express(); app.use('/management/commands', express.json({ limit: 16_384, inflate: false })); app.use(express.json({ limit: '2mb' }));
  app.use(['/management/commands', '/management/changes', '/state'], requireClientAuth);
  registerCheckpointRoutes(app); registerManagementCommandRoutes(app); app.use(handleApiError);
  server = createServer(app).listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); if (!address || typeof address === 'string') throw Error('Expected a local fixture address.'); baseUrl = `http://127.0.0.1:${address.port}`;
});
afterEach(async () => { if (server) await new Promise(resolve => server.close(resolve)); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('seven-type server negotiation without changing older readers', () => {
  it('keeps default2 and old5 descriptors exact, with113-byte all7 CSV and independent default-off types', async () => {
    expect(Object.keys((await capabilities()).types)).toEqual(['waitlist.arrive', 'profile.checkIn']);
    const old = await capabilities(`?supportedTypes=${oldTypes.join(',')}`); expect(Object.keys(old.types)).toEqual(oldTypes);
    const csv = protocol.knownManagementCommandTypes.join(','); expect(Buffer.byteLength(csv)).toBe(113);
    const all = await capabilities(`?supportedTypes=${csv}`); expect(Object.keys(all.types)).toEqual(protocol.knownManagementCommandTypes);
    for (const [type, descriptor] of Object.entries(all.types)) expect(descriptor).toEqual({ enabled: false, onlineOnly: type !== 'waitlist.arrive' });
    vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', accountKey); vi.stubEnv('ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS', `other-club, ${accountKey} `);
    expect((await capabilities('?supportedTypes=session.move,session.seat.correct')).types).toEqual({ 'session.move': { enabled: true, onlineOnly: true }, 'session.seat.correct': { enabled: false, onlineOnly: true } });
    vi.stubEnv('ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS', accountKey.toUpperCase());
    expect((await capabilities('?supportedTypes=session.move')).types).toEqual({ 'session.move': { enabled: false, onlineOnly: true } });
  });
  it('retains strict128-byte CSV parsing for caps/feed, including arrays, unknown kinds and duplicate normalization', async () => {
    for (const prefix of ['/state/capabilities?', '/management/changes?afterRevision=1&']) for (const query of [
      'supportedTypes=', 'supportedTypes=session.move&supportedTypes=session.seat.correct', 'supportedTypes=unknown.type', 'supportedTypes=session.move,,session.seat.correct',
      `supportedTypes=${'x'.repeat(129)}`, `supportedTypes=${encodeURIComponent('♠'.repeat(43))}`]) {
      const response = await request(prefix + query); expect(response.status).toBe(400); expect(await response.json()).toMatchObject({ code: 'MANAGEMENT_COMMAND_TYPES_INVALID' });
    }
    expect((await capabilities('?supportedTypes=session.move,session.move')).types).toEqual({ 'session.move': { enabled: false, onlineOnly: true } });
    expect((await store.loadState(accountKey)).revision).toBe(1);
  });
});

describe.each([
  { type: 'session.move', make: moveCommand, flag: 'ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS' },
  { type: 'session.seat.correct', make: correctionCommand, flag: 'ORBIT_MANAGEMENT_SEAT_CORRECTION_ACCOUNTS' }
])('registered $type', ({ type, make, flag }) => {
  const enable = () => { vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', accountKey); vi.stubEnv(flag, accountKey); };
  it('requires both flags, commits once above2MB, and returns original receipt after response loss/flag disablement/publication delay', async () => {
    const command = make(); expect((await request('/management/commands', command)).status).toBe(503);
    vi.stubEnv(flag, accountKey); expect((await request('/management/commands', command)).status).toBe(503); enable();
    expect((await capabilities(`?supportedTypes=${type}`)).types).toEqual({ [type]: { enabled: true, onlineOnly: true } });
    const response = await request('/management/commands', command); expect(response.status).toBe(200); const raw = await response.text(); expect(Buffer.byteLength(raw)).toBeLessThan(8192);
    const first = JSON.parse(raw); expect(first).toMatchObject({ status: 'committed', duplicate: false, revision: 2, delta: { type } });
    const canonical = (await store.loadState(accountKey)).state; expect(canonical.playerLedger).toEqual(source().playerLedger); expect(canonical.selfCheckIn).toEqual(source().selfCheckIn);
    expect(canonical.playerSessions[0]).toMatchObject({ gameId: 'original-game', profileId: 'profile', timeRemainingMinutes: 10.25 });
    vi.stubEnv(flag, ''); vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', '');
    const database = await connection.getDatabase(); await database.updateDocument(store.publicationPath(accountKey, 2), { status: 'failed' });
    expect(await (await request('/management/commands', command)).json()).toMatchObject({ ...first, duplicate: true, publication: { status: 'failed' } });
    expect(await (await request(`/management/commands/${command.operationId}/receipt`)).json()).toMatchObject({ delta: first.delta, publication: { status: 'failed' } });
    expect(await (await request(`/management/commands/${command.operationId}/cancel`, command)).json()).toMatchObject({ status: 'committed', delta: first.delta });
    expect((await store.loadState(accountKey)).state).toEqual(canonical);
    for (const query of ['afterRevision=1', `afterRevision=1&supportedTypes=${oldTypes.join(',')}`]) {
      const page = await feed(query); expect(page.events).toMatchObject([{ revision: 2, kind: 'checkpoint-required' }]); expect(page.events[0]).not.toHaveProperty('delta');
    }
    const page = await feed(`afterRevision=1&supportedTypes=${protocol.knownManagementCommandTypes.join(',')}`);
    expect(page.events).toMatchObject([{ revision: 2, kind: type, operationId: command.operationId, delta: first.delta }]); expect(Buffer.byteLength(JSON.stringify(page.body))).toBeLessThan(262_144);
  });
  it('retains tenant client:write auth and rejects forged authority/prototype settings without a write', async () => {
    enable(); const command = make();
    for (const credential of ['', 'synthetic-expired', 'synthetic-read-only', 'synthetic-other']) {
      const expected = !credential || credential === 'synthetic-expired' ? 401 : 403;
      expect((await request('/management/commands', command, credential)).status).toBe(expected);
      expect((await request(`/management/commands/${command.operationId}/cancel`, command, credential)).status).toBe(expected);
    }
    for (const field of [{ staffRole: 'Owner' }, { playerName: 'Forged' }, { enableUnregisteredPrototype: true }, { typedFeed: false }]) expect((await request('/management/commands', { ...command, ...field })).status).toBe(400);
    expect((await request('/management/commands', { ...command, accountKey: 'other-club' })).status).toBe(403);
    expect((await request(`/management/commands/${command.operationId}/receipt`, undefined, 'synthetic-other')).status).toBe(404);
    expect((await store.loadState(accountKey)).revision).toBe(1);
  });
  it('cancels original work with flags off and atomically prevents a late inflight commit', async () => {
    const off = make('cancelled-off'); expect(await (await request('/management/commands/cancelled-off/cancel', off)).json()).toMatchObject({ status: 'cancelled', revision: 1 });
    expect(await (await request('/management/commands', off)).json()).toMatchObject({ status: 'cancelled', duplicate: true });
    enable(); const command = make('cancel-inflight'), original = store.saveState;
    vi.spyOn(store, 'saveState').mockImplementationOnce(async (state, options) => {
      expect(await (await request('/management/commands/cancel-inflight/cancel', command)).json()).toMatchObject({ status: 'cancelled' }); return original(state, options);
    });
    expect(await (await request('/management/commands', command)).json()).toMatchObject({ status: 'cancelled', duplicate: true });
    expect((await store.loadState(accountKey)).revision).toBe(1); expect((await request('/management/commands/wrong-id/cancel', command)).status).toBe(400);
  });
  it('shares immutable IDs across both movement kinds and preserves the original transaction conflict', async () => {
    enable(); const command = make('shared-id'); expect(await (await request('/management/commands', command)).json()).toMatchObject({ status: 'committed' });
    const other = type === 'session.move' ? correctionCommand(command.operationId) : moveCommand(command.operationId);
    const response = await request('/management/commands', other); expect(response.status).toBe(409); expect(await response.json()).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect((await request(`/management/commands/${command.operationId}/cancel`, other)).status).toBe(409);
    const stale = make('stale-source'); const conflicted = await (await request('/management/commands', stale)).json(); expect(conflicted).toMatchObject({ status: 'conflict' });
    if (!conflicted || typeof conflicted !== 'object' || Array.isArray(conflicted)) throw Error('An original conflict receipt is required.');
    expect(await (await request('/management/commands', stale)).json()).toMatchObject({ ...conflicted, duplicate: true });
  });
  it('enforces tombstones and redacts private original receipts after a newer privacy floor', async () => {
    enable(); const database = await connection.getDatabase(); await database.setDocument(playerDeletionMarkerPath('orbit-player'), { status: 'blocked' });
    expect(await (await request('/management/commands', make('deleted'))).json()).toMatchObject({ status: 'conflict', code: 'COMMAND_PRIVACY_BLOCKED' });
    await database.deleteDocument(playerDeletionMarkerPath('orbit-player')); const command = make('privacy');
    const first = await (await request('/management/commands', command)).json();
    if (!first || typeof first !== 'object' || !('revision' in first) || typeof first.revision !== 'number') throw Error('A committed revision is required.');
    await database.updateDocument(store.accountPath(accountKey), { minimumPublishableRevision: first.revision + 1 });
    for (const [path, body] of [[`/management/commands/${command.operationId}/receipt`, undefined], ['/management/commands', command], [`/management/commands/${command.operationId}/cancel`, command]]) {
      const response = await request(path, body); expect(response.status).toBe(409); const result = await response.json();
      expect(result).toMatchObject({ checkpointRequired: true, operationStatus: 'committed', code: 'COMMAND_CHECKPOINT_REQUIRED' }); expect(result).not.toHaveProperty('delta');
    }
  });
});

it('keeps registered same-table moves as original no-op receipts with no typed feed, revision, audit or new outbox', async () => {
  vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', accountKey); vi.stubEnv('ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS', accountKey);
  const command = moveCommand('same-table'); command.targetTableId = 'source'; command.precondition.targetTable = table();
  expect(await (await request('/management/commands', command)).json()).toMatchObject({ status: 'committed', noop: true, revision: 1 });
  vi.stubEnv('ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS', '');
  expect(await (await request('/management/commands', command)).json()).toMatchObject({ status: 'committed', noop: true, duplicate: true, revision: 1 });
  expect(await (await request('/management/commands/same-table/cancel', command)).json()).toMatchObject({ status: 'committed', noop: true });
  expect((await feed(`afterRevision=1&supportedTypes=${protocol.knownManagementCommandTypes.join(',')}`)).events).toEqual([]);
  const record = await store.loadState(accountKey); expect(record.revision).toBe(1); expect(record.state.tableEvents).toEqual([]); expect(record.state.correctionLog).toEqual([]);
  const database = await connection.getDatabase(); expect(await database.getDocument(store.publicationPath(accountKey, 2))).toBeNull();
});
it('requires explicit painted preference while preserving the raw absent source-seat observation over HTTP', async () => {
  vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', accountKey); vi.stubEnv('ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS', accountKey);
  const state = source(), moving = state.playerSessions[0]; delete moving.seatNumber;
  state.playerSessions = [{ ...moving, id: 'source-peer', profileId: 'other-profile', playerName: 'Synthetic Peer', seatNumber: 1 }, moving];
  state.sessions[0].seatsFilled = 2;
  await store.saveState(state, { expectedRevision: 1, mutationId: 'raw-absent-seat' });
  const command = moveCommand('painted-seat-http'); delete command.precondition.session.seatNumber;
  const absent = { ...command }; delete absent.preferredSourceSeat;
  expect((await request('/management/commands', absent)).status).toBe(400);
  expect(await (await request('/management/commands', command)).json()).toMatchObject({ status: 'committed', delta: { session: { seatNumber: 2 } } });
  expect(Object.hasOwn(command.precondition.session, 'seatNumber')).toBe(false);
});
it('atomically publishes a typed logical-target slot recipe while preserving raw capacity and cached event count', async () => {
  vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', accountKey); vi.stubEnv('ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS', accountKey);
  const state = source(); state.playerSessions[0].seatNumber = 1; state.games[1].maxSeats = 10;
  state.sessions[1].maxSeats = 2.5; state.sessions[1].physicalTableId = 'physical-target'; state.sessions[1].seatsFilled = 100;
  state.physicalTables = [{ id: 'physical-target', label: '  Target  ', maxSeats: 6, createdAt: old }];
  const unassigned = { ...state.playerSessions[0], id: 'unassigned', profileId: 'other-profile', playerName: 'Synthetic Unassigned', tableId: 'target', gameId: 'target-game' };
  delete unassigned.seatNumber; state.playerSessions.push(unassigned);
  await store.saveState(state, { expectedRevision: 1, mutationId: 'logical-target-setup' });
  const command = moveCommand('logical-target-http'); command.preferredSourceSeat = 1; command.precondition.session.seatNumber = 1; command.precondition.targetTable.maxSeats = 2.5;
  expect(await (await request('/management/commands', command)).json()).toMatchObject({ status: 'committed', revision: 3,
    delta: { normalization: { protocol: 'management-seat-slots-v1', tableIds: ['source', 'target'] }, session: { seatNumber: 2 }, tableEvent: { playerCount: 101 } } });
  const after = (await store.loadState(accountKey)).state; expect(after.playerSessions[1]).toEqual({ ...state.playerSessions[1], seatNumber: 1 });
  expect(after.sessions[1]).toEqual({ ...state.sessions[1], seatsFilled: 2 });
  expect(after.games).toEqual(state.games); expect(after.physicalTables).toEqual(state.physicalTables);
  expect((await feed(`afterRevision=2&supportedTypes=${protocol.knownManagementCommandTypes.join(',')}`)).events).toMatchObject([{ kind: 'session.move', delta: {
    normalization: { protocol: 'management-seat-slots-v1', tableIds: ['source', 'target'] }, session: { seatNumber: 2 } } }]);
});

it('keeps production prototype guards before receipt lookup even when registered methods and flags exist', async () => {
  vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', accountKey); vi.stubEnv('ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS', accountKey); vi.stubEnv('ORBIT_MANAGEMENT_SEAT_CORRECTION_ACCOUNTS', accountKey);
  expect(connection.getDatabaseStatus().mode).toBe('memory-test'); vi.stubEnv('NODE_ENV', 'production');
  const sentinel = vi.spyOn(store, 'loadGlobalMutationReceipt').mockImplementation(() => { throw Error('Prototype receipt lookup must not run'); });
  for (const { execute, cancel, command } of [{ execute: moveService.executeSessionMove, cancel: moveService.cancelSessionMove, command: moveCommand() },
    { execute: correctionService.executeSessionSeatCorrection, cancel: correctionService.cancelSessionSeatCorrection, command: correctionCommand() }]) {
    await expect(execute(command, accountKey, { enableUnregisteredPrototype: true })).rejects.toMatchObject({ status: 503 });
    await expect(cancel(command, accountKey, command.operationId)).rejects.toMatchObject({ status: 503 });
  }
  expect(sentinel).not.toHaveBeenCalled();
});
