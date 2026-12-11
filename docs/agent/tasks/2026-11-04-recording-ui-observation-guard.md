# Recording UI observation guard

Date: 2026-11-04. Targeted M4 correction in isolated `out/player-recording-integrated`, branch `codex/resilient-sync-player-recording-integration`. This record and its incremental artifact cover only the lazy action guard, its tests, and the Session method forwarding hunk. Root owns Main/UI wiring separately. M5 characterization remains frozen; this is not overall completion or release readiness.

## Characterized gap

The rendered [Root callbacks](../../../src/main.tsx) receive a `PlayerSession` from the displayed [FloorView](../../../src/components/FloorView.tsx) or [TableView](../../../src/components/TableView.tsx), but previously forwarded only its ID. [Session](../../../src/app/persistence/commands/session.ts) correctly captures raw canonical binding/timer/price before asynchronous admission. That protects changes after capture; it does not show that the operator saw those canonical values before clicking.

The characterization added to [recordingAction tests](../../../src/application/management/sync/recordingAction.test.ts) uses the actual [intent builders](../../../src/application/management/recordingIntents.ts), existing synthetic recording fixtures, and pure server transitions. An old displayed active session can supply its ID after the current raw session has moved or closed. The new factory then binds that newer row and the existing server transition legitimately accepts it, including the deliberately supported closed-session buy-in. A displayed hourly fee of 12 followed by a canonical fee of 24 before builder entry similarly permits a 30-minute charge of 12 instead of 6. This is a UI-intent gap, not a bypass of server CAS or tenant validation.

These three characterization cases passed against the old action implementation before the guard was added. They retain a no-observation compatibility invocation so they continue documenting why ID-only admission is insufficient.

## Small internal contract

[recordingObservation](../../../src/application/management/sync/recordingObservation.ts) exports `RecordingActionObservation`, re-exported from [recordingAction](../../../src/application/management/sync/recordingAction.ts). `requestRecordingAction(submit, observation?)` accepts it as an optional second internal argument. This does not change HTTP, IPC, command envelopes, journals, receipts, or persisted data. Older direct invocations remain compatible; the UI must supply its original displayed observation.

| Type | Observation |
| --- | --- |
| `session.buyIn` | `{ type, playerSession }`, with session ID, table/game/profile binding, seatedAt and leftAt. No totals, occupancy, timer or fee dependency. |
| `session.time.purchase` | `{ type, playerSession, hourlyFee, timeCollection }`, with the same lifecycle fields plus persisted purchased/remaining/credit minutes, tick timestamp and timer-enabled meaning. |
| `player.seat` | `{ type, tableId, gameId, timeCollection, hourlyFee? }`. The UI includes fee only when actually purchasing positive initial time. Table status and occupancy are not observation preconditions. |

The action first rejects an already-stale account before reading canonical values or invoking submission, and retains its existing post-await account fence. The guard compares the displayed observation with `session.getCanonicalState()` synchronously, immediately before invoking the submission factory, without an intervening await. The existing factory then captures raw own-property presence unchanged. Timer comparison follows the existing [renderer normalization](../../../src/domain/state.ts): purchased/remaining default to zero, credit defaults/clamps to nonnegative zero, tick defaults to seatedAt, and enabled preserves the existing legacy fallback. It does not derive elapsed wall-clock time or normalize the whole retained venue history.

A mismatch returns `ok:false`, `status:'preflight-rejected'` with exactly:

> Room values changed; review the current player and price.

Submission is not called, so the guard does not enqueue an operation, create a receipt, retry, reprice, or fall back to legacy persistence. The existing action result keeps caller input available. A missing canonical getter or undefined canonical state with a supplied observation fails the same way. Existing confirmation, pending-work, conflict, cancellation and publication behavior remains in place after successful observation admission.

Matching explicitly observed closed-session buy-ins remain permitted. Independent buy-in appends, unrelated occupancy, and Forming-to-Running promotion with independent seats do not invalidate these observations. [Observation tests](../../../src/application/management/sync/recordingObservation.test.ts) also verify ambiguity rejection, raw optional-field preservation, legacy timer meanings, and the absence of whole-state/count/totals comparison.

## Baseline, isolation and verification

Before editing, the three existing owned files were copied to ignored `out/m4-recording-observation-baseline/`, with raw SHA-256 values in `out/m4-recording-observation-baseline.json`. The Session change is restricted to its action import/type and one forwarding method. New files are the pure observation module, its tests, and this record. The incremental artifact is relative to those captured files, not HEAD or the larger M4 diff.

The ignored `out/run-recording-observation-check.mjs` uses the existing OS-whitelist helper and pins `NODE_ENV=test`, `ORBIT_FIRESTORE_MEMORY=true`, API selectors at `http://127.0.0.1:9`, and Firebase sync disabled before imports. A child asserts memory-test database mode before test/application imports. No hosted service, credentials, service process, build, or packaging command was used.

| Check | Result |
| --- | --- |
| `node out/run-recording-observation-check.mjs baseline` before guard implementation | PASS: 2 files / 21 tests, including 3 new actual-domain counterexamples and the existing 8 Session tests. Log `out/m4-recording-observation-before.log`. |
| `node out/run-recording-observation-check.mjs focused` | Initial PASS: 4 files / 55 tests. After undefined-context and entry-fence coverage, final PASS: 4 files / 57 tests (action 22, observation 23, Session 8, intents 4). Logs `out/m4-recording-observation-focused.log` and `out/m4-recording-observation-focused-entry.log`. |
| `node out/run-recording-observation-check.mjs types` | Initial run: renderer/Electron/API PASS, root-test TS failed because the existing Root harness returns `AppState \| undefined`. The action interface was corrected to permit absence and reject observation admission safely; no assertion or test was weakened. Subsequent run PASS: all four projects. Logs `out/m4-recording-observation-types.log` and `out/m4-recording-observation-types-final.log`. |

The entry-fence test was added while the subsequent type run was underway; other agents were also wiring Main and the hook. The final focused test run covers the completed guard files, but a fresh renderer/test type run after that wiring freezes is still the integrated type gate. The parent coordinates that check; the intermediate four-project pass is not presented as final integrated release verification.

No full verification, renderer/distribution build, API-wide run, commit, staging, push, deployment, or release publication was performed for this targeted subtask. Root's separate integration must demonstrate actual stale UI callbacks supply the original observation, reject before admission, and retain their forms.
