# Knowcraft — Region actor transfer protocol

Status: **Contract accepted; PostgreSQL transfer source, local dual-Scheduler orchestration, and client transfer reducers are implemented but migrations are unapplied. Remote-owner routing and crash recovery remain pending; cross-Region movement is not deployment-ready.**

## 1. Purpose and non-goals

This contract defines how one player actor changes its authoritative Region without ever
being authoritative in two Regions or disappearing after a partial failure. It applies
to player actors first; bot/entity transfer requires a separate domain policy.

A transfer is not two ordinary Region commands and is not a best-effort copy followed
by deletion. It is one PostgreSQL-authoritative cross-Region state transition guarded
by both Regions' current ownership capabilities.

## 2. Invariants

1. An actor has exactly one authoritative Region at a time.
2. The authenticated Identity `player_id` is the lookup principal. `actor_id` and
   current Region are resolved by trusted server-side state; none are accepted from
   the client.
3. A transfer has a globally unique, retry-stable `transfer_id`. Reusing it with
   different actor, source, destination, or payload semantics is a conflict.
4. The source and destination PostgreSQL ownership fences are both checked in the
   same database transaction that changes both Region states.
5. Both fence rows are locked in deterministic lexical
   `(world_id, ownership_unit_id)` order. The transaction verifies Owner proof,
   Owner epoch, Coordinator identity/epoch/proof, grant identity, Control Plane
   revision, signed attestation, and unexpired lease for each Region.
6. The source actor removal, destination actor insertion, world-wide actor-directory
   update, transfer journal terminal state, command receipt, both Region event rows,
   and both Outbox rows commit or roll back together.
7. No Region Scheduler publishes staged in-memory replacements before PostgreSQL
   reports the cross-Region transaction committed.
8. A stale Owner or Coordinator cannot complete or acknowledge a transfer after
   either fence changes. A lease expiry at commit time rejects the entire transfer.
9. Delivery is at-least-once. `transfer_id` and event IDs make recovery and replay
   idempotent; they do not imply exactly-once network delivery.
10. No global simulation tick or global event sequence is introduced. Each Region
    retains its own monotonically increasing state version and event index.

## 3. Persistent records

### World actor directory

Add a gameplay-owned directory keyed by `(world_id, player_id)` with unique
`actor_id` and current `ownership_unit_id`. The directory is the authoritative
world-wide lookup for player actors, not a cache of client claims.

The directory row must be changed only by the same privileged transaction that
changes the Region actor resources. Runtime credentials receive SELECT only;
writes are available only through the dedicated SECURITY DEFINER transfer procedure.
The row also stores a monotonically increasing actor-location version to detect stale
Gateway lookups and reconnect races.

### Transfer journal

An append-preserving transfer identity record stores:
- `world_id`, `transfer_id`, `player_id`, `actor_id`;
- source and destination Region IDs;
- source and destination expected/committed state versions;
- semantic fingerprint and the initiating source command identity;
- status and timestamps.

The unique key is `(world_id, transfer_id)`. A second unique active-transfer
constraint prevents two simultaneous transfers for the same actor. Terminal records
are retained for the configured idempotency/recovery horizon; deletion must not
permit a stale retry to execute again.

The journal is not a distributed lock and never grants ownership. PostgreSQL fences
remain the commit authority.

## 4. Transfer state machine

1. **Requested** — source Scheduler receives a direction/task intent and determines
   from authoritative position that the next cell belongs to another Region.
2. **Prepared** — trusted host resolves the destination Region from the immutable
   World layout, obtains current source and destination Owner/Coordinator
   capabilities, and both Region schedulers prepare detached resource replacements.
   The destination validates terrain, collision, occupancy, and a reserved arrival
   cell. The actor remains authoritative in the source while prepared.
3. **Committed** — one PostgreSQL transaction locks both fences in deterministic
   order, revalidates both capabilities and leases, checks both expected state
   versions, validates the directory/source actor/destination absence, applies the
   source removal and destination insertion, updates the directory and journal,
   completes the initiating receipt, and inserts source/destination events and Outbox
   rows. This is the only authority handoff point.
4. **Published** — after commit, both local Schedulers publish their prepared
   resource snapshots. If either process crashes before publication, startup
   restores both Regions from PostgreSQL; no compensating transfer is required.
5. **Replicated** — Gateway reads both Region-local events and updates the actor
   projection. The client changes its active Region cursor set only from committed
   events/snapshots.

A prepared transfer may be cancelled only before the atomic commit. Cancellation is
idempotent and releases the destination reservation. After commit, rollback is a new
explicit reverse transfer, never an edit to the completed journal row.

## 5. Atomic PostgreSQL boundary

The new privileged transfer function must be a single SECURITY DEFINER entry point.
It must not call two independently exposed application commits and rely on the caller
to keep them in one transaction.

The function must:
- verify both Coordinator attestations with the existing database-side Ed25519
  verifier, including the exact signed lease metadata;
- lock both fence rows in stable order and validate all Owner/Coordinator proofs
  against installed fence rows;
- reject source/destination equality, stale versions, expired leases, mismatched
  directory ownership, missing source actor, duplicate destination actor/player,
  occupied destination tile, or transfer-ID semantic conflicts;
- update both `gameplay_region_states` rows, the actor directory, transfer journal,
  and the source command receipt;
- insert a source `player.actor.transferred_out` event and destination
  `player.actor.transferred_in` event with deterministic IDs and each Region's
  own next state version/event index, plus corresponding Outbox rows;
- return both committed versions and event IDs;
- grant EXECUTE only to the restricted gameplay runtime role; PUBLIC and fencer
  roles receive no access. Base table DML remains denied to runtime credentials.

The transfer function must verify the actor movement itself; it must not accept
arbitrary replacement Region JSON from the caller. It should extract the canonical
actor from the source state, validate the destination cell against server-derived
destination walkability/occupancy inputs or a trusted destination preparation record,
and construct both `game.actors` arrays inside PostgreSQL.

## 6. Scheduler and host integration

The transfer is a special cross-Region Scheduler transaction, not a normal handler
that writes another Region's resources. The source Scheduler owns the initiating
command and freezes further commands for that actor while the transfer is prepared.
The destination Scheduler owns only a bounded arrival reservation until commit.

The trusted host coordinates preparation and invokes the one DB transfer boundary.
It may not call a Scheduler directly to mutate state, and a Gateway request may not
invoke the DB procedure. After commit, the host sends the committed result to both
Schedulers to publish the exact prepared replacements. A publication mismatch marks
the affected Region not-ready and forces restoration from PostgreSQL before further
admission.

The host must route preparation to the actual current Region owners. Local
`WorldControlPlane` placement metadata is not a cross-server RPC mechanism. Remote
owner transport, authenticated internal RPC, bounded deadlines, retry identity, and
owner-change handling are prerequisites for multi-server transfer.

## 7. Failure and recovery

- Failure before DB commit: source remains authoritative; destination reservation is
  discarded or expires. Retry uses the same transfer ID and semantics.
- Failure during DB transaction: PostgreSQL rolls back both Region writes and all
  transfer metadata.
- DB commit succeeds but caller loses the response: retry returns the existing
  committed transfer result; it must not move the actor again.
- Process crash after commit but before Scheduler publication: both Regions restore
  from committed PostgreSQL state before becoming ready.
- Owner changes during preparation: the commit fails its fence check; preparation is
  discarded and retried against the new grants.
- One Region is unavailable: no transfer commits. The actor remains at source.
- Event delivery or client disconnect: the actor remains at the committed destination;
  reconnect resolves current Region through the world actor directory and resumes
  independent Region event cursors.

## 8. Rollout gates

Do not enable cross-Region movement until all are complete:

- [ ] actor directory and transfer journal migration;
- [x] dual-fence, dual-attestation atomic PostgreSQL procedure and restricted grants (migration 0020; source-only);
- [x] committer adapter and deterministic transfer identity/result;
- [x] local source/destination Scheduler freeze and committed-snapshot publication;
- [ ] crash recovery when the process fails after DB commit but before both local Schedulers publish;
- [ ] cross-server owner routing and authenticated internal RPC;
- [x] Gateway current-Region lookup from the actor directory for locally hosted owners;
- [x] client snapshot/event reducers for transfer-out and transfer-in;
- [ ] static audit of every failure window and concurrency interleaving;
- [ ] explicit user approval for migrations, tests, and runtime verification.

Until the migrations are applied and remote-owner routing/crash recovery are complete,
Region-boundary movement is not deployment-ready. The browser never predicts or locally
applies a Region transfer; it changes the local actor Region only from committed events.

 
## Directory consistency — source implementation

Migration `0019_actor_directory_sync` adds an AFTER trigger to
`gameplay_region_states`. For every committed Region state write containing
`game.actors`, the trigger validates player/actor UUIDs and the actor's
`region_id`, then synchronizes `gameplay_player_actor_directory` in the same
PostgreSQL transaction. New actors are registered and same-Region actor updates refresh the projection.
Removing an actor (including removing the resource) is rejected unless an exact
prepared transfer journal row authorizes that actor and source Region. A duplicate
player/actor identity is rejected. An existing directory identity cannot change
Region through an ordinary Region commit; that transition is reserved for the
dual-fence transfer procedure.

The trigger is SECURITY DEFINER, has a fixed search_path, is owned by the
authoritative table owner, and is not executable directly by runtime/fencer
roles. The runtime/fencer roles retain SELECT-only access to the directory and
journal.

This closes the ordinary-spawn/movement directory-maintenance gap. It does not
implement the transfer transaction: directory synchronization alone cannot
atomically move an actor between two Regions, verify both fences, or coordinate
the two Schedulers. Migration 0019 is source-only and has not been applied.


## Atomic database boundary — source implementation

Migration `0020_atomic_actor_region_transfer` adds
`gameplay_actor_region_transfer_commit_verified` and its private fence-check
helper. The entry point accepts a durable `player.move` receipt, direction,
expected versions, a pinned published World version, and two trusted Owner /
Coordinator capability documents. It does not accept replacement Region JSON,
destination coordinates, actor arrays, or a caller-supplied walkability result.

The function locks both Owner fence rows in stable Region-id order, checks each
installed Owner proof and Coordinator proof, verifies each signed attestation
inside PostgreSQL, and checks both leases against database time. It then locks
the source receipt and both Region states, verifies the directory's source
location, derives the adjacent destination tile from the stored actor position
and command direction, and checks the published terrain and exact layer digests.
Earth terrain is required; resource footprints and blocked object collision-grid
cells are rejected; existing destination player actors are checked for occupancy.

The source actor removal is authorized by a prepared journal row. The destination
actor insertion, directory location-version increment, both Region state-version
increments, source receipt completion, committed transfer journal, two ordered
Region Domain Events, and both Outbox rows are committed in the same PostgreSQL
transaction. Retries use a deterministic transfer identity and replay the stored
committed versions/event identities.

`PostgresAuthoritativeCommitter.commit_actor_region_transfer` supplies the
trusted adapter and serializes both Region capabilities. Runtime startup now pins
the verified `published_world_definition_version` used by this SQL boundary.

The local source implementation freezes both co-located Region Schedulers after
closing admission and draining queued commands, invokes the atomic transfer procedure,
reloads both committed snapshots, and publishes them on each Scheduler's owner thread
before reopening admission. A committed receipt is used to distinguish a lost DB
response from a rolled-back transfer; unresolved outcomes keep both Regions failed
closed. The Gateway resolves the current actor Region from the directory. The client
reduces transfer-out/in events and changes its local Region only from the committed
transfer-in event.

The implementation is still source-only: migrations 0018–0021 have not been applied.
The local orchestrator cannot transfer to a Region owned by another process, and a
process crash between DB commit and local publication still requires explicit recovery
before readiness may reopen. Do not enable public cross-Region movement until those
gates and the static concurrency audit are complete.
