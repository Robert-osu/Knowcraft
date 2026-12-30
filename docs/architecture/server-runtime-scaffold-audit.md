# Server Runtime Scaffold — Static Audit

> Implementation navigation: [Hierarchical implementation roadmap](server-runtime-implementation-roadmap.md). The roadmap maps each finding to L1 architecture, L2 subsystem, L3 module, and ordered L4/L5 work stages.

**Branch:** `feature/assistant-tts-improvements`  
**Review:** updated after the Stage 2 command-envelope, in-memory transaction-boundary, and atomic receipt-contract work; source inspection only.  
**Scope:** `app/game_runtime/`, current architecture documents, and startup registration.  
**Method:** source inspection only. No tests, CI, workflows, or runtime were executed.

## 1. Executive summary

The repository contains a useful architectural skeleton: a per-Region Scheduler, bounded per-source command queues with DRR, system dependency ordering, capability-scoped in-memory resources, a chunk-to-Region directory, local durable placement snapshots, and explicit gameplay-persistence/lifecycle contracts.

It is not yet a complete server-authoritative multiplayer runtime. Stage 1 now closes the local command-admission gaps, but the remaining work is still concentrated at enforcement and integration boundaries:

- full lifecycle orchestration, recovery, and generation-aware supervision are not implemented;
- network sender identity is not established by a server gateway;
- command IDs are not yet receipt-deduplicated, so retries can still repeat a critical outcome;
- the in-memory transaction covers declared resource writes and staged events, but not captured mutable state, external effects, durable commit, or commit-time Owner fencing;
- Region startup/failure supervision is not yet lifecycle-aware;
- gameplay persistence contracts have no provider or recovery executor;
- the server runtime is not yet connected to the FastAPI application lifecycle or browser gameplay.

**Overall assessment:** good architecture scaffold, but do not treat it as production multiplayer authority yet.

## 2. Findings

### RESOLVED IN STAGE 1 — Local command admission is gated

**Where:** `region_runtime.py:ServerMultiRegionRuntime.submit_command`, `_run_region`, `stop`; `scheduler.py:bind_command_admission`, `submit_command`.

The Region host now opens admission only after the first Scheduler tick completes successfully. It closes admission before shutdown, and failed/stopped/not-ready Regions reject commands. A hosted Scheduler is bound to a private host token, so callers using the exposed Scheduler object cannot enqueue commands directly.

**Remaining boundary:** this is a local readiness/admission gate, not the full `RegionLifecycleController`. Recovery, generation transitions, drain/checkpoint orchestration, and distributed fencing remain future work.

### RESOLVED IN STAGE 1 — Local ingress requires an explicit ownership epoch

**Where:** `region_runtime.py:ServerMultiRegionRuntime.submit_command`, `submit_command_at`.

Both ingress methods now require an explicit integer `ownership_epoch`; missing, boolean, or stale values are rejected. The current owner server ID is checked against the local Control Plane placement before queue admission.

**Remaining boundary:** this is a local metadata comparison, not distributed fencing. It does not validate Coordinator epoch, lease ownership, or authority at commit time. A Network Gateway must attach the server-validated epoch; callers must not derive it from client data.

### RESOLVED — Command envelopes are detached and immutable

**Where:** `contracts.py:CommandEnvelope.__post_init__`, `_normalize_json`, `_freeze_json`.

The envelope validates JSON-compatible payload data, rejects unsupported/non-finite values and excessive nesting, detaches nested values, freezes mappings/sequences, and computes a canonical SHA-256 payload digest. The semantic fingerprint includes command meaning independently of transport identity.

**Boundary:** immutability prevents post-construction payload mutation; it does not deduplicate command IDs or persist receipts.

### P1 — Receipt contract is defined but not integrated with authoritative commit

**Where:** `contracts.py:CommandIdentity`, `CommandEnvelope.fingerprint`, `COMMAND_STATUS_TRANSITIONS`; `gameplay_persistence.py:CommandReceipt`, `CommandReceiptRepository`; `scheduler.py:submit_command`, `_process_commands`.

The receipt contract now defines the composite identity `(world_id, trusted source_id, command_id)`, a semantic fingerprint, atomic insert-if-absent claim, and compare-and-set status transitions. The Scheduler still does not consult a receipt repository; its bounded `CommandResult` history is process-local diagnostics only.

**Critical integration constraint:** the authoritative ResourceRegistry is in-memory. A separately durable receipt cannot atomically commit the world-state mutation. Writing `COMPLETED` before state commit risks losing an accepted outcome; writing it after state commit leaves a crash window in which the outcome may be repeated. A persisted `EXECUTING` receipt after restart is ambiguous and must be reconciled, not blindly replayed.

**TODO:** introduce receipt-backed execution only when authoritative state, outcome/events, receipt completion, and current Owner fencing share one durable commit boundary. Keep `source_id` assigned by trusted server ingress. Until then, do not claim exactly-once or crash-safe command completion.

### RESOLVED WITH EXPLICIT LIMITS — Declared command writes have an in-memory transaction boundary

**Where:** `scheduler.py:ServerSimulationScheduler._process_commands`; `resources.py:CommandResourceTransaction`.

Command handlers receive declared resource capabilities. Resource replacements and emitted command events are staged and published together only after successful handler completion; handler failure discards the staged transaction.

**Boundary:** this is not a general rollback mechanism. Mutations through captured references and external side effects are outside the transaction and forbidden by the handler contract. It is not durable commit, receipt-backed completion, or commit-time Owner fencing. Domain handlers still need review against this boundary before critical gameplay work is connected.

### P2 — Region startup is not supervised by the lifecycle contract

**Where:** `region_runtime.py:ServerMultiRegionRuntime.start`, `_run_region`.

The host still starts one thread per local Region directly and does not use the formal `RegionLifecycleController`. It now performs one initial Scheduler tick before opening local command admission, and reports local starting/running/stopped/failed status. It still does not perform ownership recovery, generation-aware READY -> RUNNING transitions, checkpoint drain, or supervised restart. If thread creation fails partway through, the instance is not reusable; startup is explicitly one-shot.

**Risk:** host startup success is not equivalent to Region readiness; partial startup is difficult to reason about.

**TODO:** add a per-Region lifecycle coordinator and supervisor. Track startup outcome for each Region separately. Define retry as a new lifecycle generation, not reuse of an arbitrary half-started scheduler.

### P2 — DRR cost configuration can make commands permanently ineligible

**Where:** `scheduler.py:ServerSimulationScheduler.__init__`, `_process_commands`.

The configuration validates that limits are positive, but does not require `max_command_cost <= max_command_cost_per_tick`. If a handler returns a cost above the per-tick budget but below `max_command_cost`, the command is never selected for execution and is not rejected.

**Risk:** a source queue can remain blocked behind a command that can never fit into any tick.

**TODO:** validate compatible limits at construction or explicitly reject a command whose cost exceeds the per-tick budget.

### P2 — Event subscriber failures can fail the whole Region tick

**Where:** `scheduler.py:ServerSimulationScheduler.step`.

Event handlers are called inline without per-subscriber isolation. An exception escapes the tick and terminates the Region loop through the host's outer exception handler. System update exceptions similarly stop the Region loop.

**Risk:** a non-critical observer can stop authoritative simulation.

**TODO:** classify subscribers/systems by criticality and define isolation policy. Critical state-transition failures may fail the Region; telemetry/notification consumers should not.

### P2 — Two runtime hosts overlap

**Where:** `runtime.py:ServerWorldRuntime`, `region_runtime.py:ServerMultiRegionRuntime`.

The former owns one world Scheduler thread; the latter owns multiple Region Scheduler threads. Both expose lifecycle and activity/shutdown responsibilities.

**Risk:** future wiring may accidentally instantiate both, creating competing lifecycle owners or unclear authority.

**TODO:** declare `ServerMultiRegionRuntime` as the target host. Keep `ServerWorldRuntime` clearly marked as legacy/single-Scheduler foundation, then decide when to deprecate it. Do not silently remove it while existing imports may depend on it.

### P2 — Activity listeners are not isolated or synchronized

**Where:** `activity.py:ServerWorldActivityManager`.

Mode and listener collections are mutated without an internal lock. Listener callbacks execute inline; an exception interrupts notification of later listeners.

**Risk:** concurrent control requests may race, and one listener can prevent others from receiving a mode change.

**TODO:** decide whether activity policy is scheduler-thread-owned or thread-safe. If cross-thread calls remain supported, protect state and isolate callback failures.

### P2 — Event and gameplay record contracts still need semantic decisions

**Where:** `scheduler.py:SimulationEvent`, `gameplay_persistence.py`.

The Scheduler's in-memory `SimulationEvent` is a transient dispatch object: its payload is not detached/frozen and it has no durable event identity or sequence. Separately, `DomainEventRecord` already declares `event_id` and `aggregate_version`, but the complete per-ownership-unit ordering and consumer deduplication contract is not yet enforced. Assignment status remains free-form, and assignment ownership/Region scope plus checkpoint compatibility still need decisions.

**TODO:** distinguish transient notifications from durable domain events; finalize ordering, immutability, deduplication, assignment transitions, and checkpoint semantics before creating ORM tables or delivery workers. The Protocol-only layer remains contracts, not an implemented recovery system.

### P2 — Control Plane persistence is local metadata durability only

**Where:** `persistence.py:SQLAlchemyWorldControlPlaneRepository`, `control_plane.py:WorldControlPlane`.

Optimistic revision checks protect the local snapshot against stale writers sharing the same database. They do not provide membership, leader election, quorum, lease expiry, or fencing across isolated servers.

**Risk:** it would be unsafe to interpret `validate_ownership()` as proof of exclusive distributed authority.

**TODO:** choose a fault-tolerant authority/metadata mechanism only when implementing multi-server ownership. Keep the current SQLite adapter as a local scaffold.

### P2 — Scheduler tick and world host are not application-wired

**Where:** `app/game_runtime/`, application startup.

The current Region runtime is not started through the FastAPI lifespan with a defined world/Region configuration. Browser-side bot coordination and world mutations are not connected to these server contracts.

**TODO:** first define configuration and application lifecycle ownership; then wire one authoritative host. Do not connect the browser's current BotManager directly to server internals.

## 3. What is already structurally sound

- **Single-writer execution:** commands and system updates execute on the Scheduler owner thread.
- **Bounded ingress:** global and per-source command queue limits prevent unbounded command growth.
- **Fairness foundation:** per-source DRR avoids one busy source monopolizing the entire command phase. Global fairness across multiple Regions still needs a higher-level quota/dispatcher.
- **Explicit system dependencies:** initialization and update order are calculated from dependency graphs; cycles and missing references are rejected.
- **Resource ownership:** each registered resource has one declared writer, and systems receive scoped capabilities rather than direct registry access.
- **Region mapping:** each chunk maps to at most one Region; Region chunk sets are validated as four-way connected.
- **Metadata concurrency:** local Control Plane snapshots use optimistic revision checks.
- **Recovery boundaries:** gameplay records and planner interfaces are separated from the Region lifecycle; no premature concrete recovery engine remains.

## 4. Comparison with established systems

| Reference | Mature mechanism | Knowcraft adaptation |
|---|---|---|
| Microsoft Orleans | Ordered lifecycle stages; persistent state is restored as part of activation before normal request handling | Keep explicit Region readiness barriers; do not copy virtual-actor activation semantics |
| Akka Cluster Sharding / Persistence | Explicit shard handoff, ownership relocation, event replay and snapshots as distinct mechanisms | Add an explicit Region handoff protocol later; keep event journal and checkpoints as separate contracts |
| BigWorld | Spatial Cell ownership, real/ghost entities, Base-backed recovery paths | Keep spatial ownership as the model; add ghost replication and entity migration only when their contracts are needed |
| Nakama | Authoritative simulation loop can continue independently of connected players | Preserve continuous world simulation; a persistent Region is not identical to a match instance |

References:
- Orleans lifecycle: https://dotnet.github.io/orleans/docs/host/silo-lifecycle/
- Orleans grain lifecycle: https://dotnet.github.io/orleans/docs/grains/grain-lifecycle/
- Akka Cluster Sharding: https://doc.akka.io/libraries/akka-core/current/typed/cluster-sharding-concepts.html
- Akka Persistence: https://doc.akka.io/libraries/akka-core/current/typed/persistence.html
- BigWorld server programming guide: https://howarduong.github.io/github.io/doc/html/server_programming_guide/ch16.html
- Nakama authoritative matches: https://heroiclabs.com/docs/nakama/concepts/multiplayer/authoritative/

## 5. Recommended order of future work

1. [x] **Close local command admission:** readiness gate, explicit ownership epoch, one validation path, and protection against direct hosted-Scheduler ingress.
2. **Current stage — define command semantics:** immutable payload, duplicate command ID policy, handler mutation/commit boundary.
3. **Complete Region lifecycle orchestration:** ownership validation -> recovery plan -> system initialization -> READY -> RUNNING; independent failure supervision per Region.
4. **Define event failure policy and DRR cost invariants.**
5. **Define authenticated Network Gateway and application hosting:** trusted source identity, FastAPI lifespan, world/Region configuration, clean shutdown.
6. **Only then connect domain systems and gameplay persistence providers.**
7. **Later:** multi-server leases/consensus, fencing, ownership transfer, replication, and remote Workers.

This order closes correctness gaps before adding more distributed infrastructure. Local rejection currently returns `False`; structured rejection reasons are a diagnostics/API improvement, not a claim of the current implementation.

## 6. Scope intentionally not implemented

This audit does not add ORM tables for gameplay recovery, outbox/inbox delivery, distributed consensus, remote workers, entity migration, browser integration, or a production network gateway. The current stage remains an architecture scaffold.
