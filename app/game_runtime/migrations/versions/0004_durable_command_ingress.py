"""Persist full command envelopes at durable ingress.

Revision ID: 0004_durable_command_ingress
Revises: 0003_coordinator_commit_proof
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0004_durable_command_ingress"
down_revision = "0003_coordinator_commit_proof"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "gameplay_command_receipts",
        sa.Column("ownership_unit_id", sa.String(160), nullable=True),
    )
    op.add_column(
        "gameplay_command_receipts",
        sa.Column("command_payload", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )
    op.create_index(
        "ix_gameplay_receipt_region_pending",
        "gameplay_command_receipts",
        ["world_id", "ownership_unit_id", "status", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_gameplay_receipt_region_pending",
        table_name="gameplay_command_receipts",
    )
    op.drop_column("gameplay_command_receipts", "command_payload")
    op.drop_column("gameplay_command_receipts", "ownership_unit_id")
