"""Contracts for critical gameplay records and Region recovery planning.

ROLE: define durable record shapes, atomic receipt lifecycle semantics, and
Repository/Planner interfaces without implementing storage or recovery execution.
FLOW: the Scheduler claims a durable receipt before handler execution -> advances
it through guarded states -> PostgreSQL atomically stores authoritative state,
outcome/events, and COMPLETED receipt under the database-side Owner fence ->
startup blocks readiness on ambiguous EXECUTING receipts pending reconciliation.
LEVELS: L1 exact recovery of critical outcomes from the initial single-server
deployment through later scale-out -> L2 gameplay durability and recovery planning
-> L3 persistence contracts.
NEXT: complete authenticated remote Coordinator capability exchange and operator-led
reconciliation for ambiguous receipts. etcd provides the Raft-backed Control Plane;
PostgreSQL remains the authoritative gameplay transaction store and checks fencing
and lease expiry at commit time. Remote Coordinator grants remain disabled until the
Coordinator independently verifies and signs the exact grant. The outbox relay
provides leased, at-least-once delivery; consumers must deduplicate by event_id.
IMPLEMENTED: postgres_authoritative_commit.py serializes on the database ownership-
fence row and atomically writes Region state, the COMPLETED receipt, domain events,
and outbox. It requires a receipt already in EXECUTING state. The application verifies
Coordinator attestations; PostgreSQL checks the installed fence, proof and lease
under the row lock. This is not database-native signature verification. The adapter is wired through Region bootstrap and the
Scheduler command path. Autonomous system updates use deterministic Region-state-
version identities and the same atomic commit. Startup restores pending command
envelopes and blocks readiness on ambiguous command receipts and unresolved or
failed autonomous executions; these are not replayed blindly.
OPEN: authenticated remote Coordinator exchange; operator reconciliation workflow;
durable assignment repository integration; checkpoint format, storage, and recovery
integration.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from .contracts import CommandStatus
from typing import Any, Mapping, Protocol, Sequence


@dataclass(frozen=True, slots=True)
class CommandReceipt:
    """Durable command lifecycle record.

    Unique key: (world_id, source_id, command_id). semantic_fingerprint covers
    actor, command type, protocol version, and canonical payload digest. A receipt
    in EXECUTING after restart is ambiguous and must be reconciled, never replayed
    automatically. COMPLETED is valid only when the authoritative state change and
    this receipt share one durable commit boundary.
    """

    world_id: str
    command_id: str
    source_id: str
    actor_id: str
    command_type: str
    payload_version: int
    payload_digest: str
    semantic_fingerprint: str
    status: CommandStatus
    result: Mapping[str, Any] | None = None
    error_code: str | None = None
    created_at: datetime | None = None
    completed_at: datetime | None = None
    ownership_unit_id: str | None = None
    payload: Mapping[str, Any] | None = None

    def __post_init__(self) -> None:
        for name, value in (
            ("world_id", self.world_id),
            ("command_id", self.command_id),
            ("source_id", self.source_id),
            ("actor_id", self.actor_id),
            ("command_type", self.command_type),
            ("payload_digest", self.payload_digest),
            ("semantic_fingerprint", self.semantic_fingerprint),
        ):
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"{name} is required")
        if (
            isinstance(self.payload_version, bool)
            or not isinstance(self.payload_version, int)
            or self.payload_version <= 0
        ):
            raise ValueError("payload_version must be a positive integer")
        if not isinstance(self.status, CommandStatus):
            raise TypeError("status must be a CommandStatus")
        if self.ownership_unit_id is not None and (
            not isinstance(self.ownership_unit_id, str) or not self.ownership_unit_id.strip()
        ):
            raise ValueError("ownership_unit_id must be a non-empty string when provided")
        if self.payload is not None and not isinstance(self.payload, Mapping):
            raise TypeError("durable command payload must be a mapping")


@dataclass(frozen=True, slots=True)
class TaskAssignmentRecord:
    # OPEN: persist Region ownership scope and formalize assignee identity, allowed
    # status transitions, and optimistic version rules before repository integration.
    assignment_id: str
    world_id: str
    base_id: str
    actor_id: str
    task_type: str
    payload: Mapping[str, Any]
    target: Mapping[str, Any] | None
    route: Sequence[Mapping[str, Any]] | None
    status: str
    version: int
    result: Mapping[str, Any] | None = None
    error_code: str | None = None
    assigned_at: datetime | None = None
    updated_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class DomainEventRecord:
    # OPEN: define cross-aggregate ordering and versioned event-schema evolution;
    # aggregate_version/event_index provide the current per-aggregate ordering fields.
    event_id: str
    world_id: str
    ownership_unit_id: str
    aggregate_id: str
    aggregate_version: int
    event_type: str
    payload: Mapping[str, Any]
    occurred_at: datetime
    event_index: int = 0


@dataclass(frozen=True, slots=True)
class RuntimeCheckpoint:
    # OPEN: define schema compatibility, size limits, and which fields are required
    # for exact recovery versus resumable reconstruction.
    world_id: str
    ownership_unit_id: str
    schema_version: int
    state_version: int
    state: Mapping[str, Any]
    captured_at: datetime


@dataclass(frozen=True, slots=True)
class RecoveryRequest:
    world_id: str
    ownership_unit_id: str
    target_owner_id: str | None = None
    expected_ownership_epoch: int | None = None


@dataclass(frozen=True, slots=True)
class RecoveryPlan:
    """Description of required recovery work; it does not execute that work."""

    ownership_unit_id: str
    checkpoint: RuntimeCheckpoint | None
    events_after_checkpoint: Sequence[DomainEventRecord]
    pending_assignments: Sequence[TaskAssignmentRecord]
    exact_state_reconciliation_required: bool


class CommandReceiptRepository(Protocol):
    """Atomic receipt store; implementations must use the composite unique key.

    claim() inserts the initial receipt only if the key is absent. It returns
    (True, stored_receipt) for the winner, or (False, existing_receipt) for a retry.
    The caller compares semantic_fingerprint before treating an existing receipt
    as the same command; a mismatch is an identity conflict.

    transition() is compare-and-set: it changes the stored receipt only when the
    current status equals expected_status, the immutable identity/fingerprint match,
    and the requested transition is allowed by COMMAND_STATUS_TRANSITIONS.
    """

    def get(
        self, world_id: str, source_id: str, command_id: str
    ) -> CommandReceipt | None: ...

    def claim(self, receipt: CommandReceipt) -> tuple[bool, CommandReceipt]: ...

    def transition(
        self, receipt: CommandReceipt, *, expected_status: CommandStatus
    ) -> bool: ...

    def list_pending(
        self, world_id: str, ownership_unit_id: str, *, limit: int
    ) -> Sequence[CommandReceipt]: ...

    def list_executing(
        self, world_id: str, ownership_unit_id: str, *, limit: int
    ) -> Sequence[CommandReceipt]: ...

    def list_unscoped_unresolved(
        self, world_id: str, *, limit: int
    ) -> Sequence[CommandReceipt]: ...

    def list_unresolved_system(
        self, world_id: str, ownership_unit_id: str, *, limit: int
    ) -> Sequence[CommandReceipt]: ...


class TaskAssignmentRepository(Protocol):
    def get(self, assignment_id: str) -> TaskAssignmentRecord | None: ...
    def list_for_actor(
        self, world_id: str, base_id: str, actor_id: str, *, active_only: bool = False
    ) -> Sequence[TaskAssignmentRecord]: ...
    def save(self, assignment: TaskAssignmentRecord, *, expected_version: int | None) -> None: ...


class EventJournalRepository(Protocol):
    def append(self, event: DomainEventRecord) -> None: ...
    def list_after(
        self, world_id: str, ownership_unit_id: str, aggregate_id: str,
        aggregate_version: int, *, limit: int
    ) -> Sequence[DomainEventRecord]: ...


class CheckpointRepository(Protocol):
    def load(self, world_id: str, ownership_unit_id: str) -> RuntimeCheckpoint | None: ...
    def save(
        self, checkpoint: RuntimeCheckpoint, *, expected_state_version: int | None
    ) -> None: ...


class GameplayPersistence(Protocol):
    """Composition boundary; concrete storage may use one or several backends."""

    commands: CommandReceiptRepository
    tasks: TaskAssignmentRepository
    events: EventJournalRepository
    checkpoints: CheckpointRepository


class RecoveryPlanner(Protocol):
    """Builds a recovery plan; Region Runtime owns when and whether to apply it."""

    def create_plan(self, request: RecoveryRequest) -> RecoveryPlan: ...
