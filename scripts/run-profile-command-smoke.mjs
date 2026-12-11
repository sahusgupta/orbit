import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { profileSmokeAccount, profileSmokeKey, profileSmokeOtherKey, profileSmokeExpiredKey } from '../tests/e2e/fixtures/profile-command-state.mjs';

const allowed = ['PATH', 'Path', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'SYSTEMDRIVE', 'WINDIR', 'DISPLAY', 'XAUTHORITY', 'CI'];
const inherited = Object.fromEntries(allowed.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
const userData = await mkdtemp(path.join(tmpdir(), 'orbit-profile-transport-'));
const environment = { ...inherited, NODE_ENV: 'test', ORBIT_PROFILE_SMOKE_ISOLATED: '1', ORBIT_FIRESTORE_MEMORY: 'true',
  ORBIT_API_URL: 'http://127.0.0.1:4185', ORBIT_CLIENT_API_KEY: profileSmokeKey, ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS: profileSmokeAccount,
  ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS: profileSmokeAccount, ORBIT_ENABLE_FIREBASE_SYNC: 'false', VITE_ENABLE_FIREBASE_SYNC: 'false',
  ORBIT_ENABLE_EMBEDDED_BACKEND: 'false', TABLEMANAGER_USER_DATA_DIR: userData, ELECTRON_DEV: 'true',
  ORBIT_MACHINE_CREDENTIALS_JSON: JSON.stringify([
    { id: 'synthetic-profile-primary', key: profileSmokeKey, accountKey: profileSmokeAccount, scopes: ['client:write'] },
    { id: 'synthetic-profile-other', key: profileSmokeOtherKey, accountKey: 'synthetic-other-venue', scopes: ['client:write'] },
    { id: 'synthetic-profile-expired', key: profileSmokeExpiredKey, accountKey: profileSmokeAccount, scopes: ['client:write'], expiresAt: '2000-01-01T00:00:00Z' }
  ]) };
const children = [];
const launch = args => { const child = spawn(process.execPath, args, { env: environment, cwd: process.cwd(), stdio: 'inherit', windowsHide: true }); children.push(child); return child; };
const run = args => new Promise((resolve, reject) => { const child = launch(args); child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error(`Profile smoke exited${code}.`))); });
const available = port => new Promise((resolve, reject) => { const probe = createServer(); probe.once('error', reject); probe.listen(port, '127.0.0.1', () => probe.close(resolve)); });
const ready = async url => { const deadline = Date.now() + 30_000; while (Date.now() < deadline) { try { if ((await fetch(url)).ok) return; } catch {} await new Promise(resolve => setTimeout(resolve, 200)); } throw new Error(`Profile fixture unavailable:${url}`); };
try {
  await available(4185); await available(5173);
  launch(['tests/e2e/fixtures/profile-command-api.mjs']);
  await ready('http://127.0.0.1:4185/health'); await ready('http://127.0.0.1:5173');
  await run(['tests/e2e/profile-command-smoke.mjs']);
} finally {
  for (const child of children) if (child.exitCode === null) child.kill();
  await Promise.all(children.map(child => child.exitCode !== null ? Promise.resolve() : new Promise(resolve => child.once('exit', resolve))));
  const target = path.resolve(userData);
  if (!target.startsWith(path.resolve(tmpdir()) + path.sep) || !path.basename(target).startsWith('orbit-profile-transport-')) throw new Error('Unexpected profile smoke cleanup target.');
  await rm(target, { recursive: true, force: true });
}
