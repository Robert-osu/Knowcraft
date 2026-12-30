"""Durable command, task, event-delivery, and checkpoint records.

Handlers registered as durable scheduler commands execute inside the same
SQL transaction as their receipt and emitted journal/outbox records. A handler
must persist authoritative domain mutations through the supplied Session.
"""
from __future__ import annotations

import hashlib
from contextlib import nullcontext
import json
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from sqlalchemy import Index, Integer, String, Text, or_, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, mapped_column

from ..database import Base, SessionLocal


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _stamp(value: datetime | None = None) -> str:
    return (value or _now()).isoformat()


def _dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _load(value: str | None, default: Any = None) -> Any:
    if value is None:
        return default
    return json.loads(value)


class GameCommandReceipt(Base):
    __tablename__ = "game_command_receipts"
    world_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    command_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    source_id: Mapped[str] = mapped_column(String(160), nullable=False)
    actor_id: Mapped[str] = mapped_column(String(160), nullable=False)
    command_type: Mapped[str] = mapped_column(String(120), nullable=False)
    payload_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    result_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    error: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    created_at: Mapped[str] = mapped_column(String(40), nullable=False)
    completed_at: Mapped[str | None] = mapped_column(String(40), nullable=True)


class GameEventJournal(Base):
    __tablename__ = "game_event_journal"
    event_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    world_id: Mapped[str] = mapped_column(String(120), nullable=False, index=True)
    aggregate_id: Mapped[str] = mapped_column(String(160), nullable=False)
    aggregate_version: Mapped[int] = mapped_column(Integer, nullable=False)
    event_type: Mapped[str] = mapped_column(String(120), nullable=False)
    payload_json: Mapped[str] = mapped_column(Text, nullable=False)
    occurred_at: Mapped[str] = mapped_column(String(40), nullable=False)
    __table_args__ = (
        Index("ix_game_event_aggregate", "world_id", "aggregate_id", "aggregate_version"),
    )


class GameOutboxEvent(Base):
    __tablename__ = "game_outbox_events"
    event_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    world_id: Mapped[str] = mapped_column(String(120), nullable=False, index=True)
    topic: Mapped[str] = mapped_column(String(160), nullable=False)
    payload_json: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[str] = mapped_column(String(40), nullable=False)
    delivered_at: Mapped[str | None] = mapped_column(String(40), nullable=True)
    lease_owner: Mapped[str | None] = mapped_column(String(160), nullable=True)
    lease_until: Mapped[str | None] = mapped_column(String(40), nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    __table_args__ = (Index("ix_game_outbox_pending", "delivered_at", "lease_until", "created_at"),)


class GameInboxReceipt(Base):
    __tablename__ = "game_inbox_receipts"
    consumer_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    event_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    processed_at: Mapped[str] = mapped_column(String(40), nullable=False)


class GameTaskAssignment(Base):
    __tablename__ = "game_task_assignments"
    assignment_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    world_id: Mapped[str] = mapped_column(String(120), nullable=False, index=True)
    base_id: Mapped[str] = mapped_column(String(160), nullable=False)
    actor_id: Mapped[str] = mapped_column(String(160), nullable=False, index=True)
    task_type: Mapped[str] = mapped_column(String(120), nullable=False)
    payload_json: Mapped[str] = mapped_column(Text, nullable=False)
    target_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    route_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(24), nullable=False)
    result_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    error: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    assigned_at: Mapped[str] = mapped_column(String(40), nullable=False)
    started_at: Mapped[str | None] = mapped_column(String(40), nullable=True)
    finished_at: Mapped[str | None] = mapped_column(String(40), nullable=True)
    __table_args__ = (
        Index("ix_game_task_actor_status", "world_id", "actor_id", "status"),
        Index(
            "uq_game_task_active_actor", "world_id", "base_id", "actor_id", unique=True,
            sqlite_where=text("status IN ('assigned', 'running')"),
            postgresql_where=text("status IN ('assigned', 'running')"),
        ),
    )


class GameRuntimeCheckpoint(Base):
    __tablename__ = "game_runtime_checkpoints"
    world_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    ownership_unit_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    state_json: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(String(40), nullable=False)


@dataclass(frozen=True, slots=True)
class DomainEvent:
    topic: str
    aggregate_id: str
    aggregate_version: int
    event_type: str
    payload: dict[str, Any]
    event_id: str = field(default_factory=lambda: str(uuid.uuid4()))


@dataclass(frozen=True, slots=True)
class DurableCommandOutcome:
    result: Any = None
    events: tuple[DomainEvent, ...] = ()


@dataclass(frozen=True, slots=True)
class CommandExecution:
    status: str
    result: Any = None
    error: str | None = None
    replayed: bool = False


@dataclass(frozen=True, slots=True)
class OutboxMessage:
    event_id: str
    world_id: str
    topic: str
    payload: dict[str, Any]
    attempts: int


class GameplayPersistenceConflict(RuntimeError):
    """An idempotency key or optimistic version was reused inconsistently."""


class SQLAlchemyGameplayRepository:
    """Transactional gameplay persistence for one authoritative local writer.

    This repository is not a distributed consensus or fencing mechanism.
    Durable handlers must write authoritative state using the provided Session.
    """

    @staticmethod
    def _command_hash(command: Any) -> str:
        value = {
            "world_id": command.world_id,
            "actor_id": command.actor_id,
            "command_type": command.command_type,
            "payload": command.payload,
            "protocol_version": command.protocol_version,
        }
        return hashlib.sha256(_dump(value).encode("utf-8")).hexdigest()

    @staticmethod
    def _execution_from_record(record: GameCommandReceipt, *, replayed: bool) -> CommandExecution:
        return CommandExecution(
            status=record.status,
            result=_load(record.result_json),
            error=record.error,
            replayed=replayed,
        )

    def execute_command(
        self,
        command: Any,
        *,
        source_id: str,
        handler: Callable[[Any, Any], Any],
    ) -> CommandExecution:
        """Run a durable handler and its receipt/events in one DB transaction.

        The handler receives (session, command). Its database mutations,
        receipt, journal events, and outbox messages commit or roll back together.
        """
        command.validate()
        if not isinstance(source_id, str) or not source_id.strip():
            raise ValueError("trusted source_id is required")
        payload_hash = self._command_hash(command)
        try:
            with SessionLocal.begin() as session:
                key = (command.world_id, command.command_id)
                existing = session.get(GameCommandReceipt, key)
                if existing is not None:
                    if existing.payload_hash != payload_hash or existing.source_id != source_id:
                        raise GameplayPersistenceConflict(
                            "command_id was reused with a different payload or trusted source"
                        )
                    return self._execution_from_record(existing, replayed=True)

                receipt = GameCommandReceipt(
                    world_id=command.world_id,
                    command_id=command.command_id,
                    source_id=source_id,
                    actor_id=command.actor_id,
                    command_type=command.command_type,
                    payload_hash=payload_hash,
                    status="processing",
                    created_at=_stamp(),
                )
                session.add(receipt)
                session.flush()

                nested = session.begin_nested()
                try:
                    raw_outcome = handler(session, command)
                    outcome = raw_outcome if isinstance(raw_outcome, DurableCommandOutcome) else DurableCommandOutcome(result=raw_outcome)
                    serialized_result = _dump(outcome.result)
                    for event in outcome.events:
                        if not isinstance(event, DomainEvent):
                            raise TypeError("durable command events must be DomainEvent instances")
                        stamp = _stamp()
                        session.add(GameEventJournal(
                            event_id=event.event_id,
                            world_id=command.world_id,
                            aggregate_id=event.aggregate_id,
                            aggregate_version=event.aggregate_version,
                            event_type=event.event_type,
                            payload_json=_dump(event.payload),
                            occurred_at=stamp,
                        ))
                        session.add(GameOutboxEvent(
                            event_id=event.event_id,
                            world_id=command.world_id,
                            topic=event.topic,
                            payload_json=_dump(event.payload),
                            created_at=stamp,
                        ))
                    nested.commit()
                    receipt.status = "completed"
                    receipt.result_json = serialized_result
                    receipt.completed_at = _stamp()
                    return CommandExecution(status="completed", result=outcome.result)
                except Exception as exc:
                    nested.rollback()
                    receipt.status = "failed"
                    receipt.error = f"{type(exc).__name__}: {exc}"[:1000]
                    receipt.completed_at = _stamp()
                    return CommandExecution(status="failed", error=receipt.error)
        except IntegrityError:
            # A concurrent duplicate may win the unique receipt insert. Read
            # its committed outcome rather than executing the command twice.
            with SessionLocal() as session:
                existing = session.get(GameCommandReceipt, (command.world_id, command.command_id))
                if existing is None:
                    raise
                if existing.payload_hash != payload_hash or existing.source_id != source_id:
                    raise GameplayPersistenceConflict(
                        "command_id was reused with a different payload or trusted source"
                    )
                return self._execution_from_record(existing, replayed=True)

    @staticmethod
    def _append_task_event(
        session: Any, *, world_id: str, assignment: GameTaskAssignment,
        event_type: str, topic: str, payload: dict[str, Any],
    ) -> None:
        event_id = str(uuid.uuid4())
        stamp = _stamp()
        session.add(GameEventJournal(
            event_id=event_id, world_id=world_id, aggregate_id=assignment.assignment_id,
            aggregate_version=assignment.version, event_type=event_type,
            payload_json=_dump(payload), occurred_at=stamp,
        ))
        session.add(GameOutboxEvent(
            event_id=event_id, world_id=world_id, topic=topic,
            payload_json=_dump(payload), created_at=stamp,
        ))

    def create_task_assignment(
        self, *, assignment_id: str, world_id: str, base_id: str, actor_id: str,
        task_type: str, payload: dict[str, Any], target: dict[str, Any] | None = None,
        route: list[dict[str, Any]] | None = None, session: Any | None = None,
    ) -> dict[str, Any]:
        if not all(isinstance(value, str) and value.strip() for value in (
            assignment_id, world_id, base_id, actor_id, task_type
        )):
            raise ValueError("assignment, world, base, actor, and task identifiers are required")
        context = SessionLocal.begin() if session is None else nullcontext(session)
        with context as db:
            existing = db.get(GameTaskAssignment, assignment_id)
            if existing is not None:
                same = (
                    existing.world_id == world_id and existing.base_id == base_id
                    and existing.actor_id == actor_id and existing.task_type == task_type
                    and existing.payload_json == _dump(payload)
                    and existing.target_json == (_dump(target) if target is not None else None)
                    and existing.route_json == (_dump(route) if route is not None else None)
                )
                if not same:
                    raise GameplayPersistenceConflict("assignment_id already exists with different contents")
                return self._task_snapshot(existing)
            active_assignment = db.query(GameTaskAssignment).filter(
                GameTaskAssignment.world_id == world_id,
                GameTaskAssignment.base_id == base_id,
                GameTaskAssignment.actor_id == actor_id,
                GameTaskAssignment.status.in_(("assigned", "running")),
            ).first()
            if active_assignment is not None:
                raise GameplayPersistenceConflict(
                    f"bot {actor_id} already has active assignment {active_assignment.assignment_id}"
                )
            assignment = GameTaskAssignment(
                assignment_id=assignment_id, world_id=world_id, base_id=base_id,
                actor_id=actor_id, task_type=task_type, payload_json=_dump(payload),
                target_json=_dump(target) if target is not None else None,
                route_json=_dump(route) if route is not None else None,
                status="assigned", version=1, assigned_at=_stamp(),
            )
            db.add(assignment)
            db.flush()
            self._append_task_event(
                db, world_id=world_id, assignment=assignment,
                event_type="task-assigned", topic="game.task.assigned",
                payload=self._task_snapshot(assignment),
            )
            return self._task_snapshot(assignment)

    @staticmethod
    def _task_snapshot(task: GameTaskAssignment) -> dict[str, Any]:
        return {
            "assignment_id": task.assignment_id, "world_id": task.world_id,
            "base_id": task.base_id, "actor_id": task.actor_id,
            "task_type": task.task_type, "payload": _load(task.payload_json, {}),
            "target": _load(task.target_json), "route": _load(task.route_json),
            "status": task.status, "result": _load(task.result_json),
            "error": task.error, "version": task.version,
            "assigned_at": task.assigned_at, "started_at": task.started_at,
            "finished_at": task.finished_at,
        }

    def transition_task(
        self, assignment_id: str, *, expected_version: int, status: str,
        result: Any = None, error: str | None = None, session: Any | None = None,
    ) -> dict[str, Any]:
        transitions = {
            "assigned": {"running", "cancelled"},
            "running": {"completed", "failed", "cancelled"},
        }
        context = SessionLocal.begin() if session is None else nullcontext(session)
        with context as db:
            task = db.get(GameTaskAssignment, assignment_id)
            if task is None:
                raise KeyError(f"unknown task assignment: {assignment_id}")
            serialized_result = _dump(result) if result is not None else None
            normalized_error = str(error)[:1000] if error is not None else None
            if task.version != expected_version:
                if (
                    task.version == expected_version + 1
                    and task.status == status
                    and task.result_json == serialized_result
                    and task.error == normalized_error
                ):
                    return self._task_snapshot(task)
                raise GameplayPersistenceConflict("task assignment version is stale")
            if status not in transitions.get(task.status, set()):
                raise ValueError(f"invalid task transition: {task.status} -> {status}")
            previous_status = task.status
            stamp = _stamp()
            values: dict[str, Any] = {
                "status": status,
                "version": expected_version + 1,
                "result_json": serialized_result,
                "error": normalized_error,
            }
            if status == "running":
                values["started_at"] = stamp
            if status in {"completed", "failed", "cancelled"}:
                values["finished_at"] = stamp
            changed = db.execute(
                update(GameTaskAssignment)
                .where(
                    GameTaskAssignment.assignment_id == assignment_id,
                    GameTaskAssignment.version == expected_version,
                    GameTaskAssignment.status == previous_status,
                )
                .values(**values)
            )
            if changed.rowcount != 1:
                raise GameplayPersistenceConflict("task assignment changed during transition")
            db.refresh(task)
            snapshot = self._task_snapshot(task)
            self._append_task_event(
                db, world_id=task.world_id, assignment=task,
                event_type=f"task-{status}", topic=f"game.task.{status}",
                payload=snapshot,
            )
            return snapshot

    def save_checkpoint(
        self, *, world_id: str, ownership_unit_id: str,
        state: dict[str, Any], expected_version: int,
    ) -> int:
        if expected_version < 0:
            raise ValueError("expected checkpoint version cannot be negative")
        with SessionLocal.begin() as session:
            if expected_version == 0:
                session.add(GameRuntimeCheckpoint(
                    world_id=world_id, ownership_unit_id=ownership_unit_id,
                    version=1, state_json=_dump(state), updated_at=_stamp(),
                ))
                try:
                    session.flush()
                except IntegrityError as exc:
                    raise GameplayPersistenceConflict("checkpoint was created by another writer") from exc
                return 1
            result = session.execute(
                update(GameRuntimeCheckpoint)
                .where(
                    GameRuntimeCheckpoint.world_id == world_id,
                    GameRuntimeCheckpoint.ownership_unit_id == ownership_unit_id,
                    GameRuntimeCheckpoint.version == expected_version,
                )
                .values(
                    version=expected_version + 1,
                    state_json=_dump(state),
                    updated_at=_stamp(),
                )
            )
            if result.rowcount != 1:
                raise GameplayPersistenceConflict("checkpoint version changed; reload before writing")
            return expected_version + 1

    def load_checkpoint(self, *, world_id: str, ownership_unit_id: str) -> tuple[dict[str, Any], int] | None:
        with SessionLocal() as session:
            record = session.get(GameRuntimeCheckpoint, (world_id, ownership_unit_id))
            if record is None:
                return None
            return _load(record.state_json, {}), record.version

    def lease_outbox(
        self, *, worker_id: str, limit: int = 100, lease_seconds: int = 30,
    ) -> list[OutboxMessage]:
        if not isinstance(worker_id, str) or not worker_id.strip() or limit <= 0 or lease_seconds <= 0:
            raise ValueError("worker_id, positive limit, and positive lease duration are required")
        now = _now()
        now_text = _stamp(now)
        lease_until = _stamp(now + timedelta(seconds=lease_seconds))
        leased_ids: list[str] = []
        with SessionLocal.begin() as session:
            candidates = session.query(GameOutboxEvent).filter(
                GameOutboxEvent.delivered_at.is_(None),
                or_(GameOutboxEvent.lease_until.is_(None), GameOutboxEvent.lease_until <= now_text),
            ).order_by(GameOutboxEvent.created_at).limit(limit).all()
            for item in candidates:
                changed = session.execute(
                    update(GameOutboxEvent)
                    .where(
                        GameOutboxEvent.event_id == item.event_id,
                        GameOutboxEvent.delivered_at.is_(None),
                        or_(GameOutboxEvent.lease_until.is_(None), GameOutboxEvent.lease_until <= now_text),
                    )
                    .values(lease_owner=worker_id, lease_until=lease_until, attempts=GameOutboxEvent.attempts + 1)
                )
                if changed.rowcount == 1:
                    leased_ids.append(item.event_id)
            if not leased_ids:
                return []
            rows = session.query(GameOutboxEvent).filter(
                GameOutboxEvent.event_id.in_(leased_ids),
                GameOutboxEvent.lease_owner == worker_id,
            ).all()
            return [
                OutboxMessage(row.event_id, row.world_id, row.topic, _load(row.payload_json, {}), row.attempts)
                for row in rows
            ]

    def acknowledge_outbox(self, *, event_id: str, worker_id: str) -> bool:
        with SessionLocal.begin() as session:
            result = session.execute(
                update(GameOutboxEvent)
                .where(
                    GameOutboxEvent.event_id == event_id,
                    GameOutboxEvent.lease_owner == worker_id,
                    GameOutboxEvent.delivered_at.is_(None),
                )
                .values(delivered_at=_stamp(), lease_owner=None, lease_until=None)
            )
            return result.rowcount == 1

    def consume_inbox_event(
        self, *, consumer_id: str, event_id: str,
        handler: Callable[[Any], None],
    ) -> bool:
        """Deduplicate an at-least-once event and commit its effects atomically."""
        if not isinstance(consumer_id, str) or not consumer_id.strip() or not isinstance(event_id, str) or not event_id.strip():
            raise ValueError("consumer_id and event_id are required")
        try:
            with SessionLocal.begin() as session:
                receipt = GameInboxReceipt(
                    consumer_id=consumer_id, event_id=event_id, processed_at=_stamp()
                )
                session.add(receipt)
                session.flush()
                handler(session)
                return True
        except IntegrityError:
            with SessionLocal() as session:
                existing = session.get(GameInboxReceipt, (consumer_id, event_id))
                if existing is not None:
                    return False
            raise
