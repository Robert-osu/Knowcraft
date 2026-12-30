"""Add leased, retryable delivery claims to the transactional outbox.

Revision ID: 0005_outbox_delivery_leases
Revises: 0004_durable_command_ingress
"""
from alembic import op
import sqlalchemy as sa

revision = "0005_outbox_delivery_leases"
down_revision = "0004_durable_command_ingress"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "gameplay_outbox",
        sa.Column("claim_token", sa.String(64), nullable=True),
    )
    op.add_column(
        "gameplay_outbox",
        sa.Column("claim_expires_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_check_constraint(
        "ck_gameplay_outbox_attempts_nonnegative",
        "gameplay_outbox",
        "attempts >= 0",
    )
    op.create_check_constraint(
        "ck_gameplay_outbox_claim_pair",
        "gameplay_outbox",
        "(claim_token IS NULL AND claim_expires_at IS NULL) OR "
        "(claim_token IS NOT NULL AND claim_expires_at IS NOT NULL)",
    )
    op.create_index(
        "ix_gameplay_outbox_claimable",
        "gameplay_outbox",
        ["published_at", "available_at", "claim_expires_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_gameplay_outbox_claimable", table_name="gameplay_outbox")
    op.drop_constraint("ck_gameplay_outbox_claim_pair", "gameplay_outbox", type_="check")
    op.drop_constraint(
        "ck_gameplay_outbox_attempts_nonnegative", "gameplay_outbox", type_="check"
    )
    op.drop_column("gameplay_outbox", "claim_expires_at")
    op.drop_column("gameplay_outbox", "claim_token")
