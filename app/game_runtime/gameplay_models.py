"""PostgreSQL schema models for durable authoritative gameplay records.

ROLE: define relational records for Region state, ownership fences, receipts, events,
outbox, and recovery metadata.
FLOW: schema models are accessed through dedicated adapters -> authoritative writes
go only through PostgresAuthoritativeCommitter -> one PostgreSQL transaction locks
and validates the fence, checks state_version, and commits state/receipt/events/outbox.
LEVELS: L1 = authoritative gameplay durability architecture; L2 = PostgreSQL schema;
L3 = SQLAlchemy gameplay record models and constraints.
STATUS: IMPLEMENTED — schema models and constraints support the authoritative
transaction boundary; models themselves do not authorize writes.
NEXT: evolve schema only through the dedicated Alembic environment and keep migrations
aligned with the authoritative commit and recovery adapters.
LIMITS: never write authoritative tables independently. PostgreSQL row locks,
constraints, unique keys, and conditional updates enforce the transaction invariants;
the schema alone does not provide those guarantees.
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
    text,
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
        CheckConstraint(
            "control_plane_revision IS NULL OR control_plane_revision >= 1",
            name="ck_gameplay_fence_control_plane_revision_positive",
        ),
        CheckConstraint(
            "(grant_id IS NULL AND control_plane_revision IS NULL) OR "
            "(grant_id IS NOT NULL AND control_plane_revision IS NOT NULL "
            "AND lease_expires_at IS NOT NULL)",
            name="ck_gameplay_fence_grant_metadata_complete",
        ),
    )

    world_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    ownership_unit_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    owner_id: Mapped[str] = mapped_column(String(120), nullable=False)
    ownership_epoch: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # SHA-256 of the high-entropy Owner proof; plaintext proof is never persisted.
    # Nullable only for one-time bootstrap of rows created before this field existed.
    owner_proof_hash: Mapped[str | None] = mapped_column(String(64))
    # Control Plane transition that installed this Owner epoch.
    ownership_transition_id: Mapped[str | None] = mapped_column(String(160))
    coordinator_id: Mapped[str | None] = mapped_column(String(120))
    coordinator_epoch: Mapped[int | None] = mapped_column(BigInteger)
    coordinator_proof_hash: Mapped[str | None] = mapped_column(String(64))
    # Exact consensus grant identity; nullable only for legacy/local single-server grants.
    grant_id: Mapped[str | None] = mapped_column(String(160))
    control_plane_revision: Mapped[int | None] = mapped_column(BigInteger)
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


class PlayerActorDirectoryRecord(GameplayBase):
    """World-wide authenticated player-to-actor location projection."""

    __tablename__ = "gameplay_player_actor_directory"
    __table_args__ = (
        CheckConstraint(
            "player_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'",
            name="ck_gameplay_actor_directory_player_uuid_length",
        ),
        CheckConstraint("btrim(actor_id) <> ''", name="ck_gameplay_actor_directory_actor_nonempty"),
        CheckConstraint("btrim(ownership_unit_id) <> ''", name="ck_gameplay_actor_directory_region_nonempty"),
        CheckConstraint("location_version >= 1", name="ck_gameplay_actor_directory_location_version_positive"),
        UniqueConstraint("world_id", "actor_id", name="uq_gameplay_actor_directory_world_actor"),
        Index("ix_gameplay_actor_directory_region", "world_id", "ownership_unit_id"),
    )

    world_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    player_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    actor_id: Mapped[str] = mapped_column(String(160), nullable=False)
    ownership_unit_id: Mapped[str] = mapped_column(String(160), nullable=False)
    location_version: Mapped[int] = mapped_column(BigInteger, nullable=False, default=1, server_default="1")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class ActorRegionTransferRecord(GameplayBase):
    """Idempotency journal for the atomic two-Region actor handoff."""

    __tablename__ = "gameplay_actor_region_transfers"
    __table_args__ = (
        CheckConstraint(
            "player_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'",
            name="ck_gameplay_transfer_player_uuid_length",
        ),
        CheckConstraint("btrim(actor_id) <> ''", name="ck_gameplay_transfer_actor_nonempty"),
        CheckConstraint("btrim(source_region_id) <> ''", name="ck_gameplay_transfer_source_nonempty"),
        CheckConstraint("btrim(destination_region_id) <> ''", name="ck_gameplay_transfer_destination_nonempty"),
        CheckConstraint("source_region_id <> destination_region_id", name="ck_gameplay_transfer_regions_distinct"),
        CheckConstraint("source_expected_state_version >= 0 AND destination_expected_state_version >= 0", name="ck_gameplay_transfer_expected_versions_nonnegative"),
        CheckConstraint("source_committed_state_version IS NULL OR source_committed_state_version >= 1", name="ck_gameplay_transfer_source_committed_version_positive"),
        CheckConstraint("destination_committed_state_version IS NULL OR destination_committed_state_version >= 1", name="ck_gameplay_transfer_destination_committed_version_positive"),
        CheckConstraint("length(semantic_fingerprint) = 64", name="ck_gameplay_transfer_fingerprint_sha256"),
        CheckConstraint("btrim(command_source_id) <> '' AND btrim(command_id) <> ''", name="ck_gameplay_transfer_command_identity_nonempty"),
        CheckConstraint("status IN ('requested', 'prepared', 'committed', 'aborted', 'failed')", name="ck_gameplay_transfer_status"),
        CheckConstraint(
            "(status = 'committed' AND committed_at IS NOT NULL "
            "AND source_committed_state_version IS NOT NULL "
            "AND destination_committed_state_version IS NOT NULL) OR "
            "(status <> 'committed' AND committed_at IS NULL "
            "AND source_committed_state_version IS NULL "
            "AND destination_committed_state_version IS NULL)",
            name="ck_gameplay_transfer_commit_fields_consistent",
        ),
        CheckConstraint(
            "(status = 'committed' AND jsonb_typeof(committed_position) IS NOT DISTINCT FROM 'object' "
            "AND jsonb_typeof(committed_position->'x') IS NOT DISTINCT FROM 'number' "
            "AND jsonb_typeof(committed_position->'y') IS NOT DISTINCT FROM 'number') OR "
            "(status <> 'committed' AND committed_position IS NULL)",
            name="ck_gameplay_transfer_committed_position_consistent",
        ),
        UniqueConstraint("world_id", "command_source_id", "command_id", name="uq_gameplay_transfer_command_identity"),
        Index(
            "uq_gameplay_transfer_one_active_per_actor",
            "world_id", "actor_id", unique=True,
            postgresql_where=text("status IN ('requested', 'prepared')"),
        ),
        Index("ix_gameplay_transfer_player_created", "world_id", "player_id", "created_at"),
    )

    world_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    transfer_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    player_id: Mapped[str] = mapped_column(String(36), nullable=False)
    actor_id: Mapped[str] = mapped_column(String(160), nullable=False)
    source_region_id: Mapped[str] = mapped_column(String(160), nullable=False)
    destination_region_id: Mapped[str] = mapped_column(String(160), nullable=False)
    source_expected_state_version: Mapped[int] = mapped_column(BigInteger, nullable=False)
    destination_expected_state_version: Mapped[int] = mapped_column(BigInteger, nullable=False)
    source_committed_state_version: Mapped[int | None] = mapped_column(BigInteger)
    destination_committed_state_version: Mapped[int | None] = mapped_column(BigInteger)
    committed_position: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    semantic_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    command_source_id: Mapped[str] = mapped_column(String(160), nullable=False)
    command_id: Mapped[str] = mapped_column(String(160), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="requested", server_default="requested")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    prepared_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    committed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    aborted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
