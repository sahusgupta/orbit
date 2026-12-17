import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import api from './orbitApiClient.cjs';
import local from './localStore.cjs';

const clock = () => new Date('2026-12-17T00:00:00.000Z');
const access = (account = 'cache-one') => ({
  authorized: true, authorizationCode: `synthetic-${account}-key`, licenseId: account,
  expiresAt: '2026-11-01T00:00:00.000Z', activatedAt: '2026-10-01T00:00:00.000Z', issuedTo: 'Synthetic Club'
});
const state = (notes = 'Original operator state', account = 'cache-one') => ({
  games: [], sessions: [], playerSessions: [], profiles: [{ id: 'synthetic-player', notes }],
  playerLedger: [{ id: 'retained-entry', amount: 50 }], settings: { pilotAccess: access(account) }
});
const license = (overrides = {}) => ({
  accountKey: 'cache-one', licenseId: 'cache-one', status: 'active',
  expiresAt: '2027-12-31T23:59:59.000Z', issuedTo: 'Renewed Synthetic Club', ...overrides
});
const reply = (payload, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(payload) });
const activeReply = (overrides = {}) => reply({ ok: true, managed: true, active: true, license: license(overrides) });
function deferred() {
  let resolve;
  const promise = new Promise((finish) => { resolve = finish; });
  return { promise, resolve };
}
function memoryFiles() {
  const files = new Map();
  return {
    files, existsSync: (name) => files.has(name), readFileSync: (name) => files.get(name), mkdirSync: () => {},
    writeFileSync: vi.fn((name, contents) => files.set(name, contents)),
    renameSync: vi.fn((from, to) => { files.set(to, files.get(from)); files.delete(from); })
  };
}
function durableStore(fileSystem = memoryFiles(), now = clock) {
  const store = local.createLocalStore({
    app: { getPath: () => 'synthetic-user-data' }, fileSystem, now, environment: {},
    encodeState: (value) => `encrypted-test:${Buffer.from(value).toString('base64')}`,
    decodeState: (value) => Buffer.from(value.slice('encrypted-test:'.length), 'base64').toString('utf8')
  });
  return { store, fileSystem };
}
function clientFor(store, fetchImpl) {
  return api.createOrbitApiClient({
    ...store, app: { getVersion: () => 'test' }, now: clock,
    environment: { ORBIT_API_URL: 'http://127.0.0.1:4310' }, fetchImpl,
    writeOrbitApiLog: vi.fn(), saveStateEverywhere: vi.fn(), loadStateWithFirebaseFallback: async () => null,
    setTimeoutImpl: vi.fn(() => 1), clearTimeoutImpl: vi.fn()
  });
}
const disk = ({ store, fileSystem }) => fileSystem.files.get(store.getDataPath());
function readServer(getState, getLicense = license, getRevision = () => 8) {
  return vi.fn(async (url) => {
    const pathname = new URL(url).pathname;
    if (pathname === '/license/status') return reply({ ok: true, managed: true, active: true, license: getLicense() });
    if (pathname === '/state/capabilities') return reply({ ok: true });
    if (pathname === '/state/cache-one') return reply({ ok: true, accountKey: 'cache-one', revision: getRevision(), savedAt: '2026-12-17T01:00:00.000Z', state: getState() });
    throw new Error(`Unexpected synthetic request: ${pathname}`);
  });
}
function retainPending(store) {
  const pendingState = state('Unacknowledged operator intent');
  const pending = {
    state: pendingState, accountKey: 'cache-one', expectedRevision: 7, mutationId: 'synthetic-pending-one',
    sha256: createHash('sha256').update(JSON.stringify(pendingState)).digest('hex')
  };
  store.writePendingState(pending);
  store.selectPendingTransport(pending.accountKey, pending.mutationId, 'checkpoint-v1');
  store.pausePendingState(pending.accountKey, pending.mutationId);
  store.setPendingRetryPolicy(pending.accountKey, pending.mutationId, {
    schemaVersion: 1, mutationId: pending.mutationId, sha256: pending.sha256, expectedRevision: 7,
    kind: 'auth', httpStatus: 401, failureType: 'http', attempts: 1, notBeforeMs: 123
  });
  return store.readPendingState('cache-one');
}

describe('pilot renewal native cache characterization', () => {
  it('reopens encrypted per-account state with its revision, timestamp and selected account intact', () => {
    const fixture = durableStore();
    fixture.store.writeLocalDatabase(state(), 7);
    fixture.store.writeLocalDatabase(state('Separate venue', 'cache-two'), 11);
    const before = disk(fixture);
    expect(before).not.toContain('Original operator state');
    fixture.store.closeDatabase();
    const restarted = durableStore(fixture.fileSystem).store;
    expect(restarted.readLocalDatabase('cache-one')).toEqual({ schemaVersion: 3, savedAt: clock().toISOString(), revision: 7, state: state() });
    expect(restarted.readLocalDatabase().state).toEqual(state('Separate venue', 'cache-two'));
    expect(disk(fixture)).toBe(before);
  });

  it('refuses ordinary replacement of retained intent without changing any durable pending bytes', () => {
    const fixture = durableStore();
    const pending = retainPending(fixture.store);
    const before = disk(fixture);
    expect(fixture.store.writeLocalDatabase(state('A stale refresh'), 8)).toMatchObject({ ok: false, pending: true });
    expect(disk(fixture)).toBe(before);
    fixture.store.closeDatabase();
    expect(durableStore(fixture.fileSystem).store.readPendingState('cache-one')).toEqual(pending);
  });

  it('retains the authenticated GET validation contract and never submits business state', async () => {
    const fixture = durableStore();
    fixture.store.writeLocalDatabase(state(), 7);
    const fetchImpl = vi.fn(async () => activeReply());
    const result = await clientFor(fixture.store, fetchImpl).validatePilotAccessApi(access());
    expect(result).toEqual({ ok: true, managed: true, active: true, license: license(), error: '' });
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:4310/license/status?accountKey=cache-one', expect.objectContaining({
      headers: expect.objectContaining({ 'x-orbit-api-key': 'synthetic-cache-one-key', 'x-orbit-auth-key': 'synthetic-cache-one-key' })
    }));
    expect(fetchImpl.mock.calls[0][1]).not.toHaveProperty('body');
    expect(fetchImpl.mock.calls[0][1]).not.toHaveProperty('method');
  });

  it('canonical cache characterization: returns and caches authoritative business state without rewriting the response', async () => {
    const fixture = durableStore();
    fixture.store.writeLocalDatabase(state(), 7);
    const canonical = state('Canonical server business update');
    const fetchImpl = readServer(() => canonical);
    const record = await clientFor(fixture.store, fetchImpl).loadStateFromApi('cache-one', access());
    expect(record).toMatchObject({ state: canonical, authoritative: true, revision: 8, savedAt: '2026-12-17T01:00:00.000Z' });
    expect(fixture.store.readLocalDatabase('cache-one')).toMatchObject({ revision: 8, state: canonical });
    expect(fetchImpl.mock.calls.every(([, options]) => !options.body && (options.method || 'GET') === 'GET')).toBe(true);
  });
});

describe('validated pilot renewal metadata projection', () => {
  it('durably renews only access metadata without advancing state revision, savedAt or venue selection', async () => {
    let cacheTime = clock();
    const fixture = durableStore(undefined, () => cacheTime);
    fixture.store.writeLocalDatabase(state(), 7);
    fixture.store.getDatabase().accounts['cache-one'].compatibilityMarker = 'preserve-existing-record-fields';
    fixture.store.getDatabase().reports.push({ id: 'synthetic-existing-report', deliveryStatus: 'queued' });
    fixture.store.writeLocalDatabase(state('Separate venue', 'cache-two'), 11);
    const before = JSON.parse(disk(fixture));
    cacheTime = new Date('2026-12-18T00:00:00.000Z');
    const fetchImpl = vi.fn(async () => activeReply());
    await clientFor(fixture.store, fetchImpl).validatePilotAccessApi(access());
    const after = JSON.parse(disk(fixture));
    const expected = state();
    expected.settings.pilotAccess = { ...access(), expiresAt: license().expiresAt, issuedTo: license().issuedTo, serverManaged: true };
    expect(fixture.store.readLocalDatabase('cache-one')).toEqual({ schemaVersion: 3, savedAt: clock().toISOString(), revision: 7, state: expected });
    expect(after).toEqual({ ...before, accounts: { ...before.accounts, 'cache-one': { ...before.accounts['cache-one'], stateJson: after.accounts['cache-one'].stateJson } } });
    fixture.store.closeDatabase();
    expect(durableStore(fixture.fileSystem).store.readLocalDatabase('cache-one').state).toEqual(expected);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('projects onto the latest business state and revision after an operator save during validation', async () => {
    const fixture = durableStore();
    fixture.store.writeLocalDatabase(state(), 7);
    const response = deferred();
    const validation = clientFor(fixture.store, () => response.promise).validatePilotAccessApi(access());
    fixture.store.writeLocalDatabase(state('New operator edit'), 8);
    fixture.store.writeLocalDatabase(state('Selected other venue', 'cache-two'), 12);
    const before = JSON.parse(disk(fixture));
    response.resolve(activeReply());
    await validation;
    const current = fixture.store.readLocalDatabase('cache-one');
    expect(current.revision).toBe(8);
    expect(current.state.profiles).toEqual(state('New operator edit').profiles);
    expect(current.state.settings.pilotAccess.expiresAt).toBe(license().expiresAt);
    const after = JSON.parse(disk(fixture));
    expect(after.lastOpenedAccountKey).toBe('cache-two');
    expect(after.accounts['cache-two']).toEqual(before.accounts['cache-two']);
    expect(after.accounts['cache-one'].savedAt).toBe(before.accounts['cache-one'].savedAt);
  });

  it('leaves retained pending source, hash, identity and retry metadata byte-for-byte intact across restart', async () => {
    const fixture = durableStore();
    const pending = retainPending(fixture.store);
    const before = disk(fixture);
    const writes = fixture.fileSystem.writeFileSync.mock.calls.length;
    await clientFor(fixture.store, async () => activeReply()).validatePilotAccessApi(access());
    expect(disk(fixture)).toBe(before);
    expect(fixture.fileSystem.writeFileSync).toHaveBeenCalledTimes(writes);
    fixture.store.closeDatabase();
    expect(durableStore(fixture.fileSystem).store.readPendingState('cache-one')).toEqual(pending);
  });

  it('does not rewrite pending intent retained while validation is in flight', async () => {
    const fixture = durableStore();
    fixture.store.writeLocalDatabase(state(), 7);
    const response = deferred();
    const validation = clientFor(fixture.store, () => response.promise).validatePilotAccessApi(access());
    const pending = retainPending(fixture.store);
    const before = disk(fixture);
    const writes = fixture.fileSystem.writeFileSync.mock.calls.length;
    response.resolve(activeReply());
    await validation;
    expect(disk(fixture)).toBe(before);
    expect(fixture.fileSystem.writeFileSync).toHaveBeenCalledTimes(writes);
    fixture.store.closeDatabase();
    expect(durableStore(fixture.fileSystem).store.readPendingState('cache-one')).toEqual(pending);
  });

  it('does not rewrite already-current validated metadata on repeated checks', async () => {
    const fixture = durableStore();
    fixture.store.writeLocalDatabase(state(), 7);
    const client = clientFor(fixture.store, async () => activeReply());
    await client.validatePilotAccessApi(access());
    const before = disk(fixture);
    const writes = fixture.fileSystem.writeFileSync.mock.calls.length;
    await client.validatePilotAccessApi(access());
    expect(disk(fixture)).toBe(before);
    expect(fixture.fileSystem.writeFileSync).toHaveBeenCalledTimes(writes);
  });

  it('does not apply an older response after another validation has renewed the cached access', async () => {
    const fixture = durableStore();
    fixture.store.writeLocalDatabase(state(), 7);
    const old = deferred();
    const newer = deferred();
    const fetchImpl = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(newer.promise);
    const client = clientFor(fixture.store, fetchImpl);
    const first = client.validatePilotAccessApi(access());
    const second = client.validatePilotAccessApi(access());
    newer.resolve(activeReply({ expiresAt: '2028-01-01T00:00:00.000Z' }));
    await second;
    const before = disk(fixture);
    old.resolve(activeReply());
    await first;
    expect(fixture.store.readLocalDatabase('cache-one').state.settings.pilotAccess.expiresAt).toBe('2028-01-01T00:00:00.000Z');
    expect(disk(fixture)).toBe(before);
  });

  it('ignores a late response after the cached authorization code changes', async () => {
    const fixture = durableStore();
    fixture.store.writeLocalDatabase(state(), 7);
    const response = deferred();
    const validation = clientFor(fixture.store, () => response.promise).validatePilotAccessApi(access());
    const replacement = state('New access activation');
    replacement.settings.pilotAccess.authorizationCode = 'replacement-synthetic-key';
    fixture.store.writeLocalDatabase(replacement, 8);
    const before = disk(fixture);
    response.resolve(activeReply());
    await validation;
    expect(disk(fixture)).toBe(before);
  });

  it('keeps a late account-one response scoped to account one after switching to account two', async () => {
    const fixture = durableStore();
    fixture.store.writeLocalDatabase(state(), 7);
    const response = deferred();
    const requestAccess = access();
    const validation = clientFor(fixture.store, () => response.promise).validatePilotAccessApi(requestAccess);
    fixture.store.writeLocalDatabase(state('Other venue activation', 'cache-two'), 9);
    // Caller object mutation after dispatch must not change request identity.
    Object.assign(requestAccess, access('cache-two'));
    const before = JSON.parse(disk(fixture));
    response.resolve(activeReply());
    await validation;
    const after = JSON.parse(disk(fixture));
    expect(after.lastOpenedAccountKey).toBe('cache-two');
    expect(after.accounts['cache-two']).toEqual(before.accounts['cache-two']);
    expect(fixture.store.readLocalDatabase('cache-one').state.settings.pilotAccess.expiresAt).toBe(license().expiresAt);
    expect(fixture.store.readLocalDatabase().state.settings.pilotAccess).toEqual(access('cache-two'));
  });

  it.each([
    ['401', () => reply({ ok: true, managed: true, active: true, license: license() }, 401)],
    ['403', () => reply({ ok: true, managed: true, active: true, license: license() }, 403)],
    ['non-200 success', () => reply({ ok: true, managed: true, active: true, license: license() }, 201)],
    ['unsuccessful payload', () => reply({ ok: false, managed: true, active: true, license: license() })],
    ['unmanaged payload', () => reply({ ok: true, managed: false, active: true, license: license() })],
    ['inactive payload', () => reply({ ok: true, managed: true, active: false, license: license() })],
    ['missing explicit success', () => reply({ managed: true, active: true, license: license() })],
    ['wrong account', () => activeReply({ accountKey: 'cache-two' })],
    ['wrong license', () => activeReply({ licenseId: 'cache-two' })],
    ['revoked license', () => activeReply({ status: 'revoked' })],
    ['invalid expiry', () => activeReply({ expiresAt: 'invalid-date' })],
    ['expired license', () => activeReply({ expiresAt: '2026-12-01T00:00:00.000Z' })],
    ['transport failure', () => { throw new Error('Synthetic timeout'); }]
  ])('never changes cached metadata for %s', async (_case, response) => {
    const fixture = durableStore();
    fixture.store.writeLocalDatabase(state(), 7);
    const before = disk(fixture);
    await clientFor(fixture.store, async () => response()).validatePilotAccessApi(access());
    expect(disk(fixture)).toBe(before);
  });

  it.each(['missing', 'invalid cached expiry', 'unauthorized cache', 'wrong cached key'])('preserves the validation contract when %s prevents safe cache renewal', async (reason) => {
    const fixture = durableStore();
    if (reason !== 'missing') {
      const cached = state();
      if (reason === 'invalid cached expiry') cached.settings.pilotAccess.expiresAt = 'invalid-date';
      if (reason === 'unauthorized cache') cached.settings.pilotAccess.authorized = false;
      if (reason === 'wrong cached key') cached.settings.pilotAccess.authorizationCode = 'unrelated-synthetic-key';
      fixture.store.writeLocalDatabase(cached, 7);
    }
    const before = disk(fixture);
    expect(await clientFor(fixture.store, async () => activeReply()).validatePilotAccessApi(access())).toMatchObject({ ok: true, active: true });
    expect(disk(fixture)).toBe(before);
  });

  it('leaves the prior in-memory and durable record intact if the metadata write fails', async () => {
    const fixture = durableStore();
    fixture.store.writeLocalDatabase(state(), 7);
    const before = disk(fixture);
    fixture.fileSystem.renameSync.mockImplementationOnce(() => { throw new Error('Synthetic atomic rename failure'); });
    expect(await clientFor(fixture.store, async () => activeReply()).validatePilotAccessApi(access())).toMatchObject({ ok: true, active: true });
    expect(disk(fixture)).toBe(before);
    expect(fixture.store.readLocalDatabase('cache-one').state).toEqual(state());
  });

  it('keeps successful server validation independent of unreadable local cache data', async () => {
    const fixture = durableStore();
    fixture.fileSystem.files.set(fixture.store.getDataPath(), 'synthetic-invalid-cache');
    expect(await clientFor(fixture.store, async () => activeReply()).validatePilotAccessApi(access())).toMatchObject({ ok: true, active: true });
    expect(disk(fixture)).toBe('synthetic-invalid-cache');
    expect(fixture.fileSystem.writeFileSync).not.toHaveBeenCalled();
  });
});

describe('canonical read cache access context', () => {
  it('retains fresh validated renewal across an older canonical room read and cold offline restart without changing canonical bytes', async () => {
    const fixture = durableStore();
    fixture.store.writeLocalDatabase(state(), 7);
    const canonical = state('New canonical business state');
    const canonicalSource = JSON.stringify(canonical);
    const fetchImpl = readServer(() => canonical);
    const client = clientFor(fixture.store, fetchImpl);
    await client.validatePilotAccessApi(access());
    const record = await client.loadStateFromApi('cache-one', access());
    expect(JSON.stringify(record.state)).toBe(canonicalSource);
    expect(createHash('sha256').update(JSON.stringify(record.state)).digest('hex')).toBe(createHash('sha256').update(canonicalSource).digest('hex'));
    expect(record).toMatchObject({ authoritative: true, revision: 8, source: 'api' });
    fixture.store.closeDatabase();
    const restarted = durableStore(fixture.fileSystem).store;
    const cached = restarted.readLocalDatabase('cache-one');
    expect(cached.revision).toBe(8);
    expect(cached.state).toEqual({ ...canonical, settings: { ...canonical.settings, pilotAccess: {
      ...canonical.settings.pilotAccess, expiresAt: license().expiresAt, issuedTo: license().issuedTo, serverManaged: true
    } } });
    expect(JSON.parse(disk(fixture)).lastOpenedAccountKey).toBe('cache-one');
    expect(fetchImpl.mock.calls.every(([, options]) => !options.body && (options.method || 'GET') === 'GET')).toBe(true);
  });

  it('honors a later fresh server-license shortening despite room snapshots containing older longer expirations', async () => {
    const fixture = durableStore();
    fixture.store.writeLocalDatabase(state(), 7);
    let currentLicense = license({ expiresAt: '2028-12-31T00:00:00.000Z' });
    let canonical = state('First canonical business update');
    let revision = 8;
    const client = clientFor(fixture.store, readServer(() => canonical, () => currentLicense, () => revision));
    await client.validatePilotAccessApi(access());
    await client.loadStateFromApi('cache-one', access());
    currentLicense = license({ expiresAt: '2027-01-31T00:00:00.000Z' });
    await client.validatePilotAccessApi(access());
    canonical = state('Second canonical business update');
    canonical.settings.pilotAccess = { ...canonical.settings.pilotAccess, serverManaged: true, expiresAt: '2028-12-31T00:00:00.000Z' };
    revision = 9;
    const record = await client.loadStateFromApi('cache-one', access());
    expect(record.state).toEqual(canonical);
    fixture.store.closeDatabase();
    const cached = durableStore(fixture.fileSystem).store.readLocalDatabase('cache-one');
    expect(cached.revision).toBe(9);
    expect(cached.state.profiles).toEqual(canonical.profiles);
    expect(cached.state.settings.pilotAccess.expiresAt).toBe('2027-01-31T00:00:00.000Z');
  });

  it('accepts canonical authorization-code rotation without borrowing prior managed metadata', async () => {
    const fixture = durableStore();
    fixture.store.writeLocalDatabase(state(), 7);
    const canonical = state('Canonical access rotation');
    canonical.settings.pilotAccess = { ...canonical.settings.pilotAccess, authorizationCode: 'rotated-synthetic-key', expiresAt: '2027-01-01T00:00:00.000Z' };
    const client = clientFor(fixture.store, readServer(() => canonical));
    await client.validatePilotAccessApi(access());
    expect((await client.loadStateFromApi('cache-one', access())).state).toEqual(canonical);
    expect(fixture.store.readLocalDatabase('cache-one').state).toEqual(canonical);
  });

  it.each(['not server managed', 'expired', 'invalid expiry', 'not authorized'])('does not project %s cached access onto canonical state', async (reason) => {
    const fixture = durableStore();
    const cached = state();
    cached.settings.pilotAccess.serverManaged = reason !== 'not server managed';
    cached.settings.pilotAccess.expiresAt = reason === 'invalid expiry' ? 'invalid-date' : reason === 'expired' ? '2026-01-01T00:00:00.000Z' : license().expiresAt;
    if (reason === 'not authorized') cached.settings.pilotAccess.authorized = false;
    fixture.store.writeLocalDatabase(cached, 7);
    const canonical = state('Canonical unaffected business state');
    canonical.settings.pilotAccess.expiresAt = '2027-01-01T00:00:00.000Z';
    const client = clientFor(fixture.store, readServer(() => canonical));
    expect((await client.loadStateFromApi('cache-one', access())).state).toEqual(canonical);
    expect(fixture.store.readLocalDatabase('cache-one').state).toEqual(canonical);
  });

  it('does not mutate or discard retained intent when a canonical read follows renewal', async () => {
    const fixture = durableStore();
    fixture.store.writeLocalDatabase(state(), 7);
    const fetchImpl = readServer(() => state('Must not replace pending work'));
    const client = clientFor(fixture.store, fetchImpl);
    await client.validatePilotAccessApi(access());
    const pending = retainPending(fixture.store);
    const before = disk(fixture);
    expect(await client.loadStateFromApi('cache-one', access())).toMatchObject({ authoritative: false, pending: true, state: pending.state });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(disk(fixture)).toBe(before);
  });
});
