"""Add the world-wide player actor directory and durable Region transfer journal.

Revision ID: 0018_actor_region_transfer
Revises: 0017_identity_accounts
"""
from alembic import op
import sqlalchemy as sa

revision = "0018_actor_region_transfer"
down_revision = "0017_identity_accounts"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "gameplay_player_actor_directory",
        sa.Column("world_id", sa.String(120), primary_key=True),
        sa.Column("player_id", sa.String(36), primary_key=True),
        sa.Column("actor_id", sa.String(160), nullable=False),
        sa.Column("ownership_unit_id", sa.String(160), nullable=False),
        sa.Column("location_version", sa.BigInteger(), nullable=False, server_default="1"),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("player_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", name="ck_gameplay_actor_directory_player_uuid_length"),
        sa.CheckConstraint("btrim(actor_id) <> ''", name="ck_gameplay_actor_directory_actor_nonempty"),
        sa.CheckConstraint("btrim(ownership_unit_id) <> ''", name="ck_gameplay_actor_directory_region_nonempty"),
        sa.CheckConstraint("location_version >= 1", name="ck_gameplay_actor_directory_location_version_positive"),
        sa.UniqueConstraint("world_id", "actor_id", name="uq_gameplay_actor_directory_world_actor"),
    )
    op.create_index(
        "ix_gameplay_actor_directory_region",
        "gameplay_player_actor_directory",
        ["world_id", "ownership_unit_id"],
    )

    op.create_table(
        "gameplay_actor_region_transfers",
        sa.Column("world_id", sa.String(120), primary_key=True),
        sa.Column("transfer_id", sa.String(160), primary_key=True),
        sa.Column("player_id", sa.String(36), nullable=False),
        sa.Column("actor_id", sa.String(160), nullable=False),
        sa.Column("source_region_id", sa.String(160), nullable=False),
        sa.Column("destination_region_id", sa.String(160), nullable=False),
        sa.Column("source_expected_state_version", sa.BigInteger(), nullable=False),
        sa.Column("destination_expected_state_version", sa.BigInteger(), nullable=False),
        sa.Column("source_committed_state_version", sa.BigInteger()),
        sa.Column("destination_committed_state_version", sa.BigInteger()),
        sa.Column("semantic_fingerprint", sa.String(64), nullable=False),
        sa.Column("command_source_id", sa.String(160), nullable=False),
        sa.Column("command_id", sa.String(160), nullable=False),
        sa.Column("status", sa.String(16), nullable=False, server_default="requested"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("prepared_at", sa.DateTime(timezone=True)),
        sa.Column("committed_at", sa.DateTime(timezone=True)),
        sa.Column("aborted_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("length(player_id) = 36", name="ck_gameplay_transfer_player_uuid_length"),
        sa.CheckConstraint("btrim(actor_id) <> ''", name="ck_gameplay_transfer_actor_nonempty"),
        sa.CheckConstraint("btrim(source_region_id) <> ''", name="ck_gameplay_transfer_source_nonempty"),
        sa.CheckConstraint("btrim(destination_region_id) <> ''", name="ck_gameplay_transfer_destination_nonempty"),
        sa.CheckConstraint("source_region_id <> destination_region_id", name="ck_gameplay_transfer_regions_distinct"),
        sa.CheckConstraint("source_expected_state_version >= 0 AND destination_expected_state_version >= 0", name="ck_gameplay_transfer_expected_versions_nonnegative"),
        sa.CheckConstraint("source_committed_state_version IS NULL OR source_committed_state_version >= 1", name="ck_gameplay_transfer_source_committed_version_positive"),
        sa.CheckConstraint("destination_committed_state_version IS NULL OR destination_committed_state_version >= 1", name="ck_gameplay_transfer_destination_committed_version_positive"),
        sa.CheckConstraint("length(semantic_fingerprint) = 64", name="ck_gameplay_transfer_fingerprint_sha256"),
        sa.CheckConstraint("btrim(command_source_id) <> '' AND btrim(command_id) <> ''", name="ck_gameplay_transfer_command_identity_nonempty"),
        sa.CheckConstraint("status IN ('requested', 'prepared', 'committed', 'aborted', 'failed')", name="ck_gameplay_transfer_status"),
        sa.CheckConstraint(
            "(status = 'committed' AND committed_at IS NOT NULL "
            "AND source_committed_state_version IS NOT NULL "
            "AND destination_committed_state_version IS NOT NULL) OR "
            "(status <> 'committed' AND committed_at IS NULL "
            "AND source_committed_state_version IS NULL "
            "AND destination_committed_state_version IS NULL)",
            name="ck_gameplay_transfer_commit_fields_consistent",
        ),
        sa.UniqueConstraint("world_id", "command_source_id", "command_id", name="uq_gameplay_transfer_command_identity"),
    )
    op.create_index(
        "uq_gameplay_transfer_one_active_per_actor",
        "gameplay_actor_region_transfers",
        ["world_id", "actor_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('requested', 'prepared')"),
    )
    op.create_index(
        "ix_gameplay_transfer_player_created",
        "gameplay_actor_region_transfers",
        ["world_id", "player_id", "created_at"],
    )

    # Runtime and fencer may inspect directory/journal rows but cannot mutate
    # them. Only the future dual-fence SECURITY DEFINER procedure may write.
    op.execute("""
    REVOKE ALL ON public.gameplay_player_actor_directory,
        public.gameplay_actor_region_transfers
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    GRANT SELECT ON public.gameplay_player_actor_directory,
        public.gameplay_actor_region_transfers
        TO knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE SELECT ON public.gameplay_player_actor_directory,
        public.gameplay_actor_region_transfers
        FROM knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    """)
    op.drop_index("ix_gameplay_transfer_player_created", table_name="gameplay_actor_region_transfers")
    op.drop_index("uq_gameplay_transfer_one_active_per_actor", table_name="gameplay_actor_region_transfers")
    op.drop_table("gameplay_actor_region_transfers")
    op.drop_index("ix_gameplay_actor_directory_region", table_name="gameplay_player_actor_directory")
    op.drop_table("gameplay_player_actor_directory")
", name="ck_gameplay_actor_directory_player_uuid_length"),
        sa.CheckConstraint("btrim(actor_id) <> ''", name="ck_gameplay_actor_directory_actor_nonempty"),
        sa.CheckConstraint("btrim(ownership_unit_id) <> ''", name="ck_gameplay_actor_directory_region_nonempty"),
        sa.CheckConstraint("location_version >= 1", name="ck_gameplay_actor_directory_location_version_positive"),
        sa.UniqueConstraint("world_id", "actor_id", name="uq_gameplay_actor_directory_world_actor"),
    )
    op.create_index(
        "ix_gameplay_actor_directory_region",
        "gameplay_player_actor_directory",
        ["world_id", "ownership_unit_id"],
    )

    op.create_table(
        "gameplay_actor_region_transfers",
        sa.Column("world_id", sa.String(120), primary_key=True),
        sa.Column("transfer_id", sa.String(160), primary_key=True),
        sa.Column("player_id", sa.String(36), nullable=False),
        sa.Column("actor_id", sa.String(160), nullable=False),
        sa.Column("source_region_id", sa.String(160), nullable=False),
        sa.Column("destination_region_id", sa.String(160), nullable=False),
        sa.Column("source_expected_state_version", sa.BigInteger(), nullable=False),
        sa.Column("destination_expected_state_version", sa.BigInteger(), nullable=False),
        sa.Column("source_committed_state_version", sa.BigInteger()),
        sa.Column("destination_committed_state_version", sa.BigInteger()),
        sa.Column("semantic_fingerprint", sa.String(64), nullable=False),
        sa.Column("command_source_id", sa.String(160), nullable=False),
        sa.Column("command_id", sa.String(160), nullable=False),
        sa.Column("status", sa.String(16), nullable=False, server_default="requested"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("prepared_at", sa.DateTime(timezone=True)),
        sa.Column("committed_at", sa.DateTime(timezone=True)),
        sa.Column("aborted_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("player_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", name="ck_gameplay_transfer_player_uuid_length"),
        sa.CheckConstraint("btrim(actor_id) <> ''", name="ck_gameplay_transfer_actor_nonempty"),
        sa.CheckConstraint("btrim(source_region_id) <> ''", name="ck_gameplay_transfer_source_nonempty"),
        sa.CheckConstraint("btrim(destination_region_id) <> ''", name="ck_gameplay_transfer_destination_nonempty"),
        sa.CheckConstraint("source_region_id <> destination_region_id", name="ck_gameplay_transfer_regions_distinct"),
        sa.CheckConstraint("source_expected_state_version >= 0 AND destination_expected_state_version >= 0", name="ck_gameplay_transfer_expected_versions_nonnegative"),
        sa.CheckConstraint("source_committed_state_version IS NULL OR source_committed_state_version >= 1", name="ck_gameplay_transfer_source_committed_version_positive"),
        sa.CheckConstraint("destination_committed_state_version IS NULL OR destination_committed_state_version >= 1", name="ck_gameplay_transfer_destination_committed_version_positive"),
        sa.CheckConstraint("length(semantic_fingerprint) = 64", name="ck_gameplay_transfer_fingerprint_sha256"),
        sa.CheckConstraint("btrim(command_source_id) <> '' AND btrim(command_id) <> ''", name="ck_gameplay_transfer_command_identity_nonempty"),
        sa.CheckConstraint("status IN ('requested', 'prepared', 'committed', 'aborted', 'failed')", name="ck_gameplay_transfer_status"),
        sa.CheckConstraint(
            "(status = 'committed' AND committed_at IS NOT NULL "
            "AND source_committed_state_version IS NOT NULL "
            "AND destination_committed_state_version IS NOT NULL) OR "
            "(status <> 'committed' AND committed_at IS NULL "
            "AND source_committed_state_version IS NULL "
            "AND destination_committed_state_version IS NULL)",
            name="ck_gameplay_transfer_commit_fields_consistent",
        ),
        sa.UniqueConstraint("world_id", "command_source_id", "command_id", name="uq_gameplay_transfer_command_identity"),
    )
    op.create_index(
        "uq_gameplay_transfer_one_active_per_actor",
        "gameplay_actor_region_transfers",
        ["world_id", "actor_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('requested', 'prepared')"),
    )
    op.create_index(
        "ix_gameplay_transfer_player_created",
        "gameplay_actor_region_transfers",
        ["world_id", "player_id", "created_at"],
    )

    # Runtime and fencer may inspect directory/journal rows but cannot mutate
    # them. Only the future dual-fence SECURITY DEFINER procedure may write.
    op.execute("""
    REVOKE ALL ON public.gameplay_player_actor_directory,
        public.gameplay_actor_region_transfers
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    GRANT SELECT ON public.gameplay_player_actor_directory,
        public.gameplay_actor_region_transfers
        TO knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE SELECT ON public.gameplay_player_actor_directory,
        public.gameplay_actor_region_transfers
        FROM knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    """)
    op.drop_index("ix_gameplay_transfer_player_created", table_name="gameplay_actor_region_transfers")
    op.drop_index("uq_gameplay_transfer_one_active_per_actor", table_name="gameplay_actor_region_transfers")
    op.drop_table("gameplay_actor_region_transfers")
    op.drop_index("ix_gameplay_actor_directory_region", table_name="gameplay_player_actor_directory")
    op.drop_table("gameplay_player_actor_directory")
", name="ck_gameplay_transfer_player_uuid_length"),
        sa.CheckConstraint("btrim(actor_id) <> ''", name="ck_gameplay_transfer_actor_nonempty"),
        sa.CheckConstraint("btrim(source_region_id) <> ''", name="ck_gameplay_transfer_source_nonempty"),
        sa.CheckConstraint("btrim(destination_region_id) <> ''", name="ck_gameplay_transfer_destination_nonempty"),
        sa.CheckConstraint("source_region_id <> destination_region_id", name="ck_gameplay_transfer_regions_distinct"),
        sa.CheckConstraint("source_expected_state_version >= 0 AND destination_expected_state_version >= 0", name="ck_gameplay_transfer_expected_versions_nonnegative"),
        sa.CheckConstraint("source_committed_state_version IS NULL OR source_committed_state_version >= 1", name="ck_gameplay_transfer_source_committed_version_positive"),
        sa.CheckConstraint("destination_committed_state_version IS NULL OR destination_committed_state_version >= 1", name="ck_gameplay_transfer_destination_committed_version_positive"),
        sa.CheckConstraint("length(semantic_fingerprint) = 64", name="ck_gameplay_transfer_fingerprint_sha256"),
        sa.CheckConstraint("btrim(command_source_id) <> '' AND btrim(command_id) <> ''", name="ck_gameplay_transfer_command_identity_nonempty"),
        sa.CheckConstraint("status IN ('requested', 'prepared', 'committed', 'aborted', 'failed')", name="ck_gameplay_transfer_status"),
        sa.CheckConstraint(
            "(status = 'committed' AND committed_at IS NOT NULL "
            "AND source_committed_state_version IS NOT NULL "
            "AND destination_committed_state_version IS NOT NULL) OR "
            "(status <> 'committed' AND committed_at IS NULL "
            "AND source_committed_state_version IS NULL "
            "AND destination_committed_state_version IS NULL)",
            name="ck_gameplay_transfer_commit_fields_consistent",
        ),
        sa.UniqueConstraint("world_id", "command_source_id", "command_id", name="uq_gameplay_transfer_command_identity"),
    )
    op.create_index(
        "uq_gameplay_transfer_one_active_per_actor",
        "gameplay_actor_region_transfers",
        ["world_id", "actor_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('requested', 'prepared')"),
    )
    op.create_index(
        "ix_gameplay_transfer_player_created",
        "gameplay_actor_region_transfers",
        ["world_id", "player_id", "created_at"],
    )

    # Runtime and fencer may inspect directory/journal rows but cannot mutate
    # them. Only the future dual-fence SECURITY DEFINER procedure may write.
    op.execute("""
    REVOKE ALL ON public.gameplay_player_actor_directory,
        public.gameplay_actor_region_transfers
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    GRANT SELECT ON public.gameplay_player_actor_directory,
        public.gameplay_actor_region_transfers
        TO knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE SELECT ON public.gameplay_player_actor_directory,
        public.gameplay_actor_region_transfers
        FROM knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    """)
    op.drop_index("ix_gameplay_transfer_player_created", table_name="gameplay_actor_region_transfers")
    op.drop_index("uq_gameplay_transfer_one_active_per_actor", table_name="gameplay_actor_region_transfers")
    op.drop_table("gameplay_actor_region_transfers")
    op.drop_index("ix_gameplay_actor_directory_region", table_name="gameplay_player_actor_directory")
    op.drop_table("gameplay_player_actor_directory")
