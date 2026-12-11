# Session movement staff controls

This is an additional vertical slice of the resilient-sync goal, not retirement of whole-venue saves. `session.move` and `session.seat.correct` join the five earlier command types. Both require online admission and separate default-off tenant flags. Other mutations retain the compatibility bridge until their own command boundaries are implemented.

The actual Root routes single-field seat corrections and moves through the current command session before considering the legacy callback. Sticky known command types cannot fall back after a flag is disabled. A verified never-used disabled type preserves the characterized legacy path. The current account binding is checked before either branch; an old completion cannot overwrite a newer account's notice or save status.

The clicked player, source/target table, visible seat and allocation capacity are observed before admission. A changed visible lifecycle, table identity, game or capacity stops admission for review. Unrelated timer, money and occupancy changes are handled by the server's entity checks and allocation rules. The command factory separately binds the exact verified raw allocation context, including absent raw seat fields. It never treats normalized UI values as proof of raw persistence.

Table controls wait for canonical confirmation. A pending move retains its selected target across closing and reopening; a pending correction retains the displayed canonical seat. Staff can close the details or use another player. Cancelling or rejecting the original operation retains its input and audit record. No movement retry manufactures a new intent or silently rebases the original capacity. Closing an older move cannot close another player's newer details.

Pending work shows original targets and offers receipt recovery/cancellation. Permanent conflicts retain the original command for review without an automatic retry or conversion to a snapshot. The connection indicator remains available in both management and immersive table views. Publication delay is separate from management confirmation.

## Checks and limits of the evidence

The initial eight-file UI run passed 137 tests after fixing two actual issues: feedback was absent when a player had no money controls, and a legacy void movement callback was incorrectly treated as a failed typed result. The feedback is now visible in that case; the immediate-success adapter is restricted to present legacy positional callbacks. Financial callbacks retain their existing failure semantics. An initial new selector and a mock's omitted snapshot completion method were also corrected; original assertions were preserved.

The new actual-Root orchestration tests exercise bounded method arguments, raw-versus-painted seat values, stale observations and account changes, canonical-only projection, publication delay, independent financial updates, flag routing and zero snapshot posts with retained non-telemetry history above 2 MB. Existing legacy behavior remains characterized. The later required allocation-capacity scalar was added to three typed pending-panel fixtures without changing their assertions. Final integrated Root verification passes all 13 gates at exit 0, with 343 unit files / 3,545 tests and 16 existing skips. The initial route-source assertion failure and strengthened two-boundary correction are recorded in the ledger budget record.

The isolated runtime scripts and their results are recorded separately in the movement runtime record. This document does not claim production validation, actual CI execution, migration completion, or release readiness.
