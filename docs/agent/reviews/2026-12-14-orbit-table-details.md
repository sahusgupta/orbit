# Orbit release brief — December 14, 2026

**CI #95 failed an operational smoke; the resulting UI repair passes locally. Publication remains held.** [Run #95](https://github.com/sahusgupta/orbit/actions/runs/49419889004), attempt 1, tested approved source `5809518698bc5ad60076bed895f8474a9464057a` on `codex/orbit-ci-candidate-20261214-5809518`, with `promote=false` and blank confirmation.

| Area | Observed result |
| --- | --- |
| CI verification | **13/13 passed**. Root/API/Player: **4,580 tests passed / 16 existing skips**; Web: **416 passed**; sales map: **85 passed**. Migration rehearsal: **12 passed**. |
| Security and dependencies | Four production audits: **zero findings / zero exceptions**. Five Node-only aggregate findings remain visible under artifact-exclusion proof, with review due **December 18**. Full development-tooling debt is not cleared. |
| CI operational tests | **8/17 passed**, including the previously failing compact pending-work Review workflow. The ninth, recording Electron UI, timed out because the table header intercepted **Close player details**. Eight later commands never started. |
| CI release outputs | Packaging, packaged startup, checksums, attestation and artifact upload **were skipped**. GitHub reports **zero artifacts**; promotion was **skipped**. No deployment or release publication occurred. |

## Immediate repair and local evidence

At **1024×650**, the recording failure reproduced before repair: the visible Close button's center hit the header utility button. The positioned table wrapper trapped player details below the header. Two scoped CSS rules release that stacking context and raise only opened cards above the header; utility drawers and higher-priority dialogs retain their higher layers. API, data, authentication, dependencies and sync protocols are unchanged by this repair.

The strengthened Electron test checks full button visibility and actual pointer targeting at **1024×650/690/720/768**, performs the unforced Close click, confirms closure, and checks that the header is actionable afterward. Movement and focus Electron tests also use the compact 1024×650 viewport. Existing assertions and deadlines remain intact; all four historical stylesheet hashes remain proven.

Fresh isolated local results for the repair:

- Recording Electron workflow **PASS**, including restart, financial-conflict protection and all four pointer checks.
- **9/9 additional commands PASS**: recording browser; movement IPC/browser/Electron; management; mutations; focus; OCR file; public site. These include all eight commands CI never reached.
- Full `npm run verify` **13/13 PASS**, with the same test totals above and the tested source patch unchanged throughout.

These local results do not establish a successful replacement CI build or a packaged release.

## Next directions, in priority order

1. **Approve the replacement source upload and exact-source CI build.** The new repair is local; approval covered source `5809518`. Require the complete CI smoke matrix, packaging, packaged startup and actual artifact/attestation checks before considering publication.
2. **Finish API rollout readiness.** Existing isolated API ZIP evidence belongs to source `44f3836`; backend inputs are unchanged here. Hosted Node 22, index/TTL readiness, approved alert delivery and a synthetic canary remain unverified. Keep new command flags off until writer formats are reconciled. See the [previous release brief](2026-12-14-orbit-ci-recovery.md).
3. **Review remaining dependency/tooling debt by December 18.** CI's initial JavaScript gzip budget has only **823 bytes** of headroom. Native Xcode/device compilation, Player publication and archive-tooling remediation remain separate follow-up decisions in the [platform brief](2026-12-11-orbit-platform-status.md).

Evidence: [CI result](../../../out/ci-candidate-2026-12-14-5809518/run-final.json), [CI log](../../../out/ci-candidate-2026-12-14-5809518/job-full.log), [before-fix reproduction](../../../out/ci-candidate-2026-12-14-5809518/recording-electron-overlap-before.log), [repaired Electron workflow](../../../out/ci-candidate-2026-12-14-5809518/recording-electron-overlap-repaired.log), [nine-command results](../../../out/ci-candidate-2026-12-14-5809518/remaining-smokes-result.json), [full verifier](../../../out/ci-candidate-2026-12-14-5809518/verify-table-details-repaired-result.json), [cascade proof](../../../out/ci-candidate-2026-12-14-5809518/table-details-css-hash-proof.json). Generated evidence is ignored local material, not staged release output.
