# M4 preparation: pure primitives and shared command runtime

Worktree: ignored `out/player-recording-next`, branch `codex/resilient-sync-player-recording`, Git base `b59a923`. The exact reviewed M2 patch, original M3 backend patch and updated 13-path dispatch patch were applied cleanly in that order. Only the recording characterization/discovery/plan inputs and their hash manifests were copied from the other isolated tree. Existing dependencies were reused, including an explicit API dependency junction; there were no installs, environment/credential copies, commits, pushes, builds, deployments or production access. Root and `profile-command-next` sources were preserved.

`out/player-recording-baseline.json` records three input-patch hashes and 122 baseline source/document hashes with raw snapshots. These artifacts compare against that applied/copied baseline, not against Git HEAD. The copied [recording characterization](../../../src/application/management/playerRecording.next.characterization.test.ts), [discovery](2026-11-04-player-recording-discovery.md) and [command proposal](2026-11-04-player-recording-command-plan.md) remain prerequisites.

## Step 1: pure helpers, existing renderer boundaries

The API-owned shared modules now contain the existing collection policy, exact millisecond time calculation, seating primitives/transition, canonical session lookup, remaining-time selection, time purchase and buy-in record transition. Renderer reporting/operations/seating/session modules delegate through their existing public names/signatures. Precise declarations describe the records and transformed state collections; no runtime TypeScript compiler, secret, datastore call, new authority, broad assertion or ignored diagnostic was added.

Selected function bodies were extracted without altering their calculations, predicate order, clock/ID calls or array order. Existing helper-level Closed/Drop/stale-session behavior remains intact. Historical and unrelated records retain their references. Global hourly-fee policy, positive fractional minutes/amounts, paused-time treatment and legacy relationship/name behavior were not changed. A declaration initially omitted the existing Slow-moving table tag, causing a renderer type cascade; it was corrected to the exact existing union, rather than weakening the types.

The public primitive results preserve unrelated top-level state while describing the collections they update. Runtime object spreads preserve existing unknown record fields. Native Node ESM imports passed without a build or external runtime dependency.

## Step 2: shared receipt/cancel/authority orchestration

`managementCommandRuntime.js` centralizes the two existing command services' original fingerprinted receipt lookup, publication refresh, final privacy-floor read, cancellation barrier, bounded state allocation, four-attempt unrelated CAS retry, source admission and existing state/receipt/feed/outbox transaction call. Arrival and profile services retain their strict parsers, type-specific feature admission, domain transaction callbacks, deliberate error wording and public exports. Arrival's header source-size precheck remains type-specific; profile's current raw/compressed-state checks are unchanged.

The domain callbacks were retained as the original expressions. No new command, feature flag, capability descriptor, endpoint, active-only guard or financial policy was introduced. Existing HTTP dispatch, tenant `client:write`, global receipt namespace/protocol gate and publication v2 behavior remain. Shared cancellation keeps first-result/duplicate semantics and blocks a late in-flight commit.

Profile replay/cancellation no longer performs a redundant second global-receipt fetch after already obtaining the immutable result. Publication is still refreshed, and the privacy header is still read last after its asynchronous lookup; deletion-floor races fail with the same opaque committed-status checkpoint recovery. This internal read reduction does not add a competing authority or discard an original result. Characterization found no observable business/receipt/error behavior difference.

## Executed checks

Before extraction on the exact assembled baseline:

- API: 64 files / 540 tests passed.
- Recording/seating/session/staff/time/collection: 6 files / 47 tests passed.
- Renderer TypeScript, API check-JS including `.mjs`, and the strengthened module graph passed.

After pure extraction, the same 540 API and 47 characterization tests passed, with renderer/API types and graph green. Native ESM imports also passed. Before runtime extraction, eight new actual-service characterization cases passed across both arrival and profile paths: original bounded receipt/fingerprint under lost reply and flag disablement, cancellation racing a save, unrelated CAS preservation, and privacy-floor change during publication lookup. The same cases pass after extraction.

Final combined checks:

- API: 65 files / 548 tests passed.
- Broader recording/table/session/UI plus staff/time/collection: 10 files / 84 tests passed.
- Focused authority/transaction-order/HTTP/runtime suites: 6 files / 50 tests passed.
- Renderer, API and root test TypeScript passed with zero diagnostics.
- Strengthened module graph passed with zero cycles, dependency violations, unresolved imports or unpackaged runtime files.

Exact logs/result JSON are under ignored `out/m4-baseline-*`, `out/m4-pure-*`, `out/m4-runtime-*` and `out/m4-final-*`. Final repository `npm run verify` was not run here because this preparation explicitly excluded builds; the later integrated slice still needs that gate. No release or completed reliability-redesign claim is made.

## Review and next boundary

`out/m4-pure-primitives.patch`/manifest contains only step-one helper/delegation paths. `out/m4-command-runtime.patch`/manifest is incremental for step two and includes its new characterization plus this record. Apply in that order to the documented M2/M3 baseline; do not copy whole files over newer work. Hashes, patch dry-runs and task-local diff/link checks accompany handoff.

The next work can implement three **unregistered**, default-disabled local server prototypes using these primitives/runtime and the accepted canonical preconditions. It must not change the existing two-type capability shape or register/enable financial types yet: M3 Electron readers currently validate exactly those two descriptors. Future capability/type negotiation needs separate coordination. No per-human staff authority claim, new Closed/Drop policy, cents-only rounding or accumulated-total conflict should be added silently. Ordinary authority remains the existing verified tenant scope. The financial commands and the rest of the mutation inventory are still unimplemented.
