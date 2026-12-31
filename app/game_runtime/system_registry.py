"""Dependency ordering and process-local lifecycle for Region systems.

ROLE: validate system declarations and own their dependency-ordered lifecycle.
FLOW: register descriptors before sealing -> validate dependency graph -> initialize
systems in deterministic order -> expose ordered updates to Scheduler -> shut systems
down in reverse lifecycle order.
LEVELS: L1 = deterministic Region execution architecture; L2 = system lifecycle and
execution ordering; L3 = SystemRegistry, SystemDescriptor, and lifecycle states.
STATUS: PARTIAL — dependency validation, deterministic ordering, and serial lifecycle
management are implemented.
NEXT: define system failure isolation and execution-budget policy at the Scheduler
boundary, including explicit behavior for a failed system.
LIMITS: systems execute serially. This registry does not parallelize work, enforce
server-wide capacity, select operation fidelity, or provide recovery. Intervals are
evaluation cadence, not an independent world clock.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
import heapq
import math
from typing import Callable


class SystemLifecycle(str, Enum):
    REGISTERED = "REGISTERED"
    INITIALIZING = "INITIALIZING"
    READY = "READY"
    RUNNING = "RUNNING"
    STOPPING = "STOPPING"
    STOPPED = "STOPPED"
    FAILED = "FAILED"


@dataclass(frozen=True, slots=True)
class SystemDescriptor:
    system_id: str
    update: Callable
    interval_seconds: float
    priority: int = 0
    requires: tuple[str, ...] = ()
    before: tuple[str, ...] = ()
    after: tuple[str, ...] = ()
    initialize: Callable[[], None] | None = None
    shutdown: Callable[[], None] | None = None
    read_resources: tuple[str, ...] = ()
    write_resources: tuple[str, ...] = ()


class SystemRegistryError(RuntimeError):
    """Base error for system registration, graph construction, and lifecycle."""


class SystemInitializationError(SystemRegistryError):
    pass


class SystemShutdownError(SystemRegistryError):
    pass


class SystemRegistry:
    """Builds a stable dependency order and owns system lifecycle transitions.

    The registry is mutable only before seal(). Systems are deliberately not
    executed in parallel; the scheduler invokes the returned order serially.
    """

    def __init__(self) -> None:
        self._descriptors: dict[str, SystemDescriptor] = {}
        self._states: dict[str, SystemLifecycle] = {}
        self._ordered: tuple[SystemDescriptor, ...] | None = None
        self._initialization_order: tuple[SystemDescriptor, ...] | None = None
        self._initialized: list[str] = []
        self._started = False
        self._shutdown = False

    @property
    def sealed(self) -> bool:
        return self._ordered is not None

    def register(
        self,
        system_id: str,
        update: Callable,
        *,
        interval_seconds: float,
        priority: int = 0,
        requires: tuple[str, ...] = (),
        before: tuple[str, ...] = (),
        after: tuple[str, ...] = (),
        initialize: Callable[[], None] | None = None,
        shutdown: Callable[[], None] | None = None,
        read_resources: tuple[str, ...] = (),
        write_resources: tuple[str, ...] = (),
    ) -> None:
        if self.sealed:
            raise SystemRegistryError("system registry is sealed")
        if not isinstance(system_id, str) or not system_id.strip():
            raise ValueError("system_id is required")
        if system_id in self._descriptors:
            raise ValueError(f"duplicate simulation system: {system_id}")
        if not callable(update):
            raise TypeError("system update must be callable")
        if not math.isfinite(interval_seconds) or interval_seconds <= 0:
            raise ValueError("system interval must be finite and positive")
        if isinstance(priority, bool) or not isinstance(priority, int):
            raise ValueError("system priority must be an integer")
        if any(not callable(callback) for callback in (initialize, shutdown) if callback is not None):
            raise TypeError("system lifecycle callbacks must be callable")
        normalized: dict[str, tuple[str, ...]] = {}
        for name, values in (("requires", requires), ("before", before), ("after", after)):
            if isinstance(values, str):
                raise TypeError(f"{name} must be a sequence of system IDs, not a string")
            items = tuple(values)
            if any(not isinstance(item, str) or not item.strip() for item in items):
                raise ValueError(f"{name} contains an invalid system ID")
            if len(set(items)) != len(items):
                raise ValueError(f"{name} contains duplicate system IDs")
            if system_id in items:
                raise ValueError(f"system {system_id} cannot depend on or order itself")
            normalized[name] = items

        resource_access: dict[str, tuple[str, ...]] = {}
        for name, values in (("read_resources", read_resources), ("write_resources", write_resources)):
            if isinstance(values, str):
                raise TypeError(f"{name} must be a sequence of resource IDs, not a string")
            items = tuple(values)
            if any(not isinstance(item, str) or not item.strip() for item in items):
                raise ValueError(f"{name} contains an invalid resource ID")
            if len(set(items)) != len(items):
                raise ValueError(f"{name} contains duplicate resource IDs")
            resource_access[name] = items

        self._descriptors[system_id] = SystemDescriptor(
            system_id=system_id,
            update=update,
            interval_seconds=float(interval_seconds),
            priority=priority,
            requires=normalized["requires"],
            before=normalized["before"],
            after=normalized["after"],
            initialize=initialize,
            shutdown=shutdown,
            read_resources=resource_access["read_resources"],
            write_resources=resource_access["write_resources"],
        )
        self._states[system_id] = SystemLifecycle.REGISTERED

    def unregister(self, system_id: str) -> bool:
        if self.sealed:
            raise SystemRegistryError("system registry is sealed")
        if system_id not in self._descriptors:
            return False
        self._descriptors.pop(system_id)
        self._states.pop(system_id, None)
        return True

    # Build separate dependency orders for initialization and recurring updates.
    def seal(self) -> tuple[SystemDescriptor, ...]:
        if self._ordered is not None:
            return self._ordered

        update_graph: dict[str, set[str]] = {
            system_id: set() for system_id in self._descriptors
        }
        update_indegree = {system_id: 0 for system_id in self._descriptors}
        init_graph: dict[str, set[str]] = {
            system_id: set() for system_id in self._descriptors
        }
        init_indegree = {system_id: 0 for system_id in self._descriptors}

        def add_edge(
            graph: dict[str, set[str]],
            indegree: dict[str, int],
            source: str,
            target: str,
            owner: str,
            relation: str,
        ) -> None:
            if source not in self._descriptors:
                raise SystemRegistryError(
                    f"system {owner} references missing system {source} via {relation}"
                )
            if target not in self._descriptors:
                raise SystemRegistryError(
                    f"system {owner} references missing system {target} via {relation}"
                )
            if target not in graph[source]:
                graph[source].add(target)
                indegree[target] += 1

        for system_id, descriptor in self._descriptors.items():
            for dependency in descriptor.requires:
                add_edge(
                    update_graph, update_indegree, dependency, system_id,
                    system_id, "requires",
                )
                add_edge(
                    init_graph, init_indegree, dependency, system_id,
                    system_id, "requires",
                )
            for target in descriptor.before:
                add_edge(
                    update_graph, update_indegree, system_id, target,
                    system_id, "before",
                )
            for source in descriptor.after:
                add_edge(
                    update_graph, update_indegree, source, system_id,
                    system_id, "after",
                )

        def topological_order(
            graph: dict[str, set[str]],
            indegree: dict[str, int],
            graph_name: str,
        ) -> tuple[SystemDescriptor, ...]:
            ready: list[tuple[int, str]] = []
            for system_id, degree in indegree.items():
                if degree == 0:
                    heapq.heappush(
                        ready, (self._descriptors[system_id].priority, system_id)
                    )

            ordered_ids: list[str] = []
            while ready:
                _, system_id = heapq.heappop(ready)
                ordered_ids.append(system_id)
                for target in sorted(graph[system_id]):
                    indegree[target] -= 1
                    if indegree[target] == 0:
                        heapq.heappush(
                            ready, (self._descriptors[target].priority, target)
                        )

            if len(ordered_ids) != len(self._descriptors):
                cycle_nodes = sorted(
                    system_id for system_id, degree in indegree.items() if degree > 0
                )
                raise SystemRegistryError(
                    f"{graph_name} dependency cycle detected among: "
                    + ", ".join(cycle_nodes)
                )
            return tuple(self._descriptors[system_id] for system_id in ordered_ids)

        self._initialization_order = topological_order(
            init_graph, init_indegree, "system initialization"
        )
        self._ordered = topological_order(
            update_graph, update_indegree, "system update"
        )
        return self._ordered

    # Initialize in dependency order; on failure, unwind initialized systems in reverse.
    def initialize(self) -> None:
        self.seal()
        ordered = self._initialization_order or ()
        if self._initialized or self._started:
            return
        if self._shutdown:
            raise SystemRegistryError("system registry has been shut down")
        try:
            for descriptor in ordered:
                system_id = descriptor.system_id
                self._states[system_id] = SystemLifecycle.INITIALIZING
                if descriptor.initialize is not None:
                    descriptor.initialize()
                self._states[system_id] = SystemLifecycle.READY
                self._initialized.append(system_id)
        except Exception as exc:
            self._states[system_id] = SystemLifecycle.FAILED
            cleanup_errors: list[str] = []
            failed_descriptor = self._descriptors[system_id]
            if failed_descriptor.shutdown is not None:
                try:
                    failed_descriptor.shutdown()
                except Exception as cleanup_exc:
                    cleanup_errors.append(
                        f"{system_id}: {type(cleanup_exc).__name__}: {cleanup_exc}"
                    )
            for initialized_id in reversed(self._initialized):
                initialized = self._descriptors[initialized_id]
                self._states[initialized_id] = SystemLifecycle.STOPPING
                try:
                    if initialized.shutdown is not None:
                        initialized.shutdown()
                    self._states[initialized_id] = SystemLifecycle.STOPPED
                except Exception as cleanup_exc:
                    self._states[initialized_id] = SystemLifecycle.FAILED
                    cleanup_errors.append(
                        f"{initialized_id}: {type(cleanup_exc).__name__}: {cleanup_exc}"
                    )
            self._initialized.clear()
            self._shutdown = True
            detail = f"{type(exc).__name__}: {exc}"
            if cleanup_errors:
                detail += "; rollback cleanup errors: " + "; ".join(cleanup_errors)
            raise SystemInitializationError(
                f"failed to initialize system {system_id}: {detail}"
            ) from exc

    def start(self) -> None:
        if self._shutdown:
            raise SystemRegistryError("system registry has been shut down")
        if self._started:
            failed = [
                system_id for system_id, state in self._states.items()
                if state != SystemLifecycle.RUNNING
            ]
            if failed:
                raise SystemRegistryError(
                    "system registry is not healthy; non-running systems: "
                    + ", ".join(sorted(failed))
                )
            return
        self.initialize()
        for system_id in self._initialized:
            self._states[system_id] = SystemLifecycle.RUNNING
        self._started = True

    def mark_failed(self, system_id: str) -> None:
        if system_id in self._states:
            self._states[system_id] = SystemLifecycle.FAILED

    # Shutdown only systems that reached initialization, in reverse dependency order.
    def shutdown(self) -> None:
        if self._shutdown:
            return
        errors: list[str] = []
        for system_id in reversed(self._initialized):
            descriptor = self._descriptors[system_id]
            if self._states[system_id] == SystemLifecycle.STOPPED:
                continue
            self._states[system_id] = SystemLifecycle.STOPPING
            try:
                if descriptor.shutdown is not None:
                    descriptor.shutdown()
                self._states[system_id] = SystemLifecycle.STOPPED
            except Exception as exc:
                self._states[system_id] = SystemLifecycle.FAILED
                errors.append(f"{system_id}: {type(exc).__name__}: {exc}")
        self._initialized.clear()
        self._shutdown = True
        if errors:
            raise SystemShutdownError("system shutdown failures: " + "; ".join(errors))

    def ordered_systems(self) -> tuple[SystemDescriptor, ...]:
        return self.seal()

    def registered_systems(self) -> tuple[SystemDescriptor, ...]:
        """Return descriptors without sealing or validating the registry."""
        return tuple(self._descriptors.values())

    def states(self) -> dict[str, str]:
        return {system_id: state.value for system_id, state in self._states.items()}
