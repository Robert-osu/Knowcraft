"""Persist and enforce exact Owner epoch transition identity.

Revision ID: 0009_owner_transition_fencing
Revises: 0008_database_proof_checks
"""
from alembic import op
import sqlalchemy as sa

revision = "0009_owner_transition_fencing"
down_revision = "0008_database_proof_checks"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "gameplay_ownership_fences",
        sa.Column("ownership_transition_id", sa.String(160), nullable=True),
    )

    op.execute(
        """
        CREATE TABLE gameplay_ownership_transitions (
            transition_id varchar(160) PRIMARY KEY,
            world_id varchar(120) NOT NULL,
            ownership_unit_id varchar(160) NOT NULL,
            previous_ownership_epoch bigint NOT NULL,
            ownership_epoch bigint NOT NULL,
            owner_id varchar(120) NOT NULL,
            installed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            CONSTRAINT ck_gameplay_transition_epoch_step
                CHECK (ownership_epoch = previous_ownership_epoch + 1),
            CONSTRAINT uq_gameplay_transition_region_epoch
                UNIQUE (world_id, ownership_unit_id, ownership_epoch)
        )
        """
    )

    # New fence rows must start at epoch 1 with a transition identity. Existing
    # rows remain nullable until their current grant is next renewed/reinstalled.
    op.execute(
        """
        CREATE FUNCTION gameplay_enforce_owner_transition()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            IF TG_OP = 'INSERT' THEN
                IF NEW.ownership_epoch <> 1
                   OR NEW.ownership_transition_id IS NULL
                   OR length(btrim(NEW.ownership_transition_id)) = 0 THEN
                    RAISE EXCEPTION
                        'initial ownership fence must install epoch 1 with transition_id';
                END IF;
                INSERT INTO gameplay_ownership_transitions (
                    transition_id, world_id, ownership_unit_id,
                    previous_ownership_epoch, ownership_epoch, owner_id
                ) VALUES (
                    NEW.ownership_transition_id, NEW.world_id, NEW.ownership_unit_id,
                    0, NEW.ownership_epoch, NEW.owner_id
                );
                RETURN NEW;
            END IF;

            IF NEW.ownership_epoch = OLD.ownership_epoch THEN
                IF NEW.owner_id IS DISTINCT FROM OLD.owner_id
                   OR NEW.owner_proof_hash IS DISTINCT FROM OLD.owner_proof_hash THEN
                    RAISE EXCEPTION
                        'Owner identity/proof cannot change without advancing ownership_epoch';
                END IF;
                IF NEW.ownership_transition_id IS DISTINCT FROM OLD.ownership_transition_id
                   AND NOT (
                       OLD.ownership_transition_id IS NULL
                       AND NEW.ownership_transition_id IS NOT NULL
                       AND length(btrim(NEW.ownership_transition_id)) > 0
                   ) THEN
                    RAISE EXCEPTION
                        'ownership transition identity is immutable within an epoch';
                END IF;
                IF OLD.ownership_transition_id IS NULL
                   AND NEW.ownership_transition_id IS NOT NULL THEN
                    INSERT INTO gameplay_ownership_transitions (
                        transition_id, world_id, ownership_unit_id,
                        previous_ownership_epoch, ownership_epoch, owner_id
                    ) VALUES (
                        NEW.ownership_transition_id, NEW.world_id, NEW.ownership_unit_id,
                        NEW.ownership_epoch - 1, NEW.ownership_epoch, NEW.owner_id
                    );
                END IF;
                RETURN NEW;
            END IF;

            IF NEW.ownership_epoch <> OLD.ownership_epoch + 1 THEN
                RAISE EXCEPTION
                    'ownership_epoch must advance by exactly one';
            END IF;
            IF NEW.ownership_transition_id IS NULL
               OR length(btrim(NEW.ownership_transition_id)) = 0
               OR NEW.ownership_transition_id IS NOT DISTINCT FROM OLD.ownership_transition_id THEN
                RAISE EXCEPTION
                    'Owner handoff requires a new non-empty transition_id';
            END IF;
            INSERT INTO gameplay_ownership_transitions (
                transition_id, world_id, ownership_unit_id,
                previous_ownership_epoch, ownership_epoch, owner_id
            ) VALUES (
                NEW.ownership_transition_id, NEW.world_id, NEW.ownership_unit_id,
                OLD.ownership_epoch, NEW.ownership_epoch, NEW.owner_id
            );
            RETURN NEW;
        END;
        $$;

        CREATE TRIGGER trg_gameplay_owner_transition
        BEFORE INSERT OR UPDATE OF owner_id, ownership_epoch, owner_proof_hash,
                                   ownership_transition_id
        ON gameplay_ownership_fences
        FOR EACH ROW
        EXECUTE FUNCTION gameplay_enforce_owner_transition();
        """
    )


def downgrade() -> None:
    op.execute(
        "DROP TRIGGER IF EXISTS trg_gameplay_owner_transition "
        "ON gameplay_ownership_fences"
    )
    op.execute("DROP FUNCTION IF EXISTS gameplay_enforce_owner_transition()")
    op.execute("DROP TABLE IF EXISTS gameplay_ownership_transitions")
    op.drop_column("gameplay_ownership_fences", "ownership_transition_id")
