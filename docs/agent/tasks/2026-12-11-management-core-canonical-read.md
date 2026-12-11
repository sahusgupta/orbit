# Management canonical browser reads and smoke fixture

The general management smoke fixture returned only `{ accountKey, revision }` for every `/state/*` read, including capabilities, and accepted snapshot writes without revision checks. That response cannot establish the released checkpoint protocol or a canonical recovery frame. The unchanged production workflow consequently stopped at table start with an unconfirmed save.

The [launcher](../../../scripts/run-management-smoke.mjs) now runs the actual Express routes with memory-test storage, scoped synthetic authentication, explicit command rollout disabled, disabled Firebase sync, and an allowlisted runtime environment. Its [Vite configuration](../../../tests/e2e/fixtures/management-core-vite.config.mjs) disables dotenv loading. The [workflow](../../../tests/e2e/management-core-smoke.mjs) seeds its existing synthetic state through an authenticated create-only CAS and retains every original browser interaction, assertion, and deadline. Direct execution requires the isolated launcher.

The real fixture also exposed an initial browser polling failure: the browser persistence adapter had no cached access until a previous save or account load. A first canonical read therefore sent an empty API key. [Incoming sync](../../../src/application/management/sync/useManagementPlayerUpdateSync.ts) now supplies a copy of the current captured pilot access on each poll; Main's conflict reload supplies its captured source access too. The [adapter](../../../src/app/persistence/browserManagementPersistence.ts) rejects an explicitly mismatched account before pending replay or network access and uses the supplied access for that read. Server authentication, snapshot/retry policies, ownership predicates, revision acceptance, and persisted shapes remain unchanged. Credentials are not loaded from browser storage to fill this context.

Validation on December 11, 2026:

- Before repair, two cold-read composition cases failed with an empty request key. The original smoke failure and the subsequent real-API clean-console failure were preserved.
- Eight focused suites passed: 139 tests, covering cold startup, same-account access renewal without remount/save, account switching, stale response rejection, unauthenticated and mismatched-context rejection, canonical holds, adapter revisions, and actual Main conflict reload context. The fixture contract separately verifies authentication, tenant isolation, required CAS, stale revision rejection, duplicate mutation identity, and hash-verified canonical checkpoints.
- Strict renderer and test TypeScript checks passed. `git diff --check` passed.
- A fresh `node scripts/run-management-smoke.mjs` passed at 23:07:59–23:08:42 UTC. The original workflow tail, including assertions and deadlines, was verified unchanged. The run preserved four seated players, table identity, imported/scanned profiles and OCR review/provenance, and a clean browser console.

The release owner coordinates final `npm run verify`, the remaining operational matrix, and release source identification. This record does not claim those later gates or a deployment.
