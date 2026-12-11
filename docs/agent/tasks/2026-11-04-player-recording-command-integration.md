# M4 registered recording API integration

This incremental API change is based on the frozen M3 implementation plus the separately reviewed M4 pure-primitives, common-runtime and prototype artifacts. It lives only in `out/player-recording-integrated` on `codex/resilient-sync-player-recording-integration`. The old root/profile/prototype worktrees remain frozen. The pre-edit baseline captures 11 explicit API source/test files and raw copies under ignored `out/m4-api-integration-baseline*`; this artifact is relative to that copied baseline, not M1 HEAD.

## Registered surface and admission

The existing authenticated routes now dispatch `player.seat`, `session.time.purchase` and `session.buyIn` in addition to arrival/profile check-in:

- `POST /management/commands`
- `GET /management/commands/:operationId/receipt`
- `POST /management/commands/:operationId/cancel`
- `GET /management/changes?afterRevision=...&limit=...&supportedTypes=...`

Tenant `client:write` credentials remain mandatory. The server derives the account from verified auth and rejects a conflicting submitted account. Client staff names/roles, player names, prototype-admission fields and other unknown envelope fields grant no authority and are rejected. No per-human staff proof or new financial policy was introduced.

Each new type defaults off and requires both the existing `ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS` CSV and its own normalized tenant CSV:

| Type | Additional default-off environment variable |
| --- | --- |
| `player.seat` | `ORBIT_MANAGEMENT_PLAYER_SEAT_ACCOUNTS` |
| `session.time.purchase` | `ORBIT_MANAGEMENT_TIME_PURCHASE_ACCOUNTS` |
| `session.buyIn` | `ORBIT_MANAGEMENT_BUY_IN_ACCOUNTS` |

These are configuration names, not production values or authorization to enable them. All three descriptors are online-only. Profile check-in retains its existing separate flag and arrival retains its existing behavior. Existing protocol-gated checkpoint/legacy boundaries and the shared receipt/CAS/outbox authority remain unchanged.

Registered execute/cancel functions are separately named from the original test-only prototype entrypoints. The prototypes still reject non-test runtime **before** common runtime/any receipt lookup; their production-mode test installs a throwing receipt sentinel and verifies zero calls. Registered execution intentionally looks up an original fingerprinted receipt before checking current flags, so a later-disabled type still returns its original result. Registered cancellation also remains available after flags are disabled; it can atomically prevent a late command or return its already committed result. This does not reopen fresh execution.

## Capability and feed negotiation

Both `GET /state/capabilities` and `GET /management/changes` accept the optional CSV query `supportedTypes`. Known values are `waitlist.arrive`, `profile.checkIn`, `player.seat`, `session.time.purchase` and `session.buyIn`. The entire decoded value is limited to 128 characters. Empty/unknown entries, arrays/repeated query values and oversized values return 400 `MANAGEMENT_COMMAND_TYPES_INVALID`; duplicate CSV entries are harmless and deduplicated.

Absent capability negotiation returns **exactly the existing two descriptors** (arrival/profile), even when recording flags are enabled. An explicit recognized request returns only that descriptor subset, including disabled descriptors. `commands.enabled` retains its global-arrival meaning; permission for any other type comes from its own descriptor. This preserves strict M3 readers rather than blindly returning five keys to every client.

Absent feed negotiation retains arrival-only behavior. Explicit M3 two-type readers continue to receive checkpoint-required markers for recording revisions, without unsupported deltas. New clients can request recognized historical recording events even after a type is disabled. Unsupported revisions still occupy their ordered position through a marker; they are never silently skipped. Feed page/event limits and tenant-wide publication observations are unchanged.

A new client must negotiate actual server-recognized descriptors before choosing its feed list. An older API that ignores the capability query can return only the original two descriptors; missing recording descriptors mean no new recording admission. Capability cache identity includes the requested set. Restoring a server that recognizes recording types is required before submitting/cancelling unknown retained recording intent; an old-server 400 is not a confirmed cancellation. Generic receipt recovery must preserve truthful original results and privacy recovery semantics.

## Business, DTO and failure parity

The [accepted command plan](2026-11-04-player-recording-command-plan.md), [frozen prototype record](2026-11-04-player-recording-server-prototypes.md) and [precise DTO declarations](../../../apps/api/src/shared/managementRecordingCommandTypes.d.mts) remain unchanged. Registration does not alter the pure domain callbacks, exact clocks/IDs/order, arithmetic, optional-key observations, source/row shapes, or tiny changed-field interest merge rules.

Seat is limited to the existing-profile seat-picker source. It permits independent slots/profiles and Forming-to-Running promotion, without a whole occupancy hash. Time purchase compares the persisted timer/credit fields and observed global fee/effective mode, with no wall-clock-only conflict or silent repricing. Buy-in compares canonical session identity/lifecycle without totals/timer conflicts. Existing fractional amounts/rates and explicitly characterized Closed/Drop behavior remain intact. No provider payment, SMS, identity or membership action was added.

New seat rows omit `timeCreditAppliedMinutes`, `leftAt` and manual edits. Client observations must come from the raw verified canonical basis and ordered typed effects; renderer display normalization must not invent own properties in a precondition. Updated interest DTOs omit all unchanged large notes/manual edits, while created seat interest has required arrival/seated dates and literal Seated status/seat-picker note. A selected interest can retain another game ID as the existing wrapper permits. Buy-in and ledger timestamps can differ.

All types use the same indefinite operation namespace/fingerprint, bounded original receipt and cancellation barrier. Same ID/different content or type returns 409; entity conflicts remain their original terminal result after later changes. Privacy-invalidated historical success returns 409 checkpoint-required with operation status/revision and no private delta. Publication failure/delay updates its separate observation and never repeats business effects. Request, complete event and feed limits remain 16 KiB / 8 KiB / 256 KiB; new note input remains 2,048 UTF-8 bytes with no truncation. The explicit 1,000-seat allocation recovery guard and 32 MiB / 8,000,000-byte raw/compressed storage budgets remain as characterized. Allocation contention returns 429 plus Retry-After 1; permanent storage/event limits return 413 without a fabricated result.

## Isolated verification

Before editing, `node out/run-isolated-check.mjs api-tests` passed 66 files / 584 tests. The runner constructs an OS-whitelisted environment, pins `NODE_ENV=test` and `ORBIT_FIRESTORE_MEMORY=true` before process imports, selects unreachable/local API endpoints and disables sync. No test used inherited production credentials. The new local HTTP harness additionally pins memory before CommonJS imports, verifies memory mode and an unconfigured publisher, then binds only 127.0.0.1 with synthetic credentials.

Initial registered API validation passed 67 files / 608 tests, retaining all 584 earlier tests and adding 24 protocol/HTTP cases. One further registered-service characterization preserves the orphan Seated-interest preparation timestamp when it differs from the later session seat clock; the matching Electron decoder exception was independently reviewed without changing API/business clocks. These cover default-off per-type/global admission, default/negotiated old/new descriptor shapes, query bounds, old-reader markers, authentication/expiry/scope/wrong tenant/forged fields, retained history above 2 MB, shared operation identity, lost acknowledgements and disabled-flag replay, cancellation before/after/in-flight, unrelated CAS, deletion markers/privacy floors, publication failure and allocation/storage failures. The original prototype guard/sentinel matrix remains passing.

Initial API TypeScript diagnostics concerned readonly descriptor-list acceptance and narrowing unknown HTTP JSON in new tests. They were fixed with precise readonly annotations and runtime guards, without broad assertions or ignored diagnostics. API check-JS then passed. A combined type run during concurrent Electron edits recorded four temporary unknown-narrowing errors in partner-owned files; those were reported to their owner and preserved in `out/m4-api-integration-root-types.log`. A transient graph run also caught the client's declaration-only import through a nonexistent .mjs runtime path; the client owner corrected the explicit type-only .d.mts import. Final API validation passed 67 files / 609 tests; API check-JS and module audit passed (330 files, zero cycles/violations/unresolved/unpackaged imports). The common recording transaction callback AST is identical to the copied baseline. Final combined types and artifact hashes are recorded in the incremental manifest after the client source freezes.

The earlier unsafe prototype-harness Admin/ADC/network attempt remains qualified in the frozen prototype record; this integration does not erase it or claim zero access for that failed attempt. This integration uses only the approved whitelisted/memory runners and preserves the prototype front guard. No full build, distribution, commit, push, flag enablement or deployment was performed. Full integrated verification and the remaining mutation families/storage redesign still prevent a whole-goal completion or release claim.
