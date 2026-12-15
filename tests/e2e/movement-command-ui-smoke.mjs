import { chromium, _electron as electron, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createMovementState, recordingAccount, recordingKey, recordingProfileName } from './fixtures/movement-command-state.mjs';

const runtime = process.env.ORBIT_RECORDING_UI_RUNTIME;
const origin = `http://127.0.0.1:${runtime === 'electron' ? 5173 : 4175}`, api = 'http://127.0.0.1:4185';
if (!['browser', 'electron'].includes(runtime) || process.env.ORBIT_MOVEMENT_SMOKE_ISOLATED !== '1'
  || process.env.ORBIT_RECORDING_SMOKE_ISOLATED !== '1' || process.env.ORBIT_RECORDING_SMOKE_UI !== 'true'
  || process.env.ORBIT_API_URL !== api || process.env.ORBIT_FIRESTORE_MEMORY !== 'true' || process.env.VITE_ENABLE_FIREBASE_SYNC !== 'false'
  || !process.env.ORBIT_RECORDING_SMOKE_PROFILE?.includes('orbit-recording-ui-')) throw Error('Use the isolated movement UI launcher.');
const control = async (action = 'snapshot') => { const response = await fetch(`${api}/__recording/${action}`, { headers: { 'x-orbit-api-key': recordingKey } });
  if (!response.ok) throw Error('Movement control unavailable.'); return response.json(); };
let app, context, page, metrics;
const errors = [], consoleErrors = [], blockedHosts = [], confirmedActionMs = [], resourceSamples = [];
const directory = path.resolve('out/movement-command-ui');
const close = async () => { const previousApp = app, previousContext = context; app = undefined; context = undefined;
  if (previousApp) await previousApp.close(); else if (previousContext) await previousContext.close(); };
const playerButton = (number, seat) => page.getByRole('button', { name: `Open details for ${recordingProfileName(number)} at seat ${seat}`, exact: true });
const region = number => page.getByRole('region', { name: recordingProfileName(number), exact: true });
const go = id => page.goto(`${origin}/#/table?sessionId=${id}`);
const launch = async (seed = false, table = 'synthetic-session') => {
  if (runtime === 'electron') {
    app = await electron.launch({ args: ['electron/main.cjs'], cwd: process.cwd(), env: { ...process.env }, timeout: 30_000 });
    await expect.poll(() => app.windows().some(value => value.url().startsWith(origin))).toBe(true);
    context = app.context(); page = app.windows().find(value => value.url().startsWith(origin));
  } else { context = await chromium.launchPersistentContext(process.env.ORBIT_RECORDING_SMOKE_PROFILE, { headless: true, viewport: { width: 1500, height: 1100 } }); page = context.pages()[0] || await context.newPage(); }
  if (runtime === 'electron') await page.setViewportSize({ width: 1024, height: 650 });
  await context.route('**/*', route => { const url = new URL(route.request().url());
    if ([api, origin].includes(url.origin) || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
    blockedHosts.push(url.origin); return route.abort('blockedbyclient'); });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', value => { if (value.type() === 'error') consoleErrors.push(value.text()); });
  await go(table);
  if (seed) {
    await page.evaluate(({ state, accountKey }) => { const key = `table-manager-state-v1:${accountKey}`;
      localStorage.setItem(key, JSON.stringify(state)); localStorage.setItem('table-manager-state-v1:last-account', key);
      localStorage.setItem(`table-manager-state-v1:auth:${accountKey}`, JSON.stringify({ expiresAt: '2099-12-31' }));
    }, { state: createMovementState(), accountKey: recordingAccount }); await page.reload();
  }
  await expect(page.locator('.orbit-sync-state')).toBeVisible({ timeout: 30_000 });
  metrics = await context.newCDPSession(page); await metrics.send('Performance.enable');
};
const pendingCount = () => page.evaluate(async () => {
  if (!(await indexedDB.databases()).some(value => value.name === 'orbit-management-commands-v1' && value.version >= 1)) return -1;
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('orbit-management-commands-v1'); request.onerror = () => reject(request.error);
    request.onsuccess = () => { const database = request.result;
      if (!database.objectStoreNames.contains('heads')) { database.close(); resolve(-1); return; }
      const transaction = database.transaction('heads', 'readonly'), rows = transaction.objectStore('heads').getAll();
      rows.onsuccess = () => resolve(rows.result.reduce((total, row) => total + row.pendingCount, 0)); rows.onerror = () => reject(rows.error); transaction.oncomplete = () => database.close(); };
  });
});
const healthy = async (startup = false) => { await expect.poll(pendingCount, { timeout: 40_000 }).toBe(0);
  await expect(page.locator('.orbit-sync-state')).toContainText('Server saved · player updates delayed', { timeout: startup ? 30_000 : 5000 }); };
const details = async (number, seat) => { if (!(await region(number).isVisible())) await playerButton(number, seat).click(); await expect(region(number)).toBeVisible(); return region(number); };
const closeDetails = number => region(number).getByRole('button', { name: 'Close player details', exact: true }).click();
const review = async () => { await page.locator('.orbit-sync-state').getByRole('button', { name: 'Review', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Pending work', exact: true })).toBeVisible(); };
const closeReview = () => page.locator('.pending-work-dialog').getByRole('button', { name: 'Close', exact: true }).click();
const pendingRow = id => page.locator('.pending-work-dialog li').filter({ has: page.locator('p').filter({ hasText: new RegExp(`^Original target:.*session ${id}(?: · |$)`) }) });
const raw = (snapshot, id) => snapshot.playerSessions.find(row => row.id === id);
const posts = (snapshot, type) => snapshot.requests.filter(row => row.pathname === '/management/commands' && row.type === type);
const sampleResources = async () => {
  const report = await metrics.send('Performance.getMetrics');
  const rendererHeapBytes = report.metrics.find(row => row.name === 'JSHeapUsedSize')?.value;
  if (!Number.isFinite(rendererHeapBytes)) throw Error('Renderer heap metrics unavailable.');
  const snapshot = await control(); resourceSamples.push({ rendererHeapBytes, apiRssBytes: snapshot.fixtureResources.rssBytes, apiHeapBytes: snapshot.fixtureResources.heapUsedBytes });
};
try {
  await launch(true); await healthy(true); await expect(playerButton(12, 2)).toBeVisible(); await expect(playerButton(11, 1)).toBeVisible();
  const initial = await control(); expect(initial.historyBytes).toBeGreaterThan(2_000_000); expect(raw(initial, 'movement-selected')).not.toHaveProperty('seatNumber');
  expect(initial.activeTableCount).toBe(39); expect(initial.activePlayerCount).toBe(219); await sampleResources();
  await control('offline'); let form = await details(12, 2);
  await form.getByRole('combobox', { name: 'Move to table', exact: true }).selectOption('movement-third');
  await expect(form).toContainText(/online|connect|unavailable|Recover current canonical/i);
  await form.getByRole('combobox', { name: 'Seat', exact: true }).selectOption('4');
  await expect(form.getByRole('combobox', { name: 'Seat', exact: true })).toHaveValue('2');
  expect(await pendingCount()).toBe(0); expect((await control()).requests.filter(row => row.pathname === '/management/commands')).toHaveLength(0);
  await closeDetails(12); const reads = (await control('resume')).changeReads;
  await expect.poll(async () => (await control()).changeReads, { timeout: 30_000 }).toBeGreaterThan(reads);

  await control('post-outage'); form = await details(11, 1); const start = performance.now();
  await form.getByRole('combobox', { name: 'Move to table', exact: true }).selectOption('movement-target');
  await expect.poll(pendingCount).toBe(1); const localFeedbackMs = Math.round(performance.now() - start);
  await expect(form).toContainText('Pending server confirmation'); await expect(form.getByRole('combobox', { name: 'Move to table', exact: true })).toHaveValue('movement-target');
  await expect(playerButton(11, 1)).toBeVisible(); await expect(playerButton(12, 2)).toBeVisible();
  expect(raw(await control(), 'movement-peer').tableId).toBe('synthetic-session');
  await expect.poll(async () => posts(await control(), 'session.move').length).toBeGreaterThan(0);
  const firstId = posts(await control(), 'session.move')[0].operationId;
  await mkdir(directory, { recursive: true }); await page.screenshot({ path: path.join(directory, `${runtime}-pending-move.png`) });
  await closeDetails(11); await review(); await expect(pendingRow('movement-peer')).toContainText(/move/i);
  await close(); await launch(); await review(); await expect(pendingRow('movement-peer')).toBeVisible();
  await control('resume'); await expect.poll(pendingCount, { timeout: 40_000 }).toBe(0); await closeReview(); await healthy();
  await expect(playerButton(11, 1)).toHaveCount(0); await expect(playerButton(12, 2)).toBeVisible();
  let snapshot = await control(); expect(raw(snapshot, 'movement-selected')).toMatchObject({ tableId: 'synthetic-session', seatNumber: 2 });
  expect(raw(snapshot, 'movement-peer')).toMatchObject({ tableId: 'movement-target', seatNumber: 1 });
  expect(new Set(posts(snapshot, 'session.move').map(row => row.operationId))).toEqual(new Set([firstId]));

  await control('lose-ack'); form = await details(12, 2);
  await form.getByRole('combobox', { name: 'Move to table', exact: true }).selectOption('movement-third');
  await expect.poll(async () => raw(await control(), 'movement-selected').tableId).toBe('movement-third'); await expect.poll(pendingCount).toBe(1);
  await expect(form).toContainText('Pending server confirmation'); await expect(playerButton(12, 2)).toBeVisible();
  const lostId = (await control()).requests.find(row => row.responseLost).operationId;
  await close(); await launch(); await review(); await expect(pendingRow('movement-selected')).toBeVisible();
  await control('resume'); await expect.poll(pendingCount, { timeout: 40_000 }).toBe(0); await closeReview(); await healthy();
  await go('movement-third'); await expect(playerButton(12, 2)).toBeVisible();
  snapshot = await control(); expect(snapshot.movementEvents).toHaveLength(2);
  const lostPosts = posts(snapshot, 'session.move').filter(row => row.operationId === lostId);
  expect(lostPosts.length).toBeGreaterThanOrEqual(2); expect(new Set(lostPosts.map(row => row.bodyHash)).size).toBe(1);

  form = await details(12, 2); await form.getByRole('combobox', { name: 'Seat', exact: true }).selectOption('4');
  await expect(playerButton(12, 4)).toBeVisible(); await healthy(); expect(raw(await control(), 'movement-selected').seatNumber).toBe(4);
  // Measure repeated healthy staff corrections in this synthetic >2MB venue. This includes UI admission and canonical confirmation.
  for (let index = 0; index < 20; index += 1) {
    const from = index % 2 === 0 ? 4 : 5, to = index % 2 === 0 ? 5 : 4;
    form = await details(12, from); const began = performance.now();
    await form.getByRole('combobox', { name: 'Seat', exact: true }).selectOption(String(to));
    await expect(playerButton(12, to)).toBeVisible(); await healthy(); confirmedActionMs.push(Math.round(performance.now() - began));
    if (index % 5 === 4) await sampleResources();
  }
  expect((await control()).movementCorrections).toHaveLength(21);
  await control('post-outage'); form = await details(12, 4);
  await form.getByRole('combobox', { name: 'Seat', exact: true }).selectOption('6'); await expect.poll(pendingCount).toBe(1);
  await expect(form.getByRole('combobox', { name: 'Seat', exact: true })).toHaveValue('4'); await closeDetails(12); await review();
  await control('fail-cancel/401'); await pendingRow('movement-selected').getByRole('button', { name: /Cancel pending/ }).click();
  await expect(pendingRow('movement-selected')).toContainText('Sign in to the original account');
  await control('offline'); await close(); await launch(false, 'movement-third'); await review(); await expect(pendingRow('movement-selected')).toBeVisible();
  await control('resume'); await page.locator('.pending-work-dialog').getByRole('button', { name: 'Resume', exact: true }).click();
  await expect.poll(pendingCount, { timeout: 40_000 }).toBe(0); await closeReview(); await healthy();
  expect((await control()).movementCorrections).toHaveLength(21); await expect(playerButton(12, 4)).toBeVisible();

  await control('capacity-next/6'); form = await details(12, 4);
  await form.getByRole('combobox', { name: 'Move to table', exact: true }).selectOption('movement-target');
  await expect.poll(pendingCount).toBe(1); await expect(form).toContainText(/review|conflict/i);
  await closeDetails(12); await review(); await expect(pendingRow('movement-selected')).toContainText(/review|conflict/i);
  await expect(pendingRow('movement-selected').getByRole('button', { name: /Retry/i })).toHaveCount(0);
  const final = await control(); expect(final.movementEvents).toHaveLength(2); expect(final.movementCorrections).toHaveLength(21);
  expect(raw(final, 'movement-selected')).toMatchObject({ tableId: 'movement-third', seatNumber: 4 });
  expect(final.historyHash).toBe(initial.historyHash); expect(final.historyRows).toBe(5001); expect(final.financialTotal).toBe(75);
  expect(final.requests.filter(row => row.pathname === '/state' || row.pathname.startsWith('/state/checkpoints'))).toHaveLength(0);
  expect(final.requests.every(row => row.bytes <= 16_384)).toBe(true); expect(final.blockedHosts).toEqual([]);
  expect(blockedHosts).toEqual([]); expect(errors).toEqual([]); expect(consoleErrors.filter(value => value.includes('orbit-render-incident'))).toEqual([]);
  const sorted = [...confirmedActionMs].sort((a, b) => a - b), p95 = sorted[Math.ceil(sorted.length * 0.95) - 1];
  expect(p95).toBeLessThan(5000);
  await sampleResources();
  const sampledMaxRendererHeapBytes = Math.max(...resourceSamples.map(row => row.rendererHeapBytes)), sampledMaxApiRssBytes = Math.max(...resourceSamples.map(row => row.apiRssBytes));
  expect(sampledMaxRendererHeapBytes).toBeLessThan(512 * 1024 * 1024); expect(sampledMaxApiRssBytes).toBeLessThan(512 * 1024 * 1024);
  console.log(JSON.stringify({ check: 'movement-command-real-ui', runtime, passed: true, historyRows: final.historyRows, historyBytes: final.historyBytes,
    historyHash: final.historyHash, activeTableCount: final.activeTableCount, activePlayerCount: final.activePlayerCount,
    localFeedbackMs, confirmedActionMs, confirmedActionP95Ms: p95, staffActionBudgetMs: 5000,
    resourceSamples, sampledMaxRendererHeapBytes, sampledMaxApiRssBytes, fixtureMemoryBudgetBytes: 512 * 1024 * 1024,
    qualification: '20 synthetic healthy corrections across a 39-table/219-player room; p95 includes UI admission through canonical confirmation. Memory values are samples, not measured peaks. One capacity conflict remains protected.',
    coverage: ['actual-Root-encrypted-journal-API', 'two-offline-types-zero-intent', 'POST503-move-no-optimism', 'restart-original-ID-body', 'lost-ACK-move',
      'two-step-normalization-stable-peer-seat', 'canonical-only-seat-correction', 'cancel401-restart', 'capacity-race-no-retry', 'history-hash-retained', 'publication-delay', 'no-snapshot-posts'] }));
} catch (error) {
  console.error('Movement UI fixture summary:', await control()); console.error('Movement UI runtime:', { runtime, errors, consoleErrors });
  console.error('Movement UI screen:', await page?.locator('body').innerText().then(value => value.slice(0, 4000)).catch(() => 'closed')); throw error;
} finally { await close(); }
