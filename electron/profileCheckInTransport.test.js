import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import transport from './managementCommandTransport.cjs';
import api from './orbitApiClient.cjs';

const access = { licenseId: 'synthetic-profile-club', authorizationCode: 'synthetic-profile-key' };
const priorTime = '2026-11-04T04:00:00.000Z';
const currentTime = '2026-11-04T05:00:00.000Z';
const note = 'Checked in at club entry';
const command = (operationId = 'profile-operation', activeInterest = null) => ({
  protocol: 'management-commands-v1', accountKey: access.licenseId, operationId, type: 'profile.checkIn', profileId: 'profile-1',
  precondition: { activeSessionId: null, activeInterest }
});
const delta = (input = command()) => ({ type: 'profile.checkIn', profileId: input.profileId,
  interest: { mode: input.precondition.activeInterest ? 'updated' : 'created', record: input.precondition.activeInterest
    ? { id: input.precondition.activeInterest.id, profileId: input.profileId, gameId: input.precondition.activeInterest.gameId, status: 'Arrived', timestamp: currentTime }
    : { id: 'new-interest', profileId: input.profileId, playerName: 'Synthetic Player', gameId: 'game-1', status: 'Arrived', timestamp: currentTime,
      interestedAt: currentTime, arrivedAt: currentTime, notes: note } },
  ledgerEntry: { id: 'check-in-ledger', type: 'Check-In', profileId: input.profileId, playerName: 'Canonical Profile Name',
    gameId: input.precondition.activeInterest?.gameId ?? 'game-1', timestamp: currentTime, note }
});
const ack = (input = command()) => ({ ok: true, protocol: input.protocol, accountKey: input.accountKey, operationId: input.operationId,
  status: 'committed', revision: 2, duplicate: false, delta: delta(input), publication: { status: 'pending' } });
const response = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const checkpoint = { protocol: 'checkpoint-v1', chunkBytes: 262_144, maximumSourceBytes: 33_554_432, maximumChunks: 128, maximumEnvelopeBytes: 400_000 };
const commands = (enabled = true, profileEnabled = true) => ({ enabled, protocol: 'management-commands-v1', ...transport.commandLimits,
  types: { 'waitlist.arrive': { enabled, onlineOnly: false }, 'profile.checkIn': { enabled: profileEnabled, onlineOnly: true } } });
const client = (options = {}) => api.createOrbitApiClient({ app: { getVersion: () => 'test' },
  environment: { ORBIT_API_URL: 'http://127.0.0.1:4310' }, writeOrbitApiLog: vi.fn(),
  readLocalDatabase: () => { throw new Error('Command transport must not read a whole venue.'); },
  setTimeoutImpl: vi.fn(() => 1), clearTimeoutImpl: vi.fn(), ...options });

afterEach(() => vi.unstubAllEnvs());

describe('isolated bounded profile.checkIn Electron protocol', () => {
  it('sends the original bounded envelope with current same-tenant credentials through the existing method', async () => {
    const input = command();
    const fetchImpl = vi.fn(async () => response(ack(input)));
    expect(await client({ fetchImpl }).executeManagementCommand({ access, command: input })).toEqual(ack(input));
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:4310/management/commands');
    expect(options.body).toBe(JSON.stringify(input));
    expect(Buffer.byteLength(options.body)).toBeLessThan(16_384);
    expect(options.headers).toMatchObject({ 'x-orbit-api-key': access.authorizationCode, 'x-orbit-management-protocol': input.protocol });
  });

  it.each([
    ['wrong tenant', { ...command(), accountKey: 'other-club' }],
    ['arbitrary patches', { ...command(), patch: { playerLedger: [] } }],
    ['client clock', { ...command(), timestamp: currentTime }],
    ['client game choice', { ...command(), gameId: 'game-1' }],
    ['staff authority', { ...command(), staffRole: 'Owner' }],
    ['active session', { ...command(), precondition: { activeSessionId: 'already-seated', activeInterest: null } }],
    ['missing null precondition', { ...command(), precondition: { activeSessionId: null } }],
    ['unsupported active status', command('profile-operation', { id: 'interest', gameId: 'game', status: 'Removed', timestamp: priorTime })],
    ['unbounded profile identity', { ...command(), profileId: 'x'.repeat(129) }]
  ])('rejects %s before sending any command', async (_name, input) => {
    const request = vi.fn();
    const adapter = transport.createManagementCommandTransport({ request });
    expect(await adapter.executeManagementCommand({ access, command: input })).toMatchObject({ ok: false, code: 'COMMAND_INPUT_INVALID' });
    expect(request).not.toHaveBeenCalled();
  });

  it('accepts a minimal updated delta without transporting unchanged legacy metadata', async () => {
    const input = command('updated-profile', { id: 'old-interest', gameId: 'old-game', status: 'Interested', timestamp: priorTime });
    const result = ack(input);
    result.delta.interest.record.arrivedAt = currentTime;
    const adapter = transport.createManagementCommandTransport({ request: async () => result });
    expect(await adapter.executeManagementCommand({ access, command: input })).toEqual(result);
    expect(result.delta.interest.record).not.toHaveProperty('notes');
    expect(result.delta.interest.record).not.toHaveProperty('manualEdits');
    expect(result.delta.interest.record).not.toHaveProperty('playerName');
  });

  it.each([
    ['tenant', (value) => { value.accountKey = 'other-club'; }],
    ['operation identity', (value) => { value.operationId = 'other-operation'; }],
    ['revision', (value) => { value.revision = -1; }],
    ['profile binding', (value) => { value.delta.profileId = 'other-profile'; }],
    ['ledger amount', (value) => { value.delta.ledgerEntry.amount = 100; }],
    ['ledger type', (value) => { value.delta.ledgerEntry.type = 'Buy-In'; }],
    ['ledger date binding', (value) => { value.delta.ledgerEntry.timestamp = priorTime; }],
    ['ledger game binding', (value) => { value.delta.ledgerEntry.gameId = 'other-game'; }],
    ['ledger note', (value) => { value.delta.ledgerEntry.note = 'Client authored note'; }],
    ['created missing arrival', (value) => { delete value.delta.interest.record.arrivedAt; }],
    ['created arbitrary metadata', (value) => { value.delta.interest.record.manualEdits = { notes: priorTime }; }],
    ['wrong command discriminator', (value) => { value.delta.type = 'waitlist.arrive'; }],
    ['noop with effects', (value) => { value.noop = true; }]
  ])('refuses an invalid %s acknowledgement', async (_name, change) => {
    const result = ack(); change(result);
    const adapter = transport.createManagementCommandTransport({ request: async () => result });
    expect(await adapter.executeManagementCommand({ access, command: command() })).toMatchObject({ ok: false, code: 'COMMAND_ACK_INVALID' });
  });

  it('binds updated target/mode and refuses full unchanged records in an updated DTO', async () => {
    const input = command('updated', { id: 'existing', gameId: 'game-1', status: 'Confirmed Coming', timestamp: priorTime });
    const result = ack(input);
    const adapter = transport.createManagementCommandTransport({ request: async () => result });
    result.delta.interest.record.playerName = 'Unchanged legacy name';
    expect(await adapter.executeManagementCommand({ access, command: input })).toMatchObject({ code: 'COMMAND_ACK_INVALID' });
    delete result.delta.interest.record.playerName;
    result.delta.interest.record.id = 'other-interest';
    expect(await adapter.executeManagementCommand({ access, command: input })).toMatchObject({ code: 'COMMAND_ACK_INVALID' });
    result.delta = delta();
    expect(await adapter.executeManagementCommand({ access, command: input })).toMatchObject({ code: 'COMMAND_ACK_INVALID' });
    result.delta = delta(input); result.noop = true; delete result.delta;
    expect(await adapter.executeManagementCommand({ access, command: input })).toMatchObject({ ok: true, noop: true });
  });

  it('requests supported feed kinds and validates each event discriminator without replacing the checkpoint cursor', async () => {
    const page = { ok: true, protocol: 'management-changes-v1', accountKey: access.licenseId, afterRevision: 1,
      currentRevision: 2, nextRevision: 2, hasMore: false,
      events: [{ revision: 2, kind: 'profile.checkIn', operationId: command().operationId, delta: delta(), createdAt: currentTime }] };
    const request = vi.fn(async () => page);
    const adapter = transport.createManagementCommandTransport({ request });
    expect(await adapter.loadManagementChanges({ access, afterRevision: 1 })).toEqual(page);
    expect(request.mock.calls[0][0]).toBe('/management/changes?afterRevision=1&limit=50&supportedTypes=waitlist.arrive,profile.checkIn');
    expect(request.mock.calls[0][1].maximumResponseBytes).toBe(262_144);
    page.events[0].kind = 'waitlist.arrive';
    expect(await adapter.loadManagementChanges({ access, afterRevision: 1 })).toMatchObject({ checkpointRequired: true });
    page.events[0].kind = 'profile.checkIn'; page.events[0].delta.ledgerEntry.playerName = '♠'.repeat(3000);
    expect(await adapter.loadManagementChanges({ access, afterRevision: 1 })).toMatchObject({ checkpointRequired: true });
  });
});

describe('bounded credential-scoped command capability freshness', () => {
  it('observes per-type enable and disable at15seconds while preserving exact checkpoint limits', async () => {
    let clock = 1000;
    let profileEnabled = false;
    const fetchImpl = vi.fn(async () => response({ ok: true, checkpoint, commands: commands(true, profileEnabled) }));
    const adapter = client({ fetchImpl, nowMs: () => clock });
    expect((await adapter.getPersistenceCapabilities(access)).commands.types['profile.checkIn'].enabled).toBe(false);
    profileEnabled = true; clock += 14_999;
    expect((await adapter.getPersistenceCapabilities(access)).commands.types['profile.checkIn'].enabled).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    clock += 1;
    expect(await adapter.getPersistenceCapabilities(access)).toMatchObject({ checkpoint, commands: { types: { 'profile.checkIn': { enabled: true, onlineOnly: true } } } });
    profileEnabled = false; clock += 15_000;
    expect((await adapter.getPersistenceCapabilities(access)).commands.types['profile.checkIn'].enabled).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(fetchImpl.mock.calls.every(([url]) => new URL(url).pathname === '/state/capabilities')).toBe(true);
  });

  it('does not substitute expired support after outage/auth failure and keeps old arrival-only capability shapes', async () => {
    let clock = 0;
    let result = response({ ok: true, checkpoint, commands: commands() });
    const adapter = client({ fetchImpl: async () => result.clone(), nowMs: () => clock });
    expect((await adapter.getPersistenceCapabilities(access)).commands.types['profile.checkIn'].enabled).toBe(true);
    clock = 15_000; result = response({ ok: false, code: 'SYNTHETIC_UNAVAILABLE' }, 503, { 'retry-after': '7' });
    expect(await adapter.getPersistenceCapabilities(access)).toMatchObject({ ok: false, commands: null, checkpoint: null, httpStatus: 503, retryAfterMs: 7000 });
    clock = 1000; // A clock adjustment must not revive the expired enabled flags.
    result = response({ ok: false }, 401);
    expect(await adapter.getPersistenceCapabilities(access)).toMatchObject({ ok: false, commands: null, httpStatus: 401 });
    const oldCommands = { enabled: true, protocol: 'management-commands-v1', ...transport.commandLimits };
    result = response({ ok: true, checkpoint, commands: oldCommands });
    expect(await adapter.getPersistenceCapabilities(access)).toMatchObject({ ok: true, checkpoint, commands: oldCommands });
    expect((await adapter.getPersistenceCapabilities(access)).commands.types).toBeUndefined();
  });

  it('binds cache entries to credential and API target, coalesces parallel refreshes, and expires after clock rollback', async () => {
    let clock = 1000;
    const environment = { ORBIT_API_URL: 'http://127.0.0.1:4310' };
    const fetchImpl = vi.fn(async () => response({ ok: true, checkpoint, commands: commands() }));
    const adapter = client({ fetchImpl, environment, nowMs: () => clock });
    await Promise.all([adapter.getPersistenceCapabilities(access), adapter.getPersistenceCapabilities(access)]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await adapter.getPersistenceCapabilities({ ...access, authorizationCode: 'synthetic-revalidated-key' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    environment.ORBIT_API_URL = 'http://127.0.0.1:4311';
    await adapter.getPersistenceCapabilities(access);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    clock = 0;
    await adapter.getPersistenceCapabilities(access);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('rejects inconsistent per-type support and nonboolean negotiation success', async () => {
    for (const payload of [
      { ok: 'true', checkpoint, commands: commands() },
      { ok: true, checkpoint, commands: commands(false, true) },
      { ok: true, checkpoint, commands: { ...commands(), types: { ...commands().types, 'profile.checkIn': { enabled: true, onlineOnly: false } } } },
      { ok: true, checkpoint, commands: { ...commands(), types: { ...commands().types, 'profile.checkIn': { enabled: true, onlineOnly: true, arbitrary: {} } } } }
    ]) {
      expect((await client({ fetchImpl: async () => response(payload) }).getPersistenceCapabilities(access)).commands).toBeNull();
    }
  });
});

describe('isolated Electron transport against transactional profile service', () => {
  const require = createRequire(import.meta.url);
  const connection = require('../apps/api/src/db/connection.js');
  const state = require('../apps/api/src/db/state.js');
  const profiles = require('../apps/api/src/profileCheckInCommandService.js');
  const arrivals = require('../apps/api/src/managementCommandsService.js');
  const changes = require('../apps/api/src/db/managementChanges.js');
  const { playerDeletionMarkerPath } = require('../apps/api/src/playerDeletionGuard.js');
  const venue = () => ({ games: [{ id: 'game-1' }], sessions: [], playerSessions: [], interests: [],
    profiles: [{ id: 'profile-1', name: 'Synthetic Player', preferredGameIds: ['game-1'], notes: '♠'.repeat(700_000) }],
    playerLedger: [{ id: 'retained-ledger', type: 'Buy-In', amount: 75, playerName: 'Synthetic History', timestamp: priorTime }],
    settings: { pilotAccess: { licenseId: access.licenseId } } });
  const prepare = async (source = venue()) => {
    vi.stubEnv('ORBIT_FIRESTORE_MEMORY', 'true');
    vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', access.licenseId);
    vi.stubEnv('ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS', access.licenseId);
    await connection.resetDatabaseForTests();
    await state.saveState(source, { expectedRevision: 0, mutationId: 'synthetic-profile-seed' });
  };
  const server = async (url, options) => {
    const route = new URL(url);
    try {
      const input = options.body ? JSON.parse(options.body) : undefined;
      if (route.pathname === '/management/commands') return response(await profiles.executeProfileCheckIn(input, access.licenseId, { enablePrototype: true, nowMs: () => Date.parse(currentTime) }));
      if (route.pathname.endsWith('/receipt')) return response(await arrivals.lookupCommandReceipt(access.licenseId, route.pathname.split('/')[3]));
      if (route.pathname.endsWith('/cancel')) return response(await profiles.cancelProfileCheckIn(input, access.licenseId, input.operationId));
      return response(await changes.listManagementChanges(access.licenseId, Number(route.searchParams.get('afterRevision')), 50, Date.now(), undefined,
        route.searchParams.get('supportedTypes').split(',')));
    } catch (error) {
      return response({ ok: false, code: error.code, checkpointRequired: error.checkpointRequired, operationStatus: error.operationStatus,
        operationId: error.operationId, revision: error.revision }, error.status || 500);
    }
  };

  it('recreates transport after a lost response and retries caller-retained original bytes with one Check-In effect', async () => {
    await prepare();
    const input = command();
    const bodies = [];
    let loseResponse = true;
    const fetchImpl = vi.fn(async (url, options) => {
      bodies.push(options.body);
      const result = await server(url, options);
      if (loseResponse) { loseResponse = false; throw new Error('Synthetic response lost after durable commit.'); }
      return result;
    });
    expect(await client({ fetchImpl }).executeManagementCommand({ access, command: input })).toMatchObject({ ok: false, code: 'COMMAND_TRANSPORT_UNCONFIRMED' });
    const retained = JSON.parse(JSON.stringify(input));
    expect(await client({ fetchImpl }).executeManagementCommand({ access: { ...access, authorizationCode: 'synthetic-fresh-key' }, command: retained }))
      .toMatchObject({ ok: true, duplicate: true, revision: 2, status: 'committed' });
    expect(bodies[1]).toBe(bodies[0]);
    expect(fetchImpl.mock.calls[1][1].headers['x-orbit-api-key']).toBe('synthetic-fresh-key');
    const canonical = await state.loadState(access.licenseId);
    expect(canonical.revision).toBe(2);
    expect(canonical.state.playerLedger.filter(row => row.type === 'Check-In')).toHaveLength(1);
    expect(canonical.state.playerLedger.find(row => row.id === 'retained-ledger').amount).toBe(75);
    expect(canonical.state.profiles[0].notes).toHaveLength(700_000);
  });

  it('transports only changed fields while preserving large legacy notes/manual edits and future canonical fields', async () => {
    const source = venue();
    const interest = { id: 'legacy-interest', profileId: 'profile-1', playerName: 'Legacy name', gameId: 'game-1', status: 'Interested', timestamp: priorTime,
      interestedAt: priorTime, notes: '♠'.repeat(7000), manualEdits: { notes: '♠'.repeat(7000) }, futureCanonicalField: 'preserved' };
    source.interests.push(interest);
    await prepare(source);
    const input = command('legacy-profile', { id: interest.id, gameId: interest.gameId, status: interest.status, timestamp: interest.timestamp });
    const adapter = client({ fetchImpl: server });
    const result = await adapter.executeManagementCommand({ access, command: input });
    expect(result).toMatchObject({ ok: true, delta: { interest: { mode: 'updated', record: { id: interest.id, profileId: 'profile-1',
      gameId: 'game-1', status: 'Arrived', timestamp: currentTime, arrivedAt: currentTime } } } });
    expect(Object.keys(result.delta.interest.record).sort()).toEqual(['arrivedAt', 'gameId', 'id', 'profileId', 'status', 'timestamp']);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(8192);
    expect(await adapter.loadManagementChanges({ access, afterRevision: 1 })).toMatchObject({ ok: true, nextRevision: 2,
      events: [{ kind: 'profile.checkIn', delta: result.delta }] });
    expect((await state.loadState(access.licenseId)).state.interests[0]).toEqual({ ...interest, profileId: 'profile-1', status: 'Arrived', timestamp: currentTime, arrivedAt: currentTime });
  });

  it('retains typed tombstone conflicts and never exposes a committed private delta below the privacy floor', async () => {
    await prepare();
    const database = await connection.getDatabase();
    await database.setDocument(playerDeletionMarkerPath('profile-1'), { deleted: true });
    const adapter = client({ fetchImpl: server });
    expect(await adapter.executeManagementCommand({ access, command: command('deleted-profile') })).toMatchObject({ ok: true,
      status: 'conflict', code: 'COMMAND_PRIVACY_BLOCKED', revision: 1 });
    expect((await state.loadState(access.licenseId)).state.playerLedger).toHaveLength(1);
    await database.deleteDocument(playerDeletionMarkerPath('profile-1'));
    expect(await adapter.executeManagementCommand({ access, command: command() })).toMatchObject({ ok: true, revision: 2 });
    const canonical = await state.loadState(access.licenseId);
    await state.saveState({ ...canonical.state, profiles: [], interests: [], playerLedger: [] }, {
      expectedRevision: 2, mutationId: 'synthetic-profile-privacy', invalidatePriorRevisions: true
    });
    const receipt = await adapter.lookupManagementCommand({ access, operationId: command().operationId });
    expect(receipt).toMatchObject({ ok: false, checkpointRequired: true, operationStatus: 'committed', revision: 2 });
    expect(receipt).not.toHaveProperty('delta');
  });

  it('preserves original-ID retry guidance and the cancellation barrier across transport recreation', async () => {
    await prepare();
    const input = command('cancelled-profile');
    const first = client({ fetchImpl: server });
    expect(await first.cancelManagementCommand({ access, command: input })).toMatchObject({ ok: true, status: 'cancelled' });
    expect(await client({ fetchImpl: server }).executeManagementCommand({ access, command: input })).toMatchObject({ ok: true, status: 'cancelled', duplicate: true });
    const fetchImpl = vi.fn().mockResolvedValueOnce(response({ ok: false, code: 'MANAGEMENT_COMMAND_BUSY' }, 429, { 'retry-after': '7' })).mockImplementation(server);
    const retry = command('rate-limited-profile');
    expect(await client({ fetchImpl }).executeManagementCommand({ access, command: retry })).toMatchObject({ ok: false, httpStatus: 429, retryAfterMs: 7000 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await client({ fetchImpl }).executeManagementCommand({ access, command: retry })).toMatchObject({ ok: true, revision: 2 });
    expect(fetchImpl.mock.calls[0][1].body).toBe(fetchImpl.mock.calls[1][1].body);
    expect((await state.loadState(access.licenseId)).state.playerLedger.filter(row => row.type === 'Check-In')).toHaveLength(1);
  });
});
