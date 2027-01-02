# World Creation Architecture

Status: **PARTIAL — deterministic World Creation, immutable PostgreSQL publication/loading, read-only Runtime handoff, authenticated initial published-World snapshot transport, and client terrain/object/resource bootstrap exist in source. Mutable live entity replication remains incomplete.**
Scope: authoritative creation and publication of persistent Knowcraft worlds.
Initial target: finite 4 × 4 layout (64 × 64 tiles); each generated Region is 16 × 16 tiles. These are configuration values, not architectural constants.

## 1. Purpose and authority

World Creation defines, generates, validates, and publishes a world before gameplay begins.

- **World Creation** owns immutable world definitions, Region layout, generation profiles, generation jobs, generated Region artifacts, validation, and initial-world publication.
- **Region Runtime** owns live Region scheduling, ownership, fencing, commands, player/bot interactions, and mutable gameplay state after publication.
- The browser renderer consumes world manifests and snapshots. It is not authoritative for world identity, generated content, resources, or gameplay state.

World Creation and Region Runtime are separate bounded contexts. World Creation does not register gameplay modules, schedule gameplay commands, or acquire live Region ownership.

## 2. Geometry and ownership

A World consists of a declared set of Regions. Each Region owns a fixed rectangle of world tiles:

- `world_x = region_x * region_width_tiles + local_x`
- `world_y = region_y * region_height_tiles + local_y`
- valid local coordinates are `0 <= local_x < region_width_tiles` and `0 <= local_y < region_height_tiles`.

For the initial configuration, one generated Region maps one-to-one to a singleton runtime Chunk at the same integer coordinate. This is an integration mapping, not a requirement that World Creation and Region Runtime use identical internal models.

**Generation ownership is strict:** a Region generator emits only tiles and generated elements whose coordinates belong to that Region. It does not materialize halo tiles, query neighboring Region artifacts, request shared-edge plans, or wait for a neighboring Region to be generated. A Region can be generated, validated, retried, and reproduced independently.

Two adjacent Regions may happen to place visually similar objects on their edge tiles. Such coincidence does not create a shared object, shared identity, or generation dependency. If a future gameplay object needs to interact across a Region boundary, that is handled by Region Runtime using world coordinates and the relevant Region ownership/command protocol.

The generator may evaluate deterministic mathematical functions at absolute coordinates (including hash/noise lattice samples) without generating or reading neighboring tile content. The distinction is between coordinate math and cross-Region artifact dependency.

## 3. Core domain model

### WorldDefinition

Immutable, versioned input containing:
- stable `world_id` and definition version;
- persisted `world_seed`;
- coordinate system and tile dimensions;
- Region layout identity/version;
- generation pipeline version;
- default generation profile identity/version;
- content catalogue versions and creation metadata.

Changing generation inputs creates a new definition version or a new World. It must not silently mutate a published World.

### RegionLayout

A finite or explicitly declared mapping from stable Region IDs to integer coordinates. Region adjacency may be derived from coordinates for runtime topology and layout inspection; adjacency is **not** a generation dependency.

### RegionGenerationProfile

An immutable, versioned profile selecting one root terrain generator, additional version-pinned module IDs, and parameters. Profiles are explicit data, not arbitrary executable code. Each selected module version is included in the Region generation fingerprint. A profile change never silently rewrites a persisted Region; regeneration requires an explicit versioned operation and preservation policy.

### GenerationModule

A deterministic, versioned stage in a directed acyclic graph. Each module declares its inputs, outputs, output kind (`artifact`, `resource`, or `object`), dependencies, seed derivation, compatibility, and resource budgets. Modules cannot depend on generation order, wall-clock time, process-global mutable state, or ambient randomness.

`GenerationModuleRegistry` stores executable implementations by stable module ID. `GenerationExecutor` resolves the root generator plus every explicitly selected, version-pinned profile module and their transitive dependency closure, plans a stable topological order, passes each module only its declared direct dependency outputs, and checks output identity, schema, output kind, canonical JSON representation, SHA-256 digest, and byte budget. `build_default_generation_registry()` registers the existing terrain generator through an adapter; the terrain algorithm itself is unchanged. `prepare_terrain_world(..., module_registry=...)` accepts an explicit registry so additional implementations can be injected without editing the orchestration function. A profile selects one root RegionArtifact generator plus zero or more additional modules pinned by `(module_id, version)`; each module's dependencies are declared by its versioned definition. For the current layer contract, a layer-producing module uses its stable module ID as the resulting `RegionLayerArtifact.layer_id`. The World pipeline version is the compatibility pin for the complete transitive module graph and must change whenever a dependency version, dependency edge, schema, or execution contract changes.

### RegionArtifact

An immutable terrain/base artifact containing exactly one Region's owned tile data, provenance, schema version, and canonical content digest. It has no neighbor halo or shared-boundary descriptor.

### RegionLayerArtifact

An independently versioned resource or object layer output for exactly one Region. Each layer has its own stable ID/version, deterministic seed derived from World seed + Region coordinate + layer identity, canonical payload, and content digest. Elements declare a world-coordinate anchor and a positive tile footprint. The layer contract rejects duplicate element IDs and any footprint extending beyond the owning Region.

Resource and object layers are separate from the terrain layer and from each other. A layer may consume declared outputs of an earlier stage, but it cannot read neighboring Region artifacts. Layer ordering is declared through the generation DAG, not through implicit execution order.

### WorldManifest

An immutable publication record containing the exact Region set, artifact digests, layout/definition/generation versions, validation report, and publication status.

## 4. Generation and determinism

Generation inputs are explicit and immutable:
- World seed and definition version;
- RegionLayout version and the target Region coordinate/ID;
- RegionGenerationProfile ID/version;
- pipeline and module versions;
- content catalogue version.

The same complete input tuple must produce the same canonical Region artifact and digest, independent of execution order, worker, machine, retry, or neighboring Region availability.

Randomness is provided only through module-scoped deterministic streams derived from stable inputs. Modules do not share mutable random streams. Resource and object layers derive independent seeds, so adding draws to one layer does not shift another layer's random sequence.

**Local bounds are a hard invariant.** Every generated tile/entity placement must satisfy the target Region's half-open world-coordinate rectangle. Local validators reject missing, duplicate, or out-of-bounds tile coordinates. World validation checks that the artifact set exactly covers the planned layout; it does not compare terrain samples between neighbors.

The first terrain generator ports the existing coordinate-hash rock/earth distribution and jittered Voronoi ground-variation rules. Rock/earth classification remains coordinate-deterministic. Crystal anchor selection examines candidate cells only within the owning Region, so a neighboring Region cannot suppress or change an anchor. This is a deliberate Region-local rule.

A change to output-affecting algorithms or artifact shape increments the relevant generator/schema version. The current local terrain artifact schema is `terrain-region-v2`; earlier halo-bearing artifacts are not accepted by this validator.

## 5. Generation pipeline

1. **World Definition** — validate immutable world settings and versions.
2. **Layout Planner** — assign stable Region IDs and coordinates.
3. **Profile Resolver** — resolve the immutable effective profile for each Region.
4. **Pipeline Planner** — validate the module dependency DAG and deterministic order.
5. **Seed Derivation** — derive stable, module-scoped deterministic seeds.
6. **Region Generator** — generate exactly one Region's owned content.
7. **Region Validator** — validate local bounds, schemas, references, collisions/passability when those layers exist, and artifact integrity. Resource and object layer artifacts are validated independently against the same owning Region rectangle.
8. **World Validator** — validate identity, provenance, exact layout coverage, and artifact digests.
9. **World Persistence** — persist initial state and metadata in PostgreSQL.
10. **World Publisher** — publish only a complete validated manifest.
11. **Runtime Handoff** — Region Runtime loads persisted initial state and starts normal ownership/fencing procedures.

No boundary reconciler, shared-edge planner, halo generation, or cross-Region generation stage is part of this pipeline.

## 6. Runtime interaction across Regions

Movement and interactions that cross a Region boundary belong to Region Runtime, not World Creation. Examples include:
- a player or bot moving from one Region to another;
- an action targeting a tile in a neighboring Region;
- routing a command to the Region that owns the target coordinates;
- transferring or coordinating Region ownership when the authoritative Owner changes.

These operations must preserve the existing runtime guarantees: stable world coordinates, authoritative command routing, ownership fencing, atomic PostgreSQL commits, receipts/events/outbox, and no duplicate action execution. World Creation does not solve these runtime problems by coupling generated terrain.

## 7. Lifecycle and publication

World lifecycle:
`DRAFT -> PLANNED -> GENERATING -> VALIDATING -> READY_TO_PERSIST -> PERSISTED -> PUBLISHED`.

Failure states are explicit (`FAILED`, `CANCELLED`) and retain diagnostics and immutable input provenance.

A Region generation attempt is idempotent by World, Region, and input fingerprint. A persisted artifact is never silently overwritten. Publication requires:
- exact expected Region coverage;
- one valid artifact per planned Region;
- valid artifact digests and generation fingerprints;
- all local artifact checks passing;
- a canonical World validation report and manifest digest.

No neighbor artifact or cross-boundary proof is required.

## 8. Persistence and authority

PostgreSQL is the authoritative store for initial World and generated Region state. Keep logically distinct:
- World definitions and immutable versions;
- layouts and Region placements;
- generation profiles and versions;
- generation jobs and immutable input fingerprints;
- Region artifacts/initial state and content digests;
- validation reports and immutable publication manifests.

World Creation persistence must not bypass the restricted trusted write boundary. Gameplay runtime credentials must not gain broad world-authoring privileges. Region gameplay mutations continue through the existing fenced authoritative commit path.

## 9. Runtime handoff

The only supported handoff is a published WorldManifest plus references to persisted initial Region state.

1. Runtime requests an eligible published World.
2. The bootstrap adapter verifies manifest and artifact digests/schema versions.
3. Runtime loads persisted initial state for assigned Regions.
4. Runtime establishes placement and ownership through the Control Plane.
5. PostgreSQL fencing is installed for the acquired Owner epoch.
6. Region becomes ready for command admission.

Runtime does not call generators or repair missing generated state. Missing/corrupt state blocks readiness and is reported to World Creation/operations.

## 10. Implementation sequence

1. Reconcile contracts with existing Region/World persistence.
2. Complete immutable domain contracts and canonical fingerprints.
3. Complete deterministic module DAG and Region-local seed contracts.
4. Port legacy terrain/resource algorithms through versioned adapters while preserving explicitly approved semantics.
5. Add concrete resource and object generators/catalogue adapters on top of the independent RegionLayerArtifact contract; preserve approved legacy distribution semantics during migration.
6. Complete local artifact and World coverage validation.
7. Persist validated World versions and Region artifacts through the dedicated PostgreSQL publication boundary.
8. Bootstrap Region Runtime from published manifests and persisted initial Region state.
9. Make the client consume authoritative manifests/snapshots.
10. Migrate gameplay mechanics incrementally into Region Runtime.

## 11. Non-goals and safety constraints

- No cross-Region terrain/feature reconciliation for the initial world.
- No halo materialization or neighbor artifact reads during generation.
- No geological layer or connected-feature framework without a concrete gameplay requirement.
- No generation inside Region Runtime.
- No silent regeneration or mutation of published artifacts.
- No client authority over World IDs, seeds, profiles, or generated resources.
- No production database changes in this implementation.
- No tests, CI, deployment, or runtime execution without explicit user authorization.
- Every implementation change updates affected architecture/module documentation and distinguishes implemented, partial, and planned behavior.

## 12. Source implementation status — 2027-01-02

**PARTIAL —** immutable domain contracts, an executable module registry and deterministic DAG executor, the registered Region-local terrain, crystal-resource, and starting-base object adapters, exact layer validation, immutable PostgreSQL terrain/layer publication and read adapters, and a read-only terrain/resource/object Region Runtime handoff are present in source. Terrain artifacts contain only the Region's exact tile rectangle. Layer artifacts have independent identity/version/seed/digest and enforce full-footprint Region bounds. The previous halo, overlap reconciliation, boundary-input envelope, and shared-edge planning are not part of the active package API.

Not yet implemented: authoritative player identity/spawn lifecycle, live Headquarters/Terminal entity initialization, durable generation-job recovery, database provisioning, and a published World for the opt-in Runtime handoff. Migration 0016 is source-only and has not been applied. No tests, CI, migrations, database integration, deployment, or runtime checks are claimed as verified.

### Layer identity normalization

`RegionLayerArtifact.create` trims layer ID, version, element ID and type ID before seed derivation and duplicate-ID detection. Whitespace-equivalent element IDs are rejected as duplicates. This is a source-level correction; runtime verification has not been performed.


### Client terrain projection (partial)

`app/world_creation/terrain_projection.py` converts a verified terrain artifact into a detached JSON-compatible view. It checks the artifact schema and digest. This is a read-only adapter, not a gameplay-state snapshot. client_snapshot.py now projects the verified published manifest, terrain artifacts, and versioned Region layers for the authenticated Gateway; it does not include mutable Region resource state or gameplay event replication. The client must not treat this view as authoritative gameplay state.

### Multi-layer World preparation (partial)

`app/world_creation/terrain_world.py` executes the profile-selected module DAG for each Region, aggregates the root terrain artifact and all selected `RegionLayerArtifact` outputs, and validates exact World coverage. It does not persist or publish anything. The caller must check the validation report. `project_terrain_world` in `terrain_projection.py` remains a terrain-only read projection, not a live gameplay snapshot.

Still required: mutable runtime-state snapshots, live event replication, and command ingress.
The current object catalogue covers only the initial starting-base group; expansion
to additional building types remains a later catalogue task.
The browser now builds its initial terrain, resource anchors, and building groups from the server's published snapshot. No runtime verification
is implied by these source changes.

### Initial playable World configuration (partial)

`app/world_creation/game_world.py` defines the initial 64×64 tile layout as
4×4 independent 16×16 Regions, with explicit caller-supplied World ID and seed.
It supplies immutable inputs to terrain, resource, and object-layer preparation. It does not publish,
register ownership, create a character, or change the client. These steps remain
pending. No runtime verification has been performed.


### PostgreSQL publication boundary (source implemented; migration pending)

`app/world_creation/postgres_repository.py` provides `PostgresWorldRepository`.
The publisher accepts only a `PreparedTerrainWorld` with a valid report, exact
Region and selected-layer coverage, and matching artifact digests. It writes the
immutable World version, per-Region terrain artifacts, per-Region layer artifacts,
and publication marker in one PostgreSQL transaction. Repeating the same publication is idempotent; attempting to reuse
the same World/version identity with different content is rejected.

Migration `0015_world_creation_publication` adds the immutable World version,
terrain artifact, and publication relations. Migration `0016_world_creation_region_layers`
adds the separate immutable Region-layer relation with a foreign key to its owning
terrain artifact. The dedicated `knowcraft_world_publisher` component role receives
SELECT/INSERT only; gameplay Runtime receives SELECT only. Neither receives
UPDATE/DELETE/TRUNCATE. The publisher
credential must be provisioned separately from gameplay runtime and fencer
credentials; the migration identity remains administrative and is never used by
the application.

`load_published` reads a published version and reconstructs the immutable
contracts. It checks exact Region coverage, manifest digest, artifact digests,
and reruns deterministic World validation before returning a
`PublishedWorldSnapshot`. This is a bootstrap data adapter only: it does not
register Region ownership, initialize gameplay state, start schedulers, or
replicate mutable gameplay state to the client. The browser's initial map and building presentation now come from the immutable publication.

Migration 0015 and migration 0016 have not been applied. No database roles have
been provisioned and no database, test, CI, or runtime verification is claimed.


### Published World → Region Runtime adapter (source and opt-in application wiring implemented; database gate pending)

`app/world_creation/runtime_bootstrap.py` provides the narrow handoff from a
verified `PublishedWorldSnapshot` to the existing Region host:

- `build_published_terrain_modules(snapshot)` validates exact terrain and layer digest coverage,
  profile-selected layer versions, Region identity/bounds, and the initial 16×16 geometry,
  then returns RegionModule providers for immutable `world.terrain` and
  `world.generated_layers` capabilities.
- Each Region receives a fresh module instance and its own immutable terrain
  view. The terrain is configuration loaded from the World Creation store; it
  is not copied into mutable gameplay resources or written through the gameplay
  commit path.
- `register_published_regions(runtime, snapshot)` maps each generated
  Region(x,y) to the existing singleton runtime Chunk(x,y) and registers it
  before `runtime.start()`. It does not start Runtime or acquire ownership.

When `KNOWCRAFT_PUBLISHED_WORLD_VERSION` is set, `app/main.py` loads the
published snapshot through the gameplay Engine (which has SELECT-only grants
on World Creation relations, including Region layers), passes
`build_published_terrain_modules(snapshot)` to
`ServerMultiRegionRuntime(region_modules=...)`, and calls
`register_published_regions(runtime, snapshot)` before start. The setting is
opt-in; it requires migrations 0015–0016, the runtime role's SELECT grants, and an
already published World. It cannot be combined with `KNOWCRAFT_REGIONS_JSON`.
No migration has been applied and no database, tests, CI, Runtime, or client
was executed.

The resource and starting-base object layers are immutable configuration, not mutable
gameplay entities. The object layer carries the legacy player spawn coordinate (13,13),
but does not create a player identity/character, initialize Headquarters/Terminal
gameplay entities, or create bots. Therefore the handoff makes verified terrain and
generated-layer data available to Region gameplay modules but does not yet create a
playable server world.


### Executable generation modules (source implemented; layer pipeline partial)

`app/world_creation/generation.py` now defines the executable `GenerationModule`
protocol, `GenerationModuleRegistry`, and `GenerationExecutor`. The executor
resolves the root generator and all profile-selected, version-pinned modules plus
their transitive dependencies, uses the stable topological planner, supplies
immutable direct-dependency output maps, and rejects outputs with mismatched
World/Region/fingerprint/schema/kind, coordinate mismatches, missing or
non-canonical payload metadata, digest mismatches, or output sizes above the
module budget.

The built-in registry adapts the existing `generate_terrain_region()` function
as `knowcraft.terrain.coordinate-hash@1`; the terrain algorithm and its
coordinate-hash semantics are unchanged. `prepare_terrain_world()` now invokes
the executor and accepts an injected `module_registry`, so the orchestration
does not directly call a hard-coded generator.

The initial game profile selects the crystal-anchor resource module and the starting-base object module. The resource adapter converts existing terrain `crystal_anchor` cells into an independently versioned, bounded `RegionLayerArtifact`; it does not re-run crystal distribution. The object adapter ports the existing client catalogue for the initial `starting_base`: Headquarters at (10,10), Terminal at (7,12), their exact 6x5/4x4 logical footprints, collision/occlusion grids, spawn points, and Terminal interaction point. Other Regions receive an explicit empty object layer. It consumes the terrain artifact as a declared dependency and does not create live entities or mutate terrain. The prepared World and validator require exactly the selected layer outputs for each Region. Migration `0016_world_creation_region_layers` stores these immutable layers separately from terrain, and the publication manifest binds all layer digests. The initial World definition, profile, and pipeline were advanced to version 3 for this graph change; the content catalogue version is 2. Previously published versions remain immutable history. Terrain-only fingerprints and manifests with no selected layers retain their previous canonical digest shape for compatibility. Runtime bootstrap exposes the verified layer set as immutable `world.generated_layers` configuration, not as mutable gameplay entities.

This is the first executable multi-layer vertical slice including a concrete versioned Headquarters/Terminal object catalogue adapter. Mutable authoritative entity replication remains incomplete; initial player identity/spawn and immutable published-World client transport are implemented.
No tests, CI, database, migration, deployment, or Runtime execution was run.


### Starting-base rock/resource clearance (source implemented; new World publication required)

The initial Headquarters/Terminal group now shares one geometry contract in
`app/world_creation/starting_base_layout.py`. Its combined logical footprint is
surrounded by a five-tile rectangular clearance zone (inclusive world coordinates
x=2..20, y=5..20 for the current base placement). The terrain generator emits
`earth` and suppresses crystal anchors throughout that zone. Because the rule is
based on world coordinates, it applies consistently in all four Regions crossed
by the zone; no neighboring Region reads or client-side terrain mutation are used.
The crystal resource layer naturally inherits the cleared area from the terrain
artifact. The World validator also rejects any artifact that places a rock or crystal anchor
inside the protected clearance bounds. The terrain generator is versioned from 1 to 2; the initial profile,
World definition, and generation pipeline advance to version 4. Existing published
World versions remain immutable and continue to show their previous terrain until
a new version is generated and published. No publication, database write, test,
CI, or browser verification is performed by this source change.

The validator accepts immutable terrain generator v1 artifacts for read compatibility and applies the starting-base clearance invariant only to v2 artifacts. The v1 generator is not used for new generation.


### Test publication procedure

`python -m app.world_creation.publish_initial_world` is the one-shot test publisher. It reads the existing immutable World seed for the configured `KNOWCRAFT_WORLD_ID`, connects as `knowcraft_world_publisher` using `PGHOST`, `PGPORT`, `PGDATABASE`, and `PUBLISHER_LOGIN_PASSWORD`, generates World v4, validates all Region and layer artifacts plus the starting-base clearance invariant, publishes in one PostgreSQL transaction, and reads the published version back to verify its manifest and artifact counts. Run it only in the isolated test environment. It never runs migrations, changes or deletes prior versions, or writes gameplay state. After successful publication, set the multiplayer service's `KNOWCRAFT_PUBLISHED_WORLD_VERSION=4` and redeploy that test service. Remove the temporary publisher service after its one-shot run.

The one-shot publisher first provisions the dedicated `knowcraft_world_publisher` login using the test DBA credential, after checking that the connected DBA has `CREATEROLE` or superuser authority. It then disposes the DBA connection and performs publication using only the dedicated publisher role. The publisher password is stored as a test-only Railway variable; no DBA identity is used for World writes.

Publisher credential provisioning passes the password through a transaction-local PostgreSQL setting and executes a fixed DO block; the password is not interpolated into SQL text. Database exceptions during credential provisioning are sanitized before logging so bound credentials are not emitted in Railway logs.
