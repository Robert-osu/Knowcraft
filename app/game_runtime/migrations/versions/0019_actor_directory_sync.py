"""Keep the world-wide player actor directory transactionally aligned with Region state.

Revision ID: 0019_actor_directory_sync
Revises: 0018_actor_region_transfer

The trigger is the only ordinary-write path into the directory. It executes in
the same transaction as the authoritative Region-state write. Actor removal is
accepted only when a prepared transfer journal row authorizes that exact source
Region; ordinary Region commits cannot release an actor for reinsertion elsewhere.
"""
from alembic import op

revision = "0019_actor_directory_sync"
down_revision = "0018_actor_region_transfer"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    DO $$
    BEGIN
        IF NOT has_schema_privilege(current_user, 'public', 'CREATE') THEN
            RAISE EXCEPTION 'migration owner requires CREATE on public';
        END IF;
        IF current_user IN ('knowcraft_gameplay_runtime', 'knowcraft_gameplay_fencer') THEN
            RAISE EXCEPTION 'directory trigger must be owned by a privileged migration/table owner';
        END IF;
        IF EXISTS (
            SELECT 1
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public'
               AND c.relname IN (
                   'gameplay_region_states', 'gameplay_player_actor_directory',
                   'gameplay_actor_region_transfers'
               )
               AND pg_get_userbyid(c.relowner) <> current_user
        ) THEN
            RAISE EXCEPTION
                'migration must run as owner of authoritative Region and actor-transfer tables';
        END IF;
    END
    $$;

    CREATE OR REPLACE FUNCTION public.gameplay_sync_player_actor_directory()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    DECLARE
        v_actor jsonb;
        v_player_id text;
        v_actor_id text;
        v_region_id text;
        v_actor_ids text[] := ARRAY[]::text[];
        v_player_ids text[] := ARRAY[]::text[];
        v_written boolean;
    BEGIN
        IF TG_OP = 'DELETE' THEN
            IF EXISTS (
                SELECT 1 FROM public.gameplay_player_actor_directory
                 WHERE world_id = OLD.world_id
                   AND ownership_unit_id = OLD.ownership_unit_id
            ) THEN
                RAISE EXCEPTION 'cannot delete a Region state while player actors are registered'
                    USING ERRCODE = '23503';
            END IF;
            RETURN OLD;
        END IF;

        IF NEW.state ? 'game.actors' THEN
            IF jsonb_typeof(NEW.state->'game.actors') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'game.actors must be a JSON array'
                    USING ERRCODE = '22023';
            END IF;

            FOR v_actor IN
                SELECT value FROM jsonb_array_elements(NEW.state->'game.actors')
            LOOP
                IF jsonb_typeof(v_actor) IS DISTINCT FROM 'object' THEN
                    RAISE EXCEPTION 'game.actors contains a non-object entry'
                        USING ERRCODE = '22023';
                END IF;
                IF v_actor->>'kind' IS DISTINCT FROM 'player' THEN
                    CONTINUE;
                END IF;

                v_player_id := v_actor->>'player_id';
                v_actor_id := v_actor->>'actor_id';
                v_region_id := v_actor->>'region_id';

                IF v_player_id IS NULL
                   OR v_player_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
                   OR v_actor_id IS NULL
                   OR v_actor_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
                   OR v_region_id IS DISTINCT FROM NEW.ownership_unit_id THEN
                    RAISE EXCEPTION 'player actor identity or Region binding is invalid'
                        USING ERRCODE = '22023';
                END IF;

                IF v_player_id = ANY(v_player_ids) OR v_actor_id = ANY(v_actor_ids) THEN
                    RAISE EXCEPTION 'game.actors contains duplicate player or actor identity'
                        USING ERRCODE = '23505';
                END IF;
                v_player_ids := array_append(v_player_ids, v_player_id);
                v_actor_ids := array_append(v_actor_ids, v_actor_id);

                v_written := false;
                INSERT INTO public.gameplay_player_actor_directory (
                    world_id, player_id, actor_id, ownership_unit_id,
                    location_version, updated_at
                ) VALUES (
                    NEW.world_id, v_player_id, v_actor_id, NEW.ownership_unit_id,
                    1, clock_timestamp()
                )
                ON CONFLICT (world_id, player_id) DO UPDATE
                   SET updated_at = clock_timestamp()
                 WHERE gameplay_player_actor_directory.actor_id = EXCLUDED.actor_id
                   AND gameplay_player_actor_directory.ownership_unit_id = EXCLUDED.ownership_unit_id
                RETURNING true INTO v_written;

                IF NOT COALESCE(v_written, false) THEN
                    RAISE EXCEPTION
                        'player actor directory conflict: actor may only change Region through a prepared transfer'
                        USING ERRCODE = '23505';
                END IF;
            END LOOP;
        END IF;

        -- A committed source removal must be backed by a prepared transfer.
        IF EXISTS (
            SELECT 1
              FROM public.gameplay_player_actor_directory d
             WHERE d.world_id = NEW.world_id
               AND d.ownership_unit_id = NEW.ownership_unit_id
               AND NOT (d.actor_id = ANY(v_actor_ids))
               AND NOT EXISTS (
                   SELECT 1
                     FROM public.gameplay_actor_region_transfers t
                    WHERE t.world_id = d.world_id
                      AND t.player_id = d.player_id
                      AND t.actor_id = d.actor_id
                      AND t.source_region_id = d.ownership_unit_id
                      AND t.status = 'prepared'
               )
        ) THEN
            RAISE EXCEPTION
                'player actor removal requires an exact prepared Region transfer'
                USING ERRCODE = '23514';
        END IF;

        DELETE FROM public.gameplay_player_actor_directory d
         WHERE d.world_id = NEW.world_id
           AND d.ownership_unit_id = NEW.ownership_unit_id
           AND NOT (d.actor_id = ANY(v_actor_ids))
           AND EXISTS (
               SELECT 1
                 FROM public.gameplay_actor_region_transfers t
                WHERE t.world_id = d.world_id
                  AND t.player_id = d.player_id
                  AND t.actor_id = d.actor_id
                  AND t.source_region_id = d.ownership_unit_id
                  AND t.status = 'prepared'
           );

        RETURN NEW;
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_sync_player_actor_directory()
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;

    CREATE TRIGGER trg_gameplay_sync_player_actor_directory
    AFTER INSERT OR UPDATE OF state OR DELETE
    ON public.gameplay_region_states
    FOR EACH ROW
    EXECUTE FUNCTION public.gameplay_sync_player_actor_directory();

    -- Backfill existing committed player actors through the same validation path.
    UPDATE public.gameplay_region_states
       SET state = state
     WHERE state ? 'game.actors';
    """)


def downgrade() -> None:
    op.execute("""
    DROP TRIGGER IF EXISTS trg_gameplay_sync_player_actor_directory
        ON public.gameplay_region_states;
    DROP FUNCTION IF EXISTS public.gameplay_sync_player_actor_directory();
    """)
