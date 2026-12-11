# Security release dependency review — December 11, 2026

The owner authorized dependency downloads, security remediation including Next.js, verification and preparation of API/desktop releases, with a separate confirmation before publication. No release publication, production promotion, provider mutation or credential access is authorized by this record.

Preparation is based on released desktop v0.1.84 source `b6cdf3ca8bd27491a6623bafb5be0c7ac4400f33`, reconciled with the selected management migration. This preserves shipped reliability and audit controls that are absent from the older migration branch. The original checkout remains separate; package fixes and the source integration are tracked independently.

## Current evidence

- Next.js and its ESLint configuration are upgraded to 16.5.1; Vitest is 4.1.12 and Tailwind/PostCSS 4.1.18. React versions and the project's Node/npm pins remain unchanged. npm 10.9.2 reproduced the npm 11.9-generated lock with `npm ci`; both Web audit scopes, typecheck, lint, 217 tests and the isolated production build passed.
- The API's compatible transitive patches produced a zero-finding production audit without changing its direct dependency declarations.
- Electron's installed runtime was patched to 42.11.18 within the existing major range. Official binary installation uses a sanitized OS-only environment, without custom mirrors, service credentials or signing values. Final packaged runtime tests remain necessary.
- With the owner's separate approval, Player now pins Expo 58.1.2, React Native 0.88.2 and the native patches required by the live SDK 58 compatibility table. Independent npm 10.9.2 installation, full and production audits, strict TypeScript, release contract, compatibility checks, production exports and Doctor (20/20) pass. Linux native generation also passes from 232 hash-matched source inputs with Node 22.16.0/npm 10.9.2; the unchanged prebuild wrapper uses the locked local template without network requests. This does not establish Xcode/device behavior or authorize Player distribution.
- The [ExcelJS review](2026-12-11-exceljs-runtime-boundary.md) retains strict proof that the reviewed Node-only archive finding is absent from shipped artifacts. This is separate from production package allowlisting.

The original npm 10 resolver encountered internal peer-resolution errors and introduced unintended parent-package links during child installs. The existing independent-lock guard rejected them. Resolution used isolated package-only inputs; all four final trees were installed independently with npm 10.9.2 and the independent-lock gate passes. No force or legacy-peer-dependency workaround was used.

The actual production dependency gate passes: all four scopes report zero findings and zero package exceptions. Its separate artifact proof validates the reviewed ExcelJS browser bundle and the packaged production dependency closure; five propagated Node-only Glob findings remain visible with the exact reviewed disposition. This is an exclusion proven against shipped artifacts, not a claim that Glob was patched.

The full root development-tool audit still reports two High affected entries, Tar and its EAS CLI parent (plus 34 Moderate and one Low). Tar 8.0.2 and 8.1.7 were each rejected after the real prefixed `['.']` archive call silently omitted file content. Working Tar 7 versions remain; archive, crypto and caller characterization passes. See the [tooling compatibility evidence](2026-12-11-root-tooling-patch-compatibility.md). The production audit result must not be described as a clean full development-tool audit.

All four production allowlists remain empty. The review deadline is renewed for seven days, to December 18, 2026, for this candidate review; the mandatory gate must still inspect current reports, validate complete evidence and run actual bundled-artifact proof. No exception is granted for an unreviewed runtime or Critical finding. Full development-tool audit results and remaining incompatible-major remediation must be reported separately rather than mislabeled as fixed.

## Candidate verification

Independent locks, module/runtime boundaries, release controls, sensitive-path, brand and public-site gates pass. The first integrated verifier passed 12/13 gates and exposed 12 unit failures: obsolete SDK Glob tests, two stale extracted-Main harnesses and a changed default browser-read result shape. Focused repairs preserve the original assertions and restore the legacy default return shape while keeping explicit deferred revision metadata. Final complete verification, operational smokes and packaged validation are recorded in the platform brief and release evidence when complete; their earlier partial results do not count as passes.

Record the exact source commit, artifact hashes and proposed immutable version in the prepared release manifest. Hosted API Node-major selection, deployed indexes/TTL, synthetic canary behavior, installed adoption and owned monitoring remain pre-promotion checks. No deployment has been created here.
