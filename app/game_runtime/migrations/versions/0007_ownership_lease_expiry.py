"""Persist and enforce expiry of consensus-issued Region ownership leases.

Revision ID: 0007_ownership_lease_expiry
Revises: 0006_domain_event_order
"""
from alembic import op
import sqlalchemy as sa

revision = "0007_ownership_lease_expiry"
down_revision = "0006_domain_event_order"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "gameplay_ownership_fences",
        sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "ix_gameplay_fence_lease_expiry",
        "gameplay_ownership_fences",
        ["lease_expires_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_gameplay_fence_lease_expiry",
        table_name="gameplay_ownership_fences",
    )
    op.drop_column("gameplay_ownership_fences", "lease_expires_at")
