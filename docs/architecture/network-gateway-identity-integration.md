# Knowcraft Network Gateway — Identity integration

Status: **Stage 2 partial — authenticated WebSocket, durable actor bootstrap, World/runtime snapshots, actor rendering, directory-backed actor location lookup, direction-only movement, local dual-Region transfer orchestration, and client transfer reducers implemented in source; migrations are unapplied; remote owner routing, live in-process repair after a failed publication, and broader gameplay ingress remain pending**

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
and applies the server tile coordinate to the local player sprite. The Gateway streams immutable World and mutable actor snapshots, then replays committed Region events. It accepts only `player.move` commands containing a cardinal direction and UUID command ID; identity, actor, source, Region, and destination are derived or validated server-side. Other gameplay commands remain disabled.

## Important unresolved gameplay identity contract

The account's `player_id` remains distinct from gameplay `actor_id`. The initial
mapping is created in the Headquarters Region's durable `game.actors` resource:
the host derives a stable actor UUID from the authenticated player identity and
persists both identities together with the actor's spawn position. The
`game.actors` resource is now installed in every published Region, while spawn
remains Headquarters-only. The world-wide directory is transactionally projected
from committed Region state; actor transfer and remote owner routing are still pending.

The Region runtime exposes trusted command admission through its host and
requires server-assigned `source_id`. Movement ingress resolves the actor's current
Region through the DB-maintained directory and submits through
`ServerMultiRegionRuntime`, never directly to a hosted Scheduler. The directory and
current-Region lookup are implemented in source. Boundary movement remains disabled
until both Schedulers can prepare/freeze and publish the transfer, and remote owner
routing can reach the current Region host.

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
- [x] Route direction-only `player.move` through the trusted Region host with server-derived
      actor/source identity and bounded fair admission; this first path is HQ-Region-only.
- [x] Add bounded WebSocket lifetime, Origin validation, and revocation/expiry reconnect behavior.
- [x] Connect the browser NetworkClient to the same-origin authenticated Gateway, apply `player.actor.ready`, and render other committed player-actor projections through CharacterRegistry.
- [x] Deliver an integrity-checked initial published World snapshot (manifest, terrain, and object/resource layers) through the authenticated Gateway; the browser builds its initial map/buildings from that snapshot.
- [x] Add allowlisted mutable player-actor Region snapshots with committed state versions and ordered Domain Event replay; other gameplay resources remain excluded.
- [x] Replicate committed player movement events into client actor projections.
- [x] Add source schema/models for the world actor directory and transfer journal in migration `0018_actor_region_transfer` (not applied; runtime roles are SELECT-only).
- [x] Add migration `0019_actor_directory_sync`: authoritative Region-state writes synchronize the directory transactionally; ordinary commits cannot change an actor's Region. (Not applied.)
- [x] Add migration `0020_atomic_actor_region_transfer` and the trusted committer adapter for one PostgreSQL transaction across both Region states, fences, receipt, directory, journal, Domain Events, and Outbox. (Not applied.)
- [x] Add migration `0021_player_actor_resource_bootstrap` to backfill `game.actors` in every player-enabled published Region. (Not applied.)
- [x] Wire local source/destination Scheduler admission closure, drain, suspension, atomic commit, and owner-thread publication of both committed snapshots.
- [x] Reduce committed transfer-out/in Domain Events in the browser and update the local actor's Region only from transfer-in.
- [ ] Add cross-server routing to current Region owners and authenticated internal RPC (contract: `region-actor-transfer-protocol.md`).
- [ ] Add broader entity replication and durable command-status delivery.
- [ ] Verify the full flow in a controlled environment before enabling public multiplayer.

No tests, migrations, CI, or services were run as part of this source change.


### Headquarters spawn integration status

The published World has a server-side Headquarters spawn resolver (`app/world_creation/spawn.py`) that derives safe candidates from verified immutable object/terrain/resource layers. The Region-owned `game.actors` resource stores the authenticated `player_id`, server-generated `actor_id`, Region, and selected spawn coordinate. Scheduler commits the resource, command receipt, and `player.actor.spawned` event through the existing PostgreSQL fencing/Outbox boundary. The initial spawn is scoped to the Headquarters Region; the DB-maintained world-wide actor directory resolves the current Region after transfer.


### Player actor bootstrap integration

A Region module now persists the initial player actor in the Headquarters Region's existing durable resource snapshot and installs an empty actor collection in every other published Region. The trusted host API `ServerMultiRegionRuntime.ensure_player_actor` derives actor/source/command identities from authenticated `player_id` and queues a spawn against the current Region ownership epoch. The authenticated WebSocket calls this API after validating the Oathkeeper token, waits for the committed actor projection, and sends `player.actor.ready`. The browser transport now receives this projection and applies its tile position to the local player. The initial terrain and object presentation now come from the verified published World snapshot. The client uses only the committed actor spawn and does not synthesize bots. Mutable actor snapshots and ordered event replay are available. Direction-only player movement is handled in the current Region. A local source path freezes both co-located Region Schedulers and commits boundary transfer atomically; it rejects remote destination owners. Headquarters spawn candidates now include every verified passable cell in the published HQ footprint, with resource/object collision and current actor occupancy checked before selection; capacity is bounded by the available safe cells rather than the original two authored points. Client-supplied actor IDs and coordinates remain untrusted.


## Mutable Region snapshot and event replication (source implementation)

After immutable World publication, the Gateway sends a versioned runtime snapshot for every published Region. The current projection is strictly allowlisted to player actors; arbitrary internal Region resources are never serialized. Each snapshot carries the committed PostgreSQL `state_version`.

The authoritative commit procedure writes Region state, receipt, Domain Events, and Outbox rows in one transaction. It assigns each event `aggregate_id = ownership_unit_id`, `aggregate_version = next_state_version`, and an ordered `event_index`. The Gateway reads the Domain Event table through SELECT-only access, not Outbox claim/ack state. Events committed after the snapshot version are replayed in order; multi-event commits are paged by event_index without skipping the remainder.

The browser applies `player.actor.spawned`, `player.actor.moved`, `player.actor.transferred_out`, and `player.actor.transferred_in` to its in-memory Region actor projection and dispatches accepted events as `knowcraft:world-event`. Transfer-in updates the local player Region only after the committed event arrives; if Region-local event streams arrive out of order, the client buffers transfer-in until its source Region matches the local actor's current Region. Bots, resources, building state, and other gameplay state remain excluded. Source-only; not runtime-verified.


Event polling batches the per-Region cursors into one bounded SELECT per poll rather than issuing one query per Region. Each Region retains its own ordered cursor; there is intentionally no synthetic global World sequence.


### Player actor presentation

The browser reads the completed mutable Region snapshot and registers other `kind=player` actors as stable `CharacterRegistry` render records. For the authenticated local actor, WASD sends only a cardinal direction and a UUID command ID. Gateway derives actor/source identity from the verified session and resolves the current Region from the DB-maintained directory; client actor/source IDs and coordinates are never accepted. In-Region movement uses the owning Scheduler. A boundary step between two Regions co-located on this process closes admission, drains queues, suspends both Schedulers, and invokes the atomic dual-fence PostgreSQL transfer transaction. Both committed snapshots are then published on their respective Scheduler threads before admission reopens. A lost DB response is reconciled from the atomic command receipt; an unresolved outcome fails both Regions closed. The browser updates only from committed movement/transfer events. Remote destination owners and cross-process RPC remain unavailable. A process restart reacquires ownership and restores both Regions from committed PostgreSQL snapshots; if the process remains alive but cannot publish, both Regions stay failed-closed. Migrations `0018`–`0021` are source-only and unapplied. This does not establish online presence or enable autonomous movement/mining, bots, resource mutation, or general gameplay commands.
