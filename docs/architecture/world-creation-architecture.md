# Knowcraft World Creation Architecture

Status: **LEGACY DESIGN NOTE — detailed current contract is owned by [world-creation.md](world-creation.md); initial pure foundation is partially implemented in source**  
Scope: create, initialize, validate, persist, recover, and expose a persistent world through a deterministic modular pipeline. World Creation is separate from Region Runtime and Region gameplay-module composition.

This document owns the World Creation Pipeline contract. The World Runtime Foundation owns the domain model; the Server Runtime roadmap owns implementation order. Source presence and design acceptance are not runtime/deployment verification.

**Architecture decision:** build the World Creation subsystem as a new modular system. Reuse and adapt suitable existing content and algorithms; do not port the legacy world bootstrap wholesale or rewrite working content without a demonstrated need.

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
11. Each Region has its own immutable, versioned Generation Profile. Global defaults and Region overrides are resolved before generation; a profile change never silently regenerates a persisted Region.
12. World Creation is not a Region gameplay module. It may be hosted as an application-level service, but its pipeline never registers systems into a Region Scheduler.
13. Generation stages are deterministic transformations over immutable inputs. They do not perform persistence, gameplay mutations, network I/O, or cross-stage shared-state mutation.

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

### 3.3 Region Generation Profile

Each Region has an immutable, versioned `RegionGenerationProfile` resolved from the World manifest's default profile, a selected template, and explicitly permitted Region overrides. The effective profile records its schema version, profile/template identity, World manifest revision, and the generator/content versions it is compatible with.

The profile may define or override:
- biome and climate distribution;
- terrain/elevation and landform parameters;
- resource families, density, rarity, and placement constraints;
- obstacle/passability rules;
- initial points of interest and generated object policies;
- region-specific difficulty or hazard parameters.

Profiles are generation inputs, not live Region state. Once initial Region state is persisted, changing its profile does not rewrite it. A regeneration or migration requires an explicit operation, version transition, audit record, preconditions, and a preservation policy. A profile may not override world-wide invariants such as coordinate geometry, stable Region identity, or the global boundary contract.

### 3.4 Chunk and terrain

Chunk coordinate `(cx, cy)` identifies the cell rectangle:
`[cx*16, cx*16+15] × [cy*16, cy*16+15]`.

Terrain and procedural resource distribution are pure functions of:
`world_seed + generator_id/version + absolute cell coordinates + effective_region_profile + content_catalog_version`.

Region placement is an operational partition and must not change absolute coordinates or procedural results. Region-specific variation is introduced only through the resolved profile and stable Region-scoped inputs, never through load order or process RNG.

The generation function must be independent of:
- chunk request order;
- viewport and browser frame timing;
- server process;
- Region ownership/placement;
- client rendering scale.

Generated terrain need not be persisted cell-by-cell if it is fully reproducible and immutable under the manifest version. Persist player/domain mutations as authoritative deltas or versioned Chunk state. Never persist only a client-side cache as world truth.

Chunk loading/materialization must include a deterministic halo where a feature spans Chunk borders (for example, multi-cell crystal footprints); ownership/commit scope must still be explicit and must not create duplicate entities at boundaries.

### 3.5 Region placement

- Chunk coordinates are first-class stable world coordinates.
- A Region is a connected set of Chunk coordinates and is an independent Scheduler/ownership unit.
- Initial placement is generated by a deterministic, versioned placement policy from the World manifest and deployment topology.
- Persist placement through the Control Plane directory. In a distributed deployment, etcd remains the consensus authority for grants/leases; PostgreSQL remains the commit fence.
- Region IDs and ownership epochs are not generated by the client.
- Region rebalancing changes placement/ownership, never the World seed or Chunk coordinate.

For the first world, World Creation defines a 10×10 grid of 100 Regions, each 16×16 tiles. The compatibility adapter maps each World Creation Region to one singleton runtime Chunk at the same integer coordinate, so existing RegionDefinition and Control Plane contracts remain usable. A later runtime placement policy may group multiple adjacent Chunks into one operational Region. Do not let runtime grouping change generation coordinates or outputs.

## 4. Modular generation pipeline

World Creation is a dependency-ordered pipeline coordinated outside Region Runtime. The coordinator owns orchestration; stage modules own one deterministic transformation each. These are logical responsibilities and do not require one file or process per stage.

| Stage/module | Responsibility | Required inputs | Output |
|---|---|---|---|
| World Definition | Validate immutable world-wide settings, seed, geometry, generator/content versions | Creation request, catalogs | Versioned WorldManifest |
| Region Layout | Assign stable Region IDs, Chunk coverage, world-space extents, and adjacency | WorldManifest, placement policy | Validated Region layout |
| Region Profile Resolver | Resolve global defaults, template, and permitted Region overrides | Manifest, layout, profile catalog | Immutable effective profile per Region |
| Boundary Context | Resolve canonical shared seam inputs and neighbor topology | Layout, profiles, boundary policy | Versioned immutable boundary context |
| Terrain Generation | Produce base terrain/elevation/landform fields | Seed, coordinates, profile, boundary context | Terrain field |
| Biome Generation | Assign biome/climate fields | Terrain, profile, boundary context | Biome field |
| Feature and Resource Placement | Place rocks, crystals, resource nodes, and generated deposits | Terrain, biome, profile, versioned content definitions | Feature/resource placements |
| Object Placement | Place generated objects and points of interest | Terrain, biome, features, profile, object catalog | Initial object placements |
| Region Assembly | Combine stage outputs into the canonical initial Region state | All required stage outputs | Initial Region artifact |
| Validation | Check geometry, content references, collisions, passability, bounds, and seams | Artifact, layout, profiles, catalogs | Validation report or failure |
| Bootstrap Adapter | Submit validated initial state through the trusted Region bootstrap path | Validated artifact, Region identity and ownership context | Durable bootstrap receipt |

The initial implementation should keep the stage graph small and explicit. Add a stage only when it owns a real transformation or validation responsibility. Existing algorithms are adapters behind these contracts, not the architecture itself.

### 4.1 Stage contract

The first implementation must define typed, versioned contracts before porting algorithms:
- `WorldManifest`, `RegionLayout`, and `RegionGenerationProfile` are immutable validated inputs;
- `GenerationRequest` contains World/Region identity, world-space extent, effective profile, resolved versions, boundary context, and a canonical generation fingerprint;
- each `GenerationStage` declares a stable stage ID/version, required inputs, output type, and dependencies;
- `GenerationContext` exposes read-only configuration/catalog access and a deterministic stage-scoped random source, but no database writer, Scheduler, RegionModuleContext, Owner capability, or mutable global service;
- `StageResult` is immutable, serializable output with provenance and structured diagnostics;
- `InitialRegionArtifact` contains the canonical initial state and all generation provenance needed for validation/reproduction;
- `ValidationReport` contains structured findings tied to invariant and version identifiers.

Stage dependencies form a DAG. The coordinator rejects missing dependencies and cycles before execution and uses deterministic topological ordering. Independent stages may run concurrently only when their outputs are pure and merge order is deterministic. Stages cannot call downstream stages directly, mutate shared inputs, persist data, emit gameplay DomainEvents, or access network services.

### 4.2 Determinism and generation fingerprint

A canonical fingerprint includes at least World ID/seed, Region ID and extent, manifest revision, effective profile ID/revision, generator pipeline and stage versions, content catalog versions, and boundary policy/context version. Randomness is namespaced by stable inputs such as world seed, Region ID, stage ID, and stable world coordinates. It must not depend on process-global RNG state, wall-clock time, thread scheduling, Region load order, or collection iteration order.

The same fingerprint and supported implementation must produce identical canonical artifact bytes. Any output-affecting algorithm, profile, catalog, or boundary-policy change increments its version and changes the fingerprint.

### 4.3 Region boundary consistency

Adjacent Regions must agree wherever their world-space boundaries meet. Prefer generation from canonical absolute world coordinates and shared deterministic rules. Where a stage requires neighbor information, resolve a versioned immutable boundary context before running that stage.

Never create a circular wait in which Region A needs B's completed output while B needs A's completed output. Use shared seam inputs, a world-space field, or a deterministic boundary ownership rule. A Region must be reproducible even if generated before its neighbor; later generation of the neighbor must produce a matching seam. The boundary policy defines canonical ownership of boundary samples/cells and deterministic behavior when a neighbor has not yet been materialized.

### 4.4 Module dependency direction

```text
WorldManifest + RegionLayout
             |
     RegionProfileResolver
             |
      BoundaryContext
             |
       TerrainStage
             |
        BiomeStage
             |
   Feature/ResourceStage
             |
       ObjectStage
             |
      RegionAssembly
             |
        Validation
             |
   Trusted Bootstrap Adapter
             |
       Region Runtime
```

The Generation Coordinator orchestrates the graph but does not own terrain, biome, resource, or gameplay rules.

### 4.5 Bounded execution and stage failure

Generation work must have explicit per-request and per-stage limits for CPU time, memory, output size, and concurrency. Parallel stages are scheduled under bounded capacity so one large World creation request cannot monopolize the server. Cancellation is cooperative and must not leave persistent side effects because generation stages are pure.

A stage failure records the Region ID, generation fingerprint, stage ID/version, and structured failure category. Retry is allowed only with the same immutable inputs and fingerprint. A changed input creates a new generation request. The coordinator must distinguish invalid configuration, missing dependencies/content, unavailable boundary inputs, stage failure, validation failure, cancellation, and resource-budget exhaustion.

A Region generation attempt follows the logical states `PLANNED -> GENERATING -> VALIDATED -> BOOTSTRAP_PENDING -> PERSISTED -> ACTIVE`. Failure/cancellation is explicit and retryable where safe. Durable world lifecycle remains `REQUESTED -> CREATING -> READY`, with `FAILED` and explicit archival paths as defined above. In-memory task state is not durable completion evidence.

## 5. Creation workflow

World creation crosses the Control Plane and gameplay PostgreSQL boundaries; it is a recoverable orchestration workflow, not one fictitious cross-system transaction.

1. **Accept request** — validate request, authenticated creator, catalog/rules versions, and idempotency key. Return the existing World if the same request was already accepted.
2. **Reserve identity** — create a stable World ID and immutable manifest with a persisted seed and generator/content versions. Record lifecycle CREATING in a World catalog/control record.
3. **Plan geometry and profiles** — derive required initial Chunk coordinates and deterministic Region grouping. Resolve each Region's profile. Validate connectedness, non-overlap, coverage, profile compatibility, and start-area constraints before publishing placement.
4. **Prepare generation inputs** — resolve boundary contexts, catalog versions, and generation fingerprints for each Region.
5. **Generate and validate** — execute the deterministic stage graph, assemble initial Region artifacts, and reject any artifact that fails validation. Generation has no persistence side effects.
6. **Register placement** — persist World/Region/Chunk directory through the Control Plane adapter. Registration must be idempotent and compare-and-swap/consensus guarded as appropriate.
7. **Host Regions** — create Region Scheduler entries from persisted placement. Acquire Owner/Coordinator capabilities and install the new Owner epoch in PostgreSQL before admitting any bootstrap command.
8. **Bootstrap authoritative state** — submit a versioned internal bootstrap command to each Region Scheduler. It materializes initial Region state, initial entities/resources/buildings, spawn reservation, and bootstrap domain events. Each Region's state, command receipt, events, and outbox are committed through the existing fenced PostgreSQL authoritative commit boundary.
9. **Reconcile completion** — record per-Region bootstrap receipts. Retry only idempotent steps; never guess whether an ambiguous external side effect happened. Mark World READY only after every required Region has a durable successful bootstrap result.
10. **Expose world** — serve manifest and initial read snapshot to the client. Client constructs its local TileMap/render caches from server-owned identity, seed/version, and initial authoritative state.
11. **Resume after restart** — read lifecycle and manifest, restore Control Plane placement, reacquire/install valid Region fences, inspect bootstrap receipts/checkpoints, and resume or reconcile incomplete creation before READY.

The creation coordinator must not mark READY based solely on successful in-memory generation or Region thread startup.

## 5. Connection to existing modules

World Creation is an application-level subsystem, not a Region gameplay module. If its coordinator needs managed workers or background lifecycle, it may be composed through `ApplicationModuleHost` under the [Module System Architecture](module-system-architecture.md). Its public manifest, generation, placement, and bootstrap capabilities must be explicit. It must not be installed through `build_region_modules()` or `RegionModuleHost`, and it must not bypass the existing Region Scheduler, Control Plane, PostgreSQL fencing, or Outbox/Inbox boundaries.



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
- `world_generation.py` / focused stage modules — deterministic generation contracts and stage adapters with explicit seed, Region profile, and generator/catalog versions; pure transformations, no DB or network I/O.
- `region_generation_profiles.py` — validated immutable Region profile/template schemas and compatibility resolution.
- `world_generation_pipeline.py` — dependency graph validation, deterministic stage ordering, stage-scoped random sources, bounded orchestration, and provenance collection.
- `world_generation_validation.py` — artifact, content, collision, passability, and Region-boundary validation.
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

1. **Freeze the content contract** — document legacy tile/entity/building definitions and exact generation behavior. No data migration can be designed from the renderer alone.
2. **Define modular generation contracts** — WorldManifest, RegionLayout, RegionGenerationProfile, stage inputs/outputs, generation fingerprint, boundary policy, and artifact validation.
3. **Build the pipeline core** — deterministic dependency validation/order, stage context, namespaced random source, provenance, and bounded coordinator without terrain-specific logic.
4. **Build pure generation parity** — adapt a first real legacy algorithm behind the new stage contract and prove outputs for selected absolute coordinates and Chunk boundaries. No database or network code in the generator.
5. **Add World manifest/catalog** — stable IDs, lifecycle, idempotency, versioning and restricted persistence.
6. **Add deterministic Chunk/Region planner and Region profiles** — derive initial placement and validate coverage/connectivity.
7. **Add Region bootstrap command** — one Region at a time through Scheduler and fenced PostgreSQL commit; create only the minimum starting world package.
8. **Add creation coordinator and resume** — durable per-Region progress and safe recovery from interruption.
9. **Add read service and client adapter** — make client consume authoritative manifest/snapshots; keep rendering local.
10. **Migrate gameplay mechanics incrementally** — resource mining, movement, building, bots, Headquarters assignments. Disable each legacy client writer only when its server counterpart is authoritative and integrated.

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
- seed, generator, catalog, and per-Region profile versions are persisted; identical fingerprints produce identical output independent of Region generation order or parallelism;
- adjacent Region boundaries match regardless of which Region is generated first;
- invalid generation artifacts cannot be persisted or activated;
- Chunk coordinates are stable and Region placement is valid/non-overlapping;
- every initial Region is fenced before accepting its bootstrap command;
- initial Region state, bootstrap receipt, domain events and outbox commit atomically;
- interruption at every creation stage resumes or reconciles without duplicate entities/buildings/spawn reservations;
- READY is published only after all Region bootstrap receipts are durable;
- client reload does not create a new World or regenerate a different starting state;
- client cannot authoritatively create or mutate world state;
- runtime, migrations, ACLs and restart behavior are independently verified in the target environment before deployment is declared complete.


## 11. Current implementation status

This is an accepted architecture contract, not an implemented subsystem. At the time of writing:
- the existing client-side bootstrap still creates a local presentation/world instance and is not a server-authoritative World Creation service;
- the server has Region placement/hosting and the Region module composition scaffold, but no World Creation coordinator or deterministic generation pipeline;
- `build_region_modules()` remains empty; World Creation is not a Region gameplay module and no gameplay module has been migrated through it;
- per-Region Generation Profile schemas/resolution, stage contracts, boundary context, artifact assembly/validation, and durable generation provenance are not implemented;
- the initial Region bootstrap command and its PostgreSQL fencing/ownership handshake are an existing architecture direction but are not yet a complete end-to-end world creation workflow.

No tests, CI, application startup, migrations, database integration, or runtime generation are claimed as verified by this document.


> **Current contract:** This file retains the earlier Chunk-centric design rationale. The active
> geometry, lifecycle, and implementation status are maintained in
> [world-creation.md](world-creation.md). Where this note differs, the active contract and
> explicit Region-to-singleton-Chunk adapter in that document take precedence.
