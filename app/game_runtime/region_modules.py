"""Per-Region composition of trusted gameplay modules.

ROLE: resolve module capability dependencies and register each module into one
Region Scheduler before that Scheduler is allowed to initialize.
FLOW: collect module declarations -> validate unique providers and dependency graph ->
resolve a deterministic registration order -> create a fresh Region context ->
register modules -> Scheduler seals and initializes their systems on first tick.
LEVELS: L1 = modular Region execution architecture; L2 = domain module composition;
L3 = RegionModuleDefinition, RegionModule, RegionModuleContext, RegionEventBus, and RegionModuleHost.
STATUS: IMPLEMENTED IN SOURCE — immutable module definitions, fresh per-Region runtime
instances with identity-reuse rejection, capability wiring, and a typed event-bus adapter
are integrated.
NEXT: migrate real gameplay responsibilities incrementally and define their concrete
event payload schemas and durable Inbox consumers.
LIMITS: modules are trusted in-process Python code, not sandboxed. Registration must be
configuration-only; systems own runtime initialization/shutdown. Definitions are
shared configuration; each Region receives a fresh module instance from its factory.
Factories must not retain Region-specific mutable state.
"""
from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass
import inspect
from typing import Any, Protocol

from .contracts import CommandEnvelope, DomainEvent
from .scheduler import (
    EFFECT_POLICY_LOCAL_ONLY,
    ServerSimulationScheduler,
    SimulationContext,
)


class RegionModule(Protocol):
    """One Region-local runtime instance of a gameplay module."""

    module_id: str
    version: str
    requires: tuple[str, ...]
    provides: tuple[str, ...]

    def register(self, context: "RegionModuleContext") -> None: ...


@dataclass(frozen=True, slots=True)
class RegionModuleDefinition:
    """Shared immutable metadata and a factory for isolated Region instances."""

    module_id: str
    version: str
    requires: tuple[str, ...]
    provides: tuple[str, ...]
    factory: Callable[[str], RegionModule]


class RegionModuleRegistrationError(ValueError):
    """Invalid Region module identity, capability graph, or registration."""


class RegionEventBus:
    """Typed module-facing adapter over one Region Scheduler's event mechanisms."""

    def __init__(self, scheduler: ServerSimulationScheduler) -> None:
        self._scheduler = scheduler

    def subscribe(
        self, event_type: str, handler: Callable[[DomainEvent], None]
    ) -> None:
        if not isinstance(event_type, str) or not event_type.strip():
            raise ValueError("event_type is required")
        if not callable(handler):
            raise TypeError("event handler must be callable")
        def dispatch(event: Any) -> None:
            handler(DomainEvent.from_wire_payload(event.topic, event.payload))

        # Region-lifetime subscription: runtime unsubscribe would race dispatch.
        self._scheduler.subscribe(event_type, dispatch)

    def publish(self, event: DomainEvent) -> None:
        if not isinstance(event, DomainEvent):
            raise TypeError("events.publish() requires a DomainEvent")
        self._scheduler.publish_domain_event(event.event_type, event.to_wire_payload())


class RegionModuleContext:
    """One Region's registration context and declared capability exchange."""

    def __init__(
        self,
        region_id: str,
        scheduler: ServerSimulationScheduler,
        providers: dict[str, str],
    ) -> None:
        self.region_id = region_id
        self._scheduler = scheduler
        self._providers = providers
        self._services: dict[str, Any] = {}
        self._active_module: str | None = None
        self._active_requires: frozenset[str] = frozenset()
        self._active_provides: frozenset[str] = frozenset()
        self._published: set[str] = set()
        self.events: RegionEventBus = RegionEventBus(scheduler)

    def _activate(self, module: RegionModule) -> None:
        self._active_module = module.module_id
        self._active_requires = frozenset(module.requires)
        self._active_provides = frozenset(module.provides)
        self._published = set()

    def _deactivate(self) -> None:
        self._active_module = None
        self._active_requires = frozenset()
        self._active_provides = frozenset()
        self._published = set()

    def _assert_registering(self) -> None:
        if self._active_module is None:
            raise RuntimeError("registration APIs are only available during module registration")

    def register_system(
        self,
        system_id: str,
        update: Callable[[SimulationContext], None],
        *,
        hz: float | None = None,
        order: int = 0,
        requires: tuple[str, ...] = (),
        before: tuple[str, ...] = (),
        after: tuple[str, ...] = (),
        initialize: Callable[[], None] | None = None,
        shutdown: Callable[[], None] | None = None,
        read_resources: tuple[str, ...] = (),
        write_resources: tuple[str, ...] = (),
        effect_policy: str = EFFECT_POLICY_LOCAL_ONLY,
    ) -> None:
        """Register a system through the stable Region module context."""
        self._assert_registering()
        self._scheduler.register(
            system_id,
            update,
            hz=hz,
            order=order,
            requires=requires,
            before=before,
            after=after,
            initialize=initialize,
            shutdown=shutdown,
            read_resources=read_resources,
            write_resources=write_resources,
            effect_policy=effect_policy,
        )

    def register_resource(
        self, resource_id: str, initial_value: Any, *, owner_system_id: str
    ) -> None:
        """Register one Region-local state resource."""
        self._assert_registering()
        self._scheduler.register_resource(
            resource_id, initial_value, owner_system_id=owner_system_id
        )

    def register_command_handler(
        self,
        command_type: str,
        handler: Callable[..., Any],
        *,
        owner_system_id: str,
        read_resources: tuple[str, ...] = (),
        write_resources: tuple[str, ...] = (),
        cost: Callable[[CommandEnvelope], int],
        effect_policy: str = EFFECT_POLICY_LOCAL_ONLY,
    ) -> None:
        """Register a command handler under its owning gameplay module."""
        self._assert_registering()
        self._scheduler.register_command_handler(
            command_type,
            handler,
            owner_system_id=owner_system_id,
            read_resources=read_resources,
            write_resources=write_resources,
            cost=cost,
            effect_policy=effect_policy,
        )

    def require(self, capability: str) -> Any:
        """Resolve only a capability declared in the active module's requires list."""
        self._assert_registering()
        if capability not in self._active_requires:
            raise RuntimeError(
                f"module {self._active_module!r} did not declare requirement {capability!r}"
            )
        if capability not in self._services:
            provider = self._providers.get(capability)
            raise RuntimeError(
                f"capability {capability!r} from provider {provider!r} "
                "has not been registered"
            )
        return self._services[capability]

    def publish(self, capability: str, service: Any) -> None:
        """Publish a capability owned by the module currently being registered."""
        self._assert_registering()
        if capability not in self._active_provides:
            raise RuntimeError(
                f"module {self._active_module!r} did not declare capability {capability!r}"
            )
        if self._providers.get(capability) != self._active_module:
            raise RuntimeError(
                f"module {self._active_module!r} does not own capability {capability!r}"
            )
        if capability in self._services:
            raise RuntimeError(f"capability {capability!r} is already published")
        self._services[capability] = service
        self._published.add(capability)

    def _validate_publication(self) -> None:
        missing = sorted(self._active_provides - self._published)
        if missing:
            raise RuntimeError(
                f"module {self._active_module!r} did not publish declared capabilities: "
                + ", ".join(missing)
            )


class RegionModuleHost:
    """Install a stable module graph into each Region before Scheduler startup.

    This host owns configuration-time composition only. System initialization,
    recurring execution, and shutdown remain owned by SystemRegistry/Scheduler.
    """

    def __init__(self, modules: Iterable[RegionModuleDefinition] = ()) -> None:
        self._modules: dict[str, RegionModuleDefinition] = {}
        self._ordered: tuple[RegionModuleDefinition, ...] | None = None
        self._providers: dict[str, str] = {}
        self._configured_regions: set[str] = set()
        # Retain instances so a faulty factory cannot evade identity checks via id reuse.
        self._created_instances: list[RegionModule] = []
        for module in modules:
            self.add(module)

    def add(self, module: RegionModuleDefinition) -> None:
        if self._ordered is not None or self._configured_regions:
            raise RuntimeError("Region modules cannot be added after configuration begins")
        if not isinstance(module, RegionModuleDefinition):
            raise RegionModuleRegistrationError(
                "RegionModuleHost accepts RegionModuleDefinition values, not runtime instances"
            )
        module_id = module.module_id
        version = module.version
        requires = module.requires
        provides = module.provides
        if not isinstance(module_id, str) or not module_id.strip():
            raise RegionModuleRegistrationError("module_id must be a non-empty string")
        if module_id in self._modules:
            raise RegionModuleRegistrationError(f"duplicate Region module id: {module_id}")
        if not isinstance(version, str) or not version.strip():
            raise RegionModuleRegistrationError(
                f"Region module {module_id!r} must declare a version"
            )
        if not isinstance(requires, tuple) or not isinstance(provides, tuple):
            raise RegionModuleRegistrationError(
                f"Region module {module_id!r} requires tuple-valued requires and provides"
            )
        for field_name, values in (("requires", requires), ("provides", provides)):
            if any(not isinstance(value, str) or not value.strip() for value in values):
                raise RegionModuleRegistrationError(
                    f"Region module {module_id!r} has an invalid {field_name} capability"
                )
            if len(set(values)) != len(values):
                raise RegionModuleRegistrationError(
                    f"Region module {module_id!r} repeats a {field_name} capability"
                )
        if not callable(module.factory):
            raise RegionModuleRegistrationError(
                f"Region module {module_id!r} must declare a callable factory(region_id)"
            )
        self._modules[module_id] = module

    def _resolve(self) -> tuple[RegionModuleDefinition, ...]:
        if self._ordered is not None:
            return self._ordered

        providers: dict[str, str] = {}
        for module_id, module in self._modules.items():
            for capability in module.provides:
                previous = providers.get(capability)
                if previous is not None:
                    raise RegionModuleRegistrationError(
                        f"capability {capability!r} has multiple providers: "
                        f"{previous!r} and {module_id!r}"
                    )
                providers[capability] = module_id

        dependencies: dict[str, set[str]] = {
            module_id: set() for module_id in self._modules
        }
        dependents: dict[str, set[str]] = {
            module_id: set() for module_id in self._modules
        }
        for module_id, module in self._modules.items():
            for capability in module.requires:
                provider = providers.get(capability)
                if provider is None:
                    raise RegionModuleRegistrationError(
                        f"module {module_id!r} requires missing capability {capability!r}"
                    )
                if provider == module_id:
                    raise RegionModuleRegistrationError(
                        f"module {module_id!r} cannot require its own capability {capability!r}"
                    )
                dependencies[module_id].add(provider)
                dependents[provider].add(module_id)

        ready = sorted(
            module_id for module_id, required in dependencies.items() if not required
        )
        ordered_ids: list[str] = []
        while ready:
            module_id = ready.pop(0)
            ordered_ids.append(module_id)
            for dependent in sorted(dependents[module_id]):
                dependencies[dependent].discard(module_id)
                if (
                    not dependencies[dependent]
                    and dependent not in ordered_ids
                    and dependent not in ready
                ):
                    ready.append(dependent)
            ready.sort()

        if len(ordered_ids) != len(self._modules):
            cyclic = sorted(
                module_id for module_id, required in dependencies.items() if required
            )
            raise RegionModuleRegistrationError(
                "Region module dependency cycle detected: " + ", ".join(cyclic)
            )

        self._providers = providers
        self._ordered = tuple(self._modules[module_id] for module_id in ordered_ids)
        return self._ordered

    def _create_region_instance(
        self, definition: RegionModuleDefinition, region_id: str
    ) -> RegionModule:
        try:
            instance = definition.factory(region_id)
        except Exception as exc:
            raise RegionModuleRegistrationError(
                f"factory for module {definition.module_id!r} failed in Region "
                f"{region_id!r}: {type(exc).__name__}: {exc}"
            ) from exc
        if not callable(getattr(instance, "register", None)):
            raise RegionModuleRegistrationError(
                f"factory for module {definition.module_id!r} did not return "
                "an instance implementing register(context)"
            )
        actual = (
            getattr(instance, "module_id", None),
            getattr(instance, "version", None),
            getattr(instance, "requires", None),
            getattr(instance, "provides", None),
        )
        expected = (
            definition.module_id, definition.version,
            definition.requires, definition.provides,
        )
        if actual != expected:
            raise RegionModuleRegistrationError(
                f"factory for module {definition.module_id!r} returned an instance "
                "whose identity or capability declarations differ from its definition"
            )
        if any(instance is previous for previous in self._created_instances):
            raise RegionModuleRegistrationError(
                f"factory for module {definition.module_id!r} reused a runtime instance; "
                "each Region requires an isolated module object"
            )
        self._created_instances.append(instance)
        return instance

    def configure(
        self, region_id: str, scheduler: ServerSimulationScheduler
    ) -> None:
        """Register every module for one Region before its Scheduler starts."""
        if not isinstance(region_id, str) or not region_id.strip():
            raise ValueError("region_id is required")
        if region_id in self._configured_regions:
            raise RuntimeError(f"Region {region_id!r} modules are already configured")
        ordered = self._resolve()
        context = RegionModuleContext(region_id, scheduler, self._providers)
        for definition in ordered:
            module = self._create_region_instance(definition, region_id)
            context._activate(module)
            try:
                registration_result = module.register(context)
                if inspect.isawaitable(registration_result):
                    close = getattr(registration_result, "close", None)
                    if callable(close):
                        close()
                    raise TypeError("register(context) must be synchronous")
                context._validate_publication()
            except Exception as exc:
                context._deactivate()
                raise RegionModuleRegistrationError(
                    f"failed to register module {module.module_id!r} "
                    f"for Region {region_id!r}: {type(exc).__name__}: {exc}"
                ) from exc
            context._deactivate()
        self._configured_regions.add(region_id)



def build_region_modules() -> tuple[RegionModuleDefinition, ...]:
    """Create immutable gameplay definitions for one ServerMultiRegionRuntime.

    This composition point intentionally returns no domain modules yet. Real
    gameplay responsibilities are added here incrementally after their state,
    command/event contracts, and single-writer ownership have been defined.
    """
    return ()
