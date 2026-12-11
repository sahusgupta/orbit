import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(__filename);
const { createProfileCheckInHandlers } = require('./profileCheckInCommands');
const { registerManagementCommandRoutes } = require('./managementCommands');
const { requireClientAuth } = require('../http/auth');
const { handleApiError } = require('../http/middleware');
const connection = require('../db/connection');
const store = require('../db/state');
const accountKey = 'profile-http-club';
const credential = 'synthetic-profile-check-in-key';
const command = (operationId = 'profile-http-entry') => ({ protocol: 'management-commands-v1', accountKey,
  operationId, type: 'profile.checkIn', profileId: 'profile-1', precondition: { activeSessionId: null, activeInterest: null } });
let server;
let baseUrl;
const request = (path, body, key = credential) => fetch(`${baseUrl}${path}`, { method: 'POST',
  headers: { 'content-type': 'application/json', ...(key ? { 'x-orbit-api-key': key } : {}) }, body: JSON.stringify(body) });

beforeEach(async () => {
  await connection.resetDatabaseForTests();
  vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', accountKey);
  vi.stubEnv('ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS', accountKey);
  vi.stubEnv('ORBIT_ALLOW_INSECURE_LOOPBACK_AUTH', 'false');
  for (const key of ['FIREBASE_SERVICE_ACCOUNT_JSON', 'FIREBASE_SERVICE_ACCOUNT_BASE64', 'GOOGLE_APPLICATION_CREDENTIALS']) vi.stubEnv(key, '');
  vi.stubEnv('ORBIT_MACHINE_CREDENTIALS_JSON', JSON.stringify([
    { id: 'profile-http', key: credential, accountKey, scopes: ['client:write'], expiresAt: '2099-01-01T00:00:00Z' },
    { id: 'read-only', key: 'read-only', accountKey, scopes: ['client:read'], expiresAt: '2099-01-01T00:00:00Z' },
    { id: 'expired', key: 'expired', accountKey, scopes: ['client:write'], expiresAt: '2000-01-01T00:00:00Z' }
  ]));
  await store.saveState({ games: [{ id: 'preferred-game' }], sessions: [], playerSessions: [], interests: [], playerLedger: [],
    profiles: [{ id: 'profile-1', name: 'Synthetic Player', preferredGameIds: ['preferred-game'] }],
    settings: { pilotAccess: { licenseId: accountKey } } }, { expectedRevision: 0, mutationId: 'seed' });
  const app = express();
  app.use('/management', express.json({ limit: 16_384, inflate: false }), requireClientAuth);
  registerManagementCommandRoutes(app);
  const enabled = createProfileCheckInHandlers({ enablePrototype: true, nowMs: () => Date.parse('2026-11-04T15:00:00.000Z') });
  const disabled = createProfileCheckInHandlers();
  // Test-only composition: production app.js/client routes never register it.
  app.post('/management/prototype-profile-check-in', enabled.authorize, enabled.execute);
  app.post('/management/prototype-profile-check-in/:operationId/cancel', enabled.authorize, enabled.cancel);
  app.post('/management/disabled-profile-check-in', disabled.authorize, disabled.execute);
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

describe('unregistered profile check-in handler composition', () => {
  it('requires the type-specific flag even when a separately composed handler requests prototype execution', async () => {
    vi.stubEnv('ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS', '');
    expect((await request('/management/disabled-profile-check-in', command())).status).toBe(503);
    expect((await request('/management/commands', command())).status).toBe(503);
    expect((await store.loadState(accountKey)).revision).toBe(1);
    vi.stubEnv('ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS', accountKey);
    const result = await request('/management/commands', command());
    expect(result.status).toBe(200);
    const body = await result.text();
    expect(Buffer.byteLength(body)).toBeLessThan(8_192);
    expect(JSON.parse(body)).toMatchObject({ ok: true, status: 'committed', revision: 2,
      delta: { type: 'profile.checkIn', interest: { mode: 'created' }, ledgerEntry: { type: 'Check-In' } } });
    const retry = await request('/management/prototype-profile-check-in', command());
    expect(await retry.json()).toMatchObject({ revision: 2, duplicate: true });
  });

  it('rejects absent/expired/read-only/foreign tenant authority and forged fields before applying any effect', async () => {
    for (const { key, status } of [{ key: '', status: 401 }, { key: 'expired', status: 401 }, { key: 'read-only', status: 403 }]) {
      expect((await request('/management/prototype-profile-check-in', command(), key)).status).toBe(status);
    }
    expect((await request('/management/prototype-profile-check-in', { ...command(), accountKey: 'foreign-club' })).status).toBe(403);
    expect((await request('/management/prototype-profile-check-in', { ...command(), staffRole: 'Owner' })).status).toBe(400);
    expect((await store.loadState(accountKey)).revision).toBe(1);
  });

  it('cancels before execution and applies the complete envelope limit without weakening the legacy parser', async () => {
    const cancelled = await request('/management/commands/profile-http-entry/cancel', command());
    expect(await cancelled.json()).toMatchObject({ status: 'cancelled', duplicate: false });
    expect(await (await request('/management/prototype-profile-check-in', command())).json()).toMatchObject({ status: 'cancelled', duplicate: true });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await request('/management/prototype-profile-check-in', { ...command('oversize'), extra: '♠'.repeat(6_000) })).status).toBe(413);
    expect((await store.loadState(accountKey)).revision).toBe(1);
  });
});
