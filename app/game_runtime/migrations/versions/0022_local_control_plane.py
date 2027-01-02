"""Durable PostgreSQL-backed local Control Plane grants and monotonic Owner epochs.

Revision ID: 0022_local_control_plane
Revises: 0021_player_actor_resource_bootstrap

An issued but uninstalled grant consumes its Owner epoch permanently. PostgreSQL
remains the only authority for Region state, receipts, domain events and outbox.
"""
from alembic import op

revision = "0022_local_control_plane"
down_revision = "0021_player_actor_resource_bootstrap"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    DO $$
    BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'knowcraft_gameplay_fencer') THEN
            RAISE EXCEPTION 'DBA must pre-create NOLOGIN role knowcraft_gameplay_fencer';
        END IF;
        IF COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), true)
           OR NOT has_schema_privilege(current_user, 'public', 'CREATE') THEN
            RAISE EXCEPTION 'migration requires a non-superuser schema/table owner with CREATE on public';
        END IF;
        IF pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid='public.gameplay_ownership_fences'::regclass))
           IS DISTINCT FROM current_user
           OR pg_get_userbyid((SELECT proowner FROM pg_proc WHERE oid =
               'public.gameplay_install_fence(text,text,text,bigint,text,text,bigint,text,bigint,text,text,bigint,timestamptz,jsonb)'::regprocedure))
              IS DISTINCT FROM current_user
           OR pg_get_userbyid((SELECT proowner FROM pg_proc WHERE oid =
               'public.gameplay_enforce_owner_transition()'::regprocedure))
              IS DISTINCT FROM current_user THEN
            RAISE EXCEPTION 'migration must run as owner of the authoritative fence table and install procedure';
        END IF;
    END
    $$;

    CREATE TABLE public.gameplay_local_owner_grants (
        world_id varchar(120) NOT NULL,
        ownership_unit_id varchar(160) NOT NULL,
        last_issued_owner_epoch bigint NOT NULL DEFAULT 0 CHECK (last_issued_owner_epoch >= 0),
        last_issued_coordinator_epoch bigint NOT NULL DEFAULT 0 CHECK (last_issued_coordinator_epoch >= 0),
        last_control_plane_revision bigint NOT NULL DEFAULT 0 CHECK (last_control_plane_revision >= 0),
        grant_id varchar(160),
        ownership_transition_id varchar(160),
        owner_id varchar(120),
        owner_epoch bigint,
        previous_ownership_epoch bigint,
        owner_proof_hash varchar(64),
        coordinator_id varchar(120),
        coordinator_epoch bigint,
        coordinator_proof_hash varchar(64),
        control_plane_revision bigint,
        lease_expires_at timestamptz,
        PRIMARY KEY (world_id, ownership_unit_id),
        CONSTRAINT ck_gameplay_local_grant_complete CHECK (
            (grant_id IS NULL AND ownership_transition_id IS NULL AND owner_id IS NULL
             AND owner_epoch IS NULL AND previous_ownership_epoch IS NULL
             AND owner_proof_hash IS NULL AND coordinator_id IS NULL
             AND coordinator_epoch IS NULL AND coordinator_proof_hash IS NULL
             AND control_plane_revision IS NULL AND lease_expires_at IS NULL)
            OR
            (grant_id IS NOT NULL AND ownership_transition_id IS NOT NULL AND owner_id IS NOT NULL
             AND owner_epoch IS NOT NULL AND previous_ownership_epoch IS NOT NULL
             AND owner_proof_hash IS NOT NULL AND coordinator_id IS NOT NULL
             AND coordinator_epoch IS NOT NULL AND coordinator_proof_hash IS NOT NULL
             AND control_plane_revision IS NOT NULL AND lease_expires_at IS NOT NULL)
        ),
        CONSTRAINT ck_gameplay_local_grant_epoch CHECK (
            owner_epoch IS NULL OR owner_epoch > previous_ownership_epoch
        )
    );

    REVOKE ALL ON public.gameplay_local_owner_grants
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    CREATE OR REPLACE FUNCTION public.gameplay_enforce_owner_transition()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        DECLARE
            local_previous_epoch bigint;
        BEGIN
            IF TG_OP = 'INSERT' THEN
                IF NEW.ownership_epoch < 1
                   OR NEW.ownership_transition_id IS NULL
                   OR length(btrim(NEW.ownership_transition_id)) = 0 THEN
                    RAISE EXCEPTION
                        'initial ownership fence must install a positive epoch with transition_id';
                END IF;
                SELECT previous_ownership_epoch INTO local_previous_epoch
                  FROM gameplay_local_owner_grants
                 WHERE ownership_transition_id = NEW.ownership_transition_id;
                INSERT INTO gameplay_ownership_transitions (
                    transition_id, world_id, ownership_unit_id,
                    previous_ownership_epoch, ownership_epoch, owner_id
                ) VALUES (
                    NEW.ownership_transition_id, NEW.world_id, NEW.ownership_unit_id,
                    COALESCE(local_previous_epoch, NEW.ownership_epoch - 1),
                    NEW.ownership_epoch, NEW.owner_id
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

            IF NEW.ownership_epoch <= OLD.ownership_epoch THEN
                RAISE EXCEPTION
                    'ownership_epoch must advance monotonically';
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


    ALTER TABLE public.gameplay_ownership_transitions
        DROP CONSTRAINT ck_gameplay_transition_epoch_step;
    ALTER TABLE public.gameplay_ownership_transitions
        ADD CONSTRAINT ck_gameplay_transition_epoch_step
        CHECK (ownership_epoch > previous_ownership_epoch);
    DROP TRIGGER IF EXISTS trg_gameplay_owner_transition ON public.gameplay_ownership_fences;
    CREATE TRIGGER trg_gameplay_owner_transition
    BEFORE INSERT OR UPDATE OF owner_id, ownership_epoch, owner_proof_hash,
                               ownership_transition_id
    ON public.gameplay_ownership_fences
    FOR EACH ROW EXECUTE FUNCTION public.gameplay_enforce_owner_transition();

    CREATE OR REPLACE FUNCTION public.gameplay_local_owner_grant_acquire(
        p_world_id text, p_unit_id text, p_owner_id text, p_coordinator_id text,
        p_grant_id text, p_transition_id text, p_owner_proof text,
        p_coordinator_proof text, p_lease_ttl_seconds integer
    ) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    DECLARE
        g public.gameplay_local_owner_grants%ROWTYPE;
        installed_epoch bigint := 0;
        installed_coordinator_epoch bigint := 0;
        installed_revision bigint := 0;
        next_owner_epoch bigint;
        next_coordinator_epoch bigint;
        next_revision bigint;
        expiry timestamptz;
    BEGIN
        IF p_world_id IS NULL OR btrim(p_world_id) = ''
           OR p_unit_id IS NULL OR btrim(p_unit_id) = ''
           OR p_owner_id IS NULL OR btrim(p_owner_id) = ''
           OR p_coordinator_id IS DISTINCT FROM p_owner_id
           OR p_grant_id IS NULL OR p_grant_id NOT LIKE 'local:%'
           OR p_transition_id IS NULL OR btrim(p_transition_id) = '' OR length(p_transition_id) > 160
           OR p_owner_proof IS NULL OR octet_length(p_owner_proof) < 32
           OR p_coordinator_proof IS NULL OR octet_length(p_coordinator_proof) < 32
           OR p_lease_ttl_seconds IS NULL OR p_lease_ttl_seconds < 6 OR p_lease_ttl_seconds > 3600 THEN
            RAISE EXCEPTION 'invalid local Control Plane grant request' USING ERRCODE='22023';
        END IF;

        PERFORM pg_advisory_xact_lock(hashtextextended(p_world_id || '|' || p_unit_id, 0));
        SELECT ownership_epoch, coordinator_epoch, control_plane_revision
          INTO installed_epoch, installed_coordinator_epoch, installed_revision
          FROM public.gameplay_ownership_fences
         WHERE world_id=p_world_id AND ownership_unit_id=p_unit_id
         FOR UPDATE;
        INSERT INTO public.gameplay_local_owner_grants(world_id, ownership_unit_id)
        VALUES (p_world_id, p_unit_id)
        ON CONFLICT (world_id, ownership_unit_id) DO NOTHING;
        SELECT * INTO g FROM public.gameplay_local_owner_grants
         WHERE world_id=p_world_id AND ownership_unit_id=p_unit_id FOR UPDATE;
        IF g.lease_expires_at IS NOT NULL AND g.lease_expires_at > clock_timestamp() THEN
            RAISE EXCEPTION 'Region already has a live local Owner grant' USING ERRCODE='55000';
        END IF;
        installed_epoch := COALESCE(installed_epoch, 0);
        installed_coordinator_epoch := COALESCE(installed_coordinator_epoch, 0);
        installed_revision := COALESCE(installed_revision, 0);
        next_owner_epoch := GREATEST(g.last_issued_owner_epoch, installed_epoch) + 1;
        next_coordinator_epoch := GREATEST(g.last_issued_coordinator_epoch, installed_coordinator_epoch) + 1;
        next_revision := GREATEST(g.last_control_plane_revision, installed_revision) + 1;
        expiry := clock_timestamp() + make_interval(secs => p_lease_ttl_seconds);

        UPDATE public.gameplay_local_owner_grants
           SET last_issued_owner_epoch=next_owner_epoch,
               last_issued_coordinator_epoch=next_coordinator_epoch,
               last_control_plane_revision=next_revision,
               grant_id=p_grant_id, ownership_transition_id=p_transition_id,
               owner_id=p_owner_id, owner_epoch=next_owner_epoch,
               previous_ownership_epoch=installed_epoch,
               owner_proof_hash=encode(digest(convert_to(p_owner_proof,'UTF8'),'sha256'),'hex'),
               coordinator_id=p_coordinator_id, coordinator_epoch=next_coordinator_epoch,
               coordinator_proof_hash=encode(digest(convert_to(p_coordinator_proof,'UTF8'),'sha256'),'hex'),
               control_plane_revision=next_revision, lease_expires_at=expiry
         WHERE world_id=p_world_id AND ownership_unit_id=p_unit_id;
        RETURN jsonb_build_object(
            'owner_epoch',next_owner_epoch,'previous_ownership_epoch',installed_epoch,
            'coordinator_epoch',next_coordinator_epoch,'control_plane_revision',next_revision,
            'lease_expires_at',expiry
        );
    END
    $fn$;

    CREATE OR REPLACE FUNCTION public.gameplay_local_owner_grant_renew(
        p_world_id text, p_unit_id text, p_grant_id text,
        p_expected_revision bigint, p_lease_ttl_seconds integer
    ) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    DECLARE g public.gameplay_local_owner_grants%ROWTYPE; expiry timestamptz;
    BEGIN
        IF p_lease_ttl_seconds < 6 OR p_lease_ttl_seconds > 3600 THEN
            RAISE EXCEPTION 'invalid local Control Plane lease TTL' USING ERRCODE='22023';
        END IF;
        SELECT * INTO g FROM public.gameplay_local_owner_grants
         WHERE world_id=p_world_id AND ownership_unit_id=p_unit_id FOR UPDATE;
        IF NOT FOUND OR g.grant_id IS DISTINCT FROM p_grant_id
           OR g.control_plane_revision IS DISTINCT FROM p_expected_revision
           OR g.lease_expires_at <= clock_timestamp() THEN
            RAISE EXCEPTION 'local Owner grant is stale or expired' USING ERRCODE='55000';
        END IF;
        expiry := clock_timestamp() + make_interval(secs => p_lease_ttl_seconds);
        UPDATE public.gameplay_local_owner_grants
           SET last_control_plane_revision=last_control_plane_revision+1,
               control_plane_revision=control_plane_revision+1,
               lease_expires_at=expiry
         WHERE world_id=p_world_id AND ownership_unit_id=p_unit_id;
        RETURN jsonb_build_object(
            'owner_epoch',g.owner_epoch,'previous_ownership_epoch',g.previous_ownership_epoch,
            'coordinator_epoch',g.coordinator_epoch,
            'control_plane_revision',g.control_plane_revision+1,'lease_expires_at',expiry
        );
    END
    $fn$;

    CREATE OR REPLACE FUNCTION public.gameplay_local_owner_grant_release(
        p_world_id text, p_unit_id text, p_grant_id text, p_expected_revision bigint
    ) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    DECLARE changed integer;
    BEGIN
        UPDATE public.gameplay_local_owner_grants
           SET lease_expires_at=clock_timestamp()
         WHERE world_id=p_world_id AND ownership_unit_id=p_unit_id
           AND grant_id=p_grant_id AND control_plane_revision=p_expected_revision;
        GET DIAGNOSTICS changed = ROW_COUNT;
        RETURN changed = 1;
    END
    $fn$;

        CREATE OR REPLACE FUNCTION public.gameplay_install_fence(
        p_world_id text, p_unit_id text, p_owner_id text, p_owner_epoch bigint,
        p_owner_proof text, p_transition_id text, p_expected_previous_epoch bigint,
        p_coordinator_id text, p_coordinator_epoch bigint, p_coordinator_proof text,
        p_grant_id text, p_control_plane_revision bigint, p_lease_expires_at timestamptz,
        p_initial_state jsonb
    ) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    DECLARE
        f gameplay_ownership_fences%ROWTYPE;
        s gameplay_region_states%ROWTYPE;
        inserted boolean;
        old_owner_epoch bigint;
        old_coordinator_epoch bigint;
        now_db timestamptz;
    BEGIN
        IF p_world_id IS NULL OR btrim(p_world_id) = ''
           OR p_unit_id IS NULL OR btrim(p_unit_id) = ''
           OR p_owner_id IS NULL OR btrim(p_owner_id) = ''
           OR p_coordinator_id IS NULL OR btrim(p_coordinator_id) = ''
           OR p_transition_id IS NULL OR btrim(p_transition_id) = ''
           OR length(p_transition_id) > 160
           OR p_owner_proof IS NULL OR octet_length(p_owner_proof) < 32
           OR p_coordinator_proof IS NULL OR octet_length(p_coordinator_proof) < 32
           OR p_owner_epoch <= p_expected_previous_epoch
           OR p_expected_previous_epoch < 0 OR p_coordinator_epoch < 1 THEN
            RAISE EXCEPTION 'invalid ownership installation arguments' USING ERRCODE = '22023';
        END IF;
        PERFORM pg_advisory_xact_lock(hashtextextended(p_world_id || '|' || p_unit_id, 0));
        IF (p_grant_id IS NULL) <> (p_control_plane_revision IS NULL)
           OR (p_grant_id IS NOT NULL AND (p_lease_expires_at IS NULL OR p_control_plane_revision < 1)) THEN
            RAISE EXCEPTION 'incomplete Control Plane grant metadata' USING ERRCODE = '22023';
        END IF;

        SELECT * INTO f FROM gameplay_ownership_fences
         WHERE world_id = p_world_id AND ownership_unit_id = p_unit_id
         FOR UPDATE;
        inserted := NOT FOUND;

        IF inserted THEN
            INSERT INTO gameplay_ownership_fences (
                world_id, ownership_unit_id, owner_id, ownership_epoch, owner_proof_hash,
                ownership_transition_id, coordinator_id, coordinator_epoch,
                coordinator_proof_hash, grant_id, control_plane_revision, lease_expires_at
            ) VALUES (
                p_world_id, p_unit_id, p_owner_id, p_owner_epoch,
                encode(digest(convert_to(p_owner_proof, 'UTF8'), 'sha256'), 'hex'),
                p_transition_id, p_coordinator_id, p_coordinator_epoch,
                encode(digest(convert_to(p_coordinator_proof, 'UTF8'), 'sha256'), 'hex'),
                p_grant_id, p_control_plane_revision, p_lease_expires_at
            );
            SELECT * INTO f FROM gameplay_ownership_fences
             WHERE world_id = p_world_id AND ownership_unit_id = p_unit_id
             FOR UPDATE;
            IF NOT FOUND THEN RAISE EXCEPTION 'ownership fence row missing after insert'; END IF;
        END IF;


        IF p_grant_id LIKE 'local:%' THEN
            PERFORM 1
              FROM gameplay_local_owner_grants g
             WHERE g.world_id = p_world_id
               AND g.ownership_unit_id = p_unit_id
               AND g.grant_id = p_grant_id
               AND g.ownership_transition_id = p_transition_id
               AND g.owner_id = p_owner_id
               AND g.owner_epoch = p_owner_epoch
               AND g.previous_ownership_epoch = p_expected_previous_epoch
               AND g.owner_proof_hash = encode(digest(convert_to(p_owner_proof, 'UTF8'), 'sha256'), 'hex')
               AND g.coordinator_id = p_coordinator_id
               AND g.coordinator_epoch = p_coordinator_epoch
               AND g.coordinator_proof_hash = encode(digest(convert_to(p_coordinator_proof, 'UTF8'), 'sha256'), 'hex')
               AND g.control_plane_revision = p_control_plane_revision
               AND g.lease_expires_at = p_lease_expires_at
               AND g.lease_expires_at > clock_timestamp()
             FOR UPDATE;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'local Control Plane grant is stale, expired, or does not match the exact fence request';
            END IF;
        ELSIF p_grant_id IS NOT NULL THEN
            -- A provider switch is explicit, never a fallback. An etcd grant may
            -- cross over only after it has advanced beyond every locally issued
            -- epoch/revision and the prior local lease has expired.
            PERFORM 1
              FROM gameplay_local_owner_grants g
              LEFT JOIN gameplay_ownership_fences current_fence
                ON current_fence.world_id = g.world_id
               AND current_fence.ownership_unit_id = g.ownership_unit_id
             WHERE g.world_id = p_world_id
               AND g.ownership_unit_id = p_unit_id
               AND (
                   g.lease_expires_at > clock_timestamp()
                   OR g.last_issued_owner_epoch <> COALESCE(current_fence.ownership_epoch, 0)
                   OR p_expected_previous_epoch <> COALESCE(current_fence.ownership_epoch, 0)
                   OR p_owner_epoch <> COALESCE(current_fence.ownership_epoch, 0) + 1
                   OR p_coordinator_epoch <= g.last_issued_coordinator_epoch
                   OR p_control_plane_revision <= g.last_control_plane_revision
               )
             FOR UPDATE OF g;
            IF FOUND THEN
                RAISE EXCEPTION 'external Control Plane grant has not advanced beyond local issued authority';
            END IF;
        END IF;

        old_owner_epoch := f.ownership_epoch;
        old_coordinator_epoch := f.coordinator_epoch;

        IF inserted THEN
            IF p_expected_previous_epoch <> 0 OR p_owner_epoch < 1 THEN
                RAISE EXCEPTION 'initial Owner installation must advance from installed epoch 0';
            END IF;
        ELSIF (p_expected_previous_epoch = f.ownership_epoch - 1 OR p_grant_id LIKE 'local:%')
              AND p_owner_epoch = f.ownership_epoch THEN
            IF f.owner_id <> p_owner_id
               OR f.owner_proof_hash IS DISTINCT FROM
                  encode(digest(convert_to(p_owner_proof, 'UTF8'), 'sha256'), 'hex')
               OR (f.ownership_transition_id IS NOT NULL
                   AND f.ownership_transition_id IS DISTINCT FROM p_transition_id) THEN
                RAISE EXCEPTION 'Owner renewal does not match installed transition';
            END IF;
            IF f.ownership_transition_id IS NULL THEN
                UPDATE gameplay_ownership_fences
                   SET ownership_transition_id = p_transition_id
                 WHERE world_id = p_world_id AND ownership_unit_id = p_unit_id;
            END IF;
        ELSIF p_expected_previous_epoch = f.ownership_epoch
              AND p_owner_epoch > f.ownership_epoch THEN
            UPDATE gameplay_ownership_fences
               SET owner_id = p_owner_id, ownership_epoch = p_owner_epoch,
                   owner_proof_hash = encode(digest(convert_to(p_owner_proof, 'UTF8'), 'sha256'), 'hex'),
                   ownership_transition_id = p_transition_id, installed_at = clock_timestamp()
             WHERE world_id = p_world_id AND ownership_unit_id = p_unit_id;
        ELSE
            RAISE EXCEPTION 'expected previous Owner epoch does not match PostgreSQL fence';
        END IF;

        IF f.coordinator_epoch IS NULL OR p_coordinator_epoch > f.coordinator_epoch THEN
            UPDATE gameplay_ownership_fences
               SET coordinator_id = p_coordinator_id, coordinator_epoch = p_coordinator_epoch,
                   coordinator_proof_hash = encode(digest(convert_to(p_coordinator_proof, 'UTF8'), 'sha256'), 'hex')
             WHERE world_id = p_world_id AND ownership_unit_id = p_unit_id;
        ELSIF p_coordinator_epoch = f.coordinator_epoch THEN
            IF f.coordinator_id IS DISTINCT FROM p_coordinator_id
               OR f.coordinator_proof_hash IS DISTINCT FROM
                  encode(digest(convert_to(p_coordinator_proof, 'UTF8'), 'sha256'), 'hex') THEN
                RAISE EXCEPTION 'Coordinator identity/proof cannot change within its epoch';
            END IF;
        ELSE
            RAISE EXCEPTION 'coordinator_epoch cannot move backwards';
        END IF;

        IF p_grant_id IS NOT NULL THEN
            IF f.control_plane_revision IS NOT NULL
               AND p_control_plane_revision < f.control_plane_revision THEN
                RAISE EXCEPTION 'Control Plane revision cannot move backwards';
            END IF;
            IF f.grant_id IS NOT NULL AND p_coordinator_epoch = old_coordinator_epoch
               AND f.grant_id <> p_grant_id THEN
                RAISE EXCEPTION 'grant identity cannot change within Coordinator epoch';
            END IF;
            now_db := clock_timestamp();
            IF p_lease_expires_at <= now_db THEN
                RAISE EXCEPTION 'Control Plane grant is already expired';
            END IF;
            IF f.lease_expires_at IS NOT NULL
               AND p_lease_expires_at < f.lease_expires_at
               AND p_owner_epoch = old_owner_epoch
               AND p_coordinator_epoch = old_coordinator_epoch THEN
                RAISE EXCEPTION 'lease expiry cannot move backwards within grant epoch';
            END IF;
            UPDATE gameplay_ownership_fences
               SET grant_id = p_grant_id, control_plane_revision = p_control_plane_revision,
                   lease_expires_at = p_lease_expires_at
             WHERE world_id = p_world_id AND ownership_unit_id = p_unit_id;
        ELSIF f.grant_id IS NOT NULL OR f.control_plane_revision IS NOT NULL THEN
            RAISE EXCEPTION 'installed consensus grant metadata cannot be downgraded';
        END IF;

        INSERT INTO gameplay_region_states (
            world_id, ownership_unit_id, state_version, state
        ) VALUES (p_world_id, p_unit_id, 0, COALESCE(p_initial_state, '{}'::jsonb))
        ON CONFLICT (world_id, ownership_unit_id) DO NOTHING;
        SELECT * INTO s FROM gameplay_region_states
         WHERE world_id = p_world_id AND ownership_unit_id = p_unit_id;
        RETURN jsonb_build_object(
            'world_id', s.world_id, 'ownership_unit_id', s.ownership_unit_id,
            'state_version', s.state_version, 'state', s.state
        );
    END
    $fn$;


    REVOKE ALL ON FUNCTION public.gameplay_local_owner_grant_acquire(text,text,text,text,text,text,text,text,integer) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.gameplay_local_owner_grant_renew(text,text,text,bigint,integer) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.gameplay_local_owner_grant_release(text,text,text,bigint) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.gameplay_local_owner_grant_acquire(text,text,text,text,text,text,text,text,integer) TO knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_local_owner_grant_renew(text,text,text,bigint,integer) TO knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_local_owner_grant_release(text,text,text,bigint) TO knowcraft_gameplay_fencer;
    """)


def downgrade() -> None:
    raise RuntimeError(
        "0022 is intentionally irreversible after local grants may have consumed Owner epochs; "
        "remove the provider only with a reviewed forward migration."
    )
