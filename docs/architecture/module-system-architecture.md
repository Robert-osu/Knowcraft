# Knowcraft Module System Architecture

Status: **PARTIALLY IMPLEMENTED IN SOURCE**  
Scope: application-local lifecycle modules and per-Region gameplay module registration, capability contracts, and dependency resolution.

This document defines how independently owned subsystems are connected without making every subsystem depend on the application entry point or on another subsystem's private implementation.

## 1. Design goals

A module is a unit of responsibility with:
- a stable module ID and version;
- declared required and provided capabilities;
- one lifecycle owner;
- public command, query, and event contracts where it communicates with other modules;
- explicit data ownership and failure behavior.

The module system is an in-process composition mechanism. It is not a dynamic code loader, security sandbox, distributed service registry, or permission system.

## 2. Core components

| Component | Responsibility |
|---|---|
| Application Host | Owns application startup, shutdown, and the module graph |
| Module Registry | Validates module identity and capability ownership |
| Dependency Resolver | Orders modules by required capabilities and rejects missing dependencies/cycles |
| Module Context | Exposes published capabilities without exposing provider internals |
| Application Module | Owns one application subsystem lifecycle and its declared capabilities |
| Adapter | Wraps a legacy subsystem while preserving its current behavior |
| Region Module Host | Resolves gameplay module dependencies and configures each Region Scheduler before its first tick |
| Region Gameplay Module | Declares Region-scoped capabilities and registers systems/resources/handlers; its runtime lifecycle is owned by Scheduler systems |
| Region Event Bus | Exposes typed DomainEvent publication/subscription over Scheduler-local dispatch and the transactional Outbox |

An application module declares:
- `module_id`: unique stable identity;
- `version`: module contract version;
- `requires`: capability IDs that must be published by another module;
- `provides`: capability IDs it publishes during startup. In the current Python contract, `requires` and `provides` are tuples of capability IDs;
- `start(context)`: acquire resources and publish capabilities;
- `stop(context)`: release owned resources.

A Region gameplay module uses a separate configuration contract: the same identity/version and capability declarations, plus synchronous `register(context)`. It does not own a process worker lifecycle; it registers Region-local systems, resources, and handlers before Scheduler startup. The Region module host and contract are described in Section 6.

Capabilities are interfaces/services, not arbitrary access to another module's private objects. A module must not publish undeclared capabilities and must publish every declared capability before startup completes. Duplicate providers, missing requirements, self-dependencies, and dependency cycles fail before module startup.

## 3. Application module dependency and lifecycle rules

The following startup/rollback rules describe `ApplicationModuleHost`. Region module registration is configuration-only and is defined separately in Section 6.

1. Application modules are registered before startup.
2. The resolver builds a deterministic dependency order from capability providers.
3. An application capability provider starts before every module that requires its capability.
4. An application module publishes capabilities only while its own startup lifecycle is active.
5. Application startup failure triggers reverse-order rollback, including the module whose startup failed partway through.
6. Application shutdown runs in reverse startup order and attempts to stop every started module.
7. A stopped application host cannot be restarted; create a new host for a new application lifespan.
8. Optional functionality is omitted by not registering its module. Required dependents then fail validation if they require an omitted capability.
9. Module boundaries do not replace database fencing, authorization, event idempotency, or domain ownership.

## 4. Existing architecture integration

Knowcraft has two distinct module-composition scopes. They share the capability/dependency pattern but do not share lifecycle ownership:

`Application Host -> ApplicationModuleHost -> application subsystem adapters`

`ServerMultiRegionRuntime -> RegionModuleHost -> RegionModule registrations -> Region Scheduler`

The application host owns process-level workers and runtime adapters. The Region module host is configuration-only: it installs domain systems, resources, and command handlers into each Region before that Region starts. System initialization, recurring execution, and shutdown remain owned by the existing SystemRegistry/Scheduler. Neither host replaces persistence, ownership, or event-delivery infrastructure.

| Existing component | Module-system relationship |
|---|---|
| `app/main.py` | Composition root; registers modules and exposes selected capabilities through FastAPI app state |
| `app/game_runtime/region_runtime.py` | Remains the Region/Scheduler host and invokes RegionModuleHost once for each hosted Region |
| `app/game_runtime/region_modules.py` | Owns per-Region gameplay module declarations, capability dependency ordering, and configuration-time registration |
| `scheduler.py` | Remains the per-Region execution engine and owns system lifecycle; it is not a module registry |
| `control_plane.py` / etcd adapter | Remain placement and ownership mechanisms |
| PostgreSQL persistence and fencing | Remain authoritative storage/commit boundaries |
| Outbox/Inbox | Remain durable inter-module event delivery mechanisms |
| Dialogue thought scheduler | Wrapped as a lifecycle-managed application worker |

The application composition root should become declarative: register module adapters and configure them. It must not accumulate domain behavior or reach into module internals.

## 5. Current source integration

Implemented in source:
- `app/module_system.py`: module contract, context, capability registry, deterministic dependency resolver, lifecycle host, rollback, reverse shutdown, and diagnostics.
- `app/application_modules.py`: adapters for the existing dialogue worker and optional gameplay Region runtime.
- `app/main.py`: registers those adapters in FastAPI lifespan and obtains the game runtime capability for backward-compatible `app.state.game_runtime`.
- `app/game_runtime/region_modules.py`: resolves immutable gameplay module definitions and creates/registers a distinct runtime module instance for every Region Scheduler before startup.
- `app/game_runtime/region_runtime.py`: invokes that host for both restored and newly registered local Regions.
- `app/main.py`: passes the fresh module set from `build_region_modules()` into the canonical Region host.

Not yet migrated:
- API routers and their service ownership;
- world creation and world read services;
- real gameplay domain modules (entities, resources, mining, buildings, bots, Headquarters);
- assistant/semantic pipeline modules;
- client-side module registration and lifecycle.

## 6. Region module registration contract

A Region module runtime instance implements `RegionModule` and synchronous `register(context)`. The shared `RegionModuleDefinition` declares stable `module_id`, `version`, tuple-valued `requires` and `provides`, plus `factory(region_id)`. The host validates definitions, unique providers, missing requirements, self-dependencies, and cycles before registering modules. The resolved order is deterministic.

Each Region receives a fresh `RegionModuleContext` containing its Region ID, the narrow registration operations, and only the capabilities published by earlier declared providers. A module may call `require()` only for a capability in its own `requires` declaration and may publish only capabilities in its own `provides` declaration. Every declared capability must be published during registration. Use the module ID as a prefix for system IDs, resource IDs, and command types to keep registrations unique within each Region.

The host shares immutable definitions and their configuration-only factories, but calls each factory once per Region to obtain a distinct runtime module instance. It verifies that the returned instance matches the definition's identity and capability declarations and rejects reuse of any previously returned instance. Region-specific mutable state may live on that Region's module instance, in resources, or in closures created during registration. Factories and registration remain configuration-only: they must not start threads, timers, network clients, or other independently managed work. Use system `initialize`/`shutdown` callbacks for resources whose lifetime belongs to a registered system.

The context exposes only `register_system`, `register_resource`, and `register_command_handler`, declared capability exchange, and `context.events`. The event bus accepts versioned `DomainEvent` values. Publication is permitted only from an active command/system callback and is committed with that callback's state and receipt; PostgreSQL-authoritative publication enters the existing Outbox. Local subscribers are post-commit best-effort observers, not authoritative write handlers. Durable consumers use Inbox deduplication and submit follow-up commands through trusted ingress. The context does not expose Scheduler execution, ingress, or commit controls to registration code. This is an architectural boundary, not a Python security sandbox: callbacks can still reach arbitrary imported or captured state. Module boundaries are architectural contracts, not a security boundary. The Scheduler remains the only authoritative writer, and PostgreSQL commit fencing and atomic state/receipt/events/outbox commits are unchanged.

Detailed contract: [Region Module Integration](region-module-integration.md).

## 7. Module boundary rules for future work

- One module owns authoritative writes for its domain state.
- Other modules use its public operations or consume its domain events; they do not mutate its tables or in-memory state directly.
- Commands express requests; versioned DomainEvents report completed facts and carry event type, schema version, aggregate ID, and a JSON payload.
- Cross-module synchronous calls are allowed only through declared capabilities and should remain narrow.
- Local event subscriptions are post-commit observers only; they do not mutate authoritative state.
- Durable cross-module effects use the existing transactional Outbox/Inbox; delivery is at-least-once and consumers deduplicate by event_id.
- Shared contracts contain stable data shapes and semantics, not private implementation objects.
- Infrastructure adapters are selected at composition time; domain modules depend on contracts, not concrete database/broker clients.
- A module may be absent only when no registered module requires its capabilities.
- Application module lifecycle must own every task, thread, connection pool, and subscription it starts. Region systems own the resources acquired by their own initialize/shutdown callbacks.

## 8. Verification and limitations

Static source integration only. `tests/test_module_system.py` now covers capability ordering, duplicate/missing providers, dependency cycles, startup rollback, reverse shutdown, undeclared/missing publication, shutdown publication rejection, and host restart policy. The tests were added but not executed. No application startup, worker lifecycle, PostgreSQL, etcd, migration, or deployment checks were run.

The first implementation intentionally wraps existing workers rather than refactoring their internals. The current integration has two adapter implementations; the gameplay adapter is registered only when its deployment configuration is present. This demonstrates lifecycle ownership, not the final domain decomposition.