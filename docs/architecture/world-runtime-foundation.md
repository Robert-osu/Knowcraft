# Knowcraft World Runtime Foundation

Status: **Architecture baseline with partial server implementation**  
Scope: the authoritative model of the persistent shared world and the boundary between server simulation, PostgreSQL durability, and client presentation.

This document describes the current foundation and the target domain model. The implementation map and ordered work are maintained in [the Server Runtime roadmap](server-runtime-implementation-roadmap.md). A design statement is not evidence that its behavior is deployed or runtime-verified.

## 0. Application composition boundary

Application-local module registration and lifecycle are defined in [Module System Architecture](module-system-architecture.md). The Host composes subsystems through declared capabilities; it does not replace Region ownership, Scheduler execution, PostgreSQL fencing, or durable event delivery. The first source integration wraps the dialogue scheduler and optional gameplay Region host. Other domains remain to be migrated.

## 1. Authority boundary

- **Server runtime** is the intended authority for world state, actors, bots, tasks, resources, buildings, base coordination, and terminal communication.
- **Client runtime** handles rendering, animation, camera, UI, input, and transport of intent-bearing commands. It may interpolate presentation but may not decide authoritative outcomes.
- **PostgreSQL** is the selected transactional gameplay database. Authoritative commits atomically persist Region state, command outcome/receipt, domain events, and outbox while checking the installed Owner fencing epoch.
- **Control Plane** assigns Region placement and Owner/Coordinator authority. Control Plane authority and PostgreSQL commit authority are separate; a lease alone never authorizes a gameplay write.
- **Shared contracts** validate command/event envelopes. They do not grant a client permission to mutate the world.

Client visibility, tab activity, or player disconnection must never determine whether the persistent server world advances.

## 2. Authoritative mutation path

The intended path for a world-changing action is:

`client or internal producer -> trusted ingress -> Region Scheduler -> domain validation and transition -> PostgreSQL authoritative commit -> durable event/outbox -> consumer projections -> client replication`

Rules:

- Commands express requests; events report completed facts.
- The Scheduler owns execution order and the authoritative command/system boundary.
- Domain handlers validate current state and stage declared resource changes and events.
- In PostgreSQL-authoritative mode, a successful transition is committed through the fenced PostgreSQL boundary. State, result, terminal receipt, events, and outbox share one transaction.
- External effects do not run inside the authoritative transaction. They are delivered after commit through Outbox consumers and must be idempotent.
- A client snapshot or animation is a read-only projection, never a source of truth.
- A legacy writer must be disabled before the corresponding responsibility is enabled in the new server path. Two authoritative writers must never run for the same state.

This is the target boundary. The current repository contains substantial parts of the command, scheduling, commit, and delivery infrastructure, plus the initial internal player-spawn handler. It does not yet contain general gameplay command handlers or a complete client/server gameplay integration.

## 3. World model

The accepted spatial and ownership model is one persistent world divided into 16×16-cell Chunks. Adjacent Chunks are grouped into connected Regions. A Region is a logical simulation and ownership unit; it is not required to be rectangular or fixed-size.

### 3.1 World

A World has a stable `world_id` and owns the configuration and identity boundary for all spatial and gameplay data.

**Current implementation:** `world_id` is already carried by runtime, placement metadata, PostgreSQL state, receipts, events, and checkpoints. `WorldControlPlane` persists local placement snapshots per world.

**Still required:** a domain-level World definition/configuration contract that makes world identity, world rules/configuration version, and lifecycle explicit. Existing `world_id` usage is not yet a complete World aggregate.

### 3.2 Chunk

A Chunk is a stable spatial unit containing exactly 16×16 cells. Its identity is expressed in world chunk coordinates and must not change when Region grouping or physical server placement changes.

**Current implementation:** `control_plane.py` defines `ChunkCoordinate` and maps chunk coordinates to `RegionDefinition`; Region definitions contain connected sets of chunk coordinates.

**Still required:** authoritative Chunk contents/terrain representation, persistence and loading rules, cell/entity indexing, and boundary behavior between adjacent Chunks. The coordinate mapping is not a complete Chunk domain model.

### 3.3 Region

A Region is a connected set of Chunks with an independent Scheduler and one active Coordinator. Region ownership is protected by a monotonically increasing Owner epoch and a PostgreSQL fence. Different Regions may progress independently; there is no global simulation tick.

**Current implementation:** `RegionDefinition`, local chunk-to-Region placement, `ServerMultiRegionRuntime`, per-Region Scheduler threads, local readiness/admission gates, ownership grant lifecycle, PostgreSQL fence installation/revocation, and fenced authoritative commit adapters exist in source.

**Still required:** enforcing generation-aware lifecycle orchestration, complete recovery before readiness, checkpoint/recovery execution, production domain-system registration, and deployment/independent verification of the PostgreSQL trust boundary. The local readiness gate is not the complete lifecycle contract.

### 3.4 Entity

Entities are the domain objects that exist in the world: players, bots, resources, buildings, and other interactive objects. Each entity needs a stable identity, type/schema version, owning Region or other explicit ownership scope, authoritative state, and domain-specific behavior.

**Current implementation:** gameplay record contracts include task assignments and Region state, and the initial player actor is stored in a Region-owned resource. Existing client gameplay contains legacy representations of game objects. There is not yet one unified authoritative Entity model/repository covering all gameplay entities and connected to the Region Scheduler.

**Still required:** define the Entity identity and lifecycle contract, spatial ownership/indexing, domain-specific state schemas, and migration adapters from existing gameplay objects. Do not create a generic entity abstraction that erases meaningful differences between resources, bots, players, and buildings.

## 4. World State and recovery classes

Every authoritative state item must be assigned to one recovery class before it is integrated:

| Class | Guarantee | Examples | Storage direction |
|---|---|---|---|
| Exact durable | Acknowledged outcome must survive restart without being repeated or lost | inventory/resource changes, completed task outcomes, building state, command receipts | PostgreSQL authoritative transaction and durable event records |
| Checkpointed/resumable | Restore from a compatible checkpoint and replay/reconcile eligible progress | movement position, long-running operation progress, bot route progress | PostgreSQL checkpoints plus committed events, with explicit recovery policy |
| Ephemeral/rebuilt | Not required to survive restart; reconstruct from authoritative data | animation phase, interpolation, particles, transient UI state | process/client memory and presentation reconstruction |

**Current implementation:** `ResourceRegistry` provides scoped in-memory Region resources and staged publication after commit. PostgreSQL models and adapters provide Region state, ownership fences, receipts, events, outbox, task-assignment record shape, and checkpoint record shape. Read-only recovery adapters can load checkpoints/events.

**Still required:** domain resource schemas, assignment repository integration, checkpoint save/recovery orchestration, exact-versus-resumable field classification, and production domain systems. The in-memory ResourceRegistry is not the durable world store; the existence of checkpoint models/readers is not proof that recovery is implemented.

## 5. Execution and activity modes

Client modes: `ACTIVE`, `BACKGROUND`, `SUSPENDED`. Client background mode suppresses presentation work; it does not pause the server world.

Server modes: `ACTIVE`, `LOW_ACTIVITY`, `SUSPENDED`. These are explicit world/Region policies and must not be inferred from browser visibility. Reduced evaluation frequency must preserve logical world time and due transitions.

The Scheduler currently provides bounded per-source command queues, DRR admission, command/system execution, declared resource access, and PostgreSQL commit integration. Its local fairness and execution budgets are not cluster-wide capacity guarantees. Operation-specific fidelity and due-event execution still require domain contracts.

## 6. Current implementation map

| Area | Source present | Actual boundary / remaining work |
|---|---|---|
| World identity and placement | `world_id`, `WorldControlPlane`, placement persistence; immutable World Creation versions and published Region artifacts have a PostgreSQL repository contract | a source adapter now exposes verified terrain as an immutable RegionModule capability and maps each 16×16 Region to a singleton Chunk; opt-in application-lifespan loading is wired; database provisioning and a published World remain prerequisites |
| Chunk geometry and directory | 16×16 Chunk architecture, `ChunkCoordinate`, chunk-to-Region mapping | No complete authoritative Chunk contents/cell model |
| Region runtime | `RegionDefinition`, `ServerMultiRegionRuntime`, per-Region Scheduler | Lifecycle/recovery orchestration and production systems remain incomplete |
| Entity domain | Legacy client objects and partial gameplay record contracts | No unified authoritative Entity model/repository |
| Scheduler and command boundary | DRR, command envelopes, scoped resources, receipt lifecycle | Authenticated network ingress and production handlers remain open |
| PostgreSQL authority | Fenced commit, receipt, event/outbox, Inbox adapters and migrations in source | Migrations, credentials, pgsodium, and privilege boundary are not verified on the target server |
| Domain event consumer | Headquarters assignment report/conflict consumer and publisher factory | Application lifespan injection and authoritative bot event production remain open |
| Recovery | Checkpoint/event schemas and read adapters | Enforcing recovery coordinator, checkpoint lifecycle, and assignment repository remain open |
| Client integration | Existing client game and presentation | Initial immutable published-World snapshot and actor projection wired; mutable gameplay replication and command ingress remain open |

### Published World bootstrap boundary (partial)

World Creation now has a separate immutable PostgreSQL publication schema and
repository adapter. A published snapshot contains the versioned World definition,
layout, generation profiles, validation report, manifest digest, and exact
Region artifact set. The publisher role can append and read these records; the
gameplay Runtime role can only read them. This store is not the authoritative
gameplay state store and is not part of the fenced gameplay commit transaction.

The source handoff adapter consumes `PublishedWorldSnapshot`, verifies the terrain artifacts, exposes each Region's immutable terrain through the `world.terrain` RegionModule capability, and maps each generated 16×16 World Creation Region to the existing singleton Chunk/Region placement contract. `app/main.py` now performs this handoff when `KNOWCRAFT_PUBLISHED_WORLD_VERSION` is configured: it loads the published snapshot through the gameplay Engine's SELECT-only World Creation grants, passes the terrain module definitions into `ServerMultiRegionRuntime`, and registers the published layout before start. Runtime then acquires Control Plane ownership and installs the PostgreSQL fence before readiness. Migration 0015, role provisioning, and publication of the selected World remain deployment prerequisites. It must not create fake gameplay writes or
let the normal gameplay runtime role author World definitions. Migration 0015
and the publisher role are source contracts only until provisioned and applied.

## 7. Migration rules

1. Inventory the existing client/gameplay model before designing a replacement.
2. Reuse content, identifiers, rules, assets, and behavior where their semantics remain valid; adapt their authority and persistence boundaries rather than copying client mutation code into the server.
3. Define World, Chunk, Region, Entity, and World State contracts against the real existing gameplay objects and current Scheduler/PostgreSQL interfaces.
4. Migrate one domain responsibility at a time: command -> authoritative validation -> commit -> event -> projection/replication.
5. Disable the old writer for that responsibility before enabling the new authoritative writer.
6. Preserve presentation assets and client behavior as projections unless a gameplay rule is explicitly moved to the server.
7. Record implementation status separately from design status and deployment verification.

## 8. Explicitly deferred

- Multi-server deployment, distributed Control Plane activation, Worker execution, and PostgreSQL HA until scale-out is required.
- Remote broker transport until a remote consumer boundary is required.
- A global simulation tick.
- A universal Entity base class that forces unrelated domain objects into one state shape.

World creation, idempotent bootstrap, and client/server integration are specified in [World Creation Architecture](world-creation.md). The initial World Creation Region-to-runtime mapping is one 16×16 Region per singleton Chunk; see that contract for the explicit adapter.

See [the distributed-world architecture](distributed-world-runtime-design.md), [PostgreSQL write boundary](postgres-runtime-write-boundary.md), and [the implementation roadmap](server-runtime-implementation-roadmap.md) for detailed invariants and ordered work.


### Published terrain Runtime handoff status

`app/world_creation/runtime_bootstrap.py` now contains the source adapter for
verified terrain capability registration and Region-to-singleton-Chunk placement.
The capability is immutable World Creation input, not gameplay mutable state;
normal gameplay writes remain behind the existing fenced commit path. The adapter
does not itself create a Headquarters or player entity. The published object/resource layers, separate player actor module, and authenticated immutable client snapshot adapter now provide those initial bootstrap slices. Migration application and runtime verification remain open. Application wiring is opt-in
and has not been exercised against PostgreSQL or etcd.


### Headquarters and initial spawn resolution (partial)

World Creation includes the versioned `knowcraft.objects.starting-base@1` object layer. For Region (0,0), it publishes the Headquarters at (10,10), the Terminal at offset (-3,+2), the Headquarters collision/occlusion grids, and two local spawn candidates. The preferred initial spawn is the right-hand candidate. These records are immutable world configuration, not live building entities or player actors.

`app/world_creation/spawn.py` resolves one candidate from a fully verified published snapshot. It validates the Headquarters metadata, collision grid, Region mapping, terrain walkability, resource occupancy, and a caller-provided occupied-cell projection. Selection is deterministic and prefers the configured initial tile. This pure helper does not reserve the cell or create an actor; the Region-owned `game.actors` resource and Scheduler command now perform the serialized reservation and actor insertion under the existing PostgreSQL fence. General gameplay commands remain disabled until their own authorization and replication contracts exist.

The client building system now treats overlap as a collision-grid question rather than a rectangular-footprint question. This permits the intended isometric Headquarters/Terminal footprint overlap where their blocked cells do not conflict. `isBlocked` checks every covering building so an overlapping non-blocking cell cannot hide another building's blocked cell.


### Region player actors — initial Headquarters bootstrap

The published World bootstrap composes `gameplay.player_actors` for the Regions when the immutable `starting_base` layer exists. Only the Headquarters Region installs the durable `game.actors` resource and internal `player.spawn` command. It allocates only the two safe Headquarters slots resolved from the published snapshot, rejects occupied slots, and emits `player.actor.spawned` through the Region Outbox. Because the resource participates in the Scheduler's existing Region snapshot/receipt/event commit, actor creation is restored with Region state after restart.

`ServerMultiRegionRuntime.ensure_player_actor(region_id, player_id=...)` is a trusted host API. It accepts only the canonical authenticated Identity `player_id`; it derives a stable server-side actor UUID, command ID, and source ID, checks the durable Region actor resource for an existing mapping, then submits the internal command under the current Region ownership epoch. It does not accept client coordinates, `actor_id`, or `source_id`.

This is the initial single-Region actor lifecycle, not yet complete world-wide player indexing or movement. The starting Headquarters currently has two reserved spawn slots; once both are occupied, additional new players are rejected until a later spawn-area expansion or actor movement frees capacity. The Gateway calls this host API after session authentication; no client message may invoke `player.spawn` directly.


### Player actor state handoff

The published World bootstrap composes the Region-owned `gameplay.player_actors`
module when the `starting_base` object layer exists. The module installs the
command-owned `game.actors` resource only in the Region containing Headquarters.
The resource is restored through the existing exact Region resource snapshot and
committed by the Scheduler with the command receipt and Outbox event. The Gateway's
trusted host call is responsible for resolving the authenticated `player_id` into
the stable server-generated actor identity; World Creation remains immutable and
does not own account/player identity.


## Initial published World snapshot

The authenticated Gateway streams the immutable published World bootstrap after player actor readiness. app/world_creation/client_snapshot.py verifies the publication's World identity, exact terrain/layer digest coverage, each terrain artifact digest, and each Region layer against its pinned generation request before producing a detached JSON projection. The wire sequence is world.snapshot.begin, one world.region.snapshot per Region, and world.snapshot.end.

The browser waits for the complete snapshot before loading the game presentation. WorldBootstrap constructs the terrain TileMap, resource anchors, and Headquarters/Terminal building definitions and placements from the server-provided Region artifacts. The ground manager no longer fills missing cells with local procedural terrain when an authoritative published map is present; movement navigation is bounded to published Region coordinates. The committed player.actor.ready coordinate is reapplied after presentation bootstrap so local initialization cannot overwrite the server-selected spawn. The client validates that the actor belongs to a published Region and occupies a walkable tile; it does not choose a fallback spawn or synthesize local-only bots.

This first snapshot is intentionally immutable World Creation data (manifest, terrain, and generated object/resource layers). It is not a snapshot of mutable game.actors, depleted resources, bot state, or other live Region resources. Those require additional allowlisted projections and domain-event reducers. The only enabled gameplay command is direction-only player movement within the Headquarters Region. No tests, CI, migration, or runtime execution were performed for this source change.


### Mutable Region snapshot and Domain Event replication (partial)

The Gateway reads each committed Region state row through the SELECT-only gameplay role and projects only `game.actors`. State and `state_version` come from the same row. The authoritative PostgreSQL commit function inserts Domain Events in that same transaction and stamps them with the Region's next state version and event_index. A bounded read-only query resumes after the snapshot cursor; browser replication does not use Outbox claim/ack or write paths.

The browser stores a runtime projection per Region, applies `player.actor.spawned`, and dispatches accepted events as `knowcraft:world-event`. The client reduces `player.actor.spawned` and `player.actor.moved` and renders the player projection. The authenticated Gateway accepts direction-only movement intents; the Region handler validates walkability/occupancy and commits actor state plus event under the existing PostgreSQL fence. Movement is currently restricted to the Headquarters Region. Bots, mutable resources/buildings, actor transfer, and cross-server Region routing remain open. No tests, migrations, CI, deployment, or runtime execution were performed.


Event replay polling batches all active Region cursors into one bounded database read per connection poll. Region-local event order is preserved independently; the protocol does not introduce a cross-Region total order.


## Player actor presentation boundary

Committed `game.actors` projections are now connected to `CharacterRegistry` and `WorldSceneRenderer`: the authenticated local actor remains the primary controlled character, while other persisted player actors are read-only render records. The client does not infer online presence from persisted actor existence. WASD now sends cardinal direction intents through the authenticated Gateway. `PlayerActorModule` validates the step against the server-derived published-world walkability mask (earth terrain minus resource footprints and blocked object collision cells) and current actor occupancy. The Scheduler commits `game.actors` and `player.actor.moved` atomically through the PostgreSQL fenced transaction. `PlayerController.advance()` is disabled for the authenticated server actor; the browser interpolates only toward committed movement events. Movement is restricted to the actor's initial Headquarters Region; boundary crossing is rejected until actor transfer is implemented. Autonomous player movement/mining and other gameplay mutations remain disabled.
