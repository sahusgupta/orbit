import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createProfileSmokeState, profileSmokeAccount, profileSmokeKey } from './profile-command-state.mjs';

const baseUrl = 'http://127.0.0.1:4185';
const ui = process.env.ORBIT_PROFILE_SMOKE_UI === 'true';
if (process.env.ORBIT_PROFILE_SMOKE_ISOLATED !== '1' || process.env.NODE_ENV !== 'test' || process.env.VERCEL
  || process.env.ORBIT_FIRESTORE_MEMORY !== 'true' || process.env.ORBIT_API_URL !== baseUrl
  || process.env.ORBIT_ENABLE_FIREBASE_SYNC !== 'false' || process.env.VITE_ENABLE_FIREBASE_SYNC !== 'false') throw new Error('Use the isolated profile launcher.');
const require = createRequire(import.meta.url);
const app = require('../../../apps/api/src/app.js');
const database = require('../../../apps/api/src/database.js');
const connection = require('../../../apps/api/src/db/connection.js');
const { playerDeletionMarkerPath } = require('../../../apps/api/src/playerDeletionGuard.js');
if (database.getDatabaseStatus().mode !== 'memory-test') throw new Error('The profile fixture requires the memory-test datastore.');
await database.saveState(createProfileSmokeState(), { expectedRevision: 0, mutationId: 'synthetic-profile-seed' });
const requests = [];
let changeReads = 0;
const capabilityReads = [];
if (ui) process.env.ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS = '';
let apiUnavailable = false;
let executeUnavailable = false;
let loseNextAck = false;
let nextExecuteFailure = 0;
let nextCancelFailure = 0;
const json = (response, status, body) => response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'retry-after': '1' }).end(JSON.stringify(body));
const readCommand = request => new Promise((resolve, reject) => {
  const chunks = []; let bytes = 0;
  request.on('data', chunk => { bytes += chunk.length; if (bytes > 16_384) { reject(new Error('Synthetic command exceeded16KiB.')); request.destroy(); } else chunks.push(chunk); });
  request.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (error) { reject(error); } });
  request.on('error', reject);
});
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url || '/', baseUrl).pathname;
  if (ui && ['http://127.0.0.1:4175', 'http://127.0.0.1:5173'].includes(request.headers.origin)) {
    response.setHeader('access-control-allow-origin', request.headers.origin);
    response.setHeader('access-control-expose-headers', 'Retry-After');
  }
  if (pathname.startsWith('/__profiles/')) {
    if (request.headers['x-orbit-api-key'] !== profileSmokeKey) return json(response, 401, { ok: false });
    if (pathname === '/__profiles/offline') apiUnavailable = true;
    if (pathname === '/__profiles/post-outage') executeUnavailable = true;
    if (pathname === '/__profiles/lose-ack') loseNextAck = true;
    if (pathname === '/__profiles/profile-type-off') process.env.ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS = '';
    if (pathname === '/__profiles/profile-type-on') process.env.ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS = profileSmokeAccount;
    if (pathname === '/__profiles/resume') { apiUnavailable = false; executeUnavailable = false; }
    if (pathname.startsWith('/__profiles/fail/')) nextExecuteFailure = Number(pathname.split('/').at(-1));
    if (pathname.startsWith('/__profiles/fail-cancel/')) nextCancelFailure = Number(pathname.split('/').at(-1));
    if (pathname.startsWith('/__profiles/tombstone/')) await (await connection.getDatabase()).setDocument(playerDeletionMarkerPath(pathname.split('/').at(-1)), { deleted: true });
    const record = await database.loadState(profileSmokeAccount);
    const legacy = record.state.interests.find(row => row.id === 'legacy-profile-interest');
    return json(response, 200, { revision: record.revision, sourceBytes: Buffer.byteLength(JSON.stringify(record.state)),
      presenceByProfile: Object.fromEntries(record.state.profiles.map(profile => [profile.id, record.state.interests.some(row => row.profileId === profile.id && ['Arrived', 'Seated'].includes(row.status))])),
      interestIdsByProfile: Object.fromEntries(record.state.profiles.map(profile => [profile.id, record.state.interests.filter(row => row.profileId === profile.id).map(row => row.id)])),
      checkInsByProfile: Object.fromEntries(record.state.profiles.map(profile => [profile.id, record.state.playerLedger.filter(row => row.type === 'Check-In' && row.profileId === profile.id).length])),
      checkInCount: record.state.playerLedger.filter(row => row.type === 'Check-In').length,
      ledgerCount: record.state.playerLedger.length, ledgerTotal: record.state.playerLedger.reduce((total, row) => total + (row.amount || 0), 0),
      retainedCharacters: record.state.profiles[0].notes.length, changeReads, capabilityReads,
      profileTypeEnabled: process.env.ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS === profileSmokeAccount, legacyNotesCharacters: legacy?.notes.length,
      legacyManualCharacters: legacy?.manualEdits?.notes.length, legacyFutureFieldRetained: legacy?.futureCanonicalField === 'retained', requests });
  }
  if (apiUnavailable) return json(response, 503, { ok: false, code: 'SYNTHETIC_PROFILE_OUTAGE', error: 'Synthetic API outage' });
  if (request.method === 'GET' && pathname === '/state/capabilities') {
    const profileEnabled = process.env.ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS === profileSmokeAccount;
    response.on('finish', () => { if (response.statusCode === 200) capabilityReads.push({ profileEnabled }); });
  }
  if (request.method === 'GET' && pathname === '/management/changes') response.on('finish', () => { if (response.statusCode === 200) changeReads += 1; });
  if (request.method === 'POST' && (pathname.startsWith('/management/commands') || pathname === '/state' || pathname.startsWith('/state/checkpoints'))) {
    const metadata = body => ({ pathname, status: response.statusCode, operationId: body?.operationId, profileId: body?.profileId,
      type: body?.type, bytes: Buffer.byteLength(JSON.stringify(body || {})), bodyHash: createHash('sha256').update(JSON.stringify(body || {})).digest('hex'),
      protocol: request.headers['x-orbit-management-protocol'] || '' });
    const cancellation = /^\/management\/commands\/[^/]+\/cancel$/.test(pathname);
    const execute = pathname === '/management/commands';
    const failure = cancellation ? nextCancelFailure : execute ? nextExecuteFailure || (executeUnavailable ? 503 : 0) : 0;
    if (failure) {
      if (cancellation) nextCancelFailure = 0; else nextExecuteFailure = 0;
      try { const body = await readCommand(request); response.statusCode = failure; requests.push({ ...metadata(body), injected: true });
        return json(response, failure, { ok: false, code: 'SYNTHETIC_PROFILE_RETRY', error: 'Synthetic command interruption' }); }
      catch { if (!response.destroyed) return json(response, 400, { ok: false }); return; }
    }
    if (execute && loseNextAck) {
      loseNextAck = false; const end = response.end;
      response.end = function (...args) {
        if (response.statusCode >= 200 && response.statusCode < 300) {
          requests.push({ ...metadata(request.body), responseLost: true });
          apiUnavailable = true; response.destroy(); return response;
        }
        return end.apply(response, args);
      };
    }
    response.on('finish', () => requests.push(metadata(request.body)));
  }
  app(request, response);
});
server.listen(4185, '127.0.0.1', () => console.log('Isolated profile API ready: real command routes, memory datastore, synthetic scoped credentials.'));
if (!ui) createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src 'none'; frame-ancestors 'none'" });
  response.end('<!doctype html><html><head><title>Profile IPC verification</title></head><body>Isolated profile IPC</body></html>');
}).listen(5173, '127.0.0.1');
