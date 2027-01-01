# Knowcraft Server Runtime — System Lifecycle and Registry

Status: **Stage 2 decision baseline**
Scope: lifecycle, registration, dependency validation, scheduling and failure boundaries for systems within independently scheduled Regions of one continuous persistent world.

This document defines the system lifecycle contract. It does not claim that the current scheduler scaffold enforces the contract.

## 1. Reference mechanisms and adaptation

The model draws on two established approaches:

- Bevy separates application/plugin configuration from runtime schedules, provides one-time startup work, readiness hooks for asynchronous setup, and explicit ordering/dependency configuration between systems. See https://docs.rs/bevy/latest/bevy/app/trait.Plugin.html and https://github.com/bevyengine/bevy/blob/main/examples/ecs/ecs_guide.rs
- Nakama exposes explicit authoritative match lifecycle callbacks, including initialization, recurring loop execution, and termination. See https://heroiclabs.com/docs/nakama/concepts/multiplayer/authoritative/ and https://heroiclabs.com/docs/nakama/server-framework/lua-runtime/function-reference/match-handler/

Knowcraft adopts explicit registration, initialization/readiness, scheduled execution, and orderly shutdown. It does not adopt Bevy's default parallel system execution: the current Knowcraft invariant is one scheduler-owned authoritative mutation context.

## 2. System lifecycle

A registered system follows this state machine:

    REGISTERED
        |
        v
    INITIALIZING
        |
        v
    READY
        |
        v
    RUNNING
        |
        v
    STOPPING
        |
        v
    STOPPED

Any lifecycle callback may transition to FAILED.
FAILED systems are not silently restarted or skipped.

### REGISTERED

- The registry has accepted the system descriptor and unique system identifier.
- No world mutation or recurring update is allowed.
- Registration is only allowed during runtime configuration, before the registry is sealed.

### INITIALIZING

- The scheduler/runtime invokes one-time initialization in dependency order.
- Required services and read/write state interfaces are supplied explicitly.
- Initialization may allocate local resources and restore system-local derived state.
- It must not start an independent loop, timer, or worker that mutates authoritative world state.
- It must not publish domain events claiming gameplay transitions.

### READY

- The system has completed initialization and declared itself ready.
- A system that depends on it may initialize only after the dependency is ready.
- The world runtime cannot enter RUNNING until all required systems are READY.

### RUNNING

- The scheduler invokes the system only in its assigned tick phase and when its cadence is due.
- A system does not own a thread and does not advance its own clock.
- Every invocation receives an immutable tick context containing at least tick id, simulation time, fixed simulation delta, and the system's allowed interfaces.
- System execution is bounded and non-blocking. Long-running work is represented as resumable task state advanced over multiple invocations.
- A system may keep private transient state, but authoritative gameplay state must be changed only inside its scheduler invocation and through its declared write boundary.

### STOPPING

- The scheduler stops scheduling new invocations for the system.
- Work already admitted to the system is either completed within a bounded shutdown budget or returned to a durable/resumable state according to its domain contract.
- The system releases external resources it owns.
- Shutdown hooks may not mutate world state outside the scheduler boundary. Any final authoritative transition must be submitted before the mutation boundary closes.

### STOPPED

- The system has released owned resources and cannot be scheduled again in this runtime instance.
- Restart requires a new runtime lifecycle, recovery, and initialization sequence.

### FAILED

- Failure records system id, lifecycle phase, tick id (when applicable), error category, and diagnostic context.
- A failed required system prevents the world from entering RUNNING or causes authoritative progression to be gated if failure occurs at runtime.
- The initial safe policy is fail-closed for authoritative simulation: do not silently skip a failed system and continue with potentially inconsistent state.
- Recovery is performed by the runtime supervisor through a controlled stop/recover/reinitialize path, not by an unbounded in-place retry loop.
- Optional/non-authoritative services may have a separately declared degraded mode, but they cannot be allowed to mutate authoritative state.

## 3. Registry and immutable configuration

The registry has two distinct periods:

1. **Configuration period** — systems may be registered, descriptors collected, and dependencies resolved.
2. **Sealed period** — registry is immutable; the runtime may initialize and execute the resolved system plan.

The registry is sealed before initialization begins. Runtime registration/removal is out of scope for the initial architecture. If hot replacement is needed later, it must be a scheduler-controlled maintenance operation at a tick boundary with explicit state handoff; it must never leave two active writers for one responsibility.

Duplicate system identifiers, duplicate ownership of a unique responsibility, missing required dependencies, invalid cadence, and dependency cycles are startup errors.

A system descriptor should declare:

- stable system_id and implementation/version identifier;
- required dependencies;
- ordering constraints (before / after) where data dependencies alone do not express execution order;
- execution phase;
- cadence;
- whether it is required for authoritative readiness;
- owned resources/state boundary;
- lifecycle callback implementation.

## 4. Dependency model and execution order

Dependencies have two meanings and must not be conflated:

- **Availability dependency:** system B requires a service or capability provided by system A. A must initialize and become READY before B initializes.
- **Execution-order dependency:** system B must run after A in a particular tick phase. This creates an ordering edge in the schedule.

The registry validates both graphs. Cycles are rejected with a diagnostic path identifying the cycle.

Within a phase, the scheduler computes a stable topological order. When multiple systems are simultaneously eligible and have no ordering relation, a stable explicit priority and then system_id provide deterministic tie-breaking. Registration order and dictionary iteration order are never gameplay semantics.

A dependency does not grant a system permission to call another system's mutation methods. It establishes availability/order only. Cross-system requests still use commands or scheduler-owned work records; facts use events; information uses bounded read-only interfaces.

For the initial implementation all systems execute sequentially in the scheduler thread. Parallel execution is not part of this contract. If later introduced for read-only or isolated computation, results must return as commands/results and only the scheduler may commit authoritative mutations.

## 5. Execution phase and cadence

Each system belongs to exactly one scheduler phase, unless a future design explicitly introduces a multi-phase system contract. This keeps ownership and ordering understandable.

Cadence is declared in simulation ticks or as a multiple of the fixed simulation interval, not by an independent wall-clock timer. Examples:

- every tick: actor movement and collision resolution;
- every N ticks: low-frequency environment or maintenance work;
- event-driven: no recurring update, but invoked by the event dispatcher in its designated phase.

Event-driven handlers are still scheduler-owned and must obey the same bounded execution and failure rules.

A lower-frequency system does not cause the world clock to slow down. It runs on its due tick. Missed ticks and catch-up behavior are governed by the scheduler's global pacing policy, not by a system's private timer.

The cadence must be bounded and validated at registration. A system cannot choose an arbitrary cadence dynamically during its update. Any reconfiguration is queued as a control-plane change and applied at a tick boundary.

## 6. State and resource ownership

Each system declares the authoritative state it owns and the read-only interfaces it consumes. System ownership is a resource-level mutation capability inside the Scheduler, not distributed Owner authority. Only the current Owner may commit through the fenced authority boundary; a system cannot acquire that authority by owning a resource. The initial registry should reject overlapping exclusive ownership of the same state responsibility.

- The owner system performs the authoritative mutation.
- Other systems read through a narrow query/interface or consume published observations/events.
- A system must not reach into another system's mutable internal structures.
- Shared state requiring coordinated mutation is owned by one domain boundary or changed through a command handled by that owner.
- Derived caches are rebuildable and are not treated as authoritative state.

This ownership declaration is initially an architectural/runtime validation aid, not a complete static type system. The implementation must make access boundaries explicit enough to audit.

## 7. Startup sequence

1. Runtime host creates the world runtime and services.
2. RegionModuleHost resolves and registers the configured gameplay modules for each Region.
3. Region modules register system descriptors, resources, and command handlers through the Region Scheduler.
4. Registry validates unique ids, ownership, dependencies, phases, cadence, and required capabilities.
4. Registry seals and produces the immutable execution plan.
5. Systems initialize in availability-dependency order.
6. Each system reports READY; required readiness gates world startup.
7. Runtime completes recovery and reconciliation required before simulation.
8. Runtime transitions to READY and then RUNNING; the scheduler begins ticks.

No system's recurring update may run before all required systems are READY and world recovery has completed.

## 8. Shutdown sequence

1. Runtime stops accepting new external commands and enters DRAINING.
2. Scheduler reaches a tick boundary and stops admitting new work.
3. Queued/in-flight commands are completed or explicitly rejected according to the command drain policy.
4. Systems receive STOPPING in reverse dependency order so dependents stop before providers.
5. Bounded system cleanup completes; required checkpoint/durable work is coordinated by the runtime persistence lifecycle.
6. Systems report STOPPED.
7. Scheduler and owned workers exit; runtime enters STOPPED.

A crash does not execute this sequence reliably. Recovery must use durable state and checkpoints, not assume shutdown hooks ran.

## 9. Failure policy

- Initialization failure: runtime does not become READY; dependent systems are not initialized as if the dependency succeeded.
- Required system runtime failure: gate authoritative progression and raise a runtime health fault. Do not silently skip the system.
- Optional presentation/diagnostic failure: isolate it only if its descriptor guarantees it cannot mutate authoritative state or block required systems.
- Shutdown failure: record the failure and continue bounded cleanup of independent systems; do not claim clean shutdown.
- Repeated retries: no infinite automatic retry. Recovery attempts are bounded and controlled by the runtime supervisor.

Subscriber failure and durable event retry/dead-letter policy remain governed by the event delivery design; this document does not redefine them.

## 10. Implementation mapping and known gaps

The current app/game_runtime scaffold is not yet a complete system registry/lifecycle implementation. Before relying on this contract, static implementation work must verify:

- registration is closed once initialization begins;
- system descriptors and dependencies are validated before any system starts;
- initialization and stop ordering follow dependency order;
- lifecycle states are explicit and observable;
- the scheduler invokes systems only in the assigned phase/cadence;
- callback failures are attributed and fail-closed according to required/optional classification;
- no system creates an alternate authoritative update loop;
- activity/control changes are queued to scheduler boundaries;
- shutdown is bounded and does not allow callbacks to mutate after STOPPING.

No runtime verification or tests are implied by this document.

## 11. Deferred decisions

1. Whether system descriptors are Python classes, protocol objects, or registered callbacks.
2. Exact dependency and capability declaration API.
3. Whether state ownership can be validated mechanically or initially through explicit metadata and review.
4. Whether optional systems may enter a defined degraded mode.
5. Whether event-driven handlers share the same lifecycle descriptor as recurring systems.
6. Hot reload/system replacement, explicitly excluded from the initial implementation.
7. Parallel read-only execution, explicitly excluded from the initial implementation.


## 12. Initial implementation status

The first implementation slice is present in `app/game_runtime/system_registry.py` and integrated with `ServerSimulationScheduler`. Per-Region module composition is provided separately by `app/game_runtime/region_modules.py` and invoked by `ServerMultiRegionRuntime` before Scheduler startup.

Implemented in this slice:

- `SystemRegistry` accepts registrations before the first scheduler start/step and becomes immutable after graph sealing.
- `requires` expresses both initialization availability and update ordering: the dependency initializes and updates before its dependent.
- `before` and `after` add explicit update-order edges.
- The registry validates missing references and rejects cycles before initialization.
- A stable topological sort uses the declared integer priority and then `system_id` as tie-breakers.
- Optional one-time `initialize` and `shutdown` callbacks are invoked in dependency order and reverse dependency order respectively.
- Runtime update failures mark the system FAILED and propagate out of the scheduler; the runtime loop then stops and performs bounded reverse-order cleanup.
- Diagnostics expose registration order/constraints and lifecycle state without implicitly sealing the registry.
- A runtime instance is one-shot; restart requires construction of a new runtime instance.

Compatibility note: the existing scheduler's public `register(..., hz=..., order=...)` shape remains available. `order` now acts as a stable priority among systems that are simultaneously eligible in the topological sort; it cannot override dependency edges. The initial implementation retains frequency-based cadence from the existing scheduler. Tick-count cadence, fixed timestep, and catch-up policy remain deferred until the global simulation clock is finalized.

Not yet implemented by this slice:

- migration of real world/domain state into registered resources and actual gameplay modules through RegionModuleHost; command handlers and event subscribers still lack resource capabilities; arbitrary closure/global access to legacy mutable objects is not sandboxed;
- separate named execution phases per system;
- optional-system degraded operation;
- runtime hot replacement;
- parallel execution;
- asynchronous initialization/readiness;
- durable task cancellation/recovery semantics;
- comprehensive runtime diagnostics and health integration.

The registry and resource capability layer establish lifecycle, ordering, and explicit access boundaries for registered resources. They do not make arbitrary Python callbacks pure or prevent a callback from reaching mutable globals; migrating legacy state behind these interfaces remains required.


## 13. Scheduler boundary hardening — implementation status

A second implementation slice now closes several external entry points:

- The first scheduler execution claims an owner thread. Later tick attempts from another thread are rejected.
- A non-blocking execution lock rejects overlapping and re-entrant ticks.
- The tick guard is active before system initialization callbacks run, preventing initialization callbacks from re-entering the scheduler.
- System, command-handler, and event-subscriber registration are sealed when execution begins. Unsubscription is likewise configuration-only.
- Domain event publication is accepted only from the active scheduler execution context. External producers must submit commands instead.
- The in-memory event queue has a configurable finite limit (`event_queue_limit`, default 10,000); overflow raises `OverflowError` rather than growing without bound.
- External mode changes use `request_mode()` and are applied by the scheduler at a tick boundary. `set_mode()` remains as a compatibility alias with the same deferred semantics.
- Manual system shutdown is restricted to the scheduler owner thread and is rejected during a tick.

This slice does not mechanically enforce which domain state a Python callback can mutate. A callback may still close over or otherwise obtain mutable objects. Explicit resource ownership/capability interfaces remain a separate implementation task. Subscriber exceptions still fail the current tick; a finer isolation policy remains open. Shutdown is not yet time-bounded.

Static source review only; tests and runtime execution were not performed.


## 14. Resource capability boundary — initial implementation

The scheduler now supports registered resources with one declared owner system:

- ServerSimulationScheduler.register_resource(resource_id, initial_value, owner_system_id=...) registers the initial value before the first tick.
- A system declares read_resources and write_resources at registration. A write declaration is valid only for the resource's owner; every registered resource must have exactly one writer, its owner. Write access also permits reading that resource.
- The scheduler validates resource references and ownership before running system initialization.
- During a system update, SimulationContext.resources contains only that system's declared capabilities. The mapping is read-only.
- read() returns a deep copy. update(updater) is available only to the owning system during its own active scheduler callback; the updater receives an isolated copy and the registry stores a second copy only after the updater completes successfully.
- Each callback receives a fresh invocation token. A capability retained from an earlier callback, or used by another system, is rejected. Values returned from reads/updates do not expose the registry's stored object by reference.

This is a concrete boundary for resources explicitly registered through this API, not a Python sandbox. A callback can still mutate unrelated objects captured in a closure or obtained through a legacy global/import. Such state is not protected until it is moved behind a registered resource or a domain-specific interface. Deep-copy isolation is an initial correctness mechanism; its cost and suitability for large world graphs must be measured before large resources are migrated.

Command handlers and event subscribers do not yet receive resource capabilities. The current runtime scaffold has no migrated world/domain systems or registered world resources, so this slice establishes and statically integrates the API without pretending existing gameplay state is already protected.

Static source review only; tests and runtime execution were not performed.
