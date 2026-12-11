import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { process.env.ORBIT_FIRESTORE_MEMORY = 'true'; });
const require = createRequire(__filename);
const { registerManagementCommandRoutes } = require('./managementCommands');
const { registerCheckpointRoutes } = require('./checkpoints');
const { requireClientAuth } = require('../http/auth');
const { handleApiError } = require('../http/middleware');
const connection = require('../db/connection');
const stateStore = require('../db/state');
const { getFirebasePublisherStatus } = require('../firebasePublisher');
const { withBoundedStateAllocation } = require('../db/stateResourceBudget');
const { knownManagementCommandTypes } = require('../db/managementProtocol');
const { playerDeletionMarkerPath } = require('../playerDeletionGuard');
const { executeRegisteredPlayerSeat } = require('../playerSeatCommandService');
const accountKey = 'recording-http-club', key = 'synthetic-recording-local-only-key', old = '2026-11-04T15:00:00.000Z';
let server, baseUrl;
const source = () => ({ games: [{ id: 'game', name: 'Game' }], sessions: [{ id: 'table', gameId: 'game', label: 'Table', status: 'Forming', maxSeats: 8, seatsFilled: 1,
  startedAt: '', collectionMode: 'Time', timeFeeBased: true, tags: [] }],
  profiles: [{ id: 'seat-profile', name: 'Synthetic Seat', preferredGameIds: ['game'], gamePlayCounts: {} }, { id: 'existing-profile', name: 'Synthetic Existing', preferredGameIds: ['game'] }],
  interests: [{ id: 'interest', profileId: 'seat-profile', playerName: 'Synthetic Seat', gameId: 'game', status: 'Arrived', timestamp: old, interestedAt: old, arrivedAt: old, notes: 'retained' }],
  playerSessions: [{ id: 'existing-session', profileId: 'existing-profile', playerName: 'Synthetic Existing', gameId: 'game', tableId: 'table', seatNumber: 1,
    seatedAt: old, timePurchasedMinutes: 60, timeRemainingMinutes: 60, lastTimeTickAt: old, timeFeeEnabled: false }],
  buyIns: [], timeFeeLogs: [], tableEvents: [], playerLedger: [{ id: 'retained-history', type: 'Buy-In', timestamp: old, playerName: 'Historical Synthetic', note: '♠'.repeat(700_000) }],
  settings: { pilotAccess: { licenseId: accountKey }, collectionProfiles: [], defaultHourlyFee: 12, defaultCollectionMode: 'Time', defaultEstimatedDropPerSeatHour: 0 } });
const base = (type, operationId) => ({ protocol: 'management-commands-v1', accountKey, operationId, type });
const binding = { profileId: 'existing-profile', tableId: 'table', gameId: 'game', seatedAt: old };
const seatCommand = (operationId = 'http-seat') => ({ ...base('player.seat', operationId), source: 'profile-seat-picker', tableId: 'table', profileId: 'seat-profile', requestedSeatNumber: 2,
  initialBuyIn: 75.25, initialTimeMinutes: 30.5, precondition: { tableGameId: 'game', hadActiveInterest: true,
    interest: { id: 'interest', profileId: 'seat-profile', gameId: 'game', status: 'Arrived', timestamp: old }, initialTimePrice: { timeCollection: true, hourlyFee: 12 } } });
const timeCommand = (operationId = 'http-time') => ({ ...base('session.time.purchase', operationId), playerSessionId: 'existing-session', minutes: 0.5,
  precondition: { session: { ...binding }, timer: { timePurchasedMinutes: 60, timeRemainingMinutes: 60, lastTimeTickAt: old, timeFeeEnabled: false }, price: { timeCollection: true, hourlyFee: 12 } } });
const buyCommand = (operationId = 'http-buy') => ({ ...base('session.buyIn', operationId), playerSessionId: 'existing-session', amount: 0.005, note: 'Explicit local note', precondition: { session: { ...binding } } });
const request = (path, body, credential = key) => fetch(`${baseUrl}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: {
  'content-type': 'application/json', ...(credential ? { 'x-orbit-api-key': credential } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function capabilities(path) {
  const body = await (await request(path)).json();
  if (!body || typeof body !== 'object' || !('commands' in body) || !body.commands || typeof body.commands !== 'object'
    || !('types' in body.commands) || !body.commands.types || typeof body.commands.types !== 'object' || Array.isArray(body.commands.types)) throw Error('Typed command capabilities are required.');
  return { commands: body.commands, types: body.commands.types };
}
async function feed(path) {
  const body = await (await request(path)).json();
  if (!body || typeof body !== 'object' || !('events' in body) || !Array.isArray(body.events)) throw Error('An event page is required.');
  return { body, events: body.events };
}
beforeEach(async () => {
  expect(connection.getDatabaseStatus()).toMatchObject({ mode: 'memory-test', durable: false });
  expect(getFirebasePublisherStatus().configured).toBe(false);
  await connection.resetDatabaseForTests();
  for (const flag of ['ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', 'ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS', 'ORBIT_MANAGEMENT_PLAYER_SEAT_ACCOUNTS', 'ORBIT_MANAGEMENT_TIME_PURCHASE_ACCOUNTS', 'ORBIT_MANAGEMENT_BUY_IN_ACCOUNTS']) vi.stubEnv(flag, '');
  vi.stubEnv('ORBIT_ALLOW_INSECURE_LOOPBACK_AUTH', 'false');
  vi.stubEnv('ORBIT_MACHINE_CREDENTIALS_JSON', JSON.stringify([
    { id: 'recording-write', key, accountKey, scopes: ['client:write'], expiresAt: '2099-01-01T00:00:00Z' },
    { id: 'recording-read', key: 'read-only', accountKey, scopes: ['client:read'], expiresAt: '2099-01-01T00:00:00Z' },
    { id: 'recording-expired', key: 'expired', accountKey, scopes: ['client:write'], expiresAt: '2000-01-01T00:00:00Z' },
    { id: 'recording-other', key: 'other-tenant', accountKey: 'other-club', scopes: ['client:write'], expiresAt: '2099-01-01T00:00:00Z' }
  ]));
  await stateStore.saveState(source(), { expectedRevision: 0, mutationId: 'seed' });
  const app = express();
  app.use('/management/commands', express.json({ limit: 16_384, inflate: false })); app.use(express.json({ limit: '2mb' }));
  app.use(['/management/commands', '/management/changes', '/state'], requireClientAuth);
  registerCheckpointRoutes(app); registerManagementCommandRoutes(app); app.use(handleApiError);
  server = createServer(app).listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); if (!address || typeof address === 'string') throw Error('A local server address is required.');
  baseUrl = `http://127.0.0.1:${address.port}`;
});
afterEach(async () => { if (server) await new Promise((resolve) => server.close(resolve)); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('backward-compatible five-type HTTP negotiation', () => {
  it('keeps the default two descriptors and returns only explicitly requested known descriptors, including disabled types', async () => {
    const defaults = await capabilities('/state/capabilities'); expect(Object.keys(defaults.types)).toEqual(['waitlist.arrive', 'profile.checkIn']);
    const all = await capabilities(`/state/capabilities?supportedTypes=${knownManagementCommandTypes.join(',')}`);
    expect(Object.keys(all.types)).toEqual(knownManagementCommandTypes);
    for (const [type, descriptor] of Object.entries(all.types)) expect(descriptor).toEqual({ enabled: false, onlineOnly: type !== 'waitlist.arrive' });
    const one = await capabilities('/state/capabilities?supportedTypes=session.buyIn,session.buyIn');
    expect(one.types).toEqual({ 'session.buyIn': { enabled: false, onlineOnly: true } });
    const m3 = await capabilities('/state/capabilities?supportedTypes=waitlist.arrive,profile.checkIn');
    expect(m3.commands).toEqual(defaults.commands);
  });
  it('rejects unknown, empty, repeated-query arrays and oversized type lists on capabilities and feed without affecting authority', async () => {
    for (const path of ['/state/capabilities?', '/management/changes?afterRevision=1&']) {
      for (const query of ['supportedTypes=', 'supportedTypes=unknown.type', 'supportedTypes=player.seat,,session.buyIn', `supportedTypes=${'x'.repeat(129)}`, 'supportedTypes=player.seat&supportedTypes=session.buyIn']) {
        const response = await request(path + query); expect(response.status).toBe(400); expect(await response.json()).toMatchObject({ code: 'MANAGEMENT_COMMAND_TYPES_INVALID' });
      }
    }
    expect((await stateStore.loadState(accountKey)).revision).toBe(1);
  });
});

it('preserves distinct preparation/seat clocks for an orphan Seated interest in the registered service', async () => {
  vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', accountKey); vi.stubEnv('ORBIT_MANAGEMENT_PLAYER_SEAT_ACCOUNTS', accountKey);
  const original = source(); original.interests[0].status = 'Seated'; original.interests[0].notes = '';
  await stateStore.saveState(original, { expectedRevision: 1, mutationId: 'orphan-setup' });
  const command = seatCommand('orphan-clocks'); command.precondition.hadActiveInterest = false; command.precondition.interest.status = 'Seated';
  let calls = 0; const times = ['2026-11-04T15:01:00.000Z', '2026-11-04T15:01:00.001Z'];
  const result = await executeRegisteredPlayerSeat(command, accountKey, { nowIso: () => times[calls++] });
  expect(calls).toBe(2); expect(result).toMatchObject({ status: 'committed', delta: { playerSession: { seatedAt: times[1] },
    interest: { mode: 'updated', record: { id: 'interest', gameId: 'game', timestamp: times[0], notes: 'Checked in from table seat picker' } } } });
  expect(result.delta.interest.record).not.toHaveProperty('seatedAt');
});

describe.each([
  { type: 'player.seat', make: seatCommand, flag: 'ORBIT_MANAGEMENT_PLAYER_SEAT_ACCOUNTS', profileId: 'seat-profile' },
  { type: 'session.time.purchase', make: timeCommand, flag: 'ORBIT_MANAGEMENT_TIME_PURCHASE_ACCOUNTS', profileId: 'existing-profile' },
  { type: 'session.buyIn', make: buyCommand, flag: 'ORBIT_MANAGEMENT_BUY_IN_ACCOUNTS', profileId: 'existing-profile' }
])('registered $type', ({ type, make, flag, profileId }) => {
  const enable = () => { vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', accountKey); vi.stubEnv(flag, accountKey); };
  it('requires both flags, commits the bounded original result once, and replays while flags/publication are delayed or disabled', async () => {
    const command = make(); expect((await request('/management/commands', command)).status).toBe(503);
    vi.stubEnv(flag, accountKey); expect((await request('/management/commands', command)).status).toBe(503);
    enable();
    expect(Object.keys((await capabilities('/state/capabilities')).types)).toEqual(['waitlist.arrive', 'profile.checkIn']);
    const caps = await capabilities(`/state/capabilities?supportedTypes=${type}`); expect(caps.types).toEqual({ [type]: { enabled: true, onlineOnly: true } });
    const response = await request('/management/commands', command); expect(response.status).toBe(200); const raw = await response.text();
    expect(Buffer.byteLength(raw)).toBeLessThan(8192); const first = JSON.parse(raw); expect(first).toMatchObject({ status: 'committed', duplicate: false, revision: 2, delta: { type } });
    const canonical = (await stateStore.loadState(accountKey)).state; expect(canonical.playerLedger.at(-1)).toEqual(source().playerLedger[0]);
    vi.stubEnv(flag, ''); vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', '');
    const database = await connection.getDatabase(); await database.updateDocument(stateStore.publicationPath(accountKey, 2), { status: 'failed' });
    expect(await (await request('/management/commands', command)).json()).toMatchObject({ status: 'committed', duplicate: true, revision: 2, delta: first.delta, publication: { status: 'failed' } });
    expect(await (await request(`/management/commands/${command.operationId}/receipt`)).json()).toMatchObject({ delta: first.delta, publication: { status: 'failed' } });
    expect(await (await request(`/management/commands/${command.operationId}/cancel`, command)).json()).toMatchObject({ status: 'committed', delta: first.delta });
    expect((await stateStore.loadState(accountKey)).state).toEqual(canonical);
    const m3 = await feed('/management/changes?afterRevision=1&supportedTypes=waitlist.arrive,profile.checkIn');
    expect(m3.events).toMatchObject([{ revision: 2, kind: 'checkpoint-required' }]); expect(m3.events[0]).not.toHaveProperty('delta');
    expect((await feed('/management/changes?afterRevision=1')).events).toEqual(m3.events);
    const page = await feed(`/management/changes?afterRevision=1&supportedTypes=${knownManagementCommandTypes.join(',')}`);
    expect(page.events).toMatchObject([{ revision: 2, kind: type, delta: first.delta }]); expect(Buffer.byteLength(JSON.stringify(page.body))).toBeLessThan(262_144);
  });
  it('uses tenant client:write auth and rejects forged authority/tenant/prototype fields without executing', async () => {
    enable(); const command = make();
    for (const credential of ['', 'expired', 'read-only', 'other-tenant']) expect((await request('/management/commands', command, credential)).status).toBe(credential === '' || credential === 'expired' ? 401 : 403);
    for (const credential of ['', 'expired', 'read-only', 'other-tenant']) expect((await request(`/management/commands/${command.operationId}/cancel`, command, credential)).status).toBe(credential === '' || credential === 'expired' ? 401 : 403);
    expect((await request('/management/commands', { ...command, accountKey: 'other-club' })).status).toBe(403);
    for (const forged of [{ staffRole: 'Owner' }, { playerName: 'Forged' }, { enableUnregisteredPrototype: true }]) expect((await request('/management/commands', { ...command, ...forged })).status).toBe(400);
    expect((await stateStore.loadState(accountKey)).revision).toBe(1);
  });
  it('cancels retained work while flags are off and atomically prevents a late in-flight command from committing', async () => {
    const before = make('cancelled-off'); expect(await (await request('/management/commands/cancelled-off/cancel', before)).json()).toMatchObject({ status: 'cancelled' });
    expect(await (await request('/management/commands', before)).json()).toMatchObject({ status: 'cancelled', duplicate: true });
    enable(); const command = make('inflight'); const save = stateStore.saveState;
    vi.spyOn(stateStore, 'saveState').mockImplementationOnce(async (state, options) => {
      expect(await (await request('/management/commands/inflight/cancel', command)).json()).toMatchObject({ status: 'cancelled' }); return save(state, options);
    });
    expect(await (await request('/management/commands', command)).json()).toMatchObject({ status: 'cancelled', duplicate: true });
    expect((await stateStore.loadState(accountKey)).revision).toBe(1);
    expect((await request('/management/commands/different-id/cancel', command)).status).toBe(400);
  });
  it('shares the immutable operation namespace across all types and retries unrelated CAS without dropping the concurrent state', async () => {
    enable(); const command = make(); const save = stateStore.saveState;
    vi.spyOn(stateStore, 'saveState').mockImplementationOnce(async (state, options) => { const current = await stateStore.loadState(accountKey);
      await save({ ...current.state, unrelated: 'preserved' }, { expectedRevision: current.revision, mutationId: 'unrelated' }); return save(state, options); });
    expect(await (await request('/management/commands', command)).json()).toMatchObject({ status: 'committed', revision: 3 });
    expect((await stateStore.loadState(accountKey)).state.unrelated).toBe('preserved');
    const other = type === 'session.buyIn' ? seatCommand(command.operationId) : buyCommand(command.operationId);
    const reuse = await request('/management/commands', other); expect(reuse.status).toBe(409); expect(await reuse.json()).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect((await request(`/management/commands/${command.operationId}/cancel`, other)).status).toBe(409);
  });
  it('honors deletion markers and redacts an original receipt after a newer privacy floor without returning a historical delta', async () => {
    enable(); const database = await connection.getDatabase(); await database.setDocument(playerDeletionMarkerPath(profileId), { status: 'blocked' });
    expect(await (await request('/management/commands', make('blocked'))).json()).toMatchObject({ status: 'conflict', code: 'COMMAND_PRIVACY_BLOCKED' });
    await database.deleteDocument(playerDeletionMarkerPath(profileId));
    const command = make('privacy-committed'); const first = await (await request('/management/commands', command)).json(); expect(first).toMatchObject({ status: 'committed' });
    if (!first || typeof first !== 'object' || !('revision' in first) || typeof first.revision !== 'number' || !Number.isSafeInteger(first.revision)) throw Error('A committed revision is required.');
    await database.updateDocument(stateStore.accountPath(accountKey), { minimumPublishableRevision: first.revision + 1 });
    for (const [path, body] of [[`/management/commands/${command.operationId}/receipt`, undefined], ['/management/commands', command], [`/management/commands/${command.operationId}/cancel`, command]]) {
      const response = await request(path, body); expect(response.status).toBe(409); const result = await response.json();
      expect(result).toMatchObject({ checkpointRequired: true, operationStatus: 'committed', code: 'COMMAND_CHECKPOINT_REQUIRED' }); expect(result).not.toHaveProperty('delta');
    }
  });
  it('returns retryable allocation and permanent storage failures without fabricating a result, then accepts the original retained command', async () => {
    enable(); const command = make();
    await withBoundedStateAllocation(async () => { const response = await request('/management/commands', command); expect(response.status).toBe(429); expect(response.headers.get('retry-after')).toBe('1'); });
    vi.spyOn(stateStore, 'saveState').mockRejectedValueOnce(Object.assign(new Error('synthetic storage limit'), { code: 'STATE_COMPRESSED_LIMIT' }));
    const permanent = await request('/management/commands', command); expect(permanent.status).toBe(413); expect(await permanent.json()).toMatchObject({ code: 'MANAGEMENT_STORAGE_LIMIT' });
    expect((await request(`/management/commands/${command.operationId}/receipt`)).status).toBe(404);
    expect(await (await request('/management/commands', command)).json()).toMatchObject({ status: 'committed', revision: 2, duplicate: false });
  });
});
