import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { localRuntimeEnvironment } from './localRuntimeEnvironment.mjs';

export const managementCoreAccount = 'smoke-license';
export const managementCoreKey = 'SMOKE';
export const managementCoreApi = 'http://127.0.0.1:4185';
export const managementCoreEnvironment = (source = process.env) => ({
  ...localRuntimeEnvironment(source), NODE_ENV: 'test', ORBIT_CORE_SMOKE_ISOLATED: '1', ORBIT_FIRESTORE_MEMORY: 'true',
  ORBIT_API_URL: managementCoreApi, ORBIT_ENABLE_FIREBASE_SYNC: 'false', ORBIT_ENABLE_EMBEDDED_BACKEND: 'false',
  ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS: '', VITE_E2E_FIXTURE_MODE: 'true', VITE_ENABLE_FIREBASE_SYNC: 'false',
  VITE_ORBIT_LOCAL_API_URL: managementCoreApi,
  ORBIT_MACHINE_CREDENTIALS_JSON: JSON.stringify([{ id: 'synthetic-management-core', key: managementCoreKey,
    accountKey: managementCoreAccount, scopes: ['client:write'] }])
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.env.ORBIT_CORE_SMOKE_ISOLATED !== '1' || process.env.NODE_ENV !== 'test' || process.env.VERCEL
    || process.env.ORBIT_FIRESTORE_MEMORY !== 'true' || process.env.ORBIT_API_URL !== managementCoreApi
    || process.env.ORBIT_ENABLE_FIREBASE_SYNC !== 'false' || process.env.VITE_ENABLE_FIREBASE_SYNC !== 'false'
    || process.env.ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS !== '') throw new Error('Use the isolated management-core launcher.');
  const require = createRequire(import.meta.url);
  const app = require('../../../apps/api/src/app.js');
  const database = require('../../../apps/api/src/database.js');
  if (database.getDatabaseStatus().mode !== 'memory-test') throw new Error('The management-core fixture requires memory-test storage.');
  const port = process.env.ORBIT_CORE_SMOKE_API_PORT === '0' ? 0 : 4185;
  const server = createServer((request, response) => {
    const pathname = new URL(request.url || '/', managementCoreApi).pathname;
    response.once('finish', () => {
      if (response.statusCode >= 400) console.log(JSON.stringify({ check: 'management-core-http-rejection',
        method: request.method, pathname,
        authenticated: Boolean(request.headers['x-orbit-api-key']), status: response.statusCode }));
    });
    app(request, response);
  });
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a local fixture TCP listener.');
    console.log('Isolated management-core API ready: real authentication, CAS, checkpoint reads; command rollout disabled.');
    process.send?.({ port: address.port, mode: database.getDatabaseStatus().mode });
  });
}
