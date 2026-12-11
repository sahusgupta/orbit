# Profile check-in isolated runtime verification

The profile command harness uses synthetic venues, a memory-only API on `127.0.0.1:4185`, and a temporary Chromium/Electron data directory. It inherits only an OS environment allowlist, supplies synthetic machine credentials, disables Firebase and embedded-backend synchronization, and refuses occupied fixture ports. It does not load environment files or access a license key file. Renderer requests to other origins are blocked.

Run from the repository root:

```powershell
node scripts/run-profile-command-smoke.mjs
node scripts/run-profile-command-ui-smoke.mjs
node scripts/run-profile-command-ui-smoke.mjs --electron --reuse-build
```

The first command exercises actual Electron main/preload IPC against the real API routes. The UI runner builds the actual management renderer with the local E2E fixture boundary, then exercises Root, encrypted IndexedDB intent storage, IPC/browser transport, and the real API. The Electron UI command reuses only a verified fixture build; omit `--reuse-build` to rebuild it. A production renderer build is required separately before release.

The UI build gate reads the final emitted static entry/import files after Vite's preload injection. It enforces the existing 620,000 raw-byte and 190,000 default-gzip-byte initial JavaScript limits. Before runtime starts, including reuse, the launcher recalculates each chunk's bytes, gzip bytes, and SHA-256 against the receipt. An earlier `generateBundle` estimate was found to omit late preload code; it is not accepted as budget evidence.

The synthetic state contains more than 2,000,000 UTF-8 bytes of retained non-telemetry history. The tests cover created and updated interests, preservation of long unchanged notes/manual edits and future fields, no ordinary snapshot writes, and exactly one Check-In ledger row after response loss/restart. UI coverage includes live profile capability OFF-to-ON activation, offline initial admission with zero intent writes, POST-only outage with a durable pending marker, restart/reconnect, lost acknowledgement with feed recovery blocked, cancellation returning 401 followed by restart/resume, and truthful downstream publication delay. Pending UI retains the canonical “Not checked in” status until server confirmation and canonical catch-up.

Transport coverage also checks wrong-tenant rejection, expired credentials, server 403/429, Retry-After guidance, cancellation receipts, privacy tombstones, semantic no-op acknowledgements, and legacy feed checkpoint markers for unsupported profile events. The server's normal command/read logs contain privacy-safe metadata; the harness additionally checks logs for synthetic names/keys.

Runtime reports are individual synthetic timing samples, not production measurements or p95 claims. These tests do not establish production Firestore performance, publication delivery, installed-client rollout, or migration of every management mutation away from whole-state saves. Profile command enablement remains controlled and default-off outside the fixture.

Final execution evidence is recorded by the coordinating task after both supported runtimes and repository verification complete. Generated screenshots and logs remain under ignored `out/` paths and must not be committed.
