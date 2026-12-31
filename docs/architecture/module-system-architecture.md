# Knowcraft Module System Architecture

Status: **PARTIALLY IMPLEMENTED IN SOURCE**  
Scope: application-local module registration, capability contracts, dependency resolution, and lifecycle ownership.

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
| Module | Owns one subsystem lifecycle and its declared capabilities |
| Adapter | Wraps a legacy subsystem while preserving its current behavior |

A module declares:
- `module_id`: unique stable identity;
- `version`: module contract version;
- `requires`: capability IDs that must be published by another module;
- `provides`: capability IDs it publishes during startup. In the current Python contract, `requires` and `provides` are tuples of capability IDs;
- `start(context)`: acquire resources and publish capabilities;
- `stop(context)`: release owned resources.

Capabilities are interfaces/services, not arbitrary access to another module's private objects. A module must not publish undeclared capabilities and must publish every declared capability before startup completes. Duplicate providers, missing requirements, self-dependencies, and dependency cycles fail before module startup.

## 3. Dependency and lifecycle rules

1. Modules are registered before startup.
2. The resolver builds a deterministic dependency order from capability providers.
3. A provider starts before every module that requires its capability.
4. A module publishes capabilities only while its own startup lifecycle is active.
5. Startup failure triggers reverse-order rollback, including the module whose startup failed partway through.
6. Shutdown runs in reverse startup order and attempts to stop every started module.
7. A stopped host cannot be restarted; create a new host for a new application lifespan.
8. Optional functionality is omitted by not registering its module. Required dependents then fail validation if they require an omitted capability.
9. Module boundaries do not replace database fencing, authorization, event idempotency, or domain ownership.

## 4. Existing architecture integration

The module host sits above existing infrastructure; it does not replace it:

`Application Host -> Module Host -> subsystem adapters -> existing runtime and infrastructure`

| Existing component | Module-system relationship |
|---|---|
| `app/main.py` | Composition root; registers modules and exposes selected capabilities through FastAPI app state |
| `app/game_runtime/region_runtime.py` | Remains the Region/Scheduler host; is wrapped by the Gameplay Runtime module |
| `scheduler.py` | Remains the per-Region execution engine, not an application module registry |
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

Not yet migrated:
- API routers and their service ownership;
- world creation and world read services;
- gameplay domain modules (entities, resources, mining, buildings, bots, Headquarters);
- assistant/semantic pipeline modules;
- client-side module registration and lifecycle.

## 6. Module boundary rules for future work

- One module owns authoritative writes for its domain state.
- Other modules use its public operations or consume its domain events; they do not mutate its tables or in-memory state directly.
- Commands express requests; events report completed facts.
- Cross-module synchronous calls are allowed only through declared capabilities and should remain narrow.
- Durable cross-module effects use Outbox/Inbox; in-process calls are not a substitute for durable delivery.
- Shared contracts contain stable data shapes and semantics, not private implementation objects.
- Infrastructure adapters are selected at composition time; domain modules depend on contracts, not concrete database/broker clients.
- A module may be absent only when no registered module requires its capabilities.
- Module lifecycle must own every task, thread, connection pool, and subscription it starts.

## 7. Verification and limitations

Static source integration only. `tests/test_module_system.py` now covers capability ordering, duplicate/missing providers, dependency cycles, startup rollback, reverse shutdown, undeclared/missing publication, shutdown publication rejection, and host restart policy. The tests were added but not executed. No application startup, worker lifecycle, PostgreSQL, etcd, migration, or deployment checks were run.

The first implementation intentionally wraps existing workers rather than refactoring their internals. The current integration has two adapter implementations; the gameplay adapter is registered only when its deployment configuration is present. This demonstrates lifecycle ownership, not the final domain decomposition.