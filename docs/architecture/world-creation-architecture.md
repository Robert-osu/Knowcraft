# Knowcraft World Creation Architecture

Status: **DESIGNED — integration contract; no production world-creation service is implemented yet**  
Scope: create, initialize, recover, and expose a persistent world using the existing client content/generators and the existing Region Scheduler / Control Plane / PostgreSQL authority boundary.

This document owns the World Creation Pipeline contract. The World Runtime Foundation owns the domain model; the Server Runtime roadmap owns implementation order. Source presence and design acceptance are not runtime/deployment verification.

## 1. Audit conclusion

The current game has a client-side world construction path, but not a server-authoritative persistent world-creation path.

Existing client path:
- `app/static/new-world.js` creates a fresh random `WORLD_SESSION_ID` each page load, owns the player/rendering state, and calls `WorldBootstrap.initialize()`.
- `app/static/tile-world/core/world-bootstrap.js` builds the client TileMap, tile/entity registries, navigation, fixed initial Headquarters placement, player spawn, and local bots.
- `TileMap.create({ tileWidth, tileHeight })` is unbounded when width/height are omitted and stores cell overrides in process memory.
- Terrain/resource distribution is deterministic from coordinates and generator functions, but the ground-variation seed is hard-coded in the bootstrap. It is not a persisted world seed/version.
- The current page path does not call `ClientWorldRuntime` or `WorldNetworkClient`, and `new-world.js` contains no world-creation API request. Its localStorage key selects the active presentation mode; it is not a world save.
- The client therefore reconstructs a presentation/simulation instance on load. Its random session ID is not a stable World identity.

Existing server path:
- `WorldControlPlane` persists Region/Chunk placement metadata and `RegionDefinition` validates connected Chunk sets.
- `ServerMultiRegionRuntime` restores/registers placed Regions, creates one Scheduler per Region, and can install PostgreSQL fencing when configured.
- `gameplay_region_states`, ownership fences, receipts, domain events, outbox, and checkpoint records provide parts of the durable Region execution boundary.
- `app/main.py` starts the optional gameplay runtime from deployment configuration and requires preconfigured `KNOWCRAFT_REGIONS_JSON` or persisted placement. It does not create a World, derive Region placement from a world manifest, generate initial world state, or expose a world creation endpoint.
- No complete World catalog/manifest, Chunk content persistence, Entity repository, or world bootstrap coordinator is present in the inspected source.

**Conclusion:** do not replace the existing tile renderer, terrain algorithms, entity definitions, or Region runtime. Add a server-side World Creation Pipeline and explicit adapters. The existing client bootstrap must become a consumer of a world manifest/snapshot, not the authority that creates the world.

## 2. Design principles

1. Stable World identity is independent of browser tab, process, session, or server.
2. A seed plus immutable generator/content versions determines reproducible procedural terrain. A generator upgrade must not silently rewrite an existing World.
3. Chunk identity and geometry are stable: one Chunk is 16×16 world cells.
4. Region grouping/ownership is an operational partition and must not change Chunk coordinates or procedural results.
5. Server owns authoritative initial entities, resources, buildings, spawn reservations, and all subsequent mutations.
6. Client owns textures, rendering, camera, animation, input capture, and presentation caches.
7. World creation is idempotent and restartable. Partial creation is visible as CREATING/FAILED, never advertised as READY.
8. A Region becomes writable only after its Owner fence is installed in PostgreSQL. A Control Plane lease alone is insufficient.
9. Every world-changing bootstrap step is represented by a durable command/event or a dedicated DB-side creation operation; no hidden direct writes around the fenced boundary.
10. Existing assets and domain rules are reused through versioned definitions, not duplicated into a second game implementation.

## 3. Domain contracts

### 3.1 WorldManifest

Immutable creation identity/configuration:

- `world_id`: stable server-issued ID (or validated client request ID promoted by the server).
- `schema_version`: manifest schema version.
- `world_seed`: persisted integer/opaque seed.
- `generator_id` and `generator_version`: exact deterministic terrain/resource algorithm version.
- `content_catalog_version`: version/hash for tile/entity/building definitions used at creation.
- `rules_version`: gameplay ruleset version.
- `chunk_size`: fixed at 16 cells per side for this architecture.
- `tile_size`: presentation-independent world-cell scale; current renderer may use 32px, but that is not part of server geometry.
- `spawn_policy` and `starting_package_id`: versioned initial layout/content choices.
- `created_at`, `created_by`, `creation_request_id`: audit/idempotency metadata.

The manifest is immutable after World creation. Changes that alter world generation or gameplay interpretation require an explicit migration/version transition, not an in-place seed or generator change.

### 3.2 World lifecycle

`REQUESTED -> CREATING -> READY`

Failure path: `CREATING -> FAILED`; a retry resumes the same creation request and IDs. An explicit administrative operation may move a READY world to `ARCHIVED`; it is not an implicit delete.

Only the server-side creation coordinator may publish READY. READY means:
- manifest and catalog versions are recorded;
- every required Chunk has deterministic identity and can be materialized/read;
- all initial Regions are placed and have their ownership/fencing prerequisites;
- initial authoritative Region state and entities/resources/buildings are committed;
- the initial player spawn is valid and reserved;
- the initial durable event/outbox records are committed;
- the client bootstrap snapshot/manifest can be served.

### 3.3 Chunk and terrain

Chunk coordinate `(cx, cy)` identifies the cell rectangle:
`[cx*16, cx*16+15] × [cy*16, cy*16+15]`.

Terrain and procedural resource distribution are pure functions of:
`world_seed + generator_id/version + absolute cell coordinates + content_catalog_version`.

The generation function must be independent of:
- chunk request order;
- viewport and browser frame timing;
- server process;
- Region ownership/placement;
- client rendering scale.

Generated terrain need not be persisted cell-by-cell if it is fully reproducible and immutable under the manifest version. Persist player/domain mutations as authoritative deltas or versioned Chunk state. Never persist only a client-side cache as world truth.

Chunk loading/materialization must include a deterministic halo where a feature spans Chunk borders (for example, multi-cell crystal footprints); ownership/commit scope must still be explicit and must not create duplicate entities at boundaries.

### 3.4 Region placement

- Chunk coordinates are first-class stable world coordinates.
- A Region is a connected set of Chunk coordinates and is an independent Scheduler/ownership unit.
- Initial placement is generated by a deterministic, versioned placement policy from the World manifest and deployment topology.
- Persist placement through the Control Plane directory. In a distributed deployment, etcd remains the consensus authority for grants/leases; PostgreSQL remains the commit fence.
- Region IDs and ownership epochs are not generated by the client.
- Region rebalancing changes placement/ownership, never the World seed or Chunk coordinate.

For the initial single-server world, the placement policy may create one or a small number of Regions. Do not introduce unnecessary multi-server scheduling complexity before it is needed.

## 4. Creation workflow

World creation crosses the Control Plane and gameplay PostgreSQL boundaries; it is a recoverable orchestration workflow, not one fictitious cross-system transaction.

1. **Accept request** — validate request, authenticated creator, catalog/rules versions, and idempotency key. Return the existing World if the same request was already accepted.
2. **Reserve identity** — create a stable World ID and immutable manifest with a persisted seed and generator/content versions. Record lifecycle CREATING in a World catalog/control record.
3. **Plan geometry** — derive required initial Chunk coordinates and deterministic Region grouping. Validate connectedness, non-overlap, coverage, and start-area constraints before publishing placement.
4. **Register placement** — persist World/Region/Chunk directory through the Control Plane adapter. Registration must be idempotent and compare-and-swap/consensus guarded as appropriate.
5. **Host Regions** — create Region Scheduler entries from persisted placement. Acquire Owner/Coordinator capabilities and install the new Owner epoch in PostgreSQL before admitting any bootstrap command.
6. **Bootstrap authoritative state** — submit a versioned internal bootstrap command to each Region Scheduler. It materializes initial Region state, initial entities/resources/buildings, spawn reservation, and bootstrap domain events. Each Region's state, command receipt, events, and outbox are committed through the existing fenced PostgreSQL authoritative commit boundary.
7. **Reconcile completion** — record per-Region bootstrap receipts. Retry only idempotent steps; never guess whether an ambiguous external side effect happened. Mark World READY only after every required Region has a durable successful bootstrap result.
8. **Expose world** — serve manifest and initial read snapshot to the client. Client constructs its local TileMap/render caches from server-owned identity, seed/version, and initial authoritative state.
9. **Resume after restart** — read lifecycle and manifest, restore Control Plane placement, reacquire/install valid Region fences, inspect bootstrap receipts/checkpoints, and resume or reconcile incomplete creation before READY.

The creation coordinator must not mark READY based solely on successful in-memory generation or Region thread startup.

## 5. Connection to existing modules

World creation will be composed as a domain module through the [Module System Architecture](module-system-architecture.md). Its public manifest, generation, placement, bootstrap, and read capabilities must be declared explicitly; it must not bypass the existing Region Scheduler, Control Plane, PostgreSQL fencing, or Outbox/Inbox boundaries.



| Existing module | Keep responsibility | New integration |
|---|---|---|
| `new-world.js` | Canvas, player presentation, render loop, input and local presentation session | Replace per-load random session as world identity; request/select server World and consume manifest/snapshots |
| `world-bootstrap.js` | Client asset loading, registry construction, render/navigation setup | Split client presentation bootstrap from authoritative world creation; accept a manifest and initial snapshot |
| `tile-map.js` | Sparse local tile override/cache API | Load bounded Chunk snapshots/overrides; keep it a client cache, not persistence |
| `tile-distribution.js`, `tile-variation-generator.js` | Deterministic procedural algorithms where compatible | Make seed and generator version explicit inputs; share/port the same algorithm contract to server |
| `world-entities.js`, `building-system.js` | Existing definitions, footprint, collision, spawn semantics | Version definitions and expose server-safe data/rules without DOM/canvas dependencies |
| `control_plane.py` | Chunk-to-Region placement and placement metadata | Add deterministic placement planner and idempotent create/register orchestration |
| `region_runtime.py` | Region Scheduler hosting, readiness, ownership/fence lifecycle | Expose a creation coordinator interface that registers/starts Regions and submits bootstrap commands; do not let it generate game content |
| `scheduler.py`, `resources.py` | Ordered command/system execution and scoped resource state | Add bootstrap command/system and authoritative resource schemas |
| `postgres_authoritative_commit.py` and migrations | Fenced atomic Region commit, receipts/events/outbox | Add World catalog/creation progress persistence and bootstrap command payload/version; keep all Region mutations on existing commit path |
| `gameplay_persistence.py`, `postgres_recovery_reads.py` | Durable receipt/event/checkpoint contracts and reads | Add bootstrap resume/reconciliation contract and durable per-Region completion evidence |
| `ClientWorldRuntime`, `WorldNetworkClient` | Client activity/render/network abstractions | Actually instantiate/connect them from the game entry point; current `new-world.js` does not use them |

No new renderer, tile art catalog, parallel Scheduler, parallel Control Plane, or second gameplay database is proposed.

## 6. Required new server-side components

Create these only as focused modules with explicit contracts:

- `world_manifest.py` — validated immutable WorldManifest, schema/version validation.
- `world_creation.py` — idempotent WorldCreationCoordinator and lifecycle/resume orchestration; it coordinates but does not directly mutate Region state.
- `world_generation.py` — deterministic server-side generation adapter with explicit seed and generator/catalog versions; pure functions, no DB or network I/O.
- `region_placement.py` — deterministic Chunk coverage/connected Region planner, independent from ownership grant issuance.
- `world_catalog.py` / PostgreSQL records and migration — stable World manifest and lifecycle/creation request state. Exact SQL procedure/privilege boundary must be designed with the existing restricted PostgreSQL write boundary; do not grant broad table writes to runtime roles.
- `world_bootstrap.py` — versioned internal bootstrap command contract and Region bootstrap system, using Scheduler and the fenced commit path.
- `world_read_service.py` — read-only manifest/Chunk snapshot projection for clients, with bounded pagination and authorization.

Names are proposed module boundaries, not claims that files already exist. Consolidate where repository conventions justify it; do not create empty abstractions without an end-to-end caller.

## 7. Persistence and authority boundaries

Separate the following data:

- **World catalog/manifest:** stable ID, immutable config/version, lifecycle, creation request/idempotency, per-Region bootstrap completion.
- **Control Plane placement:** Chunk-to-Region directory, Owner/Coordinator placement and grant metadata.
- **Authoritative Region state:** versioned state, entity/resource/building records or a well-defined serialized Region aggregate, receipts, domain events, outbox, checkpoints.
- **Derived client view:** terrain/render cache, loaded Chunk cache, minimap, interpolation, animation and effects.

The current `WorldControlPlane` repository persists placement snapshots through the application's SQLAlchemy repository; it is not the gameplay PostgreSQL state store or distributed consensus. Do not silently treat these as one database or one transaction. The etcd adapter remains the distributed ownership authority; PostgreSQL remains the authoritative commit/fencing store.

The initial database schema currently has Region state/fence/event/checkpoint contracts but no complete World catalog, Chunk state, or Entity repository. Those are explicit implementation gaps and require reviewed migrations/procedures/ACLs before deployment.

## 8. Migration strategy

1. **Freeze the current contract** — document legacy tile/entity/building definitions and exact generation behavior. No data migration can be designed from the renderer alone.
2. **Build pure generation parity** — make seed/version explicit and prove server/client outputs match for selected absolute coordinates and Chunk boundaries. No database or network code in the generator.
3. **Add World manifest/catalog** — stable IDs, lifecycle, idempotency, versioning and restricted persistence.
4. **Add deterministic Chunk/Region planner** — derive initial placement and validate coverage/connectivity.
5. **Add Region bootstrap command** — one Region at a time through Scheduler and fenced PostgreSQL commit; create only the minimum starting world package.
6. **Add creation coordinator and resume** — durable per-Region progress and safe recovery from interruption.
7. **Add read service and client adapter** — make client consume authoritative manifest/snapshots; keep rendering local.
8. **Migrate gameplay mechanics incrementally** — resource mining, movement, building, bots, Headquarters assignments. Disable each legacy client writer only when its server counterpart is authoritative and integrated.

## 9. Non-goals for the first implementation

- Fully materializing an infinite world into database rows.
- Persisting every visual tile or animation frame.
- Multi-server Region rebalancing in the first playable world.
- Rewriting the renderer or existing art/asset pipeline.
- Moving all old gameplay logic in one migration.
- Claiming exactly-once effects outside PostgreSQL.
- Marking a world READY while any initial Region bootstrap is ambiguous or incomplete.

## 10. Acceptance criteria

A first implementation is ready for a controlled integration check only when:

- the same creation request returns the same World ID and manifest;
- seed/generator/catalog versions are persisted and deterministic output matches across server/client and Chunk boundaries;
- Chunk coordinates are stable and Region placement is valid/non-overlapping;
- every initial Region is fenced before accepting its bootstrap command;
- initial Region state, bootstrap receipt, domain events and outbox commit atomically;
- interruption at every creation stage resumes or reconciles without duplicate entities/buildings/spawn reservations;
- READY is published only after all Region bootstrap receipts are durable;
- client reload does not create a new World or regenerate a different starting state;
- client cannot authoritatively create or mutate world state;
- runtime, migrations, ACLs and restart behavior are independently verified in the target environment before deployment is declared complete.
