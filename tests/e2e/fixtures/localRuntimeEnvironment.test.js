import { describe, expect, it } from 'vitest';
import { localRuntimeEnvironment } from './localRuntimeEnvironment.mjs';

describe('isolated packaged runtime environment', () => {
  it('retains required OS paths while excluding hosted endpoints, credentials and process injection', () => {
    const source = { PATH: 'local-path', SystemRoot: 'local-system', TEMP: 'local-temp', CI: '1',
      ORBIT_API_URL: 'https://example.invalid', ORBIT_CLIENT_API_KEY: 'synthetic-sensitive',
      GOOGLE_APPLICATION_CREDENTIALS: 'synthetic-sensitive-path', SMTP_PASSWORD: 'synthetic-sensitive',
      NODE_OPTIONS: '--require synthetic-injection', ELECTRON_RUN_AS_NODE: '1', VITE_ENABLE_FIREBASE_SYNC: 'true' };
    expect(localRuntimeEnvironment(source)).toEqual({ PATH: 'local-path', SystemRoot: 'local-system', TEMP: 'local-temp', CI: '1' });
    expect(source.ELECTRON_RUN_AS_NODE).toBe('1');
  });
});
