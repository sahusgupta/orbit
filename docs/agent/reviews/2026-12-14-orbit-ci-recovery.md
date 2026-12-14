# Orbit release brief — December 14, 2026

**`44f3836` uploaded; CI verification passed, operational smoke failed. Publication remains held.** [CI run #94](https://github.com/sahusgupta/orbit/actions/runs/49269956152), attempt 1, tested exact source `44f38369e21aac011c2ac423b3a033182d71184c` on the dedicated `codex/orbit-ci-candidate-20261214-44f3836` branch. Its build job failed after 16m27s with `promote=false` and blank confirmation.

| Check | Result |
| --- | --- |
| Security and dependencies | Four production audits: **zero findings / zero exceptions**. Five Node-only aggregate findings remain visible under artifact-exclusion proof; review due December 18. All four locked installs and release-control gates passed. |
| Complete CI verifier | **13/13 passed**. Main/API/Player: **4,580 passed / 16 existing skips**; Web: **416 passed**; sales map: **85 passed**. The earlier cash-out test failures are cleared. |
| Budgets and migration | Initial JavaScript: **610,230 raw / 189,178 gzip bytes**, leaving 822 gzip bytes. Public-site, branding and migration rehearsal (**12 tests**) passed. |
| Operational smokes | First **5/17 passed**: resilient sync, command IPC/UI, profile IPC and browser profile UI. The sixth, Electron profile UI, timed out after 30 seconds waiting for **Review**. The remaining 11 never started. |
| Release outputs | Packaging, packaged startup, release checksums, attestation and artifact upload **did not run**. Promotion was **skipped**. No release or deployment was made. |

## Immediate defect and repair

At **901–1120px**, responsive CSS hid the entire sidebar footer, including the only pending-work Review control. Manual sidebar collapse also hid it. The CI fixture retained its queued check-in and retried the same operation after injected 503 responses; there is no evidence of queue loss.

The failure reproduced locally at **1040px** before the fix. The focused CSS repair retains the status dot, truthful wrapping label and Review button in compact rails, while keeping other compact-footer details hidden. Shared Table-view styling and command/API behavior are unchanged.

Local validation after repair:

- Electron recovery smoke **PASS**, including 901/1040/1120/1121px, manual collapse with the narrower 64px rail, and the 900px drawer. Status text stays within the rail; Review opens the actual protected-work dialog.
- Expanded browser recovery smoke **PASS**. Existing restart, exact-operation replay, rejected cancellation, duplicate-prevention and no-snapshot-write assertions and deadlines remain intact.
- Full `npm run verify` **13/13 PASS**: 4,580 unit tests passed / 16 existing skips; Web 416; sales map 85. All three historical stylesheet-cascade hashes remain proven after reversing only the intentional patch.

These are local results for the replacement patch, not a successful replacement CI run.

## Choose the next step

1. **Approve the repaired source upload and another exact-source CI build.** The current authorization covered `44f3836`; the new CSS repair remains local. All remaining operational and packaging gates must still pass before publication.
2. **Complete API readiness before rollout.** An API ZIP for approved source `44f3836` passed 108 source hashes, 17 dynamic imports and isolated version/health/assets/401 checks, with zero outbound attempts. It reused the prior identical, hash-checked dependency closure offline; no fresh install or provider validation was claimed. Hosted Node 22, index/TTL readiness, approved alert delivery and a synthetic canary remain required. Keep new command flags off until writer formats are reconciled.
3. Keep native/Web publication and archive-tooling remediation separate, as described in the [platform brief](2026-12-11-orbit-platform-status.md). No Player submission, Firebase change or live-provider probe occurred here.

Evidence: [CI steps](../../../out/ci-candidate-2026-12-14-44f3836/run-final.json), [CI log](../../../out/ci-candidate-2026-12-14-44f3836/job-full.log), [local before-fix failure](../../../out/ci-candidate-2026-12-14-44f3836/profile-electron-compact-before.log), [repaired Electron smoke](../../../out/ci-candidate-2026-12-14-44f3836/profile-electron-compact-final.log), [browser smoke](../../../out/ci-candidate-2026-12-14-44f3836/profile-browser-repaired.log), [full repaired verifier](../../../out/ci-candidate-2026-12-14-44f3836/verify-compact-repaired-result.json), [cascade proof](../../../out/ci-candidate-2026-12-14-44f3836/compact-css-hash-proof.json), [compact screenshot](../../../out/ci-candidate-2026-12-14-44f3836/compact-pending-directory.png), [API manifest](../../../out/release-candidate-0.1.85/44f38369e21aac011c2ac423b3a033182d71184c/api/api-release-manifest.json). Earlier [CI #93 findings](2026-12-14-orbit-ci-candidate.md) remain recorded. Receipts and generated assets are ignored local evidence, not staged release assets.
