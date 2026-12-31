"""Install privileged PostgreSQL write procedures and runtime read-only grants.

Revision ID: 0010_auth_write_boundary
Revises: 0009_owner_transition_fencing
"""
from alembic import op

revision = "0010_auth_write_boundary"
down_revision = "0009_owner_transition_fencing"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    DO $$
    BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'knowcraft_gameplay_runtime')
           OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'knowcraft_gameplay_fencer') THEN
            RAISE EXCEPTION
                'DBA must pre-create NOLOGIN roles knowcraft_gameplay_runtime and knowcraft_gameplay_fencer';
        END IF;
        IF COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), true) THEN
            RAISE EXCEPTION
                'run this migration as a non-superuser owner of the authoritative gameplay tables';
        END IF;
        IF NOT has_schema_privilege(current_user, 'public', 'CREATE') THEN
            RAISE EXCEPTION
                'migration owner requires CREATE on public to own the SECURITY DEFINER procedures';
        END IF;
        IF EXISTS (
            SELECT 1 FROM pg_roles
             WHERE rolname IN ('knowcraft_gameplay_runtime', 'knowcraft_gameplay_fencer')
               AND (rolcanlogin OR rolsuper OR rolcreaterole OR rolbypassrls)
        ) OR EXISTS (
            SELECT 1 FROM pg_auth_members m
            JOIN pg_roles r ON r.oid = m.member
            WHERE r.rolname IN ('knowcraft_gameplay_runtime', 'knowcraft_gameplay_fencer')
        ) THEN
            RAISE EXCEPTION
                'runtime/fencer group roles must be NOLOGIN, unprivileged, and members of no other roles';
        END IF;
        IF EXISTS (
            SELECT 1 FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public'
              AND c.relname IN (
                'gameplay_ownership_fences', 'gameplay_region_states',
                'gameplay_command_receipts', 'gameplay_domain_events', 'gameplay_outbox',
                'gameplay_ownership_transitions'
              )
              AND pg_get_userbyid(c.relowner) <> current_user
        ) THEN
            RAISE EXCEPTION
                'run this migration as the owner of the authoritative gameplay tables';
        END IF;
    END
    $$;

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
           OR p_owner_epoch <> p_expected_previous_epoch + 1
           OR p_expected_previous_epoch < 0 OR p_coordinator_epoch < 1 THEN
            RAISE EXCEPTION 'invalid ownership installation arguments' USING ERRCODE = '22023';
        END IF;
        IF (p_grant_id IS NULL) <> (p_control_plane_revision IS NULL)
           OR (p_grant_id IS NOT NULL AND (p_lease_expires_at IS NULL OR p_control_plane_revision < 1)) THEN
            RAISE EXCEPTION 'incomplete Control Plane grant metadata' USING ERRCODE = '22023';
        END IF;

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
        ) ON CONFLICT (world_id, ownership_unit_id) DO NOTHING
        RETURNING true INTO inserted;
        inserted := COALESCE(inserted, false);

        SELECT * INTO f FROM gameplay_ownership_fences
         WHERE world_id = p_world_id AND ownership_unit_id = p_unit_id
         FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'ownership fence row missing'; END IF;

        old_owner_epoch := f.ownership_epoch;
        old_coordinator_epoch := f.coordinator_epoch;

        IF inserted THEN
            IF p_expected_previous_epoch <> 0 OR p_owner_epoch <> 1 THEN
                RAISE EXCEPTION 'initial Owner installation must be epoch 0 to 1';
            END IF;
        ELSIF p_expected_previous_epoch = f.ownership_epoch - 1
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
              AND p_owner_epoch = f.ownership_epoch + 1 THEN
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

    CREATE OR REPLACE FUNCTION public.gameplay_revoke_fence(
        p_world_id text, p_unit_id text, p_owner_id text, p_owner_epoch bigint,
        p_owner_proof text, p_coordinator_id text, p_coordinator_epoch bigint,
        p_coordinator_proof text, p_grant_id text, p_revision bigint
    ) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    BEGIN
        UPDATE gameplay_ownership_fences
           SET lease_expires_at = clock_timestamp()
         WHERE world_id = p_world_id AND ownership_unit_id = p_unit_id
           AND owner_id = p_owner_id AND ownership_epoch = p_owner_epoch
           AND owner_proof_hash = encode(digest(convert_to(p_owner_proof, 'UTF8'), 'sha256'), 'hex')
           AND coordinator_id = p_coordinator_id AND coordinator_epoch = p_coordinator_epoch
           AND coordinator_proof_hash = encode(digest(convert_to(p_coordinator_proof, 'UTF8'), 'sha256'), 'hex')
           AND grant_id IS NOT DISTINCT FROM p_grant_id
           AND control_plane_revision IS NOT DISTINCT FROM p_revision;
        RETURN FOUND;
    END
    $fn$;

    CREATE OR REPLACE FUNCTION public.gameplay_receipt_claim(p_row jsonb)
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    DECLARE
        inserted boolean;
        r gameplay_command_receipts%ROWTYPE;
    BEGIN
        INSERT INTO gameplay_command_receipts (
            world_id, source_id, command_id, ownership_unit_id, command_payload,
            actor_id, command_type, payload_version, payload_digest,
            semantic_fingerprint, status, result, error_code, created_at, completed_at
        ) VALUES (
            p_row->>'world_id', p_row->>'source_id', p_row->>'command_id',
            p_row->>'ownership_unit_id', p_row->'command_payload',
            p_row->>'actor_id', p_row->>'command_type',
            (p_row->>'payload_version')::integer, p_row->>'payload_digest',
            p_row->>'semantic_fingerprint', 'received', p_row->'result',
            p_row->>'error_code', COALESCE((p_row->>'created_at')::timestamptz, clock_timestamp()), NULL
        ) ON CONFLICT (world_id, source_id, command_id) DO NOTHING
        RETURNING true INTO inserted;
        SELECT * INTO r FROM gameplay_command_receipts
         WHERE world_id = p_row->>'world_id'
           AND source_id = p_row->>'source_id'
           AND command_id = p_row->>'command_id';
        IF NOT FOUND THEN RAISE EXCEPTION 'receipt insert completed without readable row'; END IF;
        RETURN jsonb_build_object('inserted', COALESCE(inserted, false), 'receipt', to_jsonb(r));
    END
    $fn$;

    CREATE OR REPLACE FUNCTION public.gameplay_receipt_transition(
        p_world_id text, p_source_id text, p_command_id text, p_fingerprint text,
        p_expected_status text, p_target_status text, p_result jsonb, p_error_code text
    ) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    DECLARE
        allowed boolean := false;
    BEGIN
        allowed := CASE p_expected_status
            WHEN 'received' THEN p_target_status IN ('queued', 'rejected')
            WHEN 'queued' THEN p_target_status IN ('executing', 'rejected')
            WHEN 'executing' THEN p_target_status = 'failed'
            WHEN 'failed' THEN false
            ELSE false
        END;
        IF NOT allowed OR p_target_status = 'completed' THEN
            RAISE EXCEPTION 'invalid nonterminal receipt transition';
        END IF;
        UPDATE gameplay_command_receipts
           SET status = p_target_status, result = p_result, error_code = p_error_code,
               completed_at = CASE WHEN p_target_status IN ('rejected', 'failed')
                                   THEN clock_timestamp() ELSE completed_at END
         WHERE world_id = p_world_id AND source_id = p_source_id
           AND command_id = p_command_id
           AND semantic_fingerprint = p_fingerprint AND status = p_expected_status;
        RETURN FOUND;
    END
    $fn$;

    CREATE OR REPLACE FUNCTION public.gameplay_authoritative_commit(
        p_world_id text, p_unit_id text, p_source_id text, p_command_id text,
        p_actor_id text, p_command_type text, p_protocol_version integer,
        p_payload_digest text, p_fingerprint text, p_owner_id text, p_owner_epoch bigint,
        p_owner_proof text, p_coordinator_id text, p_coordinator_epoch bigint,
        p_coordinator_proof text, p_grant_id text, p_revision bigint,
        p_expected_state_version bigint, p_state_patch jsonb, p_result jsonb, p_events jsonb
    ) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    DECLARE
        f gameplay_ownership_fences%ROWTYPE;
        s gameplay_region_states%ROWTYPE;
        r gameplay_command_receipts%ROWTYPE;
        next_version bigint;
        now_db timestamptz;
        event_ids jsonb := '[]'::jsonb;
        ev jsonb;
    BEGIN
        SELECT * INTO f FROM gameplay_ownership_fences
         WHERE world_id = p_world_id AND ownership_unit_id = p_unit_id
           AND owner_id = p_owner_id AND ownership_epoch = p_owner_epoch
           AND owner_proof_hash = encode(digest(convert_to(p_owner_proof, 'UTF8'), 'sha256'), 'hex')
           AND coordinator_id = p_coordinator_id AND coordinator_epoch = p_coordinator_epoch
           AND coordinator_proof_hash = encode(digest(convert_to(p_coordinator_proof, 'UTF8'), 'sha256'), 'hex')
           AND grant_id IS NOT DISTINCT FROM p_grant_id
           AND control_plane_revision IS NOT DISTINCT FROM p_revision
         FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Owner or Coordinator capability rejected'; END IF;
        now_db := clock_timestamp();
        IF f.lease_expires_at IS NOT NULL AND f.lease_expires_at <= now_db THEN
            RAISE EXCEPTION 'PostgreSQL ownership lease has expired';
        END IF;

        SELECT * INTO r FROM gameplay_command_receipts
         WHERE world_id = p_world_id AND source_id = p_source_id AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'durable command receipt is required'; END IF;
        IF r.ownership_unit_id IS DISTINCT FROM p_unit_id
           OR r.actor_id <> p_actor_id OR r.command_type <> p_command_type
           OR r.payload_version <> p_protocol_version
           OR r.payload_digest <> p_payload_digest
           OR r.semantic_fingerprint <> p_fingerprint THEN
            RAISE EXCEPTION 'command receipt semantics conflict';
        END IF;
        IF r.status = 'completed' THEN
            SELECT state_version INTO next_version FROM gameplay_region_states
             WHERE world_id = p_world_id AND ownership_unit_id = p_unit_id;
            RETURN jsonb_build_object(
                'world_id', p_world_id, 'ownership_unit_id', p_unit_id,
                'command_id', p_command_id,
                'state_version', COALESCE(r.committed_state_version, next_version, p_expected_state_version),
                'result', r.result, 'event_ids', '[]'::jsonb, 'replayed', true
            );
        END IF;
        IF r.status <> 'executing' THEN
            RAISE EXCEPTION 'command receipt must be EXECUTING';
        END IF;

        SELECT * INTO s FROM gameplay_region_states
         WHERE world_id = p_world_id AND ownership_unit_id = p_unit_id
         FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Region state is not initialized'; END IF;
        IF s.state_version <> p_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict: expected %, found %',
                p_expected_state_version, s.state_version;
        END IF;
        next_version := s.state_version + 1;
        UPDATE gameplay_region_states
           SET state = s.state || COALESCE(p_state_patch, '{}'::jsonb),
               state_version = next_version, updated_at = now_db
         WHERE world_id = p_world_id AND ownership_unit_id = p_unit_id;
        UPDATE gameplay_command_receipts
           SET status = 'completed', result = p_result, error_code = NULL,
               completed_at = now_db, committed_state_version = next_version
         WHERE world_id = p_world_id AND source_id = p_source_id AND command_id = p_command_id;

        FOR ev IN SELECT value FROM jsonb_array_elements(COALESCE(p_events, '[]'::jsonb))
        LOOP
            INSERT INTO gameplay_domain_events (
                event_id, world_id, ownership_unit_id, aggregate_id,
                aggregate_version, event_index, event_type, payload, occurred_at
            ) VALUES (
                ev->>'event_id', p_world_id, p_unit_id, p_unit_id,
                next_version, (ev->>'event_index')::integer, ev->>'event_type',
                COALESCE(ev->'payload', '{}'::jsonb), now_db
            );
            INSERT INTO gameplay_outbox(event_id, available_at)
            VALUES (ev->>'event_id', now_db);
            event_ids := event_ids || jsonb_build_array(ev->>'event_id');
        END LOOP;
        RETURN jsonb_build_object(
            'world_id', p_world_id, 'ownership_unit_id', p_unit_id,
            'command_id', p_command_id, 'state_version', next_version,
            'result', p_result, 'event_ids', event_ids, 'replayed', false
        );
    END
    $fn$;

    CREATE OR REPLACE FUNCTION public.gameplay_outbox_claim(p_batch_size integer, p_lease_seconds integer)
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    DECLARE claimed jsonb;
    BEGIN
        IF p_batch_size < 1 OR p_lease_seconds < 1 THEN
            RAISE EXCEPTION 'outbox batch and lease must be positive';
        END IF;
        WITH candidates AS (
            SELECT o.event_id
              FROM gameplay_outbox o
              JOIN gameplay_domain_events e ON e.event_id = o.event_id
             WHERE o.published_at IS NULL
               AND o.available_at <= clock_timestamp()
               AND (o.claim_expires_at IS NULL OR o.claim_expires_at <= clock_timestamp())
               AND NOT EXISTS (
                   SELECT 1
                     FROM gameplay_domain_events pe
                     JOIN gameplay_outbox po ON po.event_id = pe.event_id
                    WHERE pe.world_id = e.world_id
                      AND pe.ownership_unit_id = e.ownership_unit_id
                      AND pe.aggregate_id = e.aggregate_id
                      AND (pe.aggregate_version, pe.event_index) < (e.aggregate_version, e.event_index)
                      AND po.published_at IS NULL
               )
             ORDER BY o.available_at, o.event_id
             LIMIT p_batch_size
             FOR UPDATE OF o SKIP LOCKED
        ), claimed_rows AS (
            UPDATE gameplay_outbox o
               SET claim_token = replace(gen_random_uuid()::text, '-', ''),
                   claim_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
                   attempts = o.attempts + 1
              FROM candidates c, gameplay_domain_events e
             WHERE o.event_id = c.event_id AND e.event_id = o.event_id
             RETURNING o.event_id, o.claim_token, o.attempts, e.world_id,
                       e.ownership_unit_id, e.aggregate_id, e.aggregate_version,
                       e.event_index, e.event_type, e.payload, e.occurred_at,
                       o.available_at
        )
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'event_id', event_id, 'token', claim_token, 'attempt', attempts,
            'world_id', world_id, 'ownership_unit_id', ownership_unit_id,
            'aggregate_id', aggregate_id, 'aggregate_version', aggregate_version,
            'event_index', event_index, 'event_type', event_type,
            'payload', payload, 'occurred_at', occurred_at
        ) ORDER BY available_at, event_id), '[]'::jsonb) INTO claimed FROM claimed_rows;
        RETURN claimed;
    END
    $fn$;

    CREATE OR REPLACE FUNCTION public.gameplay_outbox_ack(p_event_id text, p_token text)
    RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    BEGIN
        UPDATE gameplay_outbox
           SET published_at = clock_timestamp(), claim_token = NULL,
               claim_expires_at = NULL, last_error = NULL
         WHERE event_id = p_event_id AND published_at IS NULL AND claim_token = p_token;
        RETURN FOUND;
    END
    $fn$;

    CREATE OR REPLACE FUNCTION public.gameplay_outbox_retry(
        p_event_id text, p_token text, p_delay_seconds integer, p_error text
    ) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    BEGIN
        UPDATE gameplay_outbox
           SET available_at = clock_timestamp() + make_interval(secs => GREATEST(p_delay_seconds, 0)),
               claim_token = NULL, claim_expires_at = NULL, last_error = left(p_error, 2000)
         WHERE event_id = p_event_id AND published_at IS NULL AND claim_token = p_token;
        RETURN FOUND;
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_install_fence(text,text,text,bigint,text,text,bigint,text,bigint,text,text,bigint,timestamptz,jsonb) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.gameplay_revoke_fence(text,text,text,bigint,text,text,bigint,text,text,bigint) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.gameplay_receipt_claim(jsonb) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.gameplay_receipt_transition(text,text,text,text,text,text,jsonb,text) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.gameplay_authoritative_commit(text,text,text,text,text,text,integer,text,text,text,bigint,text,text,bigint,text,text,bigint,bigint,jsonb,jsonb,jsonb) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.gameplay_outbox_claim(integer,integer) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.gameplay_outbox_ack(text,text) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.gameplay_outbox_retry(text,text,integer,text) FROM PUBLIC;

    GRANT SELECT ON gameplay_ownership_fences, gameplay_region_states,
        gameplay_command_receipts, gameplay_domain_events, gameplay_outbox,
        gameplay_ownership_transitions TO knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON gameplay_ownership_fences,
        gameplay_region_states, gameplay_command_receipts, gameplay_domain_events,
        gameplay_outbox, gameplay_ownership_transitions
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE TRIGGER ON gameplay_ownership_fences, gameplay_region_states,
        gameplay_command_receipts, gameplay_domain_events, gameplay_outbox,
        gameplay_ownership_transitions
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;

    GRANT EXECUTE ON FUNCTION public.gameplay_install_fence(text,text,text,bigint,text,text,bigint,text,bigint,text,text,bigint,timestamptz,jsonb) TO knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_revoke_fence(text,text,text,bigint,text,text,bigint,text,text,bigint) TO knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_receipt_claim(jsonb) TO knowcraft_gameplay_runtime;
    GRANT EXECUTE ON FUNCTION public.gameplay_receipt_transition(text,text,text,text,text,text,jsonb,text) TO knowcraft_gameplay_runtime;
    GRANT EXECUTE ON FUNCTION public.gameplay_authoritative_commit(text,text,text,text,text,text,integer,text,text,text,bigint,text,text,bigint,text,text,bigint,bigint,jsonb,jsonb,jsonb) TO knowcraft_gameplay_runtime;
    GRANT EXECUTE ON FUNCTION public.gameplay_outbox_claim(integer,integer) TO knowcraft_gameplay_runtime;
    GRANT EXECUTE ON FUNCTION public.gameplay_outbox_ack(text,text) TO knowcraft_gameplay_runtime;
    GRANT EXECUTE ON FUNCTION public.gameplay_outbox_retry(text,text,integer,text) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_install_fence(text,text,text,bigint,text,text,bigint,text,bigint,text,text,bigint,timestamptz,jsonb) FROM knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_revoke_fence(text,text,text,bigint,text,text,bigint,text,text,bigint) FROM knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_receipt_claim(jsonb) FROM knowcraft_gameplay_runtime;
    REVOKE ALL ON FUNCTION public.gameplay_receipt_transition(text,text,text,text,text,text,jsonb,text) FROM knowcraft_gameplay_runtime;
    REVOKE ALL ON FUNCTION public.gameplay_authoritative_commit(text,text,text,text,text,text,integer,text,text,text,bigint,text,text,bigint,text,text,bigint,bigint,jsonb,jsonb,jsonb) FROM knowcraft_gameplay_runtime;
    REVOKE ALL ON FUNCTION public.gameplay_outbox_claim(integer,integer) FROM knowcraft_gameplay_runtime;
    REVOKE ALL ON FUNCTION public.gameplay_outbox_ack(text,text) FROM knowcraft_gameplay_runtime;
    REVOKE ALL ON FUNCTION public.gameplay_outbox_retry(text,text,integer,text) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_outbox_retry(text,text,integer,text);
    DROP FUNCTION IF EXISTS public.gameplay_outbox_ack(text,text);
    DROP FUNCTION IF EXISTS public.gameplay_outbox_claim(integer,integer);
    DROP FUNCTION IF EXISTS public.gameplay_authoritative_commit(text,text,text,text,text,text,integer,text,text,text,bigint,text,text,bigint,text,text,bigint,bigint,jsonb,jsonb,jsonb);
    DROP FUNCTION IF EXISTS public.gameplay_receipt_transition(text,text,text,text,text,text,jsonb,text);
    DROP FUNCTION IF EXISTS public.gameplay_receipt_claim(jsonb);
    DROP FUNCTION IF EXISTS public.gameplay_revoke_fence(text,text,text,bigint,text,text,bigint,text,text,bigint);
    DROP FUNCTION IF EXISTS public.gameplay_install_fence(text,text,text,bigint,text,text,bigint,text,bigint,text,text,bigint,timestamptz,jsonb);
    REVOKE SELECT ON gameplay_ownership_fences, gameplay_region_states,
        gameplay_command_receipts, gameplay_domain_events, gameplay_outbox,
        gameplay_ownership_transitions FROM knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    """)
