# Profile check-in: isolated next slice

This work is isolated on `codex/resilient-sync-profile-check-in` under ignored `out/profile-command-next`. Its Git base is M1 `b59a923`; only the allowlisted current M2 API source, shared arrival helper, profile/waitlist/relationship source and characterization were copied in as a hashed baseline. The next-slice manifest/patch compares against that copied baseline, **not** against Git HEAD. No current root checkout changes, installs, commits, pushes, deployment, production data or credentials were used. Dependencies reuse the existing root modules and an explicit isolated API dependency junction.

## Boundary

The server slice now dispatches `profile.checkIn` through the existing authenticated `POST /management/commands` and cancellation path; the separate test handler factory remains unregistered. The matching client/UI workflow is still being integrated and is not a release claim. New execution requires both normalized nonsecret CSVs, `ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS` and `ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS`; profile admission defaults off. Original receipt lookup/replay and cancellation remain available when new admission is off. A test/composition option cannot bypass the flags. No offline confirmation is permitted for this type.

Capabilities keep the existing `commands.enabled` arrival meaning and add `commands.types`: `waitlist.arrive` has `{enabled: arrivalFlag, onlineOnly: false}` and `profile.checkIn` has `{enabled: arrivalFlag && profileFlag, onlineOnly: true}`. Existing arrival-only clients receive no new permission from the global flag. The static default profile descriptor remains disabled; the authenticated capabilities response computes actual tenant admission.

The proposed exact bounded envelope is:

```json
{
  "protocol": "management-commands-v1",
  "accountKey": "synthetic-venue",
  "operationId": "unique-check-in",
  "type": "profile.checkIn",
  "profileId": "profile-1",
  "precondition": { "activeSessionId": null, "activeInterest": null }
}
```

An existing unique active interest uses `activeInterest: {id, gameId, status, timestamp}` instead. The status union is `Interested | Confirmed Coming | Arrived | Seated`. IDs/date/envelope rules match the bounded command family; unknown fields, client game choice/clock/staff authority and non-null activeSessionId are rejected. Complete JSON requests are at most 16,384 UTF-8 bytes. The server resolves the canonical unique profile and its current preferred game; no nonexistent or inconsistently maintained `profileUpdatedAt` field was introduced.

The exact original pure club-entry transition, relationship resolver, waitlist ensure behavior, inactive-status list and already-in-club/active-session guard now reside under `apps/api/src/shared/`. Renderer modules reexport or delegate to those helpers. CommonJS loads native ESM; there is no runtime TypeScript dependency or duplicated domain implementation. The main wrapper retains its prompts and orchestration: a demand-triggered table start/switch is not hidden inside check-in.

Pre-extraction characterization established one clock call before IDs; a new interest consumes the first ID and the prepended Check-In ledger the second, while updating an existing interest consumes only the ledger ID. Existing relationship game can differ from the returned preferred game. Interest order/name/notes, absent dates, original arrival, manual edits, unique legacy-name fallback, authoritative broken links and retained history are preserved. Direct helper calls are not idempotent; the wrapper owns business noops. Actual stale-callback characterization found that the existing wrapper still saves unchanged state on a business noop; this extraction preserves that behavior. The server command records a semantic noop receipt without a new business revision/feed/outbox or invented dates.

The current callback has no membership, identity or archive authorization guard; the UI's directory visibility rules are separate. This prototype does not silently add such a policy. Authentication is server-derived tenant-scoped `client:write`, with deletion-marker and canonical-tenant checks inside the transaction. Any future stricter club-entry policy needs an explicit decision and its own tests.

## Result, feed and recovery

Normal acknowledgements retain the command protocol/status/revision/duplicate/publication shape. The bounded delta is `{type: profile.checkIn, profileId, interest: {mode: created | updated, record: <strict typed fields>}, ledgerEntry: <exact Check-In row>}`. A created record has exactly `id/profileId/playerName/gameId/status/timestamp/interestedAt/arrivedAt/notes`; its status is Arrived and note is the constant `Checked in at club entry`. An updated record requires only `id/profileId/gameId/status/timestamp`, plus `interestedAt` or `arrivedAt` only when the helper fills an absent date, and the constant note only when the helper replaces an empty old note. It omits unchanged playerName, notes, manualEdits and other metadata entirely. Updated merge preserves every omitted canonical field, including future fields and large retained metadata. Ledger effects prepend once by stable server ID. Noop acknowledgements have `noop: true` and no delta. The event envelope, including revision/operation/date metadata, is checked against 8,192 bytes before any write; oversized new metadata fails deliberately with 413. Source/compressed growth continues to enforce M2 storage budgets inside the authoritative transaction.

One existing state/receipt/outbox transaction validates preconditions/privacy, preserves unrelated/server state, commits the effects and emits `kind: profile.checkIn`. Unrelated global CAS retries are bounded; entity conflicts are durable original terminal results. Stable operation-scoped IDs, original fingerprinted receipts and the atomic cancellation barrier prevent repeat effects after a lost response or late inflight request. Same-ID/different-content/type replay fails. Publication lookup and historical privacy-floor recovery reuse existing command semantics. The protocol header gate is retained.

The feed negotiates typed deltas with optional `supportedTypes=waitlist.arrive,profile.checkIn`. It accepts only the two known names in a bounded CSV; duplicates normalize and malformed/unknown/array values fail. Absent negotiation defaults to arrival-only. Unsupported profile events become checkpoint-required markers with the original revision and no private delta/operation payload. Older arrival clients can therefore recover a verified checkpoint instead of rejecting an unknown event. Publication metadata and the 256 KiB complete page budget remain unchanged. A receipt never advances the whole-state cursor.

Typed client unions, strict delta/feed decoders, journal/projection dependencies, UI adoption, fresh per-type online admission and user-flow verification must finish together before enabling the profile flag. All new dispatch/capability behavior remains confined to this isolated tree. Server storage still materializes/compresses/rewrites the bounded whole state; this slice does not retire that cost or any remaining mutation family.

## Validation and handoff

- Copied pre-extraction baseline: 3 profile/helper/UI files / 36 tests passed; 61 API files / 518 tests passed.
- Added stale-wrapper characterization passed against the original implementation before extraction: 20 actual UI tests, including both new cases. Initial expectations of zero unchanged snapshot I/O were corrected to observed behavior before refactoring.
- After extraction: 9 affected renderer/domain files / 105 tests passed, including exact clock/ID/history characterization and actual profile/table/session UI paths.
- Standalone isolated API: 63 files / 532 tests passed. The new prototype contributes 11 service and 3 HTTP composition tests for large retained history, original receipts, semantic noops, cancellation, concurrency, tenant/auth/expiry, privacy, duplicate stable IDs and source/result/envelope budgets.
- Final renderer TypeScript and API check-JS both passed with zero diagnostics. API check-JS includes `.mjs` through generated ignored `out/api-profile-tsconfig.json`; final results are recorded in the accompanying ignored result JSON/logs. Two test-fixture typing issues were found and corrected with a precisely typed release callback and explicit keyed cases; no checks or assertions were disabled. The final API test run after those fixture changes again passed all 63 files / 532 tests.
- The current root's strengthened module-graph audit, executed with the isolated working directory, passed with zero cycles, boundary violations, unresolved imports or unpackaged runtime files. The unregistered handler remains an expected zero-incoming candidate.

Follow-up API integration passed all 64 API files / 540 tests, six focused files / 33 tests after fixture narrowing, and API check-JS including `.mjs` with zero diagnostics. These cover per-type default-off/tenant admission, canonical dispatch/cancellation/receipts, legacy feed fallback and strict supported-type negotiation. A regression proves check-in succeeds with more than 8 KiB of unchanged interest notes/manualEdits while retaining all that history and sending a bounded changed-fields delta. Existing lifecycle dates are omitted; newly filled dates and empty-note fallback are characterized explicitly. Final results are retained in ignored `out/profile-dispatch-api-*` artifacts.

The original ignored handoff artifacts are `out/profile-command-baseline.json`, `out/profile-command-next.manifest.json` and `out/profile-command-next.patch` (16 paths). The follow-up API integration is `out/profile-command-dispatch.patch` plus `out/profile-command-dispatch.manifest.json`, compared against `out/profile-dispatch-baseline.json`; apply it after the original patch, without copying whole files over newer M2 publication/feed work. Client and UI owners maintain separate baselines/patches. Keep the existing baseline characterization file if the M2 commit did not include it. Root must integrate onto verified M2 source, rerun final repository checks and complete the matching client slice. These isolated checks do not replace the final integrated `npm run verify`, and the slice is not ready for public release.
