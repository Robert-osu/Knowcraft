"""Create the initial PostgreSQL gameplay persistence schema.

Revision ID: 0001_gameplay_core
Revises:
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0001_gameplay_core"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "gameplay_ownership_fences",
        sa.Column("world_id", sa.String(120), nullable=False),
        sa.Column("ownership_unit_id", sa.String(160), nullable=False),
        sa.Column("owner_id", sa.String(120), nullable=False),
        sa.Column("ownership_epoch", sa.BigInteger(), nullable=False),
        sa.Column("installed_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("ownership_epoch >= 1", name="ck_gameplay_fence_epoch_positive"),
        sa.PrimaryKeyConstraint("world_id", "ownership_unit_id"),
    )
    op.create_table(
        "gameplay_region_states",
        sa.Column("world_id", sa.String(120), nullable=False),
        sa.Column("ownership_unit_id", sa.String(160), nullable=False),
        sa.Column("state_version", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column("state", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("state_version >= 0", name="ck_gameplay_state_version_nonnegative"),
        sa.ForeignKeyConstraint(
            ["world_id", "ownership_unit_id"],
            ["gameplay_ownership_fences.world_id", "gameplay_ownership_fences.ownership_unit_id"],
            name="fk_gameplay_state_ownership_fence",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("world_id", "ownership_unit_id"),
    )
    op.create_table(
        "gameplay_command_receipts",
        sa.Column("world_id", sa.String(120), nullable=False),
        sa.Column("source_id", sa.String(160), nullable=False),
        sa.Column("command_id", sa.String(160), nullable=False),
        sa.Column("actor_id", sa.String(160), nullable=False),
        sa.Column("command_type", sa.String(160), nullable=False),
        sa.Column("payload_version", sa.Integer(), nullable=False),
        sa.Column("payload_digest", sa.String(64), nullable=False),
        sa.Column("semantic_fingerprint", sa.String(64), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("result", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("error_code", sa.String(160), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "status IN ('received', 'queued', 'executing', 'completed', 'rejected', 'failed')",
            name="ck_gameplay_receipt_status",
        ),
        sa.PrimaryKeyConstraint("world_id", "source_id", "command_id"),
    )
    op.create_index(
        "ix_gameplay_receipt_status_created",
        "gameplay_command_receipts",
        ["status", "created_at"],
    )
    op.create_table(
        "gameplay_domain_events",
        sa.Column("event_id", sa.String(160), nullable=False),
        sa.Column("world_id", sa.String(120), nullable=False),
        sa.Column("ownership_unit_id", sa.String(160), nullable=False),
        sa.Column("aggregate_id", sa.String(160), nullable=False),
        sa.Column("aggregate_version", sa.BigInteger(), nullable=False),
        sa.Column("event_type", sa.String(160), nullable=False),
        sa.Column("payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("event_id"),
    )
    op.create_index(
        "ix_gameplay_events_unit_occurred",
        "gameplay_domain_events",
        ["world_id", "ownership_unit_id", "occurred_at"],
    )
    op.create_table(
        "gameplay_outbox",
        sa.Column("event_id", sa.String(160), nullable=False),
        sa.Column("available_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.ForeignKeyConstraint(
            ["event_id"], ["gameplay_domain_events.event_id"],
            name="fk_gameplay_outbox_event", ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("event_id"),
    )
    op.create_index(
        "ix_gameplay_outbox_pending",
        "gameplay_outbox",
        ["available_at", "event_id"],
    )
    op.create_table(
        "gameplay_task_assignments",
        sa.Column("assignment_id", sa.String(160), nullable=False),
        sa.Column("world_id", sa.String(120), nullable=False),
        sa.Column("base_id", sa.String(160), nullable=False),
        sa.Column("actor_id", sa.String(160), nullable=False),
        sa.Column("task_type", sa.String(160), nullable=False),
        sa.Column("payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("target", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("route", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("status", sa.String(40), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("result", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("error_code", sa.String(160), nullable=True),
        sa.Column("assigned_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("version >= 1", name="ck_gameplay_assignment_version_positive"),
        sa.PrimaryKeyConstraint("assignment_id"),
    )
    op.create_index(
        "ix_gameplay_assignments_actor",
        "gameplay_task_assignments",
        ["world_id", "base_id", "actor_id", "status"],
    )
    op.create_table(
        "gameplay_runtime_checkpoints",
        sa.Column("world_id", sa.String(120), nullable=False),
        sa.Column("ownership_unit_id", sa.String(160), nullable=False),
        sa.Column("schema_version", sa.Integer(), nullable=False),
        sa.Column("state_version", sa.BigInteger(), nullable=False),
        sa.Column("state", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("captured_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("schema_version >= 1", name="ck_gameplay_checkpoint_schema_positive"),
        sa.CheckConstraint("state_version >= 0", name="ck_gameplay_checkpoint_state_nonnegative"),
        sa.ForeignKeyConstraint(
            ["world_id", "ownership_unit_id"],
            ["gameplay_ownership_fences.world_id", "gameplay_ownership_fences.ownership_unit_id"],
            name="fk_gameplay_checkpoint_ownership_fence",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("world_id", "ownership_unit_id"),
    )


def downgrade() -> None:
    op.drop_table("gameplay_runtime_checkpoints")
    op.drop_index("ix_gameplay_assignments_actor", table_name="gameplay_task_assignments")
    op.drop_table("gameplay_task_assignments")
    op.drop_index("ix_gameplay_outbox_pending", table_name="gameplay_outbox")
    op.drop_table("gameplay_outbox")
    op.drop_index("ix_gameplay_events_unit_occurred", table_name="gameplay_domain_events")
    op.drop_table("gameplay_domain_events")
    op.drop_index("ix_gameplay_receipt_status_created", table_name="gameplay_command_receipts")
    op.drop_table("gameplay_command_receipts")
    op.drop_table("gameplay_region_states")
    op.drop_table("gameplay_ownership_fences")
