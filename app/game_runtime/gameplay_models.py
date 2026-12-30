"""PostgreSQL schema models for durable authoritative gameplay records.

These models describe the persistence schema only and do not authorize writes.
The concrete write boundary is PostgresAuthoritativeCommitter in
postgres_authoritative_commit.py. All authoritative command writes must go through
that adapter; do not write these tables independently. Its transaction enforces:

1. Lock gameplay_ownership_fences for (world_id, ownership_unit_id) using
   SELECT ... FOR UPDATE; compare Owner/Coordinator identities, epochs, and proof
   digests in the fence predicate, then check lease_expires_at against PostgreSQL's
   wall clock while still holding the row lock. Epoch fencing remains mandatory;
   a lease or local ControlPlane lookup alone is not sufficient.
2. Check the expected Region state_version and update the Region state using
   that version and the validated fence. Stale Owner epochs and stale state
   versions must fail closed.
3. In the same transaction, deduplicate by the receipt primary key
   (world_id, source_id, command_id), verify semantic_fingerprint/payload identity,
   and write the terminal COMPLETED receipt, domain events, and matching outbox
   rows together with the new state.
4. COMMIT is the only durable success point. On any validation, constraint, or
   write failure, roll back every write. Publish prepared in-memory state/events
   only after COMMIT; relay outbox rows only after commit with retry-safe delivery.

Use PostgreSQL transactions, row locks, constraints, unique keys, and conditional
updates directly. Do not introduce a generic transaction-manager abstraction.
The schema alone does not provide these guarantees. Apply schema changes through
the dedicated Alembic environment.
"""

from __future__ import annotations

from datetime import datetime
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
        CheckConstraint(
            "coordinator_epoch IS NULL OR coordinator_epoch >= 1",
            name="ck_gameplay_fence_coordinator_epoch_positive",
        ),
        CheckConstraint(
            "(coordinator_epoch IS NULL AND coordinator_id IS NULL "
            "AND coordinator_proof_hash IS NULL) OR "
            "(coordinator_epoch IS NOT NULL AND coordinator_id IS NOT NULL "
            "AND coordinator_proof_hash IS NOT NULL)",
            name="ck_gameplay_fence_coordinator_capability_complete",
        ),
        CheckConstraint(
            "owner_proof_hash IS NULL OR length(owner_proof_hash) = 64",
            name="ck_gameplay_fence_owner_proof_hash_length",
        ),
        CheckConstraint(
            "coordinator_proof_hash IS NULL OR length(coordinator_proof_hash) = 64",
            name="ck_gameplay_fence_coordinator_proof_hash_length",
        ),
    )

    world_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    ownership_unit_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    owner_id: Mapped[str] = mapped_column(String(120), nullable=False)
    ownership_epoch: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # SHA-256 of the high-entropy Owner proof; plaintext proof is never persisted.
    # Nullable only for one-time bootstrap of rows created before this field existed.
    owner_proof_hash: Mapped[str | None] = mapped_column(String(64))
    coordinator_id: Mapped[str | None] = mapped_column(String(120))
    coordinator_epoch: Mapped[int | None] = mapped_column(BigInteger)
    coordinator_proof_hash: Mapped[str | None] = mapped_column(String(64))
    # NULL is retained only for legacy single-server capabilities. Consensus
    # grants always install an expiry that PostgreSQL checks on every commit.
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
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
    state_version: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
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
        CheckConstraint(
            "committed_state_version IS NULL OR committed_state_version >= 1",
            name="ck_gameplay_receipt_committed_state_version_positive",
        ),
        Index("ix_gameplay_receipt_status_created", "status", "created_at"),
        Index(
            "ix_gameplay_receipt_region_pending",
            "world_id", "ownership_unit_id", "status", "created_at",
        ),
    )

    world_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    source_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    command_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    # Nullable only for legacy receipts created before durable ingress payloads.
    ownership_unit_id: Mapped[str | None] = mapped_column(String(160))
    command_payload: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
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
    # State version produced by the same transaction as this COMPLETED receipt.
    committed_state_version: Mapped[int | None] = mapped_column(BigInteger)


class DomainEventRecordModel(GameplayBase):
    __tablename__ = "gameplay_domain_events"
    __table_args__ = (
        CheckConstraint("event_index >= 0", name="ck_gameplay_event_index_nonnegative"),
        UniqueConstraint(
            "world_id", "ownership_unit_id", "aggregate_id",
            "aggregate_version", "event_index",
            name="uq_gameplay_event_aggregate_sequence",
        ),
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
    event_index: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    event_type: Mapped[str] = mapped_column(String(160), nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class OutboxRecord(GameplayBase):
    __tablename__ = "gameplay_outbox"
    __table_args__ = (
        CheckConstraint("attempts >= 0", name="ck_gameplay_outbox_attempts_nonnegative"),
        CheckConstraint(
            "(claim_token IS NULL AND claim_expires_at IS NULL) OR "
            "(claim_token IS NOT NULL AND claim_expires_at IS NOT NULL)",
            name="ck_gameplay_outbox_claim_pair",
        ),
        Index("ix_gameplay_outbox_pending", "available_at", "event_id"),
        Index(
            "ix_gameplay_outbox_claimable",
            "published_at", "available_at", "claim_expires_at",
        ),
    )

    event_id: Mapped[str] = mapped_column(
        String(160),
        ForeignKey("gameplay_domain_events.event_id", ondelete="RESTRICT"),
        primary_key=True,
    )
    available_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error: Mapped[str | None] = mapped_column(Text)
    # A short lease lets workers publish outside the claim transaction. Expired
    # leases are reclaimable; delivery is therefore at-least-once, not exactly-once.
    claim_token: Mapped[str | None] = mapped_column(String(64))
    claim_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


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
