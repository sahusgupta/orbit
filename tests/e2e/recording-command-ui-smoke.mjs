import { chromium, _electron as electron, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createRecordingState, recordingAccount, recordingKey, recordingProfileName } from './fixtures/recording-command-state.mjs';

const runtime = process.env.ORBIT_RECORDING_UI_RUNTIME;
const origin = `http://127.0.0.1:${runtime === 'electron' ? 5173 : 4175}`, api = 'http://127.0.0.1:4185';
if (!['browser', 'electron'].includes(runtime) || process.env.ORBIT_RECORDING_SMOKE_ISOLATED !== '1' || process.env.ORBIT_RECORDING_SMOKE_UI !== 'true'
  || process.env.ORBIT_API_URL !== api || process.env.ORBIT_FIRESTORE_MEMORY !== 'true' || process.env.VITE_ENABLE_FIREBASE_SYNC !== 'false'
  || !process.env.ORBIT_RECORDING_SMOKE_PROFILE?.includes('orbit-recording-ui-')) throw Error('Use the isolated recording UI launcher.');
const control = async (action = 'snapshot') => { const result = await fetch(`${api}/__recording/${action}`, { headers: { 'x-orbit-api-key': recordingKey } });
  if (!result.ok) throw Error('Recording control unavailable.'); return result.json(); };
let app, context, page;
const errors = [], consoleErrors = [], blockedHosts = [];
const visualDirectory = path.resolve('out/recording-command-ui');
const close = async () => { const previousApp = app, previousContext = context; app = undefined; context = undefined;
  if (previousApp) await previousApp.close(); else if (previousContext) await previousContext.close(); };
const playerButton = (number, seat) => page.getByRole('button', { name: `Open details for ${recordingProfileName(number)} at seat ${seat}`, exact: true });
const playerRegion = number => page.getByRole('region', { name: recordingProfileName(number), exact: true });
const launch = async (seed = false) => {
  if (runtime === 'electron') {
    app = await electron.launch({ args: ['electron/main.cjs'], cwd: process.cwd(), env: { ...process.env }, timeout: 30_000 });
    await expect.poll(() => app.windows().some(value => value.url().startsWith(origin))).toBe(true);
    context = app.context(); page = app.windows().find(value => value.url().startsWith(origin));
  } else { context = await chromium.launchPersistentContext(process.env.ORBIT_RECORDING_SMOKE_PROFILE, { headless: true, viewport: { width: 1500, height: 1100 } }); page = context.pages()[0] || await context.newPage(); }
  if (runtime === 'electron') await page.setViewportSize({ width: 1024, height: 650 });
  await context.route('**/*', route => { const url = new URL(route.request().url());
    if (url.origin === api || url.origin === origin || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
    blockedHosts.push(url.origin); return route.abort('blockedbyclient'); });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', value => { if (value.type() === 'error') consoleErrors.push(value.text()); });
  await page.goto(`${origin}/#/table?sessionId=synthetic-session`);
  if (seed) {
    await page.evaluate(({ state, accountKey }) => { const key = `table-manager-state-v1:${accountKey}`;
      localStorage.setItem(key, JSON.stringify(state)); localStorage.setItem('table-manager-state-v1:last-account', key);
      localStorage.setItem(`table-manager-state-v1:auth:${accountKey}`, JSON.stringify({ expiresAt: '2099-12-31' }));
    }, { state: createRecordingState(), accountKey: recordingAccount });
    await page.reload();
  }
  await expect(playerButton(12, 1)).toBeVisible({ timeout: 30_000 });
};
const pendingCount = () => page.evaluate(async () => {
  // Inspection must never create an empty database ahead of the journal owner.
  if (!(await indexedDB.databases()).some(value => value.name === 'orbit-management-commands-v1' && value.version >= 1)) return -1;
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('orbit-management-commands-v1'); request.onerror = () => reject(request.error);
    request.onsuccess = () => { const database = request.result;
      if (!database.objectStoreNames.contains('heads')) { database.close(); resolve(-1); return; }
      const transaction = database.transaction('heads', 'readonly'), rows = transaction.objectStore('heads').getAll();
      rows.onsuccess = () => resolve(rows.result.reduce((total, row) => total + row.pendingCount, 0)); rows.onerror = () => reject(rows.error); transaction.oncomplete = () => database.close(); };
  });
});
const review = async () => { await page.locator('.orbit-sync-state').getByRole('button', { name: 'Review', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Pending work', exact: true })).toBeVisible(); };
const closeReview = () => page.locator('.pending-work-dialog').getByRole('button', { name: 'Close', exact: true }).click();
const reviewRow = number => page.locator('.pending-work-dialog li').filter({ has: page.locator('p').filter({ hasText: new RegExp(`^Original target:.*\\bprofile recording-profile-${number}(?: · |$)`) }) });
const openSeat = async (seat, minutes = '', amount = '') => {
  await page.getByRole('button', { name: `Add player to seat ${seat}`, exact: true }).click();
  const dialog = page.locator('.seat-picker-modal'); await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Player name or search', exact: true }).fill('Synthetic Recording');
  await dialog.getByRole('spinbutton', { name: 'Time bought', exact: true }).fill(minutes);
  await dialog.getByRole('spinbutton', { name: 'Initial buy-in', exact: true }).fill(amount);
  return dialog;
};
const chooseProfile = number => page.locator('.seat-picker-card').filter({ has: page.getByText(recordingProfileName(number), { exact: true }) }).click();
const closeSeat = () => page.locator('.seat-picker-modal').getByRole('button', { name: 'Close player picker', exact: true }).click();
const details = async (number, seat) => { if (!(await playerRegion(number).isVisible())) await playerButton(number, seat).click(); await expect(playerRegion(number)).toBeVisible(); return playerRegion(number); };
const timeForm = async (number, seat) => { const region = await details(number, seat), show = region.getByRole('button', { name: `Show add time controls for ${recordingProfileName(number)}`, exact: true });
  if (await show.count()) await show.click(); return region; };
const buyForm = async (number, seat) => { const region = await details(number, seat), show = region.getByRole('button', { name: `Show buy-in form for ${recordingProfileName(number)}`, exact: true });
  if (await show.count()) await show.click(); return region; };
let checkedDetailsViewports = false;
const closeDetails = async number => {
  const button = playerRegion(number).getByRole('button', { name: 'Close player details', exact: true });
  const reachable = async () => {
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport({ ratio: 1 });
    await expect.poll(() => button.evaluate(element => {
      const box = element.getBoundingClientRect(), hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return hit === element || element.contains(hit);
    })).toBe(true);
  };
  if (runtime === 'electron' && !checkedDetailsViewports) {
    for (const height of [650, 690, 720, 768]) {
      await page.setViewportSize({ width: 1024, height }); await reachable();
    }
    await page.setViewportSize({ width: 1024, height: 650 }); checkedDetailsViewports = true;
    console.log(JSON.stringify({ check: 'recording-details-pointer-viewports', passed: true, width: 1024, heights: [650, 690, 720, 768] }));
  }
  await reachable(); await button.click(); await expect(playerRegion(number)).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to floor', exact: true }).click({ trial: true });
};
const waitHealthy = async (initial = false) => { await expect.poll(pendingCount, { timeout: 40_000 }).toBe(0);
  await expect(page.locator('.orbit-sync-state')).toContainText('Server saved · player updates delayed', { timeout: initial ? 30_000 : 5000 }); };
const rawPlayer = (snapshot, number) => snapshot.playerSessions.find(row => row.profileId === `recording-profile-${number}`);
const commandPosts = (snapshot, type) => snapshot.requests.filter(row => row.pathname === '/management/commands' && row.type === type);
try {
  await launch(true); await waitHealthy(true);
  const initial = await control(); expect(initial.historyBytes).toBeGreaterThan(2_000_000); expect(initial.profileNotesCharacters).toBe(0);
  await control('offline');
  await openSeat(2); await chooseProfile(1);
  await expect(page.locator('.seat-picker-modal').getByRole('alert')).toContainText(/online|connect|unavailable|^Recover current canonical room updates before checking in this profile\.$/i);
  await closeSeat();
  let form = await timeForm(12, 1); await form.getByRole('spinbutton', { name: 'Custom minutes', exact: true }).fill('0.5');
  await form.getByRole('button', { name: 'Add custom time', exact: true }).click();
  await expect(form.getByRole('spinbutton', { name: 'Custom minutes', exact: true })).toHaveValue('0.5'); await closeDetails(12);
  form = await buyForm(12, 1); await form.getByRole('spinbutton', { name: 'Amount', exact: true }).fill('0.005');
  await form.getByRole('textbox', { name: 'Note (optional)', exact: true }).fill('Unsent offline draft');
  await form.getByRole('button', { name: 'Record buy-in', exact: true }).click();
  await expect(form.getByRole('spinbutton', { name: 'Amount', exact: true })).toHaveValue('0.005'); await closeDetails(12);
  expect(await pendingCount()).toBe(0); expect((await control()).requests.filter(row => row.pathname === '/management/commands')).toHaveLength(0);
  await expect(playerButton(1, 2)).toHaveCount(0);
  expect(await control()).toMatchObject({ newCheckIns: 0, buyInCount: 0, timeFeeCount: 0, financialTotal: 75 });
  const beforeRecovery = (await control('resume')).changeReads;
  await expect.poll(async () => (await control()).changeReads, { timeout: 30_000 }).toBeGreaterThan(beforeRecovery);

  await control('post-outage');
  const start = performance.now(); await openSeat(2, '30.5', '75.25'); await chooseProfile(1);
  await expect.poll(pendingCount).toBe(1); const localFeedbackMs = Math.round(performance.now() - start);
  await expect(page.locator('.seat-picker-modal')).toContainText(/Seating pending.*server confirmation/);
  await expect(page.locator('.seat-picker-modal').getByRole('spinbutton', { name: 'Time bought', exact: true })).toHaveValue('30.5');
  await expect(page.locator('.seat-picker-modal').getByRole('spinbutton', { name: 'Initial buy-in', exact: true })).toHaveValue('75.25');
  await expect(playerButton(1, 2)).toHaveCount(0);
  expect(await control()).toMatchObject({ newCheckIns: 0, buyInCount: 0, timeFeeCount: 0, financialTotal: 75 });
  await expect.poll(async () => commandPosts(await control(), 'player.seat').length).toBeGreaterThan(0);
  const seatId = commandPosts(await control(), 'player.seat')[0].operationId;
  await mkdir(visualDirectory, { recursive: true }); await page.screenshot({ path: path.join(visualDirectory, `${runtime}-pending-seat.png`) });
  await closeSeat(); await review(); await expect(reviewRow(1)).toContainText(/seat|seating/i);
  await page.screenshot({ path: path.join(visualDirectory, `${runtime}-pending-review.png`) });
  await close(); await launch(); await review(); await expect(reviewRow(1)).toBeVisible();
  await control('resume'); await expect.poll(pendingCount, { timeout: 40_000 }).toBe(0); await closeReview();
  await expect(playerButton(1, 2)).toBeVisible({ timeout: 30_000 }); await waitHealthy();
  let snapshot = await control(); expect(snapshot).toMatchObject({ newCheckIns: 1, buyInCount: 1, timeFeeCount: 1, financialTotal: 150.25 });
  expect(rawPlayer(snapshot, 1)).not.toHaveProperty('timeCreditAppliedMinutes');
  const seatBodies = commandPosts(snapshot, 'player.seat'); expect(new Set(seatBodies.map(row => row.operationId))).toEqual(new Set([seatId]));
  expect(new Set(seatBodies.map(row => row.bodyHash)).size).toBe(1);

  // Restart a committed raw seat before capturing its first time command. UI normalization must not invent an observed credit field.
  await close(); await launch(); await expect(playerButton(1, 2)).toBeVisible({ timeout: 30_000 }); await waitHealthy();
  await control('post-outage'); form = await timeForm(1, 2);
  await form.getByRole('spinbutton', { name: 'Custom minutes', exact: true }).fill('0.5');
  await form.getByRole('button', { name: 'Add custom time', exact: true }).click(); await expect.poll(pendingCount).toBe(1);
  await expect(form.getByRole('spinbutton', { name: 'Custom minutes', exact: true })).toHaveValue('0.5');
  await expect(form).toContainText('Pending server confirmation. Review the original operation in Pending work.');
  expect((await control()).timeFeeCount).toBe(1); expect(rawPlayer(await control(), 1).timePurchasedMinutes).toBe(30.5);
  await expect.poll(async () => commandPosts(await control(), 'session.time.purchase').length).toBeGreaterThan(0);
  const timeId = commandPosts(await control(), 'session.time.purchase')[0].operationId;
  expect(commandPosts(await control(), 'session.time.purchase')[0].observedTimerKeys).not.toContain('timeCreditAppliedMinutes');
  await close(); await launch(); await review(); await expect(reviewRow(1)).toContainText(/time/i);
  await control('resume'); await expect.poll(pendingCount, { timeout: 40_000 }).toBe(0); await closeReview(); await waitHealthy();
  snapshot = await control(); expect(rawPlayer(snapshot, 1).timePurchasedMinutes).toBe(31); expect(snapshot.timeFeeCount).toBe(2);
  const timeBodies = commandPosts(snapshot, 'session.time.purchase'); expect(new Set(timeBodies.map(row => row.operationId))).toEqual(new Set([timeId]));
  expect(new Set(timeBodies.map(row => row.bodyHash)).size).toBe(1);

  await control('lose-ack'); form = await buyForm(1, 2);
  await form.getByRole('spinbutton', { name: 'Amount', exact: true }).fill('0.005');
  await form.getByRole('textbox', { name: 'Note (optional)', exact: true }).fill('Recorded UI note');
  await form.getByRole('button', { name: 'Record buy-in', exact: true }).click();
  await expect.poll(async () => (await control()).buyInCount).toBe(2); await expect.poll(pendingCount).toBe(1);
  await expect(form.getByRole('spinbutton', { name: 'Amount', exact: true })).toHaveValue('0.005');
  await expect(form).toContainText('Pending server confirmation. Review the original operation in Pending work.');
  await expect(form.locator('.poker-seat-menu-header-actions > strong')).toHaveText('$75.25');
  const buyId = (await control()).requests.find(row => row.responseLost).operationId;
  await close(); await launch(); await review(); await expect(reviewRow(1)).toContainText(/buy-in/i);
  await control('resume'); await expect.poll(pendingCount, { timeout: 40_000 }).toBe(0); await closeReview(); await waitHealthy();
  snapshot = await control(); expect(snapshot.buyInCount).toBe(2); expect(snapshot.financialTotal).toBeCloseTo(150.255, 10);
  const buyBodies = commandPosts(snapshot, 'session.buyIn'); expect(new Set(buyBodies.map(row => row.operationId))).toEqual(new Set([buyId]));
  expect(new Set(buyBodies.map(row => row.bodyHash)).size).toBe(1);

  await control('post-outage'); form = await buyForm(12, 1);
  await form.getByRole('spinbutton', { name: 'Amount', exact: true }).fill('3');
  await form.getByRole('textbox', { name: 'Note (optional)', exact: true }).fill('Cancel this retained draft');
  await form.getByRole('button', { name: 'Record buy-in', exact: true }).click(); await expect.poll(pendingCount).toBe(1);
  await closeDetails(12); await review(); await control('fail-cancel/401');
  await reviewRow(12).getByRole('button', { name: /Cancel pending/ }).click();
  await expect(reviewRow(12)).toContainText('Sign in to the original account');
  await control('offline'); await close(); await launch(); await review(); await expect(reviewRow(12)).toBeVisible();
  await control('resume'); await page.locator('.pending-work-dialog').getByRole('button', { name: 'Resume', exact: true }).click();
  await expect.poll(pendingCount, { timeout: 40_000 }).toBe(0); await closeReview(); await waitHealthy();
  expect((await control()).buyInCount).toBe(2);

  await control('fee-next/24'); form = await timeForm(1, 2);
  await form.getByRole('spinbutton', { name: 'Custom minutes', exact: true }).fill('0.5');
  await form.getByRole('button', { name: 'Add custom time', exact: true }).click();
  await expect.poll(async () => (await control()).hourlyFee).toBe(24);
  await expect.poll(pendingCount).toBe(1);
  await expect(form.getByRole('spinbutton', { name: 'Custom minutes', exact: true })).toHaveValue('0.5');
  await closeDetails(1); await review(); await expect(reviewRow(1)).toContainText(/review|conflict/i);
  await expect(reviewRow(1).getByRole('button', { name: /Retry/i })).toHaveCount(0);
  const final = await control();
  expect(final).toMatchObject({ newCheckIns: 1, buyInCount: 2, timeFeeCount: 2, historyRows: 5001, historyFinancialTotal: 75, profileNotesCharacters: 0 });
  expect(final.financialTotal).toBeCloseTo(150.255, 10); expect(final.historyHash).toBe(initial.historyHash);
  const pricePosts = commandPosts(final, 'session.time.purchase').filter(row => row.operationId !== timeId);
  expect(new Set(pricePosts.map(row => row.operationId)).size).toBe(1); expect(new Set(pricePosts.map(row => row.bodyHash)).size).toBe(1);
  expect(final.requests.filter(row => row.pathname === '/state' || row.pathname.startsWith('/state/checkpoints'))).toHaveLength(0);
  expect(final.requests.every(row => row.bytes <= 16_384)).toBe(true); expect(final.blockedHosts).toEqual([]);
  expect(blockedHosts).toEqual([]); expect(errors).toEqual([]); expect(consoleErrors.filter(value => value.includes('orbit-render-incident'))).toEqual([]);
  console.log(JSON.stringify({ check: 'recording-command-real-ui', runtime, passed: true, sourceBytes: final.sourceBytes, historyRows: final.historyRows,
    historyBytes: final.historyBytes, historyHash: final.historyHash, localFeedbackMs, financialTotal: final.financialTotal,
    finalRetainedConflicts: 1, visualDirectory, qualification: 'One local feedback sample; terminal financial conflict deliberately remains protected for review.',
    coverage: ['actual-Root-journal-API', 'offline-three-types-zero-intent', 'POST503-seat-time-pending-only-drafts', 'actual-restart-original-ID-body',
      'raw-created-missing-credit-checkpoint-restart', 'buyIn-lost-ACK-no-funds-optimism', 'cancel401-restart', 'fee-race-no-repricing-no-auto-retry',
      'ledger-history-hash-retained', 'publication-delay', 'no-snapshot-posts'] }));
} catch (error) {
  console.error('Recording UI fixture summary:', await control()); console.error('Recording UI runtime:', { runtime, errors, consoleErrors });
  console.error('Recording UI screen:', await page?.locator('body').innerText().then(value => value.slice(0, 4000)).catch(() => 'closed'));
  throw error;
} finally { await close(); }
