import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { managementCoreEnvironment, managementCoreAccount, managementCoreKey } from './management-core-api.mjs';
import { createMutationState } from './management-mutation-state.mjs';

describe('management-core canonical fixture contract', () => {
  it('excludes inherited service configuration and process injection from its runtime', () => {
    const environment = managementCoreEnvironment({ PATH: 'runtime-path', ORBIT_API_URL: 'https://example.invalid',
      ORBIT_MACHINE_CREDENTIALS_JSON: 'synthetic-other-account', GOOGLE_APPLICATION_CREDENTIALS: 'synthetic-private-path',
      NODE_OPTIONS: '--require synthetic-injection', VITE_ENABLE_FIREBASE_SYNC: 'true' });
    expect(environment.PATH).toBe('runtime-path');
    expect(environment.ORBIT_API_URL).toBe('http://127.0.0.1:4185');
    expect(environment.ORBIT_FIRESTORE_MEMORY).toBe('true');
    expect(environment.VITE_ENABLE_FIREBASE_SYNC).toBe('false');
    expect(environment.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
    expect(environment.NODE_OPTIONS).toBeUndefined();
    expect(JSON.parse(environment.ORBIT_MACHINE_CREDENTIALS_JSON)).toEqual([{ id: 'synthetic-management-core',
      key: managementCoreKey, accountKey: managementCoreAccount, scopes: ['client:write'] }]);
  });

  it('uses real scoped authentication, exact CAS, idempotency and verifiable canonical checkpoint reads', async () => {
    const child = fork(fileURLToPath(new URL('./management-core-api.mjs', import.meta.url)), [], {
      env: { ...managementCoreEnvironment(), ORBIT_CORE_SMOKE_API_PORT: '0' }, execArgv: [],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true
    });
    let diagnostic = '';
    child.stderr.on('data', chunk => { diagnostic += chunk.toString(); });
    try {
      const ready = await new Promise((resolve, reject) => {
        child.once('message', resolve); child.once('error', reject);
        child.once('exit', code => reject(new Error(`Fixture exited ${code}: ${diagnostic}`)));
      });
      expect(ready).toMatchObject({ mode: 'memory-test' });
      const origin = `http://127.0.0.1:${ready.port}`;
      const headers = { 'content-type': 'application/json', 'x-orbit-api-key': managementCoreKey,
        'x-orbit-management-protocol': 'management-commands-v1' };
      expect((await fetch(`${origin}/state/capabilities`)).status).toBe(401);
      const capabilities = await (await fetch(`${origin}/state/capabilities`, { headers })).json();
      expect(capabilities).toMatchObject({ ok: true, checkpoint: { protocol: 'checkpoint-v1' }, commands: { enabled: false } });
      expect((await fetch(`${origin}/state/another-venue`, { headers })).status).toBe(403);
      const state = createMutationState(managementCoreAccount);
      state.settings.pilotAccess.authorizationCode = managementCoreKey;
      const save = (expectedRevision, mutationId) => fetch(`${origin}/state`, {
        method: 'POST', headers, body: JSON.stringify({ state, expectedRevision, mutationId })
      });
      expect((await fetch(`${origin}/state`, { method: 'POST', headers, body: JSON.stringify({ state }) })).status).toBe(428);
      const first = await save(0, 'synthetic-core-contract');
      expect(first.status).toBe(201);
      expect(await first.json()).toMatchObject({ ok: true, accountKey: managementCoreAccount, revision: 1, duplicate: false });
      const duplicate = await save(0, 'synthetic-core-contract');
      expect(duplicate.status).toBe(200);
      expect(await duplicate.json()).toMatchObject({ ok: true, revision: 1, duplicate: true });
      expect((await save(0, 'synthetic-core-stale')).status).toBe(409);
      const record = await (await fetch(`${origin}/state/${managementCoreAccount}`, { headers })).json();
      expect(record).toMatchObject({ accountKey: managementCoreAccount, revision: 1, state: { profiles: state.profiles } });
      const manifest = await (await fetch(`${origin}/state/checkpoint/${managementCoreAccount}`, { headers })).json();
      expect(manifest).toMatchObject({ ok: true, protocol: 'checkpoint-v1', accountKey: managementCoreAccount, revision: 1 });
      const chunks = [];
      for (let index = 0; index < manifest.chunkCount; index += 1) {
        const chunk = await (await fetch(`${origin}/state/checkpoint/${managementCoreAccount}/1/chunks/${index}`, { headers })).json();
        expect(chunk).toMatchObject({ ok: true, accountKey: managementCoreAccount, revision: 1, index });
        chunks.push(Buffer.from(chunk.data, 'base64'));
      }
      const source = Buffer.concat(chunks);
      expect(source.length).toBe(manifest.sourceBytes);
      expect(createHash('sha256').update(source).digest('hex')).toBe(manifest.sha256);
      expect(JSON.parse(source.toString('utf8'))).toEqual(record.state);
    } finally {
      if (child.exitCode === null) { const closed = once(child, 'exit'); child.kill(); await closed; }
    }
  }, 15_000);
});
