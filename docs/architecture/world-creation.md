# World Creation Architecture

Status: **PARTIAL — domain foundation, first terrain generator, overlap-based boundary reconciliation, and deterministic world validation implemented in source**  
Scope: authoritative creation and publication of persistent Knowcraft worlds.  
First target profile: a finite 10 × 10 region layout; each region is 16 × 16 tiles. These are configuration values, not architectural constants.

## 1. Purpose and authority

World Creation is a standalone subsystem responsible for defining, generating, validating, and publishing a world before gameplay begins.

It is independent of Region Runtime:
- World Creation owns world definitions, layouts, generation profiles, generation jobs, generated artifacts, validation results, and the initial persisted state.
- Region Runtime owns live Region scheduling, ownership, fencing, commands, and mutable gameplay state after publication.
- Region Runtime never generates or silently regenerates a Region.
- World Creation never schedules gameplay commands or acquires live Region ownership.

The browser renderer is a presentation consumer. It is not an authority for world identity, generated content, resources, or gameplay state.

Existing client algorithms and assets may be reused only through explicit, versioned adapters. Existing rendering chunks, caches, and local procedural reconstruction are not World Creation.

## 2. Core domain model

### WorldDefinition
Immutable, versioned input describing one world:
- world_id (stable UUID/opaque ID)
- definition_version
- world_seed
- coordinate system and tile dimensions
- region layout reference
- generation pipeline version
- default generation profile reference
- content/asset catalogue versions
- creation metadata

Changing generation inputs creates a new definition version or a new world. It must not silently mutate an already published world.

### RegionLayout
A finite or explicitly declared layout mapping stable Region IDs to integer coordinates:
- layout_id and layout_version
- bounds or explicit coordinate set
- region_id, region_x, region_y
- adjacency derived from coordinates, not manually duplicated

Initial test layout: x=0..9, y=0..9 (100 Regions). Region dimensions: 16×16 tiles. World tile coordinates:
- world_x = region_x * 16 + local_x
- world_y = region_y * 16 + local_y

The layout model must permit other sizes, shapes, sparse layouts, and future expansion without changing core contracts.

### RegionGenerationProfile
Each Region references an immutable, versioned profile. A profile selects parameters and compatible generators for terrain, biome, resources, objects, and decoration. Profiles are explicit data, not arbitrary executable code.

A profile may differ by Region. Profile edits are managed operations that produce a new profile version and an explicit regeneration/migration plan. They never rewrite persisted Regions implicitly.

### GenerationModule
A versioned, deterministic stage in a directed acyclic generation graph. Each module declares:
- module_id and module_version
- input and output artifact schemas
- required capabilities/dependencies
- deterministic seed derivation contract
- border/neighbor requirements
- resource and memory budgets
- compatibility constraints

Modules are composed in a validated DAG. Execution order is topological and deterministic. A module cannot read ambient random state, wall clock, process-global mutable state, or depend on Region generation order.

### RegionArtifact
An immutable generated result with provenance:
- world_id, region_id, coordinate
- WorldDefinition, profile, pipeline, and module versions
- effective seed derivation identifiers
- generated layers/entities/resources and boundary descriptors
- content digest and schema version

### WorldManifest
A publication record listing the exact set of Regions, their artifact digests, layout, definition and generation versions, validation report, and publication status. It is the immutable handoff contract to Region Runtime and clients.

## 3. Bounded contexts and components

1. **World Definition** — validates and versions WorldDefinition.
2. **Layout Planner** — builds RegionLayout, stable Region IDs, coordinates, and adjacency.
3. **Profile Registry** — stores immutable RegionGenerationProfiles and compatibility metadata.
4. **Pipeline Planner** — resolves module dependencies, validates the DAG, and creates an execution plan.
5. **Seed Derivation** — derives stable independent seeds from world seed, region coordinate/ID, module ID, and module version. The derivation algorithm is versioned.
6. **Region Generator** — executes the profile-selected modules and produces RegionArtifacts.
7. **Boundary Reconciler** — coordinates neighbor-dependent features and emits canonical shared-boundary results.
8. **World Validator** — validates local Region invariants, cross-Region invariants, layout coverage, references, resource constraints, and artifact digests.
9. **World Persistence** — writes generated initial state and metadata transactionally to PostgreSQL.
10. **World Publisher** — atomically marks a complete validated manifest as published and makes it eligible for runtime bootstrap.
11. **Compatibility Adapters** — optional bridges to existing client content algorithms/assets; no direct authority or hidden dependency.

These components form the World Creation subsystem. They are not Region Runtime gameplay modules and do not register with a Region Scheduler.

## 4. Generation and determinism

Generation inputs are explicit and immutable:
- world seed
- WorldDefinition version
- RegionLayout version and Region coordinate
- RegionGenerationProfile ID/version
- pipeline and module versions
- content catalogue version
- canonical neighbor/boundary inputs where required

The same complete input tuple must produce the same canonical artifact and digest, independent of execution order, worker, machine, or retry.

Randomness is provided only through a module-scoped deterministic random stream derived by Seed Derivation. Modules must not share mutable random streams.

Generation is retryable. A retry uses the exact persisted input snapshot and version set. It must not pick up newer profiles or module versions midway through a generation job.

### Cross-Region boundaries

A Region is not generated as an isolated 16×16 island when a feature can cross its border.

Boundary-dependent generation uses a canonical protocol:
1. derive shared boundary identity from the ordered pair of neighboring Region coordinates, edge, world seed, and relevant profile/module versions;
2. generate a deterministic boundary descriptor or shared feature proposal;
3. reconcile competing proposals using a stable ordering/rule;
4. feed the same accepted result to both adjacent Region artifacts;
5. validate both sides agree before publication.

Corner junctions use a canonical four-Region identity/protocol. The exact terrain and feature algorithms are replaceable modules; boundary identity and reconciliation contracts are stable subsystem responsibilities.

## 5. Lifecycle and state transitions

World lifecycle:
DRAFT → PLANNED → GENERATING → VALIDATING → READY_TO_PERSIST → PERSISTED → PUBLISHED.

Failure states are explicit (FAILED, CANCELLED) and retain diagnostics and input provenance. Transitions are guarded and auditable.

Per-Region generation lifecycle:
PLANNED → GENERATING → GENERATED → VALIDATED → PERSISTED.

Rules:
- generation work is idempotent by world, Region, and immutable input fingerprint;
- duplicate workers cannot publish conflicting artifacts;
- a persisted Region artifact is never silently regenerated or overwritten;
- a failed/incomplete world cannot be published;
- publication requires the complete expected layout, all Region artifacts persisted, cross-boundary validation passed, and a manifest digest;
- runtime bootstrap is permitted only from a published manifest;
- profile or generator changes require an explicit new generation operation and a versioned migration/replacement policy.

## 6. Persistence and transaction boundary

PostgreSQL is the authoritative store for the initial world and its generated Region state.

World Creation persistence must keep the following logically distinct:
- world definitions and immutable versions
- layouts and Region placements
- generation profiles and versions
- generation jobs and immutable input fingerprints
- Region artifacts/initial state and content digests
- boundary reconciliation records
- validation reports
- immutable WorldManifest/publication records

The persistence adapter owns transactions and idempotency. It must prevent partial publication: a manifest cannot become PUBLISHED until all required Region artifacts and validation records are present. Large artifact payload storage may be separated later, but PostgreSQL retains authoritative identity, digest, version, and publication metadata.

This architecture does not prescribe new migrations yet. Schema design follows after contracts and current gameplay persistence are reconciled, to avoid duplicating or weakening the existing fencing/ownership boundary. World creation/bootstrap writes must use a separately authorized trusted path; ordinary gameplay runtime credentials must not gain world-authoring privileges.

## 7. Runtime handoff

The only supported handoff is a published WorldManifest plus references to persisted initial Region state.

Bootstrap sequence:
1. runtime requests an eligible published world;
2. bootstrap adapter verifies manifest and artifact digests/schema versions;
3. runtime loads the persisted initial state for each assigned Region;
4. runtime establishes placement and ownership through the existing Control Plane;
5. PostgreSQL fencing is installed for the acquired Owner epoch;
6. Region becomes ready for command admission.

Runtime does not call generators, alter profiles, repair boundaries, or fill missing Regions. Missing/corrupt state blocks readiness and is reported to World Creation/operations.

## 8. First configuration

The first test world is configured as:
- layout: rectangular 10×10 Region grid;
- Region coordinates: (0,0) through (9,9);
- Region dimensions: 16×16 tiles;
- total: 100 Regions and 160×160 tiles;
- seed: explicit stored value, never generated implicitly during retry;
- each Region has an explicit profile reference/version;
- generation and validation complete before runtime bootstrap.

No assumptions about gameplay rules, biome distribution, resource density, or object placement are embedded in the architecture. Those belong to versioned profiles and modules.

## 9. Implementation sequence

1. Reconcile the architecture with existing Region/World persistence and identify exact extension points; do not alter Region Runtime.
2. Define typed domain contracts and canonical serialization/fingerprints.
3. Implement WorldDefinition, RegionLayout, Profile Registry, and DAG planner.
4. Define and implement seed derivation and deterministic module execution contract.
5. Evaluate generation technologies only against required properties: deterministic output, neighbor/border support, extensible pipeline, Python integration, license, operational cost. Keep lifecycle, profiles, persistence, validation, and publication under Knowcraft control.
6. Implement boundary descriptors and reconciliation protocol.
7. Implement first terrain/biome/resource/object modules through adapters where compatible.
8. Implement validators and immutable Region artifacts.
9. Add PostgreSQL persistence and atomic manifest publication, with separately scoped privileges.
10. Implement runtime bootstrap from published manifests.
11. Build the 10×10 test world and inspect it through the client renderer as a read-only consumer.

## 10. Initial Region Runtime mapping

The first-world layout is 10×10 World Creation Regions, each 16×16 tiles. The existing
Region Runtime directory uses 16×16-cell Chunk coordinates and permits a Region to own
a connected set of Chunks. For the first world, the adapter maps each generated Region
one-to-one to a singleton runtime Chunk at the same integer coordinate:
`Region(x,y) -> RegionDefinition(chunks={(x,y)})`.

This is an integration mapping, not a redefinition of either bounded context. World
Creation owns the generated 16×16 tile artifact; Region Runtime owns the corresponding
singleton Chunk's live scheduling and ownership. Future runtime Regions may group
multiple Chunks without changing World Creation's stable Region coordinates or tile
generation results.

## 11. Non-goals and safety constraints

- No rewrite of the existing client renderer or infinite-world presentation as part of the initial architecture.
- No use of render chunks/cache entries as authoritative Regions.
- No generation inside Region Runtime.
- No silent regeneration or mutation of published/persisted Region artifacts.
- No client authority over world IDs, seeds, profiles, or generated resources.
- No production database changes.
- No tests, CI, deployment, or runtime execution without explicit user authorization.
- Every implementation change must update affected architecture/module documentation and clearly mark implemented, partial, and planned behavior.


## 13. Source implementation status — 2027-01-01

**PARTIAL — source implementation includes the pure domain foundation, first terrain
generator, overlap-based boundary reconciliation, and a deterministic world validator.**
Shared-boundary planning for connected features, PostgreSQL persistence/publication, and
runtime bootstrap remain planned. No migrations, tests, CI, deployment, or runtime checks
were run for this change.


## 14. Generation technology evaluation and decision

The initial World Creation core will not depend on a general-purpose world-generation
framework. The first world is a finite 100-Region grid, and the existing project already
has deterministic coordinate-hash and Voronoi-style tile distribution algorithms. The
first generator adapters should preserve and version those semantics rather than add an
unnecessary runtime dependency.

| Candidate | Useful properties | Gap against Knowcraft's contract | Decision |
|---|---|---|---|
| FastNoiseLite | Portable noise algorithms (OpenSimplex2, Perlin, cellular/Voronoi, value noise); MIT license | Upstream language list does not include Python; it is a noise primitive, not a Region pipeline, profile registry, boundary protocol, or persistence lifecycle | Defer; reconsider behind a versioned adapter if continuous terrain fields are needed |
| OpenSimplex Python package | Python API, seeded noise, MIT package license | Noise primitive only; PyPI package adds NumPy as a hard dependency; does not supply Region profiles, boundary reconciliation, provenance, or publication | Do not add to the initial dependency set |
| ProcWorld | Advertises seeded map generation with biomes, elevation, rivers, and lakes | A whole-map generator does not establish the required per-Region immutable inputs, reproducible boundary protocol, stage provenance, or Knowcraft persistence/publication boundary | Do not adopt without a focused source/contract audit |

Decision: keep the first generation core as versioned, pure Python stages using explicit
absolute tile coordinates and stage-scoped deterministic seeds. Port existing tile hash
and biome-variation algorithms through compatibility adapters only after parity review.
The stage interface remains replaceable, so FastNoiseLite or another algorithm library can
be introduced later without transferring World lifecycle, Region profiles, boundary
reconciliation, validation, persistence, or publication ownership to that library.

References:
- FastNoiseLite upstream feature/language list and repository: https://github.com/Auburn/FastNoiseLite
- FastNoiseLite MIT license: https://github.com/Auburn/FastNoiseLite/blob/master/LICENSE
- OpenSimplex Python package and dependency/license metadata: https://pypi.org/project/opensimplex/
- ProcWorld package description: https://pypi.org/project/procworld/


## 15. First terrain generator and boundary contract

The first generator is `knowcraft.terrain.coordinate-hash@1`. It ports the existing
client coordinate-hash rock distribution and jittered Voronoi ground-variation rules
to pure Python, explicitly emulating JavaScript signed 32-bit bitwise arithmetic.
Each artifact contains interior tiles plus a one-tile generation halo, with per-tile
ground variant, rock/earth ID, and deterministic crystal-anchor flag. The field is
evaluated in absolute World tile coordinates, independent of Region generation order.

Terrain v1 uses only the immutable World seed. It rejects Region-local terrain parameters
so neighboring Regions cannot silently choose different base fields. Later Region-specific
profiles may control independent layers, but any parameter affecting a shared edge must
enter an explicit boundary-planning contract. The generator currently does not
create rivers, heightmaps, connected roads, or general objects.

Boundary reconciliation validates each artifact's declared dimensions, halo bounds,
interior-to-grid consistency, and exact overlap sample count before comparing every shared
coordinate in two cardinally adjacent generation halos. It rejects cross-world pairs,
non-adjacent Regions, malformed/duplicate coordinates, invalid artifact digests, and
any tile mismatch. Success emits an immutable
record with the canonical shared-sample SHA-256 digest. It does not mutate or repair
artifacts. Connected features such as rivers, roads, and structures require a future
explicit shared-boundary planning stage, not local per-Region randomness.

Implementation status:
- [x] Coordinate-hash terrain and rock distribution port.
- [x] Interior tiles plus one-tile overlap halo.
- [x] Cardinal-neighbor overlap reconciliation and digest.
- [x] World-level coverage/artifact-set, provenance, fingerprint, digest, and adjacency validation.
- [x] Canonical shared-edge plan contract (explicit crossings only; generator integration pending).
- [ ] PostgreSQL persistence and immutable manifest publication.


## 16. World Validator — first implementation

`app.world_creation.validator.validate_world` is a pure, side-effect-free validation
entry point. It accepts a WorldDefinition, its RegionLayout, a complete or partial
artifact sequence, a default immutable profile, and optional per-Region profile
overrides keyed by Region ID.

The validator checks:
- WorldDefinition ↔ RegionLayout identity and version.
- Default profile identity/version against WorldDefinition.
- Exact Region artifact coverage: missing, unexpected, and duplicate Region IDs.
- Artifact World identity, planned coordinate, canonical content digest, and supported
  `terrain-region-v1` schema.
- The complete generation-input fingerprint reconstructed from WorldDefinition,
  RegionLayout, and the selected immutable profile.
- Terrain generator identity/version and Region tile dimensions in artifact provenance.
- Every cardinal adjacency declared by RegionLayout, using the existing overlap
  reconciler; a missing artifact is already an error and its boundary check is skipped.

The immutable report contains sorted machine-readable findings, accepted artifact
digests, successful boundary digests, a valid/invalid status, and a SHA-256 digest over
canonical report content. Its digest binds WorldDefinition versions/seed/pipeline/catalogue,
Region dimensions, accepted artifact digests, generation fingerprints, and boundary proofs.
Local terrain checks include the deterministic terrain seed,
generator provenance, exact halo coordinate coverage, duplicate-coordinate rejection,
and interior/grid agreement; these checks also run for isolated Regions with no neighbors.
The report contains no timestamps or random identifiers, so identical inputs produce the
same report digest. Findings are diagnostic and do not mutate source artifacts.

The current validator deliberately accepts only the first implemented terrain artifact
schema. When biome/resource/object stages introduce additional schemas, they require
explicit schema-specific validation rather than silently passing unknown payloads.
Validation is not persistence or publication: PostgreSQL writes, immutable manifest
creation, and the transition to READY_TO_PERSIST/PERSISTED/PUBLISHED remain unimplemented.

Implementation status:
- [x] Deterministic World Validator for the current terrain artifact schema.
- [x] Exact layout coverage and artifact identity/provenance checks.
- [x] Generation fingerprint reconstruction from immutable inputs.
- [x] Cardinal adjacency and shared-halo validation.
- [ ] Schema-specific validators for future generation layers.
- [ ] Persist validation report and artifacts transactionally in PostgreSQL.
- [ ] Immutable manifest creation and atomic publication.

## 17. Shared edge plans — first contract

`app.world_creation.shared_edges.plan_shared_edge` accepts two adjacent immutable
GenerationRequests and explicit EdgeCrossing declarations. It checks that both requests
share the same world snapshot and dimensions, and canonicalizes the pair by coordinate
(not argument order). The plan binds both Region IDs and input fingerprints, axis,
world-tile boundary coordinate, edge length, version and sorted crossings into a SHA-256
digest. A crossing has a stable feature ID, kind and edge-local offset; offsets and
feature IDs must be unique on that edge. Corner cells are excluded. Both Regions can
read the same crossings through `crossings_for`.

The plan describes an agreed crossing, not a generated road, river or structure. It
does not choose crossing locations, connect paths inside Regions, resolve competing
proposals, or handle corner junctions. Those require versioned feature-specific planners.
The current terrain generator and World Validator do not yet consume or validate these
plans. Before connected features can be published, the generation input fingerprint,
artifact provenance, validator and manifest must explicitly bind and verify the shared
plan digests on both sides. Do not treat the current plan alone as proof of connectivity.

Status:
- [x] Canonical immutable edge plan and explicit crossing contract.
- [x] Snapshot compatibility, adjacency, edge bounds and duplicate checks.
- [ ] Feature-specific proposal reconciliation and deterministic routing.
- [ ] Corner junction protocol.
- [x] Bind edge plans to generation envelopes, artifact provenance and validation.
- [ ] Bind validation and artifact digests to the published manifest.
- [ ] PostgreSQL persistence and publication.


## 18. Boundary inputs — generation and validation binding

`BoundaryInputs` wraps a base GenerationRequest and its incident SharedEdgePlans.
Plans reference the base request fingerprints, not the envelope digest, avoiding a
circular dependency. The envelope digest binds the base fingerprint and canonically
ordered plan digests. It rejects duplicate edges, mismatched input fingerprints,
world/Region identity and edge geometry.

`generate_planned_terrain` generates the existing terrain field and records the
boundary-input descriptor in the canonical artifact payload. The artifact content
digest therefore binds the descriptor; the generation_fingerprint remains the base
request fingerprint. Terrain v1 does not route or create connected features.

`validate_world(..., edge_plans=...)` requires exactly one plan for each cardinal
layout adjacency (including empty-crossing plans), validates both sides against
reconstructed base requests and compares each artifact descriptor. Missing,
duplicate, unexpected or incompatible plans invalidate the report. Omitting
edge_plans preserves terrain-only validation but rejects artifacts declaring
boundary inputs. A single-Region layout can use an empty tuple in planned mode.

Status: implemented in source for explicit edge-plan provenance and validation.
Feature routing, proposal reconciliation, corner junctions, persistence and manifest
publication remain planned. A future manifest must bind the validation report and
artifact digests before publication. No tests, CI, deployment or runtime checks run.
