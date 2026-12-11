import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const baseUrl = 'http://127.0.0.1:4185';
if (process.env.ORBIT_RECORDING_SMOKE_ISOLATED !== '1' || process.env.NODE_ENV !== 'test' || process.env.ORBIT_FIRESTORE_MEMORY !== 'true'
  || process.env.ORBIT_API_URL !== baseUrl || process.env.ORBIT_ENABLE_FIREBASE_SYNC !== 'false' || process.env.VITE_ENABLE_FIREBASE_SYNC !== 'false'
  || Object.keys(process.env).some(key => /^(VERCEL|FIREBASE_|GOOGLE_|STRIPE_|REVENUECAT_|TWILIO_|SMTP_|VITE_FIREBASE_|NODE_OPTIONS$|HTTPS?_PROXY$|ALL_PROXY$)/.test(key))) {
  throw Error('Use the secret-free isolated recording launcher and loopback memory target.');
}
// No application/service import runs before the target and environment guards.
const { createRecordingState, recordingKey, recordingAccount } = await import('./recording-command-state.mjs');
const require = createRequire(import.meta.url);
const connection = require('../../../apps/api/src/db/connection.js');
if (connection.getDatabaseStatus().mode !== 'memory-test') throw Error('Recording fixture requires memory before application imports.');
const blockedHosts = [];
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') { blockedHosts.push(url.origin); return Promise.reject(Error('Nonlocal fixture request blocked.')); }
  return nativeFetch(input, options);
};
const app = require('../../../apps/api/src/app.js');
const database = require('../../../apps/api/src/database.js');
const { playerDeletionMarkerPath } = require('../../../apps/api/src/playerDeletionGuard.js');
const { getFirebasePublisherStatus } = require('../../../apps/api/src/firebasePublisher.js');
if (getFirebasePublisherStatus().configured) throw Error('The isolated fixture must not configure a publisher.');
const movement = process.env.ORBIT_MOVEMENT_SMOKE_ISOLATED === '1';
const initial = movement ? (await import('./movement-command-state.mjs')).createMovementState() : createRecordingState();
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isHistory = row => row.id?.startsWith('history-');
const expectedHistoryHash = digest(initial.playerLedger);
await database.saveState(initial, { expectedRevision: 0, mutationId: 'synthetic-recording-seed' });
const requests = [];
let offline = false, postUnavailable = false, loseNextAck = false, nextExecuteFailure = 0, nextCancelFailure = 0, nextFee = null;
let changeReads = 0, nextCapacity = null;
const capabilityReads = [];
const json = (response, status, body) => response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'retry-after': '1' }).end(JSON.stringify(body));
const readCommand = request => new Promise((resolve, reject) => {
  const chunks = []; let size = 0;
  request.on('data', chunk => { size += chunk.length; if (size > 16_384) { request.destroy(); reject(Error('Fixture command exceeded its byte limit.')); } else chunks.push(chunk); });
  request.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (error) { reject(error); } });
  request.on('error', reject);
});
const present = (row, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]));
const flags = ['ORBIT_MANAGEMENT_PLAYER_SEAT_ACCOUNTS', 'ORBIT_MANAGEMENT_TIME_PURCHASE_ACCOUNTS', 'ORBIT_MANAGEMENT_BUY_IN_ACCOUNTS'];
if (movement) flags.push('ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS', 'ORBIT_MANAGEMENT_SEAT_CORRECTION_ACCOUNTS');
const mutate = async (transform, invalidate = false) => {
  const current = await database.loadState(recordingAccount);
  return database.saveState(transform(current.state), { expectedRevision: current.revision, mutationId: `synthetic-recording-control-${current.revision}`,
    ...(invalidate ? { invalidatePriorRevisions: true } : {}) });
};
const snapshot = async () => {
  const current = await database.loadState(recordingAccount), state = current.state, history = state.playerLedger.filter(isHistory);
  return { revision: current.revision, sourceBytes: Buffer.byteLength(JSON.stringify(state)), historyRows: history.length,
    historyBytes: Buffer.byteLength(JSON.stringify(history)), historyHash: digest(history), expectedHistoryHash,
    historyFinancialTotal: history.reduce((sum, row) => sum + (row.amount || 0), 0),
    financialTotal: state.playerLedger.reduce((sum, row) => sum + (row.amount || 0), 0),
    newCheckIns: state.playerLedger.filter(row => !isHistory(row) && row.type === 'Check-In').length,
    buyInCount: state.buyIns.length, buyInTotal: state.buyIns.reduce((sum, row) => sum + row.amount, 0),
    timeFeeCount: state.timeFeeLogs.length, timeFeeTotal: state.timeFeeLogs.reduce((sum, row) => sum + row.amount, 0),
    profileNotesCharacters: state.profiles.reduce((sum, row) => sum + row.notes.length, 0),
    hourlyFee: state.settings.defaultHourlyFee, configuredGameFee: state.settings.collectionProfiles[0].hourlyFee,
    playerSessions: state.playerSessions.map(row => present(row, ['id', 'profileId', 'playerName', 'gameId', 'tableId', 'seatNumber', 'seatedAt', 'leftAt',
      'timePurchasedMinutes', 'timeRemainingMinutes', 'lastTimeTickAt', 'timeFeeEnabled', 'timeCreditAppliedMinutes'])),
    interests: state.interests.map(row => ({ ...present(row, ['id', 'profileId', 'gameId', 'status', 'timestamp', 'interestedAt', 'arrivedAt', 'seatedAt']),
      notesCharacters: row.notes.length, manualCharacters: row.manualEdits?.notes.length || 0, futureFieldRetained: row.futureCanonicalField === 'retained' })),
    tables: state.sessions.map(row => present(row, ['id', 'gameId', 'status', 'seatsFilled', 'maxSeats'])),
    ...(movement ? { movementState: { games: state.games, physicalTables: state.physicalTables, sessions: state.sessions,
      playerSessions: state.playerSessions, settings: { defaultTableCap: state.settings.defaultTableCap, pilotAccess: state.settings.pilotAccess } },
      movementEvents: state.tableEvents, movementCorrections: state.correctionLog ?? [],
      activeTableCount: state.sessions.filter(row => !['Closed', 'Failed to Start'].includes(row.status)).length,
      activePlayerCount: state.playerSessions.filter(row => !row.leftAt).length,
      fixtureResources: { rssBytes: process.memoryUsage().rss, heapUsedBytes: process.memoryUsage().heapUsed } } : {}),
    requests, changeReads, capabilityReads, blockedHosts };
};
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url || '/', baseUrl).pathname;
  if (['http://127.0.0.1:4175', 'http://127.0.0.1:5173'].includes(request.headers.origin)) {
    response.setHeader('access-control-allow-origin', request.headers.origin); response.setHeader('access-control-expose-headers', 'Retry-After');
  }
  if (pathname.startsWith('/__recording/')) {
    if (request.headers['x-orbit-api-key'] !== recordingKey) return json(response, 401, { ok: false });
    if (pathname === '/__recording/offline') offline = true;
    if (pathname === '/__recording/post-outage') postUnavailable = true;
    if (pathname === '/__recording/resume') { offline = false; postUnavailable = false; }
    if (pathname === '/__recording/lose-ack') loseNextAck = true;
    if (pathname === '/__recording/types-off') for (const flag of flags) process.env[flag] = '';
    if (pathname === '/__recording/types-on') for (const flag of flags) process.env[flag] = recordingAccount;
    if (pathname === '/__recording/global-off') process.env.ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS = '';
    if (pathname === '/__recording/global-on') process.env.ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS = recordingAccount;
    if (pathname.startsWith('/__recording/fail/')) nextExecuteFailure = Number(pathname.split('/').at(-1));
    if (pathname.startsWith('/__recording/fail-cancel/')) nextCancelFailure = Number(pathname.split('/').at(-1));
    if (pathname.startsWith('/__recording/fee-next/')) nextFee = Number(pathname.split('/').at(-1));
    if (movement && pathname.startsWith('/__recording/capacity-next/')) nextCapacity = Number(pathname.split('/').at(-1));
    if (pathname.startsWith('/__recording/fee/')) { const fee = Number(pathname.split('/').at(-1)); await mutate(state => ({ ...state, settings: { ...state.settings, defaultHourlyFee: fee } })); }
    if (pathname.startsWith('/__recording/tombstone/')) await (await connection.getDatabase()).setDocument(playerDeletionMarkerPath(pathname.split('/').at(-1)), { deleted: true });
    if (pathname === '/__recording/privacy-floor') await mutate(state => ({ ...state, profiles: state.profiles.filter(row => row.id !== 'recording-profile-10') }), true);
    return json(response, 200, await snapshot());
  }
  if (offline) {
    if (request.method === 'POST' && (pathname.startsWith('/management/commands') || pathname === '/state' || pathname.startsWith('/state/checkpoints'))) {
      let body;
      if (pathname.startsWith('/management/commands')) { try { body = await readCommand(request); } catch {} }
      else request.resume();
      requests.push({ pathname, status: 503, offline: true, operationId: body?.operationId, type: body?.type,
        bytes: body ? Buffer.byteLength(JSON.stringify(body)) : Number(request.headers['content-length'] || 0),
        ...(body ? { bodyHash: digest(body) } : {}), protocol: request.headers['x-orbit-management-protocol'] || '' });
    }
    return json(response, 503, { ok: false, code: 'SYNTHETIC_RECORDING_OUTAGE' });
  }
  if (request.method === 'GET' && pathname === '/state/capabilities') response.on('finish', () => { if (response.statusCode === 200) capabilityReads.push({ count: capabilityReads.length + 1 }); });
  if (request.method === 'GET' && pathname === '/management/changes') response.on('finish', () => { if (response.statusCode === 200) changeReads += 1; });
  if (request.method === 'POST' && (pathname.startsWith('/management/commands') || pathname === '/state' || pathname.startsWith('/state/checkpoints'))) {
    const metadata = body => ({ pathname, status: response.statusCode, operationId: body?.operationId, type: body?.type,
      bytes: Buffer.byteLength(JSON.stringify(body || {})), bodyHash: digest(body || {}), protocol: request.headers['x-orbit-management-protocol'] || '',
      ...(body?.type === 'session.time.purchase' ? { observedTimerKeys: Object.keys(body.precondition?.timer || {}) } : {}) });
    const execute = pathname === '/management/commands', cancel = /^\/management\/commands\/[^/]+\/cancel$/.test(pathname);
    if (execute && nextFee !== null) { const fee = nextFee; nextFee = null; await mutate(state => ({ ...state, settings: { ...state.settings, defaultHourlyFee: fee } })); }
    if (execute && nextCapacity !== null) { const capacity = nextCapacity; nextCapacity = null;
      await mutate(state => ({ ...state, games: state.games.map(game => game.id === 'synthetic-game' ? { ...game, maxSeats: capacity } : game) })); }
    const failure = cancel ? nextCancelFailure : execute ? nextExecuteFailure || (postUnavailable ? 503 : 0) : 0;
    if (failure) {
      if (cancel) nextCancelFailure = 0; else nextExecuteFailure = 0;
      try { const body = await readCommand(request); response.statusCode = failure; requests.push({ ...metadata(body), injected: true });
        return json(response, failure, { ok: false, code: 'SYNTHETIC_RECORDING_RETRY' }); }
      catch { if (!response.destroyed) return json(response, 400, { ok: false }); return; }
    }
    if (execute && loseNextAck) {
      loseNextAck = false; const end = response.end;
      response.end = function (...args) { if (response.statusCode >= 200 && response.statusCode < 300) {
        requests.push({ ...metadata(request.body), responseLost: true }); offline = true; response.destroy(); return response;
      } return end.apply(response, args); };
    }
    response.on('finish', () => requests.push(metadata(request.body)));
  }
  app(request, response);
});
server.listen(4185, '127.0.0.1', () => console.log('Isolated recording API ready: registered routes, memory store, synthetic auth, no publisher.'));
if (process.env.ORBIT_RECORDING_SMOKE_UI !== 'true') createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src 'none'; frame-ancestors 'none'" });
  response.end('<!doctype html><html><head><title>Recording IPC fixture</title></head><body>Isolated recording IPC</body></html>');
}).listen(5173, '127.0.0.1');
