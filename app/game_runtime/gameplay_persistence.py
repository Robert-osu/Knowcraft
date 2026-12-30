"""Contracts for critical gameplay records and Region recovery planning.

ROLE: define durable record shapes and Repository/Planner interfaces without
implementing storage or recovery execution.
FLOW: future Region recovery requests a plan -> repositories supply command
receipts, task assignments, domain events, and checkpoints -> a planner describes
the reconciliation/replay work required before the Region becomes ready.
LEVELS: L1 exact recovery of critical outcomes -> L2 gameplay durability and
recovery planning -> L3 persistence contracts.
NEXT: Stage 2 — finalize receipt status, idempotency, and transaction semantics;
Stage 5 owns concrete providers and recovery integration.
TODO: no concrete gameplay persistence provider or recovery executor exists.
Assignment ownership/version transitions, event schema evolution, and checkpoint
compatibility/contents still require explicit contracts. Record definitions alone
do not guarantee durable delivery or recovery.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from .contracts import CommandStatus
from typing import Any, Mapping, Protocol, Sequence


@dataclass(frozen=True, slots=True)
class CommandReceipt:
    # Unique key: (world_id, source_id, command_id). The semantic fingerprint
    # prevents a retry from changing actor, operation, protocol, or payload.
    world_id: str
    command_id: str
    source_id: str
    actor_id: str
    command_type: str
    payload_version: int
    payload_digest: str
    status: CommandStatus
    result: Mapping[str, Any] | None = None
    error_code: str | None = None
    created_at: datetime | None = None
    completed_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class TaskAssignmentRecord:
    # TODO: define Region/ownership scope, assignee identity, transitions, and version rules.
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
    # TODO: define ordering guarantees, deduplication scope, and event schema evolution.
    event_id: str
    world_id: str
    ownership_unit_id: str
    aggregate_id: str
    aggregate_version: int
    event_type: str
    payload: Mapping[str, Any]
    occurred_at: datetime


@dataclass(frozen=True, slots=True)
class RuntimeCheckpoint:
    # TODO: define compatibility, size limits, and exact-vs-resumable contents.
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
    def get(
        self, world_id: str, source_id: str, command_id: str
    ) -> CommandReceipt | None: ...
    def record(self, receipt: CommandReceipt) -> None: ...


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
