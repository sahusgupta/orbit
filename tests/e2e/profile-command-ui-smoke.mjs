import { chromium, _electron as electron, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createProfileSmokeState, profileSmokeAccount, profileSmokeKey } from './fixtures/profile-command-state.mjs';

const runtime = process.env.ORBIT_PROFILE_UI_RUNTIME;
const origin = `http://127.0.0.1:${runtime === 'electron' ? 5173 : 4175}`;
const api = 'http://127.0.0.1:4185';
if (!['browser', 'electron'].includes(runtime) || process.env.ORBIT_PROFILE_SMOKE_ISOLATED !== '1' || process.env.ORBIT_PROFILE_SMOKE_UI !== 'true'
  || process.env.ORBIT_API_URL !== api || process.env.VITE_ENABLE_FIREBASE_SYNC !== 'false' || !process.env.ORBIT_PROFILE_SMOKE_PROFILE?.includes('orbit-profile-ui-')) throw new Error('Use the isolated profile UI launcher.');
const control = async (action = 'snapshot') => { const result = await fetch(`${api}/__profiles/${action}`, { headers: { 'x-orbit-api-key': profileSmokeKey } }); if (!result.ok) throw new Error('Profile control unavailable.'); return result.json(); };
let app; let context; let page; const errors = []; const consoleErrors = []; const blockedHosts = [];
const visualDirectory = path.resolve('out/profile-command-ui');
const close = async () => { const previousApp = app; const previousContext = context; app = undefined; context = undefined; if (previousApp) await previousApp.close(); else if (previousContext) await previousContext.close(); };
const launch = async (seed = false) => {
  if (runtime === 'electron') {
    app = await electron.launch({ args: ['electron/main.cjs'], cwd: process.cwd(), env: { ...process.env }, timeout: 30_000 });
    await expect.poll(() => app.windows().some(value => value.url().startsWith(origin))).toBe(true);
    context = app.context(); page = app.windows().find(value => value.url().startsWith(origin));
  } else { context = await chromium.launchPersistentContext(process.env.ORBIT_PROFILE_SMOKE_PROFILE, { headless: true, viewport: { width: 1440, height: 1000 } }); page = context.pages()[0] || await context.newPage(); }
  if (runtime === 'electron') await page.setViewportSize({ width: 1040, height: 800 });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === api || url.origin === origin || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
    blockedHosts.push(url.origin); return route.abort('blockedbyclient');
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', value => { if (value.type() === 'error') consoleErrors.push(value.text()); });
  await page.goto(`${origin}/#/profiles`);
  if (seed) {
    await page.evaluate(({ state, accountKey }) => {
      const key = `table-manager-state-v1:${accountKey}`;
      localStorage.setItem(key, JSON.stringify(state)); localStorage.setItem('table-manager-state-v1:last-account', key);
      localStorage.setItem(`table-manager-state-v1:auth:${accountKey}`, JSON.stringify({ expiresAt: '2099-12-31' }));
    }, { state: createProfileSmokeState(), accountKey: profileSmokeAccount });
    await page.reload();
  }
  await expect(page.getByRole('heading', { name: 'Players', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(card(1)).toBeVisible({ timeout: 30_000 });
};
const card = number => page.locator('.profile-card').filter({ has: page.getByRole('heading', { name: `Synthetic Profile ${number}`, exact: true }) });
const badge = number => card(number).getByRole('status').filter({ hasText: 'Check-in pending; review updates' });
const journalPending = () => page.evaluate(() => new Promise((resolve, reject) => {
  const opened = indexedDB.open('orbit-management-commands-v1'); opened.onerror = () => reject(opened.error);
  opened.onsuccess = () => { const database = opened.result; const transaction = database.transaction('heads', 'readonly'); const request = transaction.objectStore('heads').getAll();
    request.onsuccess = () => resolve(request.result.reduce((sum, head) => sum + head.pendingCount, 0)); request.onerror = () => reject(request.error); transaction.oncomplete = () => database.close(); };
}));
const review = async () => { await page.locator('.orbit-sync-state').getByRole('button', { name: 'Review', exact: true }).click(); await expect(page.getByRole('heading', { name: 'Pending work', exact: true })).toBeVisible(); };
const closeReview = () => page.locator('.pending-work-dialog').getByRole('button', { name: 'Close', exact: true }).click();
const reviewCompactLayouts = async () => {
  if (runtime !== 'electron') return;
  const reviewButton = () => page.locator('.orbit-sync-state').getByRole('button', { name: 'Review', exact: true });
  const reachable = async () => {
    await expect(reviewButton()).toBeVisible(); await expect(reviewButton()).toBeInViewport();
    const label = page.locator('.orbit-sidebar-footer .orbit-sync-state span');
    await expect(label).toBeVisible(); await expect(label).toBeInViewport();
    const labelBox = await label.boundingBox(), railBox = await page.locator('.orbit-sidebar').boundingBox();
    if (!labelBox || !railBox) throw new Error('Expected visible sync label and navigation rail.');
    expect(labelBox.x).toBeGreaterThanOrEqual(railBox.x);
    expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(railBox.x + railBox.width);
  };
  for (const width of [901, 1040, 1120, 1121]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => window.innerWidth)).toBe(width);
    await reachable();
  }
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  await reachable();
  await review(); await expect(page.locator('.pending-work-dialog')).toContainText('Synthetic Profile 1'); await closeReview();
  await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
  await page.setViewportSize({ width: 900, height: 800 });
  await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
  await review(); await expect(page.locator('.pending-work-dialog')).toContainText('Synthetic Profile 1'); await closeReview();
  await page.getByRole('button', { name: 'Close navigation', exact: true }).click();
  await page.setViewportSize({ width: 1040, height: 800 });
};
const pendingOnly = async number => {
  await expect(badge(number)).toBeVisible();
  await expect(card(number).getByRole('button', { name: 'Check in', exact: true })).toBeDisabled();
  await expect(card(number).locator('.profile-card-header .status-pill')).toHaveText('Not checked in');
};
const confirmed = async number => {
  await expect(badge(number)).toHaveCount(0, { timeout: 40_000 });
  await expect(card(number).locator('.profile-card-header .status-pill')).toHaveText('In club', { timeout: 40_000 });
  await expect(card(number).getByRole('button', { name: 'Check out', exact: true })).toBeEnabled();
};
try {
  await launch(true);
  await expect(page.locator('.orbit-sync-state')).toContainText('Server saved · player updates delayed', { timeout: 30_000 });
  expect((await control()).sourceBytes).toBeGreaterThan(2_000_000);
  expect((await control()).profileTypeEnabled).toBe(false);
  expect((await control()).capabilityReads.some(row => row.profileEnabled === false)).toBe(true);
  const activationStarted = performance.now();
  await control('profile-type-on');
  await expect.poll(async () => (await control()).capabilityReads.some(row => row.profileEnabled === true), { timeout: 25_000 }).toBe(true);
  const capabilityActivationMs = Math.round(performance.now() - activationStarted);
  expect(await journalPending()).toBe(0);
  await control('offline');
  await card(1).getByRole('button', { name: 'Check in', exact: true }).click();
  await expect(page.locator('.orbit-sync-state')).toContainText('Sync issue', { timeout: 15_000 });
  expect(await journalPending()).toBe(0); await expect(badge(1)).toHaveCount(0);
  expect((await control()).requests.filter(row => row.pathname === '/management/commands')).toHaveLength(0);
  const beforeRecovery = (await control('resume')).changeReads;
  await expect.poll(async () => (await control()).changeReads, { timeout: 30_000 }).toBeGreaterThan(beforeRecovery);

  await control('post-outage');
  const queuedAt = performance.now();
  await card(1).getByRole('button', { name: 'Check in', exact: true }).click();
  await pendingOnly(1); const durableFeedbackMs = Math.round(performance.now() - queuedAt);
  await expect.poll(journalPending).toBe(1);
  await expect.poll(async () => (await control()).requests.some(row => row.profileId === 'profile-1' && row.status === 503)).toBe(true);
  const firstOperation = (await control()).requests.find(row => row.profileId === 'profile-1').operationId;
  expect(await control()).toMatchObject({ checkInCount: 0, presenceByProfile: { 'profile-1': false } });
  await mkdir(visualDirectory, { recursive: true });
  await page.screenshot({ path: path.join(visualDirectory, `${runtime}-pending-only-directory.png`) });
  await reviewCompactLayouts();
  await review(); await page.screenshot({ path: path.join(visualDirectory, `${runtime}-pending-profile-review.png`) });
  await close(); await launch(); await pendingOnly(1);
  expect(await journalPending()).toBe(1);
  await control('resume'); await confirmed(1);
  await expect.poll(journalPending).toBe(0);
  expect(await control()).toMatchObject({ revision: 2, checkInsByProfile: { 'profile-1': 1 }, presenceByProfile: { 'profile-1': true } });
  const firstPosts = (await control()).requests.filter(row => row.profileId === 'profile-1' && row.pathname === '/management/commands');
  expect(new Set(firstPosts.map(row => row.operationId))).toEqual(new Set([firstOperation]));
  expect(new Set(firstPosts.map(row => row.bodyHash)).size).toBe(1);

  const healthyAt = performance.now();
  await card(2).getByRole('button', { name: 'Check in', exact: true }).click(); await confirmed(2);
  const healthyConfirmationMs = Math.round(performance.now() - healthyAt);
  expect(await control()).toMatchObject({ revision: 3, checkInsByProfile: { 'profile-2': 1 }, interestIdsByProfile: { 'profile-2': ['legacy-profile-interest'] },
    legacyNotesCharacters: 7000, legacyManualCharacters: 7000, legacyFutureFieldRetained: true });

  await control('lose-ack');
  await card(4).getByRole('button', { name: 'Check in', exact: true }).click();
  await expect.poll(async () => (await control()).checkInsByProfile['profile-4']).toBe(1);
  await pendingOnly(4); expect(await journalPending()).toBe(1);
  const lostOperation = (await control()).requests.find(row => row.responseLost).operationId;
  await close(); await launch(); await review();
  await expect(page.locator('.pending-work-dialog')).toContainText('Synthetic Profile 4');
  await control('resume');
  await expect(page.locator('.pending-work-dialog')).toContainText('No unresolved arrivals or check-ins', { timeout: 40_000 });
  await closeReview(); await confirmed(4);
  const lostPosts = (await control()).requests.filter(row => row.profileId === 'profile-4' && row.pathname === '/management/commands');
  expect(new Set(lostPosts.map(row => row.operationId))).toEqual(new Set([lostOperation]));
  expect(new Set(lostPosts.map(row => row.bodyHash)).size).toBe(1);
  expect(await control()).toMatchObject({ revision: 4, checkInsByProfile: { 'profile-4': 1 } });

  await control('post-outage');
  await card(3).getByRole('button', { name: 'Check in', exact: true }).click(); await pendingOnly(3);
  await review(); await control('fail-cancel/401');
  await page.locator('.pending-work-dialog li').filter({ has: page.getByText('Synthetic Profile 3', { exact: true }) })
    .getByRole('button', { name: 'Cancel pending check-in', exact: true }).click();
  await expect(page.locator('.pending-work-dialog')).toContainText('Sign in to the original account');
  await control('offline'); await close(); await launch(); await review();
  await expect(page.locator('.pending-work-dialog')).toContainText('Synthetic Profile 3');
  await control('resume'); await page.locator('.pending-work-dialog').getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.locator('.pending-work-dialog')).toContainText('No unresolved arrivals or check-ins', { timeout: 40_000 });
  await closeReview(); await expect(card(3).locator('.profile-card-header .status-pill')).toHaveText('Not checked in');
  await expect.poll(journalPending).toBe(0);
  await expect(page.locator('.orbit-sync-state')).toContainText('Server saved · player updates delayed');
  const final = await control();
  expect(final).toMatchObject({ revision: 4, checkInCount: 3, checkInsByProfile: { 'profile-1': 1, 'profile-2': 1, 'profile-3': 0, 'profile-4': 1 },
    ledgerTotal: 75, retainedCharacters: 710_000, legacyNotesCharacters: 7000, legacyManualCharacters: 7000, legacyFutureFieldRetained: true });
  expect(final.requests.filter(row => row.pathname === '/state' || row.pathname.startsWith('/state/checkpoints'))).toHaveLength(0);
  expect(final.requests.filter(row => row.type === 'profile.checkIn').every(row => row.bytes <= 16_384)).toBe(true);
  expect(blockedHosts).toEqual([]); expect(errors).toEqual([]);
  expect(consoleErrors.filter(value => value.includes('orbit-render-incident'))).toEqual([]);
  console.log(JSON.stringify({ check: 'profile-command-real-ui', runtime, passed: true, retainedSourceBytes: final.sourceBytes, capabilityActivationMs, durableFeedbackMs, healthyConfirmationMs, visualDirectory,
    coverage: ['actual-Root-journal-API', 'live-type-off-on-without-reload', 'offline-admission-zero-intent', 'POST503-pending-only-marker', 'restart-exact-operation', 'created-updated-long-metadata', 'lost-ACK-restart-no-ledger-duplicate', 'Review-cancel401-restart', 'publication-delay-truth', 'no-snapshot-writes', ...(runtime === 'electron' ? ['compact-desktop-and-collapsed-Review-access', 'mobile-drawer-Review-access'] : [])] }));
} catch (error) {
  console.error('Profile UI fixture:', await control()); console.error('Profile UI runtime:', { runtime, errors, consoleErrors });
  console.error('Profile UI screen:', await page?.locator('body').innerText().then(value => value.slice(0, 3500)).catch(() => 'closed'));
  await review().catch(() => undefined);
  console.error('Profile UI recovery details:', await page?.locator('.pending-work-dialog').innerText().catch(() => 'unavailable'));
  throw error;
} finally { await close(); }
