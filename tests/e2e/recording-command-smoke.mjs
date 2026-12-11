import { _electron as electron, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { recordingAccess, recordingAccount, recordingKey, recordingOtherKey, recordingExpiredKey, recordingTypes,
  recordingSeat, recordingTime, recordingBuy } from './fixtures/recording-command-state.mjs';

const api = 'http://127.0.0.1:4185';
if (process.env.ORBIT_RECORDING_SMOKE_ISOLATED !== '1' || process.env.ORBIT_API_URL !== api || process.env.ORBIT_FIRESTORE_MEMORY !== 'true'
  || process.env.VITE_ENABLE_FIREBASE_SYNC !== 'false' || !process.env.TABLEMANAGER_USER_DATA_DIR?.includes('orbit-recording-transport-')) throw Error('Use the isolated recording launcher.');
const control = async (action = 'snapshot') => { const output = await fetch(`${api}/__recording/${action}`, { headers: { 'x-orbit-api-key': recordingKey } });
  if (!output.ok) throw Error('Recording control unavailable.'); return output.json(); };
let app, page;
const errors = [], blockedHosts = [];
const close = async () => { const previous = app; app = undefined; if (previous) await previous.close(); };
const launch = async () => {
  app = await electron.launch({ args: ['electron/main.cjs'], cwd: process.cwd(), env: { ...process.env }, timeout: 30_000 });
  await expect.poll(() => app.windows().some(value => value.url().startsWith('http://127.0.0.1:5173/'))).toBe(true);
  page = app.windows().find(value => value.url().startsWith('http://127.0.0.1:5173/'));
  page.on('pageerror', error => errors.push(error.message));
  await app.context().route('**/*', route => { const url = new URL(route.request().url());
    if (url.origin === 'http://127.0.0.1:5173' || url.origin === api || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
    blockedHosts.push(url.origin); return route.abort('blockedbyclient'); });
  await expect.poll(() => page.evaluate(() => typeof window.tableManagerDesktop?.executeManagementCommand)).toBe('function');
};
const invoke = (method, ...args) => page.evaluate(({ method, args }) => window.tableManagerDesktop[method](...args), { method, args });
const execute = (command, access = recordingAccess) => invoke('executeManagementCommand', { access, command });
const rawRow = (snapshot, profile) => snapshot.playerSessions.find(row => row.profileId === `recording-profile-${profile}`);
const retryResourceBusy = async command => {
  let result;
  for (let attempt = 0; attempt < 4; attempt += 1) { result = await execute(command); if (result.httpStatus !== 429) return result;
    await new Promise(resolve => setTimeout(resolve, Math.max(1000, result.retryAfterMs || 0))); }
  throw Error('Recording allocation did not recover after bounded original-ID retries.');
};
const originalBodies = new Map();
const loseAndRestart = async command => {
  const before = await control();
  await control('lose-ack');
  expect(await execute(command)).toMatchObject({ ok: false, code: 'COMMAND_TRANSPORT_UNCONFIRMED' });
  const committed = await control(); expect(committed.revision).toBe(before.revision + 1);
  await close(); await launch(); await control('resume');
  const result = await execute(command);
  expect(result).toMatchObject({ ok: true, status: 'committed', duplicate: true, revision: committed.revision, operationId: command.operationId });
  expect((await control()).revision).toBe(committed.revision);
  expect(await invoke('lookupManagementCommand', { access: recordingAccess, operationId: command.operationId })).toMatchObject({ ok: true, duplicate: true, revision: committed.revision });
  originalBodies.set(command.operationId, JSON.stringify(command));
  return result;
};
try {
  await launch();
  const legacyCaps = await invoke('getPersistenceCapabilities', recordingAccess);
  expect(Object.keys(legacyCaps.commands.types)).toEqual(['waitlist.arrive', 'profile.checkIn']);
  const capabilities = await invoke('getPersistenceCapabilities', recordingAccess, { supportedTypes: recordingTypes });
  expect(Object.keys(capabilities.commands.types)).toEqual(recordingTypes);
  for (const type of recordingTypes.slice(2)) expect(capabilities.commands.types[type]).toEqual({ enabled: true, onlineOnly: true });
  const initial = await control();
  expect(initial.sourceBytes).toBeGreaterThan(2_000_000); expect(initial.historyBytes).toBeGreaterThan(2_000_000);
  expect(initial).toMatchObject({ historyRows: 5001, historyFinancialTotal: 75, financialTotal: 75, profileNotesCharacters: 0 });
  expect(initial.historyHash).toBe(initial.expectedHistoryHash);

  const first = recordingSeat('recording-lost-seat', 1, 2, { minutes: 30.5, amount: 75.25 });
  const firstResult = await loseAndRestart(first);
  expect(firstResult.delta).toMatchObject({ type: 'player.seat', interest: { mode: 'created', record: { status: 'Seated' } },
    playerSession: { timePurchasedMinutes: 30.5, timeRemainingMinutes: 30.5 }, timeFee: { amount: 6.1 },
    ledger: [{ type: 'Buy-In', amount: 75.25 }, { type: 'Check-In' }] });
  expect(firstResult.delta.playerSession).not.toHaveProperty('timeCreditAppliedMinutes');
  const checkpoint = await invoke('loadStateForAccount', recordingAccess);
  const rawCreated = checkpoint.state.playerSessions.find(row => row.profileId === 'recording-profile-1');
  expect(rawCreated).not.toHaveProperty('timeCreditAppliedMinutes');
  const time = recordingTime('recording-lost-time', rawCreated, 0.5);
  expect(time.precondition.timer).not.toHaveProperty('timeCreditAppliedMinutes');
  const timeResult = await loseAndRestart(time);
  expect(timeResult.delta).toMatchObject({ session: { timePurchasedMinutes: 31 }, timeFee: { minutes: 0.5, amount: 0.1 }, tableEvent: { type: 'Merged', reason: 'time added' } });
  const buy = recordingBuy('recording-lost-buy', rawCreated);
  const buyResult = await loseAndRestart(buy);
  expect(buyResult.delta).toMatchObject({ buyIn: { amount: 0.005, note: ' explicit recording note ' }, ledger: { type: 'Buy-In', amount: 0.005 } });
  // The unit service case injects distinct clocks; runtime clocks are accepted in their original order, including equal millisecond values.
  expect(Number.isFinite(Date.parse(buyResult.delta.buyIn.timestamp))).toBe(true);
  expect(Number.isFinite(Date.parse(buyResult.delta.ledger.timestamp))).toBe(true);

  const updated = await retryResourceBusy(recordingSeat('recording-other-game', 2, 3));
  expect(updated).toMatchObject({ ok: true, delta: { interest: { mode: 'updated', record: { gameId: 'legacy-game', status: 'Seated' } } } });
  expect(updated.delta.interest.record).not.toHaveProperty('notes'); expect(updated.delta.interest.record).not.toHaveProperty('manualEdits');
  const orphan = await retryResourceBusy(recordingSeat('recording-orphan', 3, 4));
  expect(orphan).toMatchObject({ ok: true, delta: { interest: { mode: 'updated', record: { id: 'orphan-recording-interest' } } } });
  const legacyInterest = (await control()).interests.find(row => row.id === 'legacy-recording-interest');
  expect(legacyInterest).toMatchObject({ notesCharacters: 7000, manualCharacters: 7000, futureFieldRetained: true });

  const parallelSeats = [recordingSeat('recording-independent-seat-4', 4, 5), recordingSeat('recording-independent-seat-5', 5, 6)];
  const seatResults = await Promise.all(parallelSeats.map(retryResourceBusy));
  expect(seatResults.every(result => result.ok && result.status === 'committed')).toBe(true);
  const existing = rawRow(await control(), 12);
  const independentBuys = [recordingBuy('recording-independent-buy-1', existing, 1.25), recordingBuy('recording-independent-buy-2', existing, 1.25)];
  expect((await Promise.all(independentBuys.map(retryResourceBusy))).every(result => result.ok && result.status === 'committed')).toBe(true);
  const beforeConflicts = await control();
  expect(await execute(recordingSeat('recording-occupied', 6, 5))).toMatchObject({ ok: true, status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
  expect(await execute(recordingSeat('recording-duplicate-profile', 4, 7, { amount: 1 }))).toMatchObject({ ok: true, status: 'conflict' });
  const staleBasis = rawRow(await control(), 12);
  const stale = recordingTime('recording-stale-timer', staleBasis), accepted = recordingTime('recording-first-timer', staleBasis);
  expect(await retryResourceBusy(accepted)).toMatchObject({ ok: true, status: 'committed' });
  expect(await execute(stale)).toMatchObject({ ok: true, status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
  const afterTimer = await control(); expect(afterTimer.timeFeeCount).toBe(beforeConflicts.timeFeeCount + 1);
  const stalePrice = recordingTime('recording-stale-price', rawRow(afterTimer, 12));
  await control('fee-next/24');
  expect(await execute(stalePrice)).toMatchObject({ ok: true, status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
  const afterPrice = await control(); expect(afterPrice.timeFeeCount).toBe(afterTimer.timeFeeCount); expect(afterPrice.hourlyFee).toBe(24);
  expect(await execute(stalePrice)).toMatchObject({ ok: true, status: 'conflict', duplicate: true });

  const canceled = recordingBuy('recording-cancel-original', rawRow(afterPrice, 12), 2);
  await control('fail-cancel/401');
  expect(await invoke('cancelManagementCommand', { access: recordingAccess, command: canceled })).toMatchObject({ ok: false, httpStatus: 401 });
  await close(); await launch();
  expect(await invoke('cancelManagementCommand', { access: recordingAccess, command: canceled })).toMatchObject({ ok: true, status: 'cancelled' });
  expect(await execute(canceled)).toMatchObject({ ok: true, status: 'cancelled', duplicate: true });
  const requestCount = (await control()).requests.length;
  expect(await execute({ ...canceled, accountKey: 'wrong-tenant' })).toMatchObject({ ok: false, code: 'COMMAND_INPUT_INVALID' });
  expect((await control()).requests.length).toBe(requestCount);
  expect(await execute(recordingBuy('recording-expired', existing), { ...recordingAccess, authorizationCode: recordingExpiredKey })).toMatchObject({ ok: false, httpStatus: 401 });
  expect(await execute(recordingBuy('recording-other-key', existing), { ...recordingAccess, authorizationCode: recordingOtherKey })).toMatchObject({ ok: false, httpStatus: 403 });
  const limited = recordingBuy('recording-rate-limited', existing, 0.25);
  await control('fail/429');
  expect(await execute(limited)).toMatchObject({ ok: false, httpStatus: 429, retryAfterMs: 1000 });
  await new Promise(resolve => setTimeout(resolve, 1000));
  expect(await retryResourceBusy(limited)).toMatchObject({ ok: true, status: 'committed' });
  await control('tombstone/recording-profile-10');
  expect(await execute(recordingSeat('recording-private-seat', 10, 7))).toMatchObject({ ok: true, status: 'conflict', code: 'COMMAND_PRIVACY_BLOCKED' });

  await control('types-off'); await control('global-off');
  await close(); await launch();
  const disabled = await invoke('getPersistenceCapabilities', recordingAccess, { supportedTypes: recordingTypes });
  expect(disabled.commands.enabled).toBe(false); expect(Object.keys(disabled.commands.types)).toEqual(recordingTypes);
  expect(await execute(first)).toMatchObject({ ok: true, duplicate: true, status: 'committed' });
  const disabledIntent = recordingBuy('recording-disabled-new', existing, 3);
  expect(await execute(disabledIntent)).toMatchObject({ ok: false, code: 'MANAGEMENT_COMMAND_TYPE_DISABLED', httpStatus: 503 });
  expect(await invoke('cancelManagementCommand', { access: recordingAccess, command: disabledIntent })).toMatchObject({ ok: true, status: 'cancelled' });
  expect(await execute(disabledIntent)).toMatchObject({ ok: true, status: 'cancelled', duplicate: true });
  const feed = await invoke('loadManagementChanges', { access: recordingAccess, afterRevision: 1, limit: 50, supportedTypes: Object.keys(disabled.commands.types) });
  expect(feed).toMatchObject({ ok: true, hasMore: false, publication: { status: 'pending' } });
  expect(new Set(feed.events.filter(event => event.kind !== 'checkpoint-required').map(event => event.kind))).toEqual(new Set(['player.seat', 'session.time.purchase', 'session.buyIn']));
  const oldFeed = await invoke('loadManagementChanges', { access: recordingAccess, afterRevision: 1 });
  expect(oldFeed.events.every(event => event.kind === 'checkpoint-required' && event.delta === undefined)).toBe(true);
  await control('privacy-floor');
  const hidden = await invoke('lookupManagementCommand', { access: recordingAccess, operationId: first.operationId });
  expect(hidden).toMatchObject({ ok: false, operationStatus: 'committed', checkpointRequired: true }); expect(hidden).not.toHaveProperty('delta');
  const final = await control();
  expect(final.historyHash).toBe(initial.historyHash); expect(final.historyRows).toBe(5001); expect(final.historyFinancialTotal).toBe(75);
  expect(final.profileNotesCharacters).toBe(0); expect(final.newCheckIns).toBe(5); expect(final.buyInCount).toBe(5);
  expect(final.buyInTotal).toBeCloseTo(78.005, 10); expect(final.financialTotal).toBeCloseTo(153.005, 10);
  expect(final.requests.filter(row => row.pathname === '/state' || row.pathname.startsWith('/state/checkpoints'))).toHaveLength(0);
  for (const operationId of originalBodies.keys()) {
    const posts = final.requests.filter(row => row.pathname === '/management/commands' && row.operationId === operationId);
    expect(posts.length).toBeGreaterThanOrEqual(2); expect(new Set(posts.map(row => row.bodyHash)).size).toBe(1);
  }
  expect(final.requests.every(row => row.bytes <= 16_384)).toBe(true); expect(final.blockedHosts).toEqual([]); expect(blockedHosts).toEqual([]); expect(errors).toEqual([]);
  const log = await readFile(path.join(process.env.TABLEMANAGER_USER_DATA_DIR, 'orbit-api.log'), 'utf8');
  expect(log).not.toContain(recordingKey); expect(log).not.toContain('Synthetic Recording'); expect(log).not.toContain('Retained audit event');
  console.log(JSON.stringify({ check: 'recording-command-ipc', passed: true, retainedSourceBytes: final.sourceBytes, historyBytes: final.historyBytes,
    historyRows: final.historyRows, historyHash: final.historyHash, financialTotal: final.financialTotal,
    qualification: 'Caller-retained original commands across actual Electron process restart; renderer journal restart is a separate UI test.',
    coverage: ['actual-preload-registered-API', 'actual-retained-ledger-history', 'created-raw-missing-credit-time-basis', 'other-game-orphan-interest',
      'three-lost-ACK-original-ID-body', 'independent-seats-and-buyIns', 'stale-timer-price-seat-conflict', 'cancel401-restart', 'tenant-auth-429',
      'disabled-flags-receipt-recovery', 'publication-delay', 'privacy-floor', 'old-reader-markers', 'no-snapshot-posts'] }));
} catch (error) { console.error('Recording IPC fixture summary:', await control()); throw error; }
finally { await close(); }
