# M5 protected session movement client

Date: 2026-11-04. Isolated branch: `codex/resilient-sync-session-movement` in `out/session-move-next`. Root/M4 and other milestone worktrees are untouched. This client slice adds `session.move` and `session.seat.correct`; it does not retire all legacy full-state mutations, normalize retained history, deploy flags, or publish a release.

## Client boundary

The existing command protocol now recognizes seven exact types, including disabled types advertised by the server. A valid older two-type capability subset remains accepted; feed requests contain only confirmed recognized types. Newly unknown types fail closed. Account/principal binding, current-render hook guards, per-window revision admission, encrypted journal schema, resource limits and legacy arrival/profile/financial envelopes remain intact.

The lazy session exposes:

- `movePlayerSession({ playerSessionId, targetTableId, preferredSourceSeat, operationId? })`.
- `correctPlayerSeat({ playerSessionId, seatNumber, operationId? })`.
- Existing `waitForRecordingOutcome(operationId)` and `requestRecordingAction(submit, observation?)` for canonical completion.
- Optional `view.movementTypes[type] = { routed, enabled }` and the existing `pendingPlayerSessionIds` set.

Both actions return the existing `queued / provisional:false / confirmed / serverCommitted / noop / conflict` result. Their durable projection is a pending marker; it never creates occupancy, timer, money, ledger or audit facts locally. A command and marker commit atomically before a queued claim. Unavailable online support or local persistence failure rejects admission. Synchronous session admission locks prevent duplicate same-session requests before the first await.

Raw session/table/seat/lifecycle observations and the painted source preference are captured before capability/catch-up awaits. The source hint is a positive safe integer; it does not replace the raw precondition's optional seat presence. A source observation may retain a finite legacy fractional/negative/missing slot independently. Fresh online admission and bounded feed catch-up do not rebuild the captured intent silently. New movement observations require verified raw server context; normalized offline update-preservation caches cannot establish optional-field authority. Existing immutable pending commands retain their original observations across restart.

Every non-null observed table also contains required `allocationCapacity: 6 | 8 | 10` alongside its unchanged raw `maxSeats`. The client derives this class from the verified game/physical/default-cap context with the same frozen allocation helper before its first admission await. Raw table equality alone did not detect a concurrent derived-capacity change: a captured slot 8 could otherwise fall back to slot 1. The server compares the current derived class before clocks, effects or committed normalization; drift retains a terminal conflict rather than silently selecting a different slot. Irrelevant labels, hourly fee and display settings do not alter that capacity fence.

Selected session and observed table game IDs must already equal the existing renderer lookup results. A legacy alias that would normalize to another ID is rejected before queue admission; it is neither remapped nor allowed to commit a delta the canonical projector cannot apply. Unrelated alias-bearing entities do not block independently supported work. These two private movement schemas were never deployed; the five earlier command shapes remain unchanged.

The API remains the business authority. The client validates bound receipts and ordered feed deltas before canonical adoption; an ACK alone does not advance its canonical cursor. Unknown/mismatched acknowledgements retain work for reconciliation. Independent work can use the existing two workers. Shared table allocation work is ordered, and overlapping retained same-session intent is rejected narrowly. Independent Buy-In behavior is unchanged. A conflict or authentication expiry retains the original operation; cancellation intent survives authentication and restart without being converted back to execution.

## Explicit legacy active-seat migration recipe

The original renderer normalizes active missing, fractional and duplicate seats. Legacy full-state saves persisted those normalized slots. A raw-restoring move alone changed a two-step result: legacy anchored A at slot 2 and allocated B slot 1 later, while raw-restoring moves left A unassigned and later allocated B slot 2. Repainting A to slot 1 would also change a staff seat without their action.

After source-grounded characterization and review, movement deltas may include:

```ts
normalization: {
  protocol: 'management-seat-slots-v1',
  tableIds: [originalSourceTableId, targetTableId] // deduplicated, original order
}
```

Seat correction scopes the recipe to its one table. The server derives the scope, checks original raw preconditions first, and emits the recipe only when active affected slot assignments change. A same-table move no-op performs no migration or state write. The receipt/change delta is the immutable migration audit. No new request field or unrestricted patch is introduced.

The common pure helper uses the [frozen original normalizer/cap/game lookup extraction](2026-11-04-movement-allocation-shadow.md). It canonically initializes only affected **active** `seatNumber` fields before the original business helper. Closed rows, IDs, lifecycle/timer/manual metadata, financial/history arrays and every other field stay unchanged. Capacity normalization stays temporary. Server restoration uses this canonicalized basis rather than the earlier experimental raw-restoring basis. This explicit reviewed exception supersedes the earlier prerequisite document's noneffect-active-seat restoration instruction; its eleven primitive/helper files remain byte-frozen.

The strict client decoder validates the exact recipe version, source-first scope/order, one/two IDs and absence of extra fields. The canonical projector and both raw movement/recording bases apply the common recipe before the business delta. Raw contexts contain only game/physical/default-cap inputs; credential settings and retained financial/history arrays are excluded. The normalizer policy is shared rather than copied. Financial basis checks and pricing behavior remain unchanged.

An earlier migration can change a different queued operation's raw seat precondition even when its painted slot remains the same. That immutable intent must remain visible for conflict review; no hidden precondition rewrite or replacement operation is authorized by this recipe.

## Recovery and limits

Known-type routing persists in encrypted metadata after restart and receipt compaction. Recovery bundles remain encrypted, account/principal bound, capacity checked and receipt verified before replay. Old arrival/profile and five-type AES formats remain readable. Same-ID retries bind the original envelope and terminal result; lost responses do not create a second business effect.

The inherited bounds remain 16 KiB commands, 8 KiB events, 50-event/256 KiB feed pages, 1,000 pending commands and 16 MiB across 32 journal scopes, two workers, 500 canonical proofs and 128 completed receipt records. Pending commands are never evicted for capacity. This slice uses small typed commands even with more than 2 MB of multibyte retained ledger notes, preserving the history reference. The API still rewrites existing chunked state, and allocation/projection still traverse already-materialized session arrays. This is not completion of history normalization or a claim of constant-cost retained-history processing.

## Evidence and remaining checks

- `out/m5-client-baseline.json` and raw copies capture the client baseline after the verified M4 overlay. `out/m5-recipe-client-baseline.json` separately captures the pre-recipe phase before approved changes. The eleven-file primitive extraction has its own independent baseline, token proof and patch.
- History preparation remained separate: 21 source-characterization cases passed in `out/history-query-next`; no history runtime implementation was added here.
- Primitive/capacity characterization passed 63 cases before extraction and 68 after, with six executable-token comparisons and three complete-file scope proofs. A subsequent seven-case raw-seat run proved the two-step legacy/raw-restoring difference before recipe edits; its preimage and log remain preserved.
- The initial M5 client batch passed 35 cases across six files. Three initial fixture failures were corrected at the actual replay-drain and persisted virtual-backoff boundaries, retaining the original assertions and runtime behavior.
- The first recipe-phase run passed 41 of 42 cases. Its remaining new quota fixture failed feed-metadata persistence before reaching atomic replacement. Injection was moved to the real `replaceConflict` transaction after the server terminal fence, with explicit fence/transaction assertions. The complete fixed rerun passed **6 files / 42 tests**, no skips, 8.85 seconds, exit 0. The shared producer/runtime stayed frozen throughout the parallel client/API checks; the API owner separately reported 172 focused cases and API TypeScript passing.
- The fixed preservation batch passed **19 files / 176 tests**, no skips, 42.76 seconds, including the updated seven-case legacy counter, original arrival/profile/five-type recording behavior, encrypted recovery, ten-thousand-observer compaction, and nine hook account-binding cases. The global-capacity-heavy general controller file was reserved for serialized full verification rather than competing with the parent's parallel UI checks.
- Before the capacity amendment, **8 pure counter-characterization cases** passed against the existing behavior, proving target game/physical/default and source/correction capacity drift plus the game-alias boundary. Exact preimages remain in `out/m5-capacity-full-baseline.json` and raw copies. After the reviewed fix, the updated eight cases passed again (2.40 seconds), proving conflict before clocks/IDs/effects while preserving the irrelevant-metadata control. The full focused client rerun passed **6 files / 51 tests**, no skips, 12.71 seconds, exit 0. It adds actual paused-capability-admission cases for all five capacity sources, no-queue alias rejection, unrelated work and strict primitive capacity decoding. The API owner separately reported 191 focused cases plus API TypeScript passing, and Electron reported 301 transport cases passing.
- Earlier four-project TypeScript attempts exposed in-progress union/UI/peer fixture errors, not primitive/helper diagnostics. The capacity phase also exposed optional physical-table fixture typing, a narrowed-delta closure and an erased mock function signature. Exact preimages were captured; the fixtures now prove the array presence, capture the narrowed delta and use the actual loader's precise callable mock/parameter types. No runtime assertion, skipped diagnostic or weaker behavioral expectation was introduced. The final coordinated renderer/test/Electron/API check passed all four projects with no diagnostics (`out/m5-capacity-types-final-3.log`, exit 0); the unsuccessful earlier logs remain retained.
- The final architecture audit passed (`out/m5-capacity-graph-final.log`, exit 0): 357 files, 1,145 relative edges, zero cycles, dependency violations, unresolved relative imports, unpackaged runtime files or unresolved packaged runtime imports. The twenty-one packaged API runtime files were resolved. These checks cover the joint frozen source; they do not substitute for the parent-owned full verification and actual runtime flows.

No full repository verification, build, service, hosted access, commit, release, flag activation or deployment was performed by this client task. Actual browser/Electron M5 flows, final bundle limits and the complete repository gates remain parent-owned validation before milestone acceptance.
