# Resilient management sync

## Completion boundary

The November 3, 2026 incident handoff has two milestones: an emergency whole-state continuity bridge, then durable domain commands and bounded catch-up. The bridge is recorded separately at commit `b59a923`. The command slices integrate `waitlist.arrive`, `profile.checkIn`, existing-profile picker seating, ordinary time purchases and ordinary buy-ins through durable local intent, authoritative domain validation, original receipts and ordered catch-up. Arrival/profile and the recording slice passed their repository gates; the recording slice also passed isolated IPC/browser/Electron failure flows. **Whole-state saves are not retired; the command redesign is not complete.** A published artifact does not prove that an installed venue upgraded or that its data was validated.

The authority remains the [existing API transaction and publication outbox](AUTHORITATIVE_STATE.md). There is no second datastore, Electron authority, independent Firebase writer, history pruning, or financial last-write-wins policy.

## Write paths

| Path | Boundary |
| --- | --- |
| Desktop business actions, imports, settings, undo | Arrival and supported profile check-in use the protected command journal and trusted preload/main bounded transport. Other actions retain renderer admission, encrypted pending snapshot and negotiated checkpoint transport. |
| Browser | Arrival and supported profile check-in share the transactional protected command journal/controller. Other supported operational snapshots use protected IndexedDB checkpoint storage. The ordinary browser snapshot cache remains memory-only. |
| Legacy clients/API | Existing bounded `POST /state` and compare-and-swap revision semantics remain. New clients never send an oversized envelope through that parser. Installed legacy executables still require a real upgrade. |
| Embedded HTTP | Health, non-authoritative player snapshot and reports. It has no management `/state` authority or relay. Configure browser `VITE_ORBIT_LOCAL_API_URL` to the compatible API. Report limits now count UTF-8 bytes. |
| API-generated changes | Existing payment, membership, player, self-check-in, tournament, recovery and deletion endpoints use the same `saveState` transaction. |
| Publication | The existing durable outbox retries the exact committed revision. Protocol-v2 child writes precede the parent commit marker. Publication failure never repeats the business action. |

## Checkpoint protocol v1

All routes use the existing authenticated `/state` boundary. Authenticated identity binds the tenant; supplied accounts and decoded state must match it.

1. `GET /state/capabilities` advertises `checkpoint.protocol = checkpoint-v1` and fixed budgets.
2. `POST /state/checkpoints` takes `protocol`, `accountKey`, stable `mutationId`, `expectedRevision`, exact UTF-8 `sourceBytes`, `chunkCount`, and lowercase SHA-256 `sha256`. It returns deterministic upload `id`, received indices and expiry. Identical manifests resume; changed content under the same identity fails.
3. `POST /state/checkpoints/:id/chunks/:index` takes account binding and base64 `data`. Reordering and identical duplicate chunks are allowed; changing an acknowledged chunk fails. Partial uploads never replace authoritative state.
4. `POST /state/checkpoints/:id/finalize` verifies lengths/checksums, fatal UTF-8 decoding, JSON/state validation, tenant, expiry and revision. Server-owned fields and privacy tombstones are preserved **inside** the state transaction. State, header, fingerprinted receipt and outbox commit together. Lost responses replay the original receipt.
5. `GET /state/checkpoints/:id?accountKey=...` reports progress. Begin can return a committed result after staging cleanup.
6. `GET /state/checkpoint/:accountKey` returns a header-only recovery manifest without reading/decompressing state chunks. An exact `knownRevision` query returns `notModified`; clients reuse only a previously verified canonical copy. `GET /state/checkpoint/:accountKey/:revision/chunks/:index` returns bounded raw-source chunks for changed revisions. Clients verify tenant, pinned revision, exact bytes and complete-source checksum before hydration. Privacy invalidation rejects older pinned revisions.

Transfer uses identity JSON; clients cannot submit compressed data. Recovery bounds existing gzip output. Legacy account receipts retain their characterized semantics; checkpoint receipts opt into content fingerprints and an internal namespace. The selected transport is persisted before the first request, so an ambiguous legacy request cannot become a different checkpoint operation after an API upgrade.

One active upload slot per tenant bounds resource use. A different active upload receives retryable 429. Newly accepted chunks renew a 60-second idle lease; status requests, begin retries and duplicate chunks do not. An idle upload can be replaced; its original client's durable source remains recoverable. Generation-fenced cleanup uses small batches, preserving concurrent new chunks and Firestore's transaction-size limit.

## Local durability and confirmation

Desktop identity, expected revision, source hash, transport and state are committed together in the existing OS-encrypted cache through a flushed temporary file and atomic replacement. Reads, updates and later saves cannot replace unresolved intent. Only matching acknowledgements clear it. Restart retries the same operation/revision. Fresh credentials may authorize replay only for the same tenant. Unavailable API and confirmed missing account are distinct; only a confirmed missing account permits initialization from cache.

Browser IndexedDB transactions store AES-GCM ciphertext under a non-extractable origin key. Confidential operational data is encrypted. Pilot bearer keys, login/PIN salts and verifiers, and the self-check-in capability value are omitted from the durable projection. Replay requires the original authenticated account/credential binding, rehydrates restricted values in memory, and verifies the original full-source hash. Credential changes, missing keys, corruption and quota failures retain existing intent and fail closed. Storage access is not authentication. Never clear app/site data as recovery.

`ok: true` means authoritative server commit. `pending: true` means this exact attempted projection is durably retained locally and provisional. It never means server acknowledgement. New incompatible actions cannot replace it. The renderer keeps provisional intent and separates management commit from player publication. Background confirmations must match the exact source hash; a late acknowledgement cannot confirm a newer view.

Polling adopts the complete canonical state corresponding to the writer revision, rather than advancing the revision while merging selected collections. Only the currently authenticated pilot context and an unchanged locally verified staff selection survive that adoption. This prevents a later snapshot from erasing unrelated server changes. After a background acknowledgement following an outage, admission remains gated until that canonical read; the existing failure backoff can delay reconciliation for 60 seconds to five minutes. This is a known recovery responsiveness limitation. Do not clear admission or advance the writer revision from the acknowledgement alone.

Canonical checkpoint adoption rejects an unverified or older session revision before mutation. Accepting normalized renderer state invalidates both raw recording and movement observations and aligns their revision cursor; the next affected command must reload and review authoritative raw fields. A stale checkpoint or failed journal adoption must retain Main's recovery holds and the browser writer revision. This does not promise rollback of every staged in-memory session value after arbitrary storage failure.

Authenticated browser polls pass the captured current account's access explicitly, including the first read before any save. The adapter rejects mismatched account context before requests or pending recovery work; credential renewal takes effect on the next poll. Conflict recovery uses the captured source account too. Credentials remain transient, and canonical acceptance retains its separate ownership and revision checks.

| Action class | Bridge offline policy |
| --- | --- |
| Inspect loaded room/history; preserve a recovery copy | Available from explicitly non-authoritative cache. |
| Seats, sessions, balances, accounting corrections | No confirmed offline result. One durable provisional snapshot can remain pending; incompatible new work is rejected. This cannot guarantee global occupancy/balances across disconnected devices. |
| Payments, identity, SMS/email or other external effects | Existing online authorization/provider idempotency rules apply; a state transaction does not include a provider call. |
| Browser credentials/PINs | Online credential-safe transfer; restricted values never enter its local journal. |
| Expired authentication | Retain intent and pause; authenticate the original tenant before replay. |
| Validation/revision conflict | Retain intent and stop automatic replay; reconcile explicitly instead of overwriting financial/shared state. |

## Budgets and measurements

| Resource | Limit |
| --- | --- |
| Complete UTF-8 source | 33,554,432 bytes, checked again after server-field preservation |
| Raw chunk/count | 262,144 bytes / at most 128 |
| Complete checkpoint request | 400,000 JSON bytes, including base64 and metadata |
| Authoritative compressed state | Existing 8,000,000-byte budget / 400,000-byte storage chunks; not raised by this bridge |
| Staging | One slot, 128 fixed paths/tenant, 24-hour source expiry, 60-second idle lease; explicit completion/privacy cleanup and asynchronous TTL for abandoned data |
| Desktop | One unresolved snapshot/tenant; aggregate pending source 64 MiB; encrypted-cache admission 128 MiB |
| Browser | One unresolved snapshot/tenant; aggregate ciphertext 32 MiB + 64 KiB; eight tenant slots; no eviction |
| Verified canonical memory | Two accounts per client; eviction refetches canonical data and never evicts pending intent |
| Browser credential work | Two transient snapshots / 64 MiB total; online-only and lost if the tab closes before confirmation, so never described as durably queued |
| Concurrency | Sequential chunks/client; one shared command transform or snapshot assembly/recovery allocation/API runtime, otherwise 429 with retry guidance; cheap receipt/cancel/feed/header reads remain available |
| Delivery | At least once, idempotent effects; exponential backoff/jitter for transient failures, pause for permanent/auth/conflict errors |

These are admission limits, not peak-RSS guarantees or a scalable storage claim. JSON encoding, comparisons, compression and publication still materialize/rewrite bounded snapshots. Idle polls use the header and a verified canonical cache. Recovery of a changed revision rereads/decompresses the source for each returned chunk and can require up to 2,560 Firestore chunk reads at the maximum. History normalization and improved random-access recovery remain scale work.

Optional browser recovery code loads lazily. The existing initial renderer budgets remain 620,000 raw / 190,000 gzip bytes; the original bridge commit `b59a92317f8276bb59b02fef71dea83811e1f04f` measured 611,158 / 188,618 bytes, with its browser recovery chunk loaded only on use. The later emergency integration measured 613,187 raw / 189,407 gzip bytes with the default renderer sync flag in a guarded production-mode build, and also passed with sync disabled. These are local compiler measurements; final candidate CI records its own production artifact. No budget was raised.

Synthetic local evidence from that original bridge commit (not production service levels or verification of the later release integration):

- Real Chromium/IndexedDB + Express/memory store: 3,000 retained ledger rows, 2,676,262-byte initial state, 2,676,768-byte action state, 2,677,529-byte encrypted journal, largest envelope 349,575 bytes. Interrupted upload/process restart resumed in 773 ms; replay after discarded commit acknowledgement returned the original revision in 87 ms with no chunk resends. One business effect, two outbox items including the seed, zero legacy state POSTs; full history retained.
- Twenty direct service save/recovery iterations, 5,000 synthetic ledger rows, 2,209,041 source bytes: save p50 107.72 ms / p95 117.99 ms / max 151.65 ms; full recovery p50 159.13 ms / p95 172.69 ms / max 177.60 ms. HTTP, disk, real Firestore and providers were excluded. Sampled RSS was 49,737,728 bytes initially and at most 156,827,648 bytes; not a true peak-memory measurement.

Production dominant collection, installed versions, venue sizes, p95, publication lag and adoption remain unverified. Collection diagnostics expose counts/bytes, never raw records. Enforce resource admission and observe pending age, latency, cleanup and lag before a release gate.

## Remaining command coverage

Ordinary actions must stop serializing historical state. Extend the existing authority with bounded versioned domain commands, stable IDs, authenticated tenant binding, entity IDs/preconditions, server ordering and fingerprinted original results. One transaction must validate/apply rules, preserve server fields/privacy, record receipt, advance revisions and enqueue publication. Financial corrections are compensating operations. Retain receipts throughout supported offline replay; old unknown operations need reconciliation.

Each client needs transactional command+optimistic-projection storage with dependencies, schema/retry/ack metadata, capacity warnings and recovery/export. Define command conflict rules and independent scheduling where safe. Add a bounded ordered change feed with cursor deduplication, gap detection, expiry and checkpoint recovery followed by pending reconciliation. Gate legacy writers before they can overwrite command-owned state. Existing chunked storage may remain initially, with full-state rewrite costs reported explicitly.

Exercise the handoff's offline restart, lost-response, multiple-device, wrong-tenant, disk/queue capacity, permanent-command, catch-up-gap, migration/rollback and publication matrix at every command boundary. Extend to **every** mutation path before declaring the overall redesign done.

## Bounded arrival command slice

`GET /state/capabilities` includes `commands: { enabled, protocol, maximumCommandBytes, maximumEventBytes, maximumPageBytes, maximumPageEvents, maximumCursorLag, changeRetentionMs }`. `enabled` is false by default. Only normalized tenant keys explicitly present in the nonsecret server CSV `ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS` admit new commands. This is a controlled command canary, separate from checkpoint availability for every eligible oversized venue. The first slice supports `waitlist.arrive`; the additive profile slice below handles its distinct club-entry `Check-In` ledger effect. Seating, time, buy-ins and all other inventoried families remain on the bridge.

All command/feed/receipt routes require authenticated tenant-scoped `client:write` access. The server obtains the tenant from `orbitAuth`; an owner credential without tenant scope or a supplied client staff identity does not grant command authority. Requests use identity JSON with a complete 16,384-byte envelope limit. Identifiers contain 1–128 ASCII letters, digits, `.`, `_`, `:`, or `-`; dates are validated bounded strings. Unknown fields, arbitrary patches, client clocks for the arrival effect, client financial values and forged authority fields are rejected.

```json
{
  "protocol": "management-commands-v1",
  "accountKey": "synthetic-venue",
  "operationId": "arrival-unique-operation",
  "type": "waitlist.arrive",
  "interestId": "interest-1",
  "precondition": {
    "status": "Interested",
    "gameId": "game-1",
    "profileId": "profile-1",
    "timestamp": "2026-11-04T10:00:00.000Z"
  }
}
```

`POST /management/commands` accepts that exact shape. Precondition status is `Interested`, `Confirmed Coming`, or `Arrived`; `profileId` is optional and its absence is significant. The entity's canonical game/profile/status/timestamp are checked inside the state transaction. Ambiguous duplicate interest/profile IDs fail as terminal entity conflicts. Player deletion markers are checked at the same boundary. An unrelated global revision race is retried internally at most four times; an entity conflict is retained as its original terminal result. No client global revision is required for this command.

The command uses the same pure `patchWaitlistInterestRecord` helper as the renderer, distributed inside the deployable API root at `apps/api/src/shared/managementWaitlist.mjs`. Native ESM dynamic import works from CommonJS without a runtime TypeScript compiler or new package. The helper receives the server clock. The state transaction atomically writes the new state/header, fingerprinted global receipt, bounded feed delta and existing publication outbox. It preserves unrelated history and server fields. The server still loads, compresses and rewrites the bounded whole state; only client transport and ordinary catch-up are independent of that history in this slice.

A normal authoritative acknowledgement is:

```json
{
  "ok": true,
  "protocol": "management-commands-v1",
  "accountKey": "synthetic-venue",
  "operationId": "arrival-unique-operation",
  "status": "committed",
  "revision": 2,
  "duplicate": false,
  "delta": {
    "type": "waitlist.arrive",
    "interestId": "interest-1",
    "gameId": "game-1",
    "profileId": "profile-1",
    "status": "Arrived",
    "arrivedAt": "2026-11-04T10:01:00.000Z",
    "timestamp": "2026-11-04T10:01:00.000Z",
    "manualEdits": { "status": "2026-11-04T10:01:00.000Z" }
  },
  "publication": { "status": "pending" }
}
```

The receipt's business result/revision/delta are immutable. Identical replay returns it with `duplicate: true`; the same tenant/operation ID with different content returns 409 `IDEMPOTENCY_CONFLICT`. Receipts have no TTL and remain authoritative throughout supported replay. `GET /management/commands/:operationId/receipt` returns the original result and refreshes publication status without resubmitting the action; 404 means no durable result was found. A same-game/profile interest already `Arrived` returns `status: committed, noop: true` with **no delta**, no new business write/revision/event/outbox, and no invented legacy arrival timestamp or manual edit. The client adopts canonical state before removing its provisional overlay. Terminal entity failures return HTTP 200 with `status: conflict` and a bounded code; these are durable results, not retryable network failures.

`POST /management/commands/:operationId/cancel` accepts the same complete original envelope. Cancellation creates the same fingerprinted receipt atomically. If cancellation wins, future execute returns `status: cancelled, code: COMMAND_CANCELLED` and cannot commit late. If execute already won, cancellation returns the original result. Retrying/cancelling with changed content is rejected. Cancellation, lookup and original-receipt replay continue when the new-command flag is off. A local discard requires a server-proven terminal outcome; closing a tab or aborting a request does not cancel a possibly committed command.

## Bounded profile club check-in

The additive `commands.types` descriptors advertise `waitlist.arrive: { enabled, onlineOnly: false }` and `profile.checkIn: { enabled, onlineOnly: true }`. New profile admission requires both the global allowlist and the separate nonsecret, default-off `ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS`. An absent types map is arrival-only support, not profile permission. Existing command/feed budgets and the single receipt/cancellation namespace remain unchanged.

The exact `profile.checkIn` envelope adds only `profileId` and `precondition: { activeSessionId: null, activeInterest }` to protocol/account/operation/type. `activeInterest` is either null or the canonical `{ id, gameId, status, timestamp }`, with status Interested, Confirmed Coming, Arrived or Seated. The client sends no profile object, historical ledger, clock, monetary value or staff authority. The registered dispatcher selects a strict per-type service. That service resolves the canonical profile/relationship, checks privacy and entity observations, and uses the shared `managementClubEntry.mjs`/`managementProfileRelationships.mjs` transition with server clock and deterministic operation-bound IDs.

The transaction creates or updates the interest and prepends exactly one Check-In ledger row, or records the existing wrapper's semantic already-present noop without a business revision/event/outbox. The typed delta contains the new ledger row and a created interest or only changed fields on an existing interest. Large unchanged notes, manual edits and future metadata remain canonical and do not enter the bounded delta. No table start/switch is hidden in check-in; its existing optional foreground prompt is a separate explicit staff action after confirmation and only when recovery is ready with no other pending work.

Profile check-in is online-only. Fresh compatible capability plus bounded authenticated catch-up must succeed before local enqueue. After enqueue, an unavailable/lost response leaves durable pending intent across restart, not provisional club presence or a local accounting row. The directory disables the affected profile's check-in/check-out and shows pending; confirmed presence/history requires an ordered canonical effect or verified recovery. Server commit, canonical recovery and player publication remain distinct. Review replacement atomically retains a new operation alongside a fenced old terminal intent; failed quota/admission cannot erase the original review.

Encrypted journal metadata retains known command types after receipt/proof compaction. Once profile support/work is known, disabled or unknown capabilities cannot send that workflow through a legacy snapshot path. A never-used workflow may use compatibility only after verified unsupported capability. Unknown capability temporarily requires online admission. Healthy windows refresh negotiation every five seconds without reinitializing active replay; Electron caches verified target/credential-bound capability for at most fifteen seconds. New flags can become visible in open windows. The action boundary checks current session routing as well as React status.

Profile-capable feed readers advertise `supportedTypes=waitlist.arrive,profile.checkIn`. Old arrival-only readers receive checkpoint-required markers for profile events and recover canonical state. The protocol gate, original receipts, privacy floor, disabled-flag recovery and local formats remain necessary on rollback. See the [integration evidence and remaining gates](../agent/tasks/2026-11-04-profile-check-in-integration.md). This is partial mutation coverage, and server state still materializes/compresses/rewrites bounded whole checkpoints.

## Bounded seating, time purchase and buy-in

The next integrated types are `player.seat`, `session.time.purchase` and `session.buyIn`. Each requires global command admission and its separate default-off tenant allowlist: `ORBIT_MANAGEMENT_PLAYER_SEAT_ACCOUNTS`, `ORBIT_MANAGEMENT_TIME_PURCHASE_ACCOUNTS` and `ORBIT_MANAGEMENT_BUY_IN_ACCOUNTS`. Capability/feed readers explicitly request their recognized types; a recording-capable reader advertises all five types, including disabled ones. Existing one-argument Electron capability calls and default two-descriptor API responses remain compatible. Unsupported feed readers receive checkpoint-required markers. An old two-type response is a valid subset, not permission for the missing recording types.

All three types are online-only, use the existing 16 KiB command / 8 KiB event / 256 KiB feed-page budgets, original tenant-bound receipt/cancellation namespace, four-attempt state CAS boundary and publication outbox. The common `managementCommandRuntime.js` orchestrates those invariants; strict per-type parsers and canonical transitions own domain validation. Server authority remains authenticated tenant `client:write`; client staff metadata confers no additional permission. No payment provider is called by these accounting records.

| Type | Bound intent and resulting effect |
| --- | --- |
| `player.seat` | Existing-profile picker selection binds table/game, profile, observed active interest and any requested seat. Positive initial time also binds current collection mode/global hourly fee. The server checks canonical identity/privacy, one active player and free seat atomically, preserving wrapper relationship rules and independent free-slot admission. It creates one player session, updates only necessary table/profile/interest fields, prepends Check-In plus optional Buy-In/ledger, and appends optional time fee. Typed-name creation, waitlist-seat wrappers and bulk start remain separate migration work. |
| `session.time.purchase` | Binds canonical player lifecycle, exact persisted timer/credit field presence and current fee/mode. The server derives elapsed time and the charge, appends the original time-fee and `Merged` time-added event, and returns absolute resulting timer values. Wall-clock passage and other players do not conflict; changed timer/credit/rate does. Current fractional arithmetic and global-default pricing are preserved. |
| `session.buyIn` | Binds canonical session/profile/table/game/seatedAt/optional leftAt, with a positive finite amount and at most 2,048 UTF-8 note bytes. It prepends exactly one buy-in and Buy-In ledger row with the original separate clock order. Accumulated totals and timers are not preconditions, so separate valid buy-ins compose. A close after the observed active state conflicts; an explicitly observed matching closed session retains existing policy. |

No new seat, purchased time, money or club presence is projected optimistically. Fresh capability and authenticated catch-up precede durable enqueue. A 503/lost response retains the original encrypted intent; after server acknowledgement, that window must adopt an ordered canonical result before its form accepts completion. Player-publication delay remains separate. Pending controls are scoped to the affected player; unrelated players remain usable. Financial Review offers original receipt lookup and cancellation, without automatic replacement, repricing or a Retry button.

Before asynchronous admission, a transient observation guard compares the painted lifecycle/table and applicable timer/price with current canonical state. Stale account callbacks fail before both command and compatibility routing. An ephemeral final-current guard also fences Root and form state updates after completion; it is never persisted or sent. The raw authoritative timer basis is captured before renderer normalization, preserving absence versus zero/false. A cache without that proof requires online checkpoint recovery and a new review before admission. Pending immutable replay retains its original basis.

Both AppShell and immersive Table view expose the same persistent status and Review control. Recovery rows require a current account/session binding and a successful current read before claiming no unresolved work. Switching accounts cannot briefly expose the previous account's rows or ready state. Protected export/import, capacity limits and authentication pause remain shared with earlier types.

The [client/UI record](../agent/tasks/2026-11-04-player-recording-client-ui.md) and [actual runtime evidence](../agent/tasks/2026-11-04-player-recording-runtime-smoke.md) record retained history above 3 MB, process/journal restart, lost acknowledgements, cancellation after 401, fee races and zero ordinary snapshot posts in browser and Electron. The final fixture entry is 612,349 raw / 189,929 gzip bytes under unchanged limits; the final standard written entry is 612,103 / 189,851. Feedback samples are single observations, not p95 or production measurements. Final Root verification passes all 13 gates, 321 unit files / 3,154 tests, with 16 existing skips; the initial stale cascade-characterization failure and exact fix are recorded. The graph passes at 340 files / 1,084 imports without boundary/cycle/import violations, and release-control source configuration passes. No release or deployed behavior is implied. The server still materializes and rewrites whole bounded state; [history/query normalization](../agent/tasks/2026-11-04-history-query-discovery.md) and every remaining mutation family remain required.

## Bounded session moves and seat corrections

`session.move` and `session.seat.correct` add two online-only types, with separate default-off tenant flags `ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS` and `ORBIT_MANAGEMENT_SEAT_CORRECTION_ACCOUNTS`, each requiring global command admission. Current readers request all seven known types, including disabled ones. Default two-type capability/feed behavior remains compatible; unsupported readers receive checkpoint-required markers. The existing command, delta, feed, queue, receipt, cancellation, privacy and outbox budgets are unchanged.

Both commands bind the exact raw session lifecycle and seat-field presence. Non-null table observations contain raw game/status/maxSeats plus `allocationCapacity: 6 | 8 | 10`, derived from the same characterized game/physical/default capacity pipeline used by the renderer. Capacity drift conflicts before business clocks or effects; irrelevant metadata with the same capacity remains independent. Affected raw game IDs that the existing UI resolver would remap fail closed for review. No game IDs are silently migrated. A move also captures the painted preferred source seat before asynchronous admission, separately from its raw session observation; the target prefers that seat if free and otherwise uses the original first-free rule. Independent occupancy can compose; a full target conflicts. A same-table move retains the original semantic noop; a same-seat correction still creates its original audit entry.

The exact legacy seat normalizer is shared. When affected active rows need stable slot assignments, an optional bounded `management-seat-slots-v1` recipe names the original source and target (at most two tables; one for a correction). The server checks raw preconditions first, then atomically anchors only those active seat numbers with the business effect, original receipt/revision and outbox. The client validates the recipe's version/scope/order and applies it before the business delta in canonical state and both raw observation bases. IDs, closed/history rows, timer fields and unrelated tables remain intact. This preserves the seat staff saw across successive moves, including a missing raw assignment. Another queued raw observation can conflict after that explicit migration; its original Review record is retained without silent rebasing. This recipe is not the general backup/history migration.

The [movement UI](../agent/tasks/2026-11-04-session-movement-client-ui.md) waits for canonical confirmation, retains target choices across closing/reopening, and exposes pending/error feedback even without money controls. A stale account or painted player/table/seat stops admission before typed or compatibility routing. Used/known types remain routed when disabled. Original receipt lookup/cancellation and current Review remain available. Other mutation families still use the bridge.

The [isolated runtime record](../agent/tasks/2026-11-04-session-movement-runtime.md) covers a 39-table, 219-active-player synthetic room with 5,001 retained ledger rows / 3,060,776 bytes and unchanged history hash. Browser/Electron encrypted-journal restart, lost response, cancellation after 401 and a capacity race pass without ordinary snapshot POSTs or optimistic geometry. Twenty healthy corrections give measured p95 confirmation of 980 ms in browser and 1,071 ms in Electron; sampled renderer/API memory stays below the 512 MiB fixture budget. These are local samples, not production measurements or peak-memory proof. The written fixture entry is 613,165 raw / 189,846 gzip bytes under the unchanged budget after a [characterized optional ledger-shell extraction](../agent/tasks/2026-11-04-lazy-table-ledger-budget.md). All four TypeScript projects and the 357-file/1,145-edge graph pass in the source worktree; final integrated Root verification is recorded separately. Whole-state server rewrite costs, history cutover and remaining mutation families remain unfinished.

## Ordered catch-up and privacy

`GET /management/changes?afterRevision=1&limit=50` returns:

```json
{
  "ok": true,
  "protocol": "management-changes-v1",
  "accountKey": "synthetic-venue",
  "afterRevision": 1,
  "currentRevision": 2,
  "nextRevision": 2,
  "hasMore": false,
  "publication": { "status": "pending", "observedRevision": 2 },
  "events": [{
    "revision": 2,
    "kind": "waitlist.arrive",
    "operationId": "arrival-unique-operation",
    "delta": {
      "type": "waitlist.arrive",
      "interestId": "interest-1",
      "gameId": "game-1",
      "profileId": "profile-1",
      "status": "Arrived",
      "arrivedAt": "2026-11-04T10:01:00.000Z",
      "timestamp": "2026-11-04T10:01:00.000Z",
      "manualEdits": { "status": "2026-11-04T10:01:00.000Z" }
    }
  }]
}
```

Revisions are strictly ordered and contiguous across **all** successful `saveState` writes, including internal/provider writes and legacy/checkpoint writes. Those without a supported bounded delta emit `kind: checkpoint-required`; clients must adopt a complete verified checkpoint before advancing past that event. Receipts alone never advance the whole-state writer revision. Clients transactionally advance the feed cursor with adopted canonical projection, deduplicate operation IDs and keep pending overlays separate. Snapshot fallback uses the actual adopted window cursor, preventing another window's higher acknowledged revision from authorizing stale replacement.

The optional publication descriptor is tenant-wide, independent of locally retained command receipts. A bounded snapshot transaction reads the header, queries any failed item (limit one), queries pending/publishing/compensation-pending/compensating items (limit one), and checks the current revision's outbox item. Older compensation remains pending even after a later revision published. `failed` takes precedence; `published` requires a published current item and no active lagging item; missing/inconsistent data or query failure yields `unknown` without failing business catch-up. If the aggregate observation predates the feed header, its status is normalized to `unknown`. This descriptor is included in the complete page byte budget and persisted separately from immutable receipts. A revision watermark or compacted local receipt list is not publication proof. The required tenant/status/document-ID index is an undeployed input in `player-app/firestore.indexes.json`.

Pages contain at most 50 events, 262,144 JSON bytes and 8,192 bytes/event. Cursors more than 500 revisions behind, missing/expired events, privacy floors or unsupported markers require explicit checkpoint recovery. Change metadata is retained for 30 days, with immediate application expiry and asynchronous Firestore TTL cleanup; `player-app/firestore.indexes.json` is an undeployed configuration input. Receipts remain indefinite. Recovery reconciles every pending operation via its original receipt and entity preconditions before replay.

Privacy deletion advances the existing minimum-publishable revision and removes older feed data/private receipt deltas in bounded cleanup. A historical committed receipt below that floor returns 409 `COMMAND_CHECKPOINT_REQUIRED`, `checkpointRequired: true`, `operationStatus: committed`, operation ID and original revision, with **no private delta**. The final privacy-floor read follows the asynchronous publication lookup. Clients record that the original effect committed and recover current canonical state; they do not reapply the historical delta or resubmit under a new ID. A deletion-completed state cannot be resurrected by an offline command, old checkpoint or stale legacy request.

## Command durability and offline policy

Desktop and browser share the AES-GCM protected IndexedDB command journal/controller; desktop transport still crosses only trusted preload/main IPC. A single IndexedDB transaction stores the original immutable command, optimistic projection, dependencies, retry/schema metadata and queue counters before sending. Account plus authenticated principal binds the queue; credential refresh is allowed only within that same context. Per-entity dependencies preserve local ordering; independent arrival intents remain retained if one terminal conflict needs attention. Corruption, missing encryption keys, quota and commit failure refuse admission without claiming local durability. Capacity is 1,000 pending commands, 16 MiB aggregate encrypted command data and 32 protected scopes, with no silent eviction. The pending-work UI exposes age/count/bytes, conflict/cancel/recovery and publication delay separately.

The journal retains at most 500 canonical revision proofs and 128 completed receipts, plus every unresolved operation and required dependency. Proof pruning is atomic with cursor advancement; it never prunes pending intent. A cached desktop checkpoint can be reconstructed offline only when the journal proves every subsequent revision. An older or incomplete proof range requires a verified checkpoint, with protected pending work still available for recovery. This bounds recovery metadata as distinct completed arrivals accumulate; it does not delete venue history. A 600-arrival regression verifies the proof bound, receipt compaction, immutable pending projection and recovery past an expired proof range.

Capacity warnings use validated totals across all protected scopes, while the visible pending count remains bound to the signed-in account. Warnings begin at 75% of the global command-count or encrypted-byte budget; malformed counters fail closed. Protected exports use AES-GCM with PBKDF2-SHA256 (600,000 iterations), a separate passphrase of at least 12 characters, a 16 MiB plaintext limit and a 24 MiB file limit. Imports merge atomically under the original account/principal, preserve operation IDs and verify retained server receipts before execution; an unknown imported operation is retained for explicit reconciliation.

Operator pause affects new sends from that open window; requests already in flight may complete, and restarting the application resumes normal recovery. It is distinct from server authentication expiry. Resume cannot turn an invalid server credential into authorization. A snapshot pause additionally fences in-flight feed/projection adoption until the corresponding canonical checkpoint is accepted. Compatible windows retain their own adopted snapshot revision even when command admission is disabled; a different window's newer revision cannot authorize a stale replacement. A background checkpoint acknowledgement keeps canonical recovery active until the screen and journal adopt its checkpoint successfully.

The existing table demand prompt remains a separate, explicit staff choice after a healthy foreground arrival is durably confirmed and caught up. One short-lived foreground observer can show it; later reconnect/background replay never reopens that old prompt. A provisional arrival does not create or reserve a table. Diagnostic events record protocol/client version, hashed tenant/operation references, bounded request bytes/duration and queue age/count/bytes, auth/conflict/capacity/publication transitions. They exclude command bodies, state, credentials and customer fields; unchanged queue reports are rate-limited and diagnostic failures cannot change business outcomes.

| Situation | Arrival command behavior | Profile check-in command | Seat/time/buy-in/move/correction commands | Other mutation families |
| --- | --- | --- | --- | --- |
| Offline/restart after durable admission | Retain original command and provisional arrival; replay same ID when authenticated and connected. | Refuse new offline intent; resume previously admitted work without provisional presence. | Refuse new offline intent before journal/business writes. Retain previously admitted original intent and drafts; no provisional seat, time or funds. | Bridge policy above; no independent queue claim. |
| Lost commit response | Lookup/replay original receipt; one arrival effect. | Original-ID lookup/replay; one Check-In ledger effect, then canonical adoption. | Lookup/replay the original financial/seat receipt and adopt canonical state before clearing matching drafts. | Resume the original pending checkpoint identity. |
| Changed entity or already active elsewhere | Durable conflict or canonical semantic noop; explicit reconciliation. | Retain Review intent and fence it before atomic replacement. | Durable conflict; original receipt/cancel controls, no automatic retry, replacement or repricing. | Existing whole-state CAS conflict. |
| Expired/wrong tenant authentication | Pause retained work; no cross-account replay. | Retain pending marker; never switch to snapshot retry. | Pause and retain original account-bound intent; stale account callbacks cannot admit or clear forms. | Same fail-closed policy. |
| Provider/publication failure | Management receipt remains committed; retry existing outbox. | Separate commit/player delay; never repeat Check-In. | Separate commit/player delay; never repeat money, time or occupancy effects. | Existing provider authorization/idempotency remains. |
| Queue/key/disk failure | Reject admission and expose recovery; retain existing work. | Refuse the affected check-in; preserve pending records. | Refuse the affected new record without claimed success; retain unresolved work and unaffected functions. | Existing pending snapshot remains protected. |
| Catch-up gap/privacy floor | Verified checkpoint and original receipt reconciliation. | No private delta replay or invented ledger result. | Reconcile original receipts against current canonical/private state; preserve raw observation proof and pending immutable envelopes. | Verified checkpoint before later snapshot writes. |
| Protected export/import | Encrypted recovery; verify imported claims online. | Unknown imports require reconciliation, not blind execution. | Same format; no imported claim authorizes an unknown financial replay. | Checkpoint recovery remains separate. |
| Scarce seats, shared balances, payment, time-credit consumption | Not implemented by arrival. | Entry reserves no seat and authorizes no payment. | Seat and ordinary time/buy-in require online authoritative confirmation; saved-credit/payment-provider actions remain outside this slice. | No offline reservation or financial confirmation implied. |

## Protocol gate, canary and rollback

After the first committed command, including a semantic noop, the header retains `managementWriteProtocol: management-commands-v1`. External legacy `POST /state` and checkpoint finalize check this metadata **inside the transaction** and require `x-orbit-management-protocol: management-commands-v1`; incompatible writers receive 426. Internal server mutations continue and emit feed markers. This metadata is outside checkpoint content fingerprints, so an M1 pending identity remains stable. An already committed legacy/checkpoint receipt still replays its original acknowledgement before the gate. CORS explicitly permits the protocol header; it does not bypass authentication.

Enable only a synthetic local canary until the first slice has passed required repository checks and real browser/Electron flows. Prove >2 MB retained history, durable restart, lost response, duplicate/different-content identity, unrelated/entity concurrency, cancelled-in-flight race, auth renewal, wrong tenant, storage capacity, gap/privacy recovery, legacy426, original receipt lookup and publication delay. Observe bounded request/page sizes, command age, conflict count and authoritative count/ledger reconciliation. A successful flag lookup or artifact build is insufficient. No production flag, datastore, provider, TTL deployment or rollout is implied by this record.

Disabling the flag stops new command admission; it does not remove the header gate, receipts, feeds or pending work. Rollback must retain command execution/lookup/cancel, checkpoint support, the protocol gate and both protected local formats, or use a higher-version forward recovery build. Never roll an opted-in tenant back to a pre-command API or client that can overwrite command-owned state. The minimum server/client version is the first immutable release containing this slice; populate actual versions/deployment IDs during the reviewed release, rather than inventing them. The [upgrade runbook](../operations/RESILIENT_SYNC_UPGRADE.md) remains the server-first operational baseline.

Synthetic command-service evidence: 20 distinct successful arrivals over 5,000 retained ledger records and 2,216,592 source bytes produced 253–255-byte commands and acknowledgements at most 520 bytes; p50 106.93 ms, p95 146.91 ms, maximum 156.56 ms. Final revision was 21, with 20 arrivals and all 5,000 ledger rows retained. This used the in-memory database and excluded HTTP, disk, journal, Firestore and providers. The command still rewrites full stored state; these numbers establish a bounded transport example, not a server scalability result.

## Mutation inventory and remaining retirement work

This inventory follows actual renderer callers in `src/main.tsx`, focused pure modules in `src/application/management/`, and API entrypoints. Every remaining path needs a separately validated typed command or an explicitly retained specialized endpoint before whole-state writes can be retired. No arbitrary patch endpoint is a substitute. Ordinary command authority remains server-verified tenant `client:write`. Current renderer staff checks are local trusted-session controls; privileged staff actions require server-verified proof, and a client role/ID must never grant it.

| Family and actual callers | Current authority/authorization and effects | Next reuse/command boundary |
| --- | --- | --- |
| Waitlist: `addInterest`, `updateInterest`, `updateInterestTimestamp`, `deleteInterest`, GroupMe scan/accept | Tenant snapshot CAS; local staff transition for deletion. Status timestamps/manual edits, optional profile creation or seating, usage history and undo. Only the isolated arrival update uses commands. | Shared `managementWaitlist.mjs`; typed create/status/correction/remove with entity preconditions. GroupMe import remains a separately bounded batch with provenance. |
| Club entry/exit: `addProfileToClub`, `removeProfileFromClub`, `markPlayerLeft` | Supported entry uses strict `profile.checkIn`, pure shared relationship/interest rules, canonical wrapper noop, original receipts and one Check-In ledger effect. Unsupported unused entry and exits retain `commitStaffTransition`/checkpoint CAS. Entry can prompt a separate table start/switch. | Entry integration is locally verified; exit/departure and its financial/history side effects still need typed commands. Preserve canonical relationships and keep table choices explicit. |
| Seating: `seatProfileAtTable`, `seatTypedNameAtTable`, `seatInterestAtTable`, seated `addInterest`, `startSessionWithPlayers` | Existing-profile picker uses `player.seat` when routed, with canonical seat/profile/interest/price preconditions and exact shared rules. Typed-name/waitlist wrappers and bulk table start still use checkpoints. Effects include occupancy, sessions, play counts, Check-In and optional initial Buy-In/time fee. | Finish composite typed-name/profile creation, waitlist seating and bounded bulk-start behavior; preserve relationship defaults and all-or-defined-partial semantics. |
| Session correction/move/depart: `updatePlayerSession`, `movePlayerToTable`, `markPlayerSessionLeft` | Single-field seat correction and move use registered commands when routed, preserving raw/painted allocation, table counts, manual timestamps and audit/event semantics. Other corrections/departure still use checkpoints and may change profile hours, waitlist presence, Cash-Out ledger and seat-opened notification. Omitted cash-out differs from explicit zero. | Finish typed non-seat corrections and exits with exact omitted/zero accounting, profile-hour and notification rules. Preserve the shared movement recipe and lifecycle preconditions; no financial overwrite. |
| Time: `addPlayerTime`, `deductPlayerTime`, `pauseAndSavePlayerTime`, `useSavedPlayerTime` | Ordinary purchase uses `session.time.purchase` when routed. Deduct/store/apply remain checkpoints, with profile saved credit, negative fee/correction effects. Exact fractional elapsed arithmetic and global-default pricing remain unchanged. | Finish typed deduct/store/apply with current session and shared saved-credit preconditions; online credit confirmation. |
| Accounting/collection: `addBuyIn`, `addTableDrop`, `recordHands`, `setTableCollectionMode`, `assignDealer`, `endDealerAssignment`, `updateCollectionProfile`, `applyDefaultCollectionToActiveTables` | Ordinary buy-in uses `session.buyIn` when routed, producing exact ordered buy-in + ledger effects. Drop/hands/dealer/collection operations still use checkpoints and affect accounting/reporting. | Finish bounded explicit collection/financial commands, stable receipt/compensation IDs and canonical authority. No financial last-write-wins. |
| Table lifecycle: `addPhysicalTable`, `addSession`, `addPlannedSession`, `createBalancedTable`, `updateSession`, `updateSessionTimestamp`, `recordTableEvent`, `updateDefaultTableCap`, `clearTable`, `deleteTable`, `mergeTable` | Snapshot helpers in table command/lifecycle/operation modules. Seat counts, pause/start/close timestamps/events and merge retargeting of active-session historical references. Some close controls require local staff transition. | Shared pure table rules with bounded affected IDs/preconditions; preserve merge history ranges and planned/forming/running states. Demand prompts orchestrate explicit table commands after entry. |
| Profiles/membership: `saveProfileEdit`, `addProfile`, `archivePlayerProfile`, `restorePlayerProfile`, `mergeDuplicateProfiles`, `approvePlayerIdentity`, `markMembershipPaidInPerson`, `approveMembershipRequest` | Snapshot profile/membership helpers, identity/membership/ledger and relationship changes. API owns sensitive player fields and deletion tombstones. | Server-validated profile/membership commands; distinct privacy deletion and payment proof, stable relationship IDs; no broad profile replacement or name-ambiguous identity fallback. |
| Tournament: `persistTournamentState` and tournament UI actions | `tournamentCommands.ts`: create/rerun/settings/draw/register/start/pause/resume/advance/eliminate/entry/payout/check-in. Snapshot tournament state, seating and accounting. | Typed tournament command family with clock/entry/payout concurrency and bounded draw batch; retain specialized player registrations below. |
| Night close: `saveNightClose`, `signNightClose`, `approveAndLockNightClose`, `reopenNightClose` | Snapshot closeout helpers; local `authorizeStaffAction` for signing/locking/reopening, signed reports/audit. | Server-authorized close versions, immutable signatures and lock/reopen preconditions; no client-supplied manager authority. |
| Settings/identity/staff/recovery: `updateSettings`, sign-in/login/recovery, pilot activation, staff add/select/deactivate, self-check-in request handling | Snapshot credentials/preferences/scripts/branding and selected staff metadata; specialized owner/pilot recovery and disabled self-check-in issuance endpoints also exist. | Keep secrets outside journals; narrow credential/server-authorized admin APIs and distinct nonsecret settings commands. Session selection is not server staff authorization. |
| Import/undo/telemetry: backup/profile import, `undoLastAction`, script updates, message copy, analytical report submission, usage/feedback | Snapshot import/undo can touch many domains; report submission uses separate non-authoritative delivery then records usage. Import source cannot confer authority. | Explicit bounded import protocol with reconciliation; compensating per-domain undo, bounded telemetry/report APIs. Preserve all financial/audit history. |
| Player/mobile writes: membership requests, waitlist requests, tournament interests/registration, membership QR issue/redeem | API `routes/player.js`, `routes/tournamentRegistrations.js`, `membershipQrService.js`; App Check/Firebase player/active account/age or tenant client redeemer guards as appropriate. Existing transactional receipts/domain validation and outbox. | Retain specialized authenticated APIs; emit supported deltas or checkpoint markers and recheck privacy. Legacy name-based public self-check-in/seat routes return 410 and are not management helpers. |
| Providers/privacy/admin: checkout/webhooks, identity, account deletion/recovery and publication | Existing provider signatures/idempotency, deletion markers/floors, owner/pilot authority and durable publication outbox. Payments/identity external calls are not in the state transaction. | Preserve specialized authorization and compensating/provider reconciliation; migrate generated state effects/feed coverage without moving privileged work into renderer/Electron authority. |

The shared-helper strategy is exact characterization first, then dependency-free `.mjs` plus precise `.d.mts` inside `apps/api/src/shared/`, imported by renderer TypeScript and API CommonJS. Do not copy business logic, depend on runtime TypeScript or place required server files outside the deployable API root. Characterize clock invocation, generated-ID order, historical ordering, noops and legacy relationship fallback before extraction. Move UI prompts and actor authentication into explicit orchestration; inject clocks/IDs into pure transitions.

Remaining milestone gates include every row above, generalized typed journal/projection/dependency unions, bounded history/query normalization and recovery cost, real Firestore/provider performance, actual installed-version adoption and authorized rollout. Exercise offline restart, lost response, multiple devices, wrong tenant, capacity, permanent conflict, cancellation, catch-up gap, migration/rollback and publication at each new command boundary. Extend to **every** mutation path before declaring the overall redesign done.
