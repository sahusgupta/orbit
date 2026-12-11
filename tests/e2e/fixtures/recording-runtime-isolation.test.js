import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { localRuntimeEnvironment } from './localRuntimeEnvironment.mjs';

const fixture = path.resolve('tests/e2e/fixtures/recording-command-api.mjs');
const sentinel = path.resolve('tests/e2e/fixtures/recording-build-api-sentinel.cjs');
const environment = () => ({ ...localRuntimeEnvironment(), NODE_ENV: 'test', ORBIT_RECORDING_SMOKE_ISOLATED: '1', ORBIT_FIRESTORE_MEMORY: 'true',
  ORBIT_API_URL: 'http://127.0.0.1:4185', ORBIT_ENABLE_FIREBASE_SYNC: 'false', VITE_ENABLE_FIREBASE_SYNC: 'false' });
const run = (args, env) => spawnSync(process.execPath, ['--require', sentinel, ...args], {
  cwd: process.cwd(), env, encoding: 'utf8', timeout: 5000, windowsHide: true
});

describe('recording fixture production boundaries', () => {
  it('refuses a different API target before any application or database import', () => {
    const result = run([fixture], { ...environment(), ORBIT_API_URL: 'http://127.0.0.1:9' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Use the secret-free isolated recording launcher');
    expect(result.stderr).not.toContain('API data-store/provider imports are blocked');
    expect(result.error).toBeUndefined();
  });

  it('rejects service credential variable names without interpreting their example contents', () => {
    const result = run([fixture], { ...environment(), FIREBASE_SERVICE_ACCOUNT_JSON: 'synthetic-not-a-credential' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Use the secret-free isolated recording launcher');
    expect(result.stderr).not.toContain('API data-store/provider imports are blocked');
    expect(result.error).toBeUndefined();
  });

  it('installs a throwing database/provider sentinel before a production-mode renderer build', () => {
    const script = `
      const path = require('node:path');
      const target = path.resolve('apps/api/src/db/connection.js');
      // Even if this sentinel regresses, the cached inert module prevents a real
      // database module/provider import during this guard characterization.
      const names = [target, 'firebase-admin/app', '@google-cloud/firestore'];
      for (const name of names) {
        try { const filename = require.resolve(name); require.cache[filename] = { id: filename, filename, loaded: true, exports: {} }; } catch {}
      }
      for (const name of names) {
        let blocked = false;
        try { require(name); } catch (error) { blocked = error.message === 'API data-store/provider imports are blocked during an isolated renderer build.'; }
        if (!blocked) throw new Error('Isolated renderer build guard did not run first.');
      }
      if (typeof require('node:path').resolve !== 'function') throw new Error('Standard build modules must remain available.');
    `;
    const result = run(['-e', script], { ...environment(), NODE_ENV: 'production' });
    expect(result.status).toBe(0); expect(result.stderr).toBe(''); expect(result.error).toBeUndefined();
  });
});
