"""PostgreSQL schema models for durable authoritative gameplay records.

These models describe the persistence schema only. They do not authorize writes:
the trusted commit boundary, database-side capability/proof verification, and
fence-serialized commit procedure must be implemented before authoritative commits
are enabled. Apply schema changes through the dedicated Alembic environment.
"""

from __future__ import annotations

from datetime import datetime
import uuid
from typing import Any

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class GameplayBase(DeclarativeBase):
    pass


class OwnershipFenceRecord(GameplayBase):
    __tablename__ = "gameplay_ownership_fences"
    __table_args__ = (
        CheckConstraint("ownership_epoch >= 1", name="ck_gameplay_fence_epoch_positive"),
    )

    world_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    ownership_unit_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    owner_id: Mapped[str] = mapped_column(String(120), nullable=False)
    ownership_epoch: Mapped[int] = mapped_column(BigInteger, nullable=False)
    installed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class RegionStateRecord(GameplayBase):
    __tablename__ = "gameplay_region_states"
    __table_args__ = (
        ForeignKeyConstraint(
            ["world_id", "ownership_unit_id"],
            [
                "gameplay_ownership_fences.world_id",
                "gameplay_ownership_fences.ownership_unit_id",
            ],
            name="fk_gameplay_state_ownership_fence",
            ondelete="RESTRICT",
        ),
        CheckConstraint("state_version >= 0", name="ck_gameplay_state_version_nonnegative"),
    )

    world_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    ownership_unit_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    state_version: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    state: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class CommandReceiptRecord(GameplayBase):
    __tablename__ = "gameplay_command_receipts"
    __table_args__ = (
        CheckConstraint(
            "status IN ('received', 'queued', 'executing', 'completed', 'rejected', 'failed')",
            name="ck_gameplay_receipt_status",
        ),
        UniqueConstraint(
            "world_id", "source_id", "command_id",
            name="uq_gameplay_receipt_identity",
        ),
        Index("ix_gameplay_receipt_status_created", "status", "created_at"),
    )

    world_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    source_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    command_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    actor_id: Mapped[str] = mapped_column(String(160), nullable=False)
    command_type: Mapped[str] = mapped_column(String(160), nullable=False)
    payload_version: Mapped[int] = mapped_column(Integer, nullable=False)
    payload_digest: Mapped[str] = mapped_column(String(64), nullable=False)
    semantic_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    result: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    error_code: Mapped[str | None] = mapped_column(String(160))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class DomainEventRecordModel(GameplayBase):
    __tablename__ = "gameplay_domain_events"
    __table_args__ = (
        Index(
            "ix_gameplay_events_unit_occurred",
            "world_id", "ownership_unit_id", "occurred_at",
        ),
    )

    event_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    world_id: Mapped[str] = mapped_column(String(120), nullable=False)
    ownership_unit_id: Mapped[str] = mapped_column(String(160), nullable=False)
    aggregate_id: Mapped[str] = mapped_column(String(160), nullable=False)
    aggregate_version: Mapped[int] = mapped_column(BigInteger, nullable=False)
    event_type: Mapped[str] = mapped_column(String(160), nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class OutboxRecord(GameplayBase):
    __tablename__ = "gameplay_outbox"
    __table_args__ = (
        Index("ix_gameplay_outbox_pending", "available_at", "event_id"),
    )

    event_id: Mapped[str] = mapped_column(
        String(160),
        ForeignKey("gameplay_domain_events.event_id", ondelete="RESTRICT"),
        primary_key=True,
    )
    available_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error: Mapped[str | None] = mapped_column(Text)


class TaskAssignmentRecordModel(GameplayBase):
    __tablename__ = "gameplay_task_assignments"
    __table_args__ = (
        CheckConstraint("version >= 1", name="ck_gameplay_assignment_version_positive"),
        Index(
            "ix_gameplay_assignments_actor",
            "world_id", "base_id", "actor_id", "status",
        ),
    )

    assignment_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    world_id: Mapped[str] = mapped_column(String(120), nullable=False)
    base_id: Mapped[str] = mapped_column(String(160), nullable=False)
    actor_id: Mapped[str] = mapped_column(String(160), nullable=False)
    task_type: Mapped[str] = mapped_column(String(160), nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    target: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    route: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONB)
    status: Mapped[str] = mapped_column(String(40), nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    result: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    error_code: Mapped[str | None] = mapped_column(String(160))
    assigned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class RuntimeCheckpointRecord(GameplayBase):
    __tablename__ = "gameplay_runtime_checkpoints"
    __table_args__ = (
        ForeignKeyConstraint(
            ["world_id", "ownership_unit_id"],
            [
                "gameplay_ownership_fences.world_id",
                "gameplay_ownership_fences.ownership_unit_id",
            ],
            name="fk_gameplay_checkpoint_ownership_fence",
            ondelete="RESTRICT",
        ),
        CheckConstraint("schema_version >= 1", name="ck_gameplay_checkpoint_schema_positive"),
        CheckConstraint("state_version >= 0", name="ck_gameplay_checkpoint_state_nonnegative"),
    )

    world_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    ownership_unit_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False)
    state_version: Mapped[int] = mapped_column(BigInteger, nullable=False)
    state: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    captured_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
