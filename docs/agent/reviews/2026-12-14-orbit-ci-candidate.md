# Orbit candidate brief — December 14, 2026

**Source uploaded; CI failed; publication held.** The approved source `4c6da75b26c04ce7be42007172f7052921a8c688` is on `codex/orbit-ci-candidate-20261214-4c6da75`. [CI run #93](https://github.com/sahusgupta/orbit/actions/runs/49263987272), attempt 1, failed; its build job ran 9m55s. Inputs selected version **0.1.85**, standard/stable, `promote=false`, with blank promotion confirmation. The CLI dispatch received HTTP 403; the run was started through GitHub after the owner's browser sign-in.

## Results

| Boundary | Observed result |
| --- | --- |
| Clean installation and security | All four lockfiles installed on Node 22.16.0 / npm 10.9.2. Four production audits: zero findings and zero exceptions. Five Node-only aggregate findings remain visible under artifact-exclusion proof; policy review remains due December 18. Release controls and module-graph checks passed. |
| CI verification | **12/13 gates passed.** Unit tests: 4,578 passed, 2 failed, 16 existing skips. Both failures were in `cashOutDialogOrchestration.test.tsx`: lazy dialog loading at line 91 and subsequent focus restoration at line 109. Web: 416 passed; sales map: 85 passed. TypeScript, Player contract/artwork, Web lint and all three production builds passed. |
| Later CI stages | Separate bundle-budget/public-site/brand checks, migration rehearsal, operational smokes, packaging, packaged startup, checksums, attestation and artifact upload **did not run**. No CI release artifact was produced. |
| Publication | Promotion job **skipped**. No new tag, release or deployment was made. |

## Local repair

The controlled lazy-module gate was released without awaiting the actual module graph inside React's `act`. The first test's failure path can leave the shared cancel dialog mounted, consistent with the next case's stale focus target. The original three focused suites passed locally, **25/25**; the CI failure remains recorded rather than dismissed.

The [test-only repair](../../../src/lib/cashOutDialogOrchestration.test.tsx) awaits the dialog import inside `act` after releasing the gate. Existing loading, retained-input, business-transition and focus assertions and their deadlines remain unchanged. No product code, dependency, API, data shape or authorization behavior changed.

After repair: focused checks **25/25 passed**; full `npm run verify` **13/13 passed**, including **4,580 unit tests passed / 16 existing skips**, Web **416/416**, and sales map **85/85**. This is local evidence, not a successful replacement CI run.

## Next decisions

1. Approve uploading the repaired source and running a new exact-source CI candidate. Only the original `4c6da75` upload was authorized; the replacement remains local. Its release artifacts must be built and stamped for its new SHA.
2. Keep publication held until CI packaging/provenance pass and API readiness is established: hosted Node 22, reviewed index/TTL readiness, approved alert delivery and a synthetic canary. Release compatible API support before desktop adoption; keep new command flags off until installed writers and pending formats are reconciled.
3. Continue the separate native/Web and archive-tooling decisions in the [platform status brief](2026-12-11-orbit-platform-status.md). No native build/submission, provider probe or alert delivery was performed here.

Evidence: [dispatch receipt](../../../out/ci-candidate-2026-12-14/dispatch-receipt.json), [final CI jobs/steps](../../../out/ci-candidate-2026-12-14/run-final.json), [failed CI step](../../../out/ci-candidate-2026-12-14/failed-step.log), [full CI job](../../../out/ci-candidate-2026-12-14/job-full.log), [original focused run](../../../out/ci-candidate-2026-12-14/focused-original-result.json), [repaired focused run](../../../out/ci-candidate-2026-12-14/focused-repaired-result.json), [repaired verifier](../../../out/ci-candidate-2026-12-14/verify-repaired-result.json). These receipts are local ignored output, not source-release assets.
