# Desktop recovery and monitoring repair — December 17, 2026

## Scope

Repair the shared management action/recovery path reported to revert or stall the UI across desktop screens, finish compatible dependency tooling patches, and preserve operational alert delivery on the hosted API. API and desktop release rollout are authorized. Billing and all outbound notification tests remain gated.

## Behavior and boundaries

- Failed or inactive advisory license responses no longer trigger a legacy full-room migration save. Managed renewal updates access metadata without submitting a room snapshot outside the normal persistence lifecycle.
- Native successful validation atomically refreshes only matching, current offline-cache license metadata. It preserves business state, revision and pending journal bytes. Later canonical reads retain this validated metadata only in the offline cache; canonical response bytes and protocol hashes are unchanged.
- Post-save command recovery requires an authoritative, current checkpoint. Failed reads preserve the visible committed result and block further admissions until the existing retry succeeds. Checkpoint generations and snapshot epochs prevent obsolete asynchronous recovery from reverting newer state or resuming a controller paused by a newer save.
- Operational alerts retain their existing destination, redaction, three-second timeout and result behavior. Hosted continuations now track the actual delivery promise; redirects are rejected. No destination is added or notification sent.
- Node is pinned to 22.24.0 with npm 10.9.2. Compatible dependency patches and rejected incompatible substitutions are recorded in the [tooling review](../reviews/2026-12-17-tooling-security-patches.md). Public download references target the new immutable desktop version 0.1.86; publication requires the verified release artifact.

API contracts, authentication, club isolation, persisted business shapes, command identities and sync-v2 publication semantics are preserved. The original OneDrive checkout is untouched.

## Verification

Characterization tests passed before each risky repair. Regression tests first reproduced the advisory-save, non-authoritative recovery, stale checkpoint and delayed real-controller resume failures, then passed with the repairs. Native-cache and hook suites cover metadata rotation, pending work, cache failure and canonical hash preservation.

The expanded real Electron mutation smoke passed on Node 22.24.0 against an owned loopback memory API. All original assertions remain. Separate synthetic tenants verify a committed action survives failed canonical recovery, a second action produces no duplicate effect while blocked, timer recovery admits one subsequent CAS-bound action, and a delayed real license HTTP 503 triggers no unsolicited room save. The temporary app profile and services were closed.

The local public-site smoke passed eight pages, desktop/mobile layout, clean console and real Chromium cache-upgrade/failure cases with zero forwarded external requests. Final aggregate verification, security/release gates and source-bound CI/release evidence must be recorded before claiming rollout complete. Evidence is retained under ignored `out/orbit-sync-monitoring-20261216/`; it is not committed.

## Outstanding operational prerequisites

The [authenticated canary procedure](../../operations/AUTHENTICATED_CANARY.md) is prepared. No usable signed, registered test management license or authenticated owner/management session was available; the normal owner dashboard was signed out. No hosted test account or positive authenticated canary has run. A delegated provider login does not replace application authentication, and Player signup would send verification email. The user need not take a manual action during this repair; this limitation must remain explicit.

No owned alert receiver is configured by this task. Six physical TTL policies remain blocked by disabled billing; timestamps alone do not establish retention. These items require their separate approved setup and observed provider evidence.
