import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { commandSmokeAccount, commandSmokeKey } from '../tests/e2e/fixtures/management-command-state.mjs';

const allowed = ['PATH', 'Path', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'HOMEDRIVE', 'HOMEPATH', 'SYSTEMDRIVE', 'WINDIR', 'DISPLAY', 'XAUTHORITY', 'CI'];
const environment = Object.fromEntries(allowed.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
const profile = await mkdtemp(path.join(tmpdir(), 'orbit-command-ui-'));
const isolated = { ...environment, NODE_ENV: 'test', ORBIT_COMMAND_SMOKE_ISOLATED: '1', ORBIT_COMMAND_SMOKE_UI: 'true',
  ORBIT_FIRESTORE_MEMORY: 'true', ORBIT_API_URL: 'http://127.0.0.1:4185', ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS: commandSmokeAccount,
  ORBIT_ENABLE_FIREBASE_SYNC: 'false', VITE_ENABLE_FIREBASE_SYNC: 'false', ORBIT_ENABLE_EMBEDDED_BACKEND: 'false', VITE_E2E_FIXTURE_MODE: 'true',
  VITE_ORBIT_LOCAL_API_URL: 'http://127.0.0.1:4185', ORBIT_COMMAND_SMOKE_PROFILE: profile,
  ORBIT_MACHINE_CREDENTIALS_JSON: JSON.stringify([{ id: 'synthetic-command-ui', key: commandSmokeKey, accountKey: commandSmokeAccount, scopes: ['client:write'] }]) };
const children = [];
const launch = (args, env = isolated) => {
  const child = spawn(process.execPath, args, { cwd: process.cwd(), env, stdio: 'inherit', windowsHide: true });
  children.push(child); return child;
};
const run = (args, env) => new Promise((resolve, reject) => {
  const child = launch(args, env); child.once('error', reject);
  child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${args.join(' ')} exited ${code}`)));
});
const waitFor = async target => {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { if ((await fetch(target)).ok) return; } catch { /* Wait for isolated local services. */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`The isolated browser command service did not start: ${target}`);
};
try {
  if (!process.argv.includes('--reuse-build')) await run(['node_modules/vite/bin/vite.js', 'build', '--config', 'tests/e2e/fixtures/management-mutation-vite.config.mjs'], { ...isolated, NODE_ENV: 'production' });
  launch(['tests/e2e/fixtures/management-command-api.mjs']);
  await waitFor('http://127.0.0.1:4185/health');
  launch(['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '4175', '--strictPort', '--config', 'tests/e2e/fixtures/management-mutation-vite.config.mjs']);
  await waitFor('http://127.0.0.1:4175');
  await run(['tests/e2e/management-command-ui-smoke.mjs']);
} finally {
  for (const child of children) if (child.exitCode === null) child.kill();
  await Promise.all(children.map(child => child.exitCode !== null ? Promise.resolve() : new Promise(resolve => child.once('exit', resolve))));
  const target = path.resolve(profile);
  if (!target.startsWith(path.resolve(tmpdir()) + path.sep) || !path.basename(target).startsWith('orbit-command-ui-')) throw new Error('Unexpected browser command cleanup target.');
  await rm(target, { recursive: true, force: true });
}
