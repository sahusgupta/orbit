import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { commandSmokeAccount, commandSmokeKey, createCommandSmokeState } from './management-command-state.mjs';

const ui = process.env.ORBIT_COMMAND_SMOKE_UI === 'true';
const port = ui ? 4185 : 4186;
const baseUrl = `http://127.0.0.1:${port}`;
if (process.env.ORBIT_COMMAND_SMOKE_ISOLATED !== '1' || process.env.NODE_ENV !== 'test'
  || process.env.ORBIT_FIRESTORE_MEMORY !== 'true' || process.env.VERCEL
  || process.env.ORBIT_API_URL !== baseUrl) throw new Error('An isolated local command launcher is required.');
const require = createRequire(import.meta.url);
const app = require('../../../apps/api/src/app.js');
const database = require('../../../apps/api/src/database.js');
const connection = require('../../../apps/api/src/db/connection.js');
const changes = require('../../../apps/api/src/db/managementChanges.js');
if (database.getDatabaseStatus().mode !== 'memory-test') throw new Error('The command fixture requires the memory test datastore.');
await database.saveState(createCommandSmokeState(), { expectedRevision: 0, mutationId: 'synthetic-command-seed' });
const requests = [];
let loseNextAck = false;
let nextFailure = 0;
let nextCancelFailure = 0;
let checkpointUnavailable = false;
let commandApiUnavailable = false;

const api = createServer(async (request, response) => {
  const pathname = new URL(request.url || '/', baseUrl).pathname;
  // Injected failures run before Express middleware. Preserve the same local
  // browser-origin boundary so a deliberate401 reaches the auth controller
  // instead of being converted into an opaque network/CORS failure.
  if (ui && request.headers.origin === 'http://127.0.0.1:4175') {
    response.setHeader('access-control-allow-origin', 'http://127.0.0.1:4175');
    response.setHeader('access-control-expose-headers', 'Retry-After');
  }
  if (pathname.startsWith('/__commands/')) {
    if (request.headers['x-orbit-api-key'] !== commandSmokeKey) { response.writeHead(401).end(); return; }
    if (pathname === '/__commands/lose-ack') loseNextAck = true;
    if (pathname === '/__commands/checkpoint-unavailable') checkpointUnavailable = true;
    if (pathname === '/__commands/resume') { checkpointUnavailable = false; commandApiUnavailable = false; }
    if (pathname.startsWith('/__commands/fail/')) nextFailure = Number(pathname.split('/').at(-1));
    if (pathname.startsWith('/__commands/fail-cancel/')) nextCancelFailure = Number(pathname.split('/').at(-1));
    if (pathname.startsWith('/__commands/delete-event/')) {
      await (await connection.getDatabase()).deleteDocument(changes.changePath(commandSmokeAccount, Number(pathname.split('/').at(-1))));
    }
    if (pathname === '/__commands/privacy-floor') {
      const record = await database.loadState(commandSmokeAccount);
      await database.saveState(record.state, { expectedRevision: record.revision, mutationId: `synthetic-privacy-floor-${record.revision}`, invalidatePriorRevisions: true });
    }
    const record = await database.loadState(commandSmokeAccount);
    const page = await changes.listManagementChanges(commandSmokeAccount, record.revision).catch(() => null);
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify({ revision: record.revision, sourceBytes: Buffer.byteLength(JSON.stringify(record.state)),
      interestStatuses: Object.fromEntries(record.state.interests.map(value => [value.id, value.status])),
      arrivalTimes: Object.fromEntries(record.state.interests.map(value => [value.id, value.arrivedAt || null])),
      ledgerCount: record.state.playerLedger.length, ledgerTotal: record.state.playerLedger.reduce((total, value) => total + value.amount, 0),
      profileCount: record.state.profiles.length, retainedCharacters: record.state.profiles[0].notes.length,
      currentFeedRevision: page?.currentRevision, requests }));
    return;
  }
  if (commandApiUnavailable) {
    response.writeHead(503, { 'content-type': 'application/json', 'retry-after': '1' })
      .end(JSON.stringify({ ok: false, code: 'SYNTHETIC_OUTAGE', error: 'Synthetic API outage after the lost acknowledgement' }));
    return;
  }
  if (request.method === 'POST') {
    const metadata = () => ({ pathname, status: response.statusCode, operationId: request.body?.operationId,
      mutationId: request.body?.mutationId, bytes: Buffer.byteLength(JSON.stringify(request.body || {})),
      protocol: request.headers['x-orbit-management-protocol'] || '' });
    const cancellation = /^\/management\/commands\/[^/]+\/cancel$/.test(pathname);
    if (pathname === '/management/commands' || cancellation) {
      const failureStatus = cancellation ? nextCancelFailure : nextFailure;
      if (failureStatus) {
        const status = failureStatus;
        if (cancellation) nextCancelFailure = 0; else nextFailure = 0;
        response.statusCode = status;
        requests.push({ ...metadata(), injected: true });
        response.writeHead(status, { 'content-type': 'application/json', 'retry-after': '1' }).end(JSON.stringify({ ok: false, code: 'SYNTHETIC_RETRY', error: 'Synthetic command transport interruption' }));
        return;
      }
      if (loseNextAck && !cancellation) {
        loseNextAck = false;
        const end = response.end;
        response.end = function (...args) {
          if (response.statusCode >= 200 && response.statusCode < 300) {
            requests.push({ ...metadata(), responseLost: true });
            // Freeze receipt/feed recovery until the browser process has ended.
            // Otherwise a fast canonical feed can legitimately settle the lost
            // response before the restart fault has actually been injected.
            if (ui) commandApiUnavailable = true;
            response.destroy();
            return response;
          }
          return end.apply(response, args);
        };
      }
    }
    if (checkpointUnavailable && pathname === '/state/checkpoints') {
      response.statusCode = 503;
      requests.push({ ...metadata(), injected: true });
      response.writeHead(503, { 'content-type': 'application/json', 'retry-after': '1' }).end(JSON.stringify({ ok: false, error: 'Synthetic checkpoint outage' }));
      return;
    }
    response.on('finish', () => requests.push(metadata()));
  }
  app(request, response);
});
api.listen(port, '127.0.0.1', () => console.log('Isolated command API ready: real Express routes, memory datastore, synthetic scoped keys.'));

// The production preload is attached by real Electron to this trusted localhost
// page. Product UI and its shared journal are tested in their separate harness.
if (!ui) createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'" });
  response.end('<!doctype html><html><head><title>Isolated command IPC</title></head><body>Isolated management command IPC verification</body></html>');
}).listen(5173, '127.0.0.1');
