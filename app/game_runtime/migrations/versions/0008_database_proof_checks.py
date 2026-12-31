"""Persist exact Control Plane grant metadata and enable DB-side proof hashing.

Revision ID: 0008_database_proof_checks
Revises: 0007_ownership_lease_expiry
"""

from alembic import op
import sqlalchemy as sa

revision = "0008_database_proof_checks"
down_revision = "0007_ownership_lease_expiry"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # pgcrypto lets the authoritative SQL predicate hash the presented Owner and
    # Coordinator secrets itself, instead of trusting a digest computed by Python.
    op.execute("CREATE EXTENSION IF NOT EXISTS pgcrypto")
    op.add_column(
        "gameplay_ownership_fences",
        sa.Column("grant_id", sa.String(160), nullable=True),
    )
    op.add_column(
        "gameplay_ownership_fences",
        sa.Column("control_plane_revision", sa.BigInteger(), nullable=True),
    )
    op.create_check_constraint(
        "ck_gameplay_fence_control_plane_revision_positive",
        "gameplay_ownership_fences",
        "control_plane_revision IS NULL OR control_plane_revision >= 1",
    )
    op.create_check_constraint(
        "ck_gameplay_fence_grant_metadata_complete",
        "gameplay_ownership_fences",
        "(grant_id IS NULL AND control_plane_revision IS NULL AND lease_expires_at IS NULL) "
        "OR (grant_id IS NOT NULL AND control_plane_revision IS NOT NULL "
        "AND lease_expires_at IS NOT NULL)",
    )


def downgrade() -> None:
    op.drop_constraint(
        "ck_gameplay_fence_grant_metadata_complete",
        "gameplay_ownership_fences",
        type_="check",
    )
    op.drop_constraint(
        "ck_gameplay_fence_control_plane_revision_positive",
        "gameplay_ownership_fences",
        type_="check",
    )
    op.drop_column("gameplay_ownership_fences", "control_plane_revision")
    op.drop_column("gameplay_ownership_fences", "grant_id")
    # pgcrypto may be shared by unrelated application features; do not drop it.
