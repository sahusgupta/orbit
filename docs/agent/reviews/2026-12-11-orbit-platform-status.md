# Orbit platform brief — December 11, 2026

**Prepared locally; nothing published or pushed.** Proposed desktop release: **0.1.85**, source `4c6da75b26c04ce7be42007172f7052921a8c688`. Preserves v0.1.84 controls and the selected management migration. Production uptime, customer data and installed adoption have not been inspected.

## Choose the next direction

| Priority | Decision and required boundary |
| --- | --- |
| **1. Gated API-first desktop release** | Approve exact-source upload and a CI candidate build. Before API promotion, verify hosted **Node 22**, reviewed Firestore index/TTL readiness, approved owned-alert delivery and a synthetic canary. Release compatible API support before desktop adoption. Keep new command flags off until installed writers and pending formats are reconciled. |
| **2. Separate Player/Web publication** | Next.js Web and native Player patches are verified locally. Choose Web deployment and a separately validated native/device candidate next. |
| **3. Repair archive tooling safely** | The development audit retains **two High entries: Tar and EAS CLI**, plus Moderate/Low findings. Tar 8.0.2 and 8.1.7 silently omitted files in caller tests; both were rejected. Scope a compatible fix preserving archive-completeness assertions. |
| **4. Address venue growth** | Commands still load, compress and rewrite whole authoritative state. Scope history/query separation with count, balance, privacy and recovery reconciliation. Small request envelopes do not remove this scaling limit. |

## What was repaired

- **Updater:** downloaded updates retain installation/retry actions and preservation status through late events; background polling pauses while a downloaded update awaits installation.
- **Canonical recovery:** revision/ownership fences protect pending work and writer revisions from stale reads. Accepted checkpoints invalidate stale seat/financial observations and require authoritative review.
- **Initial browser authentication:** reads carry captured account access without depending on a warm cache; mismatched accounts reject before requests. The management smoke uses real isolated authentication and CAS. Existing workflow assertions and deadlines remain intact.
- **Dependencies:** Electron is 42.11.18; Next.js/config are 16.5.1; compatible transitive fixes are locked. Build tools are development dependencies; workbook/profile loading is lazy. Player aligns with Expo 58.1.2 / React Native 0.88.2. Independent installation, production exports, **Doctor 20/20** and Linux native generation pass; Xcode/device behavior remains unverified.

## Evidence and remaining holds

Four production dependency audits report **zero findings and zero package exceptions**. Five reviewed Node-only Glob findings remain visible under strict artifact-exclusion proof. Review expires **December 18**.

The exact API ZIP passes independent installation, **108 source hashes**, all **17 dynamic helpers**, exact-SHA `/version`, health/legal assets and unauthenticated-state rejection. Dependencies resolve locally with **zero outbound attempts**; the server stopped. [API manifest, receipts and checksums](../../../out/release-candidate-0.1.85/4c6da75b26c04ce7be42007172f7052921a8c688/api/api-release-manifest.json).

- Full verification: **PASS, 13/13**. Main/API/Player unit tests: **4,580 passed**, with 16 existing skips; Web: **416 passed**; sales map: **85 passed**.
- Final operational matrix: **PASS, 18/18**, including browser/Electron recovery, financial effects, focus, local OCR, public site and Player Web.
- Packaging and packaged-runtime validation: **PASS**. Windows installer/ZIP, update-feed hashes, all 23 runtime source files and 181 production packages verified; actual ASAR UI/bridge and isolated startup pass. [Desktop metadata](../../../release/release-metadata.json), [checksums](../../../release/SHA256SUMS.txt).

Packaged startup uses isolated loopback services with updates disabled. Production file-URL startup and live updater/feed behavior remain untested; the local file-URL OCR harness passes separately.

The first integrated candidate verifier passed 12/13 gates and exposed twelve unit failures. Focused corrections retained the assertions; failed runs remain in the evidence. One initial Electron capability-activation check timed out at 25 seconds; later unchanged strict runs passed. Retain capability-refresh timing as an observation risk. Shipped initial JavaScript is **189,178 / 190,000 gzip bytes**, leaving 822 bytes of headroom. Windows artifacts remain unsigned; record actual adoption after canary.

The [release manifest](../../../out/release-candidate-0.1.85/4c6da75b26c04ce7be42007172f7052921a8c688/release-review.json) records exact files, hashes and holds. CI provenance, provider runtime/index/TTL proof, approved alert delivery and canary observation remain required before promotion. Live probes can trigger cleanup/rate-limit writes and were not performed. Follow the [API-first runbook](../../operations/RESILIENT_SYNC_UPGRADE.md), [release/rollback controls](../../operations/RELEASE_AND_ROLLBACK.md), [dependency review](2026-12-11-security-release-dependencies.md) and [Tar compatibility evidence](2026-12-11-root-tooling-patch-compatibility.md).

Candidate branch: **codex/orbit-security-candidate-20261211**. Artifacts identify tested source **4c6da75b…**; this report is a documentation-only follow-up. Original **codex/resilient-management-sync** remains preserved with 77 changed tracked files, 235 untracked files and nothing staged. Its ignored .pilot-license-private-key.pem, firebase-debug.log and firestore-debug.log were untouched. No source was pushed, tagged, uploaded or deployed.
