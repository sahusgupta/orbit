# Orbit Incident Response

This runbook covers repository-supported API availability, server-error, authentication-abuse, publication-backlog, and release-promotion signals. It does not authorize production access, deployment, DNS changes, or production-domain cutover.

## Ownership configuration

The operational owner must configure an HTTPS destination in `ORBIT_ALERT_WEBHOOK_URL` and explicitly allowlist its exact hostname (without scheme or path) in `ORBIT_ALERT_WEBHOOK_ALLOWED_HOSTS`. The endpoint must accept an arbitrary JSON `POST` directly and return a successful response within the API's three-second delivery window; redirects are rejected. Hosted delivery is registered with Vercel's background continuation so the HTTP response does not end the pending delivery. The repository deliberately contains no destination or personal contact. Until an owner configures and verifies that route in an authorized environment, external alert delivery remains incomplete; structured events still reach the runtime log.

Ask before sending any test alert, SMS or email. Review the confirmed environment, owned destination, event and single-request limit first. Configuration metadata and local mocked tests do not grant send approval. Prefer a confirmed non-production environment; an alias-withheld production candidate still shares its configured datastore and providers and requires explicit authorization for those effects.

After send approval, use one malformed-JSON `POST /dashboard/session` with body `{`, `Content-Type: application/json`, and a unique synthetic `x-orbit-request-id`. Global parsing rejects it before dashboard authentication or business handlers, returning 400 `INVALID_REQUEST`. Global middleware still consumes durable rate-limit quota and can schedule deletion/identity cleanup. Do not describe this as a write-free probe. Confirm the owner receives the matching critical `api-error` event; correlate the synthetic response request ID with the protected `requestRef` in the runtime event and receiver receipt. The validation response or an API log alone does not prove delivery. Record only UTC time, deployment identifier, event, protected correlation reference and receipt outcome; never record the webhook URL, its secret path or credentials. Do not repeat the event without further send approval.

Public `/health` is process liveness; `/version` identifies the deployed source. Owner-authenticated `/health/details` reports configuration status and does not establish external-provider reachability, alert delivery or physical retention. It requires `ORBIT_OWNER_API_KEY`, which is separate from tenant authentication. Follow the [authenticated canary procedure](AUTHENTICATED_CANARY.md) for positive tenant-read evidence without sending an alert.

The production host, DNS/registrar owner, certificate owner, legal entity/controller attribution, and cutover decision remain founder-deferred. Do not infer them from preview or API hosts.

## Signal and response matrix

| Signal | Initial severity | First response | Escalation |
| --- | --- | --- | --- |
| API error event or availability probe failure | Critical | Correlate by request ID/error reference, confirm scope without exposing payloads, and stop promotion. | Page the configured engineering owner; involve the datastore owner if durable reads/writes fail. |
| Authentication-abuse/rate-limit event | Warning | Inspect redacted limiter and identity reference, preserve audit data, and check for a distributed pattern. | Escalate repeated or cross-tenant patterns to the security owner. Never rotate credentials from an unreviewed client. |
| Publication outbox retry/backlog | Warning, Critical if sustained | Confirm the durable commit remains authoritative, inspect revision/attempt state, and keep the backend as sole publisher. | Escalate to the API/Firebase owner. Do not enable Electron or browser publication as a bypass. |
| Release verification, signature, or promotion failure | Critical | Do not promote. Retain the immutable artifact and verification logs. | Escalate to the release owner; roll back only through the approved immutable channel. |
| Release workflow or promotion-control failure | Critical | Keep the candidate unpromoted and correlate the exact source SHA, version, workflow run, and failed gate. | Review the immutable evidence and solo-maintainer confirmation; never retry through a direct publish command. |

## Triage

1. Record UTC start time, environment, immutable release identifier, request/error references, and affected tenant references. Never paste credentials, raw player data, request bodies, or stack traces into the incident channel.
2. Check the minimal health response and provider dashboards only with authorized read access. Do not use production credentials from a browser or project directory.
3. Distinguish durable database health from Firebase projection health. A projection failure must remain retryable and visible; it must not trigger a second state commit.
4. For suspected data corruption or authorization bypass, stop promotion and mutation traffic through the approved control plane. Preserve evidence and do not run cleanup scripts.
5. Communicate user impact and known scope without guessing. State explicitly when the production domain or alert route has not been owner-verified.

## Recovery and closure

- Use the verified roll-forward rollback procedure in `docs/operations/RELEASE_AND_ROLLBACK.md`: build a new higher version from a known-good source commit. Database changes must remain backward-compatible with both source versions involved.
- Verify durable revision continuity, outbox drain state, player-safe publication, authentication/session behavior, and critical smoke flows before restoring promotion.
- Close only after the configured owner acknowledges the alert, affected services are stable, monitoring remains clear for the agreed observation window, and follow-up work has an owner.
- Run an alert delivery test only after the environment and send approval above are confirmed. Run rollback rehearsals only in an explicitly authorized non-production environment. Record results without embedding destination URLs or credentials.
