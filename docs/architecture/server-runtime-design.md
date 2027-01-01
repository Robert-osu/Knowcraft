# Knowcraft Server Runtime — Architecture Model

Status: **Accepted architecture baseline; implementation progress is tracked in the hierarchical roadmap**  
Scope: one persistent shared world, one authoritative server process.  
This document defines component boundaries and responsibilities. It does not prescribe implementation details for networking, persistence, or scheduling algorithms beyond already accepted invariants.

## 1. Purpose

The Server Runtime continuously operates the single Knowcraft world independently of browser visibility and player connectivity. It is the sole authority for validating and committing world-state changes.

The initial goal is a reliable modular server foundation. It is not to build a multi-server platform, shard the world, or migrate all legacy gameplay in one step.

## 2. Accepted architectural invariants

1. **One world, one authority.** The initial deployment has one persistent world and one authoritative server runtime.
2. **Single writer.** Only the simulation scheduler's execution context may commit authoritative in-memory world-state changes.
3. **Intent, not mutation.** Players, clients, Комплекс, Штаб, bots, buildings, and network handlers request actions through commands or scheduled internal work. They do not mutate authoritative state from outside the scheduler.
4. **Continuous simulation.** The world continues to simulate when no players are connected. Client visibility and client activity never control server simulation.
5. **One execution order.** World systems run under one scheduler in an explicit, deterministic order. A system must not also be updated by a legacy loop after migration.
6. **Events are not commands.** Commands request validated state transitions. Events report facts that have already happened. Publishing an event is not itself permission to mutate state.
7. **Trusted identity.** The server derives actor and source identity from authenticated server-side context. Client-provided actor/source identifiers are never proof of identity.
8. **Explicit overload behavior.** Queues and work budgets are bounded. Saturation must produce an explicit rejection/backpressure outcome; no unbounded buffering or infinite retry.
9. **Recovery guarantees depend on data.** Critical gameplay state and task outcomes are restored exactly; movement positions and progress may be restored from recent checkpoints; transient presentation data is rebuilt.
10. **Incremental migration.** Move one gameplay responsibility at a time. Never run old and new authoritative writers for the same responsibility concurrently.

## 3. Target component model

```text
Server Process
└── Server Runtime Host
    ├── Runtime Lifecycle / Configuration
    ├── World Runtime (one instance)
    │   ├── Region Module Host  [configuration only; one module graph per Region]
    │   ├── Simulation Scheduler  [single authoritative execution context]
    │   │   ├── Tick Coordinator
    │   │   ├── Command Phase
    │   │   │   ├── Command Ingress
    │   │   │   └── Fair Command Dispatcher
    │   │   ├── System Registry / System Runner
    │   │   ├── Domain Systems
    │   │   │   ├── Player / Actor
    │   │   │   ├── Bot / Task
    │   │   │   ├── Resource / Inventory
    │   │   │   ├── Buildings / Base Coordination
    │   │   │   └── Terminal Communication
    │   │   ├── Event Dispatcher
    │   │   └── World State Access Boundary
    │   └── Persistence Coordinator
    │       ├── Durable State + Critical Event Journal
    │       ├── Command Receipts
    │       ├── Transactional Outbox / Inbox
    │       └── Movement / Runtime Checkpoints
    ├── Network Gateway
    │   ├── Authentication / Session Binding
    │   ├── Command Decoder and Validation
    │   └── Connection Lifecycle
    ├── Replication Gateway
    │   ├── Snapshot Builder
    │   └── Event / Delta Delivery
    └── Diagnostics / Health
```

The diagram is a logical boundary map, not a requirement that every box be a separate process or thread. Initially these components may live in one Python process. The simulation scheduler remains the only authoritative writer.

## 4. Component responsibilities

### 4.1 Server Runtime Host

Owns process-level startup, shutdown, configuration, and the lifetime of the world runtime. It creates and starts the world runtime explicitly, supervises its termination, and coordinates graceful shutdown. Construction must not silently start simulation work.

It does not implement game rules or mutate world state.

### 4.2 World Runtime

Represents the one persistent world and owns its runtime-scoped services: Region hosting, per-Region module composition, scheduler, domain-system registry, state access boundary, and persistence coordination. It is not a separate world per player or per browser session.

The Region Module Host resolves immutable gameplay module definitions and creates a distinct runtime instance from each definition factory for every hosted Region before that Region's Scheduler starts. It is a configuration boundary, not a second execution loop or lifecycle supervisor. SystemRegistry/Scheduler retain ownership of system initialization, execution, and shutdown. See [Region Module Integration](region-module-integration.md).

### 4.3 Simulation Scheduler

Owns the authoritative simulation execution context and tick lifecycle. It:
- establishes tick boundaries and time context;
- executes the defined tick phases;
- runs registered systems in configured order and frequency;
- serializes command handling and event-driven domain work;
- provides the only context in which authoritative in-memory state can be committed.

The scheduler does not own domain rules, authentication, database schema, or network protocol details. Domain module definitions are installed before startup through RegionModuleHost; each Region receives isolated runtime module instances, which use the RegionModuleContext registration contract rather than reaching into Scheduler execution or commit controls.

### 4.4 Command Ingress

Accepts intent-bearing commands from trusted internal producers and, later, the Network Gateway. It validates envelope shape and world routing, attaches server-derived actor/source identity, assigns or validates command identifiers, and places commands into bounded per-source queues.

Ingress does not execute game logic and does not mutate world state.

### 4.5 Fair Command Dispatcher

Selects commands from source-specific FIFO queues under bounded per-tick work. The accepted direction is fair service between players and independently identified internal producers. DRR is the current candidate/reference, not a final production guarantee: cost estimation and fairness policy remain to be validated later.

A source identifier must represent the actual fairness principal. Do not combine all internal producers into one source if they need independent service.

### 4.6 Event Dispatcher

Delivers versioned `DomainEvent` facts produced by completed state transitions. Each event carries a stable event type, schema version, aggregate ID, and JSON payload. A Region module publishes only from an active command/system callback; the Scheduler stages the event with the callback and PostgreSQL commits it atomically with Region state and the command receipt. The existing Outbox then provides durable cross-process delivery.

Local subscribers run after commit in the Scheduler's controlled dispatch phase and are best-effort observers only. They must not mutate authoritative state or perform external I/O. Durable consumers use Inbox deduplication and request further state transitions through trusted commands. Delivery is at-least-once; consumers deduplicate by event_id.

### 4.7 System Registry / System Runner

Owns registration, lifecycle, ordering, configured update frequency, and dependency declarations for domain systems. It does not own the state or rules of those systems.

Systems are migrated incrementally. A migrated system has exactly one active update path.

### 4.8 Domain Systems and World State

Domain systems implement game rules for actors, bots, tasks, resources, inventories, buildings, base coordination, and terminal communication. They operate on authoritative state only from scheduler-controlled execution.

The world-state model is not yet specified in detail. It must not be duplicated between domain systems, network handlers, and persistence code.

Existing Knowcraft rule: Штаб learns about the world only from reports received through connected bots and buildings. Bot reports and task exchanges use the physical Terminal interaction point; no direct remote Headquarters-to-bot channel is introduced by this runtime architecture.

### 4.9 Persistence Coordinator

Provides the scheduler with durable commit and recovery capabilities. It coordinates:
- exact persistence of critical state transitions and task outcomes;
- command receipts for idempotent retries;
- critical event journal records;
- transactional outbox/inbox for reliable cross-system delivery;
- checkpoint persistence for approximate movement state.

The database is not a second simulation authority. Persistence may store and recover state, but it does not independently decide or apply gameplay outcomes.

The exact transaction boundary, commit timing, and whether database I/O is synchronous or asynchronous relative to a tick remain open design decisions for Stage 3.

### 4.10 Network Gateway

Owns transport connections, authentication/session binding, decoding, protocol validation, and disconnect/reconnect handling. It converts authenticated client input into server commands. It never calls domain mutation methods directly.

### 4.11 Replication Gateway

Builds read-only projections of authoritative state and delivers snapshots, deltas, and server events to clients. Client interpolation and rendering are presentation only and never feed back into authoritative state.

### 4.12 Diagnostics / Health

Reports runtime lifecycle, tick timing/lag, queue depth and rejections, per-source service, system execution duration/errors, persistence health, and replication health. Diagnostics must not mutate world state.

## 5. High-level data flow

### Client command

1. Network Gateway receives a message.
2. Authentication/session binding determines the actor and trusted source.
3. Gateway validates protocol and creates an intent-bearing command.
4. Command Ingress applies limits and queues it under that source.
5. Fair Dispatcher selects it during a scheduler command phase.
6. Domain logic validates current world conditions and proposes/commits the transition.
7. The result is recorded according to the command's durability class.
8. Replication publishes the resulting read-only projection.

### Internal work

1. A domain system or event consumer identifies work that should happen.
2. It schedules a command or records work for a later scheduler phase.
3. The scheduler executes it in the same authoritative boundary as player commands.
4. Resulting facts are emitted as events.

Internal producers (Комплекс, Штаб, bots, buildings) must not bypass the scheduler. Existing Terminal-mediated communication rules remain in force.

### Event delivery

1. A completed transition produces a domain event.
2. The event is queued for a scheduler-controlled dispatch phase.
3. In-process consumers receive it in defined order.
4. Cross-boundary delivery is persisted through Outbox and acknowledged/deduplicated by Inbox where required.
5. A consumer that needs to change state schedules work; it does not mutate the world from an external delivery thread.

## 6. Tick model

The scheduler owns a monotonic simulation clock and creates a context for each tick. The tick is divided into explicit phases so work cannot execute at arbitrary times.

The selected phase order and interaction guarantees are documented in [server-runtime-tick-model.md](server-runtime-tick-model.md). System registration, dependency ordering, and lifecycle are documented in [server-runtime-system-lifecycle.md](server-runtime-system-lifecycle.md).

The current scheduler implementation is still a partial scaffold: persistence barriers, immutable replication projections, fixed timestep, catch-up policy, and the final per-system cadence model are not yet implemented. The world remains continuous even when player count is zero.

## 7. State durability classes

| Class | Examples | Recovery expectation |
|---|---|---|
| Critical durable state | Inventory, resource depletion, buildings, task assignments/results, production completion, Terminal reports and observed knowledge | Exact; acknowledged success must survive process restart |
| Checkpointed runtime state | Player/bot positions, movement progress, resumable execution progress | Restore from a recent checkpoint; small rollback is acceptable |
| Ephemeral state | Animation, render queues, caches, transient presentation/interpolation | Rebuild; not persisted |

A checkpoint rollback must not undo a critical completed action or task result. When a bot's position is restored approximately, its durable assignment/goal remains authoritative and its route can be recalculated from the restored position.

## 8. Lifecycle model

Logical lifecycle:
1. **Create** — load configuration and construct services; no simulation starts implicitly.
2. **Recover** — load durable state, reconcile receipts/outbox/inbox, restore checkpoints, validate invariants.
3. **Ready** — systems and gateways are registered; runtime can accept traffic.
4. **Running** — scheduler continuously advances the world.
5. **Draining** — stop accepting new external commands, define treatment of queued/in-flight work, finish or safely reject work.
6. **Checkpointing** — persist required checkpoint and durable progress.
7. **Stopped** — scheduler and owned workers have exited cleanly.

Crash recovery is not equivalent to graceful shutdown and must use durable records, not assumptions about shutdown hooks.

## 9. Explicitly out of scope for the initial architecture

- Multiple worlds, shards, or multiple authoritative writers.
- Distributed simulation across server processes.
- Kubernetes / Agones orchestration.
- Full Event Sourcing for every state field.
- Final database schema and storage engine selection beyond the current PostgreSQL candidate.
- Final DRR cost model, weights, and production quotas.
- Detailed WebSocket protocol and snapshot compression.
- Immediate migration of all legacy browser-side gameplay.

## 10. Current scaffold versus target

Existing code in `app/game_runtime/` provides an initial Python host/runtime, activity manager, scheduler, versioned command envelope, per-source command queues, and a preliminary DRR dispatcher. It is a scaffold, not yet the target architecture.

Known gaps from static inspection of the current branch:
- no authoritative World State implementation or migrated domain systems;
- no Network Gateway, authentication/session binding, or replication gateway;
- command results are only a bounded in-memory diagnostic history; no durable receipts/idempotency;
- no Persistence Coordinator, critical journal, Outbox/Inbox, or checkpoints;
- the system registry validates dependencies, seals registration, orders systems, and manages initialization/shutdown; the resource registry now validates declared read access and single-owner writes for explicitly registered resources, but legacy objects captured by closures/globals and state not yet migrated remain outside this boundary;
- command handlers and event subscribers do not receive resource capabilities; local event subscribers are observer-only and must not mutate authoritative state;
- Region modules now have a versioned DomainEvent API; publication is restricted to active command/system callbacks and is staged with the authoritative transaction;
- Region module definitions are shared configuration only; the host creates a distinct runtime instance per Region and rejects factory instance reuse or metadata drift; factory implementations themselves must remain free of Region runtime state;
- local subscriber exceptions are isolated and logged; durable Outbox delivery is at-least-once with Inbox deduplication, while overload response and graceful drain semantics remain open;
- runtime activity-mode requests are queued and applied at scheduler tick boundaries;
- server runtime is not integrated with the existing game server entry point or legacy gameplay.

These gaps are recorded for later stages; this document does not imply they have been implemented or runtime-verified.

## 11. Open decisions, intentionally deferred

1. Final tick phases and fixed-timestep/catch-up policy.
2. Whether critical persistence commits synchronously within a tick or through an asynchronous commit protocol.
3. Exact transaction boundary for state + journal + command receipt + outbox.
4. Event ordering scope (per source, per aggregate, or global world sequence).
5. Inbox retention and command/event deduplication windows.
6. Queue overload policy by command class and source.
7. Whether LOW_ACTIVITY changes simulation frequency or only selected system frequencies.
8. Recovery policy for in-progress bot work and partially completed multi-step tasks.
9. Network protocol, reconnect token/session policy, snapshot cadence and delta format.

## 12. Reference basis

- Nakama authoritative match lifecycle and match loop: https://heroiclabs.com/docs/nakama/concepts/multiplayer/authoritative/ and https://github.com/heroiclabs/nakama/blob/master/server/match_handler.go
- Game Loop and Event Queue patterns: https://gameprogrammingpatterns.com/game-loop.html and https://gameprogrammingpatterns.com/event-queue.html
- Fixed timestep and simulation pacing: https://gafferongames.com/post/fix_your_timestep/
- PostgreSQL WAL and transaction durability: https://www.postgresql.org/docs/current/wal-intro.html
- Transactional Outbox pattern: https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html
- DRR original paper (fair queueing reference): https://conferences.sigcomm.org/sigcomm/1995/papers/shreedhar.pdf

Reference implementations are used as evidence for specific mechanisms, not as a claim that Knowcraft's adaptation has identical guarantees.
