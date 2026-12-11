import { _electron as electron, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { profileSmokeAccount, profileSmokeAccess, profileSmokeKey, profileSmokeOtherKey, profileSmokeExpiredKey, profileSmokeCommand, legacyProfilePrecondition } from './fixtures/profile-command-state.mjs';

const api = 'http://127.0.0.1:4185';
if (process.env.ORBIT_PROFILE_SMOKE_ISOLATED !== '1' || process.env.ORBIT_API_URL !== api || process.env.VITE_ENABLE_FIREBASE_SYNC !== 'false'
  || !process.env.TABLEMANAGER_USER_DATA_DIR?.includes('orbit-profile-transport-')) throw new Error('Use the isolated profile IPC launcher.');
const control = async (action = 'snapshot') => { const result = await fetch(`${api}/__profiles/${action}`, { headers: { 'x-orbit-api-key': profileSmokeKey } }); if (!result.ok) throw new Error('Profile control unavailable.'); return result.json(); };
let app; let page; const errors = [];
const close = async () => { const previous = app; app = undefined; if (previous) await previous.close(); };
const launch = async () => {
  app = await electron.launch({ args: ['electron/main.cjs'], cwd: process.cwd(), env: { ...process.env }, timeout: 30_000 });
  await expect.poll(() => app.windows().some(value => value.url().startsWith('http://127.0.0.1:5173/'))).toBe(true);
  page = app.windows().find(value => value.url().startsWith('http://127.0.0.1:5173/'));
  if (!page) throw new Error('Profile IPC renderer unavailable.');
  page.on('pageerror', error => errors.push(error.message));
  await expect.poll(() => page.evaluate(() => typeof window.tableManagerDesktop?.executeManagementCommand)).toBe('function');
};
const invoke = (method, payload) => page.evaluate(({ method, payload }) => window.tableManagerDesktop[method](payload), { method, payload });
const execute = (command, access = profileSmokeAccess) => invoke('executeManagementCommand', { access, command });
try {
  await launch();
  expect((await invoke('getPersistenceCapabilities', profileSmokeAccess)).commands.types['profile.checkIn']).toEqual({ enabled: true, onlineOnly: true });
  expect((await control()).sourceBytes).toBeGreaterThan(2_000_000);
  const original = profileSmokeCommand('profile-lost-original', 1);
  await control('lose-ack');
  expect(await execute(original)).toMatchObject({ ok: false, code: 'COMMAND_TRANSPORT_UNCONFIRMED' });
  expect(await control()).toMatchObject({ revision: 2, checkInsByProfile: { 'profile-1': 1 }, checkInCount: 1 });
  await close(); await launch(); await control('resume');
  expect(await execute(original)).toMatchObject({ ok: true, duplicate: true, revision: 2, operationId: original.operationId,
    delta: { type: 'profile.checkIn', interest: { mode: 'created' }, ledgerEntry: { type: 'Check-In', profileId: 'profile-1' } } });
  expect(await invoke('lookupManagementCommand', { access: profileSmokeAccess, operationId: original.operationId })).toMatchObject({ ok: true, duplicate: true, revision: 2 });
  const updated = await execute(profileSmokeCommand('profile-update-original', 2, legacyProfilePrecondition));
  expect(updated).toMatchObject({ ok: true, revision: 3, delta: { interest: { mode: 'updated', record: { id: legacyProfilePrecondition.id, gameId: 'legacy-game' } } } });
  expect(updated.delta.interest.record).not.toHaveProperty('notes'); expect(updated.delta.interest.record).not.toHaveProperty('manualEdits');
  expect(await control()).toMatchObject({ legacyNotesCharacters: 7000, legacyManualCharacters: 7000, legacyFutureFieldRetained: true });
  const cancelled = profileSmokeCommand('profile-cancel-original', 3);
  expect(await invoke('cancelManagementCommand', { access: profileSmokeAccess, command: cancelled })).toMatchObject({ status: 'cancelled', revision: 3 });
  expect(await execute(cancelled)).toMatchObject({ status: 'cancelled', duplicate: true });
  const beforeTenant = (await control()).requests.length;
  expect(await execute({ ...profileSmokeCommand('profile-wrong-tenant', 4), accountKey: 'wrong-venue' })).toMatchObject({ code: 'COMMAND_INPUT_INVALID' });
  expect((await control()).requests.length).toBe(beforeTenant);
  expect(await execute(profileSmokeCommand('profile-expired', 4), { ...profileSmokeAccess, authorizationCode: profileSmokeExpiredKey })).toMatchObject({ ok: false, httpStatus: 401 });
  expect(await execute(profileSmokeCommand('profile-other-key', 4), { ...profileSmokeAccess, authorizationCode: profileSmokeOtherKey })).toMatchObject({ ok: false, httpStatus: 403 });
  const rateLimited = profileSmokeCommand('profile-retry-original', 4);
  await control('fail/429');
  expect(await execute(rateLimited)).toMatchObject({ ok: false, httpStatus: 429, retryAfterMs: 1000 });
  await new Promise(resolve => setTimeout(resolve, 1000));
  expect(await execute(rateLimited)).toMatchObject({ ok: true, revision: 4, operationId: rateLimited.operationId });
  await control('tombstone/profile-5');
  expect(await execute(profileSmokeCommand('profile-tombstone', 5))).toMatchObject({ ok: true, status: 'conflict', code: 'COMMAND_PRIVACY_BLOCKED', revision: 4 });
  const noop = await execute(profileSmokeCommand('profile-noop', 1));
  expect(noop).toMatchObject({ ok: true, status: 'committed', noop: true, revision: 4 }); expect(noop).not.toHaveProperty('delta');
  const feed = await invoke('loadManagementChanges', { access: profileSmokeAccess, afterRevision: 1, limit: 50 });
  expect(feed).toMatchObject({ ok: true, nextRevision: 4, hasMore: false, publication: { status: 'pending' } });
  expect(feed.events.map(event => event.kind)).toEqual(['profile.checkIn', 'profile.checkIn', 'profile.checkIn']);
  const legacy = await (await fetch(`${api}/management/changes?afterRevision=1&limit=50`, { headers: { 'x-orbit-api-key': profileSmokeKey } })).json();
  expect(legacy.events.every(event => event.kind === 'checkpoint-required' && event.delta === undefined)).toBe(true);
  const final = await control();
  expect(final).toMatchObject({ revision: 4, checkInCount: 3, checkInsByProfile: { 'profile-1': 1, 'profile-2': 1, 'profile-3': 0, 'profile-4': 1, 'profile-5': 0 }, ledgerTotal: 75, retainedCharacters: 710_000 });
  expect(final.requests.filter(row => row.pathname === '/state' || row.pathname.startsWith('/state/checkpoints'))).toHaveLength(0);
  const lostPosts = final.requests.filter(row => row.operationId === original.operationId && row.pathname === '/management/commands');
  expect(new Set(lostPosts.map(row => row.bodyHash)).size).toBe(1);
  expect(final.requests.filter(row => row.type === 'profile.checkIn').every(row => row.bytes <= 16_384)).toBe(true);
  const log = await readFile(path.join(process.env.TABLEMANAGER_USER_DATA_DIR, 'orbit-api.log'), 'utf8');
  expect(log).not.toContain(profileSmokeKey); expect(log).not.toContain('Synthetic Profile'); expect(errors).toEqual([]);
  console.log(JSON.stringify({ check: 'profile-command-ipc', passed: true, retainedSourceBytes: final.sourceBytes,
    coverage: ['actual-Electron-IPC', 'typed-created-updated', 'long-unchanged-metadata', 'lost-ACK-process-restart-same-ID', 'one-Check-In', 'cancel', 'tenant-auth', '429', 'tombstone', 'legacy-feed-marker', 'publication-delay', 'no-snapshot-writes'] }));
} finally { await close(); }
