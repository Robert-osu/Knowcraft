"""Add database-side Owner proof and command commit version.

Revision ID: 0002_authoritative_commit
Revises: 0001_gameplay_core
"""

from alembic import op
import sqlalchemy as sa

revision = "0002_authoritative_commit"
down_revision = "0001_gameplay_core"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Existing fence rows remain non-authoritative until a trusted Owner installs
    # a proof at the same epoch (one-time bootstrap) or a newer epoch.
    op.add_column(
        "gameplay_ownership_fences",
        sa.Column("owner_proof_hash", sa.String(64), nullable=True),
    )
    # Lets a duplicate command return the version it originally committed, even
    # after the Region has advanced through subsequent commands.
    op.add_column(
        "gameplay_command_receipts",
        sa.Column("committed_state_version", sa.BigInteger(), nullable=True),
    )
    op.create_check_constraint(
        "ck_gameplay_receipt_committed_state_version_positive",
        "gameplay_command_receipts",
        "committed_state_version IS NULL OR committed_state_version >= 1",
    )


def downgrade() -> None:
    op.drop_constraint(
        "ck_gameplay_receipt_committed_state_version_positive",
        "gameplay_command_receipts",
        type_="check",
    )
    op.drop_column("gameplay_command_receipts", "committed_state_version")
    op.drop_column("gameplay_ownership_fences", "owner_proof_hash")
