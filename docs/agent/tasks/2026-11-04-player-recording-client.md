# Player recording: client core handoff

This incremental slice extends the existing encrypted command journal from `waitlist.arrive` and `profile.checkIn` to `player.seat`, `session.time.purchase`, and `session.buyIn`. Work is isolated to `out/player-recording-integrated`; the M3 checkout is unchanged. This record describes the client core, not a production rollout or completion of history normalization.

## Authority and observation

The three new operations persist a bounded immutable command and a pending marker together. Pending markers do not change seats, player sessions, timer values, buy-ins, fees, ledger entries, or table events. Financial or seating effects appear only after a verified ordered feed or authoritative checkpoint adopts the server result. A committed ACK alone is insufficient. Publication remains a separately reported observation.

The envelope and exact deltas follow [the frozen server declarations](../../../apps/api/src/shared/managementRecordingCommandTypes.d.mts). [Recording validation](../../../src/app/persistence/commands/recordingProtocol.ts) rejects extra authority fields, invalid own-property presence, mismatched operation/account/entity bindings, oversized notes, unsupported semantic no-ops, and contradictory row bindings. The union leaves the original two serialized command and projection shapes intact.

A source-grounded legacy-name counterexample showed that club-entry interest creation preserves raw outer spaces in `profile.name`, while seating trims the new player-session name. Decoder and projector checks now compare that raw name's trimmed value without changing the canonical profile or interest. Both incorrect checks failed independently before this fix; actual server-transition decoder/projection cases pass afterward. No API normalization or migration was introduced.

Three additional protocol counterexamples also failed before correction: array-coerced interest status, array-coerced table output status, and a bound seat receipt dropping an original non-null interest target. Statuses now require primitive enum strings, and a retained non-null interest requires its matching updated delta. These checks agree with the API/Electron contracts and preserve the valid producer exceptions above.

The shared decoder received the same bounded primitive-enum correction for original arrival/profile preconditions, original arrival before-projections, terminal conflict codes, and receipt publication status. Five malformed-array cases failed before correction. A sixth counterexample rejected contradictory legacy `noop: true` plus an effect delta while preserving both valid original shapes: a semantic noop without a delta, and a regular committed delta. Failure, retry, authentication, and immutable operation semantics are unchanged.

[Recording intent helpers](../../../src/application/management/recordingIntents.ts) read only canonical profiles, interests, tables, player sessions, and the global hourly fee. They neither scan nor serialize retained accounting history. Exact absent timer fields matter: renderer normalization adds defaults that the server did not persist. A raw basis is therefore captured only from `authoritative: true` checkpoints before renderer normalization and advanced through ordered typed deltas. Non-authoritative offline/update-preservation caches cannot authorize a new financial observation. They retain existing immutable commands and permit safe offline arrival. A later authoritative reload requires review and another explicit submission, rather than silently repricing an earlier attempt.

The complete narrow recording command is captured synchronously before capability/admission/catch-up awaits. A price, lifecycle, binding, or timer change during those awaits reaches the server as the original observation and conflicts. No automatic rebase changes the charged amount or purchased time. Intent constructors remain pure; the controller performs strict protocol validation before any admission, network request, or local write.

## Admission, durability, recovery

[The session](../../../src/app/persistence/commands/session.ts) requests five capabilities, accepts a valid older recognized subset, and sends feed requests only for the confirmed recognized types, including disabled types needed for recovery. Unknown permission denies new recording admission. Previously enabled or persistently known recording types keep typed routing after disablement, unknown negotiation, receipt compaction, import, or restart. They cannot fall through to an unreceipted legacy financial snapshot.

The session acquires a synchronous per-profile or per-player-session admission lock before its first await, so a local double-click during negotiation cannot create distinct financial intents. Locks release after the first attempt. Separate completion waits do not occupy transport workers. The controller retains its two-worker limit; independent buy-ins against the same unchanged session remain independent immutable operations. Seating against one table has ordered dependencies; a preceding terminal conflict/cancellation does not block another profile indefinitely. Overlapping profile/interest/time intents are rejected or ordered narrowly.

All existing storage limits remain unchanged: commands 16 KiB, events 8 KiB, feed pages 256 KiB/50 events, global pending intents 1000 and global encrypted storage 16 MiB across at most 32 scopes, canonical proofs 500, completed local receipts 128. Pending recording projections use distinct operation keys. No unsent command is evicted. AES-GCM context binding still includes the hashed account/principal scope and record key. Original arrival-only metadata without type knowledge and the two-type profile metadata remain readable without rewriting original command payloads.

Review replacement uses the existing server terminal fence and one journal transaction for old cancellation plus new command/projection/counters. Failed fresh admission or local quota leaves the original review row recoverable after restart. Protected imports preserve IDs, require same-account/principal validation, and require authenticated receipt verification before replay or confirmation. Privacy receipts require current checkpoint recovery and never reapply an old private delta.

## Session API and UI proof

The lazy session exposes:

- `seatProfile({profileId, tableId, requestedSeatNumber?, initialTimeMinutes?, initialBuyIn?, operationId?})`;
- `purchaseTime({playerSessionId, minutes, operationId?})`;
- `recordBuyIn({playerSessionId, amount, note, operationId?})`;
- `waitForRecordingOutcome(operationId)` and the Root-owned `requestRecordingAction(submit)` adapter.

Submission returns `{queued: true, provisional: false, operationId, confirmed, serverCommitted, noop, conflict?}` after the first attempt. A separate wait returns `{confirmed, serverCommitted, cancelled, conflict, error?}`. Confirmation requires a verified applied receipt covered by this live window's canonical cursor, with snapshot adoption clear. Account change/disposal resolves a waiting screen as unconfirmed and retains protected intent. Cancellation/conflict retains form input.

[The completion observer](../../../src/app/persistence/commands/recordingOutcomes.ts) tracks only this live screen's original submissions for `onRecordingConfirmed({operationId,type})`. Imported/other-device records never fire that callback. Local waits and original observations are bounded by the pending limit; completed handoff results are capped at 128 and expire after 60 seconds. A coalesced bounded timer retries transient protected-read failures while work is observed. Projection waits for a fresh inspection pass when an older read was already running. Failed projection-only receipt inspection prevents compaction and retries local observation without downloading another checkpoint. Completion is delivered before completed receipt compaction.

The only `src/main.tsx` changes owned by this client artifact are the optional capability/feed `supportedTypes` declarations in the preload interface. Root owns the business/UI integration and its draft-generation fences. Backend and Electron artifacts remain separately reviewed.

## Verification record

Checks use the allowlisted local environment in `out/run-isolated-check.mjs`: Firebase memory adapter, sync disabled, local unreachable API defaults, no ambient service credentials. No hosted endpoint, secret, build, deployment, commit, or publication was used for this client task.

- Initial four-project TypeScript passed before new test additions.
- Final old/new command-core preservation passed 18 files / 196 tests, including all 74 new protocol/intent/projector/controller/journal/session/observer/capability cases. This covers distinct-clock/cross-game effects, stale coalesced reads, compaction-read failure, strict pre-admission rejection of invalid financial input, legacy raw-name parity, strict seat bindings, the five shared primitive-enum cases, and contradictory legacy noops. The session test fixture waits for the controller's actual ready admission rather than an earlier mode notification.
- The serialized preservation run passed 27/28 files and 262/265 tests. Its three failures were Root-owned desktop fixture assumptions about the extracted lazy seat-picker JSX: the actual button was not awaited and captured-action searches traversed the earlier inline tree. Root was notified with the exact log and owns those fixture updates. Command-core, old arrival/profile recovery/import, and unchanged controller capacity cases passed.
- An earlier parallel preservation attempt hit the unchanged 20-second limits of two 1000-command tests because the generalized enqueue scanned every encrypted arrival. The implementation now uses the original indexed arrival path unless competing command types require the bounded intent scan. The unchanged full controller file subsequently passed 36/36 tests serially in 17.24 seconds; thresholds were not changed.
- Final focused and four-project TypeScript results, source hashes, and incremental patch hashes are recorded in the adjacent ignored `out/m4-client-next.manifest.json`. Parent owns full repository verification, renderer budgets, browser/Electron integration, and release authorization.

This migration is limited to the five typed operations. Other management mutations still use the existing checkpoint bridge and must obey its per-window CAS and pending-command admission barriers. Active working state still contains retained history; separate bounded history normalization/query work remains necessary.
