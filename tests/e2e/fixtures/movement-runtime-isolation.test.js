import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { localRuntimeEnvironment } from './localRuntimeEnvironment.mjs';

const environment = () => ({ ...localRuntimeEnvironment(), NODE_ENV: 'test', ORBIT_MOVEMENT_SMOKE_ISOLATED: '1', ORBIT_RECORDING_SMOKE_ISOLATED: '1',
  ORBIT_FIRESTORE_MEMORY: 'true', ORBIT_API_URL: 'http://127.0.0.1:4185', ORBIT_ENABLE_FIREBASE_SYNC: 'false', VITE_ENABLE_FIREBASE_SYNC: 'false' });
describe('movement fixture import boundary', () => {
  it.each([
    { ORBIT_API_URL: 'http://127.0.0.1:9' }, { NODE_ENV: 'production' }, { ORBIT_FIRESTORE_MEMORY: 'false' },
    { FIREBASE_SERVICE_ACCOUNT_JSON: 'synthetic-not-a-credential' }
  ])('rejects an unsafe environment before database/provider imports: %j', override => {
    const result = spawnSync(process.execPath, ['--require', path.resolve('tests/e2e/fixtures/recording-build-api-sentinel.cjs'),
      path.resolve('tests/e2e/fixtures/recording-command-api.mjs')], { cwd: process.cwd(), env: { ...environment(), ...override },
      encoding: 'utf8', timeout: 5000, windowsHide: true });
    expect(result.status).not.toBe(0); expect(result.error).toBeUndefined();
    expect(result.stderr).toContain('Use the secret-free isolated recording launcher');
    expect(result.stderr).not.toContain('API data-store/provider imports are blocked');
  });
});
