# Lazy picker context derivation

The latest correct M4 on-disk fixture bundle measured 613616 raw bytes and 190140 gzip bytes, failing the unchanged 620000/190000 initial-renderer limits. No API or UI runtime started. This narrow follow-up defers the remaining optional picker context work; it makes no claim that the budget passes before the next measured build.

Before editing, exact raw baselines for Main, the picker, its component tests and the actual Root recording fixture were copied and hashed in `out/m4-picker-context-baseline.json` and `out/m4-picker-context-baseline-files/`.

Passing current-runtime characterization covered the selected active table, missing/Closed/Failed-to-Start tables, game-name lookup, missing-game fallback, Time collection, the legacy time-fee flag, explicit Drop collection, and absent/default mode fields. The full three-file query/dialog/Root batch passed 34 tests before extraction. All seven new actual Root context cases retained the same business state and performed no command or API write.

Only Main's `seatPickerSession`, `seatPickerGame` and `seatPickerIsTimeCollection` derivations moved into [the existing lazy picker](../../../src/components/SeatPickerDialog.tsx). Main supplies `tables={state.sessions}` by reference alongside the existing narrow four-collection query state, and no longer supplies the three derived props. The child returns `null` when its selected table is missing, Closed or Failed to Start, before querying profiles or games. Existing draft data remains unchanged.

All three initializer token streams are identical to the prior implementation except for the explicit `state.sessions` to `tables` alias. Exact token hashes are recorded in `out/m4-picker-context-token-proof.json`. The frozen [candidate-query helper](../../../src/components/seatPickerQuery.ts) also retains its prior complete-file SHA. Main's complete-file comparison against the captured baseline permits only this context block removal, condition and child-prop change; financial callbacks, routing, quotes, acceptance proofs and mutation gates remain unchanged.

Post-extraction coverage passed 3 files / 37 tests. Three additional direct invalid-table cases prove that the child performs no profile/game query, draft update, or business callback. The captured-callback fixture still passes the original rendered table reference across a later canonical update; Root separately owns the desktop fixture's equivalent adaptation. Existing DOM, inputs, action handlers, focus boundary, recovery boundary and Suspense placement remain unchanged.

Final renderer/test TypeScript, static graph, raw hashes, scope proof and apply-check results are recorded in the separate `out/m4-picker-context-next.manifest.json`. Tests/checks use the allowlisted isolated runner, disabled sync, local unreachable API defaults and the Firebase memory adapter. No service, Vite build, deployment or commit was performed by this task. Parent/Desktop owns the next fresh on-disk budget and browser/Electron validation; a stale bundle must not be reused.

This is a startup deferral of existing UI reads, not a history-scaling or business-policy change. No limits, strings, financial logic, storage shape, or wire contract were reduced or altered to obtain a pass.
