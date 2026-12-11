# Movement allocation shadow and original normalizer extraction

Date: 2026-11-04. Worktree: `out/session-move-next`, branch `codex/resilient-sync-session-movement`. This is a focused M5 prerequisite. Root/M4/release sources are untouched. No service, credentials, production dataset, build, migration, commit or deployment was used.

## Observed compatibility boundary

The renderer's [seat normalizer](../../../src/lib/seatNormalization.ts) assigns presentation slots to active missing, fractional and duplicate seats in input order. Completed rows do not reserve active seats. The legacy move helper receives that normalized screen data and prefers the painted source slot before finding the first free target slot.

The raw server helper initially received canonical optional seat fields. A raw missing source seat behind source slot 1 paints as slot 2, but moving that raw row to an empty table selected slot 1. A separate immutable `preferredSourceSeat` hint preserves that source preference while retaining the raw precondition's optional seat presence.

A source hint alone is insufficient for malformed target occupancy. A missing target seat paints as occupied slot 1, which the raw allocator ignores. A scalar preferred-target hint fixes the static example but not a concurrent arrival: after another target player occupies slot 2, raw fallback still picks 1 while the current normalized screen picks 3. The new allocation-only shadow therefore recomputes current logical occupancy using the original normalizer; it never persists normalized old rows.

The capacity pipeline also matters. Renderer capacity is the normalized game capacity, limited by the normalized physical table capacity when present, with existing table/default fallbacks. The game's configured cap can override a raw table cap. Each normalization maps to the existing 6/8/10 classes. Existing game alias lookup participates in capacity selection, but a server allocation shadow must preserve raw canonical game identifiers.

## Small source change

- [managementSeatNormalization.mjs](../../../apps/api/src/shared/managementSeatNormalization.mjs) contains the original executable `normalizePlayerSessionSeats` and `normalizeTableCap` bodies, with type syntax moved to a declaration file. Existing renderer exports remain available through their original modules.
- [managementGameLookup.mjs](../../../apps/api/src/shared/managementGameLookup.mjs) contains the original alias map, lookup normalization, token helper and resolution function. [appCore.ts](../../../src/lib/appCore.ts) delegates its existing public exports; lookup policy is not duplicated.
- [managementSeatAllocation.mjs](../../../apps/api/src/shared/managementSeatAllocation.mjs) exports `createLogicalSeatAllocationState(raw, affectedTableIds)`, returning a direct full shadow with the original generic state shape. All raw row occurrences and order remain present, including a closed selected source. Only active rows in affected tables receive temporary seat copies; only affected tables receive temporary capacity copies. Other rows, history collections, settings, game IDs, optional timers, lifecycle fields and cached `seatsFilled` values stay unchanged by reference or value.
- The helper accepts existing game/session/player arrays, optional physical tables, and optional default-cap settings. It does not import `normalizeState`, seed a missing game collection, serialize retained history, infer new canonical identifiers, or add an allocator policy. Server callers must continue rejecting malformed canonical identity bindings explicitly.

The server adapter is a separate owned change. It must call the original business helper on this shadow and then restore every nonselected raw row by original position/identity and all noneffect table fields. Only the requested row's table/seat/manual-edit effect, exact recomputed counts and existing event/audit effect may persist. Seat correction must restore the original tables array entirely. The raw cached count remains the table event's original input; it must not be silently repaired during shadow construction. This document does not claim adapter restoration has been implemented by this extraction.

The shadow maps already-materialized state arrays and preserves historical references. It is not history normalization, a new state authority, or a claim of constant-cost server commits. Parent/current checkpoint budgets and the pending command model remain unchanged.

## Characterization and verification

Raw primitive preimages were captured before any extraction in `out/m5-allocation-baseline-files`, with SHA-256 inventory `out/m5-allocation-baseline.json`. The independent M5 client baseline was captured earlier, after the verified M4 overlay; this extraction has its own incremental artifact.

Before runtime extraction, **6 files / 63 tests passed**, no skips, 3.77 seconds. These comprised 25 new allocation/capacity/closed-source/M4 safe-recovery cases, 6 raw-seat counterexamples, and existing state, seating, game-lookup and seat-normalization tests. An initial diagnostic launcher also matched 15 tests in raw preimage copies; the generated configuration was corrected to exclude `out/**`, and the exact six-file baseline was rerun successfully.

After extraction and five new helper parity/reference/race cases, **6 files / 68 tests passed**, no skips, 3.74 seconds. The launcher uses the OS runtime allowlist, test/memory settings before imports, disabled sync, local port 9, `envDir: false`, one worker, sequential files and excluded artifact copies. The new cases compare logical allocation with the existing full renderer projection, preserve duplicate occurrences, protect historical ledger traversal, retain closed/unaffected row references, and cover current occupancy fallback after a concurrent arrival.

`out/prove-allocation-tokens.mjs` passed all **six original executable token sequences** after type erasure and all **three complete-file approved extraction scopes**. The proof is `out/m5-allocation-token-proof.json`; no unrelated primitive-file edits are included.

The four-project TypeScript attempt returned 1 while the wider M5 union integration was in progress. It reported no diagnostics in the new shared normalizer, game lookup, allocation helper or their declarations. It did report a three-type test fixture guard, two new characterization fixture typings, pending UI labels, Electron unknown-object narrowing, and an API test spread. The owned fixture typings were corrected precisely; other owners were notified. A fresh combined pass remains required and must not be inferred from the focused runtime results.

M4 `player.seat` was characterized separately: a late missing/fractional/duplicate target slot already returns `COMMAND_CHECKPOINT_REQUIRED` before clocks or IDs and writes no seat or ledger effect. That is safe recovery with an availability/parity gap, not an unsafe acknowledged occupancy change. This extraction does not broaden that frozen M4 transition.

Full repository verification and browser/Electron M5 flows remain unrun for this slice. No completion or release claim follows from this prerequisite.
