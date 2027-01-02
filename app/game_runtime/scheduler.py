"""Authoritative in-process Scheduler for one Region.

Durable callback policy: in PostgreSQL mode every command handler and autonomous
system update must declare ``effect_policy='outbox_only'``. This is a fail-closed
registration contract, not a Python sandbox: callback code must still be reviewed
for captured mutable state and direct external I/O. Guaranteed external effects
must be represented as committed domain events and delivered by an Outbox consumer.

ROLE: own one Region's bounded command admission, tick execution, system ordering,
event dispatch, and Scheduler-local state mutation.
FLOW: persist command envelopes before bounded queue admission -> select work using
local DRR and per-tick budgets -> execute commands and autonomous systems serially ->
atomically commit Region state, execution receipt, events, and outbox in PostgreSQL ->
publish prepared in-memory replacements only after COMMIT.
LEVELS: L1 = authoritative Region execution architecture; L2 = scheduling, command
admission, tick execution, and commit coordination; L3 = ServerSimulationScheduler.
STATUS: PARTIAL — bounded fair scheduling, command-owned Region resources, PostgreSQL command/autonomous commits,
pending-command restoration, durable status projection, local event dispatch, committed
snapshot publication at suspended tick boundaries, and a transaction-bound domain-event
publication API are implemented.
NEXT: add crash-recovery orchestration for a committed transfer whose local snapshot
publication was interrupted; connect authoritative bot assignment event production and
complete authenticated remote Coordinator exchange before remote ownership.
LIMITS: PostgreSQL authority is opt-in and requires trusted Control Plane capabilities.
Without it this Scheduler is process-local. Transactions cover declared resources
and staged events only; captured mutable state and external effects remain outside
rollback. DRR/budgets are local, not cluster-wide. System cadence must preserve
elapsed logical time.
"""

from __future__ import annotations

from collections import deque
from datetime import datetime, timezone
import hashlib
import logging
from dataclasses import dataclass, field, replace
from types import MappingProxyType
import math
from threading import Event, Lock, get_ident
import time
import traceback
from typing import Any, Callable, Mapping

from .contracts import CommandEnvelope, CommandStatus
from .gameplay_persistence import CommandReceipt, CommandStatusSnapshot
from .postgres_authoritative_commit import (
    AuthoritativeEvent, ControlPlaneCommitCapability, OwnerCommitCapability,
    PostgresAuthoritativeCommitter, RegionStateSnapshot,
)
from .postgres_gameplay_persistence import PostgresCommandReceiptRepository
from .system_registry import SystemRegistry
from .resources import ResourceRegistry, CommandResourceTransaction

logger = logging.getLogger(__name__)

def _safe_scheduler_failure_code(exc: BaseException) -> str:
    """Map known Scheduler failures to stable codes; never emit exception text."""
    if type(exc) is RuntimeError:
        message = str(exc)
        known = {
            "scheduler is already running": "scheduler_already_running",
            "scheduler execution is owned by another thread": "scheduler_owner_thread_mismatch",
            "simulation tick is already running": "scheduler_tick_reentry",
            "operation is only allowed inside the scheduler execution context": "scheduler_context_violation",
            "PostgreSQL authority is already configured": "postgres_authority_already_configured",
            "PostgreSQL-authoritative execution requires effect_policy=": "postgres_effect_policy_rejected",
            "autonomous execution replay requires Region snapshot reload": "autonomous_execution_replay_requires_snapshot",
            "systems must be shut down by the scheduler owner thread": "system_shutdown_thread_mismatch",
        }
        if message in known:
            return known[message]
        if message.startswith("PostgreSQL-authoritative execution requires effect_policy="):
            return known["PostgreSQL-authoritative execution requires effect_policy="]
        if message.startswith("durable receipt is terminal or unrecoverable:"):
            return "durable_receipt_unrecoverable"
    return f"{type(exc).__name__.lower()}_unclassified"




EFFECT_POLICY_LOCAL_ONLY = "local_only"
EFFECT_POLICY_OUTBOX_ONLY = "outbox_only"
_EFFECT_POLICIES = frozenset({EFFECT_POLICY_LOCAL_ONLY, EFFECT_POLICY_OUTBOX_ONLY})


@dataclass(frozen=True, slots=True)
class SimulationContext:
    world_id: str
    timestamp: float
    delta_seconds: float
    mode: str
    resources: Mapping[str, Any] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class SimulationEvent:
    topic: str
    payload: Any


@dataclass(frozen=True, slots=True)
class CommandResult:
    """Bounded process-local diagnostic; never a durable command receipt."""

    command_id: str
    source_id: str
    status: str
    error: str | None = None
    replayed: bool = False


@dataclass(slots=True)
class _System:
    update: Callable[[SimulationContext], None]
    interval: float
    order: int
    effect_policy: str = EFFECT_POLICY_LOCAL_ONLY
    next_due: float | None = None
    last_update: float | None = None


@dataclass(frozen=True, slots=True)
class _CommandHandlerRegistration:
    handler: Callable[[CommandEnvelope, SimulationContext], None]
    cost: Callable[[CommandEnvelope], int]
    owner_system_id: str
    read_resources: tuple[str, ...]
    write_resources: tuple[str, ...]
    effect_policy: str = EFFECT_POLICY_LOCAL_ONLY


@dataclass(slots=True)
class _CommandSourceQueue:
    commands: deque[CommandEnvelope] = field(default_factory=deque)
    deficit: int = 0
    needs_quantum: bool = True


class ServerSimulationScheduler:
    """Owns the only execution thread allowed to commit world mutations.

    External producers submit commands under a trusted server-assigned source ID.
    Commands are isolated by source and serviced with Deficit Round Robin (DRR)
    during the scheduler's command phase.
    """

    MODES = frozenset({"ACTIVE", "LOW_ACTIVITY", "SUSPENDED"})

    def __init__(
        self,
        world_id: str,
        *,
        active_hz: float = 20.0,
        background_hz: float = 5.0,
        command_queue_limit: int = 10000,
        command_queue_limit_per_source: int = 1000,
        event_queue_limit: int = 10000,
        max_commands_per_tick: int = 256,
        command_quantum: int = 10,
        max_command_cost: int = 100,
        max_command_cost_per_tick: int = 1000,
        max_command_processing_ms: float = 10.0,
    ) -> None:
        if not world_id:
            raise ValueError("world_id is required")
        if any(not math.isfinite(hz) or hz <= 0 for hz in (active_hz, background_hz)):
            raise ValueError("scheduler frequencies must be finite and positive")
        if min(
            command_queue_limit,
            command_queue_limit_per_source,
            event_queue_limit,
            max_commands_per_tick,
            command_quantum,
            max_command_cost,
            max_command_cost_per_tick,
        ) <= 0:
            raise ValueError("command scheduling limits must be positive")
        if max_command_cost > max_command_cost_per_tick:
            raise ValueError("max_command_cost must not exceed max_command_cost_per_tick")
        if not math.isfinite(max_command_processing_ms) or max_command_processing_ms <= 0:
            raise ValueError("command processing budget must be finite and positive")

        self.world_id = world_id
        self.active_hz = active_hz
        self.background_hz = background_hz
        self.command_queue_limit = command_queue_limit
        self.command_queue_limit_per_source = command_queue_limit_per_source
        self.event_queue_limit = event_queue_limit
        self.max_commands_per_tick = max_commands_per_tick
        self.command_quantum = command_quantum
        self.max_command_cost = max_command_cost
        self.max_command_cost_per_tick = max_command_cost_per_tick
        self.max_command_processing_seconds = max_command_processing_ms / 1000.0

        self.mode = "ACTIVE"
        self._systems: dict[str, _System] = {}
        self._system_registry = SystemRegistry()
        self._resource_registry = ResourceRegistry()
        self._active_system_id: str | None = None
        self._active_resource_token: object | None = None
        self._active_command_owner: str | None = None
        self._active_command_token: object | None = None
        self._active_command_events: list[SimulationEvent] | None = None
        self._command_handlers_validated = False
        self._handlers: dict[str, list[Callable[[SimulationEvent], None]]] = {}
        self._events: deque[SimulationEvent] = deque()
        self._execution_lock = Lock()
        self._owner_thread_id: int | None = None
        self._execution_started = False
        self._pending_mode_lock = Lock()
        self._pending_mode: str | None = None
        self._command_handlers: dict[str, _CommandHandlerRegistration] = {}
        self._command_sources: dict[str, _CommandSourceQueue] = {}
        self._active_command_sources: deque[str] = deque()
        self._command_lock = Lock()
        self._source_admission_locks: dict[str, Lock] = {}
        self._admission_reserved_total = 0
        self._command_admission_token: object | None = None
        # Suspension closes ingress synchronously, before the mode change is applied
        # by the scheduler thread at its next tick boundary.
        self._command_admission_suspended = False
        self._suspended_command_rejections = 0
        self._pending_command_count = 0
        self._durable_command_keys: set[tuple[str, str]] = set()
        self._durable_command_fingerprints: dict[tuple[str, str], str] = {}
        self._command_results: deque[CommandResult] = deque(maxlen=200)
        self._last_tick: float | None = None
        self._running = False
        self._stepping = False
        self._postgres_committer: PostgresAuthoritativeCommitter | None = None
        self._receipt_repository: PostgresCommandReceiptRepository | None = None
        self._ownership_unit_id: str | None = None
        self._owner_capability: OwnerCommitCapability | None = None
        self._coordinator_capability: ControlPlaneCommitCapability | None = None
        self._durable_state_version: int | None = None
        self._pending_restore_lock = Lock()
        self._pending_authoritative_restore: RegionStateSnapshot | None = None

    def _assert_configuration_open(self) -> None:
        if self._execution_started:
            raise RuntimeError("scheduler configuration is sealed after execution starts")

    def _claim_execution_thread(self) -> None:
        thread_id = get_ident()
        if self._owner_thread_id is None:
            self._owner_thread_id = thread_id
        elif self._owner_thread_id != thread_id:
            raise RuntimeError("scheduler execution is owned by another thread")
        self._execution_started = True

    def _assert_system_resource_context(self, system_id: str, access_token: object) -> None:
        self._assert_scheduler_context()
        if self._active_system_id != system_id or self._active_resource_token is not access_token:
            raise RuntimeError(
                f"resource capability for {system_id} is not active in this callback"
            )

    def _assert_command_resource_context(self, owner_system_id: str, token: object) -> None:
        self._assert_scheduler_context()
        if (
            self._active_command_owner != owner_system_id
            or self._active_command_token is not token
        ):
            raise RuntimeError(
                f"command resource capability for {owner_system_id} is not active"
            )

    def _assert_scheduler_context(self) -> None:
        if not self._stepping or self._owner_thread_id != get_ident():
            raise RuntimeError("operation is only allowed inside the scheduler execution context")

    def initial_resource_snapshot(self) -> dict[str, Any]:
        """Return registered initial values for first durable Region bootstrap."""
        self._assert_configuration_open()
        return self._resource_registry.snapshot_values()

    def configure_postgres_authority(
        self,
        *,
        ownership_unit_id: str,
        committer: PostgresAuthoritativeCommitter,
        receipt_repository: PostgresCommandReceiptRepository,
        owner_capability: OwnerCommitCapability,
        coordinator_capability: ControlPlaneCommitCapability,
        initial_snapshot: RegionStateSnapshot,
    ) -> None:
        """Attach trusted Region authority and restore resources before first tick.

        The host must obtain both capabilities from its trusted Control Plane and
        install the matching PostgreSQL fence before calling this method.
        """
        self._assert_configuration_open()
        if self._postgres_committer is not None:
            raise RuntimeError("PostgreSQL authority is already configured")
        if not ownership_unit_id or initial_snapshot.world_id != self.world_id:
            raise ValueError("Region authority snapshot does not match this world")
        if initial_snapshot.ownership_unit_id != ownership_unit_id:
            raise ValueError("Region authority snapshot does not match ownership unit")
        unscoped = receipt_repository.list_unscoped_unresolved(self.world_id, limit=1)
        if unscoped:
            raise RuntimeError(
                "Region has legacy unresolved receipts without ownership-unit identity; "
                "migrate/reconcile them before opening readiness"
            )
        unresolved = receipt_repository.list_executing(
            self.world_id, ownership_unit_id, limit=1
        )
        unresolved_system = receipt_repository.list_unresolved_system(
            self.world_id, ownership_unit_id, limit=1
        )
        if unresolved or unresolved_system:
            raise RuntimeError(
                "Region has an unresolved command/system execution receipt; "
                "reconcile it before opening readiness"
            )
        pending = receipt_repository.list_pending(
            self.world_id, ownership_unit_id, limit=self.command_queue_limit + 1
        )
        if len(pending) > self.command_queue_limit:
            raise RuntimeError("durable pending command backlog exceeds Region queue capacity")
        restored_commands: list[tuple[str, CommandEnvelope]] = []
        for receipt in pending:
            if receipt.status is CommandStatus.RECEIVED:
                queued = replace(receipt, status=CommandStatus.QUEUED)
                if not receipt_repository.transition(
                    queued, expected_status=CommandStatus.RECEIVED
                ):
                    latest = receipt_repository.get(
                        receipt.world_id, receipt.source_id, receipt.command_id
                    )
                    if latest is None or latest.status is not CommandStatus.QUEUED:
                        raise RuntimeError(
                            "pending receipt could not be restored to durable QUEUED state"
                        )
                    receipt = latest
                else:
                    receipt = queued
            if receipt.payload is None or receipt.ownership_unit_id != ownership_unit_id:
                raise RuntimeError(
                    "pending durable receipt lacks its Region identity or command payload"
                )
            restored_commands.append((
                receipt.source_id,
                CommandEnvelope(
                    world_id=receipt.world_id,
                    command_id=receipt.command_id,
                    actor_id=receipt.actor_id,
                    command_type=receipt.command_type,
                    payload=receipt.payload,
                    protocol_version=receipt.payload_version,
                ),
            ))
        self._resource_registry.restore_values(initial_snapshot.state)
        with self._command_lock:
            for source_id, command in restored_commands:
                source = self._command_sources.get(source_id)
                if source is None:
                    source = _CommandSourceQueue()
                    self._command_sources[source_id] = source
                    self._active_command_sources.append(source_id)
                if len(source.commands) >= self.command_queue_limit_per_source:
                    raise RuntimeError(
                        "durable pending command backlog exceeds per-source queue capacity"
                    )
                source.commands.append(command)
                self._pending_command_count += 1
                key = (source_id, command.command_id)
                self._durable_command_keys.add(key)
                self._durable_command_fingerprints[key] = command.fingerprint()
        self._postgres_committer = committer
        self._receipt_repository = receipt_repository
        self._ownership_unit_id = ownership_unit_id
        self._owner_capability = owner_capability
        self._coordinator_capability = coordinator_capability
        self._durable_state_version = initial_snapshot.state_version

    def renew_postgres_authority(
        self,
        renew: Callable[
            [], tuple[OwnerCommitCapability, ControlPlaneCommitCapability]
        ],
    ) -> None:
        """Renew the DB fence and publish its capabilities between scheduler ticks.

        The callback must complete the Control Plane renewal and PostgreSQL fence
        installation before returning the refreshed capabilities. Holding the
        execution lock across both operations prevents a tick from committing with
        the previous grant after PostgreSQL has installed the renewed grant.
        """
        if self._postgres_committer is None:
            raise RuntimeError("PostgreSQL authority is not configured")
        with self._execution_lock:
            previous_owner = self._owner_capability
            previous_coordinator = self._coordinator_capability
            if previous_owner is None or previous_coordinator is None:
                raise RuntimeError("PostgreSQL authority capabilities are unavailable")

            owner, coordinator = renew()
            if not isinstance(owner, OwnerCommitCapability):
                raise TypeError("authority renewal must return an OwnerCommitCapability")
            if not isinstance(coordinator, ControlPlaneCommitCapability):
                raise TypeError(
                    "authority renewal must return a ControlPlaneCommitCapability"
                )
            if (
                owner.owner_id != previous_owner.owner_id
                or owner.ownership_epoch != previous_owner.ownership_epoch
                or owner.proof != previous_owner.proof
            ):
                raise RuntimeError("lease renewal changed Owner identity or epoch")
            if (
                coordinator.coordinator_id != previous_coordinator.coordinator_id
                or coordinator.coordinator_epoch != previous_coordinator.coordinator_epoch
                or coordinator.proof != previous_coordinator.proof
                or coordinator.grant_id != previous_coordinator.grant_id
                or coordinator.control_plane_revision is None
                or previous_coordinator.control_plane_revision is None
                or coordinator.control_plane_revision
                < previous_coordinator.control_plane_revision
                or coordinator.lease_expires_at is None
                or previous_coordinator.lease_expires_at is None
                or coordinator.lease_expires_at <= previous_coordinator.lease_expires_at
            ):
                raise RuntimeError(
                    "lease renewal changed authority identity or did not advance "
                    "the same grant's revision and expiry"
                )

            self._owner_capability = owner
            self._coordinator_capability = coordinator

    def register(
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
        self._assert_configuration_open()
        if effect_policy not in _EFFECT_POLICIES:
            raise ValueError(
                f"effect_policy must be one of {sorted(_EFFECT_POLICIES)}"
            )
        if not system_id or system_id in self._systems:
            raise ValueError(f"invalid or duplicate simulation system: {system_id}")
        if not callable(update):
            raise TypeError("system update must be callable")
        frequency = self.active_hz if hz is None else hz
        if not math.isfinite(frequency) or frequency <= 0:
            raise ValueError("system frequency must be finite and positive")
        interval = 1.0 / frequency
        self._system_registry.register(
            system_id,
            update,
            interval_seconds=interval,
            priority=order,
            requires=requires,
            before=before,
            after=after,
            initialize=initialize,
            shutdown=shutdown,
            read_resources=read_resources,
            write_resources=write_resources,
        )
        self._systems[system_id] = _System(
            update, interval, order, effect_policy=effect_policy
        )

    def register_resource(self, resource_id: str, initial_value: Any, *, owner_system_id: str) -> None:
        """Register an isolated state value before the first simulation tick."""
        self._assert_configuration_open()
        self._resource_registry.register(
            resource_id, initial_value, owner_system_id=owner_system_id
        )

    def unregister(self, system_id: str) -> bool:
        self._assert_configuration_open()
        removed = self._system_registry.unregister(system_id)
        self._systems.pop(system_id, None)
        return removed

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
        self._assert_configuration_open()
        if effect_policy not in _EFFECT_POLICIES:
            raise ValueError(
                f"effect_policy must be one of {sorted(_EFFECT_POLICIES)}"
            )
        if (
            not command_type or not callable(handler) or not callable(cost)
            or not isinstance(owner_system_id, str) or not owner_system_id.strip()
        ):
            raise ValueError("command type, handler, owner system, and cost estimator are required")
        if command_type in self._command_handlers:
            raise ValueError(f"duplicate command handler: {command_type}")
        normalized: dict[str, tuple[str, ...]] = {}
        for name, values in (("read_resources", read_resources), ("write_resources", write_resources)):
            if isinstance(values, str):
                raise TypeError(f"{name} must be a sequence of resource IDs, not a string")
            items = tuple(values)
            if any(not isinstance(item, str) or not item.strip() for item in items):
                raise ValueError(f"{name} contains an invalid resource ID")
            if len(set(items)) != len(items):
                raise ValueError(f"{name} contains duplicate resource IDs")
            normalized[name] = items
        if set(normalized["read_resources"]) & set(normalized["write_resources"]):
            # Write access implies read access; avoid ambiguous duplicate declarations.
            raise ValueError("resource IDs must not appear in both read_resources and write_resources")
        self._command_handlers[command_type] = _CommandHandlerRegistration(
            handler, cost, owner_system_id,
            normalized["read_resources"], normalized["write_resources"],
            effect_policy,
        )

    def unregister_command_handler(self, command_type: str) -> bool:
        self._assert_configuration_open()
        return self._command_handlers.pop(command_type, None) is not None

    def get_command_status(
        self, *, source_id: str, command_id: str,
    ) -> CommandStatusSnapshot | None:
        """Read a durable receipt without exposing its stored command payload.

        This is an internal trusted-service query, not an authentication boundary.
        The caller must authorize access to source_id before exposing the result.
        """
        if not isinstance(source_id, str) or not source_id.strip():
            raise ValueError("trusted source_id is required")
        if not isinstance(command_id, str) or not command_id.strip():
            raise ValueError("command_id is required")
        repository = self._receipt_repository
        if repository is None:
            return None
        receipt = repository.get(self.world_id, source_id, command_id)
        if receipt is None:
            return None
        if (
            self._ownership_unit_id is not None
            and receipt.ownership_unit_id != self._ownership_unit_id
        ):
            return None
        return CommandStatusSnapshot(
            world_id=receipt.world_id,
            source_id=receipt.source_id,
            command_id=receipt.command_id,
            ownership_unit_id=receipt.ownership_unit_id,
            status=receipt.status,
            result=receipt.result,
            error_code=receipt.error_code,
            created_at=receipt.created_at,
            completed_at=receipt.completed_at,
        )

    def bind_command_admission(self, token: object) -> None:
        """Bind a host-owned capability; direct queue ingress is then disabled."""
        if token is None:
            raise ValueError("command admission token is required")
        with self._command_lock:
            if self._command_admission_token is not None:
                raise RuntimeError("command admission is already bound to a host")
            if self._pending_command_count:
                raise RuntimeError("cannot bind command admission with queued commands")
            self._command_admission_token = token

    def submit_command(
        self, command: CommandEnvelope, *, source_id: str,
        _admission_token: object | None = None,
    ) -> bool:
        """Thread-safe ingress; hosted schedulers require their host's private token.

        PostgreSQL receipt writes are serialized per source, not under the shared
        command lock, so one slow sender cannot block other senders' admission.
        """
        if not isinstance(command, CommandEnvelope):
            raise TypeError("command must be a CommandEnvelope")
        command.validate()
        if command.world_id != self.world_id:
            raise ValueError("command belongs to a different world")
        if not isinstance(source_id, str) or not source_id.strip():
            raise ValueError("trusted source_id is required")

        if self._postgres_committer is not None:
            if source_id.startswith("system:"):
                raise ValueError("source_id uses the reserved autonomous-system namespace")
            with self._command_lock:
                if self._command_admission_suspended:
                    return False
                if (
                    self._command_admission_token is not None
                    and _admission_token is not self._command_admission_token
                ):
                    return False
                source_lock = self._source_admission_locks.setdefault(source_id, Lock())

            with source_lock:
                with self._command_lock:
                    if self._command_admission_suspended:
                        return False
                    if (
                        self._command_admission_token is not None
                        and _admission_token is not self._command_admission_token
                    ):
                        return False
                    key = (source_id, command.command_id)
                    if key in self._durable_command_keys:
                        if self._durable_command_fingerprints.get(key) != command.fingerprint():
                            raise RuntimeError(
                                "durable command identity was reused with different semantics"
                            )
                        return True
                    source = self._command_sources.get(source_id)
                    if (
                        self._pending_command_count + self._admission_reserved_total
                        >= self.command_queue_limit
                    ):
                        return False
                    if (
                        source is not None
                        and len(source.commands) >= self.command_queue_limit_per_source
                    ):
                        return False
                    self._admission_reserved_total += 1

                try:
                    assert self._receipt_repository is not None
                    assert self._ownership_unit_id is not None
                    receipt = CommandReceipt(
                        world_id=command.world_id,
                        source_id=source_id,
                        command_id=command.command_id,
                        actor_id=command.actor_id,
                        command_type=command.command_type,
                        payload_version=command.protocol_version,
                        payload_digest=command.payload_digest,
                        semantic_fingerprint=command.fingerprint(),
                        status=CommandStatus.RECEIVED,
                        created_at=datetime.now(timezone.utc),
                        ownership_unit_id=self._ownership_unit_id,
                        payload=command.payload,
                    )
                    _, stored = self._receipt_repository.claim(receipt)
                    # QUEUED records durable admission, not execution start. This
                    # transition is CAS-protected so a retry racing another ingress
                    # process observes the winning status rather than overwriting it.
                    if stored.status is CommandStatus.RECEIVED:
                        queued = replace(stored, status=CommandStatus.QUEUED)
                        if self._receipt_repository.transition(
                            queued, expected_status=CommandStatus.RECEIVED
                        ):
                            stored = queued
                        else:
                            latest = self._receipt_repository.get(
                                command.world_id, source_id, command.command_id
                            )
                            if latest is None:
                                raise RuntimeError(
                                    "durable receipt disappeared during QUEUED transition"
                                )
                            stored = latest
                except Exception:
                    with self._command_lock:
                        self._admission_reserved_total -= 1
                    raise

                with self._command_lock:
                    self._admission_reserved_total -= 1
                    if (
                        stored.semantic_fingerprint != command.fingerprint()
                        or stored.ownership_unit_id != self._ownership_unit_id
                    ):
                        raise RuntimeError(
                            "durable command identity conflicts with stored Region or semantics"
                        )
                    if stored.status in (
                        CommandStatus.COMPLETED, CommandStatus.REJECTED, CommandStatus.FAILED
                    ):
                        self._command_results.append(CommandResult(
                            command.command_id, source_id, stored.status.value, replayed=True
                        ))
                        return True
                    if stored.status not in (CommandStatus.RECEIVED, CommandStatus.QUEUED):
                        self._command_results.append(CommandResult(
                            command.command_id, source_id, "ambiguous",
                            "durable command is already executing and requires reconciliation",
                        ))
                        return False
                    source = self._command_sources.get(source_id)
                    if source is None:
                        source = _CommandSourceQueue()
                        self._command_sources[source_id] = source
                        self._active_command_sources.append(source_id)
                    source.commands.append(command)
                    self._pending_command_count += 1
                    self._durable_command_keys.add((source_id, command.command_id))
                    self._durable_command_fingerprints[
                        (source_id, command.command_id)
                    ] = command.fingerprint()
                    self._command_results.append(
                        CommandResult(command.command_id, source_id, "queued")
                    )
                    return True

        with self._command_lock:
            if self._command_admission_suspended:
                return False
            if (
                self._command_admission_token is not None
                and _admission_token is not self._command_admission_token
            ):
                return False
            source = self._command_sources.get(source_id)
            if self._pending_command_count >= self.command_queue_limit:
                return False
            if source is not None and len(source.commands) >= self.command_queue_limit_per_source:
                return False
            if source is None:
                source = _CommandSourceQueue()
                self._command_sources[source_id] = source
                self._active_command_sources.append(source_id)
            source.commands.append(command)
            self._pending_command_count += 1
            self._command_results.append(
                CommandResult(command.command_id, source_id, "queued")
            )
            return True

    def subscribe(self, topic: str, handler: Callable[[SimulationEvent], None]) -> Callable[[], None]:
        """Register a process-local best-effort observer, never a durable consumer.

        Subscribers run outside the producer's PostgreSQL transaction. They must
        not perform irreversible external effects. Use the committed Outbox for
        guaranteed delivery and make remote consumers idempotent by event_id.
        """
        self._assert_configuration_open()
        if not topic or not callable(handler):
            raise ValueError("event topic and handler are required")
        handlers = self._handlers.setdefault(topic, [])
        handlers.append(handler)

        def unsubscribe() -> None:
            self._assert_configuration_open()
            if handler in handlers:
                handlers.remove(handler)

        return unsubscribe

    def publish(self, topic: str, payload: Any) -> None:
        """Stage callback events for commit; outside callbacks this is local-only.

        In PostgreSQL mode, events emitted from a command/system callback are
        included in the authoritative transaction and Outbox. Calls outside an
        active callback only enqueue process-local notifications and are not durable.
        """
        self._assert_scheduler_context()
        if not topic:
            raise ValueError("event topic is required")
        event = SimulationEvent(topic, payload)
        if self._active_command_events is not None:
            self._active_command_events.append(event)
            return
        if len(self._events) >= self.event_queue_limit:
            raise OverflowError("simulation event queue is full")
        self._events.append(event)

    def publish_domain_event(self, event_type: str, payload: Mapping[str, Any]) -> None:
        """Stage a domain event inside the active authoritative callback."""
        self._assert_scheduler_context()
        if self._active_command_events is None:
            raise RuntimeError(
                "domain events may only be published from an active command/system callback"
            )
        if not isinstance(event_type, str) or not event_type.strip():
            raise ValueError("event_type is required")
        if not isinstance(payload, Mapping):
            raise TypeError("domain event payload must be a mapping")
        self._active_command_events.append(SimulationEvent(event_type, payload))

    def request_mode(self, mode: str) -> None:
        """Request a mode change; suspension closes ingress immediately.

        The current tick may finish, but no later command can enter the queue.
        Commands still queued at the suspension boundary are explicitly rejected
        rather than replayed blindly after resume.
        """
        if mode not in self.MODES:
            raise ValueError(f"unknown server simulation mode: {mode}")
        with self._pending_mode_lock:
            self._pending_mode = mode
        if mode == "SUSPENDED":
            with self._command_lock:
                self._command_admission_suspended = True
                if self._postgres_committer is None:
                    rejected = self._pending_command_count
                    for source_id, source in self._command_sources.items():
                        for command in source.commands:
                            self._command_results.append(CommandResult(
                                command.command_id, source_id, "rejected",
                                "command discarded because Region entered SUSPENDED",
                            ))
                    self._command_sources.clear()
                    self._active_command_sources.clear()
                    self._pending_command_count = 0
                    self._suspended_command_rejections += rejected

    @property
    def command_admission_open(self) -> bool:
        """Whether producers may currently enqueue commands."""
        with self._command_lock:
            return not self._command_admission_suspended

    def set_mode(self, mode: str) -> None:
        """Compatibility alias; mode changes are deferred to a tick boundary."""
        self.request_mode(mode)

    @property
    def durable_state_version(self) -> int | None:
        """Latest Region state version published into this Scheduler."""
        return self._durable_state_version

    def request_authoritative_restore(self, snapshot: RegionStateSnapshot) -> None:
        """Queue a committed Region snapshot for publication on the owner thread.

        The Scheduler must already be suspended. The snapshot is applied at the
        next tick boundary before the suspended tick returns, so no external
        thread mutates Scheduler-owned resources.
        """
        if not isinstance(snapshot, RegionStateSnapshot):
            raise TypeError("snapshot must be a RegionStateSnapshot")
        if self._postgres_committer is None or self._ownership_unit_id is None:
            raise RuntimeError("authoritative restore requires PostgreSQL Region hosting")
        if (
            snapshot.world_id != self.world_id
            or snapshot.ownership_unit_id != self._ownership_unit_id
        ):
            raise ValueError("committed snapshot belongs to another Region")
        if self.mode != "SUSPENDED":
            raise RuntimeError("Region Scheduler must be suspended before authoritative restore")
        with self._pending_restore_lock:
            if self._pending_authoritative_restore is not None:
                raise RuntimeError("an authoritative Region restore is already pending")
            self._pending_authoritative_restore = snapshot

    def _apply_pending_authoritative_restore(self) -> None:
        with self._pending_restore_lock:
            snapshot = self._pending_authoritative_restore
            self._pending_authoritative_restore = None
        if snapshot is None:
            return
        if self.mode != "SUSPENDED":
            raise RuntimeError("authoritative Region restore lost its suspended boundary")
        if (
            self._durable_state_version is not None
            and snapshot.state_version < self._durable_state_version
        ):
            raise RuntimeError("authoritative Region restore would move state_version backwards")
        self._resource_registry.restore_committed_values(dict(snapshot.state))
        self._durable_state_version = snapshot.state_version

    def _apply_pending_mode(self) -> None:
        with self._pending_mode_lock:
            mode = self._pending_mode
            self._pending_mode = None
        if mode is None:
            return
        if mode != self.mode:
            self.mode = mode
            self._last_tick = None
            for system in self._systems.values():
                system.next_due = None
                system.last_update = None
        # Reopen ingress only on the scheduler thread, at the tick boundary
        # that actually applies a non-suspended mode.
        with self._command_lock:
            self._command_admission_suspended = mode == "SUSPENDED"

    def _record_command_result(
        self, command: CommandEnvelope, source_id: str, status: str,
        error: str | None = None, replayed: bool = False,
    ) -> None:
        with self._command_lock:
            self._command_results.append(
                CommandResult(command.command_id, source_id, status, error, replayed)
            )
            if status in ("completed", "rejected", "failed"):
                key = (source_id, command.command_id)
                self._durable_command_keys.discard(key)
                self._durable_command_fingerprints.pop(key, None)

    def _reject_durable_command(
        self, command: CommandEnvelope, source_id: str, error: str
    ) -> None:
        if self._postgres_committer is None or self._receipt_repository is None:
            return
        stored = self._receipt_repository.get(self.world_id, source_id, command.command_id)
        if stored is None or stored.semantic_fingerprint != command.fingerprint():
            return
        if stored.status not in (CommandStatus.RECEIVED, CommandStatus.QUEUED):
            return
        rejected = replace(
            stored, status=CommandStatus.REJECTED, error_code=error[:160]
        )
        self._receipt_repository.transition(rejected, expected_status=stored.status)

    def _fail_durable_execution(
        self, command: CommandEnvelope, source_id: str, error: str
    ) -> None:
        if self._receipt_repository is None:
            return
        stored = self._receipt_repository.get(self.world_id, source_id, command.command_id)
        if stored is None or stored.semantic_fingerprint != command.fingerprint():
            return
        if stored.status is not CommandStatus.EXECUTING:
            return
        failed = replace(
            stored, status=CommandStatus.FAILED, error_code=error[:160]
        )
        self._receipt_repository.transition(
            failed, expected_status=CommandStatus.EXECUTING
        )

    def _begin_durable_system_execution(
        self, system_id: str, *, scheduled_at: float, elapsed: float
    ) -> tuple[CommandEnvelope, str]:
        assert self._receipt_repository is not None
        assert self._ownership_unit_id is not None
        assert self._durable_state_version is not None
        sequence = self._durable_state_version
        identity = hashlib.sha256(
            (
                f"{self.world_id}\\0{self._ownership_unit_id}\\0"
                f"{system_id}\\0{sequence}"
            ).encode("utf-8")
        ).hexdigest()
        command = CommandEnvelope(
            world_id=self.world_id,
            command_id=f"sys-{identity}",
            actor_id=system_id,
            command_type="__system_update__",
            payload={
                "system_id": system_id,
                "sequence": sequence,
                "scheduled_at": scheduled_at,
                "elapsed_seconds": elapsed,
                "mode": self.mode,
            },
        )
        source_id = f"system:{system_id}"
        receipt = CommandReceipt(
            world_id=self.world_id,
            source_id=source_id,
            command_id=command.command_id,
            actor_id=command.actor_id,
            command_type=command.command_type,
            payload_version=command.protocol_version,
            payload_digest=command.payload_digest,
            semantic_fingerprint=command.fingerprint(),
            status=CommandStatus.RECEIVED,
            created_at=datetime.now(timezone.utc),
            ownership_unit_id=self._ownership_unit_id,
            payload=command.payload,
        )
        _, stored = self._receipt_repository.claim(receipt)
        if stored.semantic_fingerprint != command.fingerprint():
            raise RuntimeError("autonomous execution identity conflict")
        if stored.status is CommandStatus.RECEIVED:
            queued = replace(stored, status=CommandStatus.QUEUED)
            if not self._receipt_repository.transition(
                queued, expected_status=CommandStatus.RECEIVED
            ):
                raise RuntimeError("could not queue autonomous execution")
            stored = queued
        if stored.status is not CommandStatus.QUEUED:
            raise RuntimeError(
                "autonomous execution has an ambiguous or terminal receipt; "
                "Region recovery is required before this system can run"
            )
        executing = replace(stored, status=CommandStatus.EXECUTING)
        if not self._receipt_repository.transition(
            executing, expected_status=CommandStatus.QUEUED
        ):
            raise RuntimeError("could not claim autonomous execution")
        return command, source_id

    def _process_commands(self, context: SimulationContext) -> None:
        started = time.monotonic()
        processed = 0
        consumed_cost = 0

        # DRR gives each active source a bounded visit; cost is an estimated work unit.
        # One DRR visit per source per tick. Deficits carry over when the next
        # command costs more than the current quantum, as in the original DRR.
        with self._command_lock:
            source_visits = len(self._active_command_sources)

        for _ in range(source_visits):
            if processed >= self.max_commands_per_tick:
                break
            if consumed_cost >= self.max_command_cost_per_tick:
                break
            if time.monotonic() - started >= self.max_command_processing_seconds:
                break

            with self._command_lock:
                if not self._active_command_sources:
                    break
                source_id = self._active_command_sources.popleft()
                source = self._command_sources.get(source_id)
                if source is None or not source.commands:
                    self._command_sources.pop(source_id, None)
                    continue
                if source.needs_quantum:
                    source.deficit += self.command_quantum
                    source.needs_quantum = False

            while processed < self.max_commands_per_tick:
                if consumed_cost >= self.max_command_cost_per_tick:
                    break
                if time.monotonic() - started >= self.max_command_processing_seconds:
                    break

                with self._command_lock:
                    current = self._command_sources.get(source_id)
                    if current is None or not current.commands:
                        break
                    command = current.commands[0]

                registration = self._command_handlers.get(command.command_type)
                if registration is None:
                    cost = 1
                    handler = None
                    cost_error = None
                else:
                    handler = registration.handler
                    cost_estimator = registration.cost
                    try:
                        cost = cost_estimator(command)
                        if isinstance(cost, bool) or not isinstance(cost, int) or cost <= 0:
                            raise ValueError("command cost must be a positive integer")
                        cost_error = None
                    except Exception as exc:
                        cost = 1
                        cost_error = f"invalid command cost: {type(exc).__name__}: {exc}"

                with self._command_lock:
                    current = self._command_sources.get(source_id)
                    if current is None or not current.commands or current.commands[0] is not command:
                        break
                    if cost_error is None and cost <= self.max_command_cost:
                        if cost > current.deficit:
                            current.needs_quantum = True
                            break
                        if consumed_cost + cost > self.max_command_cost_per_tick:
                            break
                    current.commands.popleft()
                    self._pending_command_count -= 1
                    if cost_error is None and cost <= self.max_command_cost:
                        current.deficit -= cost

                processed += 1
                if cost_error is not None:
                    self._reject_durable_command(command, source_id, cost_error)
                    self._record_command_result(command, source_id, "rejected", cost_error)
                    continue
                if cost > self.max_command_cost:
                    reason = f"command cost {cost} exceeds maximum {self.max_command_cost}"
                    self._reject_durable_command(command, source_id, reason)
                    self._record_command_result(command, source_id, "rejected", reason)
                    continue
                consumed_cost += cost
                if handler is None:
                    self._reject_durable_command(command, source_id, "unknown command type")
                    self._record_command_result(command, source_id, "rejected", "unknown command type")
                    continue
                # This status describes execution start, not a committed outcome.
                self._record_command_result(command, source_id, "executing")
                transaction: CommandResourceTransaction | None = None
                staged_events: list[SimulationEvent] = []
                token = object()
                durable_commit_started = False
                try:
                    assert registration is not None
                    self._active_command_owner = registration.owner_system_id
                    self._active_command_token = token
                    self._active_command_events = staged_events
                    transaction = self._resource_registry.command_transaction(
                        owner_system_id=registration.owner_system_id,
                        read_resources=registration.read_resources,
                        write_resources=registration.write_resources,
                        assert_active=lambda owner=registration.owner_system_id, access_token=token:
                            self._assert_command_resource_context(owner, access_token),
                    )
                    command_context = SimulationContext(
                        context.world_id, context.timestamp, context.delta_seconds,
                        context.mode,
                        resources=MappingProxyType(transaction.access_map()),
                    )
                    if self._postgres_committer is not None:
                        assert self._receipt_repository is not None
                        receipt = CommandReceipt(
                            world_id=command.world_id,
                            source_id=source_id,
                            command_id=command.command_id,
                            actor_id=command.actor_id,
                            command_type=command.command_type,
                            payload_version=command.protocol_version,
                            payload_digest=command.payload_digest,
                            semantic_fingerprint=command.fingerprint(),
                            status=CommandStatus.RECEIVED,
                            created_at=datetime.now(timezone.utc),
                        )
                        inserted, stored = self._receipt_repository.claim(receipt)
                        if stored.semantic_fingerprint != command.fingerprint():
                            raise RuntimeError("command receipt identity conflict")
                        if stored.status is CommandStatus.COMPLETED:
                            # A completed receipt may not be reflected in local resources.
                            durable_commit_started = True
                            raise RuntimeError(
                                "completed receipt requires Region snapshot reload"
                            )
                        if not inserted and stored.status is CommandStatus.EXECUTING:
                            transaction.rollback()
                            self._record_command_result(
                                command, source_id, "ambiguous",
                                "durable receipt is EXECUTING; outcome requires reconciliation",
                            )
                            durable_commit_started = True
                            raise RuntimeError(
                                "encountered an already executing receipt; Region must stop "
                                "until the ambiguous outcome is reconciled"
                            )
                        if stored.status is CommandStatus.RECEIVED:
                            queued = replace(stored, status=CommandStatus.QUEUED)
                            if not self._receipt_repository.transition(
                                queued, expected_status=CommandStatus.RECEIVED
                            ):
                                raise RuntimeError("could not advance durable receipt to QUEUED")
                            stored = queued
                        if stored.status is not CommandStatus.QUEUED:
                            raise RuntimeError(
                                f"durable receipt is terminal or unrecoverable: {stored.status.value}"
                            )
                        executing = replace(stored, status=CommandStatus.EXECUTING)
                        if not self._receipt_repository.transition(
                            executing, expected_status=CommandStatus.QUEUED
                        ):
                            raise RuntimeError("could not claim durable receipt for execution")
                    handler_result = handler(command, command_context)
                    if len(self._events) + len(staged_events) > self.event_queue_limit:
                        raise OverflowError("simulation event queue is full at command commit")
                    prepared_resources = transaction.prepare()
                    if self._postgres_committer is not None:
                        assert self._receipt_repository is not None
                        assert self._ownership_unit_id is not None
                        assert self._owner_capability is not None
                        assert self._coordinator_capability is not None
                        assert self._durable_state_version is not None
                        authoritative_events = []
                        for event in staged_events:
                            if not isinstance(event.payload, Mapping):
                                raise TypeError(
                                    f"durable event {event.topic} payload must be a mapping"
                                )
                            authoritative_events.append(
                                AuthoritativeEvent(event.topic, event.payload)
                            )
                        durable_result = (
                            handler_result if isinstance(handler_result, Mapping) else None
                        )
                        durable_commit_started = True
                        committed = self._postgres_committer.commit_command(
                            command,
                            source_id=source_id,
                            ownership_unit_id=self._ownership_unit_id,
                            capability=self._owner_capability,
                            coordinator_capability=self._coordinator_capability,
                            expected_state_version=self._durable_state_version,
                            state_patch=prepared_resources,
                            result=durable_result,
                            events=tuple(authoritative_events),
                        )
                        if committed.replayed:
                            raise RuntimeError(
                                "command execution replay requires Region snapshot reload"
                            )
                        # PostgreSQL COMMIT is the durable success point. Only now
                        # publish the prepared values and events to this process.
                        transaction.commit()
                        self._durable_state_version = committed.state_version
                    else:
                        # Explicit process-local mode for development/scaffold use.
                        transaction.commit()
                    self._events.extend(staged_events)
                    self._record_command_result(command, source_id, "completed")
                except Exception as exc:
                    if transaction is not None:
                        transaction.rollback()
                    error = f"{type(exc).__name__}: {exc}"
                    if self._postgres_committer is not None:
                        if durable_commit_started:
                            # COMMIT may have reached PostgreSQL even if the client
                            # lost its connection. Keep EXECUTING and stop this Region;
                            # startup must reconcile before another authoritative write.
                            self._record_command_result(command, source_id, "ambiguous", error)
                            raise
                        self._fail_durable_execution(command, source_id, error)
                        stored_after_error = self._receipt_repository.get(
                            self.world_id, source_id, command.command_id
                        )
                        if stored_after_error is None or stored_after_error.status in (
                            CommandStatus.RECEIVED, CommandStatus.QUEUED,
                            CommandStatus.EXECUTING,
                        ):
                            # The durable lifecycle did not reach a known terminal
                            # state. Stop this Region; startup restores pending work
                            # or blocks on ambiguous execution instead of losing it.
                            self._record_command_result(
                                command, source_id, "deferred", error
                            )
                            raise
                    self._record_command_result(command, source_id, "failed", error)
                finally:
                    self._active_command_owner = None
                    self._active_command_token = None
                    self._active_command_events = None

            with self._command_lock:
                current = self._command_sources.get(source_id)
                if current is not None:
                    if current.commands:
                        self._active_command_sources.append(source_id)
                    else:
                        current.deficit = 0
                        self._command_sources.pop(source_id, None)

            if (
                consumed_cost >= self.max_command_cost_per_tick
                or time.monotonic() - started >= self.max_command_processing_seconds
            ):
                break

    def step(
        self,
        timestamp: float | None = None,
        *,
        wait_for_execution_lock: bool = False,
    ) -> SimulationContext | None:
        # Direct/manual steps remain fail-fast. The host loop waits because the
        # same lock also serializes PostgreSQL authority renewal between ticks.
        if not self._execution_lock.acquire(blocking=wait_for_execution_lock):
            raise RuntimeError("simulation tick is already running")
        try:
            self._claim_execution_thread()
            self._stepping = True
            try:
                # Apply external control-plane requests only on the owner thread.
                self._apply_pending_mode()
                self._apply_pending_authoritative_restore()
                if self.mode == "SUSPENDED":
                    return None
                now = time.monotonic() if timestamp is None else float(timestamp)
                if not math.isfinite(now) or (self._last_tick is not None and now < self._last_tick):
                    raise ValueError("simulation timestamp must be finite and monotonic")
                delta = 0.0 if self._last_tick is None else now - self._last_tick
                self._last_tick = now
                context = SimulationContext(self.world_id, now, delta, self.mode)
                # Snapshot events before initialization so events emitted by
                # lifecycle callbacks are deferred to the following tick.
                event_count = len(self._events)
                # The stepping guard is active before lifecycle callbacks run.
                ordered_systems = self._system_registry.ordered_systems()
                self._resource_registry.seal(
                    ordered_systems,
                    (
                        (registration.owner_system_id, registration.write_resources)
                        for registration in self._command_handlers.values()
                    ),
                )
                if not self._command_handlers_validated:
                    if self._postgres_committer is not None:
                        unsafe_systems = sorted(
                            system_id for system_id, system in self._systems.items()
                            if system.effect_policy != EFFECT_POLICY_OUTBOX_ONLY
                        )
                        unsafe_handlers = sorted(
                            command_type for command_type, registration
                            in self._command_handlers.items()
                            if registration.effect_policy != EFFECT_POLICY_OUTBOX_ONLY
                        )
                        if unsafe_systems or unsafe_handlers:
                            details = []
                            if unsafe_systems:
                                details.append("systems=" + ",".join(unsafe_systems))
                            if unsafe_handlers:
                                details.append("handlers=" + ",".join(unsafe_handlers))
                            raise RuntimeError(
                                "PostgreSQL-authoritative execution requires effect_policy="
                                "'outbox_only' for every system update and command handler; "
                                "unapproved registrations: " + "; ".join(details)
                            )
                    registered_system_ids = {
                        descriptor.system_id for descriptor in ordered_systems
                    }
                    for command_type, registration in self._command_handlers.items():
                        self._resource_registry.validate_command_access(
                            registration.owner_system_id,
                            registration.read_resources,
                            registration.write_resources,
                            known_system_ids=registered_system_ids,
                        )
                    self._command_handlers_validated = True
                self._system_registry.start()
                # Deliver only events that were already queued at tick start.
                # Local notifications are best-effort; durable delivery uses the outbox.
                for _ in range(event_count):
                    event = self._events.popleft()
                    for handler in tuple(self._handlers.get(event.topic, ())):
                        try:
                            handler(event)
                        except Exception:
                            logging.getLogger(__name__).exception(
                                "Local event subscriber failed: world=%s topic=%s handler=%r",
                                self.world_id, event.topic, handler,
                            )
                # Commands execute only on the Region Scheduler thread. In PostgreSQL mode,
                # the durable receipt is claimed before the handler and the state,
                # outcome, events, and outbox commit before local publication.
                self._process_commands(context)
                for descriptor in ordered_systems:
                    system = self._systems[descriptor.system_id]
                    if system.next_due is not None and now < system.next_due:
                        continue
                    elapsed = 0.0 if system.last_update is None else now - system.last_update
                    access_token = object()
                    # Autonomous systems use the same staged resource boundary as
                    # commands. A failed update must not publish partial writes.
                    transaction = self._resource_registry.command_transaction(
                        owner_system_id=descriptor.system_id,
                        read_resources=descriptor.read_resources,
                        write_resources=descriptor.write_resources,
                        assert_active=lambda system_id=descriptor.system_id, token=access_token:
                            self._assert_system_resource_context(system_id, token),
                    )
                    staged_events: list[SimulationEvent] = []
                    self._active_system_id = descriptor.system_id
                    self._active_resource_token = access_token
                    self._active_command_events = staged_events
                    durable_commit_started = False
                    durable_system_command = None
                    durable_system_source = None
                    try:
                        system_context = SimulationContext(
                            context.world_id, now, elapsed, self.mode,
                            resources=MappingProxyType(transaction.access_map()),
                        )
                        if self._postgres_committer is not None:
                            durable_system_command, durable_system_source = (
                                self._begin_durable_system_execution(
                                    descriptor.system_id, scheduled_at=now, elapsed=elapsed
                                )
                            )
                        system.update(system_context)
                        if len(self._events) + len(staged_events) > self.event_queue_limit:
                            raise OverflowError("simulation event queue is full at system commit")
                        prepared_resources = transaction.prepare()
                        if self._postgres_committer is not None:
                            assert self._receipt_repository is not None
                            assert self._ownership_unit_id is not None
                            assert self._owner_capability is not None
                            assert self._coordinator_capability is not None
                            assert self._durable_state_version is not None
                            assert durable_system_command is not None
                            assert durable_system_source is not None
                            authoritative_events = []
                            for event in staged_events:
                                if not isinstance(event.payload, Mapping):
                                    raise TypeError(
                                        f"durable event {event.topic} payload must be a mapping"
                                    )
                                authoritative_events.append(
                                    AuthoritativeEvent(event.topic, event.payload)
                                )
                            durable_commit_started = True
                            committed = self._postgres_committer.commit_command(
                                durable_system_command,
                                source_id=durable_system_source,
                                ownership_unit_id=self._ownership_unit_id,
                                capability=self._owner_capability,
                                coordinator_capability=self._coordinator_capability,
                                expected_state_version=self._durable_state_version,
                                state_patch=prepared_resources,
                                result=None,
                                events=tuple(authoritative_events),
                            )
                            if committed.replayed:
                                raise RuntimeError(
                                    "autonomous execution replay requires Region snapshot reload"
                                )
                            transaction.commit()
                            self._durable_state_version = committed.state_version
                        else:
                            transaction.commit()
                        self._events.extend(staged_events)
                    except Exception as exc:
                        transaction.rollback()
                        if (
                            self._postgres_committer is not None
                            and durable_system_command is not None
                            and durable_system_source is not None
                            and not durable_commit_started
                        ):
                            self._fail_durable_execution(
                                durable_system_command, durable_system_source,
                                f"{type(exc).__name__}: {exc}",
                            )
                        self._system_registry.mark_failed(descriptor.system_id)
                        raise
                    finally:
                        self._active_system_id = None
                        self._active_resource_token = None
                        self._active_command_events = None
                    system.last_update = now
                    if system.next_due is None:
                        system.next_due = now + system.interval
                    else:
                        missed = math.floor((now - system.next_due) / system.interval) + 1
                        system.next_due += missed * system.interval
                return context
            finally:
                self._stepping = False
        finally:
            self._execution_lock.release()

    def run(self, stop: Event) -> None:
        """Blocking host loop. Never started by client activity or construction."""
        phase = "claim_execution_thread"
        try:
            self._claim_execution_thread()
            phase = "running_guard"
            if self._running:
                raise RuntimeError("scheduler is already running")
            self._running = True
            phase = "tick"
            while not stop.is_set():
                context = self.step(wait_for_execution_lock=True)
                # step() timestamps the tick only after it owns the execution
                # lock, so time spent renewing authority is not counted as a tick.
                started = context.timestamp if context is not None else time.monotonic()
                hz = self.active_hz if self.mode == "ACTIVE" else self.background_hz
                phase = "wait"
                stop.wait(max(0.0, 1.0 / hz - (time.monotonic() - started)))
                phase = "tick"
        except Exception as exc:
            logger.error(
                "Scheduler loop failed: phase=%s exception=%s failure_code=%s "
                "owner_thread_matches=%s running=%s stepping=%s mode=%s",
                phase, type(exc).__name__, _safe_scheduler_failure_code(exc),
                self._owner_thread_id == get_ident(), self._running,
                self._stepping, self.mode,
            )
            logger.error("Scheduler failure stack (frames only):\\n%s", "".join(traceback.format_tb(exc.__traceback__)))
            raise
        finally:
            try:
                phase = "system_shutdown"
                self._system_registry.shutdown()
            except Exception as exc:
                logger.error(
                    "Scheduler lifecycle failed: phase=%s exception=%s failure_code=%s "
                    "owner_thread_matches=%s running=%s stepping=%s mode=%s",
                    phase, type(exc).__name__, _safe_scheduler_failure_code(exc),
                    self._owner_thread_id == get_ident(), self._running,
                    self._stepping, self.mode,
                )
                raise
            finally:
                self._running = False

    def shutdown_systems(self) -> None:
        """Stop systems only from their owning scheduler thread."""
        if self._owner_thread_id != get_ident():
            raise RuntimeError("systems must be shut down by the scheduler owner thread")
        if self._stepping:
            raise RuntimeError("cannot shut down systems during a simulation tick")
        self._system_registry.shutdown()

    def diagnostics(self) -> dict:
        with self._command_lock:
            pending_by_source = {
                source_id: len(source.commands)
                for source_id, source in self._command_sources.items()
            }
            pending_commands = self._pending_command_count
            active_sources = len(self._active_command_sources)
            command_results = [
                {
                    "command_id": item.command_id,
                    "source_id": item.source_id,
                    "status": item.status,
                    "error": item.error,
                    "replayed": item.replayed,
                }
                for item in self._command_results
            ]
        return {
            "world_id": self.world_id,
            "mode": self.mode,
            "systems": [
                {
                    "id": descriptor.system_id,
                    "hz": 1.0 / descriptor.interval_seconds,
                    "order": descriptor.priority,
                    "requires": list(descriptor.requires),
                    "before": list(descriptor.before),
                    "after": list(descriptor.after),
                    "read_resources": list(descriptor.read_resources),
                    "write_resources": list(descriptor.write_resources),
                    "effect_policy": self._systems[descriptor.system_id].effect_policy,
                }
                for descriptor in (
                    self._system_registry.ordered_systems()
                    if self._system_registry.sealed
                    else self._system_registry.registered_systems()
                )
            ],
            "active_hz": self.active_hz,
            "background_hz": self.background_hz,
            "scheduler_started": self._running,
            "system_registry_sealed": self._system_registry.sealed,
            "system_lifecycle": self._system_registry.states(),
            "resource_registry": self._resource_registry.diagnostics(),
            "pending_events": len(self._events),
            "event_queue_limit": self.event_queue_limit,
            "execution_started": self._execution_started,
            "execution_owner_set": self._owner_thread_id is not None,
            "pending_commands": pending_commands,
            "active_command_sources": active_sources,
            "command_admission_open": self.command_admission_open,
            "suspended_command_rejections": self._suspended_command_rejections,
            "pending_commands_by_source": pending_by_source,
            "command_handler_effect_policies": {
                command_type: registration.effect_policy
                for command_type, registration in sorted(self._command_handlers.items())
            },
            "command_results": command_results,
        }
