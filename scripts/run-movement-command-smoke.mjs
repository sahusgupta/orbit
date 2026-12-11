import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { localRuntimeEnvironment } from '../tests/e2e/fixtures/localRuntimeEnvironment.mjs';
import { recordingAccount, recordingKey, recordingOtherKey, recordingExpiredKey } from '../tests/e2e/fixtures/recording-command-state.mjs';

const userData = await mkdtemp(path.join(tmpdir(), 'orbit-recording-transport-'));
const environment = { ...localRuntimeEnvironment(), NODE_ENV: 'test', ORBIT_RECORDING_SMOKE_ISOLATED: '1', ORBIT_MOVEMENT_SMOKE_ISOLATED: '1', ORBIT_FIRESTORE_MEMORY: 'true',
  ORBIT_API_URL: 'http://127.0.0.1:4185', ORBIT_CLIENT_API_KEY: recordingKey, ORBIT_CLIENT_ACCOUNT_KEY: recordingAccount,
  ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS: recordingAccount, ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS: recordingAccount,
  ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS: recordingAccount, ORBIT_MANAGEMENT_SEAT_CORRECTION_ACCOUNTS: recordingAccount, ORBIT_MANAGEMENT_PLAYER_SEAT_ACCOUNTS: recordingAccount, ORBIT_MANAGEMENT_TIME_PURCHASE_ACCOUNTS: recordingAccount, ORBIT_MANAGEMENT_BUY_IN_ACCOUNTS: recordingAccount,
  ORBIT_ENABLE_FIREBASE_SYNC: 'false', VITE_ENABLE_FIREBASE_SYNC: 'false', ORBIT_ENABLE_EMBEDDED_BACKEND: 'false',
  TABLEMANAGER_USER_DATA_DIR: userData, ELECTRON_DEV: 'true',
  ORBIT_MACHINE_CREDENTIALS_JSON: JSON.stringify([
    { id: 'synthetic-recording-primary', key: recordingKey, accountKey: recordingAccount, scopes: ['client:write'], expiresAt: '2099-01-01T00:00:00Z' },
    { id: 'synthetic-recording-other', key: recordingOtherKey, accountKey: 'synthetic-other-venue', scopes: ['client:write'] },
    { id: 'synthetic-recording-expired', key: recordingExpiredKey, accountKey: recordingAccount, scopes: ['client:write'], expiresAt: '2000-01-01T00:00:00Z' }
  ]) };
const children = [];
const launch = args => { const child = spawn(process.execPath, args, { env: environment, cwd: process.cwd(), stdio: 'inherit', windowsHide: true }); children.push(child); return child; };
const run = args => new Promise((resolve, reject) => { const child = launch(args); child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(Error(`Movement smoke exited ${code}.`))); });
const available = port => new Promise((resolve, reject) => { const probe = createServer(); probe.once('error', reject); probe.listen(port, '127.0.0.1', () => probe.close(resolve)); });
const ready = async url => { const deadline = Date.now() + 30_000; while (Date.now() < deadline) { try { if ((await fetch(url)).ok) return; } catch {} await new Promise(resolve => setTimeout(resolve, 200)); } throw Error(`Recording fixture unavailable: ${url}`); };
try {
  await available(4185); await available(5173);
  launch(['tests/e2e/fixtures/recording-command-api.mjs']);
  await ready('http://127.0.0.1:4185/health'); await ready('http://127.0.0.1:5173');
  await run(['tests/e2e/movement-command-smoke.mjs']);
} finally {
  for (const child of children) if (child.exitCode === null) child.kill();
  await Promise.all(children.map(child => child.exitCode !== null ? Promise.resolve() : new Promise(resolve => child.once('exit', resolve))));
  const target = path.resolve(userData);
  if (!target.startsWith(path.resolve(tmpdir()) + path.sep) || !path.basename(target).startsWith('orbit-recording-transport-')) throw Error('Unexpected recording cleanup target.');
  await rm(target, { recursive: true, force: true });
}
