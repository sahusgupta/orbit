# Session movement command prototypes

Date: 2026-11-04. Isolated `out/session-move-next`, branch `codex/resilient-sync-session-movement`. Contract reviewed by the parent agent within the user's existing typed-migration assignment; this is coordination, not an additional user permission requirement. The [characterization](2026-11-04-session-movement-characterization.md) and [pure extraction](2026-11-04-session-movement-extraction.md) artifacts remain separate and unchanged. No Root/M4 path is edited.

## Narrow contract

The two unregistered types are `session.move` and `session.seat.correct`, implemented in the focused [move service](../../../apps/api/src/sessionMoveCommandService.js), [correction service](../../../apps/api/src/sessionSeatCorrectionCommandService.js), [runtime adapter](../../../apps/api/src/sessionMovementCommandSupport.js), [pure transitions](../../../apps/api/src/shared/managementSessionMovementCommands.mjs) and [precise declarations](../../../apps/api/src/shared/managementSessionMovementCommands.d.mts). Both use the existing `management-commands-v1` protocol, authenticated account binding, global operation-ID namespace, immutable fingerprinted receipts, bounded state CAS runtime, privacy floor, cancellation and publication outbox. They do not add human staff/PIN authority. There are no routes, capability descriptors, flags or client admission for these prototypes. Execute and cancel reject non-test runtime before calling common runtime or receipt lookup. Only a server-side in-process test option enables execution.

The complete strict command envelope is at most 16,384 UTF-8 bytes. Common keys are `{protocol,accountKey,operationId,type,playerSessionId,precondition}`. IDs follow the existing ASCII 1–128-character identifier rule; unknown keys are rejected.

`precondition.session` is `{tableId,gameId,seatedAt,profileId?,leftAt?,seatNumber?}`. Optional own-property presence is meaningful. A finite legacy source seat, including fractional/zero/negative values, can be observed without repairing it. Dates and IDs retain existing strict command validation. A missing or ambiguous canonical session cannot be followed by ID-only best effort.

| Type | Additional command keys | Remaining precondition |
| --- | --- | --- |
| `session.move` | `targetTableId` | `{sourceTable:null \| {gameId,status,maxSeats},targetTable:{gameId,status,maxSeats}}` |
| `session.seat.correct` | `seatNumber` (explicit positive safe integer) | `{table:{gameId,status,maxSeats}}` |

Table IDs are supplied by the session source binding and move target ID. The persisted status enum is exactly `Running`, `Forming`, `Paused`, `Closed`, `Failed to Start`, as declared in renderer/API types. Forming/Running/Paused share the current picker-selectable class; Closed and Failed retain distinct explicit observed classes. Independent Forming-to-Running promotion is compatible, while an eligibility-class change requires review. Capacity and game observations must match. Capacity is finite, preserving legacy fraction/zero/negative helper behavior; only move target capacity above 1000 is blocked for allocation recovery before the frozen helper's `Array.from`. No positivity/integer policy is added to persisted table capacity.

The [actual picker](../../../src/components/PokerTable.tsx) chooses a target table for movement, rather than a target seat. The existing [Root callbacks](../../../src/main.tsx) receive the rendered session. Consequently, move intent means **prefer the original source seat if free at the current target, then use the current first free slot**. An independent target occupant may change this automatic fallback; it must not change the selected target table. A same-source/target move produces a terminal committed `noop:true` receipt after canonical session binding/privacy checks, before allocation: no delta, new revision, feed event, or outbox effect. Original-ID replay/cancellation resolves that durable result. Correction means the exact requested slot: occupied or invalid is a terminal conflict, with no fallback. Same-seat correction still appends its existing audit effect.

Explicitly observed unchanged Closed sessions/tables retain pure-helper behavior. Move can observe an absent source table using `sourceTable:null`; if that source appears later the observation conflicts. Mutating paths reject missing target tables, duplicate canonical session/table/profile IDs, changed lifecycle/source seat/game/capacity and privacy tombstones. A same-table no-op needs only the canonical session binding/privacy checks and does not inspect or allocate table capacity. The canonical session's game ID may legitimately differ from its current table game after an earlier cross-game move; the command compares both observations independently and does not migrate financial/game history.

## Typed effects and authority

The original result plus event reservation stays within 8,192 UTF-8 bytes. Huge unchanged timers/history/notes/manual-edit dictionaries are omitted. Server clocks and deterministic receipt-scoped IDs produce the existing ordering; no client date orders a financial effect.

| Delta | Exact typed effects |
| --- | --- |
| `session.move` | Session binding plus changed `tableId`, `seatNumber`, and only manual-edit keys `tableId`/`seatNumber`; source/target `{id,gameId,seatsFilled}` rows that exist; one original typed `Merged` table event. |
| `session.seat.correct` | Session binding plus changed `seatNumber` and only manual-edit key `seatNumber`; the original correction row. Projection semantics prepend that row and retain the current first 50 corrections. No table count or financial event is manufactured. |

Canonical names and table labels populate the original event text. A newly produced event exceeding its budget is rejected before authority; no truncation or history deletion is used to fit. Existing event `playerCount` still uses cached target count plus one, while returned table counts are recomputed independently. Separate manual/event/correction clocks remain distinct. All unchanged session game/profile/timer fields, earlier financial rows, interests and other history retain their pure transition semantics.

These prototypes atomically write a `checkpoint-required` feed marker, because current public feed negotiation recognizes five existing command types. Their original receipt retains the bounded typed delta. Registration will separately negotiate typed movement kinds and projectors; no feed-kind registry is expanded now. Marker fallback does not claim the final client path is implemented or that normal commands should permanently require checkpoint recovery.

## Preparation and validation status

The current phase raw baseline is captured under ignored `out/m5-movement-prototype-baseline/` and `out/m5-movement-prototype-baseline.json`. It includes the small clarification to the prior task record separately from both frozen artifacts. Frozen extracted runtime files are hash-checked before edits.

Source work continued while M4 browser/Electron validation held the CPU slot. After the parent granted a slot, checks ran through the ignored OS-whitelisted `out/run-m5-isolated-check.mjs` runner. Every run pins `NODE_ENV=test`, `ORBIT_FIRESTORE_MEMORY=true`, both API selectors at `http://127.0.0.1:9`, both Firebase-sync selectors false, and asserts memory-test mode before test imports. Both new test files pin memory mode again with `vi.hoisted`. The non-test execute/cancel test keeps that memory target, uses a throwing receipt sentinel, and verifies zero calls; it does not select an Admin/provider database.

| Check | Result |
| --- | --- |
| `node out/run-m5-isolated-check.mjs ambiguity`, before prototype suites | PASS: 1 file / 12 cases against the unchanged extracted helper. `out/m5-movement-ambiguity-before.log`. |
| `node out/run-m5-isolated-check.mjs prototypes` | Initial PASS: 3 files / 70 tests. After explicit same-session CAS races and additional no-op cancellation/ID-reuse assertions, final PASS: 3 files / 72 tests (new movement 28, existing recording 36, common runtime 8). `out/m5-movement-prototypes-first.log`, `out/m5-movement-prototypes-final.log`. |
| Ambiguity rerun after test-import correction | PASS: 12 cases, unchanged assertions. `out/m5-movement-ambiguity-final.log`. |
| `node out/run-m5-isolated-check.mjs types` | Renderer, root-test and Electron projects PASS. API initially failed on the new CommonJS characterization test's static ESM import/type-resolution attributes. `out/m5-movement-prototypes-types-first.log`. |
| `node out/run-m5-isolated-check.mjs apiTypes` | PASS exit 0 after changing only the new API test to dynamic import with explicit Node16 resolution-mode attributes. `out/m5-movement-prototypes-api-types-final.log`. The other three projects include no changed API JS test files and their passing source remains unchanged. |

No assertion, diagnostic, existing test or type gate was weakened. New cases cover retained history above 2MB, exact clocks/audits, same-table no-op original receipts, same-slot audit, independent moves/corrections, competing exact slots, terminal entity conflicts, explicit Closed/missing-source/finite fractional cases, malformed rows, tombstones, wrong tenant/forged fields, original-ID replay, cancel races, publication delay, privacy floors, unrelated and same-entity CAS, event/input/storage budgets and resource contention. No HTTP integration or client behavior is claimed: these types remain unregistered.

After the final API type process exited, the CPU slot was returned to the parent for Root M4 verification. Remaining work for this phase is metadata/artifact freezing only; no further tests, services, builds or full verification run here. No commit, staging, push, deployment or release publication is performed.

The full-state storage rewrite/source budgets, remaining mutation families, normalized history/query transport and broader release validation remain unfinished.
