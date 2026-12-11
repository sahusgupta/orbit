import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { profileSmokeAccount, profileSmokeKey } from '../tests/e2e/fixtures/profile-command-state.mjs';
import { verifyProfileBuild } from '../tests/e2e/fixtures/profile-command-bundle.mjs';

const runtime = process.argv.includes('--electron') ? 'electron' : 'browser';
const viteCli = path.join(path.dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin/vite.js');
const port = runtime === 'electron' ? 5173 : 4175;
const allowed = ['PATH', 'Path', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'SYSTEMDRIVE', 'WINDIR', 'DISPLAY', 'XAUTHORITY', 'CI'];
const inherited = Object.fromEntries(allowed.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
const profile = await mkdtemp(path.join(tmpdir(), 'orbit-profile-ui-'));
const environment = { ...inherited, NODE_ENV: 'test', ORBIT_PROFILE_SMOKE_ISOLATED: '1', ORBIT_PROFILE_SMOKE_UI: 'true', ORBIT_PROFILE_UI_RUNTIME: runtime,
  ORBIT_PROFILE_SMOKE_PROFILE: profile, TABLEMANAGER_USER_DATA_DIR: profile, ELECTRON_DEV: 'true', ORBIT_FIRESTORE_MEMORY: 'true',
  ORBIT_API_URL: 'http://127.0.0.1:4185', ORBIT_CLIENT_API_KEY: profileSmokeKey, ORBIT_CLIENT_ACCOUNT_KEY: profileSmokeAccount,
  ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS: profileSmokeAccount, ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS: profileSmokeAccount,
  ORBIT_ENABLE_FIREBASE_SYNC: 'false', VITE_ENABLE_FIREBASE_SYNC: 'false', ORBIT_ENABLE_EMBEDDED_BACKEND: 'false',
  VITE_E2E_FIXTURE_MODE: 'true', VITE_ORBIT_LOCAL_API_URL: 'http://127.0.0.1:4185',
  ORBIT_MACHINE_CREDENTIALS_JSON: JSON.stringify([{ id: 'synthetic-profile-ui', key: profileSmokeKey, accountKey: profileSmokeAccount, scopes: ['client:write'] }]) };
const children = [];
const launch = (args, env = environment) => { const child = spawn(process.execPath, args, { env, cwd: process.cwd(), stdio: 'inherit', windowsHide: true }); children.push(child); return child; };
const run = (args, env) => new Promise((resolve, reject) => { const child = launch(args, env); child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error(`Profile UI child exited${code}: ${args.join(' ')}`))); });
const available = port => new Promise((resolve, reject) => { const probe = createServer(); probe.once('error', reject); probe.listen(port, '127.0.0.1', () => probe.close(resolve)); });
const ready = async url => { const deadline = Date.now() + 30_000; while (Date.now() < deadline) { try { if ((await fetch(url)).ok) return; } catch {} await new Promise(resolve => setTimeout(resolve, 200)); } throw new Error(`Profile UI fixture unavailable:${url}`); };
try {
  await available(4185); await available(port);
  if (!process.argv.includes('--reuse-build')) await run([viteCli, 'build', '--config', 'tests/e2e/fixtures/profile-command-vite.config.mjs'], { ...environment, NODE_ENV: 'production' });
  await verifyProfileBuild(path.resolve('dist'));
  launch(['tests/e2e/fixtures/profile-command-api.mjs']); await ready('http://127.0.0.1:4185/health');
  launch([viteCli, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--config', 'tests/e2e/fixtures/profile-command-vite.config.mjs']);
  await ready(`http://127.0.0.1:${port}`);
  await run(['tests/e2e/profile-command-ui-smoke.mjs']);
} finally {
  for (const child of children) if (child.exitCode === null) child.kill();
  await Promise.all(children.map(child => child.exitCode !== null ? Promise.resolve() : new Promise(resolve => child.once('exit', resolve))));
  const target = path.resolve(profile);
  if (!target.startsWith(path.resolve(tmpdir()) + path.sep) || !path.basename(target).startsWith('orbit-profile-ui-')) throw new Error('Unexpected profile UI cleanup target.');
  await rm(target, { recursive: true, force: true });
}
