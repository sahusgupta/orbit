# Session movement pure extraction

Date: 2026-11-04. M5 pure extraction only, in isolated `out/session-move-next`, branch `codex/resilient-sync-session-movement`. This follows the reviewed [characterization preparation](2026-11-04-session-movement-characterization.md). It does not implement or enable a new server command, route, capability, flag, client workflow, or financial policy. The other worktrees and M5 Main remain untouched.

## Scope and caller inspection

The existing exports in [seatingCommands](../../../src/application/management/seatingCommands.ts) and [playerSessionCommands](../../../src/application/management/playerSessionCommands.ts) now delegate to the focused API-owned [managementSessionMovement.mjs](../../../apps/api/src/shared/managementSessionMovement.mjs), with a precise API-owned [declaration file](../../../apps/api/src/shared/managementSessionMovement.d.mts). There is no runtime TypeScript dependency. Renderer imports stay within API-owned pure modules and do not reach the Express/database runtime. The pure module reuses the existing shared seat allocation/count helpers.

The extracted functions are `movePlayerToTable`, `correctPlayerSession`, `getPlayerSeatChangeError`, and `changePlayerSeat`. The only runtime Root caller of `correctPlayerSession` is `updatePlayerSession`, currently invoked for seat correction. The helper `changePlayerSeat` and existing unit tests also call it; [stateCorrections](../../../src/lib/stateCorrections.test.ts) exercises the actual Root generic patch boundary through its characterization harness. [FloorView](../../../src/components/FloorView.tsx) and [TableView](../../../src/components/TableView.tsx) forward the same Root move/seat callbacks.

The shared module has private copies of the original `markManualEdit` and `withCorrectionLog`. Their existing renderer counterparts remain unchanged because time deduction and exit still use them; those financial/exit paths were not refactored. The obsolete movement-only private copy in seatingCommands was removed along with its extracted consumer. Unrelated types, wrappers and financial/exit implementations were not cleaned up.

The declaration file models the actual existing session, table, event, correction and clock shapes. Generic state results preserve unrelated state properties. No `any`, broad assertion, ignored diagnostic, runtime patch escape, new validation, or malformed-state repair was introduced.

## Preservation proof

The original TypeScript declarations were transpiled only to erase their type annotations and compared with the extracted JavaScript using scanner tokens. Comments/whitespace are excluded; literals, operators, property order, calls, branching and array construction are included. All six extracted declarations matched:

| Declaration | Runtime tokens |
| --- | ---: |
| `markManualEdit` | 31 |
| `withCorrectionLog` | 62 |
| `correctPlayerSession` | 77 |
| `getPlayerSeatChangeError` | 113 |
| `changePlayerSeat` | 65 |
| `movePlayerToTable` | 302 |

The original seating manual-edit helper also matched. Thirteen unrelated renderer functions and the two retained private financial/exit helpers have exact unchanged source text. M5 Main and all three frozen characterization files retain their original raw hashes. The proof is recorded in ignored `out/m5-movement-token-proof.json`, reproducible with `out/prove-m5-movement-tokens.mjs` and the captured raw baseline. The proof helper's first invocation stopped on an extra-parenthesis syntax error; after correcting that tooling typo, the proof passed. No production source or test expectation was changed to obtain that result.

The preserved tests cover distinct manual/event/correction clocks and IDs, audit prepend and retention at 50, reference/row order, cross-game session and financial bindings, optional field absence, history above 2MB, stale cached versus recomputed counts, full/missing/same/malformed targets, name/profile identity, and late Root callbacks. Existing closed/missing/duplicate/stale-context tolerances remain characterized and unchanged; extraction does not establish them as future command policy.

## Baseline and isolated verification

Before source edits, raw copies and hashes of the two renderer files were captured in `out/m5-movement-extraction-baseline/` and `out/m5-movement-extraction-baseline.json`. The new five-path artifact is incremental from that captured baseline, separate from the unchanged three-path characterization artifact. It is not a HEAD-wide diff.

All test/type commands use the OS-whitelisted runner `out/run-m5-isolated-check.mjs`. Before application/test imports it pins `NODE_ENV=test`, `ORBIT_FIRESTORE_MEMORY=true`, both API selectors at `http://127.0.0.1:9`, both Firebase-sync selectors false, and asserts memory-test database mode. The extraction/proof helpers load only source files and the TypeScript compiler; they do not import API connections or provider clients.

| Check | Result |
| --- | --- |
| `node out/run-m5-isolated-check.mjs extraction`, before extraction | PASS: 6 files / 79 tests. Existing correction, seating, player-session and Root suites plus all 32 new movement characterizations. `out/m5-extraction-before.log`. |
| Same command after extraction | PASS on first run: 6 files / 79 tests. `out/m5-extraction-after.log`. |
| Runtime token proof | PASS: all six extracted declarations, both original manual helpers, thirteen unrelated functions, Main and frozen characterization. |
| `node out/run-m5-isolated-check.mjs types` | Initial renderer/root-test/Electron PASS; API check-JS failed on a generic nested `Omit` return mismatch from the two existing seat-count calls. The new declaration was corrected to model both helper return types exactly, without an assertion or runtime change. Final PASS: renderer, root-test, Electron and API projects. Logs `out/m5-extraction-types.log` and `out/m5-extraction-types-final.log`. |

No service, provider, hosted environment, installation, build, packaging, full verification, commit, staging, push, deployment or release publication was used. The parent controls CPU-intensive checks around its separate M4 browser validation. The subsequent typed movement phase uses parent-agent contract review within the user's authorized assignment; no additional user permission gate is implied. This extraction is not command implementation or release readiness.
