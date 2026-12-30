"""Persist event order within each aggregate version.

Revision ID: 0006_domain_event_order
Revises: 0005_outbox_delivery_leases
"""
from alembic import op
import sqlalchemy as sa

revision = "0006_domain_event_order"
down_revision = "0005_outbox_delivery_leases"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "gameplay_domain_events",
        sa.Column("event_index", sa.Integer(), nullable=True),
    )
    # Existing events predate explicit sequence metadata. Give them a stable
    # deterministic order before making the field mandatory.
    op.execute(
        """
        WITH ranked AS (
            SELECT event_id,
                   row_number() OVER (
                       PARTITION BY world_id, ownership_unit_id, aggregate_id, aggregate_version
                       ORDER BY event_id
                   ) - 1 AS event_index
            FROM gameplay_domain_events
        )
        UPDATE gameplay_domain_events AS events
        SET event_index = ranked.event_index
        FROM ranked
        WHERE events.event_id = ranked.event_id
        """
    )
    op.alter_column("gameplay_domain_events", "event_index", nullable=False)
    op.create_check_constraint(
        "ck_gameplay_event_index_nonnegative",
        "gameplay_domain_events",
        "event_index >= 0",
    )
    op.create_unique_constraint(
        "uq_gameplay_event_aggregate_sequence",
        "gameplay_domain_events",
        ["world_id", "ownership_unit_id", "aggregate_id", "aggregate_version", "event_index"],
    )


def downgrade() -> None:
    op.drop_constraint(
        "uq_gameplay_event_aggregate_sequence", "gameplay_domain_events", type_="unique"
    )
    op.drop_constraint(
        "ck_gameplay_event_index_nonnegative", "gameplay_domain_events", type_="check"
    )
    op.drop_column("gameplay_domain_events", "event_index")
