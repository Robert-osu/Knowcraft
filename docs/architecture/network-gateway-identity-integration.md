# Knowcraft Network Gateway — Identity integration

Status: **Stage 2 partial — session adapter, token verifier, and bounded authenticated WebSocket handshake implemented; gameplay ingress pending**

## Purpose

The Network Gateway must derive account and player identity from a valid server-side
session. Client-supplied `actor_id`, `source_id`, `user_id`, and `player_id`
are never authority claims.

## Existing Identity boundary

The Identity service owns nickname/password accounts, opaque revocable sessions, and
the one-to-one `user_id → player_id` mapping in the isolated PostgreSQL `identity`
schema. It does not read or write gameplay-authoritative tables.

`POST/GET/... /api/identity/session/check` is the Ory Oathkeeper
`cookie_session` introspection adapter. Oathkeeper forwards the incoming request
method and Cookie header. The adapter validates the opaque `knowcraft_session`
cookie using the existing Identity query and returns:

- `subject`: server-resolved `user_id`;
- `extra.player_id`: server-resolved `player_id`;
- `extra.session_id`: server-resolved active session identifier.

It does not inspect client identity headers or payload identity fields. The response
is marked `Cache-Control: no-store`.

## Ory Oathkeeper boundary

Configuration templates live in `deploy/oathkeeper/`.

- `cookie_session` calls the Identity introspection endpoint.
- The configured cookie allowlist contains only `knowcraft_session`.
- The CSRF origin policy must be populated with the exact public Knowcraft origin.
- The `id_token` mutator emits a short-lived signed token with audience
  `knowcraft-network-gateway`, subject `user_id`, and the resolved `player_id`.
- The private JWK set is a deployment secret and must be mounted at
  `/etc/oathkeeper/secrets/jwks.json`; it must never be committed to the repository.
- The Gateway must validate signature, issuer, audience, expiry, and required claims.
  It must not trust plain identity headers from the public network.

The WebSocket handshake is authenticated once by Oathkeeper. The mounted endpoint
validates the short-lived RS256 token, enforces an exact Origin allowlist, caps message
size, and closes connections after a configurable bounded lifetime (default five
minutes). Clients must reconnect through Oathkeeper so revoked or expired sessions
are checked again. At this stage the endpoint accepts ping/pong only; it deliberately
rejects gameplay commands until the authoritative player→actor and player→Region
mappings exist.

## Important unresolved gameplay identity contract

The account's `player_id` is not yet proven to be the gameplay `actor_id`.
Migration 0017 creates the account-to-player identity row, while the gameplay actor
materialization/spawn lifecycle remains open. Until that mapping is implemented,
the Gateway must not copy `player_id` into `actor_id` by assumption.

The Region runtime already exposes trusted command admission through its host and
requires server-assigned `source_id`. A future ingress adapter must resolve the
player's current gameplay actor and target Region before constructing
`CommandEnvelope`; then it must submit through `ServerMultiRegionRuntime`, never
call a hosted Scheduler directly.

## Deployment notes

1. Replace the public-origin placeholder in `oathkeeper.yml`.
2. Change the Identity check URL and WebSocket upstream to private service addresses
   when Oathkeeper and the application run in separate containers/services.
3. Mount a private asymmetric JWK set at the configured path. Publish only the
   corresponding public key/JWKS to the Gateway verifier.
4. Do not expose Oathkeeper's API port (4456) publicly.
5. Do not expose the application WebSocket route around Oathkeeper.
6. Keep the Gateway upstream private so clients cannot bypass the proxy.

## Implementation status

- [x] Identity session introspection adapter.
- [x] Oathkeeper configuration template for cookie-session validation and short-lived ID tokens.
- [x] RS256 identity-token verifier and authenticated WebSocket handshake route.
- [x] Exact Origin allowlist, bounded message size, ping/pong, and connection lifetime.
- [ ] Provision Oathkeeper and its private JWK secret in deployment.
- [x] Implement the Network Gateway WebSocket endpoint and RS256 JWT verification for the handshake.
- [ ] Resolve `player_id → gameplay actor_id` through the authoritative player/actor lifecycle.
- [ ] Route commands to the correct Region through the Region host, with server-assigned
      source identity and existing bounded fair admission.
- [ ] Add bounded WebSocket lifetime, Origin validation, revocation/expiry reconnect behavior,
      replication, and command-status delivery.
- [ ] Verify the full flow in a controlled environment before enabling public multiplayer.

No tests, migrations, CI, or services were run as part of this source change.


### Headquarters spawn integration status

The published World now has a pure server-side Headquarters spawn resolver (`app/world_creation/spawn.py`). It derives a candidate from the verified immutable object/terrain/resource layers and does not trust client coordinates. This is not yet player admission: no durable gameplay player→actor mapping, atomic spawn reservation, actor state initialization, or player→Region ingress lookup exists. Do not map `player_id` to `actor_id`, and do not enable gameplay WebSocket messages until those pieces share a defined authoritative lifecycle.


### Player actor bootstrap integration

A Region module now persists the initial player actor in the Region's existing durable resource snapshot. The trusted host API `ServerMultiRegionRuntime.ensure_player_actor` derives actor/source/command identities from authenticated `player_id` and queues a spawn against the current Region ownership epoch. The authenticated WebSocket now calls this API after validating the Oathkeeper token, then waits for the committed actor projection and sends `player.actor.ready`. This is only the initial actor bootstrap response: gameplay commands and ongoing snapshot/event replication are still disabled. Client-supplied actor IDs and coordinates remain untrusted.
