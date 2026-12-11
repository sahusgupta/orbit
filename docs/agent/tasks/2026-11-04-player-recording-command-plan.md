# M4 ordinary player recording: bounded command proposal

Planning only, in the isolated `codex/resilient-sync-profile-check-in` tree. No financial API, domain helper, UI or M3 source changes are made here. This proposal follows the [source discovery and pre-extraction characterization](2026-11-04-player-recording-discovery.md). Existing `profile.checkIn` plus the three types below form the four-core workflow set; they do not cover all management mutations.

The authority remains server-verified tenant `client:write`. There is no claim of API per-human staff authorization. Client staff names/roles are forbidden as authority fields. Existing local staff/session/UI guards remain. Server-derived canonical entities, clocks, receipts and existing outbox provide the operation boundary; these are recording operations, not payment-provider calls.

## Common contract and financial failure semantics

Each strict envelope has `protocol: management-commands-v1`, authenticated `accountKey`, immutable `operationId`, a discriminated `type`, and only that type's listed fields. IDs retain the existing bounded ASCII identifier rule. Complete command JSON is at most 16,384 UTF-8 bytes; the complete committed event including metadata is at most 8,192 bytes, and feed pages remain at most 262,144 bytes. New row/note/name budgets are admission limits, not permission to truncate old records. Source/compressed storage limits remain checked after the transition. No whole venue/history, generic JSON patch, client commit time or client computed charge is accepted.

Preserve one original receipt/fingerprint/cancellation namespace across types. A lost response/restart retries the same immutable operation; receipt lookup precedes new execution/preconditions. Same-ID/different-content fails. Entity conflicts retain their original terminal result. A new operation ID after a timeout is not a retry. Publication delay retries the existing outbox and never repeats financial effects. Cancellation uses the same atomic receipt barrier. Unrelated state CAS changes can retry internally only while the entity preconditions remain valid.

Seat/time/buy-in admission is online-only with fresh per-type capability and authenticated tenant context. Durable local intent precedes the request so lost responses remain recoverable; that intent is neither a seat reservation nor a confirmed financial result. Keep the current in-flight control lock and clear input drafts only after authoritative success. Preserve the current conflict behavior: restore/reconcile canonical state, retain the failed intent for explicit resolution, and never silently regenerate/reapply a financial operation. A repeated separate buy-in operation may be legitimate; do not deduplicate by amount/name/time.

Normal ACK/feed shapes reuse the existing command envelope, original revision/result, dynamic publication status and privacy recovery. Only the three new typed deltas are additive. Unsupported old readers receive checkpoint-required markers. Receipts never advance a client's fully adopted writer cursor. Privacy floors must suppress historical financial/person deltas and reconcile original committed status through a current checkpoint.

## Source-grounded boundary table

| Type | UI -> main -> helper -> persistence | Existing guards/side effects |
| --- | --- | --- |
| `player.seat` | Seat picker, waitlist seat action and Seated Quick Add -> `seatProfileAtTable` / `seatTypedNameAtTable` / `seatInterestAtTable` / `addInterest` -> `seatPlayerInState` -> `commitTableMutation` -> `persist` | Wrapper preparation differs by caller. Core checks open table, duplicate active player and a free requested/automatic slot; appends player session, updates selected interest/table/profile frequency, prepends Check-In and optional Buy-In effects, appends optional time fee. |
| `session.time.purchase` | Floor/Table `PokerTable` time controls -> main `addPlayerTime` -> `playerSessionCommands.addPlayerTime` -> `commitTableMutation` -> `persist` | Finite positive minutes; current session must exist and not be left. Exact elapsed fractions, purchased/remaining time, tick/enabled state, appended fee row and `Merged`/`time added` event. |
| `session.buyIn` | Floor/Table buy-in control -> main `addBuyIn` -> `addPlayerBuyIn` -> `commitTableMutation` -> `persist` | Finite positive amount; draft note is trimmed while explicit override is retained. Prepends a buy-in row and a Buy-In ledger row. The helper trusts its supplied session; the new server boundary must resolve its canonical binding. |

Main `commitTableMutation` rejects a second in-flight local table action and does not automatically replay financial conflicts. Table/Floor controls resolve rows from active `seatedPlayers`; `PokerTable` shows time controls only when time display/collection is enabled, and performs positive-number validation before calling the main callbacks. None of these three callbacks invokes per-staff API authority.

## 1. player.seat

The smallest exact first wire scope is **existing-profile seat-picker seating**, with a stable selected profile. It covers `seatProfileAtTable` without pretending to migrate typed-name profile creation, unlinked waitlist creation, Quick Add or table-start batches. Their exact adapters are listed below for follow-up; they must retain the bridge until migrated.

Proposed exact envelope fields, in addition to the common fields:

```ts
{
  type: 'player.seat';
  source: 'profile-seat-picker';
  tableId: string;
  profileId: string;
  requestedSeatNumber?: number;       // omitted: server picks current free slot
  initialTimeMinutes?: number;        // positive finite if present; zero normalized away by factory
  initialBuyIn?: number;              // positive finite if present
  precondition: {
    tableGameId: string;
    hadActiveInterest: boolean;       // the wrapper's active-interest predicate, not M3 in-club predicate
    interest: null | {
      id: string; profileId?: string; gameId: string;
      status: 'Interested' | 'Confirmed Coming' | 'Arrived' | 'Seated';
      timestamp: string;
    };
    initialTimePrice?: { timeCollection: true; hourlyFee: number };
  };
}
```

The client factory performs the existing seat-picker normalization before durable capture: trim/validate its input, clamp negative initial time to zero as the wrapper does, omit an effectless zero/absent initial time, and reject explicitly supplied nonpositive/nonfinite buy-in. The server accepts the captured canonical form and uses canonical profile data rather than a client profile object/name. `initialTimePrice` is required exactly when positive initial time is requested. It binds the observed effective table time-collection predicate and the authoritative global hourly fee; mismatch conflicts instead of repricing. It is absent when no time is purchased.

The shared preparation resolver must mirror `seatProfileAtTable` exactly: evaluate its active-interest predicate, prepare an Arrived interest if necessary, choose the same-game unique active interest then the unique active fallback, and resolve the actual core helper target if its fallback applies. `precondition.interest` binds that affected existing row, or null if the final transition creates/no-ops it. Do not substitute M3 `isProfileCheckedIntoClub`: that predicate includes Arrived/Seated, while this wrapper's `activeInterestStatuses` includes Interested/Confirmed Coming/Arrived. Historical notes/manual edits are not preconditions unless a rule actually reads them.

Inside the transaction, resolve one canonical table/profile/interest and deletion markers, compare the game/related-interest preparation context, and check the current open-table predicate and slot/capacity. Enforce the existing one-active-player-session condition across tables. Requested-slot occupancy is checked atomically; absent slot chooses the current first free one. No expected occupancy hash, seat count, global revision or profile-wide financial total is required. Different profiles/free slots can proceed; Forming -> Running promotion by another seat is compatible. Paused/open handling follows the existing helper, not a new rule. A separate operation encountering an already seated player conflicts; it cannot silently discard a requested initial financial effect as a noop.

Proposed bounded delta:

```ts
{
  type: 'player.seat';
  playerSession: NewPlayerSession;
  table: { id: string; gameId: string; seatsFilled: number; status?: GameStatus; startedAt?: string };
  profile: {
    id: string; gameId: string; gamePlayCount: number; mostPlayedGameId: string;
    preferredGames: { ensureGameId: string; deduplicate: true };
  };
  interest: null | { mode: 'created' | 'updated'; record: SeatInterestEffect };
  buyIn: null | NewBuyInRow;
  ledger: [NewCheckInRow] | [NewBuyInLedgerRow, NewCheckInRow];
  timeFee: null | NewTimeFeeRow;
}
```

`NewPlayerSession` is exactly the new helper row: id, canonical playerName/profileId/gameId/tableId, chosen seatNumber, seatedAt, timePurchasedMinutes, timeRemainingMinutes, lastTimeTickAt and timeFeeEnabled. It has no invented timeCreditAppliedMinutes, leftAt or manual edits. Table fields are current absolute count plus only changed status/start fields; no configuration/history is sent. The profile counter value is absolute for the seated game, with the server-derived most-played game. The preferred-game instruction is a fixed, typed set operation, reproducing `Array.from(new Set([...old, gameId]))` through a shared projection primitive; do not send an arbitrarily growing preference/count map or lose pre-existing dedup behavior.

An updated interest effect contains identity/game plus only changed status/profileId/timestamp and newly filled lifecycle/constant-note fields from preparation/seating. Omit old notes/manual edits/playerName and unrelated metadata. A created interest contains only the bounded newly created record. Financial rows are exact new persisted rows; preserve ledger order Buy-In before Check-In and old history afterward. Append the optional time fee, prepend buy-in/ledger rows and append the new player session. Do not add a table event here: the core seat helper does not create one.

The profile-picker wrapper calls a preparation clock even if unused, then the core helper's seat clock. A newly prepared interest consumes an ID before the core player-session/financial IDs. Preserve these invocation/order facts when extracting the wrapper. Core seating itself uses one timestamp and IDs in order: player session, optional buy-in, optional Buy-In ledger, Check-In ledger, optional time fee. The server clock is authoritative; original results preserve the actual committed timestamps/IDs on retry.

### Remaining seat callers

| Caller | Required distinct preparation/effect before it can use commands |
| --- | --- |
| `seatTypedNameAtTable` | Trim typed name, resolve the current first matching profile or build one with current defaults, then seat. User-entered display spelling can differ from stored canonical profile name. No profile-picker Arrived-interest preparation is performed. New profile IDs/default dates need exact characterization before a bounded composite. |
| `seatInterestAtTable` | Reload the interest; resolve/link/create its profile. An explicitly selected or first open target may seat it. If no target exists, the current path sets Seated status without creating a player session: this needs a distinct status-only command/retained bridge, not a false seat confirmation. |
| Seated `addInterest` / Quick Add | Validate game/table choice and optional requested seat/buy-in, resolve/create profile, seat using trimmed input display name and user note or Quick Add default. No initial-time purchase is currently supplied. |
| `startSessionWithPlayers` / `startTableWithPlayers` | Prepare missing profiles, capture its own start clock, loop selected interests with partial skips, update table status/count and append a Started event. A separate bounded batch must preserve those atomic/partial semantics; independent seat requests plus a stale snapshot are not equivalent. |

## 2. session.time.purchase

Proposed exact fields:

```ts
{
  type: 'session.time.purchase';
  playerSessionId: string;
  minutes: number;                    // positive finite; fractional minutes preserved
  precondition: {
    session: { profileId?: string; tableId: string; gameId: string; seatedAt: string; leftAt?: string };
    timer: {
      timePurchasedMinutes?: number;
      timeRemainingMinutes?: number;  // persisted base, NEVER rendered elapsed balance
      lastTimeTickAt?: string;
      timeFeeEnabled?: boolean;
      timeCreditAppliedMinutes?: number;
    };
    price: { hourlyFee: number; timeCollection: boolean };
  };
}
```

Optional observation fields have exact presence semantics: absent is distinct from zero/false, and no null/undefined coercion may change the fingerprint. `leftAt` binds the observed lifecycle; the existing time helper independently rejects a left session. No whole table/profile object, computed elapsed time, client clock, charge amount, total ledger balance or global revision is sent.

Resolve the canonical session uniquely and compare every listed binding and persisted timer/credit field. A different purchase/pause/credit/correction on the same session conflicts; independent sessions proceed even at the same table. Wall-clock passage alone does not change persisted observations and is not a conflict. Compare the observed authoritative global fee and effective collection mode; a changed rate/mode conflicts instead of silently changing the intended price. Profile saved-credit balance is not read or consumed by this helper and is excluded. Table occupancy/status/history are not preconditions; the event's playerCount is derived from current state.

The server uses canonical current session state, exact elapsed milliseconds, and its clock. It must preserve the current paused-timer handling and fractional-minute calculation; displayed rounding is not mutation arithmetic. Proposed delta is:

```ts
{
  type: 'session.time.purchase';
  session: {
    id: string; profileId?: string; tableId: string; gameId: string;
    timePurchasedMinutes: number; timeRemainingMinutes: number;
    lastTimeTickAt: string; timeFeeEnabled: true;
  };
  timeFee: NewTimeFeeRow;
  tableEvent: NewTimeAddedEvent;
}
```

Use absolute resulting timer values, not increments vulnerable to replay. The exact fee row is id/playerSessionId/tableId/gameId/playerName/minutes/amount/timestamp. The table event remains persisted type `Merged`, reason `time added`, with id/gameId/tableId/timestamp/current playerCount, optional profileId and the existing note wording. Do not rename its persisted type during transport work. Both are appended. There is no new player ledger, profile credit or table mutation. Existing helper order is milliseconds clock, ISO clock, fee ID, event ID; use the same authoritative resulting timestamp for its two rows.

The effective fee is currently `settings.defaultHourlyFee`, even when the game's configured profile fee differs. The server computes `(minutes / 60) * fee` with existing numeric semantics, without introducing cents rounding. The protocol's observed-rate comparison is an intent precondition, not a client-selected price override.

## 3. session.buyIn

Proposed exact fields:

```ts
{
  type: 'session.buyIn';
  playerSessionId: string;
  amount: number;                     // finite and >0; existing fractions preserved
  note: string;
  precondition: {
    session: { profileId?: string; tableId: string; gameId: string; seatedAt: string; leftAt?: string };
  };
}
```

Resolve the canonical session and its observed identity/lifecycle binding; derive playerName and row identity fields from it, not a stale client DTO. A missing/moved/relinked/closed-after-observation session conflicts. Do not compare accumulated buy-in totals, timer fields, unrelated balances, table occupancy or global revision. Two independently authorized buy-ins for the same unchanged session can append successfully with distinct stable IDs. Matching amount/note is not semantic duplication; only operation identity controls replay.

For policy parity, the proposed observation can explicitly contain an already observed `leftAt`, because the current buy-in helper permits that supplied lifecycle. Ordinary active UI rows omit it, so a later close conflicts. Tightening this type to active-only is an explicit policy decision rather than a hidden extraction change. A vanished session is a canonical identity failure, not permission to post against an arbitrary stale DTO.

Proposed delta is `{type: session.buyIn, buyIn: NewBuyInRow, ledger: NewBuyInLedgerRow}`. Both exact rows contain id, optional canonical profileId, canonical playerName/tableId/gameId, supplied amount/note and server timestamp; the ledger also contains type Buy-In. Prepend each once by its stable ID. Preserve the helper's ID -> ISO -> ID -> ISO invocation order, including potentially distinct row timestamps. No timer, profile, table or provider effect is added. Preserve normal UI note trimming at capture while retaining the current explicit-override semantics; the immutable submitted note is fingerprinted, not renormalized during retries.

## Decisions and hardening kept separate

1. Closed/Drop tables with active time sessions and explicitly observed closed-session buy-ins are characterized helper behavior. This plan preserves it and detects changes from the observed context. Any blanket active-table/time-mode/active-only restriction needs its own approved policy and tests.
2. Explicit seat-interest IDs can currently refer to another game/status; profile/name lookup and ambiguous legacy references differ by wrapper. The first stable-profile picker slice must reuse exact preparation, while changing eligibility or name ambiguity rules is separate hardening. No duplicate/history cleanup is proposed.
3. Active legacy table sessions without integer seat numbers, malformed timer/date/rate values and duplicate stable IDs need explicit fail-closed/recovery rules. Do not coerce, reassign seats, round money or erase history to make transport pass. Current normal valid-state behavior is the baseline; production prevalence remains unverified.
4. Per-human privileged staff proof and protection of staff-admin state remain a separate authorization gap. Tenant operational authority suffices for this approved ordinary recording scope; client attribution never grants a role.
5. Profile creation, status-only waitlist seating and bulk table start remain named coverage gaps until their composite workflows migrate. Cash-out, saved-credit corrections, table merge/close, memberships, tournaments, settings/import/undo and all remaining paths still prevent a whole-state-retirement claim.

## Extraction and verification order

First share exact collection/time primitives, then seating/recording helpers with precise declarations and renderer delegation. Do not import broad reporting/operations composition into the API. Reuse M3 relationship/interest primitives. Before adding more service copies, characterize and extract the common receipt/cancel/CAS/privacy/outbox runtime as a separately reviewable refactor.

The existing [seven new recording characterization cases](../../../src/application/management/playerRecording.next.characterization.test.ts) plus seat/session tests passed 35 tests before any extraction; staff/time/collection tests passed 12 more, and test TypeScript passed. The proposal itself only inspected source and wrote this document; no services, builds or new runtime checks were invoked for this planning task. Future validation must cover independent slots/sessions/buy-ins, same-slot/profile conflicts, altered timer/rate, exact ID/clock/ledger order, >2 MB retained history, large unchanged metadata, cancellation/lost responses/restarts, wrong tenant/privacy, permanent failure and publication delay. Run final integrated repository checks before enabling any type.
