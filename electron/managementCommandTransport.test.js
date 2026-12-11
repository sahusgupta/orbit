import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import transport from './managementCommandTransport.cjs';
import api from './orbitApiClient.cjs';

const access = { licenseId: 'synthetic-command-club', authorizationCode: 'synthetic-current-venue-key' };
const command = (operationId = 'operation-1', interestId = 'interest-1') => ({
  protocol: 'management-commands-v1', accountKey: access.licenseId, operationId,
  type: 'waitlist.arrive', interestId,
  precondition: { status: 'Interested', gameId: 'game-1', profileId: 'profile-1', timestamp: '2026-11-04T04:00:00.000Z' }
});
const delta = (input = command()) => ({
  type: 'waitlist.arrive', interestId: input.interestId, gameId: input.precondition.gameId, profileId: input.precondition.profileId,
  status: 'Arrived', arrivedAt: '2026-11-04T04:01:00.000Z', timestamp: '2026-11-04T04:01:00.000Z',
  manualEdits: { status: '2026-11-04T04:01:00.000Z' }
});
const committed = (input = command()) => ({
  ok: true, protocol: input.protocol, accountKey: input.accountKey, operationId: input.operationId,
  status: 'committed', revision: 9, delta: delta(input), publication: { status: 'pending' }, duplicate: false
});
const response = (payload, status = 200, headers = {}) => new Response(JSON.stringify(payload), {
  status, headers: { 'content-type': 'application/json', ...headers }
});
function client(overrides = {}) {
  return api.createOrbitApiClient({
    app: { getVersion: () => 'test' }, environment: { ORBIT_API_URL: 'http://127.0.0.1:4310' },
    writeOrbitApiLog: vi.fn(), readLocalDatabase: vi.fn(() => { throw new Error('Whole-venue state must not be read for command transport.'); }),
    setTimeoutImpl: vi.fn(() => 1), clearTimeoutImpl: vi.fn(),
    ...overrides
  });
}

describe('bounded Electron management command transport', () => {
  it('validates real transactional command receipts and feed deltas above the old venue size threshold', async () => {
    const require = createRequire(import.meta.url);
    const connection = require('../apps/api/src/db/connection.js');
    const stateStore = require('../apps/api/src/db/state.js');
    const service = require('../apps/api/src/managementCommandsService.js');
    const changes = require('../apps/api/src/db/managementChanges.js');
    vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', access.licenseId);
    vi.stubEnv('ORBIT_FIRESTORE_MEMORY', 'true');
    await connection.resetDatabaseForTests();
    try {
      const input = command();
      await stateStore.saveState({ games: [], sessions: [], playerSessions: [],
        profiles: [{ id: 'profile-1', notes: '♠'.repeat(700_000) }],
        interests: [{ id: input.interestId, profileId: 'profile-1', gameId: 'game-1', status: 'Interested', timestamp: input.precondition.timestamp }],
        settings: { pilotAccess: { licenseId: access.licenseId } }
      }, { expectedRevision: 0, mutationId: 'synthetic-initial-checkpoint' });
      const request = vi.fn(async (pathname, options) => {
        if (pathname === '/management/commands') return service.executeManagementCommand(options.body, access.licenseId,
          { nowMs: () => Date.parse('2026-11-04T04:01:00.000Z') });
        if (pathname.endsWith('/receipt')) return service.lookupCommandReceipt(access.licenseId, input.operationId);
        if (pathname.startsWith('/management/changes?')) return changes.listManagementChanges(access.licenseId, 1, 50);
        return service.cancelManagementCommand(options.body, access.licenseId, options.body.operationId);
      });
      const adapter = transport.createManagementCommandTransport({ request });
      expect(await adapter.executeManagementCommand({ access, command: input })).toMatchObject({ ok: true, status: 'committed', revision: 2, delta: delta(input) });
      expect(await adapter.lookupManagementCommand({ access, operationId: input.operationId })).toMatchObject({ ok: true, duplicate: true, revision: 2 });
      expect(await adapter.loadManagementChanges({ access, afterRevision: 1 })).toMatchObject({ ok: true, nextRevision: 2, events: [{ revision: 2, kind: 'waitlist.arrive' }] });
      expect(await adapter.cancelManagementCommand({ access, command: command('cancelled-command') })).toMatchObject({ ok: true, status: 'cancelled', revision: 2 });
      expect(await adapter.executeManagementCommand({ access, command: command('already-arrived-command') })).toMatchObject({ ok: true, noop: true, revision: 2 });
      expect((await stateStore.loadState(access.licenseId)).revision).toBe(2);
      expect((await stateStore.loadState(access.licenseId)).state.profiles[0].notes).toHaveLength(700_000);
    } finally {
      await connection.resetDatabaseForTests();
      vi.unstubAllEnvs();
    }
  });
  it('sends only the domain command under current same-tenant credentials without reading or serializing a venue', async () => {
    const input = command();
    const fetchImpl = vi.fn(async () => response(committed(input)));
    const readLocalDatabase = vi.fn(() => { throw new Error('No full state access'); });
    const result = await client({ fetchImpl, readLocalDatabase }).executeManagementCommand({ access, command: input });
    expect(result).toEqual(committed(input));
    expect(readLocalDatabase).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:4310/management/commands');
    expect(options.headers).toMatchObject({ 'x-orbit-api-key': access.authorizationCode, 'x-orbit-management-protocol': input.protocol });
    expect(options.body).toBe(JSON.stringify(input));
    expect(Buffer.byteLength(options.body, 'utf8')).toBeLessThan(16_384);
  });

  it.each([
    ['wrong tenant', { ...command(), accountKey: 'other-club' }],
    ['arbitrary patch', { ...command(), patch: { playerLedger: [] } }],
    ['unknown type', { ...command(), type: 'payment.charge' }],
    ['unsupported protocol', { ...command(), protocol: 'future-v99' }],
    ['unbounded operation', { ...command(), operationId: 'x'.repeat(129) }],
    ['invalid precondition', { ...command(), precondition: { ...command().precondition, status: 'Seated' } }],
    ['unbounded timestamp', { ...command(), precondition: { ...command().precondition, timestamp: '♠'.repeat(6000) } }]
  ])('rejects %s without a network mutation', async (_label, input) => {
    const request = vi.fn();
    const adapter = transport.createManagementCommandTransport({ request });
    expect(await adapter.executeManagementCommand({ access, command: input })).toMatchObject({ ok: false, httpStatus: 400 });
    expect(request).not.toHaveBeenCalled();
  });

  it('bounds the complete IPC envelope separately and requires an explicit current venue credential', async () => {
    const request = vi.fn();
    const adapter = transport.createManagementCommandTransport({ request });
    expect(await adapter.executeManagementCommand({ access: { ...access, label: '♠'.repeat(12_000) }, command: command() })).toMatchObject({ code: 'COMMAND_IPC_INVALID' });
    expect(await adapter.executeManagementCommand({ access: { licenseId: access.licenseId }, command: command() })).toMatchObject({ code: 'COMMAND_AUTH_REQUIRED', httpStatus: 401 });
    expect(request).not.toHaveBeenCalled();
  });

  it('blocks execution behind a durable snapshot while preserving receipt and cancellation recovery', async () => {
    const input = command();
    const request = vi.fn(async () => ({ ...committed(input), status: 'cancelled', code: 'COMMAND_CANCELLED', delta: undefined }));
    const adapter = transport.createManagementCommandTransport({ request, hasSnapshotPending: () => true });
    expect(await adapter.executeManagementCommand({ access, command: input })).toMatchObject({ ok: false, code: 'SNAPSHOT_PENDING' });
    expect(request).not.toHaveBeenCalled();
    expect(await adapter.lookupManagementCommand({ access, operationId: input.operationId })).toMatchObject({ ok: true, status: 'cancelled' });
    expect(await adapter.cancelManagementCommand({ access, command: input })).toMatchObject({ ok: true, status: 'cancelled' });
    expect(request.mock.calls[1][1].body).toBe(input);
  });

  it.each([
    ['non-boolean success', { ok: 'true' }],
    ['wrong tenant', { accountKey: 'other-club' }],
    ['wrong operation', { operationId: 'other-operation' }],
    ['invalid revision', { revision: -1 }],
    ['wrong interest', { delta: { ...delta(), interestId: 'other-interest' } }],
    ['wrong profile', { delta: { ...delta(), profileId: 'other-profile' } }],
    ['unrestricted delta', { delta: { ...delta(), playerLedger: [] } }],
    ['client-owned status', { delta: { ...delta(), status: 'Seated' } }]
  ])('retains a command after a %s acknowledgement', async (_label, changed) => {
    const adapter = transport.createManagementCommandTransport({ request: async () => ({ ...committed(), ...changed }) });
    expect(await adapter.executeManagementCommand({ access, command: command() })).toMatchObject({ ok: false, code: 'COMMAND_ACK_INVALID', httpStatus: 409 });
  });

  it('returns rate-limit guidance and makes no transport-owned retry or ID substitution', async () => {
    const fetchImpl = vi.fn(async () => response({ ok: false, code: 'RATE_LIMITED', error: 'Synthetic limit' }, 429, { 'retry-after': '7' }));
    expect(await client({ fetchImpl }).executeManagementCommand({ access, command: command() }))
      .toMatchObject({ ok: false, httpStatus: 429, retryAfterMs: 7000 });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('accepts a typed semantic no-op without inventing absent arrival metadata and rejects a missing non-noop delta', async () => {
    let result = { ...committed(), noop: true, delta: undefined };
    const adapter = transport.createManagementCommandTransport({ request: async () => result });
    expect(await adapter.executeManagementCommand({ access, command: command() })).toMatchObject({ ok: true, status: 'committed', noop: true });
    result = { ...committed(), noop: false, delta: undefined };
    expect(await adapter.executeManagementCommand({ access, command: command() })).toMatchObject({ ok: false, code: 'COMMAND_ACK_INVALID' });
  });

  it('leaves a lost-response retry to the shared journal and resends exactly the original command bytes', async () => {
    const input = command();
    let effects = 0;
    let receipt;
    const fetchImpl = vi.fn(async (_url, options) => {
      if (!receipt) { effects += 1; receipt = options.body; throw new Error('Synthetic response lost after commit'); }
      expect(options.body).toBe(receipt);
      return response({ ...committed(input), duplicate: true });
    });
    const adapter = client({ fetchImpl });
    expect(await adapter.executeManagementCommand({ access, command: input })).toMatchObject({ ok: false, code: 'COMMAND_TRANSPORT_UNCONFIRMED' });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(await adapter.executeManagementCommand({ access, command: input })).toMatchObject({ ok: true, duplicate: true });
    expect(effects).toBe(1);
  });

  it('lets independent commands reach the API concurrently without joining the snapshot mutation queue', async () => {
    let release;
    const delayed = new Promise(resolve => { release = resolve; });
    const first = command('operation-1', 'interest-1');
    const second = command('operation-2', 'interest-2');
    const fetchImpl = vi.fn(async (_url, options) => {
      const input = JSON.parse(options.body);
      if (input.operationId === first.operationId) await delayed;
      return response(committed(input));
    });
    const adapter = client({ fetchImpl });
    const waiting = adapter.executeManagementCommand({ access, command: first });
    expect(await adapter.executeManagementCommand({ access, command: second })).toMatchObject({ ok: true, operationId: second.operationId });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    release();
    expect(await waiting).toMatchObject({ ok: true, operationId: first.operationId });
  });

  it('advertises compatibility on existing snapshot paths while preserving their request bodies', async () => {
    const fetchImpl = vi.fn(async () => response({ ok: true }));
    const adapter = client({ fetchImpl });
    const body = { accountKey: access.licenseId, mutationId: 'original-snapshot-id', expectedRevision: 4, sha256: 'a'.repeat(64) };
    for (const pathname of ['/state', '/state/checkpoints', '/state/checkpoint/synthetic-command-club']) {
      await adapter.requestOrbitApi(pathname, { authKey: access.authorizationCode, method: 'POST', body });
      const options = fetchImpl.mock.calls.at(-1)[1];
      expect(options.headers['x-orbit-management-protocol']).toBe(command().protocol);
      expect(options.body).toBe(JSON.stringify(body));
    }
  });

  it('exposes command capabilities beside the unchanged checkpoint limits', async () => {
    const checkpoint = { protocol: 'checkpoint-v1', chunkBytes: 262_144, maximumSourceBytes: 33_554_432, maximumChunks: 128, maximumEnvelopeBytes: 400_000 };
    const commands = { enabled: true, protocol: command().protocol, ...transport.commandLimits };
    const fetchImpl = vi.fn(async () => response({ ok: true, checkpoint, commands }));
    expect(await client({ fetchImpl }).getPersistenceCapabilities(access)).toMatchObject({ ok: true, checkpoint, commands });
  });

  it('rejects an oversized successful command response before exposing it as an acknowledgement', async () => {
    const fetchImpl = vi.fn(async () => response({ ...committed(), extra: 'x'.repeat(16_384) }));
    expect(await client({ fetchImpl }).executeManagementCommand({ access, command: command() })).toMatchObject({ ok: false, code: 'COMMAND_TRANSPORT_UNCONFIRMED' });
  });

  it('validates bounded, ordered change pages and treats missing/reordered revisions as checkpoint recovery', async () => {
    const event = { revision: 9, kind: 'waitlist.arrive', operationId: command().operationId, delta: delta() };
    const page = { ok: true, protocol: 'management-changes-v1', accountKey: access.licenseId, afterRevision: 8,
      currentRevision: 10, nextRevision: 10, hasMore: false, events: [event, { revision: 10, kind: 'checkpoint-required' }] };
    let result = page;
    const request = vi.fn(async () => result);
    const adapter = transport.createManagementCommandTransport({ request });
    expect(await adapter.loadManagementChanges({ access, afterRevision: 8, limit: 2 })).toEqual(page);
    expect(request.mock.calls[0][1].maximumResponseBytes).toBe(262_144);
    result = { ...page, events: [...page.events].reverse() };
    expect(await adapter.loadManagementChanges({ access, afterRevision: 8, limit: 2 })).toMatchObject({ ok: false, checkpointRequired: true });
    result = { ...page, events: [page.events[1]] };
    expect(await adapter.loadManagementChanges({ access, afterRevision: 8, limit: 2 })).toMatchObject({ code: 'COMMAND_CHANGE_FEED_INVALID' });
    const before = request.mock.calls.length;
    expect(await adapter.loadManagementChanges({ access, afterRevision: 8, limit: 51 })).toMatchObject({ code: 'COMMAND_CURSOR_INVALID' });
    expect(request.mock.calls).toHaveLength(before);
  });

  it('preserves a bounded publication observation and refuses stale visibility confirmation without discarding valid events', async () => {
    const page = { ok: true, protocol: 'management-changes-v1', accountKey: access.licenseId, afterRevision: 9,
      currentRevision: 9, nextRevision: 9, hasMore: false, events: [] };
    let result = { ...page, publication: { status: 'published', observedRevision: 10 } };
    const adapter = transport.createManagementCommandTransport({ request: async () => result });
    expect(await adapter.loadManagementChanges({ access, afterRevision: 9 })).toEqual(result);
    result = { ...page, publication: { status: 'published', observedRevision: 8 } };
    expect(await adapter.loadManagementChanges({ access, afterRevision: 9 }))
      .toEqual({ ...page, publication: { status: 'unknown', observedRevision: 8 } });
    for (const publication of [{ status: 'published' }, { status: 'pending', observedRevision: -1 },
      { status: 'published', observedRevision: 9, rawState: {} }, { status: 'unsupported', observedRevision: 9 }]) {
      result = { ...page, publication };
      expect(await adapter.loadManagementChanges({ access, afterRevision: 9 })).toMatchObject({ ok: false, code: 'COMMAND_CHANGE_FEED_INVALID' });
    }
  });
});

describe('per-window snapshot compatibility after bounded commands', () => {
  const venue = (notes) => ({ games: [], sessions: [], playerSessions: [], profiles: [{ id: 'profile-1', notes }], settings: { pilotAccess: access } });

  it('uses a stale window cursor instead of a newer global cursor, so CAS rejects rather than overwrites another window', async () => {
    let canonical = { accountKey: access.licenseId, revision: 9, state: venue('other window committed') };
    const stale = venue('stale window projection');
    const fetchImpl = vi.fn(async (url, options) => {
      if (new URL(url).pathname !== '/state') return response(canonical);
      const body = JSON.parse(options.body);
      if (body.expectedRevision !== canonical.revision) return response({ ok: false, code: 'STATE_REVISION_CONFLICT', currentRevision: canonical.revision }, 409);
      canonical = { ...canonical, revision: canonical.revision + 1, state: body.state };
      return response({ ok: true, accountKey: access.licenseId, revision: canonical.revision });
    });
    const adapter = client({ fetchImpl, writeLocalDatabase: vi.fn() });
    await adapter.loadStateFromApi(access.licenseId, access); // Window B advances shared main-process knowledge to 9.
    expect(await adapter.saveStateApiFirst(stale, { expectedRevision: 8 })).toMatchObject({ ok: false, conflict: true, expectedRevision: 8, currentRevision: 9 });
    expect(JSON.parse(fetchImpl.mock.calls.at(-1)[1].body).expectedRevision).toBe(8);
    expect(canonical.state.profiles[0].notes).toBe('other window committed');
  });

  it('uses a newer verified window cursor even when the main-process snapshot cursor is older', async () => {
    const fetchImpl = vi.fn(async (url, options) => new URL(url).pathname === '/state'
      ? response({ ok: true, accountKey: access.licenseId, revision: JSON.parse(options.body).expectedRevision + 1 })
      : response({ accountKey: access.licenseId, revision: 8, state: venue('older main cache') }));
    const adapter = client({ fetchImpl, writeLocalDatabase: vi.fn() });
    await adapter.loadStateFromApi(access.licenseId, access);
    expect(await adapter.saveStateApiFirst(venue('window caught up through revision 9'), { expectedRevision: 9 })).toMatchObject({ ok: true, revision: 10 });
    expect(JSON.parse(fetchImpl.mock.calls.at(-1)[1].body).expectedRevision).toBe(9);
  });

  it('rejects malformed cursor context before a request or a fallback cache write', async () => {
    const fetchImpl = vi.fn();
    const saveStateEverywhere = vi.fn();
    const adapter = client({ fetchImpl, saveStateEverywhere });
    for (const context of [{ expectedRevision: -1 }, { expectedRevision: Number.MAX_SAFE_INTEGER + 1 }, { expectedRevision: 1, patch: {} }]) {
      expect(await adapter.saveStateApiFirst(venue('invalid cursor'), context)).toMatchObject({ ok: false, code: 'STATE_CONTEXT_INVALID' });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(saveStateEverywhere).not.toHaveBeenCalled();
  });
});
