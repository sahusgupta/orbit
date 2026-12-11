# Orbit platform brief — December 11, 2026

**Release status: local candidate under verification; nothing published.** Security remediation is implemented on a candidate that combines the selected management migration with released v0.1.84's reliability and security controls. Production uptime, customer state and installed adoption have not been inspected. The original in-progress checkout is preserved.

## Highest priorities and next directions

| Priority | Current position | Recommended direction |
| --- | --- | --- |
| 1 — controlled release | Production dependency audits are clean. Candidate verification and packaging must finish before approval. API runtime, deployed indexes/TTL, a synthetic canary and the owned alert route still require authorized provider validation. | Review exact source, hashes and local evidence; authorize source upload and the gated API-first candidate process. Keep new command admission flags off pending tenant/version reconciliation. |
| 2 — tooling security | The full development audit retains two High affected entries: Tar and EAS CLI. Tar 8 silently omitted archive contents in real caller tests. | Scope a tested EAS/archive-toolchain update. Retain the known working archive implementation until replacement preserves file contents and existing defenses. |
| 3 — venue growth | Small commands still load/compress/rewrite authoritative whole state; history/query separation is incomplete. | Scope history separation with balance/count/privacy reconciliation and recovery coverage. The command migration alone does not remove this scaling limit. |
| 4 — performance and release operations | Initial JavaScript remains close to the unchanged 190,000-byte gzip budget. Windows artifacts follow the existing unsigned policy. | Preserve measured startup headroom; plan signing and record actual installed adoption after a controlled release. |

## Repairs and dependency optimization

- Downloaded updates retain their install/retry action and preservation status when late background checks or progress events arrive. Polling pauses while installation is pending. Six new cases failed before the repair; updater/UI regression coverage passes afterward.
- Reconciled canonical command adoption with released ownership and revision protections. Acceptance is checked after asynchronous preparation and before adapter revision advancement or journal-hold release. Rejected/stale reads retain pending work; a protected busy mutation no longer reloads over provisional work.
- Fixed checkpoint recovery retaining stale movement observations. Older checkpoints now reject before mutation; accepted normalized checkpoints invalidate raw seat/financial observations and require authoritative review. Three new cases failed before repair; 104 related tests and seven real-hook admission cases pass afterward.
- Fixed initial authenticated browser reads omitting their API key before another operation warmed a cache. Each read now uses its captured account access and rejects a mismatched account before requests or recovery work. Startup, switching, renewal and conflict-reload tests pass. The general management smoke now uses real isolated Express authentication, canonical reads and CAS instead of an obsolete counter mock; its original workflow assertions and deadlines pass unchanged with a clean console.
- Restored the exact default browser-read result shape while retaining revision/probe metadata for explicit deferred callers. Repaired stale extracted-Main and SDK discovery test harnesses without weakening their behavioral assertions.
- Next.js/config are 16.5.1, Electron is 42.11.18, and compatible transitive security patches are locked. Vite, TypeScript and the React Vite plugin are development dependencies. ExcelJS remains a lazy browser dependency with strict artifact-closure proof; it is absent from the Electron Node production dependency tree.
- With separate owner approval, native Player is aligned to Expo 58.1.2 / React Native 0.88.2 and SDK-compatible patches. Independent installation, strict typing, production exports, Doctor 20/20 and Linux native generation pass. No device/Xcode build or Player distribution is claimed.
- Profile import parsing now loads on demand. Captured account/generation checks protect delayed imports and preserve newer drafts. Bundle thresholds are unchanged.

## Verification and limits

All four production dependency scopes report **zero findings and zero package exceptions**. The actual security gate also validates the reviewed bundled artifact: five propagated Node-only Glob findings remain visible with an exact exclusion proven against shipped artifacts. This is separate from the nonzero development-tool audit. The reviewed policy expires December 18, 2026.

Independent locks, module/runtime boundaries, release controls, sensitive paths in the candidate, brand and public-site gates pass. The first combined verifier passed 12/13 gates and exposed twelve unit failures; focused repairs now pass. The first browser/Electron smoke sequence passed recovery, command transport/UI and profile transport/browser paths, then stopped at an Electron live-capability activation failure. Final rerun and artifact evidence will replace this interim result; failed or unexecuted gates are not passes.

The original checkout's three ignored sensitive paths were left untouched. No secrets or customer records were opened. Hosted `/health` was not probed because global middleware can perform cleanup/rate-limit writes. No production Firebase, payment, messaging, identity or license operation was performed.

## Release review

Proposed desktop version: **0.1.85**, subject to immutable-version validation before publication. Candidate checkout: `codex/orbit-security-candidate-20261211`; reviewed release base: `b6cdf3ca8bd27491a6623bafb5be0c7ac4400f33` (v0.1.84). Exact final source and artifact hashes belong in the prepared release manifest.

The [API-first recovery runbook](../../operations/RESILIENT_SYNC_UPGRADE.md) and [release/rollback controls](../../operations/RELEASE_AND_ROLLBACK.md) remain mandatory. Local packaging does not provide a GitHub attestation, hosted build/runtime proof, successful canary or installed adoption. New Firestore/index deployment and command enablement require separately reviewed targets; they are not included by inference in API/desktop publication.

See the [dependency review](2026-12-11-security-release-dependencies.md), [tooling compatibility evidence](2026-12-11-root-tooling-patch-compatibility.md) and [ExcelJS artifact review](2026-12-11-exceljs-runtime-boundary.md). No source has been pushed, tagged, uploaded or deployed by this preparation.
