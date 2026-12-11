import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { managementCoreEnvironment, managementCoreApi } from '../tests/e2e/fixtures/management-core-api.mjs';

const workspaceRoot = process.cwd();
const target = 'http://127.0.0.1:4175';
const isolatedEnvironment = managementCoreEnvironment();
const config = 'tests/e2e/fixtures/management-core-vite.config.mjs';
const children = [];
const launch = (args, environment = isolatedEnvironment) => {
  const child = spawn(process.execPath, args, { cwd: workspaceRoot, env: environment, stdio: 'inherit', windowsHide: true });
  children.push(child); return child;
};
const run = (args, environment) => new Promise((resolve, reject) => {
  const child = launch(args, environment);
  child.once('error', reject);
  child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${args.join(' ')} exited with ${code}.`)));
});
const available = port => new Promise((resolve, reject) => {
  const probe = createServer(); probe.once('error', reject); probe.listen(port, '127.0.0.1', () => probe.close(resolve));
});
const ready = async url => {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { if ((await fetch(url)).ok) return; } catch { /* Wait only for the isolated local service. */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`Isolated management smoke service did not become ready: ${url}`);
};
try {
  await available(4185); await available(4175);
  await run(['node_modules/vite/bin/vite.js', 'build', '--config', config], { ...isolatedEnvironment, NODE_ENV: 'production' });
  launch(['tests/e2e/fixtures/management-core-api.mjs']);
  await ready(`${managementCoreApi}/health`);
  launch(['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '4175', '--strictPort', '--config', config]);
  await ready(target);
  await run(['tests/e2e/management-core-smoke.mjs'], { ...isolatedEnvironment, TABLE_MANAGER_URL: target });
} finally {
  for (const child of children) if (child.exitCode === null) child.kill();
  await Promise.all(children.map(child => child.exitCode !== null ? Promise.resolve() : new Promise(resolve => child.once('exit', resolve))));
}
