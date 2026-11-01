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
- Initial submission/Firebase/release-environment tests: four files and 53 tests passed. The later pinned-CLI parser correction below raises this to 54 passing tests.
- `npm run typecheck`: passed all renderer, root-test, Electron and API checks.
- `npm run player:typecheck`: passed.
- `npm run build`: passed; existing ExcelJS `eval` and bundle-size warnings remain.
- `npm run player:config:verify`: passed.
- `npm run player:expo:check`: failed on nine existing pinned Expo/React Native patch-version mismatches. No dependency manifest or lockfile changed.
- `npm run player:expo:doctor`: 19/20 checks passed; the same patch-version mismatch check failed. No exclusion or validation bypass was added.
- `node tests/e2e/player-shell-smoke.mjs`: passed all 14 checks across light/dark schemes, including wallet geometry at 320/360/390 pixels. Requests were restricted to the isolated local QA server; no live capabilities were called.
- `npm run player:export:ios`: passed Hermes bytecode export, inspectable bundle/source-map export, EAS-style embedded export and both production bundle scans.
- Presentation source-contract test: initially 11/12 passed with the expected changed wallet component digest; after review, only that digest/comment was updated and all 12 passed. Security and behavior assertions remain.
- Initial aggregate `npm run verify`: exit 0, all 13 gates passed. Root/API/player unit discovery passed 255 files and 2,358 tests, with one file/16 existing tests skipped. Separate Player Web tests passed 217 tests; internal sales-map tests passed 85 tests. Existing build warnings remain.
- Final `npm run verify` after the release-tooling correction: exit 0, all 13 gates passed. Unit discovery passed 255 files and 2,359 tests, with the same one file/16 tests skipped. Player Web again passed 217 tests and the sales map 85 tests. Logs are ignored under `out/player-wallet-20261101-final-verify.log`.

## Build and upload

The initial EAS archive inspection stopped at the committed-source guard because the requested edits were still uncommitted. The guard was preserved. A local scoped commit is necessary for the exact-source build; no Git push is required by EAS or authorized here.

The local implementation commit is `ee6ee525214a9d96ef53476b8182962fa4147dd2`. EAS archive inspection then passed. Its 1,087 files match all tracked Git blobs after line-ending normalization, with no missing/different canonical content, dependencies, private-key files, environment files or generated output. An initial filename screen falsely matched the two pilot-key generator source/test files; the corrected credential-file pattern found no sensitive path. Raw worktree/archive byte comparisons exposed Git line-ending differences; canonical blob comparison resolved every difference without source changes.

The authorized production request used repository-pinned EAS with `--platform ios --profile production --non-interactive --freeze-credentials --no-wait --json`. EAS created [build `ba865b2a-3ea2-4db2-b52d-23298d403291`](https://expo.dev/accounts/saussy/projects/tabletalk-player/builds/ba865b2a-3ea2-4db2-b52d-23298d403291), version **1.0.0 (6)**, source `ee6ee52`, Store distribution, physical iPhone target, and bundle `com.caminuslabs.orbit`. Read-only metadata confirms a clean source tree, resolved image `macos-tahoe-26.6-xcode-27.0`, Node 22.16.0, EAS CLI 23.2.0, Expo SDK 58.0.0 and React Native 0.88.0. The build **FINISHED** at `2026-11-01T23:54:55.972Z`.

The finished 17,497,295-byte IPA was downloaded and inspected without execution. Its SHA-256 is `6cc5cb786bd5eeb87c27a1cd0b3d228bdd623dae530c907b62d57cb3f57deb63`. Top-level public metadata confirms the bundle/version/build, physical `iPhoneOS` target, actual Xcode `27.0 / 27A266a` and SDK `iphoneos27.0 / 24A430`. Both the UIKit scene manifest and application scene configuration are present. All six packaged Firebase public SDK fields match the validated local configuration; only public fields are present. Credential filename screening passed across 275 archive entries, and selected metadata CRC checks passed. No signing private key was read. Cryptographic signature trust, physical-device gestures, sign-in and App Attest are not proven by this inspection.

Ignored local evidence is under `out/player-wallet-store-build6/`: `OrbitPlayer-build6-2026-11-01T23-55-34.819Z.ipa` and `inspection-2026-11-01T23-55-34.819Z.json`. The build/source status and archive provenance are separately recorded under `out/player-wallet-20261101-*`. Signed artifact URLs and credentials were not stored or printed.

The request reported Apple HTTP 401 while attempting online provisioning-profile validation. EAS continued using its stored profile/local validation result; no signing credential was changed. This is distinct from the successful Firebase validation.

The first status query exposed a pre-existing guarded-uploader parser bug: pinned `build:view` accepts `--json` and is already noninteractive internally, but the guard passed unsupported `--non-interactive`. A real locked-CLI parser test failed with `Nonexistent flag: --non-interactive`; removing only that flag restores the guard. All 54 focused tests pass after the correction. Subsequent changes affect release tooling, its test and this record only; the native application sources in build 6 are unchanged. The candidate's source identity remains `ee6ee52`.

Group creation and upload remain blocked by the ASC access conditions above. No group or tester was added and no binary was submitted. No Git push, pull request, Firebase deployment, API publication, App Review submission, or tester invitation was performed.

Resume only against this exact build ID/source after normal ASC access is restored and the intended new internal group is created and verified. Keep automatic Expo TestFlight setup disabled. The corrected guarded uploader must run with an exact `ee6ee52` source checkout as its working directory; later release-tooling/documentation commits do not relabel the binary's source. Do not reuse an earlier binary, rebuild unnecessarily, or place credentials in the repository.

Implementation and the subsequent release-tooling correction/verification record are committed locally on `codex/player-ios-sdk58-production`; nothing was pushed. Generated evidence, the IPA, reference frames, dependencies and credentials are not staged or committed.
