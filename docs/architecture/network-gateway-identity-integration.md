# Knowcraft Network Gateway — Identity integration

Status: **Stage 2 partial — authenticated WebSocket, durable player actor bootstrap, immutable World bootstrap, mutable player-actor snapshot/event transport, and client character projection rendering implemented; authoritative movement and gameplay ingress pending**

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
minutes). The browser client reconnects through Oathkeeper after a bounded connection closes,
so revoked or expired sessions are checked again. Authentication failures (401/403
close codes) stop automatic retries and require the user to authenticate again. On connection, the Gateway asks the authoritative Region host to
create or recover the player's actor and sends `player.actor.ready` only after the
actor state is committed. The browser connects to the same-origin WebSocket after Identity reports an authenticated
session. The client waits for `player.actor.ready`, validates the committed actor projection,
and applies the server tile coordinate to the local player sprite. The Gateway streams the
verified immutable publication as world.snapshot.begin, one world.region.snapshot per Region,
and world.snapshot.end. The browser waits for the complete transfer and builds terrain,
resource anchors, and building groups from those published artifacts. The Gateway still accepts
ping/pong only and rejects gameplay commands until command authorization and live replication exist.

## Important unresolved gameplay identity contract

The account's `player_id` remains distinct from gameplay `actor_id`. The initial
mapping is stored in the Headquarters Region's durable `game.actors` resource:
the host derives a stable actor UUID from the authenticated player identity and
persists both identities together with the actor's spawn position. This is a
single-Region bootstrap mapping, not yet a world-wide actor index for Region transfer.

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
- [x] Resolve the initial `player_id → gameplay actor_id` mapping in the durable
      Headquarters Region resource; actor identity is generated by the trusted host.
- [ ] Route gameplay commands to the correct Region through the Region host, with
      server-assigned source identity and existing bounded fair admission.
- [x] Add bounded WebSocket lifetime, Origin validation, and revocation/expiry reconnect behavior.
- [x] Connect the browser NetworkClient to the same-origin authenticated Gateway, apply `player.actor.ready`, and render other committed player-actor projections through CharacterRegistry.
- [x] Deliver an integrity-checked initial published World snapshot (manifest, terrain, and object/resource layers) through the authenticated Gateway; the browser builds its initial map/buildings from that snapshot.
- [x] Add allowlisted mutable player-actor Region snapshots with committed state versions and ordered Domain Event replay; other gameplay resources remain excluded.
- [ ] Add live actor/world replication and command-status delivery.
- [ ] Verify the full flow in a controlled environment before enabling public multiplayer.

No tests, migrations, CI, or services were run as part of this source change.


### Headquarters spawn integration status

The published World has a server-side Headquarters spawn resolver (`app/world_creation/spawn.py`) that derives safe candidates from verified immutable object/terrain/resource layers. The Region-owned `game.actors` resource stores the authenticated `player_id`, server-generated `actor_id`, Region, and selected spawn coordinate. Scheduler commits the resource, command receipt, and `player.actor.spawned` event through the existing PostgreSQL fencing/Outbox boundary. The initial mapping is scoped to the Headquarters Region; a world-wide index and Region-transfer lifecycle remain open.


### Player actor bootstrap integration

A Region module now persists the initial player actor in the Region's existing durable resource snapshot. The trusted host API `ServerMultiRegionRuntime.ensure_player_actor` derives actor/source/command identities from authenticated `player_id` and queues a spawn against the current Region ownership epoch. The authenticated WebSocket calls this API after validating the Oathkeeper token, waits for the committed actor projection, and sends `player.actor.ready`. The browser transport now receives this projection and applies its tile position to the local player. The initial terrain and object presentation now come from the verified published World snapshot. The client uses only the committed actor spawn and does not synthesize bots. Mutable Region gameplay state and ongoing replication remain unavailable. Gameplay commands and ongoing snapshot/event replication remain disabled. The actor resource is currently limited to two Headquarters spawn slots. Client-supplied actor IDs and coordinates remain untrusted.


## Mutable Region snapshot and event replication (source implementation)

After immutable World publication, the Gateway sends a versioned runtime snapshot for every published Region. The current projection is strictly allowlisted to player actors; arbitrary internal Region resources are never serialized. Each snapshot carries the committed PostgreSQL `state_version`.

The authoritative commit procedure writes Region state, receipt, Domain Events, and Outbox rows in one transaction. It assigns each event `aggregate_id = ownership_unit_id`, `aggregate_version = next_state_version`, and an ordered `event_index`. The Gateway reads the Domain Event table through SELECT-only access, not Outbox claim/ack state. Events committed after the snapshot version are replayed in order; multi-event commits are paged by event_index without skipping the remainder.

The browser applies `player.actor.spawned` to its in-memory Region actor projection and dispatches accepted events as `knowcraft:world-event`. Other event types advance the cursor and are exposed to listeners but do not yet mutate a client projection. Bots, resources, building state, movement, and other gameplay state remain excluded. Source-only; not runtime-verified.


Event polling batches the per-Region cursors into one bounded SELECT per poll rather than issuing one query per Region. Each Region retains its own ordered cursor; there is intentionally no synthetic global World sequence.


### Player actor presentation

The browser reads the completed mutable Region snapshot and registers other `kind=player` actors as stable `CharacterRegistry` render records. For the authenticated local actor, WASD sends only a cardinal direction and a UUID command ID. Gateway derives the actor and source from the verified session, resolves the actor in the Headquarters Region, and submits through `ServerMultiRegionRuntime`; client actor/source IDs and coordinates are never accepted. `PlayerActorModule` validates the destination against the verified published terrain, resource footprints, object collision grids, and other actors. It commits the changed `game.actors` resource and `player.actor.moved` event through the existing Scheduler/PostgreSQL fenced transaction. The browser updates/interpolates only from that committed event; local `PlayerController.advance()` is disabled for the server actor. Movement cannot cross the owning Region boundary. This does not establish online presence or enable autonomous movement/mining, bots, resource mutation, or general gameplay commands.
