"""Application-level module contracts, dependency resolution, and lifecycle hosting.

ROLE: provide one composition boundary for independently connectable application modules.
FLOW: register modules -> validate capability providers and requirements -> resolve a
stable dependency order -> start modules -> roll back partial startup or stop in reverse.
LEVELS: L1 = application composition and subsystem isolation; L2 = module registration,
capability contracts, dependency graph, and lifecycle; L3 = ApplicationModuleHost.
STATUS: IMPLEMENTED IN SOURCE — generic host and capability registry are present.
NEXT: run the focused contract suite when verification is authorized; migrate additional subsystems incrementally.
LIMITS: this host manages in-process modules only; it is not a plugin sandbox, process
supervisor, distributed service registry, or permission boundary.
"""
from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any, Protocol


class ApplicationModule(Protocol):
    """Public contract implemented by an application module."""

    module_id: str
    version: str
    requires: tuple[str, ...]
    provides: tuple[str, ...]

    async def start(self, context: "ModuleContext") -> None: ...

    async def stop(self, context: "ModuleContext") -> None: ...


@dataclass(slots=True)
class ModuleContext:
    """Shared capability registry; modules publish only declared capabilities."""

    _providers: dict[str, str] = field(default_factory=dict)
    _services: dict[str, Any] = field(default_factory=dict)
    _active_module: str | None = None
    _active_capabilities: frozenset[str] = frozenset()
    _publishing_enabled: bool = False

    def _activate(
        self, module_id: str, capabilities: Iterable[str], *, allow_publish: bool = True
    ) -> None:
        self._active_module = module_id
        self._active_capabilities = frozenset(capabilities)
        self._publishing_enabled = allow_publish

    def _deactivate(self) -> None:
        self._active_module = None
        self._active_capabilities = frozenset()
        self._publishing_enabled = False

    def publish(self, capability: str, service: Any) -> None:
        """Publish a service owned by the module whose lifecycle is currently running."""
        if self._active_module is None or not self._publishing_enabled:
            raise RuntimeError("capabilities can only be published during module startup")
        if capability not in self._active_capabilities:
            raise RuntimeError(
                f"module {self._active_module!r} did not declare {capability!r}"
            )
        owner = self._providers.get(capability)
        if owner != self._active_module:
            raise RuntimeError(f"module {self._active_module!r} does not own {capability!r}")
        if capability in self._services:
            raise RuntimeError(f"capability {capability!r} is already published")
        self._services[capability] = service

    def require(self, capability: str) -> Any:
        """Return a started capability or fail with an actionable error."""
        if capability not in self._services:
            raise RuntimeError(f"required capability {capability!r} is not available")
        return self._services[capability]

    def get(self, capability: str, default: Any = None) -> Any:
        """Read an optional capability without turning absence into an error."""
        return self._services.get(capability, default)

    def _unpublish(self, module_id: str) -> None:
        for capability, owner in tuple(self._providers.items()):
            if owner == module_id:
                self._services.pop(capability, None)


class ModuleRegistrationError(ValueError):
    """Raised when module identity, capability ownership, or dependencies are invalid."""


class ApplicationModuleHost:
    """Resolve and manage an application-local graph of lifecycle-managed modules."""

    def __init__(self) -> None:
        self.context = ModuleContext()
        self._modules: dict[str, ApplicationModule] = {}
        self._ordered: tuple[ApplicationModule, ...] = ()
        self._started: list[ApplicationModule] = []
        self._state = "new"

    @property
    def state(self) -> str:
        return self._state

    def add(self, module: ApplicationModule) -> None:
        if self._state != "new":
            raise RuntimeError("modules can only be registered before host startup")
        module_id = getattr(module, "module_id", None)
        version = getattr(module, "version", None)
        requires = getattr(module, "requires", None)
        provides = getattr(module, "provides", None)
        if not isinstance(module_id, str) or not module_id.strip():
            raise ModuleRegistrationError("module_id must be a non-empty string")
        if module_id in self._modules:
            raise ModuleRegistrationError(f"duplicate module id: {module_id}")
        if not isinstance(version, str) or not version.strip():
            raise ModuleRegistrationError(f"module {module_id!r} must declare a version")
        if not isinstance(requires, tuple) or not isinstance(provides, tuple):
            raise ModuleRegistrationError(
                f"module {module_id!r} requires tuple-valued requires and provides"
            )
        for field_name, values in (("requires", requires), ("provides", provides)):
            if any(not isinstance(value, str) or not value.strip() for value in values):
                raise ModuleRegistrationError(
                    f"module {module_id!r} has an invalid {field_name} capability"
                )
            if len(set(values)) != len(values):
                raise ModuleRegistrationError(
                    f"module {module_id!r} repeats a {field_name} capability"
                )
        if not callable(getattr(module, "start", None)) or not callable(
            getattr(module, "stop", None)
        ):
            raise ModuleRegistrationError(
                f"module {module_id!r} must implement async start() and stop()"
            )
        self._modules[module_id] = module

    def _resolve(self) -> tuple[ApplicationModule, ...]:
        providers: dict[str, str] = {}
        for module_id, module in self._modules.items():
            for capability in module.provides:
                previous = providers.get(capability)
                if previous is not None:
                    raise ModuleRegistrationError(
                        f"capability {capability!r} has multiple providers: "
                        f"{previous!r} and {module_id!r}"
                    )
                providers[capability] = module_id

        dependencies: dict[str, set[str]] = {module_id: set() for module_id in self._modules}
        dependents: dict[str, set[str]] = {module_id: set() for module_id in self._modules}
        for module_id, module in self._modules.items():
            for capability in module.requires:
                provider = providers.get(capability)
                if provider is None:
                    raise ModuleRegistrationError(
                        f"module {module_id!r} requires missing capability {capability!r}"
                    )
                if provider == module_id:
                    raise ModuleRegistrationError(
                        f"module {module_id!r} cannot require its own capability {capability!r}"
                    )
                dependencies[module_id].add(provider)
                dependents[provider].add(module_id)

        ready = sorted(module_id for module_id, deps in dependencies.items() if not deps)
        ordered_ids: list[str] = []
        while ready:
            module_id = ready.pop(0)
            ordered_ids.append(module_id)
            for dependent in sorted(dependents[module_id]):
                dependencies[dependent].discard(module_id)
                if not dependencies[dependent] and dependent not in ordered_ids and dependent not in ready:
                    ready.append(dependent)
            ready.sort()

        if len(ordered_ids) != len(self._modules):
            cyclic = sorted(module_id for module_id, deps in dependencies.items() if deps)
            raise ModuleRegistrationError(
                "module dependency cycle detected: " + ", ".join(cyclic)
            )

        self.context._providers = providers
        return tuple(self._modules[module_id] for module_id in ordered_ids)

    async def start(self) -> None:
        if self._state != "new":
            raise RuntimeError(f"module host cannot start from state {self._state!r}")
        self._state = "starting"
        try:
            self._ordered = self._resolve()
            for module in self._ordered:
                self.context._activate(module.module_id, module.provides)
                # Track before calling start so partial startup is also rolled back.
                self._started.append(module)
                try:
                    await module.start(self.context)
                    missing = [
                        capability for capability in module.provides
                        if capability not in self.context._services
                    ]
                    if missing:
                        raise RuntimeError(
                            f"module {module.module_id!r} did not publish declared "
                            f"capabilities: {', '.join(missing)}"
                        )
                finally:
                    self.context._deactivate()
            self._state = "running"
        except BaseException:
            self._state = "rolling_back"
            await self._stop_started(suppress_errors=True)
            self._state = "failed"
            raise

    async def _stop_started(self, *, suppress_errors: bool) -> None:
        errors: list[BaseException] = []
        while self._started:
            module = self._started.pop()
            self.context._activate(module.module_id, module.provides, allow_publish=False)
            try:
                await module.stop(self.context)
            except BaseException as error:
                errors.append(error)
            finally:
                self.context._deactivate()
                self.context._unpublish(module.module_id)
        if errors and not suppress_errors:
            raise errors[0]

    async def stop(self) -> None:
        if self._state == "stopped":
            return
        if self._state == "new":
            self._state = "stopped"
            return
        self._state = "stopping"
        try:
            await self._stop_started(suppress_errors=False)
        except BaseException:
            self._state = "failed"
            raise
        self._state = "stopped"

    def diagnostics(self) -> dict[str, Any]:
        return {
            "state": self._state,
            "registered_modules": [module.module_id for module in self._ordered]
            if self._ordered else list(self._modules),
            "started_modules": [module.module_id for module in self._started],
            "published_capabilities": sorted(self.context._services),
        }
