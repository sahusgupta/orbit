import { _electron as electron, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { commandSmokeAccount, commandSmokeKey, commandSmokeOtherKey, commandSmokeExpiredKey,
  commandSmokeAccess, commandSmokeCommand } from './fixtures/management-command-state.mjs';

const api = 'http://127.0.0.1:4186';
if (process.env.ORBIT_COMMAND_SMOKE_ISOLATED !== '1' || process.env.ORBIT_API_URL !== api
  || process.env.VITE_ENABLE_FIREBASE_SYNC !== 'false' || !process.env.TABLEMANAGER_USER_DATA_DIR?.includes('orbit-command-transport-')) {
  throw new Error('Use the isolated command transport launcher.');
}
const headers = { 'content-type': 'application/json', 'x-orbit-api-key': commandSmokeKey };
const control = async (action = 'snapshot') => {
  const result = await fetch(`${api}/__commands/${action}`, { headers });
  if (!result.ok) throw new Error('The isolated command fixture control failed.');
  return result.json();
};
let app;
let page;
const errors = [];
const latencies = [];
const close = async () => { const previous = app; app = undefined; if (previous) await previous.close(); };
const launch = async () => {
  app = await electron.launch({ args: ['electron/main.cjs'], cwd: process.cwd(), env: { ...process.env }, timeout: 30_000 });
  await expect.poll(() => app.windows().some(value => value.url().startsWith('http://127.0.0.1:5173/'))).toBe(true);
  page = app.windows().find(value => value.url().startsWith('http://127.0.0.1:5173/'));
  if (!page) throw new Error('The isolated Electron renderer did not open.');
  page.on('pageerror', error => errors.push(error.message));
  await expect.poll(() => page.evaluate(() => typeof window.tableManagerDesktop?.executeManagementCommand)).toBe('function');
};
const invoke = async (method, payload) => {
  const started = performance.now();
  const result = await page.evaluate(({ method, payload }) => window.tableManagerDesktop[method](payload), { method, payload });
  if (method === 'executeManagementCommand' && result.ok) latencies.push(performance.now() - started);
  return result;
};
const execute = (command, access = commandSmokeAccess) => invoke('executeManagementCommand', { access, command });
const feed = (afterRevision, limit = 50) => invoke('loadManagementChanges', { access: commandSmokeAccess, afterRevision, limit });
const lookup = operationId => invoke('lookupManagementCommand', { access: commandSmokeAccess, operationId });

try {
  await launch();
  const capability = await invoke('getPersistenceCapabilities', commandSmokeAccess);
  expect(capability.commands).toMatchObject({ enabled: true, protocol: 'management-commands-v1', maximumCommandBytes: 16_384 });
  expect((await control()).sourceBytes).toBeGreaterThan(2_000_000);
  const original = commandSmokeCommand('lost-response-original', 'interest-1');
  await control('lose-ack');
  expect(await execute(original)).toMatchObject({ ok: false, code: 'COMMAND_TRANSPORT_UNCONFIRMED' });
  const committedBeforeRestart = await control();
  expect(committedBeforeRestart).toMatchObject({ revision: 2, interestStatuses: { 'interest-1': 'Arrived' }, ledgerTotal: 75, retainedCharacters: 710_000 });
  await close();
  await launch();
  const duplicate = await execute(original);
  expect(duplicate).toMatchObject({ ok: true, status: 'committed', revision: 2, duplicate: true, operationId: original.operationId });
  expect((await control()).arrivalTimes['interest-1']).toBe(committedBeforeRestart.arrivalTimes['interest-1']);
  expect(await lookup(original.operationId)).toMatchObject({ ok: true, status: 'committed', revision: 2, duplicate: true });
  expect(await invoke('cancelManagementCommand', { access: commandSmokeAccess, command: original })).toMatchObject({ status: 'committed', revision: 2 });

  const cancelled = commandSmokeCommand('cancel-before-execution', 'interest-2');
  expect(await invoke('cancelManagementCommand', { access: commandSmokeAccess, command: cancelled })).toMatchObject({ ok: true, status: 'cancelled', revision: 2 });
  expect(await execute(cancelled)).toMatchObject({ ok: true, status: 'cancelled', duplicate: true, revision: 2 });
  expect((await control()).interestStatuses['interest-2']).toBe('Interested');
  const countBeforeTenantFailure = (await control()).requests.filter(value => value.pathname === '/management/commands').length;
  expect(await execute({ ...commandSmokeCommand('wrong-tenant', 'interest-3'), accountKey: 'another-tenant' })).toMatchObject({ ok: false, code: 'COMMAND_INPUT_INVALID' });
  expect((await control()).requests.filter(value => value.pathname === '/management/commands')).toHaveLength(countBeforeTenantFailure);
  expect(await execute(commandSmokeCommand('expired-auth', 'interest-3'), { ...commandSmokeAccess, authorizationCode: commandSmokeExpiredKey })).toMatchObject({ ok: false, httpStatus: 401 });
  expect(await execute(commandSmokeCommand('wrong-key-tenant', 'interest-3'), { ...commandSmokeAccess, authorizationCode: commandSmokeOtherKey })).toMatchObject({ ok: false, httpStatus: 403 });

  const retry = commandSmokeCommand('rate-limit-original', 'interest-3');
  await control('fail/429');
  expect(await execute(retry)).toMatchObject({ ok: false, httpStatus: 429, retryAfterMs: 1000 });
  expect(await execute(retry)).toMatchObject({ ok: true, status: 'committed', revision: 3, operationId: retry.operationId });
  const concurrent = [commandSmokeCommand('independent-a', 'interest-4'), commandSmokeCommand('independent-b', 'interest-5')];
  const responses = await Promise.all(concurrent.map(value => execute(value)));
  for (let index = 0; index < responses.length; index += 1) {
    let result = responses[index];
    for (let attempt = 0; !result.ok && attempt < 3; attempt += 1) {
      expect(result.httpStatus).toBe(429);
      await new Promise(resolve => setTimeout(resolve, Math.max(result.retryAfterMs || 1000, 1000)));
      result = await execute(concurrent[index]);
    }
    expect(result).toMatchObject({ ok: true, status: 'committed', operationId: concurrent[index].operationId });
  }
  const healthy = await control();
  expect(healthy).toMatchObject({ revision: 5, ledgerCount: 1, ledgerTotal: 75, profileCount: 1, retainedCharacters: 710_000 });
  const ordinaryWrites = healthy.requests.filter(value => value.pathname === '/state' || value.pathname.startsWith('/state/checkpoints'));
  expect(ordinaryWrites).toHaveLength(0);
  expect(healthy.requests.filter(value => value.pathname === '/management/commands' && value.bytes > 2)).toEqual(expect.arrayContaining([expect.objectContaining({ protocol: 'management-commands-v1' })]));
  expect(healthy.requests.filter(value => value.pathname === '/management/commands').every(value => value.bytes <= 16_384)).toBe(true);
  const firstPage = await feed(1, 2);
  expect(firstPage).toMatchObject({ ok: true, afterRevision: 1, nextRevision: 3, hasMore: true });
  expect(firstPage.events.map(value => value.revision)).toEqual([2, 3]);
  expect(await feed(firstPage.nextRevision, 50)).toMatchObject({ ok: true, nextRevision: 5, hasMore: false });

  // Compatibility repair is a separate snapshot operation. Reuse its exact
  // manifest/ID when adding the protocol header after an old client is refused.
  const canonical = await (await fetch(`${api}/state/${commandSmokeAccount}`, { headers })).json();
  const source = Buffer.from(JSON.stringify(canonical.state));
  const manifest = { protocol: 'checkpoint-v1', accountKey: commandSmokeAccount, mutationId: 'immutable-compatible-repair', expectedRevision: canonical.revision,
    sourceBytes: source.length, chunkCount: Math.ceil(source.length / 262_144), sha256: createHash('sha256').update(source).digest('hex') };
  const begun = await (await fetch(`${api}/state/checkpoints`, { method: 'POST', headers, body: JSON.stringify(manifest) })).json();
  expect(begun.ok).toBe(true);
  for (let index = 0; index < manifest.chunkCount; index += 1) {
    const result = await fetch(`${api}/state/checkpoints/${begun.id}/chunks/${index}`, { method: 'POST', headers,
      body: JSON.stringify({ accountKey: commandSmokeAccount, data: source.subarray(index * 262_144, (index + 1) * 262_144).toString('base64') }) });
    expect(result.ok).toBe(true);
  }
  const finalize = extra => fetch(`${api}/state/checkpoints/${begun.id}/finalize`, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify({ accountKey: commandSmokeAccount }) });
  expect((await finalize({})).status).toBe(426);
  expect(await (await finalize({ 'x-orbit-management-protocol': 'management-commands-v1' })).json()).toMatchObject({ ok: true, revision: 6, mutationId: manifest.mutationId });
  expect(await feed(5)).toMatchObject({ ok: true, events: [{ revision: 6, kind: 'checkpoint-required' }] });
  await control('delete-event/3');
  expect(await feed(2)).toMatchObject({ ok: false, code: 'COMMAND_CHECKPOINT_REQUIRED', checkpointRequired: true });
  await control('privacy-floor');
  const privateReceipt = await lookup(original.operationId);
  expect(privateReceipt).toMatchObject({ ok: false, code: 'COMMAND_CHECKPOINT_REQUIRED', operationStatus: 'committed', revision: 2 });
  expect(privateReceipt).not.toHaveProperty('delta');

  // A durable emergency snapshot and domain commands cannot race as competing
  // local intent. Receipt/cancel recovery remains available while it is held.
  const latest = await (await fetch(`${api}/state/${commandSmokeAccount}`, { headers })).json();
  await control('checkpoint-unavailable');
  const held = await page.evaluate(({ state, revision }) => window.tableManagerDesktop.saveState(state, { expectedRevision: revision }), { state: latest.state, revision: latest.revision });
  expect(held).toMatchObject({ ok: false, pending: true });
  const beforeBlocked = (await control()).requests.filter(value => value.pathname === '/management/commands').length;
  const blockedCommand = commandSmokeCommand('wait-for-emergency-save', 'interest-6');
  expect(await execute(blockedCommand)).toMatchObject({ ok: false, code: 'SNAPSHOT_PENDING' });
  expect((await control()).requests.filter(value => value.pathname === '/management/commands')).toHaveLength(beforeBlocked);
  await control('resume');
  const pendingFile = path.join(process.env.TABLEMANAGER_USER_DATA_DIR, 'tablemanager-cache.json');
  await expect.poll(async () => JSON.parse(await readFile(pendingFile, 'utf8')).accounts[commandSmokeAccount].pendingSave ?? null, { timeout: 20_000 }).toBeNull();
  expect(await execute(blockedCommand)).toMatchObject({ ok: true, status: 'committed' });
  expect((await control()).ledgerTotal).toBe(75);
  expect((await control()).retainedCharacters).toBe(710_000);
  const log = await readFile(path.join(process.env.TABLEMANAGER_USER_DATA_DIR, 'orbit-api.log'), 'utf8');
  expect(log).not.toContain(commandSmokeKey);
  expect(log).not.toContain('Synthetic Historical Player');
  expect(errors).toEqual([]);
  const sorted = latencies.toSorted((left, right) => left - right);
  console.log(JSON.stringify({ check: 'management-command-ipc', passed: true, retainedSourceBytes: healthy.sourceBytes,
    successfulTransportSamples: sorted.length, p95TransportMs: Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
    coverage: ['real-Electron-IPC', 'bounded-domain-body', 'lost-ACK-process-restart-original-ID', 'cancel', 'tenant-auth', '429', 'concurrency', 'feed-gap', 'privacy-floor', 'protocol-gate', 'snapshot-pending'] }));
} finally { await close(); }
