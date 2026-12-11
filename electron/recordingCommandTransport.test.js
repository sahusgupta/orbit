import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import transport from './managementCommandTransport.cjs';
import api from './orbitApiClient.cjs';
import { seatProfile } from '../apps/api/src/shared/managementPlayerSeatTransition.mjs';
import { purchaseBuyIn, purchaseTime } from '../apps/api/src/shared/managementRecordingCommandTransitions.mjs';

vi.hoisted(() => { process.env.ORBIT_FIRESTORE_MEMORY = 'true'; });
const accountKey = 'synthetic-recording-club';
const access = { licenseId: accountKey, authorizationCode: 'synthetic-recording-current-key' };
const old = '2026-11-04T15:00:00.000Z', now = '2026-11-04T15:00:45.000Z', later = '2026-11-04T15:00:46.000Z';
const source = () => ({ games: [{ id: 'game', name: 'Synthetic Game' }],
  profiles: [{ id: 'profile-seat', name: 'Synthetic Seat', preferredGameIds: ['game', 'game'], gamePlayCounts: { game: 3 }, mostPlayedGameId: 'game', notes: '' },
    { id: 'profile-existing', name: 'Synthetic Existing', preferredGameIds: ['game'], gamePlayCounts: {}, mostPlayedGameId: 'game', notes: '' }],
  interests: [{ id: 'interest', profileId: 'profile-seat', playerName: 'Legacy display name', gameId: 'game', status: 'Arrived', timestamp: old,
    interestedAt: old, arrivedAt: old, notes: 'Retained notes', manualEdits: { notes: old }, futureCanonicalField: 'retained' }],
  sessions: [{ id: 'table', gameId: 'game', label: 'Synthetic Table', status: 'Forming', seatsFilled: 1, maxSeats: 8, collectionMode: 'Time', timeFeeBased: true, startedAt: '', tags: [] }],
  playerSessions: [{ id: 'existing', profileId: 'profile-existing', playerName: 'Synthetic Existing', gameId: 'game', tableId: 'table', seatNumber: 1, seatedAt: old,
    timePurchasedMinutes: 30, timeRemainingMinutes: 30, lastTimeTickAt: old, timeFeeEnabled: true, timeCreditAppliedMinutes: 0, manualEdits: { notes: old } }],
  buyIns: [], playerLedger: [], timeFeeLogs: [], tableEvents: [],
  settings: { pilotAccess: { licenseId: accountKey }, defaultHourlyFee: 12, defaultCollectionMode: 'Time', defaultEstimatedDropPerSeatHour: 0,
    collectionProfiles: [{ gameId: 'game', collectionMode: 'Time', hourlyFee: 99, estimatedDropPerSeatHour: 0 }] } });
const present = (value, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
const binding = row => present(row, ['profileId', 'tableId', 'gameId', 'seatedAt', 'leftAt']);
const timer = row => present(row, ['timePurchasedMinutes', 'timeRemainingMinutes', 'lastTimeTickAt', 'timeFeeEnabled', 'timeCreditAppliedMinutes']);
const base = (type, operationId) => ({ protocol: 'management-commands-v1', accountKey, operationId, type });
const seatCommand = (operationId = 'recording-seat') => ({ ...base('player.seat', operationId), source: 'profile-seat-picker', tableId: 'table', profileId: 'profile-seat',
  requestedSeatNumber: 2, initialTimeMinutes: 30.5, initialBuyIn: 75.25, precondition: { tableGameId: 'game', hadActiveInterest: true,
    interest: { id: 'interest', profileId: 'profile-seat', gameId: 'game', status: 'Arrived', timestamp: old }, initialTimePrice: { timeCollection: true, hourlyFee: 12 } } });
const timeCommand = (operationId = 'recording-time', row = source().playerSessions[0]) => ({ ...base('session.time.purchase', operationId), playerSessionId: row.id, minutes: 0.5,
  precondition: { session: binding(row), timer: timer(row), price: { hourlyFee: 12, timeCollection: true } } });
const buyCommand = (operationId = 'recording-buy', row = source().playerSessions[0]) => ({ ...base('session.buyIn', operationId), playerSessionId: row.id, amount: 0.005,
  note: ' explicit override ', precondition: { session: binding(row) } });
const clock = () => { let id = 0, tick = 0; return { createId: () => `recording-generated-${++id}`, nowMs: () => Date.parse(now), nowIso: () => tick++ === 0 ? now : later }; };
const transition = (command, state = source()) => (command.type === 'player.seat' ? seatProfile : command.type === 'session.time.purchase' ? purchaseTime : purchaseBuyIn)(state, command, clock());
const ack = (command, state = source()) => { const result = transition(command, state); if (!result.ok) throw Error('Synthetic transition failed.');
  return { ok: true, protocol: command.protocol, accountKey, operationId: command.operationId, status: 'committed', revision: 2, duplicate: false,
    delta: result.delta, publication: { status: 'pending' } }; };
const response = (payload, status = 200, headers = {}) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json', ...headers } });
const checkpoint = { protocol: 'checkpoint-v1', chunkBytes: 262_144, maximumSourceBytes: 33_554_432, maximumChunks: 128, maximumEnvelopeBytes: 400_000 };
const descriptors = (types = transport.commandTypes, enabled = true) => ({ protocol: 'management-commands-v1', ...transport.commandLimits, enabled,
  types: Object.fromEntries(types.map(type => [type, { enabled, onlineOnly: type !== 'waitlist.arrive' }])) });
const client = overrides => api.createOrbitApiClient({ app: { getVersion: () => 'test' }, environment: { ORBIT_API_URL: 'http://127.0.0.1:4310' },
  writeOrbitApiLog: vi.fn(), readLocalDatabase: () => { throw Error('Commands must not load or serialize a whole venue.'); },
  setTimeoutImpl: () => 1, clearTimeoutImpl: () => undefined, ...overrides });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('strict recording command wire boundaries', () => {
  it.each([seatCommand(), timeCommand(), buyCommand()])('preserves exact $type request, fractions and server DTO', async input => {
    const result = ack(input), fetchImpl = vi.fn(async () => response(result));
    expect(await client({ fetchImpl }).executeManagementCommand({ access, command: input })).toEqual(result);
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:4310/management/commands');
    expect(options.body).toBe(JSON.stringify(input));
    expect(Buffer.byteLength(options.body)).toBeLessThan(16_384);
    expect(options.headers).toMatchObject({ 'x-orbit-api-key': access.authorizationCode, 'x-orbit-management-protocol': input.protocol });
  });

  it.each([
    ['other tenant', () => ({ ...buyCommand(), accountKey: 'other' })],
    ['whole venue', () => ({ ...seatCommand(), state: source() })],
    ['staff authority', () => ({ ...buyCommand(), staffRole: 'Owner' })],
    ['client clock', () => ({ ...timeCommand(), timestamp: now })],
    ['arbitrary patch', () => ({ ...timeCommand(), patch: { playerLedger: [] } })],
    ['unknown discriminator', () => ({ ...buyCommand(), type: 'session.cashOut' })],
    ['zero seat', () => ({ ...seatCommand(), requestedSeatNumber: 0 })],
    ['fractional seat', () => ({ ...seatCommand(), requestedSeatNumber: 1.5 })],
    ['zero initial time', () => ({ ...seatCommand(), initialTimeMinutes: 0 })],
    ['undefined optional seat', () => ({ ...seatCommand(), requestedSeatNumber: undefined })],
    ['missing observed price', () => { const input = seatCommand(); delete input.precondition.initialTimePrice; return input; }],
    ['effectless observed price', () => { const input = seatCommand(); delete input.initialTimeMinutes; return input; }],
    ['zero buy-in', () => ({ ...buyCommand(), amount: 0 })],
    ['nonfinite buy-in', () => ({ ...buyCommand(), amount: Infinity })],
    ['unbounded multibyte note', () => ({ ...buyCommand(), note: '♠'.repeat(683) })],
    ['null timer observation', () => { const input = timeCommand(); input.precondition.timer.timeRemainingMinutes = null; return input; }],
    ['undefined timer observation', () => { const input = timeCommand(); input.precondition.timer.timeFeeEnabled = undefined; return input; }],
    ['unknown timer field', () => { const input = timeCommand(); input.precondition.timer.currentDisplayedBalance = 5; return input; }],
    ['undefined session lifecycle', () => { const input = buyCommand(); input.precondition.session.leftAt = undefined; return input; }]
  ])('rejects %s before any network request', async (_name, make) => {
    const request = vi.fn(), adapter = transport.createManagementCommandTransport({ request });
    expect(await adapter.executeManagementCommand({ access, command: make() })).toMatchObject({ ok: false, code: 'COMMAND_INPUT_INVALID' });
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects a complete IPC credential envelope above32KiB and preserves the snapshot guard', async () => {
    const request = vi.fn(), adapter = transport.createManagementCommandTransport({ request, hasSnapshotPending: () => true });
    expect(await adapter.executeManagementCommand({ access: { ...access, authorizationCode: 'x'.repeat(32_768) }, command: buyCommand() }))
      .toMatchObject({ code: 'COMMAND_IPC_INVALID' });
    expect(await adapter.executeManagementCommand({ access, command: buyCommand() })).toMatchObject({ code: 'SNAPSHOT_PENDING' });
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ['tenant', seatCommand, value => { value.accountKey = 'other'; }],
    ['operation', buyCommand, value => { value.operationId = 'other'; }],
    ['revision', timeCommand, value => { value.revision = -1; }],
    ['false financial noop', buyCommand, value => { value.noop = true; delete value.delta; }],
    ['wrong requested seat', seatCommand, value => { value.delta.playerSession.seatNumber = 3; }],
    ['table binding', seatCommand, value => { value.delta.table.gameId = 'other'; }],
    ['growing profile map', seatCommand, value => { value.delta.profile.gamePlayCounts = { game: 4 }; }],
    ['preference instruction', seatCommand, value => { value.delta.profile.preferredGames.deduplicate = false; }],
    ['ledger order', seatCommand, value => { value.delta.ledger.reverse(); }],
    ['ledger date', seatCommand, value => { value.delta.ledger[0].timestamp = old; }],
    ['missing initial buy-in', seatCommand, value => { value.delta.buyIn = null; }],
    ['initial buy-in amount', seatCommand, value => { value.delta.buyIn.amount += 1; value.delta.ledger[0].amount += 1; }],
    ['initial time price', seatCommand, value => { value.delta.timeFee.amount += 1; }],
    ['unchanged interest notes', seatCommand, value => { value.delta.interest.record.notes = 'Retained notes'; }],
    ['unrequested interest metadata', seatCommand, value => { value.delta.interest.record.manualEdits = { notes: old }; }],
    ['timer ID', timeCommand, value => { value.delta.session.id = 'other'; }],
    ['unrequested timer credit', timeCommand, value => { value.delta.session.timeCreditAppliedMinutes = 0; }],
    ['timer resulting purchase', timeCommand, value => { value.delta.session.timePurchasedMinutes += 1; }],
    ['time fee amount', timeCommand, value => { value.delta.timeFee.amount = 1; }],
    ['time event kind', timeCommand, value => { value.delta.tableEvent.type = 'Created'; }],
    ['time event clock', timeCommand, value => { value.delta.tableEvent.timestamp = old; }],
    ['time event identity', timeCommand, value => { value.delta.tableEvent.profileId = 'other'; }],
    ['buy-in intent amount', buyCommand, value => { value.delta.buyIn.amount = 1; value.delta.ledger.amount = 1; }],
    ['buy-in note normalization', buyCommand, value => { value.delta.buyIn.note = 'explicit override'; value.delta.ledger.note = 'explicit override'; }],
    ['buy-in profile binding', buyCommand, value => { value.delta.buyIn.profileId = 'other'; value.delta.ledger.profileId = 'other'; }],
    ['buy-in extra effect', buyCommand, value => { value.delta.table = { id: 'table', seatsFilled: 8 }; }]
  ])('retains reconciliation on malformed %s ACK', async (_name, make, mutate) => {
    const input = make(), result = ack(input); mutate(result);
    const adapter = transport.createManagementCommandTransport({ request: async () => result });
    expect(await adapter.executeManagementCommand({ access, command: input })).toMatchObject({ ok: false, code: 'COMMAND_ACK_INVALID' });
  });

  it('preserves distinct buy-in clocks and optional absent/false/zero observation fields', async () => {
    const input = buyCommand(), result = ack(input);
    expect(result.delta.buyIn.timestamp).not.toBe(result.delta.ledger.timestamp);
    const adapter = transport.createManagementCommandTransport({ request: async () => result });
    expect(await adapter.executeManagementCommand({ access, command: input })).toEqual(result);
    const initial = source(); delete initial.playerSessions[0].profileId;
    initial.playerSessions[0].timeFeeEnabled = false; initial.playerSessions[0].timePurchasedMinutes = 0;
    const time = timeCommand('absent-profile', initial.playerSessions[0]), output = ack(time, initial);
    expect(await transport.createManagementCommandTransport({ request: async () => output }).executeManagementCommand({ access, command: time })).toEqual(output);
    expect(output.delta.tableEvent).not.toHaveProperty('profileId');
  });

  it('accepts created interest lifecycle fields and another-game updated interest without unchanged metadata', async () => {
    const initial = source(); initial.interests = [];
    const input = seatCommand(); input.precondition.hadActiveInterest = false; input.precondition.interest = null;
    const result = ack(input, initial), request = vi.fn(async () => result), adapter = transport.createManagementCommandTransport({ request });
    expect(await adapter.executeManagementCommand({ access, command: input })).toEqual(result);
    delete result.delta.interest.record.arrivedAt;
    expect(await adapter.executeManagementCommand({ access, command: input })).toMatchObject({ code: 'COMMAND_ACK_INVALID' });
    const other = source(); other.interests[0].gameId = 'other-game';
    const fallback = seatCommand('fallback'); fallback.precondition.interest.gameId = 'other-game';
    const fallbackResult = ack(fallback, other);
    expect(fallbackResult.delta.interest.record.gameId).toBe('other-game');
    expect(await transport.createManagementCommandTransport({ request: async () => fallbackResult }).executeManagementCommand({ access, command: fallback })).toEqual(fallbackResult);
  });

  it('validates the full8KiB event rather than only its delta', async () => {
    const input = buyCommand(), result = ack(input);
    result.delta.buyIn.playerName = '♠'.repeat(1500); result.delta.ledger.playerName = result.delta.buyIn.playerName;
    expect(await transport.createManagementCommandTransport({ request: async () => result }).executeManagementCommand({ access, command: input }))
      .toMatchObject({ code: 'COMMAND_ACK_INVALID' });
  });
});

describe('bounded per-type negotiation and feed compatibility', () => {
  it('keeps the one-argument two-type API and separates five-type cache entries', async () => {
    const fetchImpl = vi.fn(async url => { const types = new URL(url).searchParams.get('supportedTypes')?.split(',') || transport.legacyCommandTypes;
      return response({ ok: true, checkpoint, commands: descriptors(types) }); });
    const adapter = client({ fetchImpl });
    expect(Object.keys((await adapter.getPersistenceCapabilities(access)).commands.types)).toEqual(transport.legacyCommandTypes);
    const options = { supportedTypes: [...transport.commandTypes].reverse() };
    const five = await adapter.getPersistenceCapabilities(access, options);
    expect(Object.keys(five.commands.types)).toEqual(transport.commandTypes);
    await Promise.all([adapter.getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes }), adapter.getPersistenceCapabilities(access)]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[0][0]).toBe('http://127.0.0.1:4310/state/capabilities');
    expect(fetchImpl.mock.calls[1][0]).toBe(`http://127.0.0.1:4310/state/capabilities?supportedTypes=${transport.commandTypes.join(',')}`);
    expect(fetchImpl.mock.calls.every(([, options]) => options.headers['x-orbit-management-protocol'] === 'management-commands-v1')).toBe(true);
  });

  it('accepts an old two-type response to a five-type request without inventing recording support', async () => {
    const calls = [];
    const adapter = client({ fetchImpl: async url => { calls.push(new URL(url)); return response(url.includes('/state/capabilities')
      ? { ok: true, checkpoint, commands: descriptors(transport.legacyCommandTypes) }
      : { ok: true, protocol: 'management-changes-v1', accountKey, afterRevision: 1, currentRevision: 1, nextRevision: 1, hasMore: false, events: [] }); } });
    const caps = await adapter.getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes });
    expect(caps.commands.types['player.seat']).toBeUndefined();
    expect(caps.commands.types['profile.checkIn'].enabled).toBe(true);
    await adapter.loadManagementChanges({ access, afterRevision: 1, supportedTypes: Object.keys(caps.commands.types) });
    expect(calls[1].searchParams.get('supportedTypes')).toBe('waitlist.arrive,profile.checkIn');
  });

  it('retains recognized disabled recording descriptors for historical feed reads', async () => {
    const input = buyCommand(), result = ack(input);
    const page = { ok: true, protocol: 'management-changes-v1', accountKey, afterRevision: 1, currentRevision: 2, nextRevision: 2, hasMore: false,
      events: [{ revision: 2, kind: input.type, operationId: input.operationId, delta: result.delta, createdAt: now }] };
    const fetchImpl = vi.fn(async url => response(url.includes('/state/capabilities') ? { ok: true, checkpoint, commands: descriptors(transport.commandTypes, false) } : page));
    const adapter = client({ fetchImpl }), caps = await adapter.getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes });
    expect(caps.commands.types['session.buyIn']).toEqual({ enabled: false, onlineOnly: true });
    expect(await adapter.loadManagementChanges({ access, afterRevision: 1, supportedTypes: Object.keys(caps.commands.types) })).toEqual(page);
    expect(fetchImpl.mock.calls[1][0]).toContain('supportedTypes=waitlist.arrive,profile.checkIn,player.seat,session.time.purchase,session.buyIn');
    expect(await adapter.loadManagementChanges({ access, afterRevision: 1 })).toMatchObject({ code: 'COMMAND_CHANGE_FEED_INVALID', checkpointRequired: true });
  });

  it.each([[], ['unknown'], ['session.buyIn', 'unknown'], Array(transport.commandTypes.length + 1).fill('session.buyIn'),
    Array(1), Object.assign(['session.buyIn'], { state: {} }), Object.assign(['session.buyIn'], { '-1': 'player.seat' }),
    Object.assign(['session.buyIn'], { '0.5': 'player.seat' }), Object.assign(['session.buyIn'], { NaN: 'player.seat' }), 'session.buyIn', undefined].map(supportedTypes => ({ supportedTypes })))
    ('rejects malformed explicit supportedTypes %j without a request', async ({ supportedTypes }) => {
      const fetchImpl = vi.fn(), adapter = client({ fetchImpl });
      expect(await adapter.getPersistenceCapabilities(access, { supportedTypes })).toMatchObject({ ok: false, commands: null, code: 'COMMAND_TYPES_INVALID' });
      expect(await adapter.loadManagementChanges({ access, afterRevision: 1, supportedTypes })).toMatchObject({ ok: false, code: 'COMMAND_TYPES_INVALID' });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

  it('coalesces normalized sets and expires flags by target, credential,15s and clock rollback', async () => {
    let clock = 1000, enabled = true;
    const environment = { ORBIT_API_URL: 'http://127.0.0.1:4310' };
    const fetchImpl = vi.fn(async () => response({ ok: true, checkpoint, commands: descriptors(transport.commandTypes, enabled) }));
    const adapter = client({ fetchImpl, environment, nowMs: () => clock });
    await Promise.all([adapter.getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes }),
      adapter.getPersistenceCapabilities(access, { supportedTypes: [...transport.commandTypes].reverse() })]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    enabled = false; clock += 14_999;
    expect((await adapter.getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes })).commands.enabled).toBe(true);
    clock += 1;
    expect((await adapter.getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes })).commands.enabled).toBe(false);
    await adapter.getPersistenceCapabilities({ ...access, authorizationCode: 'synthetic-fresh-key' }, { supportedTypes: transport.commandTypes });
    environment.ORBIT_API_URL = 'http://127.0.0.1:4311';
    await adapter.getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes });
    clock = 0; await adapter.getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes });
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });

  it('drops expired enabled flags on auth/outage instead of reviving cached support', async () => {
    let clock = 0;
    const fetchImpl = vi.fn().mockResolvedValueOnce(response({ ok: true, checkpoint, commands: descriptors() }))
      .mockResolvedValueOnce(response({ ok: false }, 503, { 'retry-after': '7' })).mockResolvedValueOnce(response({ ok: false }, 401));
    const adapter = client({ fetchImpl, nowMs: () => clock });
    await adapter.getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes });
    clock = 15_000;
    expect(await adapter.getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes })).toMatchObject({ ok: false, commands: null, httpStatus: 503, retryAfterMs: 7000 });
    clock = 1;
    expect(await adapter.getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes })).toMatchObject({ ok: false, commands: null, httpStatus: 401 });
  });

  it.each([
    value => { value.types['unknown'] = { enabled: true, onlineOnly: true }; },
    value => { value.types['session.buyIn'].onlineOnly = false; },
    value => { value.types['player.seat'].arbitrary = true; },
    value => { value.enabled = false; }
  ])('rejects inconsistent or unknown descriptor fields', async mutate => {
    const commands = descriptors(); mutate(commands);
    expect((await client({ fetchImpl: async () => response({ ok: true, checkpoint, commands }) })
      .getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes })).commands).toBeNull();
  });

  it('cancels a query capability response above its existing400KB response bound', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('x'.repeat(400_001))); }, cancel });
    const fetchImpl = vi.fn(async () => new Response(body));
    expect(await client({ fetchImpl }).getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes })).toMatchObject({ ok: false, commands: null, checkpoint: null });
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});

describe('recording transport against real memory transaction services', () => {
  const require = createRequire(import.meta.url);
  const connection = require('../apps/api/src/db/connection.js');
  if (connection.getDatabaseStatus().mode !== 'memory-test') throw Error('Recording tests require memory before service imports.');
  const store = require('../apps/api/src/db/state.js');
  const receipts = require('../apps/api/src/managementCommandsService.js');
  const changes = require('../apps/api/src/db/managementChanges.js');
  const protocol = require('../apps/api/src/db/managementProtocol.js');
  const seats = require('../apps/api/src/playerSeatCommandService.js');
  const times = require('../apps/api/src/sessionTimePurchaseCommandService.js');
  const buys = require('../apps/api/src/sessionBuyInCommandService.js');
  const { playerDeletionMarkerPath } = require('../apps/api/src/playerDeletionGuard.js');
  const handlers = {
    'player.seat': [seats.executeRegisteredPlayerSeat, seats.cancelRegisteredPlayerSeat],
    'session.time.purchase': [times.executeRegisteredSessionTimePurchase, times.cancelRegisteredSessionTimePurchase],
    'session.buyIn': [buys.executeRegisteredSessionBuyIn, buys.cancelRegisteredSessionBuyIn]
  };
  const prepare = async (state = source()) => {
    vi.stubEnv('ORBIT_FIRESTORE_MEMORY', 'true');
    for (const key of ['ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', 'ORBIT_MANAGEMENT_PLAYER_SEAT_ACCOUNTS',
      'ORBIT_MANAGEMENT_TIME_PURCHASE_ACCOUNTS', 'ORBIT_MANAGEMENT_BUY_IN_ACCOUNTS']) vi.stubEnv(key, accountKey);
    expect(connection.getDatabaseStatus().mode).toBe('memory-test');
    await connection.resetDatabaseForTests();
    state.profiles[0].notes = '♠'.repeat(700_000);
    state.interests[0].notes = '♣'.repeat(7000); state.interests[0].manualEdits.notes = '♦'.repeat(7000);
    state.playerLedger = [{ id: 'historical-ledger', type: 'Buy-In', playerName: 'Synthetic History', gameId: 'game', tableId: 'table', amount: 75, timestamp: old, note: 'Retained financial history' }];
    expect(Buffer.byteLength(JSON.stringify(state))).toBeGreaterThan(2_000_000);
    await store.saveState(state, { expectedRevision: 0, mutationId: 'synthetic-recording-seed' });
    return state;
  };
  const server = () => {
    let tick = 0;
    return async (url, options) => {
      const route = new URL(url);
      if (![access.authorizationCode, 'synthetic-recording-fresh-key'].includes(options.headers['x-orbit-api-key'])) return response({ ok: false, code: 'CLIENT_AUTH_FORBIDDEN' }, 403);
      try {
        const command = options.body ? JSON.parse(options.body) : undefined;
        const supportedTypes = protocol.parseSupportedCommandTypes(route.searchParams.get('supportedTypes') ?? undefined,
          route.pathname === '/state/capabilities' ? transport.legacyCommandTypes : ['waitlist.arrive']);
        if (route.pathname === '/state/capabilities') return response({ ok: true, checkpoint, commands: protocol.commandCapabilities(accountKey, process.env, supportedTypes) });
        if (route.pathname === '/management/commands') return response(await handlers[command.type][0](command, accountKey,
          { nowMs: () => Date.parse(now), nowIso: () => new Date(Date.parse(now) + tick++ * 1000).toISOString() }));
        if (route.pathname.endsWith('/receipt')) return response(await receipts.lookupCommandReceipt(accountKey, route.pathname.split('/')[3]));
        if (route.pathname.endsWith('/cancel')) return response(await handlers[command.type][1](command, accountKey, route.pathname.split('/')[3]));
        if (route.pathname === '/management/changes') return response(await changes.listManagementChanges(accountKey,
          Number(route.searchParams.get('afterRevision')), Number(route.searchParams.get('limit')), Date.now(), undefined, supportedTypes));
        throw Error('Unexpected synthetic route.');
      } catch (error) {
        return response({ ok: false, code: error.code, checkpointRequired: error.checkpointRequired,
          operationStatus: error.operationStatus, operationId: error.operationId, revision: error.revision }, error.status || 500);
      }
    };
  };

  it.each([seatCommand(), timeCommand(), buyCommand()])('recreates transport after lost $type ACK with immutable ID/body and one financial effect', async input => {
    const before = await prepare(), realServer = server(), bodies = [];
    let lose = true;
    const fetchImpl = vi.fn(async (url, options) => {
      bodies.push(options.body); const output = await realServer(url, options);
      if (lose) { lose = false; throw Error('Synthetic response lost after durable commit.'); }
      return output;
    });
    expect(await client({ fetchImpl }).executeManagementCommand({ access, command: input })).toMatchObject({ code: 'COMMAND_TRANSPORT_UNCONFIRMED' });
    const adapter = client({ fetchImpl });
    const result = await adapter.executeManagementCommand({ access: { ...access, authorizationCode: 'synthetic-recording-fresh-key' }, command: structuredClone(input) });
    expect(result).toMatchObject({ ok: true, duplicate: true, status: 'committed', revision: 2, operationId: input.operationId, delta: { type: input.type } });
    expect(bodies[0]).toBe(bodies[1]);
    expect(fetchImpl.mock.calls[1][1].headers['x-orbit-api-key']).toBe('synthetic-recording-fresh-key');
    expect(await adapter.lookupManagementCommand({ access, operationId: input.operationId })).toMatchObject({ ok: true, duplicate: true, revision: 2 });
    const canonical = await store.loadState(accountKey);
    expect(canonical.revision).toBe(2);
    expect(canonical.state.playerLedger.filter(row => row.id === 'historical-ledger')).toEqual(before.playerLedger);
    expect(canonical.state.profiles[0].notes).toHaveLength(700_000);
    expect(canonical.state.interests[0].notes).toHaveLength(7000);
    expect(canonical.state.interests[0].manualEdits).toEqual(before.interests[0].manualEdits);
    expect(canonical.state.interests[0].futureCanonicalField).toBe('retained');
    if (input.type === 'player.seat') {
      expect(canonical.state.playerSessions).toHaveLength(2); expect(canonical.state.buyIns).toHaveLength(1);
      expect(canonical.state.playerLedger).toHaveLength(3); expect(canonical.state.timeFeeLogs).toHaveLength(1);
      expect(result.delta.timeFee.amount).toBe(6.1); expect(result.delta.interest.record).not.toHaveProperty('notes');
    } else if (input.type === 'session.time.purchase') {
      expect(canonical.state.timeFeeLogs).toHaveLength(1); expect(canonical.state.tableEvents).toHaveLength(1);
      expect(canonical.state.playerLedger).toHaveLength(1); expect(canonical.state.playerSessions[0].timeRemainingMinutes).toBe(29.75);
      expect(result.delta.timeFee.amount).toBe(0.1);
    } else {
      expect(canonical.state.buyIns).toHaveLength(1); expect(canonical.state.playerLedger).toHaveLength(2);
      expect(result.delta.buyIn.amount).toBe(0.005); expect(result.delta.buyIn.timestamp).not.toBe(result.delta.ledger.timestamp);
    }
    expect(fetchImpl.mock.calls.every(([, options]) => !options.body || Buffer.byteLength(options.body) <= 16_384)).toBe(true);
    expect(fetchImpl.mock.calls.every(([url]) => !new URL(url).pathname.startsWith('/state'))).toBe(true);
  });

  it('transports all three effects in ordered feed pages and gives old two-type readers only checkpoint markers', async () => {
    await prepare(); const fetchImpl = vi.fn(server()), adapter = client({ fetchImpl });
    for (const input of [seatCommand(), timeCommand(), buyCommand()]) {
      expect(await adapter.executeManagementCommand({ access, command: input })).toMatchObject({ ok: true, status: 'committed' });
    }
    const caps = await adapter.getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes });
    const page = await adapter.loadManagementChanges({ access, afterRevision: 1, limit: 50, supportedTypes: Object.keys(caps.commands.types) });
    expect(page).toMatchObject({ ok: true, nextRevision: 4, hasMore: false });
    expect(page.events.map(event => event.kind)).toEqual(['player.seat', 'session.time.purchase', 'session.buyIn']);
    expect(page.events.every(event => Buffer.byteLength(JSON.stringify(event)) <= 8192)).toBe(true);
    const oldPage = await adapter.loadManagementChanges({ access, afterRevision: 1 });
    expect(oldPage).toMatchObject({ ok: true, nextRevision: 4 });
    expect(oldPage.events.every(event => event.kind === 'checkpoint-required' && !Object.hasOwn(event, 'delta'))).toBe(true);
    const first = await adapter.loadManagementChanges({ access, afterRevision: 1, limit: 1, supportedTypes: transport.commandTypes });
    expect(first).toMatchObject({ ok: true, nextRevision: 2, hasMore: true });
    vi.stubEnv('ORBIT_MANAGEMENT_BUY_IN_ACCOUNTS', '');
    const fresh = client({ fetchImpl: server() });
    const disabled = await fresh.getPersistenceCapabilities(access, { supportedTypes: transport.commandTypes });
    expect(disabled.commands.types['session.buyIn']).toEqual({ enabled: false, onlineOnly: true });
    expect(await fresh.loadManagementChanges({ access, afterRevision: 3, supportedTypes: Object.keys(disabled.commands.types) }))
      .toMatchObject({ ok: true, events: [{ kind: 'session.buyIn' }] });
  });

  it.each([seatCommand(), timeCommand(), buyCommand()])('keeps a cancellation receipt across $type transport restart', async input => {
    await prepare(); const fetchImpl = server();
    expect(await client({ fetchImpl }).cancelManagementCommand({ access, command: input })).toMatchObject({ ok: true, status: 'cancelled', revision: 1 });
    expect(await client({ fetchImpl }).executeManagementCommand({ access, command: input })).toMatchObject({ ok: true, status: 'cancelled', duplicate: true, revision: 1 });
    const canonical = await store.loadState(accountKey);
    expect(canonical.state.buyIns).toHaveLength(0); expect(canonical.state.timeFeeLogs).toHaveLength(0); expect(canonical.state.playerLedger).toHaveLength(1);
  });

  it('retains rate guidance and original bytes without automatic retry or a replacement operation', async () => {
    await prepare(); const fetchImpl = vi.fn().mockResolvedValueOnce(response({ ok: false, code: 'MANAGEMENT_COMMAND_BUSY' }, 429, { 'retry-after': '7' })).mockImplementation(server());
    const input = buyCommand();
    expect(await client({ fetchImpl }).executeManagementCommand({ access, command: input })).toMatchObject({ httpStatus: 429, retryAfterMs: 7000 });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(await client({ fetchImpl }).executeManagementCommand({ access, command: input })).toMatchObject({ ok: true, revision: 2 });
    expect(fetchImpl.mock.calls[0][1].body).toBe(fetchImpl.mock.calls[1][1].body);
    const changed = { ...input, amount: 1 };
    expect(await client({ fetchImpl }).executeManagementCommand({ access, command: changed })).toMatchObject({ ok: false, httpStatus: 409 });
    expect((await store.loadState(accountKey)).revision).toBe(2);
  });

  it('preserves the orphan Seated interest preparation clock separately from the new seat clock', async () => {
    const initial = source(); initial.interests[0].status = 'Seated';
    await prepare(initial);
    const input = seatCommand('orphan-seated'); input.precondition.hadActiveInterest = false; input.precondition.interest.status = 'Seated';
    const result = await client({ fetchImpl: server() }).executeManagementCommand({ access, command: input });
    expect(result).toMatchObject({ ok: true, status: 'committed', delta: { playerSession: { seatedAt: later },
      interest: { mode: 'updated', record: { id: 'interest', timestamp: now } } } });
    expect(result.delta.interest.record).not.toHaveProperty('status');
    expect(result.delta.interest.record).not.toHaveProperty('seatedAt');
  });

  it('preserves tombstone conflicts, tenant failures and privacy-floor metadata without financial deltas', async () => {
    await prepare(); const database = await connection.getDatabase(), adapter = client({ fetchImpl: server() });
    await database.setDocument(playerDeletionMarkerPath('profile-seat'), { deleted: true });
    expect(await adapter.executeManagementCommand({ access, command: seatCommand('deleted-seat') })).toMatchObject({ ok: true, status: 'conflict', code: 'COMMAND_PRIVACY_BLOCKED', revision: 1 });
    expect(await adapter.executeManagementCommand({ access: { ...access, authorizationCode: 'synthetic-other-key' }, command: buyCommand('wrong-key') }))
      .toMatchObject({ ok: false, httpStatus: 403 });
    const input = buyCommand(); expect(await adapter.executeManagementCommand({ access, command: input })).toMatchObject({ ok: true, revision: 2 });
    const canonical = await store.loadState(accountKey);
    await store.saveState({ ...canonical.state, profiles: [], interests: [], buyIns: [], playerLedger: [] }, {
      expectedRevision: 2, mutationId: 'synthetic-privacy-repair', invalidatePriorRevisions: true
    });
    const receipt = await adapter.lookupManagementCommand({ access, operationId: input.operationId });
    expect(receipt).toMatchObject({ ok: false, checkpointRequired: true, operationStatus: 'committed', revision: 2 });
    expect(receipt).not.toHaveProperty('delta');
  });
});
