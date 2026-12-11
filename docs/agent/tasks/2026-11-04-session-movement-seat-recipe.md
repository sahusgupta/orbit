# Movement seat-assignment compatibility recipe

Date: 2026-11-04. Work is confined to API-owned paths in `out/session-move-next`, branch `codex/resilient-sync-session-movement`. The parent agent reviewed the contract within the user's authorized typed migration; this does not create a separate user permission gate. No Root/M4 path, Electron, renderer, Main or Core-owned allocation primitive is edited here.

## Source evidence and deliberate contract amendment

The separately preserved registration artifact, `out/m5-movement-registration-pre-recipe.patch` (SHA256 `24e4f0b2d0e9d0cc926a5853a2a64ad176530e14d56fbfffcacd7082d8f5924a`), passed 157 focused API tests and API-only TypeScript before this amendment. It is qualified rather than final: Core's [two-step characterization](../../../src/application/management/movementRawSeat.characterization.test.ts) subsequently demonstrated that restoring an unassigned active peer's raw seat changes the next move's allocation. Raw `[Bseat1,AseatAbsent]` paints B1/A2; legacy whole-state persistence after B leaves keeps A2. Raw-only restoration instead lets a later logical view place A1. Repainting A1 would also move a staff-visible player without that intent. The seven-case counterexample passed before recipe implementation, recorded in `out/m5-two-step-characterization.log`.

The approved amendment explicitly anchors affected active seat assignments as a compatibility migration. It reuses Core's frozen [logical allocation helper](../../../apps/api/src/shared/managementSeatAllocation.mjs), extracted from the exact existing normalizers; it does not introduce a second allocation policy. Eight raw preimages were copied and hashed in `out/m5-seat-recipe-baseline/` and its JSON manifest before this phase.

## Bounded contract and atomic effects

Both movement deltas may contain only this additional optional property:

```ts
normalization?: {
  protocol: 'management-seat-slots-v1';
  tableIds: [string] | [string, string];
}
```

Move scope is the original source table followed by target, deduplicated in that order. Correction scope is its original single table. Scope is server-derived, never an arbitrary patch or request field. The recipe is emitted only when an affected active row's seat assignment differs in value or own-property presence. A same-table terminal no-op bypasses normalization and writes no business revision, feed event or outbox.

The new pure [recipe helper](../../../apps/api/src/shared/managementSeatNormalizationRecipe.mjs) exports `canonicalizeSeatAssignments(raw,tableIds) -> {state,allocationState,normalization?}` with [precise declarations](../../../apps/api/src/shared/managementSeatNormalizationRecipe.d.mts). It calls the frozen allocator once. `state` changes only affected active `seatNumber` fields and retains every other field, row order, closed row and unrelated reference. `allocationState` also contains temporary logical capacities for the original domain helper. Those capacities are not committed. No clock, ID, manual-edit or audit entry is manufactured by the recipe.

The [movement transitions](../../../apps/api/src/shared/managementSessionMovementCommands.mjs) first check raw lifecycle, optional-property and table observations. They then canonicalize current affected slots, call the unchanged original move/correction helper with the allocation view, and restore effects against the canonicalized basis. Original game/timer/financial bindings, clock order, correction retention and cached event-count semantics stay intact. Recipe, business effect, original immutable receipt, revision, typed feed event and publication outbox share the existing single state transaction. A conflict, cancellation, privacy block or resource/byte failure cannot leave a partial normalization write.

Clients validate recipe version, scope and order, then use the same pure helper on verified raw game/physical/default-cap context before applying the business delta. This avoids an unbounded list of normalized rows. There are no new request fields, provider calls, staff roles or authorization policies. Existing tenant `client:write` authority, source32MiB, command16KiB, event/original-result8KiB, page256KiB and default-off per-type flags remain unchanged. Unsupported older feed readers still receive checkpoint markers.

## Validation status

New helper/reference and real memory-database service cases are authored for two successive commands versus legacy persisted seats, current independent occupancy/CAS retry, original recipe replay after flag disablement, raw precondition conflict, exact correction scope, no-op/cancel/privacy, rollback on event/source limits, retained financial history above2MB, and privacy-floor redaction. The previous raw-restoration assertions change only where the newly authorized affected active seat assignments intentionally become canonical; original pure-helper characterization and all closed/unrelated-field assertions remain.

The first approved `node out/run-m5-isolated-check.mjs registration` run (process17895, log `out/m5-seat-recipe-api-first.log`) completed 11 files / 172 tests: 171 passed and one failed. All 15 new recipe cases passed. The older capacity fixture set both the selected source session and its peer to seat4; the approved recipe correctly assigned that duplicate peer to seat1, while the old assertion still required an unchanged peer. The assertion now explicitly checks the intended peer seat1 and recipe, retaining equality of every other field. No producer change was needed. The initial failure is retained here rather than represented as a green run.

The rerun (process41965, `out/m5-seat-recipe-api-final.log`) passed **11 files / 172 tests**, including all 15 new recipe cases, in21.05s. It includes movement HTTP/auth/flags/legacy-reader tests, original prototype and raw-helper ambiguity suites, raw restoration proofs, management protocol/feed and prior recording/common-runtime regressions. API-only TypeScript initially failed (process96808, `out/m5-seat-recipe-api-types-first.log`) because the new test fixture inferred settings without an optional `defaultTableCap` property and therefore failed TypeScript's weak-type overlap check. A precise fixture JSDoc preserves the property's runtime absence, with no assertion, ignored diagnostic or type weakening. The final API-only TypeScript run passed exit0 (process16706, `out/m5-seat-recipe-api-types-final.log`). Shared producer code and declarations did not change between these runs. Combined renderer/test/Electron types, broader API suites, module graph, actual UI runtime and full verification remain separately coordinated integration gates; they are not claimed by these focused results.

Checks use a coordinated CPU slot and the OS-whitelisted `out/run-m5-isolated-check.mjs` runner, which pins `NODE_ENV=test`, memory mode before imports, local9 API selectors and disabled sync. Tests pin memory again before imports. No services, builds, full verification, commit, push, deployment, tenant enablement or release publication occurs in this phase.

The overall goal remains incomplete: remaining mutation families, historical query/storage normalization, mixed-client rollout, full integrated runtime verification and release validation still require work. The existing whole-state storage rewrite and deliberate source/compressed limits remain bridge constraints.
