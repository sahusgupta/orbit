# Wallet-inspired Player membership pass

## Scope

The user requested the Apple Wallet interaction shown in their recording, Firebase configuration validation, a new iOS build, and a new App Store Connect testing group containing that build. Work began on the clean `codex/player-ios-sdk58-production` branch. Only the membership presentation, its shell sizing/scroll integration, tests, and guarded TestFlight targeting are changed. API, authentication, membership data, QR issuance, and sync semantics are preserved.

The recording was reviewed locally. Its selected card moves to the top while the remaining cards gather into a compact bottom stack. Orbit now retains every pass during native spring transitions, provides both an explicit back control and a bottom-stack return target, honors reduced motion, and collapses selection on hardware Back. The expanded deck remains scrollable for large collections. Focusing a card resets the containing scroll view. Black/light neutral surfaces and simpler venue-specific card faces apply to membership screens.

The TestFlight upload guard accepts explicit existing internal group names through repeated `--groups` options and `--no-auto-testflight-setup`. Exact build/source/project/distribution checks remain. This extension neither creates a group nor adds testers. See the [submission worksheet](../../../player-app/APP_STORE_SUBMISSION.md) and [player README](../../../player-app/README.md).

## Firebase and distribution access

Read-only Firebase control-plane checks confirmed that the native iOS app is ACTIVE and registered to the intended project and bundle `com.caminuslabs.orbit`. Local public SDK configuration exactly matches the current Firebase SDK configuration. No private credentials were printed, and no Firestore or Auth customer records were accessed. This verifies configuration and registration, not physical-device App Attest or signed-in operation.

EAS authentication succeeds for the intended project. Existing completed submission metadata identifies App Store Connect app `6816617627`. However, `eas integrations:asc:status --json --non-interactive` reports `not-connected`, and `eas submit:status --platform ios --profile production --json --non-interactive` cannot resolve the bundle through available ASC keys. The documented `--groups` option targets pre-existing groups; it cannot create the requested group. Default Expo setup would create its own group and invite admins, so it was not used.

Windows computer control stopped because its safety mechanism could not determine the browser URL confidently. No further UI automation was attempted. Group creation requires restored permitted App Store Connect access or an accessible existing ASC API key through the normal EAS credential flow. No key was created or extracted.

## Verification

- Before implementation: unchanged membership-pass characterization, 21 tests passed.
- Focused wallet/club/details/QR/layout tests: five files and 88 tests passed.
- Submission/Firebase/release-environment tests: four files and 53 tests passed.
- `npm run typecheck`: passed all renderer, root-test, Electron and API checks.
- `npm run player:typecheck`: passed.
- `npm run build`: passed; existing ExcelJS `eval` and bundle-size warnings remain.
- `npm run player:config:verify`: passed.
- `npm run player:expo:check`: failed on nine existing pinned Expo/React Native patch-version mismatches. No dependency manifest or lockfile changed.
- `npm run player:expo:doctor`: 19/20 checks passed; the same patch-version mismatch check failed. No exclusion or validation bypass was added.
- `node tests/e2e/player-shell-smoke.mjs`: passed all 14 checks across light/dark schemes, including wallet geometry at 320/360/390 pixels. Requests were restricted to the isolated local QA server; no live capabilities were called.
- `npm run player:export:ios`: passed Hermes bytecode export, inspectable bundle/source-map export, EAS-style embedded export and both production bundle scans.
- Presentation source-contract test: initially 11/12 passed with the expected changed wallet component digest; after review, only that digest/comment was updated and all 12 passed. Security and behavior assertions remain.
- Aggregate `npm run verify`: in progress at the time this record was prepared; its final outcome must be recorded before handoff.

## Build and upload

The initial EAS archive inspection stopped at the committed-source guard because the requested edits were still uncommitted. The guard was preserved. A local scoped commit is necessary for the exact-source build; no Git push is required by EAS or authorized here.

New signed build, group creation, and upload are pending verification and the access conditions above. An earlier binary is not evidence for this redesign. No Git push, pull request, Firebase deployment, API publication, App Review submission, or tester invitation is authorized by this task or performed here.
