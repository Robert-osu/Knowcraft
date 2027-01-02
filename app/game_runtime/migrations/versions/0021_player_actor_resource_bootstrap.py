"""Backfill the player actor resource for every Region in player-enabled Worlds.

Revision ID: 0021_player_actor_resource_bootstrap
Revises: 0020_atomic_actor_region_transfer

PlayerActorModule v3 installs game.actors in every Region of a published World
that contains the starting-base object layer. Existing non-Headquarters Region
snapshots predate that resource, so they must be upgraded before the new module
graph can restore them.
"""
from alembic import op

revision = "0021_player_actor_resource_bootstrap"
down_revision = "0020_atomic_actor_region_transfer"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    DO $$
    BEGIN
        IF current_user IN ('knowcraft_gameplay_runtime', 'knowcraft_gameplay_fencer') THEN
            RAISE EXCEPTION 'player actor resource migration requires the privileged schema owner';
        END IF;
        IF pg_get_userbyid((
            SELECT relowner FROM pg_class
             WHERE oid = 'public.gameplay_region_states'::regclass
        )) IS DISTINCT FROM current_user THEN
            RAISE EXCEPTION 'migration must run as owner of gameplay_region_states';
        END IF;
    END
    $$;

    UPDATE public.gameplay_region_states s
       SET state = jsonb_set(s.state, '{game.actors}', '[]'::jsonb, true),
           state_version = s.state_version + 1,
           updated_at = clock_timestamp()
     WHERE NOT (s.state ? 'game.actors')
       AND EXISTS (
           SELECT 1
             FROM public.world_creation_publications p
             JOIN public.world_creation_region_layers l
               ON l.world_id = p.world_id
              AND l.definition_version = p.definition_version
            WHERE p.world_id = s.world_id
              AND l.layer_id = 'knowcraft.objects.starting-base'
              AND l.layer_kind = 'object'
       );
    """)


def downgrade() -> None:
    op.execute("""
    -- Do not remove game.actors: actors may have been created after this migration.
    -- The resource is part of the durable Region schema once v3 is deployed.
    """)
