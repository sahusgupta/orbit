# Orbit platform brief — December 16, 2026

**API, Windows desktop 0.1.85 and the download site are rolled out.** Runtime source: `0e8db85fa5b1207d041ba6268e9a7a3f21b67af5`. The owner authorized publication after the earlier candidate review; the operational gaps below remain open.

| Surface | Verified result |
| --- | --- |
| [Production API](https://orbitapp-one.vercel.app/health) | New deployment `dpl_CP8VJzwUk9ovw3dVEZJQ5zYCLX5x`, Node 22.24.0. Six candidate and six public postpromotion checks passed, including exact-source `/version`, legal pages and unauthenticated state rejection. Zero error records during the 309-second observation interval. |
| [Windows release 0.1.85](https://github.com/sahusgupta/orbit/releases/tag/v0.1.85) | Published stable at 11:07:30 UTC. [CI98](https://github.com/sahusgupta/orbit/actions/runs/49778469702) passed full verification, 17 operational smokes, migration rehearsal and packaged startup. All seven published asset digests match the downloaded CI artifact; installer/ZIP provenance matches the exact source, workflow and run. |
| [Download site](https://download-dist-sahoosegs-projects.vercel.app) | Promoted `dpl_HAcfwfu2UgmyAtnSReSHiizCg9Bj` after release availability. All 20 public files match the tested build byte for byte; manifest and installer links point to 0.1.85. The stable updater feed also matches the verified release. |
| Firestore configuration | All 15 required composite indexes and 15 explicit field-index exclusions are ready. The existing extra index is preserved. Automatic expiry remains inactive: billing-disabled HTTP403 blocked all six TTL policies. |

## Repairs and checks

The release carries the management migration and earlier fixes for updater install/retry actions, stale canonical reads, first-read authentication and compact Review/Close controls. The desktop includes Electron 42.11.18. Next.js/config 16.5.1 and Player SDK alignment remain verified preparation for the separate Player Web/native surfaces; neither was published in this rollout.

CI97 stopped on the newly published [semver range-parsing advisory](https://github.com/advisories/GHSA-rfgr-cjwv-66j6), before publication. The focused repair pins patched semver versions across root/API/Player, removes redundant nested dependencies and retains electron-updater 6.8.9. It changes six package manifests/locks; product code, persisted shapes and protocol behavior remain unchanged in that repair.

Local and CI `npm run verify` passed **13/13**: 4,580 main/API/Player tests passed with 16 existing skips; Web 416 and sales map 85 passed. CI also passed 12 migration tests and all 17 smoke commands. Four production dependency scopes report **zero findings and zero package exceptions**. Actual packaged inventory passed: **181 production packages, eight hoists**, no excluded build/archive tooling, 23 first-party source files and exact tested CSS. Initial JavaScript has only **811 gzip bytes** of budget headroom.

The Windows build remains unsigned. Public feed bytes were fetched and compared; installer/ZIP/blockmap availability and lengths passed HEAD checks, with all seven GitHub digests matched independently. No installer was executed locally, and publication does not establish venue installation. Failed CI/helper attempts remain preserved.

## Highest-priority next directions

1. **Monitoring and retention:** configure an owned alert destination and owner diagnostics; verify a positive authenticated hosted canary. These remain unverified/unconfigured. Resolve billing separately before TTL activation; telemetry queries do not enforce physical retention themselves.
2. **Adoption:** operators must choose **Install update and restart**. Confirm pending-work preservation and installed versions. Keep new command flags off until installed writers and pending formats are reconciled.
3. **Dependencies by December 18:** complete the tooling review. Five Node-only Glob findings remain visible under artifact-exclusion proof; the full development audit is not clean. Earlier Tar upgrades failed archive-completeness checks and were rejected. Preserve those checks during remediation and protect the thin renderer budget.
4. **Separate product work:** complete native Xcode/device validation and Player Web/native distribution. Whole-state history/query separation remains a scoped scaling project.

## Evidence and Git state

[API checks](../../../out/orbit-rollout-2026-12-16/api-semver-phase/canonical-six-route-CP8VJz.json), [API observation](../../../out/orbit-rollout-2026-12-16/api-semver-phase/runtime-errors-observation-end.json), [CI summary](../../../out/orbit-rollout-2026-12-16/desktop-semver-fix/final-ci-summary.json), [artifact/source verification](../../../out/orbit-rollout-2026-12-16/desktop-semver-fix/validation-result.json), [provenance](../../../out/orbit-rollout-2026-12-16/desktop-semver-fix/attestation-validation.json), [published assets](../../../out/orbit-rollout-2026-12-16/desktop-semver-fix/published-release-validation.json), [public delivery](../../../out/orbit-rollout-2026-12-16/desktop-semver-fix/public-delivery.json), [download-site verification](../../../out/orbit-rollout-2026-12-16/public-site/canonical-public-static-verification.json), [Firestore observation](../../../out/orbit-rollout-2026-12-16/firestore-final-observation.md).

Release source is pushed to `codex/orbit-ci-candidate-20261216-0e8db85`; this report is a local documentation-only follow-up on `codex/orbit-security-candidate-20261211`. Generated evidence remains ignored. The original migration checkout and `main` were untouched. No customer records or secret values were inspected by rollout tooling; no SMS/email/alert, billing change, security-rule deployment or native-store publication was performed.
