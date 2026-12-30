# Server Runtime Scaffold — Static Audit

> Implementation navigation: [Hierarchical implementation roadmap](server-runtime-implementation-roadmap.md). The roadmap maps each finding to L1 architecture, L2 subsystem, L3 module, and ordered L4/L5 work stages.

**Branch:** `feature/assistant-tts-improvements`  
**Review:** updated after Stage 1 local command-admission implementation.  
**Scope:** `app/game_runtime/`, current architecture documents, and startup registration.  
**Method:** source inspection only. No tests, CI, workflows, or runtime were executed.

## 1. Executive summary

The repository contains a useful architectural skeleton: a per-Region Scheduler, bounded per-source command queues with DRR, system dependency ordering, capability-scoped in-memory resources, a chunk-to-Region directory, local durable placement snapshots, and explicit gameplay-persistence/lifecycle contracts.

It is not yet a complete server-authoritative multiplayer runtime. Stage 1 now closes the local command-admission gaps, but the remaining work is still concentrated at enforcement and integration boundaries:

- full lifecycle orchestration, recovery, and generation-aware supervision are not implemented;
- network sender identity is not established by a server gateway;
- queued commands are neither deduplicated nor immutable;
- command-handler mutation has no defined rollback/atomicity boundary;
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

### P1 — Command envelopes are only shallowly immutable

**Where:** `contracts.py:CommandEnvelope`.

The dataclass is frozen, but `payload` is a mutable dictionary and can contain mutable nested values. A producer can change the payload after submission but before execution.

**Risk:** the command that executes may differ from the command that was admitted or audited.

**TODO:** normalize/copy payloads at ingress and define a versioned, bounded, serialization-safe payload format. Consider immutable mappings or canonical serialized bytes.

### P1 — Command IDs are validated but not deduplicated

**Where:** `contracts.py:CommandEnvelope.validate`, `scheduler.py:submit_command`.

A non-empty `command_id` is required, but the in-memory queue does not reject a repeated ID or compare duplicate payloads. The bounded `command_results` deque is diagnostics only; it is not an idempotency store.

**Risk:** retries can execute a state-changing command more than once.

**TODO:** define the uniqueness scope (at minimum world + command ID and trusted source identity), conflict behavior for same ID/different payload, and later connect it to CommandReceiptRepository. Do not implement durable receipts at this scaffold stage.

### P1 — Handler failure does not imply rollback

**Where:** `scheduler.py:ServerSimulationScheduler._process_commands`.

The handler runs on the authoritative Scheduler thread. If it mutates state and then raises, the exception is recorded as FAILED, but the Scheduler does not roll back mutations already made.

**Risk:** a failed command may leave partially applied world state.

**TODO:** define a command mutation boundary before adding domain handlers: validate first, compute changes, then commit atomically (or use an explicit compensating policy). The Scheduler thread alone is not a transaction.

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

Event payloads are mutable and have no event ID or sequence. Gameplay records use free-form status strings; assignment ownership/Region scope, event ordering, checkpoint compatibility, and idempotency semantics are not yet fully specified.

**TODO:** settle these meanings before creating ORM tables or delivery workers. Keep the current Protocol-only layer as contracts, not as a promise that recovery is implemented.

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
