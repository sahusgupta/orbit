# Resilient sync: emergency bridge milestone

Date: November 3, 2026. Branch: `codex/resilient-management-sync`. This is the separately reviewable emergency continuity milestone from the incident handoff. **The overall command redesign and production rollout are not complete.** No production datastore/provider, real venue record, credential file, deployment, release publication or client contact was used for this milestone.

## Scope and behavior

The original renderer and IPC reject normal actions when retained operational data crosses 2,000,000 UTF-8 bytes, before backend chunk storage can help. Characterization reproduced this with actual request envelopes and multibyte retained ledger/profile data. The embedded backend was inspected: its limit applies to analytical reports; it has no management-state authority.

The bridge negotiates `checkpoint-v1`, transfers bounded resumable chunks, retains tenant/revision/idempotency identity, preserves history, and finalizes through the existing atomic Firestore state/receipt/outbox transaction. Identity, checksums, expiry, idle takeover, source/compressed/envelope budgets and bounded cleanup prevent partial authority or unlimited staging. Legacy whole-state requests remain bounded. Legacy server-field/privacy preservation now also runs inside the transaction.

Desktop pending snapshot+identity+revision+transport are durably OS-encrypted before sending; retries and restart retain them. Browser operational pending data uses protected transactional IndexedDB, omits restricted credentials and verifies its original source when rehydrating. Credential changes and legacy credential-derived account identities use online-only transient transfer, with no false durable-queue claim. Pending projections remain provisional. Wrong tenant/operation/revision acknowledgements cannot clear them. Complete canonical polling replaces the old partial merge that could overwrite omitted authoritative fields.

See [protocol, resource budgets, offline matrix and measured evidence](../../architecture/RESILIENT_MANAGEMENT_SYNC.md) and the [server-first upgrade/recovery/rollback runbook](../../operations/RESILIENT_SYNC_UPGRADE.md). New Firestore TTL/index JSON is an undeployed input.

## Verification

- Before implementation: `npx --no-install vitest run src/app/persistence/managementStatePayload.test.ts src/app/persistence/managementPersistence.test.ts src/lib/managementPersistenceDesktop.test.tsx src/lib/managementPersistenceBrowser.test.tsx` — 4 files / 26 tests passed against the original behavior.
- Final repository check: `npm run verify` — all 13 configured gates passed, including all four root TypeScript/check-JS projects, Player/Web checks, unit tests and all builds. Unit discovery reported 265 passed files / 2,464 passed tests, plus the existing emulator-only file / 16 skipped tests. Skipped emulator checks are not recorded as passes.
- `npm run e2e:management:mutations` — passed with a real Electron renderer, trusted IPC, actual API routes and isolated memory datastore. Retained non-telemetry state above 2 MB survived check-in, session time and accounting correction flows, interrupted upload/process restart, authentication failures, conflicts and transient retries without repeated financial effects.
- `npm run e2e:resilient-sync` — passed in persistent Chromium with real IndexedDB/WebCrypto and actual isolated API routes: 3,000 historical ledger rows, 2,676,768-byte checkpoint, largest envelope 349,575 bytes, interrupted chunks, browser-process restart, discarded commit response, original receipt replay and publication failure/retry. Exactly one new business effect; zero legacy full-state POSTs. Timings varied under parallel checks; these are synthetic local results, not production latency guarantees.
- `npm run e2e:management:focus` — passed actual Electron pointer/keyboard flows, clock and poll renders, nested modal focus, seat/time/drop/cash-out fields and focus restoration.
- `npm run check:renderer-bundle` — passed the unchanged 620,000 raw / 190,000 gzip startup budgets after browser recovery was made lazy; measured 611,158 / 188,618 bytes.
- `npm run audit:module-graph` — passed with zero cycles, dependency violations, unresolved imports or unpackaged Electron runtime files.
- `npm run check:release-controls`, `git diff --check` and new-document relative-link validation passed. Generated logs/builds, dependencies, caches and credentials are not part of the change.

Intermediate failures were regressions found and fixed, not baseline exceptions: an old error-message expectation; dependency-layer/cycle violations; oversized startup bundle; legacy cache/queue compatibility; test fixtures that asserted persistence before cold lazy loading settled; and an acknowledgement-order fixture that retained its previous pending account. The fixture updates await the real save boundary, retain every behavioral assertion and add no sleeps or skips. Review also corrected cleanup transaction size, staging takeover, source budgets after server-field preservation, wrong acknowledgements, auth renewal/restart behavior and stale cross-account hydration/confirmation.

## Remaining completion gates

This bridge still materializes/replaces bounded full state and globally conflicts. It permits one unresolved snapshot per tenant and deliberately blocks incompatible work. Changed-revision recovery still has documented repeated decompression/read costs. Production versions, venue sizes, growth correlation, real Firestore/provider performance, deployed TTL, adoption and actual rollout remain unverified.

The next milestone must introduce bounded domain commands, transactional command/projection queues, per-command preconditions/conflict resolution, independent replay, durable ordered change feed/cursor recovery, protocol gates, history/query normalization where needed and recovery/export. Extend the validated command workflow to every mutation path before declaring whole-state saves retired. Do not publish this partial migration as the completed reliability redesign.
