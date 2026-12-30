"""Capability-scoped access to Scheduler-owned in-memory state resources.

ROLE: declare one owning system per resource and grant scoped read/write
capabilities to systems during their update callbacks.
FLOW: register values -> validate ownership/declarations at seal -> create a
short-lived access token for each system callback -> copy values at boundaries.
TODO: add a transaction boundary that stages multiple resource replacements and
publishes them atomically; command handlers must receive declared owner-scoped
capabilities rather than mutate captured state. Later measure copy cost and define schemas.
LEVELS: L1 single-writer authoritative state → L2 scheduler-owned resource access. (see docs/architecture/server-runtime-implementation-roadmap.md).
NEXT: Stage 2 — provide staged multi-resource mutation for declared command capabilities; Stage 5 later classifies durability.
"""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from typing import Any, Callable, Iterable


class ResourceRegistryError(RuntimeError):
    """Invalid resource ownership or access declaration."""


@dataclass(frozen=True, slots=True)
class ResourceDescriptor:
    resource_id: str
    owner_system_id: str


class SystemResourceAccess:
    """A system-scoped capability; values never escape the registry by reference."""

    def __init__(
        self,
        resource_id: str,
        *,
        can_read: bool,
        can_write: bool,
        owner_system_id: str,
        system_id: str,
        access_token: object,
        read_value: Callable[[str], Any],
        update_value: Callable[[str, Callable[[Any], Any]], Any],
        assert_active: Callable[[str, object], None],
    ) -> None:
        self._resource_id = resource_id
        self._can_read = can_read
        self._can_write = can_write
        self._owner_system_id = owner_system_id
        self._system_id = system_id
        self._access_token = access_token
        self._read_value = read_value
        self._update_value = update_value
        self._assert_active = assert_active

    def read(self) -> Any:
        if not self._can_read:
            raise PermissionError(
                f"system {self._system_id} has no read access to {self._resource_id}"
            )
        self._assert_active(self._system_id, self._access_token)
        return self._read_value(self._resource_id)

    def update(self, updater: Callable[[Any], Any]) -> Any:
        if not self._can_write or self._system_id != self._owner_system_id:
            raise PermissionError(
                f"system {self._system_id} does not own writable resource {self._resource_id}"
            )
        if not callable(updater):
            raise TypeError("resource updater must be callable")
        self._assert_active(self._system_id, self._access_token)
        return self._update_value(self._resource_id, updater)


class ResourceRegistry:
    """Stores resources and grants declared read/owner-write capabilities.

    Read and update operations copy values at the boundary. Callers therefore
    cannot mutate registry state by retaining a reference returned by read().
    """

    def __init__(self) -> None:
        self._values: dict[str, Any] = {}
        self._descriptors: dict[str, ResourceDescriptor] = {}
        self._sealed = False

    @property
    def sealed(self) -> bool:
        return self._sealed

    def register(self, resource_id: str, initial_value: Any, *, owner_system_id: str) -> None:
        if self._sealed:
            raise ResourceRegistryError("resource registry is sealed")
        if not isinstance(resource_id, str) or not resource_id.strip():
            raise ValueError("resource_id is required")
        if not isinstance(owner_system_id, str) or not owner_system_id.strip():
            raise ValueError("owner_system_id is required")
        if resource_id in self._descriptors:
            raise ValueError(f"duplicate simulation resource: {resource_id}")
        try:
            stored_value = deepcopy(initial_value)
        except Exception as exc:
            raise TypeError(f"resource {resource_id} cannot be isolated by deepcopy") from exc
        self._values[resource_id] = stored_value
        self._descriptors[resource_id] = ResourceDescriptor(resource_id, owner_system_id)

    # Validate that every resource has exactly one declared writer: its owner system.
    def seal(self, systems: Iterable[Any]) -> None:
        if self._sealed:
            return
        descriptors = {system.system_id: system for system in systems}
        declared_writers: dict[str, list[str]] = {}
        for system in descriptors.values():
            for resource_id in (*system.read_resources, *system.write_resources):
                if resource_id not in self._descriptors:
                    raise ResourceRegistryError(
                        f"system {system.system_id} references missing resource {resource_id}"
                    )
            for resource_id in system.write_resources:
                declared_writers.setdefault(resource_id, []).append(system.system_id)

        for resource_id, resource in self._descriptors.items():
            if resource.owner_system_id not in descriptors:
                raise ResourceRegistryError(
                    f"resource {resource_id} has missing owner system {resource.owner_system_id}"
                )
            writers = declared_writers.get(resource_id, [])
            if writers != [resource.owner_system_id]:
                raise ResourceRegistryError(
                    f"resource {resource_id} must have exactly one writer, its owner "
                    f"{resource.owner_system_id}; declared writers: {', '.join(writers) or 'none'}"
                )
        self._sealed = True

    def access_for(
        self,
        system: Any,
        *,
        read_value: Callable[[str], Any],
        update_value: Callable[[str, Callable[[Any], Any]], Any],
        assert_active: Callable[[str, object], None],
        access_token: object,
    ) -> dict[str, SystemResourceAccess]:
        if not self._sealed:
            raise ResourceRegistryError("resource registry must be sealed before access")
        access: dict[str, SystemResourceAccess] = {}
        readable = set(system.read_resources) | set(system.write_resources)
        writable = set(system.write_resources)
        for resource_id, descriptor in self._descriptors.items():
            if resource_id not in readable and resource_id not in writable:
                continue
            access[resource_id] = SystemResourceAccess(
                resource_id,
                can_read=resource_id in readable,
                can_write=resource_id in writable,
                owner_system_id=descriptor.owner_system_id,
                system_id=system.system_id,
                access_token=access_token,
                read_value=read_value,
                update_value=update_value,
                assert_active=assert_active,
            )
        return access

    def read_value(self, resource_id: str) -> Any:
        try:
            return deepcopy(self._values[resource_id])
        except KeyError as exc:
            raise ResourceRegistryError(f"unknown resource: {resource_id}") from exc

    # Update a detached copy and publish it only after the replacement can be copied.
    # TODO: benchmark deep-copy cost and define serializable schemas for durable resources.
    def update_value(self, resource_id: str, updater: Callable[[Any], Any]) -> Any:
        if resource_id not in self._values:
            raise ResourceRegistryError(f"unknown resource: {resource_id}")
        working_copy = deepcopy(self._values[resource_id])
        replacement = updater(working_copy)
        if replacement is not None:
            working_copy = replacement
        try:
            committed_copy = deepcopy(working_copy)
        except Exception as exc:
            raise TypeError(f"updated resource {resource_id} cannot be isolated by deepcopy") from exc
        self._values[resource_id] = committed_copy
        return deepcopy(committed_copy)

    def diagnostics(self) -> dict[str, Any]:
        return {
            "sealed": self._sealed,
            "resources": {
                resource_id: {"owner_system_id": descriptor.owner_system_id}
                for resource_id, descriptor in sorted(self._descriptors.items())
            },
        }
