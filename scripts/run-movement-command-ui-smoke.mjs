import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { localRuntimeEnvironment } from '../tests/e2e/fixtures/localRuntimeEnvironment.mjs';
import { recordingAccount, recordingKey } from '../tests/e2e/fixtures/recording-command-state.mjs';
import { verifyProfileBuild } from '../tests/e2e/fixtures/profile-command-bundle.mjs';

const runtime = process.argv.includes('--electron') ? 'electron' : 'browser';
const viteCli = path.join(path.dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin/vite.js');
const port = runtime === 'electron' ? 5173 : 4175;
const profile = await mkdtemp(path.join(tmpdir(), 'orbit-recording-ui-'));
const environment = { ...localRuntimeEnvironment(), NODE_ENV: 'test', ORBIT_RECORDING_SMOKE_ISOLATED: '1', ORBIT_MOVEMENT_SMOKE_ISOLATED: '1', ORBIT_RECORDING_SMOKE_UI: 'true', ORBIT_RECORDING_UI_RUNTIME: runtime,
  ORBIT_RECORDING_SMOKE_PROFILE: profile, TABLEMANAGER_USER_DATA_DIR: profile, ELECTRON_DEV: 'true', ORBIT_FIRESTORE_MEMORY: 'true',
  ORBIT_API_URL: 'http://127.0.0.1:4185', ORBIT_CLIENT_API_KEY: recordingKey, ORBIT_CLIENT_ACCOUNT_KEY: recordingAccount,
  ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS: recordingAccount, ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS: recordingAccount,
  ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS: recordingAccount, ORBIT_MANAGEMENT_SEAT_CORRECTION_ACCOUNTS: recordingAccount, ORBIT_MANAGEMENT_PLAYER_SEAT_ACCOUNTS: recordingAccount, ORBIT_MANAGEMENT_TIME_PURCHASE_ACCOUNTS: recordingAccount, ORBIT_MANAGEMENT_BUY_IN_ACCOUNTS: recordingAccount,
  ORBIT_ENABLE_FIREBASE_SYNC: 'false', VITE_ENABLE_FIREBASE_SYNC: 'false', ORBIT_ENABLE_EMBEDDED_BACKEND: 'false',
  VITE_E2E_FIXTURE_MODE: 'true', VITE_ORBIT_LOCAL_API_URL: 'http://127.0.0.1:4185',
  ORBIT_MACHINE_CREDENTIALS_JSON: JSON.stringify([{ id: 'synthetic-recording-ui', key: recordingKey, accountKey: recordingAccount, scopes: ['client:write'], expiresAt: '2099-01-01T00:00:00Z' }]) };
const children = [];
const launch = (args, env = environment) => { const child = spawn(process.execPath, args, { env, cwd: process.cwd(), stdio: 'inherit', windowsHide: true }); children.push(child); return child; };
const run = (args, env) => new Promise((resolve, reject) => { const child = launch(args, env); child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(Error(`Movement UI child exited ${code}: ${args.join(' ')}`))); });
const available = port => new Promise((resolve, reject) => { const probe = createServer(); probe.once('error', reject); probe.listen(port, '127.0.0.1', () => probe.close(resolve)); });
const ready = async url => { const deadline = Date.now() + 30_000; while (Date.now() < deadline) { try { if ((await fetch(url)).ok) return; } catch {} await new Promise(resolve => setTimeout(resolve, 200)); } throw Error(`Recording UI fixture unavailable: ${url}`); };
const receiptPath = path.resolve('dist/.orbit-movement-ui-isolated-build.json');
try {
  await available(4185); await available(port);
  if (!process.argv.includes('--reuse-build')) {
    await run(['--require', path.resolve('tests/e2e/fixtures/recording-build-api-sentinel.cjs'), viteCli,
      'build', '--config', 'tests/e2e/fixtures/recording-command-vite.config.mjs'], { ...environment, NODE_ENV: 'production' });
    const initialJavaScript = await verifyProfileBuild(path.resolve('dist'));
    await writeFile(receiptPath, JSON.stringify({ workflow: 'movement-v1', apiUrl: 'http://127.0.0.1:4185', firebaseSync: 'false', envDir: false, initialJavaScript }));
  }
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
  if (receipt.workflow !== 'movement-v1' || receipt.apiUrl !== 'http://127.0.0.1:4185' || receipt.firebaseSync !== 'false' || receipt.envDir !== false
    || JSON.stringify(receipt.initialJavaScript) !== JSON.stringify(await verifyProfileBuild(path.resolve('dist')))) throw Error('Refusing an unverified recording UI fixture bundle.');
  launch(['tests/e2e/fixtures/recording-command-api.mjs']); await ready('http://127.0.0.1:4185/health');
  launch([viteCli, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--config', 'tests/e2e/fixtures/recording-command-vite.config.mjs']);
  await ready(`http://127.0.0.1:${port}`);
  await run(['tests/e2e/movement-command-ui-smoke.mjs']);
} finally {
  for (const child of children) if (child.exitCode === null) child.kill();
  await Promise.all(children.map(child => child.exitCode !== null ? Promise.resolve() : new Promise(resolve => child.once('exit', resolve))));
  const target = path.resolve(profile);
  if (!target.startsWith(path.resolve(tmpdir()) + path.sep) || !path.basename(target).startsWith('orbit-recording-ui-')) throw Error('Unexpected recording UI cleanup target.');
  await rm(target, { recursive: true, force: true });
}
