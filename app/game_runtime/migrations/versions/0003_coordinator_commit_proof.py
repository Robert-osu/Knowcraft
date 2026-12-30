"""Persist Coordinator proof and epoch in the gameplay fence.

Revision ID: 0003_coordinator_commit_proof
Revises: 0002_authoritative_commit
"""

from alembic import op
import sqlalchemy as sa

revision = "0003_coordinator_commit_proof"
down_revision = "0002_authoritative_commit"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Nullable for a controlled bootstrap of existing local fence rows. Commits
    # fail closed until a trusted coordinator installs these values.
    op.add_column(
        "gameplay_ownership_fences",
        sa.Column("coordinator_id", sa.String(120), nullable=True),
    )
    op.add_column(
        "gameplay_ownership_fences",
        sa.Column("coordinator_epoch", sa.BigInteger(), nullable=True),
    )
    op.add_column(
        "gameplay_ownership_fences",
        sa.Column("coordinator_proof_hash", sa.String(64), nullable=True),
    )
    op.create_check_constraint(
        "ck_gameplay_fence_coordinator_epoch_positive",
        "gameplay_ownership_fences",
        "coordinator_epoch IS NULL OR coordinator_epoch >= 1",
    )
    op.create_check_constraint(
        "ck_gameplay_fence_coordinator_capability_complete",
        "gameplay_ownership_fences",
        "(coordinator_epoch IS NULL AND coordinator_id IS NULL "
        "AND coordinator_proof_hash IS NULL) OR "
        "(coordinator_epoch IS NOT NULL AND coordinator_id IS NOT NULL "
        "AND coordinator_proof_hash IS NOT NULL)",
    )
    op.create_check_constraint(
        "ck_gameplay_fence_owner_proof_hash_length",
        "gameplay_ownership_fences",
        "owner_proof_hash IS NULL OR length(owner_proof_hash) = 64",
    )
    op.create_check_constraint(
        "ck_gameplay_fence_coordinator_proof_hash_length",
        "gameplay_ownership_fences",
        "coordinator_proof_hash IS NULL OR length(coordinator_proof_hash) = 64",
    )


def downgrade() -> None:
    op.drop_constraint(
        "ck_gameplay_fence_coordinator_proof_hash_length",
        "gameplay_ownership_fences",
        type_="check",
    )
    op.drop_constraint(
        "ck_gameplay_fence_owner_proof_hash_length",
        "gameplay_ownership_fences",
        type_="check",
    )
    op.drop_constraint(
        "ck_gameplay_fence_coordinator_capability_complete",
        "gameplay_ownership_fences",
        type_="check",
    )
    op.drop_constraint(
        "ck_gameplay_fence_coordinator_epoch_positive",
        "gameplay_ownership_fences",
        type_="check",
    )
    op.drop_column("gameplay_ownership_fences", "coordinator_proof_hash")
    op.drop_column("gameplay_ownership_fences", "coordinator_epoch")
    op.drop_column("gameplay_ownership_fences", "coordinator_id")
