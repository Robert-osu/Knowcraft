# Knowcraft Region Module Integration

Status: **IMPLEMENTED IN SOURCE — configuration-time integration plus initial command-owned player actor module**  
Scope: connecting Knowcraft gameplay responsibilities to each hosted Region Scheduler.

## 1. Purpose

The Region module host is the composition boundary between Knowcraft's gameplay domains and the new server runtime skeleton. It lets independently owned gameplay modules register their systems, resources, and command handlers into each Region without making the Region host or Scheduler implement those domain rules.

This is a Knowcraft-specific integration contract, not a generic engine/plugin platform.

## 2. Ownership and lifecycle

- `ServerMultiRegionRuntime` owns the `RegionModuleHost`.
- `RegionModuleHost` resolves immutable module definitions once, then invokes each definition factory to create and register a distinct runtime module instance for every hosted Region.
- `RegionModuleContext` supplies the Region ID, narrow registration operations, declared module capabilities, and a `RegionEventBus` at `context.events`.
- `SystemRegistry` validates system dependencies and owns system initialization/shutdown order.
- `ServerSimulationScheduler` owns authoritative execution, command admission, resource staging, event publication, and commit sequencing.
- `DomainEvent` is the versioned event envelope shared by local observers and durable Outbox consumers.
- PostgreSQL remains the transactional gameplay store and DB-side fencing boundary. The Control Plane remains the Region ownership authority.

The Region module host is configuration-only. It does not start threads, own workers, execute recurring updates, or replace application-level lifecycle modules.

## 3. Module contract

A module definition declares stable metadata and a factory. The factory receives the Region ID and returns a fresh runtime instance. The example assumes `RegionModuleDefinition` is imported from `app.game_runtime`:

```python
class ExampleGameplayModule:
    module_id = "gameplay.example"
    version = "1.0"
    requires = ()
    provides = ("gameplay.example.service",)

    def __init__(self, region_id):
        self.region_id = region_id

    def update(self, tick_context):
        ...

    def register(self, context):
        context.register_resource(
            "example.state",
            {"items": []},
            owner_system_id="gameplay.example.system",
        )
        context.register_system(
            "gameplay.example.system",
            self.update,
            write_resources=("example.state",),
            effect_policy="outbox_only",
        )
        context.publish("gameplay.example.service", self)


definition = RegionModuleDefinition(
    module_id="gameplay.example",
    version="1.0",
    requires=(),
    provides=("gameplay.example.service",),
    factory=lambda region_id: ExampleGameplayModule(region_id),
)
```

The example illustrates the registration shape only; it is not an implemented gameplay module. In PostgreSQL-authoritative mode, durable system and command callbacks must declare `effect_policy="outbox_only"`; the Scheduler rejects incompatible registrations. Production modules must declare all dependencies, resource ownership, command handlers, and execution policies required by their domain contract.

### Domain event contract

Modules communicate completed facts with `DomainEvent(event_type, aggregate_id, payload, schema_version=1)`. The payload is a JSON-compatible mapping and is frozen when the event is created. The wire payload stored by the existing Outbox is:

```python
{
    "schema_version": 1,
    "aggregate_id": "resource-node-42",
    "data": {"actor_id": "bot-7", "quantity": 3},
}
```

A module subscribes during registration with `context.events.subscribe(event_type, handler)` and captures the Region event bus for use by its registered callbacks. It publishes with `context.events.publish(event)`. For example:

```python
events = context.events
events.subscribe("gameplay.resources.collected", self.on_resource_collected)

# Inside a registered command handler or system update:
events.publish(DomainEvent(
    event_type="gameplay.resources.collected",
    aggregate_id="resource-node-42",
    payload={"actor_id": "bot-7", "quantity": 3},
))
```

Publication is allowed only inside an active command handler or system update; the event is staged with that callback and committed atomically with its state and command receipt. In PostgreSQL-authoritative mode it therefore enters the existing transactional Outbox. It cannot be published from module registration, an event subscriber, or arbitrary code outside the active callback.

Local subscriptions are post-commit, best-effort observers on the Region Scheduler thread. They are suitable for notifications and derived, non-authoritative reactions; they are not a second write path and must not mutate authoritative resources, perform external I/O, or assume durable delivery. For an authoritative reaction, a consumer uses the durable Outbox/Inbox path and submits a command through trusted ingress. Consumers must deduplicate durable deliveries by `event_id`; delivery is at-least-once, not exactly-once execution.

Each event type is a stable namespaced identifier (for example `gameplay.resources.collected`). The owning module defines the payload schema and increments `schema_version` for incompatible changes. Subscribers must explicitly handle supported versions. `aggregate_id` identifies the domain aggregate for correlation; the commit layer assigns durable event identity and transaction ordering metadata.

The host validates:
- non-empty unique module IDs and versions;
- tuple-valued, non-empty, non-duplicated capability declarations;
- exactly one provider per capability;
- no missing or self-provided requirements;
- no dependency cycles;
- deterministic provider-before-consumer registration order;
- publication of every declared capability by its provider.

A module can call `context.require(capability)` only for a capability in its own `requires` tuple. It can publish only capabilities in its own `provides` tuple. Use the module ID as a prefix for system IDs, resource IDs, and command types so registrations remain globally unique within a Region; the existing registries enforce uniqueness but do not rewrite names.

## 4. Per-Region behavior

The application composition root calls `build_region_modules()` to create immutable module definitions and passes them as `ServerMultiRegionRuntime(region_modules=...)`. The generic `build_region_modules()` factory still returns an empty tuple. The published World bootstrap separately composes the initial `PlayerActorModule` when the verified starting-base object layer exists. Definitions and their factories are shared configuration; each Region receives a newly constructed runtime module instance. The host rejects factories that return a previously used instance or an instance whose identity/capability declarations differ from its definition. Factories must themselves remain configuration-only and must not retain Region runtime state. Authoritative mutable state belongs behind Scheduler-registered resources.

All registrations occur before the first Scheduler step. The existing Scheduler configuration-seal rule therefore applies unchanged. A registration failure prevents that Region entry from being created; the host does not admit a partially configured Region.

The context exposes only the Region registration operations (`register_system`, `register_resource`, and `register_command_handler`), declared capability exchange, and the narrow `context.events` interface. It does not expose Scheduler execution, ingress, or commit controls to module registration code. `SimulationContext`, `EFFECT_POLICY_LOCAL_ONLY`, and `EFFECT_POLICY_OUTBOX_ONLY` are exported by `app.game_runtime` for module callback contracts. This is an architectural boundary, not a Python security sandbox: callbacks can still reach arbitrary imported or captured state.

## 5. Migration sequence for gameplay domains

Migrate one responsibility at a time:
1. Define the domain's owned durable state and public command/event contracts.
2. Identify the owning system and its Scheduler resources.
3. Register the system, resources, and command handlers through the module context.
4. Replace direct cross-domain mutation with declared capability queries, commands, or versioned durable events.
5. Keep durable cross-module effects on the PostgreSQL transaction + Outbox/Inbox path; local subscriptions are observers only.
6. Remove the old update/write path only after the new path is authoritative; never run two writers for the same responsibility.

The initial `PlayerActorModule` is implemented separately by `app/world_creation/runtime_bootstrap.py`; it owns the durable `game.actors` resource through a command-only principal and does not register a fake periodic system. Resources/mining, bot task execution, and broader Headquarters coordination remain future migrations.

## 6. Guarantees explicitly preserved

- One authoritative Scheduler execution context per Region.
- Region Owner authority and monotonically increasing ownership epochs.
- PostgreSQL-side fencing at the trusted commit boundary.
- Atomic commit of Region state, command receipt, domain events, and outbox records.
- Fair per-source command scheduling and bounded per-tick work.
- No direct remote write authority for Workers or gameplay modules.

The module host does not weaken or replace any of these guarantees.

## 7. Verification status

Static source integration only. The source and documentation were inspected and updated together. Tests, CI, application startup, Region runtime, PostgreSQL, etcd, migrations, and deployment were not executed.


### Command-owned Region resources

A Region resource has exactly one owning principal. The owner may be a scheduled
system, a command-only module, or both. Command-only owners are validated against
registered command handlers at Scheduler seal time and do not require an artificial
periodic no-op system. Every system/command writer must match the resource's declared
owner; command write access remains transaction-scoped and is published only after
the authoritative commit.
