import { chromium, expect } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { commandSmokeAccount, commandSmokeKey, createCommandSmokeState } from './fixtures/management-command-state.mjs';

const origin = 'http://127.0.0.1:4175';
const api = 'http://127.0.0.1:4185';
if (process.env.ORBIT_COMMAND_SMOKE_ISOLATED !== '1' || process.env.ORBIT_COMMAND_SMOKE_UI !== 'true'
  || process.env.VITE_ENABLE_FIREBASE_SYNC !== 'false' || !process.env.ORBIT_COMMAND_SMOKE_PROFILE?.includes('orbit-command-ui-')) {
  throw new Error('Use the isolated command UI launcher.');
}
const control = async (action = 'snapshot') => {
  const result = await fetch(`${api}/__commands/${action}`, { headers: { 'x-orbit-api-key': commandSmokeKey } });
  if (!result.ok) throw new Error('The isolated UI command control failed.');
  return result.json();
};
let context;
let page;
let apiUnavailable = false;
const pageErrors = [];
const consoleErrors = [];
const blockedHosts = [];
const commandBodies = [];
const visualDirectory = path.resolve('out/management-command-ui');
const branding = JSON.parse(await readFile(new URL('../../branding.config.json', import.meta.url), 'utf8'));
const close = async () => { const previous = context; context = undefined; if (previous) await previous.close(); };
const launch = async (seed = false) => {
  context = await chromium.launchPersistentContext(process.env.ORBIT_COMMAND_SMOKE_PROFILE, { headless: true });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === api && apiUnavailable) return route.abort('connectionrefused');
    if (url.origin === api || url.origin === origin) return route.continue();
    blockedHosts.push(url.origin); return route.abort();
  });
  page = context.pages()[0] || await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('request', request => {
    if (request.method() === 'POST' && request.url() === `${api}/management/commands`) {
      const body = request.postDataBuffer();
      if (body) commandBodies.push(body.toString('utf8'));
    }
  });
  await page.goto(origin);
  if (seed) {
    await page.evaluate(({ state, accountKey }) => {
      const key = `table-manager-state-v1:${accountKey}`;
      localStorage.setItem(key, JSON.stringify(state));
      localStorage.setItem('table-manager-state-v1:last-account', key);
      localStorage.setItem(`table-manager-state-v1:auth:${accountKey}`, JSON.stringify({ expiresAt: '2099-12-31' }));
    }, { state: createCommandSmokeState(), accountKey: commandSmokeAccount });
    await page.reload();
  }
  await expect(page.getByRole('button', { name: /^Open waitlist,/ })).toBeVisible({ timeout: 30_000 });
};
const openWaitlist = async () => {
  if (!await page.locator('.waitlist-popup-content').isVisible()) await page.getByRole('button', { name: /^Open waitlist,/ }).click();
};
const row = number => page.locator('.waitlist-popup-row').filter({ has: page.getByText(`Synthetic Arrival ${number}`, { exact: true }) });
const closeWaitlist = async () => { if (await page.locator('.waitlist-popup-content').isVisible()) await page.getByRole('button', { name: 'Close waitlist', exact: true }).click(); };
const review = async () => {
  await closeWaitlist();
  await page.locator('.orbit-sync-state').getByRole('button', { name: 'Review', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Pending work', exact: true })).toBeVisible();
};
const capturePendingUi = async () => {
  await mkdir(visualDirectory, { recursive: true });
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: path.join(visualDirectory, 'pending-floor-light.png') });
  await closeWaitlist();
  await page.screenshot({ path: path.join(visualDirectory, 'pending-sync-footer-light.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect.poll(async () => Math.round((await page.locator('.orbit-sidebar').boundingBox()).x)).toBe(0);
  const reviewBounds = await page.locator('.orbit-sync-state').getByRole('button', { name: 'Review', exact: true }).boundingBox();
  expect(reviewBounds.x).toBeGreaterThanOrEqual(0);
  expect(reviewBounds.x + reviewBounds.width).toBeLessThanOrEqual(391);
  await page.screenshot({ path: path.join(visualDirectory, 'pending-sync-footer-mobile-light.png') });
  await page.locator('.orbit-sync-state').screenshot({ path: path.join(visualDirectory, 'pending-sync-indicator-mobile-light.png') });
  await page.getByRole('button', { name: 'Close navigation', exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await review();
  await page.screenshot({ path: path.join(visualDirectory, 'pending-review-light.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = page.locator('.pending-work-dialog');
  const bounds = await dialog.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(391);
  await page.screenshot({ path: path.join(visualDirectory, 'pending-review-mobile-light.png') });
  const previousTheme = await page.evaluate(theme => {
    const previous = { className: document.body.className, style: document.body.getAttribute('style') };
    document.body.classList.add('low-light');
    for (const [key, value] of Object.entries(theme)) {
      document.body.style.setProperty(`--${key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`, String(value));
    }
    return previous;
  }, branding.theme.lowLight);
  await page.screenshot({ path: path.join(visualDirectory, 'pending-review-mobile-dark.png') });
  await dialog.getByRole('button', { name: 'Close', exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(visualDirectory, 'pending-review-mobile-dark-footer.png') });
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await openWaitlist();
  await page.screenshot({ path: path.join(visualDirectory, 'pending-floor-mobile-dark.png') });
  await page.evaluate(previous => {
    document.body.className = previous.className;
    if (previous.style === null) document.body.removeAttribute('style'); else document.body.setAttribute('style', previous.style);
  }, previousTheme);
  await page.setViewportSize(viewport);
};

try {
  await launch(true);
  // This isolated fixture deliberately has no player publisher. Its seeded
  // durable outbox must remain distinguishable from management confirmation.
  await expect(page.locator('.orbit-sync-state')).toContainText('Server saved · player updates delayed', { timeout: 30_000 });
  expect((await control()).sourceBytes).toBeGreaterThan(2_000_000);
  await openWaitlist();
  apiUnavailable = true;
  await row(1).getByRole('button', { name: 'Mark arrived', exact: true }).click();
  await expect(row(1).getByRole('status')).toContainText('Arrival pending');
  await expect(row(1).getByRole('button', { name: 'Seat at table', exact: true })).toBeDisabled();
  await expect(page.locator('.orbit-sync-state')).toContainText('1 arrival pending');
  expect((await control()).interestStatuses['interest-1']).toBe('Interested');
  await expect.poll(() => commandBodies.length).toBeGreaterThan(0);
  const firstOperation = JSON.parse(commandBodies.at(-1)).operationId;
  await capturePendingUi();
  await close();
  await launch(); // The real browser profile and encrypted journal survive.
  await review();
  await expect(page.locator('.pending-work-dialog')).toContainText('Synthetic Arrival 1');
  expect((await control()).interestStatuses['interest-1']).toBe('Interested');
  apiUnavailable = false;
  await expect.poll(async () => (await control()).interestStatuses['interest-1'], { timeout: 40_000 }).toBe('Arrived');
  await expect(page.locator('.pending-work-dialog')).toContainText('No unresolved arrivals', { timeout: 30_000 });
  await page.locator('.pending-work-dialog').getByRole('button', { name: 'Close', exact: true }).click();
  const firstPosts = (await control()).requests.filter(value => value.pathname === '/management/commands' && value.operationId === firstOperation);
  expect(firstPosts.length).toBeGreaterThanOrEqual(1);
  expect((await control()).revision).toBe(2);

  // The server commits, then the response is lost. Restart before retry and
  // recover the original operation receipt through the actual product UI.
  await openWaitlist();
  await control('lose-ack');
  await row(2).getByRole('button', { name: 'Mark arrived', exact: true }).click();
  await expect.poll(async () => (await control()).interestStatuses['interest-2']).toBe('Arrived');
  const lost = (await control()).requests.find(value => value.responseLost);
  expect(lost?.operationId).toBeTruthy();
  apiUnavailable = true;
  await close();
  await launch();
  await review();
  await expect(page.locator('.pending-work-dialog')).toContainText('Synthetic Arrival 2');
  await control('resume');
  apiUnavailable = false;
  await expect(page.locator('.pending-work-dialog')).toContainText('No unresolved arrivals', { timeout: 40_000 });
  expect((await control()).revision).toBe(3);
  const receipts = (await control()).requests.filter(value => value.pathname === '/management/commands' && value.operationId === lost.operationId);
  expect(receipts.length).toBeGreaterThanOrEqual(1);
  await page.locator('.pending-work-dialog').getByRole('button', { name: 'Close', exact: true }).click();

  // An unsent arrival can be cancelled without ever marking that player here.
  await openWaitlist();
  apiUnavailable = true;
  await row(3).getByRole('button', { name: 'Mark arrived', exact: true }).click();
  await expect(row(3).getByRole('status')).toContainText('Arrival pending');
  await review();
  const pending = page.locator('.pending-work-dialog li').filter({ has: page.getByText('Synthetic Arrival 3', { exact: true }) });
  await control('fail-cancel/401');
  apiUnavailable = false;
  await pending.getByRole('button', { name: 'Cancel pending arrival', exact: true }).click();
  await expect(page.locator('.pending-work-dialog')).toContainText('Sign in to the original account');
  apiUnavailable = true;
  await close();
  await launch();
  await review();
  await expect(page.locator('.pending-work-dialog')).toContainText('Synthetic Arrival 3');
  apiUnavailable = false;
  await page.locator('.pending-work-dialog').getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.locator('.pending-work-dialog')).toContainText('No unresolved arrivals', { timeout: 40_000 });
  await page.locator('.pending-work-dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await openWaitlist();
  const projectionMs = [];
  const confirmationMs = [];
  for (let number = 4; number <= 8; number += 1) {
    const startedAt = performance.now();
    await row(number).getByRole('button', { name: 'Mark arrived', exact: true }).click();
    await expect(row(number).getByRole('button', { name: 'Seat at table', exact: true })).toBeVisible();
    projectionMs.push(Math.round(performance.now() - startedAt));
    await expect(row(number).getByRole('button', { name: 'Seat at table', exact: true })).toBeEnabled({ timeout: 15_000 });
    confirmationMs.push(Math.round(performance.now() - startedAt));
  }
  await review();
  const beforePauseRevision = (await control()).revision;
  await page.locator('.pending-work-dialog').getByRole('button', { name: 'Pause sending', exact: true }).click();
  await expect(page.locator('.pending-work-dialog')).toContainText('Sending is paused.');
  await expect(page.locator('.orbit-sync-state')).toContainText(/paused/i);
  await expect(page.locator('.orbit-sync-state')).not.toContainText(/sign in required/i);
  await page.locator('.pending-work-dialog').getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.locator('.pending-work-dialog')).not.toContainText('Sending is paused.');
  await expect(page.locator('.orbit-sync-state')).toContainText('Server saved · player updates delayed');
  expect((await control()).revision).toBe(beforePauseRevision);
  await page.locator('.pending-work-dialog').getByRole('button', { name: 'Close', exact: true }).click();
  const final = await control();
  expect(final).toMatchObject({ revision: 8, interestStatuses: { 'interest-3': 'Interested' }, ledgerCount: 1, ledgerTotal: 75, retainedCharacters: 710_000 });
  expect(final.requests.filter(value => value.pathname === '/state' || value.pathname.endsWith('/finalize'))).toHaveLength(0);
  expect(commandBodies.every(body => Buffer.byteLength(body, 'utf8') <= 16_384)).toBe(true);
  expect(commandBodies.every(body => !body.includes('♠'))).toBe(true);
  expect(blockedHosts).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(consoleErrors.filter(message => message.includes('orbit-render-incident'))).toEqual([]);
  const p95 = values => [...values].sort((left, right) => left - right)[Math.ceil(values.length * 0.95) - 1];
  console.log(JSON.stringify({ check: 'management-command-real-ui', passed: true, retainedSourceBytes: final.sourceBytes,
    visualDirectory,
    syntheticLocalUiLatency: { samples: projectionMs.length, projectionMs, confirmationMs, projectionP95Ms: p95(projectionMs), confirmationP95Ms: p95(confirmationMs) },
    coverage: ['React-Mark-arrived', 'durable-provisional-feedback', 'API-outage-browser-restart', 'original-operation-replay', 'lost-ACK-browser-restart', 'Review-cancellation-auth-expiry-restart', 'operator-pause-resume-without-auth-change', 'no-whole-venue-mutation-upload'] }));
} catch (error) {
  console.error('Command UI fixture:', await control());
  console.error('Command UI runtime:', { pageErrors, consoleErrors });
  console.error('Command UI screen:', await page?.locator('body').innerText().then(value => value.slice(0, 3500)).catch(() => 'closed'));
  throw error;
} finally { await close(); }
