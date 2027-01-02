# Server Runtime — Hierarchical Implementation Roadmap

Status: **Working implementation map**  
Scope: the Knowcraft server runtime scaffold and its evolution toward the accepted one-world, multi-Region architecture.

This document is the navigation index between architecture decisions, subsystem contracts, source modules, and concrete implementation tasks. It is deliberately more actionable than the architecture baseline: it says what must be established first, what depends on it, and where the relevant code lives.

**Deployment baseline:** Knowcraft starts on one ordinary Linux server with PostgreSQL. Patroni + etcd and the distributed consensus-backed Control Plane are deferred until multi-server expansion. See [Server Deployment Baseline](server-deployment-baseline.md). This changes the initial deployment topology, not the authoritative ownership, atomic-commit, or database-fencing invariants.

## 0. Application composition and module system

The application and Region composition contracts are defined in [Module System Architecture](module-system-architecture.md) and [Region Module Integration](region-module-integration.md). The separate [World Creation Architecture](world-creation-architecture.md) defines how persistent World/Region initial state is configured, generated, validated, and bootstrapped.

Implemented in source:
- `app/module_system.py` provides module identity/version metadata, capability declarations, dependency validation and ordering, enforcement of declared capabilities, lifecycle ownership, startup rollback, reverse shutdown, and diagnostics.
- `app/application_modules.py` adapts the dialogue scheduler and optional gameplay Region runtime.
- `app/main.py` registers the dialogue adapter and conditionally registers the gameplay adapter through `ApplicationModuleHost`; the existing `app.state.game_runtime` access remains available.
- `app/game_runtime/region_modules.py` provides immutable module definitions, per-Region runtime instance factories with reuse rejection, deterministic capability dependency resolution, and configuration-time registration.
- `ServerMultiRegionRuntime` invokes the Region module host for every restored or newly registered Region before its Scheduler can start.
- `app/main.py` injects the fresh module set from `build_region_modules()`; the factory is the single composition point for future gameplay module registration and currently returns an empty tuple.

This is the first integration slice, not a completed decomposition of the application or gameplay domains. API routers, World Creation, real gameplay domains, assistant/semantic services, and client systems have not yet migrated. The Region host is a connection point; it does not itself implement mining, bots, buildings, world generation, or other game rules. World Creation is explicitly separate from RegionModuleHost and must not be registered through build_region_modules().

Next:
1. Continue the active Stage 2A Gate A work described in [Current Active Target](#7-current-active-target); World Creation implementation must not bypass or weaken the trusted PostgreSQL commit boundary.
2. Once the persistence/ownership prerequisites are independently established, implement the World Creation typed contracts and deterministic pipeline core from [World Creation Architecture](world-creation-architecture.md), before porting legacy generation algorithms.
3. Design the initial Region bootstrap transaction and ownership/fencing handshake against the current PostgreSQL commit adapter and Control Plane before implementing bootstrap persistence.
4. Integrate one real legacy generation stage and verify deterministic output when verification is authorized.
5. Migrate gameplay responsibilities only after identifying their owned state, public operations, and complete lifecycle; do not conflate generation stages with Region gameplay modules.
6. Run `tests/test_module_system.py` only when verification is authorized; the contract cases are present but unexecuted.
7. Keep durable cross-module effects on the existing Outbox/Inbox path and preserve PostgreSQL fencing/authority boundaries.


## 1. How to read the levels

Work proceeds from the broadest guarantee to the smallest code change. A lower level may implement a higher-level requirement, but must not silently redefine it.

| Level | Name | Question it answers | Where it is recorded |
|---|---|---|---|
| L1 | World architecture | What must the whole server system guarantee? | `distributed-world-runtime-design.md` |
| L2 | Subsystem contract | Which responsibility and invariants implement that guarantee? | This roadmap and focused design documents |
| L3 | Module responsibility | Which module owns the contract and which boundaries must it preserve? | Module docstring: `ROLE / FLOW / LEVELS / STATUS / NEXT / LIMITS` |
| L4 | Mechanism | Which class/function enforces a specific part of the contract? | Short comments beside the relevant code |
| L5 | Implementation task | What exact change remains, and how will we know it is complete? | TODO here and at the relevant source location |

### Required module comment format

- **ROLE:** the module's single responsibility.
- **FLOW:** the normal path through the module.
- **LEVELS:** links the module to its L1 architecture area and L2 subsystem.
- **STATUS:** distinguish `IMPLEMENTED`, `PARTIAL`, and `PLANNED` based on the code that exists, not the intended architecture.
- **NEXT:** the next concrete task, or an explicit statement that the module is not currently on the active path.
- **LIMITS:** guarantees not provided by this module, integration/deployment gaps, and important trust boundaries. Keep ordered implementation tasks in this roadmap.
- **Mechanism comments:** explain non-obvious local behavior, invariants, and failure boundaries. A mechanism TODO should identify the missing guarantee, not just say "improve this".

A TODO is not permission to implement immediately. The roadmap order and dependency gates determine when it becomes active.

## 2. L1 — World architecture

The accepted top-level guarantees are defined in [distributed-world-runtime-design.md](distributed-world-runtime-design.md):

1. One continuous persistent world, partitioned into connected Regions of 16×16-cell chunks.
2. Independent Region schedulers; no requirement for one global simulation tick.
3. One active Coordinator per Region; Workers may cooperate without gaining arbitrary write authority.
4. Single-writer authority for each explicit ownership unit, protected by monotonically increasing fencing epochs.
5. Fair admission and execution across players and internal producers.
6. Bounded queues and work budgets, with explicit backpressure or rejection.
7. Critical completed outcomes recover exactly; resumable progress is checkpointed; ephemeral presentation is rebuilt.
8. Server/process boundaries communicate through explicit messages, not shared-memory assumptions.
9. Failure handling must fence stale Owners at authoritative commit and stale Coordinators at assignment boundaries. Their epochs and permissions are separate.
10. Distributed capabilities are introduced incrementally; the local scaffold remains the first implementation substrate.
11. Knowcraft starts on one ordinary Linux server with PostgreSQL. The local Control Plane scaffold is sufficient for this phase; a separate consensus-backed Control Plane is introduced only for multi-server operation. Regardless of deployment size, every authoritative gameplay commit is fenced by the transactional database, a new distributed Owner is not write-active until its newer epoch is installed at the database commit boundary, and Coordinator authority never grants commit permission.

**L1 change rule:** if a proposed implementation conflicts with one of these guarantees, revise the architecture decision first. Do not hide the conflict in a local TODO.

## 3. L2 — Subsystem map

| Subsystem | Owns | Must not own | Main source modules |
| Application composition and module lifecycle | Module registration, capability graph, application startup/shutdown | Domain rules, gameplay authority, persistence policy | `module_system.py`, `application_modules.py`, `main.py` |
| World Creation | World manifest, Region layout/profiles, deterministic generation pipeline, boundary consistency, artifact validation, bootstrap orchestration | Live Region simulation, gameplay module registration, Owner/Coordinator authority, unfenced persistence | Future `world_creation.py`, `world_generation_pipeline.py`, `region_generation_profiles.py`, `world_generation_validation.py`; contract: `world-creation-architecture.md` |
|---|---|---|---|
| Runtime hosting and Region lifecycle | Region start/stop, readiness, drain, thread supervision | Domain rules or client visibility | `region_runtime.py`, `region_lifecycle.py`, `runtime.py`, `activity.py` |
| Command ingress and protocol | Trusted sender identity, message validation, command envelope | Authoritative world mutation | `contracts.py`, future Network Gateway, `region_runtime.py` |
| Scheduling and execution | Bounded fair admission, tick order, system execution | Durable storage or distributed leader election | `scheduler.py` |
| World directory and authority | Chunk/Region mapping, placement metadata, local ownership metadata | Gameplay command execution and distributed consensus | `control_plane.py`, `persistence.py`; distributed adapter/protocol: `etcd_control_plane.py`, `ownership_protocol.py` |
| Systems and resource access | Per-Region module installation, dependency order, and scoped in-memory resource access | Unbounded cross-system mutation or independent execution loops | `region_modules.py`, `system_registry.py`, `resources.py`, `region_runtime.py` |
| Gameplay durability and recovery | Receipts, assignments, event records, checkpoints, recovery plans | Scheduler thread lifecycle | `gameplay_persistence.py`, `gameplay_models.py`, `gameplay_database.py`, `postgres_gameplay_persistence.py`, `postgres_authoritative_commit.py`, `postgres_recovery_reads.py`, `postgres_outbox_relay.py` |
| Diagnostics and activity policy | Runtime state reporting and activity mode requests | Authority or command admission decisions | `activity.py`, diagnostics in runtime modules; legacy `ServerWorldRuntime` currently consumes activity notifications |
| Capacity and work placement | Per-server safe capacity, workload-class budgets, local admission veto, Worker assignment placement | State ownership, forced placement, gameplay rules | future server capacity agent, placement planner, Worker assignment service |
| Simulation execution fidelity | Operation execution profiles, logical-time guarantees, fidelity selection and promotion | Client presentation authority or permission to change domain outcomes | `scheduler.py`, future operation/task contracts, domain systems |

Subsystem contracts are implemented across modules; a module can participate in more than one subsystem, but its write authority and lifecycle ownership must remain explicit.

## 4. L3 — Module navigation

| Module | L1 area → L2 subsystem | Current role | Next work |
| `module_system.py` | Application architecture → composition/lifecycle | Capability registry, dependency resolver, startup rollback, reverse shutdown | Add contract tests; extend only for concrete lifecycle requirements |
| `application_modules.py` | Application architecture → module adapters | Wraps dialogue worker and optional gameplay runtime | Migrate additional application subsystems incrementally |
| `region_modules.py` | Region execution → gameplay module composition | Resolves capabilities and registers each gameplay module into every hosted Region | Migrate one real domain responsibility at a time; keep module objects stateless across Regions |
| Future World Creation modules | World architecture → World Creation | Planned application-level pipeline for World Definition, Region layout/profile resolution, deterministic generation, validation, and bootstrap orchestration | Implement only after typed contracts and the persistence/ownership bootstrap handshake are reviewed; never install these as Region gameplay modules |
| `main.py` | Application architecture → composition root | Registers module adapters and exposes compatibility app state | Keep composition-only; move new subsystem lifecycle into module adapters |
|---|---|---|---|
| `region_runtime.py` | Runtime architecture → hosting/lifecycle; ingress | Canonical local multi-Region host; owns Region schedulers, readiness, local epoch-gated ingress, and invokes RegionModuleHost before startup | Stage 4: integrate lifecycle supervision and recovery |
| `region_lifecycle.py` | Runtime architecture → lifecycle | Lifecycle states, guarded transition vocabulary, and controller Protocol; local host readiness/admission gates exist separately | Stage 4: implement atomic generation-aware transitions and integrate admission/drain/recovery |
| `scheduler.py` | Fairness/bounded execution → scheduling | Per-Region command/system execution, local DRR, staged resource transactions and PostgreSQL receipt-backed commits | Stage 2 handler review and status retrieval; Stage 3 system failure policy |
| `contracts.py` | Message boundaries → command protocol | Validated immutable JSON command envelope, canonical payload digest, identity, and semantic fingerprint; durable receipt integration exists | Stage 2: complete lifecycle status retrieval |
| `control_plane.py` | Single-writer authority → directory/placement | Local chunk/Region directory and Owner/Coordinator epoch metadata for the initial single-server deployment | Keep local scaffold for the initial deployment; validate and deploy the existing etcd-backed consensus adapter only at multi-server scale-out; database commit fencing remains a separate PostgreSQL boundary |
| `persistence.py` | Durable metadata → directory persistence | SQLAlchemy placement snapshot repository backed by the application's local SQLite engine; not gameplay persistence or consensus | Retain for the initial local metadata scaffold; select and validate the distributed metadata store for multi-server deployment |
| `gameplay_database.py` | Gameplay durability → database security boundary | Separate PostgreSQL runtime, fencer, and migration connection boundaries plus runtime privilege checks | Stage 2A: provision and independently verify deployed roles, credentials, and privileges |
| `gameplay_models.py` | Gameplay durability → relational schema | SQLAlchemy models for PostgreSQL gameplay records | Stage 5: evolve schema only with explicit compatibility and migration decisions |
| `postgres_authoritative_commit.py` | Single-writer authority → authoritative commit | PostgreSQL commit adapter for state, receipt, events, outbox, and installed Owner/Coordinator fence | Stage 2A: complete deployed trust-boundary and provider-specific safety verification |
| `postgres_gameplay_persistence.py` | Recovery guarantees → receipt/event persistence | PostgreSQL receipt repository and event-journal persistence adapters | Stage 2: durable status retrieval and ambiguous-receipt reconciliation |
| `postgres_recovery_reads.py` | Recovery guarantees → recovery read path | Read-only checkpoint/event adapters; they provide inputs to a future recovery coordinator but do not execute recovery | Stage 5: integrate with enforcing recovery/lifecycle orchestration |
| `postgres_outbox_relay.py` | Durable delivery → outbox dispatch | Leased PostgreSQL outbox relay and host-owned lifecycle worker; accepts an injected publisher | Stage 5: inject the domain publisher from application lifespan, provision consumer credentials, and expose consumer health |
| `headquarters_assignment_consumer.py` | Domain events → Headquarters reports | Validates bot assignment terminal events; transactionally writes report/conflict projections through Inbox | Stage 5: connect the authoritative bot workflow as event producer and inject publisher from application lifespan |
| `coordinator_capability.py` | Distributed authority → Coordinator attestation | Versioned Ed25519 grant payload, signing and local verification; PostgreSQL verifies remote signatures at commit boundary | Stage 6: authenticated remote Coordinator-to-Owner exchange and key lifecycle |
| `etcd_control_plane.py` | Distributed authority → consensus Control Plane adapter | etcd v3 lease/transaction client implementing the consensus Control Plane protocol | Stage 6: provision and validate a production etcd cluster, security, quorum, and failure behavior |
| `ownership_protocol.py` | Distributed authority → Region ownership lifecycle | Acquire/install-fence/activate, renew, and revoke-before-release protocol | Stage 6: integrate with production Control Plane deployment and exercise handoff/recovery failure cases |
| `gameplay_persistence.py` | Recovery guarantees → gameplay durability | Receipt, assignment, event, checkpoint and recovery-plan contracts; PostgreSQL adapters are implemented in separate modules | Complete recovery execution, assignment/checkpoint persistence, and reconciliation in Stage 5 |
| `system_registry.py` | Deterministic execution → system lifecycle | Validates dependency graph and owns process-local system lifecycle; Scheduler executes serially | Stage 3: define failure isolation and execution-budget policy |
| `resources.py` | Single-writer state → in-process resources | Capability-scoped resource access, staged writes and PostgreSQL fenced commit integration | Stage 5: classify state as exact-durable, checkpointed, or ephemeral |
| `activity.py` | Runtime operations → activity policy | Publishes explicit activity mode requests; currently consumed by the legacy single-Scheduler `ServerWorldRuntime`, not by the canonical multi-Region host | Stage 3: synchronization and listener exception isolation remain open; define multi-Region policy integration during lifecycle work |
| `runtime.py` | Runtime hosting → legacy host | Compatibility single-Scheduler host; not the canonical multi-Region host | Stage 4: retire only after imports and callers migrate |
| `__init__.py` | Public API → package boundary | Side-effect-free exports of runtime building blocks and contracts; exporting the canonical host does not mean the application lifespan is wired | Stage 4: keep exports aligned with canonical host; connect actual application lifespan before claiming application hosting is implemented |

Subsystem contracts span modules, but each module's write authority and lifecycle ownership remain explicit. In particular, system resource ownership is not Region Owner authority; Region ownership is not compute placement; Owner and Coordinator epochs protect different boundaries.

## 5. L4/L5 — Ordered implementation sequence

Only the first unfinished gate is the active implementation target. Later work must not jump ahead unless a new architecture decision explicitly changes the dependency order.

### Stage 0 — Preserve the architecture baseline

**Goal:** keep the L1 guarantees and subsystem boundaries unambiguous.

- [x] Record one-world, Region, Coordinator/Worker, ownership, fairness, bounded-work, and recovery decisions.
- [x] Define Region lifecycle vocabulary and transition contract.
- [x] Define gameplay persistence/recovery interfaces without prematurely selecting providers.
- [x] Add static scaffold audit and source-level ROLE/FLOW/LEVELS/STATUS/NEXT/LIMITS module comments.
- [x] Add a per-Region module registration contract without replacing ApplicationModuleHost, SystemRegistry, ResourceRegistry, or Scheduler lifecycle ownership.
- [x] Keep this roadmap synchronized when an accepted architecture decision changes.

**Gate:** proposed implementation work can be mapped to an L1 guarantee, an L2 subsystem, and an owning module. The per-Region module connection point exists in source; migration of actual gameplay responsibilities remains a later, incremental task.

### Stage 1 — Make Region command admission safe

**L1 guarantees:** single-writer authority, bounded work, independent Region lifecycle.  
**L2 owners:** runtime lifecycle, command ingress, world directory, scheduler.  
**L3 modules:** `region_runtime.py`, `region_lifecycle.py`, `control_plane.py`, `scheduler.py`.

Tasks:
1. [x] Define the admission rule: gameplay commands are accepted only after the Region's first scheduler tick initializes its systems successfully.
2. [x] Make Region Runtime own readiness, stop, and failure admission state; close admission before shutdown.
3. [x] Require an explicit integer ownership epoch on both Region-ID and coordinate ingress. Missing, boolean, or stale epochs are rejected.
4. [x] Reject unknown, non-hosted, not-ready, stopped, failed, and stale-epoch Regions before queue admission.
5. [x] Define the current trust boundary: `source_id` must be assigned by trusted server-side code; `actor_id` is data, not authentication. A future Network Gateway must authenticate the sender and stamp `source_id`; client-provided source identity is never trusted.
6. [x] Apply one validation path to coordinate and Region-ID ingress. Hosted Scheduler instances also reject direct submissions that bypass the Region host.
7. [x] Close command admission synchronously when a Scheduler receives a `SUSPENDED` request; a tick already in progress may finish, but no later command can enter the queue.
8. [x] Reject and record all commands still queued at the suspension boundary; do not replay them automatically after resume.
9. [x] Reopen command admission only when the Scheduler thread applies a non-suspended mode at a tick boundary.
10. [x] Treat startup in `SUSPENDED` as a suspended, non-ready Region; wait for explicit resume and a successful initialization tick instead of marking the Region failed.
11. [x] Expose suspension admission state and the number of commands rejected by suspension in Scheduler/Region diagnostics.

**Completion evidence:** local Region readiness and ownership-epoch checks are enforced on both ingress paths; direct access to a hosted Scheduler cannot bypass the host admission token. Suspension immediately closes ingress and discards queued commands with explicit rejection results. Resume reopens ingress only at a Scheduler tick boundary. A Region starting suspended remains non-ready until its first successful tick. The first successful Scheduler tick is the provisional local readiness boundary of the scaffold, not the final Lifecycle Controller readiness contract. `source_id` is an internal trusted-caller contract, not network authentication. Full lifecycle coordination and cluster-wide Region ownership transfer remain later work. The authenticated Network Gateway is implemented as a separate integration stage; cross-server internal RPC is still pending. Database-side commit fencing is implemented separately in PostgreSQL.

### Stage 2A — Specify database-side fencing and ownership handoff

**Status:** PostgreSQL authoritative state/receipt/event/outbox commit and fence-row serialization are implemented in source. Migrations 0010–0011 add typed SECURITY DEFINER write procedures, direct-write privilege revocation for dedicated runtime/fencer roles, separate credential boundaries, and pgsodium-backed Ed25519 verification of remote Coordinator attestations against a restricted public-key registry. The trusted commit boundary remains PARTIAL until the target server has pgsodium installed, migrations 0009–0012 applied, Coordinator keys provisioned, and effective privileges plus Gateway credential isolation independently verified. PostgreSQL HA and distributed Control Plane consensus remain deferred until multi-server scale-out.

Accepted deployment direction: one Linux server with PostgreSQL initially; add ready-made PostgreSQL HA and a separate consensus-backed Control Plane only when expanding to multiple servers. PostgreSQL must atomically persist authoritative state, command outcome/receipt, durable domain events/outbox, and enforce the installed Owner fencing epoch from the initial authoritative commit implementation. Coordinator and Worker roles do not grant commit authority. During distributed handoff, the new Owner becomes write-active only after its newer epoch is installed in PostgreSQL and the Control Plane has durably finalized the handoff.

Protocol specification: [Ownership handoff and database-side fencing, section 10.3](distributed-world-runtime-design.md#103-ownership-handoff-and-database-side-fencing-protocol). Mandatory review gates and the first trusted-boundary design are in [sections 10.4–10.5](distributed-world-runtime-design.md#104-mandatory-stage-2a-safety-gates).

Tasks:
1. [x] Define the ownership-transfer state machine and its durable states: ACTIVE, PREPARING, FENCING, and forward-only recovery after installation.
2. [x] Identify linearization points for the consensus-backed handoff intent, database fence installation, rejection of the old epoch, Control Plane activation, and issuance of the new Owner capability.
3. [x] Specify crash, retry, timeout, and network-partition behavior for old Owner, new Owner, Control Plane, and gameplay database.
4. [x] Specify the database serialization requirement: commits and fence installation contend on the same durable ownership-fence record; in-flight commits are ordered before installation or rejected after it. Include the requirement that acknowledged fence epochs survive database failover.
5. [x] Record four mandatory acceptance gates: trusted commit boundary, database HA fencing/durable promotion, commit serialization/read consistency, and multi-unit transaction semantics.
6. [x] Record the trusted commit-boundary design baseline and threat model: authenticated workload identity, workload-bound Control Plane capability, Gateway TCB, restricted database commit interface, privilege separation, replay/idempotency, and failure response.
7. [x] Independently audit the Gateway-to-database trust boundary; identify that Gateway-only signature validation plus raw Owner/epoch claims is insufficient against Gateway compromise, and record database-side capability verification plus request proof-of-possession as required P0 hardening.
8. [ ] Complete the trusted database boundary. Implemented in code: migration 0010_authoritative_write_boundary.py adds typed SECURITY DEFINER procedures for fence install/revoke, receipt lifecycle, authoritative state/receipt/event/outbox commit, and outbox delivery; direct DML/TRIGGER privileges are revoked from the dedicated runtime/fencer roles. Runtime and fencer use separate credentials and SET ROLE; startup checks reject superusers, table-owner memberships, extra role memberships, and direct authoritative write privileges. Database-side Ed25519 verification is now implemented through pgsodium migration 0011 and verified SECURITY DEFINER wrappers; trusted public keys are stored in a runtime-inaccessible registry. Remaining: install pgsodium on the target PostgreSQL server, apply migrations 0009–0012, provision Coordinator public keys, and independently verify that the deployed Gateway has neither runtime nor fencer credentials. This task remains OPEN.
9. [ ] **Deferred until multi-node PostgreSQL deployment:** select a ready-made HA topology (Patroni + etcd is the preferred candidate) and prove acknowledged commits and installed fencing epochs survive every permitted failover. Evaluate synchronous replication, strict-mode behavior, DCS quorum, former-primary fencing, and operator promotion paths before enabling automatic failover.
10. [ ] Validate PostgreSQL commit/fence ordering, row-lock behavior, transaction isolation/read consistency, snapshots, retries, and uncertain commit recovery.
11. [ ] Define single-unit default and cross-unit atomic/saga semantics, including lock ordering and partial completion recovery.
12. [ ] Complete independent review of all four safety gates. The current adapter is a partial implementation, not evidence that Gate A is closed; do not enable production authority until trust, serialization, durability, and multi-unit guarantees have provider-specific evidence.
13. [ ] **Deferred until multi-server operation:** provision and validate the existing etcd-backed consensus Control Plane adapter and its metadata/operational model (membership, quorum, security, and recovery); keep this separate from the already selected PostgreSQL gameplay database.

**Gate:** all four safety gates have concrete designs, provider-specific evidence, and observable verification plans. Lease expiry/election by itself must never make a new Owner database-write-authorized. The documented safety argument depends on a linearizable Control Plane, authenticated and restricted commit path, serialized database fence/commit operations, durable non-regressing fence state, and explicit multi-unit semantics.

### Stage 2 — Define command identity and mutation semantics

**L1 guarantees:** exact recovery of critical outcomes, bounded execution, safe retries.  
**L2 owners:** command protocol, scheduling/execution, gameplay durability.  
**L3 modules:** `contracts.py`, `scheduler.py`, `gameplay_persistence.py`.

Tasks:
1. [x] Define detached immutable JSON payload semantics, recursive freezing, accepted value types, nesting limit, and canonical payload digest.
2. [x] Fix command identity scope as `(world_id, trusted source_id, command_id)` and define semantic fingerprint conflict detection.
3. [x] Complete durable lifecycle tracking and internal status retrieval. RECEIVED → QUEUED is persisted at admission and when restoring pending commands; QUEUED → EXECUTING is persisted before handler execution; COMPLETED is part of the atomic commit. The receipt repository supports identity lookup, and Scheduler/Region Runtime now expose a Region-scoped status projection that omits the stored command payload.
4. [ ] Expose status retrieval through authenticated ingress/API. The internal query treats source_id as a lookup key, never as authentication; trusted Network Gateway identity and authorization remain unwired.
5. [x] Define the declared-resource in-memory transaction boundary for state replacements and emitted events. It does not cover captured mutable state, external effects, durable state, or Owner fencing.
6. [x] Define atomic receipt contract: unique composite identity, insert-if-absent claim, semantic fingerprint conflict detection, and compare-and-set status transitions.
7. [x] Integrate receipt-backed deduplication with the PostgreSQL authoritative transaction: state, result, COMPLETED receipt, domain events, outbox, and current Owner/Coordinator fence are committed under one transaction and fence-row lock.
8. [x] Define event identity, per-Region ordering `(ownership_unit_id, tick, ordinal)`, immutable payloads, and consumer deduplication by `event_id`.
9. [ ] Define receipt retention, archival, and tombstone policy. Preserve idempotency for the full supported retry/replay horizon; purging a receipt must not make an old command executable again.
10. [x] Add audited operator reconciliation for ambiguous EXECUTING receipts. Migration 0012 provides a dedicated operator-only REQUEUE/FAIL procedure and append-only decision audit; runtime/fencer cannot invoke it or write the audit table.
11. [ ] Apply migration 0012, provision a separate operator login, audit each affected handler for forbidden external effects, and exercise the explicit operator decision workflow before enabling command recovery in production.
12. [x] Add fail-closed callback effect-policy admission: PostgreSQL-authoritative Regions reject command handlers and autonomous system updates unless declared `outbox_only`; expose declarations in diagnostics and define local subscribers/lifecycle hooks as best-effort local-only. The policy is a review contract, not a Python sandbox; audit callback code and dependencies before production enablement.

**Completion evidence:** partial. PostgreSQL atomically commits state, result, COMPLETED receipt, domain events, and outbox under the current fence; retries are receipt-deduplicated and unresolved EXECUTING receipts block readiness pending reconciliation. Internal Region-scoped status retrieval is implemented, but authenticated external API/Network Gateway authorization remains open. The in-memory ResourceRegistry remains a staging/projection boundary, not an independently durable object store. Receipt retention policy and domain-handler review remain open. The operator-only reconciliation procedure and CLI are implemented in source, but migration 0012 is not deployed and no command has been reconciled. PostgreSQL-authoritative callback registration now fails closed unless every command handler and autonomous system update declares `effect_policy=outbox_only`; the declaration is visible in diagnostics but is not a Python sandbox. The initial internal `player.spawn` handler is registered in app/game_runtime; audit all additional domain handlers and dependencies for captured state and direct I/O before enabling them. Local event subscribers and system lifecycle hooks are best-effort process-local callbacks, not durable consumers. An EXECUTING receipt after restart is ambiguous and must never be blindly replayed.

### Stage 3 — Make scheduler failure boundaries explicit

**L1 guarantees:** fair bounded work and Region failure isolation.  
**L2 owners:** scheduling/execution, system lifecycle, activity policy.  
**L3 modules:** `scheduler.py`, `system_registry.py`, `activity.py`.

Tasks:
1. [x] Validate compatible DRR cost limits and reject impossible command costs.
2. [x] Isolate local event subscriber exceptions so one observer cannot abort delivery to later subscribers.
3. Define isolation policy for system update failures and whether each system is critical, degradable, or non-critical.
4. Bound event delivery and report overload/backpressure.
5. Synchronize activity state/listeners and isolate listener exceptions.
6. Add queue age, rejection, per-source fairness, scheduler lag, and failure diagnostics.

**Completion evidence:** over-budget commands are rejected and local event subscriber exceptions are isolated. System update failures still stop the Region; the per-system failure policy, event backpressure, Activity synchronization, and extended diagnostics remain open.

### Stage 4 — Integrate lifecycle supervision and application hosting

**L1 guarantees:** continuous server-owned simulation independent of clients; safe start/stop and recovery boundaries.  
**L2 owners:** runtime hosting/lifecycle.  
**L3 modules:** `region_runtime.py`, `region_lifecycle.py`, `runtime.py`, application startup/lifespan.

Tasks:
1. Implement per-Region startup state transitions and readiness gates.
2. Handle partial thread startup failure and make shutdown/drain deterministic.
3. Define host ownership of Region runtime instances and prevent duplicate active hosts for the same local authority.
4. Connect the canonical multi-Region host to FastAPI lifespan only after lifecycle behavior is enforceable.
5. Keep the legacy single-Scheduler host until all callers/imports are migrated; then remove it deliberately.
6. Keep browser bot execution and client state outside server internals; integrate through authenticated protocol messages.

**Completion evidence:** application startup reports each Region's actual readiness, and shutdown drains/stops each owned Region through one lifecycle owner.

### Stage 5 — Define the world model and connect domain systems/persistence

**L1 guarantees:** one persistent authoritative world, stable spatial identity, explicit entity ownership, and exact critical recovery.  
**L2 owners:** World/Chunk/Region directory, Entity/domain systems, resources, and gameplay durability.  
**L3 modules:** `control_plane.py`, `region_runtime.py`, `system_registry.py`, `resources.py`, `gameplay_models.py`, `gameplay_persistence.py`, and domain systems.

Tasks:
1. Implement the server-authoritative World Creation Pipeline from [World Creation Architecture](world-creation-architecture.md): immutable manifest, lifecycle/idempotency, deterministic seed/version, Chunk/Region placement, Region bootstrap, resumable creation, and READY gating.
2. Define the World identity/configuration contract around the existing `world_id`; do not introduce a parallel world identity or configuration source.
3. Define Chunk identity and 16×16 cell geometry. Reuse the existing `ChunkCoordinate` and chunk-to-Region directory; specify authoritative terrain/cell contents, boundary rules, and persistence that are not yet modeled.
4. Define Region as a connected set of Chunks with independent Scheduler/ownership. Reuse `RegionDefinition`, `WorldControlPlane`, and `ServerMultiRegionRuntime`; keep Region lifecycle generation, Owner epoch, and Coordinator epoch distinct.
5. Define the Entity contract against actual existing game objects: stable identity/type/schema version, spatial index, Region ownership, domain state, and lifecycle. Do not force players, bots, resources, and buildings into an over-generalized state shape.
6. Inventory legacy client/gameplay objects and classify each field as exact durable, checkpointed/resumable, or ephemeral/rebuilt before migrating its writer.
7. Define ownership units and serializable resource schemas for each authoritative domain.
8. Complete the open persistence contracts: assignment ownership scope/assignee identity/transitions/version rules; durable event ordering/deduplication/schema evolution; checkpoint compatibility/size limits and exact-versus-resumable contents.
9. Implement one domain slice end-to-end before migrating the remaining gameplay: command -> validation -> Scheduler -> fenced PostgreSQL commit -> durable event/outbox -> consumer/projection -> client update.
10. Keep all world-creation and gameplay migration work restartable, idempotent, and synchronized with module contracts and the project-wide documentation standard.

**World Creation module-engine progress (Stage 5, source-only):**
- [x] Add executable `GenerationModule` protocol, registry, deterministic dependency-closure executor, immutable dependency outputs, and bounded output contract.
- [x] Register the existing coordinate-hash Terrain generator through an adapter and route `prepare_terrain_world()` through the executor; preserve the terrain algorithm.
- [x] Aggregate profile-selected typed Region layer outputs with terrain; validate exact per-Region layer coverage and bind layer digests into the World manifest.
- [x] Add immutable PostgreSQL persistence/loading for Region layers and expose verified resource-layer configuration to Runtime through a read-only Region module.
- [x] Add the first resource adapter: materialize existing terrain crystal anchors as a separately versioned resource layer without changing the terrain algorithm.
- [x] Add a versioned starting-base object catalogue adapter for Headquarters/Terminal and persist its per-Region object layer alongside resources.
- [ ] Initialize authoritative Headquarters/Terminal entities and player identity/spawn lifecycle from the published object layer; generated placements remain immutable configuration, not live gameplay state.

**Existing Stage 5 implementation progress:**
- [x] Add the published-terrain Region Runtime handoff and opt-in `app/main.py` lifespan wiring: verify the published snapshot, expose immutable `world.terrain` per Region, and map the initial 16×16 Regions to singleton Chunks. [ ] Apply migration 0015/provision the runtime SELECT grants and publish the initial World before enabling `KNOWCRAFT_PUBLISHED_WORLD_VERSION`.
- [x] Add the versioned Headquarters/Terminal object layer, including legacy collision/occlusion grids, spawn points, and Terminal interaction point.
- [ ] Add authoritative player identity/spawn lifecycle and live building/entity initialization; the object-layer handoff remains configuration-only and does not create a playable world.
- [x] Implement the initial PostgreSQL authoritative schema, commit adapter, receipt repository, event journal reader, and outbox delivery lease adapter. Recovery execution, assignment repository integration, and checkpoint persistence/reconciliation remain open.
- [x] Add a transactional PostgreSQL outbox for committed domain events and delivery leases. [x] Integrate a bounded relay worker with ServerMultiRegionRuntime start/stop and diagnostics. [x] Add a restricted PostgreSQL Inbox keyed by (consumer_id, event_id), with consumer handler writes and processed marker in one transaction. [x] Register the first domain consumer factory for Headquarters bot assignment terminal reports; migration 0014 adds its append-only report projection with consumer-only SELECT/INSERT. [ ] Inject the publisher from application lifespan and emit the matching assignment terminal events from the authoritative bot workflow. [ ] Provision migration 0014 and the consumer login; define Inbox retention/dead-letter policy. A remote broker transport remains deferred until a remote consumer boundary is required.
- Connect recovery planning to Region startup before allowing `RUNNING`.
- Preserve single-writer authority when Workers compute results.
- Define operation execution profiles: allowed fidelity levels, completion conditions, interruption/cancellation semantics, progress durability, and promotion triggers. Begin with mining, production, movement, and player-involved combat.
- Keep client presentation states (for example, `MINING`) as projections of authoritative operation state; never treat animation completion as a gameplay result.
- Preserve logical world time when systems reduce evaluation frequency or use due-event execution; define bounded catch-up for elapsed time and due transitions.
- Benchmark resource `deepcopy` cost under representative workloads before optimizing it; retain isolation semantics unless a measured, safe replacement is designed.

**Completion evidence:** Stage 5 begins with a documented World/Chunk/Region/Entity/World State model grounded in the existing client gameplay and runtime contracts. Initial PostgreSQL authoritative state/receipt/event/outbox commits, receipt lifecycle storage, outbox delivery leases, a host-owned relay worker, transactional Inbox deduplication, and recovery read adapters exist in source. The relay worker is optional and starts only when an application injects a publisher; it stops after Region threads have drained and exposes bounded dispatch counters/errors. The first Headquarters assignment-report consumer validates versioned terminal events and atomically inserts an append-only report projection with its Inbox processed marker; a conflicting second terminal report is recorded in a separate append-only conflict ledger without overwriting the first report. Its publisher factory is available for ServerMultiRegionRuntime injection. Application lifespan injection, authoritative bot event emission, assignment registry/repository, recovery executor, migration/consumer-login provisioning, Inbox retention, and dead-letter policy remain open; a remote broker transport is deferred. The audited operator decision path exists in source but is not deployed or exercised; Region readiness must not be treated as proof of complete recovery.

### Stage 6 — Distributed authority and multi-server operation

**L1 guarantees:** stale Owners cannot commit; stale Coordinators cannot issue valid assignments. Safe operation across failures and partitions.  
**L2 owners:** control plane, membership, placement, messaging, recovery.  
**L3 modules:** local directory `control_plane.py`; distributed adapter/protocol source already exists in `etcd_control_plane.py`, `ownership_protocol.py`, and `coordinator_capability.py`. PostgreSQL enforcement is in `postgres_authoritative_commit.py`. These source implementations are not a deployed or independently validated multi-server service.

Tasks:
1. [x] Implement the etcd v3 Control Plane adapter contract for lease-backed Region grants and revision-checked ownership changes. **Open:** provision and validate the production etcd cluster, membership/security configuration, quorum behavior, and operational recovery before multi-server use.
2. [x] Define Coordinator grant identity/epochs and versioned Ed25519 attestation primitives; PostgreSQL verifies remote Coordinator signatures against its pinned public-key registry. **Open:** authenticated remote Coordinator-to-Owner exchange, independent authorization workflow, and key provisioning/rotation.
3. [x] Implement PostgreSQL commit-time Owner/Coordinator fencing and serialize commits with fence installation. **Open:** deployed Gate A verification is tracked in Stage 2A; stale Coordinator rejection at assignment boundaries still needs the assignment service.
4. Define Worker assignment leases/epochs and result validation.
5. [x] Implement the Region ownership acquire -> DB fence -> activate, renew, and revoke-before-release protocol in source. **Open:** production integration and failure-case verification; Region split/merge and entity migration remain separate future protocols.
6. Add inter-server bounded messaging with stable IDs, ordering, deduplication, and durable delivery for critical messages.
7. Add hybrid placement/balancing with hysteresis and capacity reserve.
8. Define multidimensional server capacity reports and workload cost estimates for player-facing, critical world, bot, and background/infrastructure work.
9. Implement local receiver-side capacity admission with protected reserve; the placement planner may propose but cannot force an over-capacity assignment.
10. Define capacity states (NORMAL/CONSTRAINED/SATURATED/CRITICAL), sustained observation windows, hysteresis, and explicit overload degradation; tune numeric thresholds only from measured workloads.
11. Distribute bounded tasks and subsystem work independently of Region ownership; transfer Region ownership only through its separate fenced handoff protocol.
12. Protect player responsiveness without starving critical commits or violating per-source fairness; guarantee bounded service for lower-priority work where required.

**Completion evidence:** partitioned or recovered stale processes cannot commit; ownership changes are auditable and preserve critical outcomes.

## 6. How to update this roadmap

For every new task:
1. State the L1 guarantee it protects.
2. Name the L2 subsystem responsible.
3. Identify the L3 module(s) that own the change.
4. Point to the L4 class/function and its invariant.
5. Write an L5 TODO with an observable completion condition.
6. Respect the stage gates above; do not implement a later stage just because its TODO is visible.

When a task is completed, update its checkbox and the module's `NEXT` line in the same logical change. If a task is deferred, record why and what it depends on. Avoid copying the full roadmap into source comments.

## 7. Current active target

**Active target: deploy and independently verify Stage 2A Gate A — the trusted PostgreSQL commit boundary.**
The authoritative transaction adapter commits Region state, command result/receipt, domain events, and outbox rows together. Fence installation and commit serialize on the same PostgreSQL row. Migration 0008_database_proof_checks.py adds exact Control Plane grant metadata and pgcrypto; commit/revoke predicates compute Owner and Coordinator proof digests inside PostgreSQL and compare them to the installed fence.

This is a hardening increment, not a completed trusted boundary. Migration 0010 routes authoritative writes through typed SECURITY DEFINER procedures, revokes direct DML/TRIGGER privileges from dedicated runtime/fencer roles, and separates ordinary commits from fence installation credentials. Migration 0011 adds pgsodium-backed Ed25519 verification inside PostgreSQL and verified SECURITY DEFINER entry points; the single-process self-Coordinator mode remains unsigned. These controls are implemented in source, but migrations 0009–0011 have not been applied or independently verified in a deployed database. Stage 2A task 8 and Gate A remain OPEN. Next: provision pgsodium, separate database logins and Coordinator public keys; apply migrations 0009–0014; provision the dedicated event-consumer role/login; then independently verify effective privileges and Gateway credential isolation. Do not mark Gate A complete from source changes alone.

Stage 2 receipt-backed commit, internal Region-scoped status lookup, audited operator-only ambiguous-receipt decisions, and fail-closed Outbox-only callback policy admission are implemented in source. Authenticated external status API, deployment of migrations 0012–0014, source/dependency review of future callbacks, actual operator reconciliation, consumer login provisioning, application lifespan injection, and authoritative bot assignment event emission remain open. The Outbox relay lifecycle worker, transactional Inbox adapter, local PostgresInboxPublisher, and first Headquarters assignment-report consumer are implemented in source; the report projection migration and consumer credentials are not deployed; remote transport remains deferred. Stage 3 DRR and subscriber isolation items 1–2 are complete; system failure policy remains open. PostgreSQL HA failover (Gate B) remains deferred until multi-node deployment.

Stage 1's local admission and ownership-epoch gates are implemented. The accepted initial deployment uses one Linux server with PostgreSQL; the local Control Plane remains a placement scaffold. The etcd-backed consensus adapter, Region ownership protocol, and Coordinator attestation primitives are present as source for the later distributed deployment path, but are not deployed or independently validated as a multi-server service. The next work is deployment provisioning and independent verification of Gate A, followed by the remaining Gate C (commit/fence serialization and read consistency) and Gate D (multi-unit transaction semantics) evidence. Gate B (HA promotion, replica durability, DCS quorum, and former-primary fencing) is explicitly deferred until multi-node PostgreSQL deployment; Patroni + etcd is the preferred candidate, not an approved or deployed stack. Stage 2 command identity, durable receipt integration, and the atomic state/receipt/event/outbox commit are implemented; authenticated external status API, migration 0012 deployment, actual operator decisions, and domain-handler boundary review remain open. Later stages remain planned, not implicitly implemented by TODO comments.

## Identity MVP (source implementation)

See [Identity and Accounts](identity-and-accounts.md) and [Identity PostgreSQL setup](identity-postgres-setup.md). Nickname/password accounts, one-to-one stable player identity, optional verified email recovery, hashed revocable sessions, and a dedicated PostgreSQL role are implemented in source. Migration 0017, database role provisioning, SMTP configuration, authenticated Gateway integration, and live player/world spawn remain open. Source presence does not complete the authenticated external Network Gateway boundary.


## Headquarters spawn and player actor bootstrap — current slice

- [x] Versioned `starting_base` object layer for Headquarters + Terminal is selected by the initial World profile and persisted with the published Region layers.
- [x] Pure published-snapshot resolver validates Headquarters spawn metadata against the collision grid, Region layout, terrain walkability, resource occupancy, and a caller-supplied occupied-cell projection; it prefers the catalogue's initial spawn.
- [x] Client building collision checks compare blocked cells rather than rejecting intentional overlap of rectangular visual footprints.
- [x] Persist the initial gameplay player→actor mapping in the Headquarters Region resource; keep account/player and actor identities distinct.
- [ ] Reserve/release spawn occupancy atomically with actor bootstrap and Region-owned state. The pure resolver is not a reservation mechanism.
- [ ] Initialize the actor in the owning Region, resolve ownership epoch server-side, and route authenticated commands through `ServerMultiRegionRuntime`.
- [ ] Add domain command handlers and replication before accepting gameplay messages on the authenticated WebSocket.

No tests, migrations, CI, or runtime services were executed for this source slice.


## Player actor bootstrap — first Region slice

- [x] Install a Region-owned `game.actors` resource in every published Region; register the internal `player.spawn` handler only in the Headquarters Region so destination Regions have a durable actor collection before transfer.
- [x] Resolve all safe Headquarters footprint spawn slots from the verified published snapshot, using authored points first and deterministic collision-aware fallbacks; actor insertion rejects duplicate player identity and occupied slots.
- [x] Commit actor resource, command receipt, and `player.actor.spawned` event through the existing Region Scheduler/PostgreSQL state+receipt+Outbox transaction.
- [x] Add trusted host API that accepts authenticated `player_id` only and derives stable server-side actor, source, and command identities.
- [x] Wire Gateway's verified session player_id to the host API; wait for the durable actor commit before announcing `player.actor.ready`.
- [ ] Add authoritative world-wide actor lookup and Region-transfer/movement lifecycle before actors can leave the initial Region.
- [ ] Add client snapshot/event replication and a policy for more than two simultaneous Headquarters spawn occupants.

The actor bootstrap module is source-integrated through World Creation's Region module definitions. No runtime, tests, CI, migrations, or deployment were executed.


## Region actor transfer — persistent foundation

Architecture contract: [Region Actor Transfer Protocol](region-actor-transfer-protocol.md).

Implemented in source:
- [x] Migration `0018_actor_region_transfer` defines the world-wide player actor directory and durable transfer journal, including retry identity, per-Region expected/committed versions, one-active-transfer-per-actor uniqueness, and command identity.
- [x] SQLAlchemy models mirror the directory and journal schema.
- [x] Trusted committer/runtime lookup resolves authenticated `player_id` to its current Region; Gateway bootstrap and direction-only ingress no longer assume the actor remains in the initial Headquarters Region (remote Region routing is still unavailable).
- [x] `PlayerActorModule` v3 installs `game.actors` in every published Region; only Headquarters registers `player.spawn`.
- [x] Migration `0019_actor_directory_sync` maintains the world-wide directory from every committed `game.actors` Region-state write in the same PostgreSQL transaction; duplicate identity and ordinary cross-Region changes fail closed. Actor removal is accepted only with an exact prepared transfer journal row; ordinary resource removal cannot silently release directory ownership.
- [x] Runtime and fencer roles receive SELECT only; direct table writes remain revoked. The trigger is SECURITY DEFINER and owned by the authoritative table owner. No transfer mutation entry point is exposed yet.

Still required before enabling boundary movement:
- [x] Add migration `0020_atomic_actor_region_transfer` with one SECURITY DEFINER transfer entry point: deterministic dual-fence locking, both Owner proofs, both Coordinator attestations/leases, source receipt, both Region states, directory, journal, events, and Outbox are handled in one transaction. Destination movement is derived from direction and validated against the pinned published terrain/resource/object layers.
- [x] Add `PostgresAuthoritativeCommitter.commit_actor_region_transfer`, deterministic transfer identity, exact committed-position replay, and typed commit result.
- [x] Add migration `0021_player_actor_resource_bootstrap` to backfill the actor resource in all player-enabled published Regions before module v3 restores them.
- [x] Integrate co-located source/destination Scheduler admission closure, queue drain, suspension, atomic commit, and owner-thread publication of both committed snapshots. Unresolved commit outcomes fail both local Regions closed.
- [x] Resolve current actor Region from the DB directory and reduce committed transfer-out/in events in the client; Gateway movement remains direction-only.
- [ ] Add cross-server routing to current Region owners and authenticated internal RPC.
- [x] Recover a process interrupted after transfer commit through normal ownership reacquisition and authoritative Region snapshot restore; live in-process repair after publication failure remains fail-closed.
- [ ] Perform a static failure-window/concurrency audit before requesting permission for migrations, tests, or runtime verification.

Migrations `0018`–`0021` are source-only and have not been applied. Cross-Region movement is not deployment-ready. No tests, CI, migrations, deployment, or runtime were run.
