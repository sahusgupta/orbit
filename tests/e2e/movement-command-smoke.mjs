import { _electron as electron, expect } from '@playwright/test';
import { movementTypes, movementMove, movementCorrect, recordingAccess, recordingKey } from './fixtures/movement-command-state.mjs';

const api = 'http://127.0.0.1:4185';
if (process.env.ORBIT_MOVEMENT_SMOKE_ISOLATED !== '1' || process.env.ORBIT_RECORDING_SMOKE_ISOLATED !== '1'
  || process.env.ORBIT_API_URL !== api || process.env.ORBIT_FIRESTORE_MEMORY !== 'true' || process.env.NODE_ENV !== 'test'
  || process.env.VITE_ENABLE_FIREBASE_SYNC !== 'false' || !process.env.TABLEMANAGER_USER_DATA_DIR?.includes('orbit-recording-transport-')) throw Error('Use the isolated movement launcher.');
const control = async (action = 'snapshot') => { const response = await fetch(`${api}/__recording/${action}`, { headers: { 'x-orbit-api-key': recordingKey } });
  if (!response.ok) throw Error('Movement control unavailable.'); return response.json(); };
let app, page;
const errors = [], blockedHosts = [];
const close = async () => { const previous = app; app = undefined; if (previous) await previous.close(); };
const launch = async () => {
  app = await electron.launch({ args: ['electron/main.cjs'], cwd: process.cwd(), env: { ...process.env }, timeout: 30_000 });
  await expect.poll(() => app.windows().some(value => value.url().startsWith('http://127.0.0.1:5173/'))).toBe(true);
  page = app.windows().find(value => value.url().startsWith('http://127.0.0.1:5173/'));
  page.on('pageerror', error => errors.push(error.message));
  await app.context().route('**/*', route => { const url = new URL(route.request().url());
    if (['http://127.0.0.1:5173', api].includes(url.origin) || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
    blockedHosts.push(url.origin); return route.abort('blockedbyclient'); });
  await expect.poll(() => page.evaluate(() => typeof window.tableManagerDesktop?.executeManagementCommand)).toBe('function');
};
const invoke = (method, ...args) => page.evaluate(({ method, args }) => window.tableManagerDesktop[method](...args), { method, args });
const execute = command => invoke('executeManagementCommand', { access: recordingAccess, command });
const row = (snapshot, id) => snapshot.playerSessions.find(value => value.id === id);
const loseAndRestart = async command => {
  const before = await control(); await control('lose-ack');
  expect(await execute(command)).toMatchObject({ ok: false, code: 'COMMAND_TRANSPORT_UNCONFIRMED' });
  const committed = await control(); expect(committed.revision).toBe(before.revision + 1);
  await close(); await launch(); await control('resume');
  const result = await execute(command);
  expect(result).toMatchObject({ ok: true, status: 'committed', duplicate: true, operationId: command.operationId, revision: committed.revision });
  expect((await control()).revision).toBe(committed.revision);
  expect(await invoke('lookupManagementCommand', { access: recordingAccess, operationId: command.operationId })).toMatchObject({ ok: true, duplicate: true, revision: committed.revision });
  return result;
};
try {
  await launch();
  const old = await invoke('getPersistenceCapabilities', recordingAccess);
  expect(Object.keys(old.commands.types)).toEqual(['waitlist.arrive', 'profile.checkIn']);
  const caps = await invoke('getPersistenceCapabilities', recordingAccess, { supportedTypes: movementTypes });
  expect(Object.keys(caps.commands.types)).toEqual(movementTypes);
  for (const type of movementTypes.slice(-2)) expect(caps.commands.types[type]).toEqual({ enabled: true, onlineOnly: true });
  const initial = await control(); expect(initial.historyBytes).toBeGreaterThan(2_000_000); expect(initial.historyRows).toBe(5001);
  expect(row(initial, 'movement-selected')).not.toHaveProperty('seatNumber');
  const first = movementMove(initial.movementState, 'movement-peer', 'movement-target', 'movement-ipc-peer');
  const committedMove = await loseAndRestart(first);
  expect(committedMove.delta).toMatchObject({ type: 'session.move', normalization: { protocol: 'management-seat-slots-v1', tableIds: ['synthetic-session', 'movement-target'] }, session: { seatNumber: 1, tableId: 'movement-target' } });
  let snapshot = await control(); expect(row(snapshot, 'movement-selected')).toMatchObject({ tableId: 'synthetic-session', seatNumber: 2 });
  const next = movementMove(snapshot.movementState, 'movement-selected', 'movement-target', 'movement-ipc-selected');
  expect(next.preferredSourceSeat).toBe(2); expect(next.precondition.session.seatNumber).toBe(2);
  expect(await execute(next)).toMatchObject({ ok: true, status: 'committed', delta: { session: { tableId: 'movement-target', seatNumber: 3 } } });
  snapshot = await control();
  const correction = movementCorrect(snapshot.movementState, 'movement-selected', 4, 'movement-ipc-correction');
  expect(await loseAndRestart(correction)).toMatchObject({ delta: { type: 'session.seat.correct', session: { seatNumber: 4 }, correction: { field: 'seatNumber' } } });
  snapshot = await control(); const beforeCorrectionCount = snapshot.movementCorrections.length;
  const sameSeat = movementCorrect(snapshot.movementState, 'movement-selected', 4, 'movement-ipc-same-seat');
  expect(await execute(sameSeat)).toMatchObject({ ok: true, status: 'committed' });
  expect((await control()).movementCorrections).toHaveLength(beforeCorrectionCount + 1);
  snapshot = await control(); const sameTable = movementMove(snapshot.movementState, 'movement-selected', 'movement-target', 'movement-ipc-same-table');
  expect(await execute(sameTable)).toMatchObject({ ok: true, status: 'committed', noop: true, revision: snapshot.revision });
  expect((await control()).revision).toBe(snapshot.revision);
  const occupied = movementCorrect(snapshot.movementState, 'movement-selected', 2, 'movement-ipc-occupied');
  expect(await execute(occupied)).toMatchObject({ ok: true, status: 'conflict' });
  expect((await control()).revision).toBe(snapshot.revision);
  const staleCapacity = movementMove(snapshot.movementState, 'movement-selected', 'movement-third', 'movement-ipc-capacity');
  expect(staleCapacity.precondition.targetTable.allocationCapacity).toBe(8);
  await control('capacity-next/6');
  expect(await execute(staleCapacity)).toMatchObject({ ok: true, status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
  const afterCapacity = await control(); expect(row(afterCapacity, 'movement-selected').tableId).toBe('movement-target');
  expect(afterCapacity.movementCorrections).toHaveLength(snapshot.movementCorrections.length);
  expect(afterCapacity.movementEvents).toHaveLength(snapshot.movementEvents.length);
  expect(await execute(staleCapacity)).toMatchObject({ ok: true, status: 'conflict', duplicate: true });
  expect((await control()).revision).toBe(afterCapacity.revision);
  const cancel = movementCorrect(afterCapacity.movementState, 'movement-selected', 5, 'movement-ipc-cancel');
  await control('fail-cancel/401');
  expect(await invoke('cancelManagementCommand', { access: recordingAccess, command: cancel })).toMatchObject({ ok: false, httpStatus: 401 });
  await close(); await launch();
  expect(await invoke('cancelManagementCommand', { access: recordingAccess, command: cancel })).toMatchObject({ ok: true, status: 'cancelled' });
  expect(await execute(cancel)).toMatchObject({ ok: true, status: 'cancelled', duplicate: true });
  const beforeTenant = (await control()).requests.length;
  expect(await execute({ ...cancel, accountKey: 'wrong-tenant' })).toMatchObject({ ok: false, code: 'COMMAND_INPUT_INVALID' });
  expect((await control()).requests).toHaveLength(beforeTenant);
  await control('types-off'); await control('global-off'); await close(); await launch();
  const disabled = await invoke('getPersistenceCapabilities', recordingAccess, { supportedTypes: movementTypes });
  expect(disabled.commands.enabled).toBe(false); expect(Object.keys(disabled.commands.types)).toEqual(movementTypes);
  expect(await execute(first)).toMatchObject({ ok: true, duplicate: true, status: 'committed' });
  const freshDisabled = movementCorrect((await control()).movementState, 'movement-selected', 5, 'movement-ipc-disabled');
  expect(await execute(freshDisabled)).toMatchObject({ ok: false, httpStatus: 503, code: 'MANAGEMENT_COMMAND_TYPE_DISABLED' });
  const feed = await invoke('loadManagementChanges', { access: recordingAccess, afterRevision: 1, limit: 50, supportedTypes: movementTypes });
  expect(feed).toMatchObject({ ok: true, publication: { status: 'pending' } });
  expect(feed.events.some(event => event.kind === 'session.move')).toBe(true);
  expect(feed.events.some(event => event.kind === 'session.seat.correct')).toBe(true);
  const legacyFeed = await invoke('loadManagementChanges', { access: recordingAccess, afterRevision: 1, limit: 50 });
  expect(legacyFeed.events.every(event => event.kind === 'checkpoint-required' && event.delta === undefined)).toBe(true);
  const final = await control(); expect(final.historyHash).toBe(initial.historyHash); expect(final.historyRows).toBe(5001); expect(final.financialTotal).toBe(75);
  for (const command of [first, correction]) { const posts = final.requests.filter(value => value.pathname === '/management/commands' && value.operationId === command.operationId);
    expect(posts.length).toBeGreaterThanOrEqual(2); expect(new Set(posts.map(value => value.bodyHash)).size).toBe(1); }
  expect(final.requests.every(value => value.bytes <= 16_384)).toBe(true);
  expect(final.requests.filter(value => value.pathname === '/state' || value.pathname.startsWith('/state/checkpoints'))).toHaveLength(0);
  expect(final.blockedHosts).toEqual([]); expect(blockedHosts).toEqual([]); expect(errors).toEqual([]);
  console.log(JSON.stringify({ check: 'movement-command-ipc', passed: true, historyRows: final.historyRows, historyBytes: final.historyBytes, historyHash: final.historyHash,
    qualification: 'Actual Electron/preload/API with caller-retained original commands across process restart; protected renderer journal is tested separately.',
    coverage: ['two-step-normalization', 'lost-ACK-move-correction-original-ID', 'same-table-noop-same-seat-audit', 'occupancy-capacity-conflicts', 'cancel401-restart', 'tenant-binding', 'flags-off-original-receipt', 'old-reader-markers', 'no-snapshot-posts', 'publication-delay'] }));
} catch (error) { console.error('Movement IPC fixture summary:', await control()); throw error; }
finally { await close(); }
