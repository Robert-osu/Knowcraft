"""Capability-scoped access to Scheduler-owned in-memory Region state.

ROLE: own Region-local resource values and enforce declared system/command access.
FLOW: register each resource with one owning system or command-only owner ->
issue scoped capabilities -> stage command replacements -> publish declared writes
only after authoritative commit.
LEVELS: L1 = single-writer Region state architecture; L2 = system/resource access and
in-process mutation boundary; L3 = ResourceRegistry and scoped access capabilities.
STATUS: PARTIAL — scoped access and post-commit publication are implemented; one
resource owner may be a scheduled system, a command-only module, or both. Scheduler
requires explicit Outbox-only policy declarations for durable callbacks.
NEXT: classify domain state as exact-durable, checkpointed, or ephemeral and define
serializable resource schemas for durable state.
LIMITS: registry is an in-memory publication boundary, not durable storage. Captured
mutable references and external side effects remain outside rollback; policy declarations
are not a Python sandbox and require callback/dependency review. Remote Worker results
must return to the authoritative Owner for validation and commit.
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


class CommandResourceAccess:
    """Transaction-scoped capability for one declared command resource."""

    def __init__(
        self, transaction: "CommandResourceTransaction", resource_id: str,
        *, can_read: bool, can_write: bool,
    ) -> None:
        self._transaction = transaction
        self._resource_id = resource_id
        self._can_read = can_read
        self._can_write = can_write

    def read(self) -> Any:
        if not self._can_read:
            raise PermissionError(f"command has no read access to {self._resource_id}")
        self._transaction.assert_active()
        return self._transaction.read(self._resource_id)

    def update(self, updater: Callable[[Any], Any]) -> Any:
        if not self._can_write:
            raise PermissionError(f"command has no write access to {self._resource_id}")
        if not callable(updater):
            raise TypeError("resource updater must be callable")
        self._transaction.assert_active()
        return self._transaction.update(self._resource_id, updater)


class CommandResourceTransaction:
    """Stages declared resource changes and publishes them as one registry update.

    The transaction is valid only inside its owning Scheduler command callback.
    It never exposes a mutable registry value; every read/update crosses a copy
    boundary. All replacements are copied successfully before the registry is
    changed, so preparation failures leave every resource untouched.
    """

    def __init__(
        self, registry: "ResourceRegistry", *, owner_system_id: str,
        read_resources: Iterable[str], write_resources: Iterable[str],
        assert_active: Callable[[], None],
    ) -> None:
        self._registry = registry
        self.owner_system_id = owner_system_id
        self._read_resources = frozenset(read_resources) | frozenset(write_resources)
        self._write_resources = frozenset(write_resources)
        self._assert_active_callback = assert_active
        self._staged: dict[str, Any] = {}
        self._closed = False
        self._prepared: dict[str, Any] | None = None

    def assert_active(self) -> None:
        if self._closed:
            raise RuntimeError("command resource transaction is closed")
        self._assert_active_callback()

    def access_map(self) -> dict[str, CommandResourceAccess]:
        self.assert_active()
        return {
            resource_id: CommandResourceAccess(
                self, resource_id,
                can_read=resource_id in self._read_resources,
                can_write=resource_id in self._write_resources,
            )
            for resource_id in sorted(self._read_resources | self._write_resources)
        }

    def read(self, resource_id: str) -> Any:
        self.assert_active()
        if resource_id not in self._read_resources:
            raise PermissionError(f"command has no read access to {resource_id}")
        value = (
            self._staged[resource_id]
            if resource_id in self._staged
            else self._registry.read_value(resource_id)
        )
        return deepcopy(value)

    def update(self, resource_id: str, updater: Callable[[Any], Any]) -> Any:
        self.assert_active()
        if self._prepared is not None:
            raise RuntimeError("command resource transaction is already prepared")
        if resource_id not in self._write_resources:
            raise PermissionError(f"command has no write access to {resource_id}")
        working = deepcopy(
            self._staged[resource_id]
            if resource_id in self._staged
            else self._registry.read_value(resource_id)
        )
        replacement = updater(working)
        if replacement is not None:
            working = replacement
        try:
            staged_copy = deepcopy(working)
            result = deepcopy(staged_copy)
        except Exception as exc:
            raise TypeError(
                f"updated resource {resource_id} cannot be isolated by deepcopy"
            ) from exc
        self._staged[resource_id] = staged_copy
        return result

    def prepare(self) -> dict[str, Any]:
        """Freeze replacements and return a detached snapshot for a commit adapter.

        Preparation does not publish state or imply durable persistence. The
        caller must complete the authoritative PostgreSQL transaction first:
        fence validation + Region state/version + COMPLETED receipt + domain events
        + outbox must commit together before calling commit() to publish locally.
        This object is only a staging buffer; do not turn it into a second
        transaction manager or treat its commit() as a durable acknowledgement.
        """
        self.assert_active()
        if self._prepared is None:
            try:
                self._prepared = deepcopy(self._staged)
            except Exception as exc:
                raise TypeError("command transaction could not prepare resource commit") from exc
        return deepcopy(self._prepared)

    def commit(self) -> None:
        """Publish prepared replacements to the local registry only."""
        self.assert_active()
        if self._prepared is None:
            self.prepare()
        assert self._prepared is not None
        self._registry._commit_values(self._prepared)
        self._closed = True
        self._staged.clear()
        self._prepared = None

    def rollback(self) -> None:
        self._staged.clear()
        self._prepared = None
        self._closed = True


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

    def snapshot_values(self) -> dict[str, Any]:
        """Return a detached JSON-ready view of all registered resources."""
        try:
            return deepcopy(self._values)
        except Exception as exc:
            raise TypeError("resource registry snapshot cannot be isolated") from exc

    def restore_values(self, values: dict[str, Any]) -> None:
        """Restore an exact resource snapshot before the registry is sealed."""
        if self._sealed:
            raise ResourceRegistryError("cannot restore a sealed resource registry")
        if not isinstance(values, dict):
            raise TypeError("persisted Region state must be a resource mapping")
        registered = set(self._descriptors)
        persisted = set(values)
        if registered != persisted:
            missing = sorted(registered - persisted)
            unknown = sorted(persisted - registered)
            raise ResourceRegistryError(
                f"persisted Region resource schema mismatch; missing={missing}, unknown={unknown}"
            )
        try:
            restored = deepcopy(values)
        except Exception as exc:
            raise TypeError("persisted Region state cannot be isolated") from exc
        self._values = restored

    def restore_committed_values(self, values: dict[str, Any]) -> None:
        """Publish an exact DB-committed snapshot into a sealed Region registry.

        This is reserved for Scheduler recovery/transfer publication after the
        authoritative PostgreSQL transaction has committed. It is not a command
        transaction and does not grant callers direct resource mutation access.
        """
        if not self._sealed:
            raise ResourceRegistryError("committed restore requires a sealed resource registry")
        if not isinstance(values, dict):
            raise TypeError("persisted Region state must be a resource mapping")
        registered = set(self._descriptors)
        persisted = set(values)
        if registered != persisted:
            missing = sorted(registered - persisted)
            unknown = sorted(persisted - registered)
            raise ResourceRegistryError(
                f"persisted Region resource schema mismatch; missing={missing}, unknown={unknown}"
            )
        try:
            restored = deepcopy(values)
        except Exception as exc:
            raise TypeError("committed Region state cannot be isolated") from exc
        self._values = restored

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

    # Every resource has one owning principal. It may be a scheduled system,
    # command-only module, or both; command-only resources do not need fake tick systems.
    def seal(
        self,
        systems: Iterable[Any],
        command_writers: Iterable[tuple[str, Iterable[str]]] = (),
    ) -> None:
        if self._sealed:
            return
        descriptors = {system.system_id: system for system in systems}
        system_writers: dict[str, list[str]] = {}
        command_writer_ids: dict[str, list[str]] = {}
        for system in descriptors.values():
            for resource_id in (*system.read_resources, *system.write_resources):
                if resource_id not in self._descriptors:
                    raise ResourceRegistryError(
                        f"system {system.system_id} references missing resource {resource_id}"
                    )
            for resource_id in system.write_resources:
                system_writers.setdefault(resource_id, []).append(system.system_id)

        for owner_id, resource_ids in command_writers:
            if not isinstance(owner_id, str) or not owner_id.strip():
                raise ResourceRegistryError("command resource owner must be non-empty")
            for resource_id in resource_ids:
                if resource_id not in self._descriptors:
                    raise ResourceRegistryError(
                        f"command owner {owner_id} references missing resource {resource_id}"
                    )
                command_writer_ids.setdefault(resource_id, []).append(owner_id)

        for resource_id, resource in self._descriptors.items():
            owners = (
                system_writers.get(resource_id, [])
                + command_writer_ids.get(resource_id, [])
            )
            if not owners or any(owner != resource.owner_system_id for owner in owners):
                raise ResourceRegistryError(
                    f"resource {resource_id} must be written only by its owner "
                    f"{resource.owner_system_id}; declared writers: "
                    f"{', '.join(owners) or 'none'}"
                )
            if (
                resource.owner_system_id in descriptors
                and system_writers.get(resource_id, []) != [resource.owner_system_id]
            ):
                raise ResourceRegistryError(
                    f"resource {resource_id} must have exactly one scheduled writer, "
                    f"its owner {resource.owner_system_id}"
                )
            if (
                resource.owner_system_id not in descriptors
                and system_writers.get(resource_id)
            ):
                raise ResourceRegistryError(
                    f"resource {resource_id} has scheduled writers but no owner system"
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

    def validate_command_access(
        self, owner_system_id: str, read_resources: Iterable[str],
        write_resources: Iterable[str], *, known_system_ids: Iterable[str] = (),
    ) -> None:
        """Validate a command principal and its declared resource scope.

        A principal may be a scheduled system or a command-only module that owns
        at least one registered resource. Command-only owners are not required to
        register an artificial periodic system.
        """
        known_owners = {descriptor.owner_system_id for descriptor in self._descriptors.values()}
        if owner_system_id not in set(known_system_ids) and owner_system_id not in known_owners:
            raise ResourceRegistryError(
                f"command handler references unknown owner principal {owner_system_id}"
            )
        for resource_id in (*tuple(read_resources), *tuple(write_resources)):
            if resource_id not in self._descriptors:
                raise ResourceRegistryError(
                    f"command handler {owner_system_id} references missing resource {resource_id}"
                )
        for resource_id in write_resources:
            descriptor = self._descriptors[resource_id]
            if descriptor.owner_system_id != owner_system_id:
                raise ResourceRegistryError(
                    f"command handler {owner_system_id} cannot write {resource_id}; "
                    f"owner is {descriptor.owner_system_id}"
                )

    def _commit_values(self, replacements: dict[str, Any]) -> None:
        if not self._sealed:
            raise ResourceRegistryError("resource registry must be sealed before commit")
        if any(resource_id not in self._values for resource_id in replacements):
            raise ResourceRegistryError("command transaction contains an unknown resource")
        self._values.update(replacements)

    def read_value(self, resource_id: str) -> Any:
        try:
            return deepcopy(self._values[resource_id])
        except KeyError as exc:
            raise ResourceRegistryError(f"unknown resource: {resource_id}") from exc

    # Update a detached copy and publish it only after the replacement can be copied.
    # TODO: benchmark deep-copy cost under representative workloads (Stage 5 in the
    # runtime roadmap) and define serializable schemas for durable resources.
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

    def command_transaction(
        self, *, owner_system_id: str, read_resources: Iterable[str],
        write_resources: Iterable[str], assert_active: Callable[[], None],
    ) -> CommandResourceTransaction:
        if not self._sealed:
            raise ResourceRegistryError("resource registry must be sealed before command execution")
        reads = tuple(read_resources)
        writes = tuple(write_resources)
        self.validate_command_access(owner_system_id, reads, writes)
        return CommandResourceTransaction(
            self, owner_system_id=owner_system_id, read_resources=reads,
            write_resources=writes, assert_active=assert_active,
        )

    def diagnostics(self) -> dict[str, Any]:
        return {
            "sealed": self._sealed,
            "resources": {
                resource_id: {"owner_system_id": descriptor.owner_system_id}
                for resource_id, descriptor in sorted(self._descriptors.items())
            },
        }
