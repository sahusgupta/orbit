# Session movement characterization preparation

Date: 2026-11-04. This is M5 preparation only. It adds tests and this record; it does not extract domain logic or add commands, routes, capabilities, flags, or UI behavior. M4 integration and the overall resilient-sync/release goal remain separate and incomplete.

## Reviewed baseline and isolation

The isolated worktree is `out/session-move-next`, branch `codex/resilient-sync-session-movement`, based on `b59a92317f8276bb59b02fef71dea83811e1f04f`. The root checkout and the frozen profile/recording worktrees were not edited. These reviewed artifacts were hashed, then each passed `git apply --check` immediately before its sequential application:

| Artifact under root `out/` | SHA-256 |
| --- | --- |
| `m3-final-reviewed.patch` | `fdbb63cba61dd092bd5dcdcda5b36fa7261d34b669c0936693df77aff2208ccd` |
| `player-recording-next/out/m4-pure-primitives.patch` | `13432ef6db213e43ece8cfd45125f483082f84468cca1f13c9adb1a6082658ad` |
| `player-recording-next/out/m4-command-runtime.patch` | `68eddeaed620d33667b118cfa4d0d35d7866d3cd9f6176320c4497942a4274b0` |
| `player-recording-next/out/m4-recording-services.patch` | `d1fd69f568a97e31b17cf606e53fb5ace7247ce9c36b0140ad7da17a0b4b938a` |
| `player-recording-integrated/out/m4-api-registration.patch` | `e68f9943b6dd56f6c7c5d31666cc801116e5db55590bed5c704c951b15a850fa` |

All 174 final reviewed paths matched normalized LF hashes before testing. One original service contained mixed CRLF/LF: its original raw hash was verified against its manifest, and its LF-normalized hash matched the applied source exactly. This was an EOL qualification, not a source change. The ignored `out/m5-baseline.json` records both raw and normalized hashes; `out/m5-baseline-files/` holds the allowed raw source snapshots. No environment files were copied. Existing API dependencies were reused through an explicit junction; no installation was run.

The ignored runner `out/run-m5-isolated-check.mjs` constructs an OS-whitelisted child environment using the reviewed [local environment helper](../../../tests/e2e/fixtures/localRuntimeEnvironment.mjs). Before importing test/application code, a child asserts `getDatabaseStatus().mode === 'memory-test'`. Every check receives `NODE_ENV=test`, `ORBIT_FIRESTORE_MEMORY=true`, both API selectors at `http://127.0.0.1:9`, and both Firebase-sync selectors false. The runner rejects inherited credential/injection configuration. Fetch and Firebase synchronization are mocked at the Root test boundary. No hosted service, database emulator, Vite server, packaging tool, or external provider was launched.

## Source facts captured before extraction

The tests exercise the existing [movement helper](../../../src/application/management/seatingCommands.ts), [seat correction helper](../../../src/application/management/playerSessionCommands.ts), and the actual [Root callbacks](../../../src/main.tsx) exposed through [FloorView](../../../src/components/FloorView.tsx). [TableView](../../../src/components/TableView.tsx) forwards the same callbacks. The new [helper characterization](../../../src/application/management/sessionMovement.next.characterization.test.ts) and [Root characterization](../../../src/lib/sessionMovementRoot.next.characterization.test.tsx) do not replace these domain functions.

| Boundary | Observed existing behavior |
| --- | --- |
| Ordinary move | Uses the passed session's source table and preferred seat; falls back to the first free target slot. It updates canonical matching IDs' table/seat fields, retaining each canonical row's profile/name/game/timer/financial bindings. Cross-game and Time-to-Drop moves do not migrate earlier buy-ins, ledger rows, fee rows, interests, or profile data. |
| Ordering and counts | Calls the manual table clock, manual seat clock, event ID, then event clock. Appends one `Merged` event with target game/table, passed profile/name, and cached target count plus one; final source/target counts are separately recomputed from active rows. Existing events/corrections and unrelated row references retain their order/identity. |
| Move validation | Same-table and missing-target return without an alert or write; unavailable allocation returns the current full-table alert. The picker excludes closed/failed/full targets, while a direct helper/Root callback accepts a closed target. Fractional capacities and occupied seat numbers retain their current allocation behavior. Missing or duplicate session IDs and closed sessions are characterized rather than silently tightened. |
| Seat correction | Validates integer range and active occupants using the passed table context. Same-seat requests still produce a correction. Manual edit clock precedes correction ID and correction clock; the correction is prepended and existing retention is 50. It does not append table/financial events or recompute seat counts. Closed sessions/tables and absent matching rows retain existing behavior. |
| Identity/absence | Unlinked moves do not adopt a name-matching profile. Unlinked event text uses `Player`. Omitted optional fields remain omitted in the pure transition. Stale DTO identity can appear in event metadata while canonical row identity is retained. |
| Root late callback | These two callbacks close over the rendered `state`. After a newer canonical projection, a captured older callback still attempts a save derived from the older state, including its earlier history/occupancy. A newly rendered callback checks current occupancy. The test observes the attempted whole-state envelope with a mocked successful response; it does not establish that a stale real server CAS would commit. |
| Large retained history | A synthetic multibyte ledger note puts complete state above 2,000,000 UTF-8 bytes; pure movement preserves its contents and financial-array references. The Root boundary fixture stays small and deliberately observes the existing legacy save envelope. This is not a new bounded transport demonstration. |

No new active-only guard, per-human staff authorization claim, profile fallback, clock coalescing, game migration, or malformed-state repair policy is introduced. A subsequent strict server command must derive canonical entities and compare relevant source/target/session bindings while retaining these ordinary domain effects; any intentional change to the characterized closed/missing/duplicate/stale-context tolerances needs explicit review.

## Verification

Commands below were run from the isolated worktree through the memory-only runner.

| Check | Result |
| --- | --- |
| `node out/run-m5-isolated-check.mjs baseline`, before adding characterization | PASS: 3 files, 41 tests. Existing seating, player-session, and actual Root table-transition suites. Log: `out/m5-before-characterization.log`. |
| `node out/run-m5-isolated-check.mjs focused` | PASS on its first run: 5 files, 73 tests. Adds 26 pure helper and 6 actual Root tests. Log: `out/m5-focused-first.log`. |
| `node out/run-m5-isolated-check.mjs types` | PASS: renderer TypeScript, root test TypeScript, Electron check-JS, API check-JS. Log: `out/m5-types-first.log`. |

The initial incremental artifact application passed Git's check but its raw-hash comparison failed because Git wrote CRLF; all three LF-normalized texts were identical. Reapplying with explicit `core.autocrlf=false` and `core.eol=lf` was required for the final raw-byte artifact check. No source or test expectation was changed to address this packaging issue.

`npm run verify`, a renderer/distribution build, API-wide tests, packaging, production validation, and release publishing were not run in this characterization-only preparation, as explicitly scoped. This record is not overall completion or release readiness. No commit, staging, push, tag, or publication was performed.

The next phase requires review of this passing characterization before extracting movement primitives or designing/registering commands. Full-state storage rewrite costs, remaining move/exit workflows, history normalization/query transport, privileged operations, and the broader mutation inventory are still outstanding.
