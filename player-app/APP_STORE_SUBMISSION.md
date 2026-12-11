# Orbit Player — App Store submission package

Package version: 1.0.0

Bundle identifier: `com.caminuslabs.orbit` (iOS); Android remains `com.orbit.player`.

Operator represented in repository-controlled material: Caminus Labs, LLC

Candidate state: [PR #27](https://github.com/sahusgupta/orbit/pull/27) squash-merged at `8d086bfd689b7f0af1037468c0764d16b32d77bc` on `2026-09-07T00:37:51Z`, after explicit user approval and all PR checks passed. Reviewed head `113823ca1f7bad430bbb5943559533139126b654` has the identical source tree. This follows [PR #26](https://github.com/sahusgupta/orbit/pull/26), merged at `9458a6a50567c879b537631b9b25fb76e89b4133`. All 13 local checks, general PR CI, GitGuardian, and native QA passed. Native QA includes both iPhone sizes and accessibility-large, with 15 verified screenshots; its first attempt's pre-install boot failure remains documented. [Actual-merge CI 34070422400](https://github.com/sahusgupta/orbit/actions/runs/34070422400) and the fresh standalone Web build passed. The first API attempt was deleted after restoring an unexpected secondary-alias assignment. The separately approved final merged candidate `dpl_3ChFg6JQ9e3DjfGpwT2vMe9iskcZ` is retained and build-verified, with all live aliases preserved in the final checks. Runtime verification, signed device build, TestFlight upload, and App Review submission remain incomplete. See [release execution](../docs/agent/tasks/player-release-execution.md), the [release manifest](./submission/2026-09-06/release-manifest.json), and the [scoped production proposal](../docs/agent/tasks/player-production-mutation-proposal.md).

The separately approved credential diagnostic completed its intended install-time stop and was deleted without alias changes. Current managed credential identity is resolved in the release manifest. The later retained API candidate is a separate completed operation; no signed iOS artifact exists.

This file is the machine-checkable source of truth for the conservative first iOS submission. Items marked `EXTERNAL GATE` require human, provider, signed-build, or App Store Connect evidence and must not be converted to “complete” without that evidence.

## Listing metadata

App name: Orbit Player

Subtitle: Poker venue companion

Primary category recommendation: Lifestyle

Secondary category recommendation: Entertainment

Keywords: `poker,venues,waitlist,membership,tournaments,check-in,games,clubs`

Support URL: https://orbitapp-one.vercel.app/support

Privacy Policy URL: https://orbitapp-one.vercel.app/privacy

Terms of Use URL: https://orbitapp-one.vercel.app/terms

Marketing URL: leave blank unless a separately reviewed public product page is approved

Promotional text: Find venue-published games, manage memberships and waitlist requests, register for free events, and express interest in paid events with Orbit Player.

Copyright draft: `2026 Caminus Labs, LLC`. The Account Holder must confirm the rights-holder identity and first acquisition year before entering this field; the draft uses the intended owner and release year, not independently verified ownership evidence.

Promotional text is within Apple's 170-character limit. The copyright field follows Apple's year-and-owner format: [Platform version information](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information).

Final description:

> Orbit Player is an operational companion for participating poker venues. Browse factual venue-published games and tournaments, request a place on a venue waitlist, submit a membership request, register for free events, and express nonbinding interest in paid events.
>
> Signed-in players can review current venue-reported activity, present a short-lived check-in QR when eligible, manage their profile, and start account deletion in the app. A just-in-time camera flow can read selected PDF417 identity fields after preview and confirmation; Orbit does not save or upload the ID image or raw barcode.
>
> Orbit does not take wagers, deposits, gaming stakes, entry fees, or prize funds. Free-event registration adds a player to the venue's entrant list without payment. Paid-event interest is not registration or a seat reservation. Venue staff controls check-in, seating and participation.

The name and subtitle comply with Apple’s current 30-character limits. Reconfirm both in App Store Connect before submission: [App information reference](https://developer.apple.com/help/app-store-connect/reference/app-information/app-information/).

## App Review notes

Orbit is a venue discovery and operational companion. It does not accept wagers, stakes, deposits, entry fees, or prize funds. It does not extend gambling credit or settle prizes.

**Register for free** adds the authenticated, age-eligible player to the venue's existing entrant list only when the open event requires no entry, rebuy or add-on payment. It creates no debt, payment or ledger entry. Registration changes and physical seating remain staff-managed. Paid events offer nonbinding **Express interest**; interest does not register the player, reserve a seat, or establish prize eligibility.

No private-game listings, Premium subscription, or venue checkout exist in this build. There is no player-hosted game feed, purchase screen, in-app purchase, or general push-notification feature. The iOS v1 sign-in screen uses email/password; phone-passcode delivery is unavailable in this release.

The camera is requested only when the reviewer starts PDF417 scanning. The app previews selected fields before submission and does not retain or upload an image, the raw barcode, or a document number. Foreground device location is requested only when the reviewer chooses **Use my device location**; declining it leaves manual search points available. The app does not request microphone, Photos, Contacts, background location, motion, or tracking permission.

Some review flows require seeded, nonproduction venue data and server configuration. Use only the review account and environment recorded in App Store Connect; credentials do not belong in this repository. See the reviewer flow and external gates below.

Apple’s review criteria remain authoritative: [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/).

## Reviewer flow

Review-data prerequisite (`EXTERNAL GATE — release operator`): create a nonproduction reviewer account whose immutable authentication UID is linked to sanitized review data. Record credentials only in App Store Connect. The review venue must publish at least one game, one membership option if membership is to be exercised, an open free event without paid rebuys/add-ons, a paid event with an open interest window, and an active reviewer membership for QR exercise. Do not use real player data or fabricate production state.

1. Launch Orbit Player and verify **Create account**, **Try sample account**, and **Sign in** are offered. During account setup choose the adult-eligibility response; an under-18 response must stop account creation. Complete email verification before the profile is connected.
2. Sign in with the App Store Connect review account using email/password. The candidate does not offer phone authentication; do not require a personal phone or SMS delivery for review.
3. Open Games and Clubs. Verify venue name, address, game state, seat/waitlist values, membership options, and map pins appear only when the venue actually published those values. A venue pin requires a valid published coordinate. Distance requires a valid local search point and published venue coordinate. In Search location, decline device permission and choose a manual point; clear it and verify distance is unavailable. An accepted device fix expires after 15 minutes and does not enable background updates.
4. Select a published game and send a waitlist/seat request. Verify the app reports the authoritative response or a visible error; it must not claim an offline retry was saved.
5. Select the seeded membership option and submit a request. The app does not collect payment.
6. Open Events and the free event's **Request** section. Choose **Register for free**, verify registration appears, retry to confirm no duplicate entrant, and refresh to confirm the venue's own record is shown. Confirm paid-event actions remain **Express interest**, with the nonbinding disclosure and no registration or payment.
7. In Clubs, tap the active membership card to isolate it, then tap it again to open the club pass and request a check-in QR. Verify its expiration is visible. Redemption requires the separately authenticated venue-scanner flow and the provisioned server signing secret.
8. Start PDF417 scanning, review the permission explanation, scan only an approved review credential or test barcode, inspect the preview, and cancel or confirm. Never enter a real reviewer’s identity document without their informed choice.
9. Open Profile/Settings. Exercise local-data deletion when signed out/local-only, or initiate authenticated account deletion with the review account. Recent authentication may be required to initiate the request. After the server accepts it, cleanup and finalization are server-resumable without user reauthentication; any pending or failed finalization state must be reported honestly rather than as complete.

Unavailable data must render an explicit empty, loading, error, offline, or unavailable state. It must not generate fallback facts.

## App Privacy worksheet

This worksheet describes repository behavior; the App Store Connect Account Holder or Admin must validate the signed candidate and submit the answers. Apple defines “collect” as transmitting data off-device for longer than needed to service the request in real time: [App privacy details](https://developer.apple.com/app-store/app-privacy-details/).

| Apple data category | Data in Orbit | Collected off device | Linked to identity | Tracking | Purpose / condition |
| --- | --- | --- | --- | --- | --- |
| Contact Info — Name | Account name; confirmed PDF417 full name | Yes for signed-in profiles and submitted identity fields | Yes | No | Authentication support, profile, venue-request functionality, fraud/security |
| Contact Info — Email Address | Email stored in a local profile or authenticated account | Only when the user signs in, saves it to a cloud account, or directs an applicable venue request; a local-only value that stays on device is not collected | Yes when transmitted | No | Authentication, account support, security, and venue-request functionality when Firebase verifies the claim |
| Contact Info — Phone Number | Optional phone stored in a local profile or authenticated account | When saved to a cloud account or transmitted in an applicable authenticated flow; iOS v1 does not initiate SMS delivery | Yes when transmitted | No | Account functionality and security |
| Contact Info — Physical Address | Confirmed PDF417 address | When the signed-in user previews and submits it | Yes | No | Venue-request identity context |
| Location — Coarse Location | Optional home-area text | When saved by a signed-in user | Yes | No | App functionality and product personalization; search coordinates remain local and are not sent to Orbit servers |
| Identifiers — User ID | Firebase UID, player ID, venue-scoped request and mutation IDs | Yes | Yes | No | Authentication, tenant isolation, idempotency, security |
| User Content — Other User Content | Saved game/stakes/favorite/availability preferences and user-entered availability text | When a signed-in user saves or sends the applicable fields | Yes | No | App functionality and product personalization |
| User Content — Customer Support | Content the user sends after opening the hosted support route | `EXTERNAL GATE — confirm actual support-provider intake and retention`; native has no support-content form/API | Determine from actual intake | No | Support/App functionality if collected |
| Purchases — Purchase History | Selected membership option ID/name/price/duration, request/status, and later venue-recorded payment/history | Yes when membership flows are used; Apple includes purchase tendencies | Yes | No | Membership functionality; no checkout or payment credential is collected by iOS v1 |
| Usage Data — Product Interaction | Membership, waitlist, seat/check-in, free-event registration, tournament-interest, favorite/preference activity, and timestamps | Yes when authenticated actions are used | Yes | No | App functionality, integrity, security, and product personalization |
| Diagnostics — Crash Data / Performance Data | SDK or service diagnostics, if enabled in the signed candidate | `EXTERNAL GATE — inspect archive and provider settings` | Determine from signed candidate | No | App functionality and diagnostics only if actually present |
| Other Data | Confirmed date of birth, adult/provisional age state, pseudonymous completed deletion-job state, security/audit metadata; a raw Firebase Auth UID may appear transiently in a `finalizing` job while Auth removal needs replay and remains in the document path of a server-only anti-resurrection tombstone after completion; a separate deletion marker is pseudonymous | Yes when the applicable authenticated flow is used | Yes | No | Eligibility, security, deletion integrity, legal compliance |

The app-owned privacy manifest declares Name, Email Address, Phone Number, Physical Address, Coarse Location, Other User Content, User ID, Purchase History, Product Interaction, and Other Data Types with the linking, tracking, and purpose mapping above. Local-only profile data that never leaves the device is not marked as collected. The app does not save or upload the ID image, raw PDF417 barcode, or document number. It does not sell data, use data for behavioral advertising, or track people across other companies’ apps or websites.

`PaymentInfo` remains an explicit external classification gate. Orbit receives no card, bank, payment credential, or user-selected instrument; the native request sends only the server-forced constant `in-person`, which the repository classifies as a request channel while Purchase History covers the selected plan/price/status. Before submission, the privacy owner must record that interpretation against Apple’s broad “form of payment” example or add linked, non-tracking Payment Info for App Functionality. Do not describe Orbit as receiving card or bank data either way.

### Venue-directed payload inventory

| Operation | Exact off-device fields and conditions |
| --- | --- |
| Membership request | Authenticated Firebase UID and display name; Firebase-verified email when the token provides one or Firebase-verified phone for phone authentication; selected venue; opaque request ID; selected published option ID/name, duration, displayed price label, optional venue-published plan classification, in-person payment method, and request/status timestamps; bounded optional home-area text, search-radius preference, preferred games/stakes, favorite venues, and typical availability. |
| Waitlist or seat request | Authenticated identity fields under the same verified-claim rules; selected venue/game and optional table; join/cancel action; arrived/confirmed/interested attendance choice; optional expected-arrival time; optional availability start/end; typical-availability note when present; opaque request ID and request/status timestamps. |
| Tournament interest | Authenticated Firebase UID; selected venue and tournament; express/withdraw action; interested/withdrawn status; created, updated, and conditional withdrawn timestamps; opaque idempotency ID. No registration, seat, payment, or prize record is created. |
| Free-event registration | Authenticated Firebase UID or linked venue profile; trusted name and verified contacts; selected venue/event; opaque entry identifier; registration status/time. The existing venue entrant record has zero buy-in, rebuys and add-ons. Only the signed-in player's registration is returned privately; public discovery contains no entrant identities. Account deletion uses the existing entrant cleanup. No payment, debt or ledger entry is created. |
| Membership QR | Issue sends authenticated Firebase UID, selected venue, and opaque mutation ID. The short-lived QR token contains no personal information. After authenticated redemption, venue staff receive the linked display name and check-in status; Orbit records the token ID, purpose, issue/expiration times, and redemption state. |
| Confirmed PDF417 fields | Full name, date of birth, address, capture method/time, and provisional or staff-review status enter venue-authoritative state only after the user previews and confirms them. No image, raw barcode, or document number is sent or stored by this path. |

Client-supplied contact claims do not override Firebase identity: a phone-authenticated request discards a client-supplied email, and a venue-authoritative email is present only when the Firebase token provides the verified claim.

Conditional recipients are Google Firebase/Google Cloud; Vercel; Twilio only for separately configured legacy/hosted phone flows (iOS v1 does not initiate phone OTP); Stripe Identity only when the separately configured hosted Player Web compatibility flow is deliberately started; Apple Maps or Google Maps when the user opens Maps, the manual map picker, or Directions; Expo/Apple for build and distribution; the venue selected by the user; and support/email providers. A map provider may receive the displayed region, validated venue-published coordinates, selected manual markers, and ordinary network/device request metadata while a map is open; Directions opens or sends the factual venue address. Explicit foreground device fixes expire after 15 minutes and are removed from secure storage when the app processes expiry or next restores local data. They are not used to center the map picker. Manual points stay until cleared or local account data is deleted. Search points are not sent to Orbit servers, profiles, Match operations, or analytics; background location is disabled. RevenueCat and Stripe payment/checkout client SDKs are absent from the iOS binary. The hosted Stripe Identity flow is separate from the iOS v1 on-device PDF417 preview; Stripe may process an identity document and verification data under its own privacy terms, while Orbit receives bounded verification results and provider-session metadata.

Privacy-manifest audit: [`PRIVACY_MANIFEST_AUDIT.md`](./PRIVACY_MANIFEST_AUDIT.md) records every app-owned collected-data declaration, inspected dependency manifest, and required-reason code. The installed `react-native-maps` manifest declares unlinked precise location for app functionality. Optional foreground search fixes are processed locally; this does not settle the map SDK's own data declarations. The exact new signed archive’s aggregated privacy report must be inspected before questionnaire submission; earlier camera-only binaries do not validate this location change. Unresolved aggregation is a blocking gate, not permission to omit a disclosure. See Apple’s [data-collection technote](https://developer.apple.com/documentation/technotes/tn3184-adding-data-collection-details-to-your-privacy-manifest), [privacy manifest](https://developer.apple.com/documentation/bundleresources/adding-a-privacy-manifest-to-your-app-or-third-party-sdk), and [required-reason API](https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api) guidance and Expo’s [privacy manifest guide](https://docs.expo.dev/guides/apple-privacy/).

App Check privacy addendum: the native candidate uses Apple App Attest through Firebase, while Player Web uses reCAPTCHA Enterprise when configured. Apple/Google process app/device attestation material and short-lived tokens for security; protected services receive the token with requests. The API does not store tokens in application records or logs. SDKs cache tokens on device, and Player Web uses a temporary route-guard cookie removed on sign-out. No Analytics, Crashlytics, or advertising SDK was added. Include this processing and the resolved native SDK manifests in the final App Privacy approval; see [App Check architecture](../docs/architecture/PLAYER_APP_CHECK.md) and the [manifest audit](./PRIVACY_MANIFEST_AUDIT.md).

## Age-rating worksheet

Repository recommendation: make the product available only to adults (18+) because onboarding requires an adult declaration and the app concerns real-world poker venues. App Store Connect computes the displayed rating from the questionnaire; the Account Holder must answer based on the final binary and territory advice using Apple’s current [age-rating workflow](https://developer.apple.com/help/app-store-connect/manage-app-information/set-an-app-age-rating/).

| Questionnaire topic | Repository evidence | Proposed answer / gate |
| --- | --- | --- |
| Real-money gambling transactions | No wager, stake, deposit, entry-fee, credit, prize-fund, or payout handling | None in app; legal reviewer must confirm classification |
| Simulated gambling | No poker gameplay or simulated betting | None |
| Contests | No contest entry or prize administration | None |
| User-generated content | Player-hosted/private games and social posting are absent | None |
| Messaging/chat | No general player-to-player or game-update messaging | None |
| Advertising | No advertising SDK or ad inventory | None |
| Unrestricted web access | Only reviewed legal/support links and platform actions | None; reconfirm resolved links in signed build |
| Mature themes | Venue-published information concerns poker | `EXTERNAL GATE — legal/App Store owner selects the truthful frequency and resulting rating` |

Do not lower the product’s adult onboarding rule merely because App Store Connect computes a lower rating.

## Territory and legal review

No territory is preapproved in this repository. Before enabling a storefront, legal counsel must determine whether venue discovery, published buy-in/prize information, waitlist/membership requests, tournament interest, QR check-in, and identity handling are lawful there and whether any license, geofencing, disclaimer, or venue contract is required.

Checklist (`EXTERNAL GATE — legal counsel and Account Holder`):

- Record approved storefront countries/regions and the dated legal rationale.
- Verify Caminus Labs, LLC’s seller/account relationship; do not claim a gambling license, payment-processor status, DBA, or governmental permission without evidence.
- Confirm each participating venue’s authority to publish its facts and receive player requests.
- Confirm the privacy policy, deletion treatment, identity-field disclosure, retention disposition, and support contact for each approved territory.
- Confirm tournament-interest wording cannot be treated as entry, registration, wagering, or prize eligibility.
- Record any territory-specific age, identity, accessibility, consumer-protection, or poker/gambling restriction.

## Encryption and export compliance

The Expo configuration declares `ITSAppUsesNonExemptEncryption` as `false`. Repository code uses standard platform/network encryption for HTTPS, Firebase authentication, and secure storage and does not implement proprietary cryptography. The release operator must inspect the generated Info.plist and signed archive, then answer App Store Connect’s export-compliance questions truthfully under Apple’s current [export compliance guidance](https://developer.apple.com/help/app-store-connect/manage-app-information/overview-of-export-compliance).

Gate: `EXTERNAL GATE — Account Holder/export reviewer` must record the final questionnaire answer and any required documentation. This repository does not assert a legal classification.

## Screenshot capture matrix

No mockup is acceptable as submission evidence. Capture the real signed/release candidate with sanitized, review-safe seeded data. Apple currently accepts 6.9-inch iPhone portrait screenshots at 1260×2736, 1290×2796, or 1320×2868 pixels, requires 1–10 screenshots, and does not accept alpha: [Screenshot specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/).

Primary capture target: 6.9-inch iPhone, portrait, 1320×2868 PNG or JPEG.

Optional localization/size targets: only those App Store Connect requires after the primary set is uploaded.
Current evidence status: `EXTERNAL GATE — no simulator/device captures are claimed`.

| Order | Real app state | Required evidence | Safety check |
| --- | --- | --- | --- |
| 1 | Signed-in Games discovery | Venue-published game cards, factual venue pins, and distance only with a valid local origin | No invented venue, coordinate, mileage, seat, or status; clear or expire the origin to verify unavailable distance |
| 2 | Game detail / waitlist request | Operational request and venue attribution | No wager/payment or notification promise |
| 3 | Clubs / membership request | A real seeded option or explicit unavailable state | No invented pass/product or checkout |
| 4 | Tournament detail | Free-event **Register for free** and paid-event **Express interest** with its nonbinding disclosure | No payment; venue controls seating and participation |
| 5 | My Orbit | Venue-reported memberships, requests, and interests | Sanitized names and identifiers |
| 6 | Check-in QR | Short-lived token and visible expiry | Token from isolated review backend; never publish a redeemable production token |
| 7 | PDF417 preview | Selected fields and confirmation step | Approved synthetic/test credential; no raw barcode/image/document number |
| 8 | Profile/Settings deletion | Local and authenticated deletion entry points | No credentials or real personal data |

## Permission inventory

| Protected capability | Requested by reviewed config | Purpose text / status |
| --- | --- | --- |
| Camera | Yes, just in time | “Allow Orbit Player to scan the PDF417 barcode on your government ID. Orbit does not save a photo.” |
| Microphone | No | Expo Camera plugin sets `microphonePermission: false`; Android audio recording is disabled |
| Photos | No | No purpose string or reviewed feature |
| Contacts | No | No purpose string or reviewed feature |
| Device location/GPS | Optional foreground only | Only **Use my device location** requests permission and a single fix. Search coordinates stay in secure local storage; device fixes expire after 15 minutes, manual points remain until cleared or local account data is deleted. Denial leaves manual point selection available. Background and motion permissions are disabled. Maps and the manual picker may send viewed regions, venue coordinates, manual markers, and request metadata to the provider; Directions opens the venue address. Search points are not sent to Orbit servers or Match analytics |
| Tracking/ATT | No | `NSPrivacyTracking` is false, the generated tracking-domain array is empty, and there is no tracking purpose string |
| Push notifications | No | No push entitlement or v1 feature |

The generated iOS project must pass `npm run player:prebuild:ios`; the signed archive must independently confirm entitlements and aggregated privacy manifests. Expo Camera defaults can add microphone/audio access unless disabled, so the release pins explicit false settings per the [Expo Camera SDK 54 documentation](https://docs.expo.dev/versions/v54.0.0/sdk/camera/).

## TestFlight acceptance

Repository and CI gates before any cloud build:

- [x] Exact Node 22.16.0/npm 10.9.2 clean installs for root, API, Player, and Player Web.
- [x] TypeScript, root/API/Player/Player Web tests, and relevant rendered regression tests pass.
- [x] Firestore Emulator allow/deny tests pass against `demo-orbit-release-ci`.
- [x] Production config, Expo compatibility/Doctor, iOS export, permission/privacy checks, artwork checks, and JavaScript bundle scan pass.
- [x] Disposable managed iOS prebuild and generated-native scan pass in an isolated Linux environment.
- [x] The same disposable prebuild and scan pass on exact pushed SHA `113823ca1f7bad430bbb5943559533139126b654` in Ubuntu pull-request CI.
- [x] Pull-request CI is green on exact reviewed PR #27 head `113823ca1f7bad430bbb5943559533139126b654`, including all three native flows.
- [ ] Legal, privacy, age-rating, territory, Maps/provider, App Check/rules deployment, signing, and review-data gates have evidence.

Signed candidate (`EXTERNAL GATE — release operator/Apple`): after the checklist above passes, use the EAS production profile or the [local Mac/Xcode workflow](./LOCAL_IOS_BUILD.md), which applies the same authored production environment. Apple has required App Store Connect uploads to be built with Xcode 26 or later and an iOS 26 SDK since April 28, 2026. The current Expo SDK 58 source requires Xcode 26.4 or newer and includes the UIKit scene lifecycle required by iOS 27; production and its inherited test profiles pin Expo's stable image `macos-tahoe-26.6-xcode-27.0`, documented as Xcode 27.0 (`27A266a`). Record the source SHA, marketing version, build number, bundle identifier, signing team, build status, Xcode version/build, iOS SDK version, and archive privacy report. EAS candidates also record the build ID/URL and resolved image; local candidates record the archive path/hash and explicitly selected build number because EAS remote auto-increment does not apply. Stop if the candidate log/archive does not meet either the SDK compatibility requirement or Apple's then-current upload minimum. Earlier SDK 57 and Xcode 26 compiler evidence remains historical and does not validate this candidate. See Apple's [Upcoming Requirements](https://developer.apple.com/news/upcoming-requirements/), [SDK 58 requirements](https://docs.expo.dev/versions/v58.0.0/), [SDK 58 release notes](https://expo.dev/changelog/sdk-58), and [build server infrastructure](https://docs.expo.dev/build-reference/infrastructure/).

TestFlight device acceptance (`EXTERNAL GATE — release operator/tester`): install that exact build on a physical supported iPhone; exercise onboarding, sign-in, empty/error/offline recovery, discovery, waitlist/membership, tournament interest, QR issue/redeem/expiry/replay rejection, PDF417 denial/recovery/preview, and both deletion modes. Record device/OS, result, defect links, and tester sign-off. TestFlight overview: [Apple TestFlight](https://developer.apple.com/testflight/).

For an EAS-built candidate, upload only the reviewed build ID:

```text
npm run submit:testflight --prefix player-app -- --build-id <EAS_BUILD_ID> --source-sha <40_CHAR_PUSHED_SHA> --confirm UPLOAD_EXACT_TESTFLIGHT_BUILD
```

The guard invokes the repository-pinned EAS CLI, queries the selected build, and verifies its exact ID, source SHA, EAS project identity (project ID, owner, and slug), iOS platform, finished status, production profile, Store distribution, physical-device target, bundle identifier, marketing version, and positive build number before invoking `eas submit --id`. It never uses an ambient `eas` executable or `--latest`. Expo documents build-ID submission in [EAS Submit for iOS](https://docs.expo.dev/submit/ios/) and [EAS CLI](https://docs.expo.dev/eas/cli/).

For a locally built candidate, use the [Xcode Organizer or Transporter upload steps](./LOCAL_IOS_BUILD.md#upload-directly-with-apple-tools) after verifying the exact archive's source, signing team, bundle/version/build identity, privacy report, and production environment. The EAS-specific guard does not accept local archives. Upload and App Review submission remain separate actions.

For a specific existing internal testing group, append `--groups "<GROUP_NAME>" --no-auto-testflight-setup` to the guarded upload command. Repeat `--groups` only for additional authorized groups. Create and verify the intended group in App Store Connect before uploading. Disabling automatic setup prevents Expo's default group creation and admin invitations; the guard itself creates no group and adds no tester.

The production submission profile uses the verified existing Orbit App Store Connect app ID `6816617627`, avoiding interactive app discovery. Append `--non-interactive` to use configured EAS submission credentials without prompts. This option preserves every exact-build/source check and fails if the required credentials are unavailable.

## Rollback plan

TestFlight/App Store rollback is a forward build, never a history rewrite or reuse of an old build number.

1. Stop further tester distribution or App Review submission; record the exact rejected EAS build ID/source SHA.
2. Select the last verified source commit and create a new fix/rollback commit on a reviewed branch. Do not force-push.
3. Rerun every repository and pull-request gate on the new exact SHA.
4. Create a new EAS production build with a higher remote iOS build number; do not resubmit an older binary as though it were new.
5. Record the superseded and replacement build IDs, SHAs, versions/build numbers, reason, verification links, and approver.
6. Upload the replacement only through the explicit build-ID guard above. Remove the defective build from tester groups when the release operator confirms the replacement.

If a production backend incompatibility is discovered, stop distribution. Backend or Firebase deployment is a separately authorized external operation; do not deploy from this package.

## External launch gates

The following table is a requirements inventory, not a list of human-only actions. [The launch checklist](./LAUNCH_READINESS.md) distinguishes completed provisioning, remaining engineering work, and actual authority/access gates. In this run, Expo/Firebase app identities are verified, three independent signing/hash secrets are provisioned, Web configuration/key restrictions and App Check providers are prepared, and an unsigned simulator binary is inspected. Deployment, enforcement compatibility, rotation, signed candidate, and interaction evidence must still be closed as recorded there.

| Gate | Owner | Exact action | Evidence required |
| --- | --- | --- | --- |
| Legal classification/licensing | Qualified counsel | Review poker companion, identity, deletion, venue, and territory behavior | Dated written scope and approved territories/restrictions |
| Apple seller/account state | Account Holder | Confirm seller is authorized to distribute Orbit Player | App Store Connect team/seller confirmation without exposing credentials |
| Agreements/tax/banking | Account Holder | Complete any applicable Apple agreements | App Store Connect status screenshot or recorded approval |
| Expo/Apple project identity | Release operator + Account Holder | Confirm Expo owner `saussy`, slug `tabletalk-player`, EAS project `bb2059b7-91b3-4a6b-a66e-d5618e794fd3`, Apple signing team, and `com.caminuslabs.orbit` App Store Connect record all belong to the intended Caminus Labs, LLC release account before starting a build | Dated owner/team/app-record confirmation and EAS project page; no credential values |
| Production config/URLs | Release + backend owners | Deploy reviewed API/site/config and verify canonical HTTPS pages | Deployment SHA, health evidence, rendered privacy/support/terms checks |
| Firebase rules/App Check | Backend + native/Web owners | Register native iOS and operational Player Web Firebase Apps with appropriate App Check providers; make every active client send `x-firebase-appcheck` on phone-auth and all protected Player calls (or intentionally disable Player Web operations); validate every exact app ID in the nonproduction allowlist; only then enable fail-closed production enforcement | Project-specific deployment record, per-client nonproduction accept/reject evidence, exact allowlisted App IDs, and App Check enforcement evidence |
| Shared production rate limit | Release engineer | Deploy the transactional Firestore limiter and `orbitRateLimits.expiresAt` TTL policy, then verify concurrent replicas and failure handling on the candidate | Repository concurrency/restart/expiry/failure tests plus exact deployment, TTL status, and smoke evidence; see `../apps/api/README.md` |
| Log/audit identifier hashing | Security/backend owners | Provision an independent `ORBIT_LOG_HASH_SECRET` of at least 32 characters in the hosted runtime; do not reuse another service secret | Secret-presence attestation (never the value), fail-closed startup evidence, and a sanitized log/outbox sample containing only protected references |
| QR/deletion secrets and policy | Security/legal/backend owners | Provision an independent `ORBIT_MEMBERSHIP_QR_SECRET` of at least 32 characters, record the bounded 30–300 second `ORBIT_MEMBERSHIP_QR_TTL_MS`, provision the deletion pseudonym secret, and approve the deletion/tombstone retention disposition | Secret-presence attestations (never values), deployed TTL, policy version, isolated issue/expiry/redeem/replay smoke evidence, and deletion-finalizer evidence |
| Maps setup | Mobile owner | Confirm whether the final iOS binary includes a Maps provider/subspec and provision only required public key restrictions | Signed archive dependency/privacy report and provider-console restriction evidence |
| Signed archive privacy | Mobile/privacy owners | Inspect Xcode privacy report and all bundled SDK manifests | Archived report mapped to App Privacy answers; no unresolved SDK declaration |
| Privacy data classification | Privacy/legal owner | Confirm the app-owned ten-type baseline, decide whether the constant `in-person` request channel requires `PaymentInfo`, and classify actual support/provider/IP/device/diagnostic retention | Dated decision record plus a signed-archive-to-App-Store-Connect reconciliation with no unresolved category |
| Age rating and privacy answers | Account Holder/privacy owner | Submit answers matching the final signed binary and approved classification | App Store Connect answer export/screenshots and reviewer sign-off |
| Review account/data | Backend/release owners | Seed sanitized nonproduction review data and place credentials in App Store Connect only | Flow checklist, expiry/cleanup owner, successful isolated test |
| Physical-device acceptance | QA owner | Run the TestFlight checklist on the exact build | Device/OS, build ID, source SHA, dated results |
| Screenshots | Product/QA owner | Capture real rendered candidate at accepted dimensions | Original PNG/JPEG files, capture build ID/SHA, sanitization review |
| TestFlight build/upload | Release operator | Build and upload the exact green SHA with the production profile after all prerequisites; verify the resolved image and Apple upload-minimum toolchain before upload | EAS build URL/ID, App Store build number, source SHA, CI URL, resolved image, Xcode version/build, iOS SDK version, and upload status |
| App Review submission | Account Holder | Review final metadata and explicitly press Submit for Review | Human approval; this repository task does not authorize submission |

Apple explains the final submission workflow in [Submit an app](https://developer.apple.com/help/app-store-connect/manage-submissions-to-app-review/submit-an-app). A passing Expo export or prebuild is not a signed candidate and must never be reported as TestFlight evidence.

## Version-sensitive source index

- Expo public environment variables are compiled into the app and must not contain secrets: [Expo environment variables](https://docs.expo.dev/guides/environment-variables/).
- EAS build-profile environment behavior: [EAS environment variables](https://docs.expo.dev/eas/environment-variables/usage/).
- Local export and dependency compatibility checks: [Expo CLI](https://docs.expo.dev/more/expo-cli/).
- Disposable native generation: [Continuous Native Generation](https://docs.expo.dev/workflow/continuous-native-generation/).
- Remote app/build version behavior: [App versions](https://docs.expo.dev/build-reference/app-versions/).
- EAS profile schema: [Configure EAS Build with eas.json](https://docs.expo.dev/build/eas-json/).
- Current App Store upload toolchain minimum: [Apple Upcoming Requirements](https://developer.apple.com/news/upcoming-requirements/).
- EAS image aliases, exact image names, and installed Xcode versions: [Expo build server infrastructure](https://docs.expo.dev/build-reference/infrastructure/).
- Apple account-deletion requirement: [Offering account deletion in your app](https://developer.apple.com/support/offering-account-deletion-in-your-app/).
