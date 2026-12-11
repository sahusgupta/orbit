import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { commandSmokeAccount, commandSmokeKey, commandSmokeOtherKey, commandSmokeExpiredKey } from '../tests/e2e/fixtures/management-command-state.mjs';

const allowedEnvironment = ['PATH', 'Path', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE',
  'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'SYSTEMDRIVE', 'WINDIR', 'DISPLAY', 'XAUTHORITY', 'CI'];
const inherited = Object.fromEntries(allowedEnvironment.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
const userData = await mkdtemp(path.join(tmpdir(), 'orbit-command-transport-'));
const isolated = { ...inherited, NODE_ENV: 'test', ORBIT_COMMAND_SMOKE_ISOLATED: '1', ORBIT_FIRESTORE_MEMORY: 'true',
  ORBIT_API_URL: 'http://127.0.0.1:4186', ORBIT_CLIENT_API_KEY: commandSmokeKey, ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS: commandSmokeAccount,
  ORBIT_ENABLE_FIREBASE_SYNC: 'false', VITE_ENABLE_FIREBASE_SYNC: 'false', ORBIT_ENABLE_EMBEDDED_BACKEND: 'false',
  TABLEMANAGER_USER_DATA_DIR: userData, ELECTRON_DEV: 'true',
  ORBIT_MACHINE_CREDENTIALS_JSON: JSON.stringify([
    { id: 'synthetic-command-primary', key: commandSmokeKey, accountKey: commandSmokeAccount, scopes: ['client:write'] },
    { id: 'synthetic-command-other', key: commandSmokeOtherKey, accountKey: 'synthetic-other-tenant', scopes: ['client:write'] },
    { id: 'synthetic-command-expired', key: commandSmokeExpiredKey, accountKey: commandSmokeAccount, scopes: ['client:write'], expiresAt: '2000-01-01T00:00:00Z' }
  ]) };
const children = [];
const launch = args => {
  const child = spawn(process.execPath, args, { cwd: process.cwd(), env: isolated, stdio: 'inherit', windowsHide: true });
  children.push(child); return child;
};
const waitFor = async target => {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { if ((await fetch(target)).ok) return; } catch { /* Wait for these isolated local services. */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`The isolated command service did not start: ${target}`);
};
try {
  launch(['tests/e2e/fixtures/management-command-api.mjs']);
  await Promise.all([waitFor('http://127.0.0.1:4186/health'), waitFor('http://127.0.0.1:5173')]);
  await new Promise((resolve, reject) => {
    const child = launch(['tests/e2e/management-command-smoke.mjs']);
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`The command IPC smoke exited ${code}.`)));
  });
} finally {
  for (const child of children) if (child.exitCode === null) child.kill();
  await Promise.all(children.map(child => child.exitCode !== null ? Promise.resolve() : new Promise(resolve => child.once('exit', resolve))));
  const target = path.resolve(userData);
  if (!target.startsWith(path.resolve(tmpdir()) + path.sep) || !path.basename(target).startsWith('orbit-command-transport-')) throw new Error('Unexpected command fixture cleanup target.');
  await rm(target, { recursive: true, force: true });
}
