import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(__filename);
const { registerManagementCommandRoutes } = require('./managementCommands');
const { registerCheckpointRoutes } = require('./checkpoints');
const { requireClientAuth } = require('../http/auth');
const { handleApiError } = require('../http/middleware');
const connection = require('../db/connection');
const stateStore = require('../db/state');
const { managementProtocol } = require('../db/managementProtocol');
let server;
let baseUrl;
const credential = 'synthetic-command-http-key';
const request = (path, body, key = credential) => fetch(`${baseUrl}${path}`, {
  method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(key ? { 'x-orbit-api-key': key } : {}) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) })
});
const command = (operationId = 'http-arrival') => ({ protocol: managementProtocol, accountKey: 'command-http', operationId,
  type: 'waitlist.arrive', interestId: 'interest', precondition: { status: 'Interested', gameId: 'holdem', timestamp: '2026-11-04T03:00:00.000Z' } });

beforeEach(async () => {
  await connection.resetDatabaseForTests();
  vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', 'command-http');
  vi.stubEnv('ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS', '');
  vi.stubEnv('ORBIT_ALLOW_INSECURE_LOOPBACK_AUTH', 'false');
  for (const key of ['FIREBASE_SERVICE_ACCOUNT_JSON', 'FIREBASE_SERVICE_ACCOUNT_BASE64', 'GOOGLE_APPLICATION_CREDENTIALS']) vi.stubEnv(key, '');
  vi.stubEnv('ORBIT_MACHINE_CREDENTIALS_JSON', JSON.stringify([
    { id: 'commands-http', key: credential, accountKey: 'command-http', scopes: ['client:write'], expiresAt: '2099-01-01T00:00:00Z' },
    { id: 'read-only-http', key: 'read-only', accountKey: 'command-http', scopes: ['client:read'], expiresAt: '2099-01-01T00:00:00Z' },
    { id: 'expired-http', key: 'expired', accountKey: 'command-http', scopes: ['client:write'], expiresAt: '2000-01-01T00:00:00Z' }
  ]));
  await stateStore.saveState({ games: [], sessions: [], playerSessions: [], profiles: [], playerLedger: [],
    interests: [{ id: 'interest', gameId: 'holdem', playerName: 'Synthetic', status: 'Interested', timestamp: command().precondition.timestamp }],
    settings: { pilotAccess: { licenseId: 'command-http' } } }, { expectedRevision: 0, mutationId: 'http-initial' });
  const app = express();
  app.use('/management/commands', express.json({ limit: 16_384, inflate: false }));
  app.use(express.json({ limit: '2mb' }));
  app.use(['/management/commands', '/management/changes', '/state'], requireClientAuth);
  registerCheckpointRoutes(app);
  registerManagementCommandRoutes(app);
  app.use(handleApiError);
  server = createServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('An isolated listening address is required.');
  baseUrl = `http://127.0.0.1:${address.port}`;
});
afterEach(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  vi.restoreAllMocks(); vi.unstubAllEnvs();
});

describe('authenticated bounded management command HTTP routes', () => {
  it('negotiates the enabled protocol, commits, resumes original receipts and returns ordered bounded changes', async () => {
    const capability = await (await request('/state/capabilities')).json();
    expect(capability).toMatchObject({ commands: { enabled: true, protocol: managementProtocol, maximumCommandBytes: 16_384 } });
    const saved = await request('/management/commands', command());
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ ok: true, operationId: 'http-arrival', status: 'committed', revision: 2,
      delta: { type: 'waitlist.arrive', interestId: 'interest', status: 'Arrived' } });
    const receipt = await request('/management/commands/http-arrival/receipt');
    expect(await receipt.json()).toMatchObject({ status: 'committed', revision: 2, duplicate: true });
    const page = await request('/management/changes?afterRevision=1&limit=1');
    const body = await page.text();
    expect(Buffer.byteLength(body)).toBeLessThan(262_144);
    expect(JSON.parse(body)).toMatchObject({ protocol: 'management-changes-v1', afterRevision: 1, nextRevision: 2, hasMore: false,
      events: [{ revision: 2, kind: 'waitlist.arrive', operationId: 'http-arrival' }] });
    const cancelled = await request('/management/commands/never-sent/cancel', command('never-sent'));
    expect(await cancelled.json()).toMatchObject({ status: 'cancelled', code: 'COMMAND_CANCELLED' });
    expect(await (await request('/management/commands', command('never-sent'))).json()).toMatchObject({ status: 'cancelled', duplicate: true });
  });

  it('rejects expired credentials, insufficient scopes, wrong tenants and forged fields without executing commands', async () => {
    expect((await request('/management/commands', command(), '')).status).toBe(401);
    expect((await request('/management/commands', command(), 'expired')).status).toBe(401);
    expect((await request('/management/commands', command(), 'read-only')).status).toBe(403);
    expect((await request('/management/commands', { ...command(), accountKey: 'other-club' })).status).toBe(403);
    expect((await request('/management/commands', { ...command(), staffRole: 'Owner' })).status).toBe(400);
    expect((await request('/management/commands/http-arrival/receipt', undefined, '')).status).toBe(401);
    expect((await request('/management/changes?afterRevision=0', undefined, '')).status).toBe(401);
    expect((await request('/management/changes?afterRevision=-1')).status).toBe(400);
    expect((await request('/management/changes?afterRevision=0&limit=51')).status).toBe(400);
    expect((await stateStore.loadState('command-http')).revision).toBe(1);
  });

  it('applies the full 16 KiB request limit before parsing command data', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const oversized = await request('/management/commands', { ...command(), padding: '♠'.repeat(6_000) });
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    expect((await stateStore.loadState('command-http')).revision).toBe(1);
  });

  it('returns authenticated tenant-wide publication lag even for an old compensation outside command receipts', async () => {
    const database = await connection.getDatabase();
    const currentPath = stateStore.publicationPath('command-http', 1);
    const response = () => request('/management/changes?afterRevision=1&limit=1');
    expect(await (await response()).json()).toMatchObject({ events: [], publication: { status: 'pending', observedRevision: 1 } });
    await database.updateDocument(currentPath, { status: 'published' });
    await database.setDocument(stateStore.publicationPath('foreign-club', 1), { accountKey: 'foreign-club', revision: 1, status: 'failed' });
    expect(await (await response()).json()).toMatchObject({ publication: { status: 'published', observedRevision: 1 } });
    const olderPath = stateStore.publicationPath('command-http', 0);
    await database.setDocument(olderPath, { accountKey: 'command-http', revision: 0, status: 'compensating', invalidationRequested: true });
    expect(await (await response()).json()).toMatchObject({ publication: { status: 'pending', observedRevision: 1 } });
    await database.updateDocument(olderPath, { status: 'failed' });
    expect(await (await response()).json()).toMatchObject({ publication: { status: 'failed', observedRevision: 1 } });
    await database.updateDocument(olderPath, { status: 'cancelled' });
    expect(await (await response()).json()).toMatchObject({ publication: { status: 'published', observedRevision: 1 } });
    expect((await request('/management/changes?afterRevision=1', undefined, '')).status).toBe(401);
    expect((await request('/management/changes?afterRevision=1', undefined, 'read-only')).status).toBe(403);
  });

  it('dispatches profile check-in only after separate admission, reuses receipt/cancellation, and gives legacy readers a checkpoint marker', async () => {
    const current = await stateStore.loadState('command-http');
    await stateStore.saveState({ ...current.state, profiles: [{ id: 'check-in-profile', name: 'Different Synthetic Player', preferredGameIds: ['holdem'] }] },
      { expectedRevision: current.revision, mutationId: 'profile-setup' });
    const profile = { protocol: managementProtocol, accountKey: 'command-http', operationId: 'http-profile-check-in', type: 'profile.checkIn',
      profileId: 'check-in-profile', precondition: { activeSessionId: null, activeInterest: null } };
    expect((await request('/management/commands', profile)).status).toBe(503);
    expect((await stateStore.loadState('command-http')).revision).toBe(2);
    vi.stubEnv('ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS', 'command-http');
    const committed = await request('/management/commands', profile);
    expect(committed.status).toBe(200);
    const acknowledgement = await committed.json();
    if (!acknowledgement || typeof acknowledgement !== 'object' || !('delta' in acknowledgement)) throw new Error('An authoritative typed delta is required.');
    expect(acknowledgement).toMatchObject({ status: 'committed', revision: 3,
      delta: { type: 'profile.checkIn', interest: { mode: 'created' }, ledgerEntry: { type: 'Check-In' } } });
    expect(await (await request('/management/commands/http-profile-check-in/receipt')).json()).toMatchObject({ revision: 3, duplicate: true, delta: acknowledgement.delta });
    const legacy = await (await request('/management/changes?afterRevision=2')).json();
    expect(legacy).toMatchObject({ events: [{ revision: 3, kind: 'checkpoint-required' }] });
    expect(legacy).not.toHaveProperty('events.0.delta');
    const typed = await (await request('/management/changes?afterRevision=2&supportedTypes=waitlist.arrive,profile.checkIn,profile.checkIn')).json();
    expect(typed).toMatchObject({ events: [{ revision: 3, kind: 'profile.checkIn', delta: acknowledgement.delta }] });
    vi.stubEnv('ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS', '');
    expect(await (await request('/management/commands', profile)).json()).toMatchObject({ revision: 3, duplicate: true });
    const cancelledInput = { ...profile, operationId: 'cancelled-profile' };
    expect(await (await request('/management/commands/cancelled-profile/cancel', cancelledInput)).json()).toMatchObject({ status: 'cancelled', duplicate: false });
    expect(await (await request('/management/commands', cancelledInput)).json()).toMatchObject({ status: 'cancelled', duplicate: true });
    expect((await request('/management/commands', { ...profile, operationId: 'forged-profile', staffRole: 'Owner' })).status).toBe(400);
    expect((await request('/management/commands', { ...profile, accountKey: 'foreign-club' })).status).toBe(403);
  });

  it('bounds supported type negotiation and rejects unknown, repeated-query or oversized values without breaking ordinary arrival readers', async () => {
    for (const value of ['', 'profile.unknown', 'waitlist.arrive,,profile.checkIn', 'x'.repeat(129), 'waitlist.arrive&supportedTypes=profile.checkIn']) {
      expect((await request(`/management/changes?afterRevision=1&supportedTypes=${value}`)).status).toBe(400);
    }
    const page = await request('/management/changes?afterRevision=1&supportedTypes=waitlist.arrive,waitlist.arrive');
    expect(page.status).toBe(200);
    expect(await page.json()).toMatchObject({ events: [], publication: { observedRevision: 1 } });
  });
});
