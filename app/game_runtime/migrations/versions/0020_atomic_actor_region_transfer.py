"""Install the PostgreSQL atomic dual-Region player actor transfer boundary.

Revision ID: 0020_atomic_actor_region_transfer
Revises: 0019_actor_directory_sync

Only the trusted Region Runtime role can invoke the verified entry point. It
accepts command semantics and two signed capabilities, never replacement Region
JSON. PostgreSQL derives the destination tile, validates immutable published
terrain/layers, and commits both Region states, directory, journal, receipt,
Domain Events, and Outbox rows in one transaction.
"""
from alembic import op

revision = "0020_atomic_actor_region_transfer"
down_revision = "0019_actor_directory_sync"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    DO $$
    DECLARE
        required_table text;
    BEGIN
        IF NOT has_schema_privilege(current_user, 'public', 'CREATE') THEN
            RAISE EXCEPTION 'migration owner requires CREATE on public';
        END IF;
        IF current_user IN ('knowcraft_gameplay_runtime', 'knowcraft_gameplay_fencer') THEN
            RAISE EXCEPTION 'transfer procedures must be owned by the privileged migration/table owner';
        END IF;
        FOREACH required_table IN ARRAY ARRAY[
            'gameplay_ownership_fences', 'gameplay_region_states',
            'gameplay_command_receipts', 'gameplay_domain_events', 'gameplay_outbox',
            'gameplay_player_actor_directory', 'gameplay_actor_region_transfers',
            'world_creation_versions', 'world_creation_publications',
            'world_creation_region_artifacts', 'world_creation_region_layers'
        ]
        LOOP
            IF to_regclass('public.' || required_table) IS NULL
               OR NOT has_table_privilege(current_user, 'public.' || required_table, 'SELECT') THEN
                RAISE EXCEPTION 'transfer procedure owner requires SELECT on public.%', required_table;
            END IF;
            IF required_table IN (
                'gameplay_ownership_fences', 'gameplay_region_states',
                'gameplay_command_receipts', 'gameplay_domain_events', 'gameplay_outbox',
                'gameplay_player_actor_directory', 'gameplay_actor_region_transfers'
            ) AND pg_get_userbyid((
                SELECT relowner FROM pg_class WHERE oid = to_regclass('public.' || required_table)
            )) <> current_user THEN
                RAISE EXCEPTION 'transfer procedure owner must own public.%', required_table;
            END IF;
        END LOOP;
        IF pg_get_userbyid((
            SELECT proowner FROM pg_proc
             WHERE oid = to_regprocedure(
                'public.gameplay_verify_coordinator_attestation(text,text,text,bigint,text,bigint,text,bigint,timestamptz,text,bytea,bytea)'
             )
        )) <> current_user THEN
            RAISE EXCEPTION 'transfer procedures must share the Coordinator verifier owner';
        END IF;
    END
    $$;

    CREATE OR REPLACE FUNCTION public.gameplay_assert_transfer_fence(
        p_world_id text, p_region_id text, p_capability jsonb
    ) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    DECLARE
        f gameplay_ownership_fences%ROWTYPE;
        v_owner_id text;
        v_owner_epoch bigint;
        v_owner_proof text;
        v_coordinator_id text;
        v_coordinator_epoch bigint;
        v_coordinator_proof text;
        v_grant_id text;
        v_revision bigint;
        v_lease_expires_at timestamptz;
        v_key_id text;
        v_payload bytea;
        v_signature bytea;
    BEGIN
        IF jsonb_typeof(p_capability) IS DISTINCT FROM 'object'
           OR (SELECT count(*) FROM jsonb_object_keys(p_capability)) <> 12
           OR jsonb_typeof(p_capability->'owner_epoch') IS DISTINCT FROM 'number'
           OR jsonb_typeof(p_capability->'coordinator_epoch') IS DISTINCT FROM 'number'
           OR NOT (p_capability ?& ARRAY[
               'owner_id', 'owner_epoch', 'owner_proof',
               'coordinator_id', 'coordinator_epoch', 'coordinator_proof',
               'grant_id', 'control_plane_revision', 'lease_expires_at',
               'attestation_key_id', 'attestation_payload', 'attestation_signature'
           ]) THEN
            RAISE EXCEPTION 'Region transfer capability has an invalid shape'
                USING ERRCODE = '22023';
        END IF;

        v_owner_id := p_capability->>'owner_id';
        v_owner_epoch := (p_capability->>'owner_epoch')::bigint;
        v_owner_proof := p_capability->>'owner_proof';
        v_coordinator_id := p_capability->>'coordinator_id';
        v_coordinator_epoch := (p_capability->>'coordinator_epoch')::bigint;
        v_coordinator_proof := p_capability->>'coordinator_proof';
        v_grant_id := p_capability->>'grant_id';
        v_revision := NULLIF(p_capability->>'control_plane_revision', '')::bigint;
        v_lease_expires_at := NULLIF(p_capability->>'lease_expires_at', '')::timestamptz;
        v_key_id := p_capability->>'attestation_key_id';
        v_payload := CASE WHEN p_capability->'attestation_payload' = 'null'::jsonb
                          THEN NULL ELSE decode(p_capability->>'attestation_payload', 'base64') END;
        v_signature := CASE WHEN p_capability->'attestation_signature' = 'null'::jsonb
                            THEN NULL ELSE decode(p_capability->>'attestation_signature', 'base64') END;

        IF v_owner_id IS NULL OR btrim(v_owner_id) = ''
           OR v_owner_epoch IS NULL OR v_owner_epoch < 1
           OR v_owner_proof IS NULL OR octet_length(v_owner_proof) < 32
           OR v_coordinator_id IS NULL OR btrim(v_coordinator_id) = ''
           OR v_coordinator_epoch IS NULL OR v_coordinator_epoch < 1
           OR v_coordinator_proof IS NULL OR octet_length(v_coordinator_proof) < 32
           OR ((v_grant_id IS NULL) <> (v_revision IS NULL))
           OR ((v_grant_id IS NULL) <> (v_lease_expires_at IS NULL)) THEN
            RAISE EXCEPTION 'Region transfer capability fields are incomplete'
                USING ERRCODE = '22023';
        END IF;

        SELECT * INTO f
          FROM public.gameplay_ownership_fences
         WHERE world_id = p_world_id
           AND ownership_unit_id = p_region_id
         FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Region transfer ownership fence is missing: %', p_region_id
                USING ERRCODE = '28000';
        END IF;

        IF f.owner_id IS DISTINCT FROM v_owner_id
           OR f.ownership_epoch IS DISTINCT FROM v_owner_epoch
           OR f.owner_proof_hash IS DISTINCT FROM
              encode(digest(convert_to(v_owner_proof, 'UTF8'), 'sha256'), 'hex')
           OR f.coordinator_id IS DISTINCT FROM v_coordinator_id
           OR f.coordinator_epoch IS DISTINCT FROM v_coordinator_epoch
           OR f.coordinator_proof_hash IS DISTINCT FROM
              encode(digest(convert_to(v_coordinator_proof, 'UTF8'), 'sha256'), 'hex')
           OR f.grant_id IS DISTINCT FROM v_grant_id
           OR f.control_plane_revision IS DISTINCT FROM v_revision
           OR f.lease_expires_at IS DISTINCT FROM v_lease_expires_at THEN
            RAISE EXCEPTION 'Region transfer Owner/Coordinator capability does not match fence: %',
                p_region_id USING ERRCODE = '28000';
        END IF;

        IF f.lease_expires_at IS NOT NULL
           AND f.lease_expires_at <= clock_timestamp() THEN
            RAISE EXCEPTION 'Region transfer ownership lease has expired: %', p_region_id
                USING ERRCODE = '28000';
        END IF;

        IF NOT public.gameplay_verify_coordinator_attestation(
            p_world_id, p_region_id, v_owner_id, v_owner_epoch,
            v_coordinator_id, v_coordinator_epoch, v_grant_id, v_revision,
            v_lease_expires_at, v_key_id, v_payload, v_signature
        ) THEN
            RAISE EXCEPTION 'Region transfer Coordinator attestation rejected: %',
                p_region_id USING ERRCODE = '28000';
        END IF;
    END
    $fn$;

    CREATE OR REPLACE FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        p_world_id text,
        p_definition_version text,
        p_transfer_id text,
        p_player_id text,
        p_actor_id text,
        p_source_region_id text,
        p_destination_region_id text,
        p_source_expected_state_version bigint,
        p_destination_expected_state_version bigint,
        p_command_source_id text,
        p_command_id text,
        p_protocol_version integer,
        p_payload_digest text,
        p_command_fingerprint text,
        p_direction text,
        p_source_capability jsonb,
        p_destination_capability jsonb
    ) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    DECLARE
        v_now timestamptz := clock_timestamp();
        v_expected_transfer_id text;
        v_transfer_fingerprint text;
        v_transfer gameplay_actor_region_transfers%ROWTYPE;
        v_receipt gameplay_command_receipts%ROWTYPE;
        v_source_state gameplay_region_states%ROWTYPE;
        v_destination_state gameplay_region_states%ROWTYPE;
        v_lock_row gameplay_region_states%ROWTYPE;
        v_directory gameplay_player_actor_directory%ROWTYPE;
        v_layout jsonb;
        v_validation_report jsonb;
        v_validation_digest text;
        v_source_layout_region jsonb;
        v_destination_layout_region jsonb;
        v_region_width integer;
        v_region_height integer;
        v_source_actor jsonb;
        v_moved_actor jsonb;
        v_source_actors jsonb;
        v_destination_actors jsonb;
        v_source_x integer;
        v_source_y integer;
        v_target_x integer;
        v_target_y integer;
        v_local_x integer;
        v_local_y integer;
        v_region_x integer;
        v_region_y integer;
        v_source_next_version bigint;
        v_destination_next_version bigint;
        v_source_event_id text;
        v_destination_event_id text;
        v_source_event_payload jsonb;
        v_destination_event_payload jsonb;
        v_terrain_payload jsonb;
        v_terrain_tile jsonb;
        v_terrain_digest text;
        v_terrain_schema_version text;
        v_terrain_region_x integer;
        v_terrain_region_y integer;
        v_expected_layer_count integer;
        v_stored_layer_count integer;
        v_layer record;
        v_element jsonb;
        v_collision_grid jsonb;
        v_collision_row jsonb;
        v_collision_cell jsonb;
        v_element_x integer;
        v_element_y integer;
        v_element_width integer;
        v_element_height integer;
        v_blocked boolean := false;
        v_occupied boolean := false;
        v_location_version bigint;
        v_found_fences integer := 0;
        v_found_states integer := 0;
        v_existing_transfer boolean := false;
        v_result jsonb;
    BEGIN
        IF p_world_id IS NULL OR btrim(p_world_id) = ''
           OR p_definition_version IS NULL OR btrim(p_definition_version) = ''
           OR p_transfer_id IS NULL OR p_transfer_id !~ '^[0-9a-f]{64} '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_actor_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_source_region_id IS NULL OR btrim(p_source_region_id) = ''
           OR p_destination_region_id IS NULL OR btrim(p_destination_region_id) = ''
           OR p_source_region_id = p_destination_region_id
           OR p_source_expected_state_version IS NULL OR p_source_expected_state_version < 0
           OR p_destination_expected_state_version IS NULL OR p_destination_expected_state_version < 0
           OR p_command_source_id IS DISTINCT FROM ('player:' || p_player_id)
           OR p_command_id IS NULL OR p_command_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_protocol_version IS DISTINCT FROM 1
           OR p_payload_digest IS NULL OR p_payload_digest !~ '^[0-9a-f]{64}
            RAISE EXCEPTION 'invalid actor Region transfer command identity or semantics'
                USING ERRCODE = '22023';
        END IF;

        v_expected_transfer_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_source_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_id, 'UTF8'),
            'sha256'
        ), 'hex');
        IF p_transfer_id IS DISTINCT FROM v_expected_transfer_id THEN
            RAISE EXCEPTION 'transfer_id is not the deterministic command transfer identity'
                USING ERRCODE = '22023';
        END IF;

        v_transfer_fingerprint := encode(digest(convert_to(
            concat_ws(chr(31), p_world_id, p_definition_version, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id, p_direction,
                p_source_expected_state_version::text,
                p_destination_expected_state_version::text,
                p_command_source_id, p_command_id, p_command_fingerprint),
            'UTF8'
        ), 'sha256'), 'hex');

        IF EXISTS (
            SELECT 1 FROM public.gameplay_actor_region_transfers
             WHERE world_id = p_world_id
               AND command_source_id = p_command_source_id
               AND command_id = p_command_id
               AND transfer_id <> p_transfer_id
        ) THEN
            RAISE EXCEPTION 'command identity already belongs to another transfer'
                USING ERRCODE = '23505';
        END IF;
        SELECT * INTO v_transfer
          FROM public.gameplay_actor_region_transfers
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id
         FOR UPDATE;
        IF NOT FOUND THEN
            SELECT * INTO v_transfer
              FROM public.gameplay_actor_region_transfers
             WHERE world_id = p_world_id
               AND command_source_id = p_command_source_id
               AND command_id = p_command_id
             FOR UPDATE;
        END IF;
        v_existing_transfer := FOUND;
        IF v_existing_transfer THEN
            IF v_transfer.transfer_id IS DISTINCT FROM p_transfer_id
               OR v_transfer.player_id IS DISTINCT FROM p_player_id
               OR v_transfer.actor_id IS DISTINCT FROM p_actor_id
               OR v_transfer.source_region_id IS DISTINCT FROM p_source_region_id
               OR v_transfer.destination_region_id IS DISTINCT FROM p_destination_region_id
               OR v_transfer.semantic_fingerprint IS DISTINCT FROM v_transfer_fingerprint
               OR v_transfer.command_source_id IS DISTINCT FROM p_command_source_id
               OR v_transfer.command_id IS DISTINCT FROM p_command_id THEN
                RAISE EXCEPTION 'transfer identity was reused with different semantics'
                    USING ERRCODE = '23505';
            END IF;
            IF v_transfer.status = 'committed' THEN
                RETURN jsonb_build_object(
                    'world_id', p_world_id,
                    'transfer_id', p_transfer_id,
                    'actor_id', p_actor_id,
                    'player_id', p_player_id,
                    'source_region_id', p_source_region_id,
                    'destination_region_id', p_destination_region_id,
                    'source_state_version', v_transfer.source_committed_state_version,
                    'destination_state_version', v_transfer.destination_committed_state_version,
                    'event_ids', jsonb_build_array(
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_source_region_id, 'UTF8'), 'sha256'), 'hex'),
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_destination_region_id, 'UTF8'), 'sha256'), 'hex')
                    ),
                    'replayed', true
                );
            END IF;
            IF v_transfer.status NOT IN ('requested', 'prepared') THEN
                RAISE EXCEPTION 'transfer is terminal and cannot be committed: %', v_transfer.status;
            END IF;
            IF v_transfer.source_expected_state_version <> p_source_expected_state_version
               OR v_transfer.destination_expected_state_version <> p_destination_expected_state_version THEN
                RAISE EXCEPTION 'prepared transfer expected Region versions differ'
                    USING ERRCODE = '40001';
            END IF;
        END IF;

        -- Acquire both Owner fences in stable Region-id order. The helper checks
        -- the exact installed Owner proof, Coordinator proof, signed attestation,
        -- Control Plane revision/grant, and database-time lease.
        IF p_source_region_id < p_destination_region_id THEN
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
        ELSE
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
        END IF;

        SELECT * INTO v_receipt
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_receipt.ownership_unit_id IS DISTINCT FROM p_source_region_id
           OR v_receipt.actor_id IS DISTINCT FROM p_actor_id
           OR v_receipt.command_type IS DISTINCT FROM 'player.move'
           OR v_receipt.payload_version IS DISTINCT FROM p_protocol_version
           OR v_receipt.payload_digest IS DISTINCT FROM p_payload_digest
           OR v_receipt.semantic_fingerprint IS DISTINCT FROM p_command_fingerprint
           OR v_receipt.command_payload->>'player_id' IS DISTINCT FROM p_player_id
           OR v_receipt.command_payload->>'direction' IS DISTINCT FROM p_direction
           OR v_receipt.status IS DISTINCT FROM 'executing' THEN
            RAISE EXCEPTION 'source Region executing command receipt does not match transfer'
                USING ERRCODE = '23514';
        END IF;

        IF NOT v_existing_transfer THEN
            INSERT INTO public.gameplay_actor_region_transfers (
                world_id, transfer_id, player_id, actor_id,
                source_region_id, destination_region_id,
                source_expected_state_version, destination_expected_state_version,
                semantic_fingerprint, command_source_id, command_id,
                status, created_at, prepared_at
            ) VALUES (
                p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id,
                p_source_expected_state_version, p_destination_expected_state_version,
                v_transfer_fingerprint, p_command_source_id, p_command_id,
                'prepared', v_now, v_now
            );
        ELSE
            UPDATE public.gameplay_actor_region_transfers
               SET status = 'prepared', prepared_at = COALESCE(prepared_at, v_now)
             WHERE world_id = p_world_id AND transfer_id = p_transfer_id;
        END IF;

        -- State locks follow the same stable order as fence locks. Ordinary
        -- single-Region commits take only one of these locks and cannot invert it.
        FOR v_lock_row IN
            SELECT * FROM public.gameplay_region_states
             WHERE world_id = p_world_id
               AND ownership_unit_id IN (p_source_region_id, p_destination_region_id)
             ORDER BY ownership_unit_id
             FOR UPDATE
        LOOP
            v_found_states := v_found_states + 1;
            IF v_lock_row.ownership_unit_id = p_source_region_id THEN
                v_source_state := v_lock_row;
            ELSE
                v_destination_state := v_lock_row;
            END IF;
        END LOOP;
        IF v_found_states <> 2 THEN
            RAISE EXCEPTION 'source and destination Region states must both be initialized'
                USING ERRCODE = '55000';
        END IF;
        IF v_source_state.state_version <> p_source_expected_state_version
           OR v_destination_state.state_version <> p_destination_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict during actor transfer'
                USING ERRCODE = '40001';
        END IF;
        IF jsonb_typeof(v_source_state.state->'game.actors') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_destination_state.state->'game.actors') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'both Regions must have an installed game.actors resource'
                USING ERRCODE = '55000';
        END IF;

        SELECT * INTO v_directory
          FROM public.gameplay_player_actor_directory
         WHERE world_id = p_world_id AND player_id = p_player_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_directory.actor_id IS DISTINCT FROM p_actor_id
           OR v_directory.ownership_unit_id IS DISTINCT FROM p_source_region_id THEN
            RAISE EXCEPTION 'actor directory does not identify the source Region'
                USING ERRCODE = '23514';
        END IF;
        v_location_version := v_directory.location_version;

        SELECT value INTO v_source_actor
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
         WHERE value->>'actor_id' = p_actor_id
           AND value->>'player_id' = p_player_id
           AND value->>'kind' = 'player'
           AND value->>'region_id' = p_source_region_id;
        IF v_source_actor IS NULL THEN
            RAISE EXCEPTION 'source Region does not contain the directory player actor'
                USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->>'actor_id' = p_actor_id OR a->>'player_id' = p_player_id
        ) THEN
            RAISE EXCEPTION 'destination Region already contains this player or actor'
                USING ERRCODE = '23505';
        END IF;

        IF jsonb_typeof(v_source_actor->'position') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_source_actor->'position'->'x') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_source_actor->'position'->'y') IS DISTINCT FROM 'number'
           OR (v_source_actor->'position'->>'x') !~ '^-?[0-9]+$'
           OR (v_source_actor->'position'->>'y') !~ '^-?[0-9]+$' THEN
            RAISE EXCEPTION 'source player actor position is malformed'
                USING ERRCODE = '22023';
        END IF;
        v_source_x := (v_source_actor->'position'->>'x')::integer;
        v_source_y := (v_source_actor->'position'->>'y')::integer;
        v_target_x := v_source_x + CASE p_direction WHEN 'east' THEN 1 WHEN 'west' THEN -1 ELSE 0 END;
        v_target_y := v_source_y + CASE p_direction WHEN 'south' THEN 1 WHEN 'north' THEN -1 ELSE 0 END;

        SELECT v.layout, v.validation_report, v.validation_digest
          INTO v_layout, v_validation_report, v_validation_digest
          FROM public.world_creation_versions v
          JOIN public.world_creation_publications p
            ON p.world_id = v.world_id
           AND p.definition_version = v.definition_version
         WHERE v.world_id = p_world_id
           AND v.definition_version = p_definition_version
           AND p.manifest_digest = v.manifest_digest
         FOR SHARE OF v, p;
        IF NOT FOUND
           OR jsonb_typeof(v_layout->'regions') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_layout->'region_width_tiles') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_layout->'region_height_tiles') IS DISTINCT FROM 'number'
           OR v_validation_report->>'status' IS DISTINCT FROM 'valid'
           OR v_validation_report->>'report_digest' IS DISTINCT FROM v_validation_digest THEN
            RAISE EXCEPTION 'transfer World definition is not a valid published layout'
                USING ERRCODE = '55000';
        END IF;
        v_region_width := (v_layout->>'region_width_tiles')::integer;
        v_region_height := (v_layout->>'region_height_tiles')::integer;
        IF v_region_width < 1 OR v_region_height < 1 THEN
            RAISE EXCEPTION 'published Region dimensions are invalid'
                USING ERRCODE = '55000';
        END IF;

        SELECT value INTO v_source_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_source_region_id;
        SELECT value INTO v_destination_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_destination_region_id;
        IF v_source_layout_region IS NULL OR v_destination_layout_region IS NULL THEN
            RAISE EXCEPTION 'source or destination Region is outside the published layout'
                USING ERRCODE = '23514';
        END IF;

        IF floor(v_source_x::numeric / v_region_width) <> (v_source_layout_region->>'x')::integer
           OR floor(v_source_y::numeric / v_region_height) <> (v_source_layout_region->>'y')::integer
           OR floor(v_target_x::numeric / v_region_width) <> (v_destination_layout_region->>'x')::integer
           OR floor(v_target_y::numeric / v_region_height) <> (v_destination_layout_region->>'y')::integer THEN
            RAISE EXCEPTION 'actor direction does not cross from source into the declared destination Region'
                USING ERRCODE = '23514';
        END IF;

        SELECT payload, content_digest, schema_version, region_x, region_y
          INTO v_terrain_payload, v_terrain_digest, v_terrain_schema_version,
               v_terrain_region_x, v_terrain_region_y
          FROM public.world_creation_region_artifacts
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF NOT FOUND
           OR v_terrain_schema_version IS DISTINCT FROM 'terrain-region-v2'
           OR v_terrain_region_x IS DISTINCT FROM (v_destination_layout_region->>'x')::integer
           OR v_terrain_region_y IS DISTINCT FROM (v_destination_layout_region->>'y')::integer
           OR (v_terrain_payload->>'region_width_tiles')::integer <> v_region_width
           OR (v_terrain_payload->>'region_height_tiles')::integer <> v_region_height
           OR jsonb_typeof(v_terrain_payload->'tiles') IS DISTINCT FROM 'array'
           OR jsonb_array_length(v_terrain_payload->'tiles') <> v_region_width * v_region_height THEN
            RAISE EXCEPTION 'destination Region has no published terrain artifact'
                USING ERRCODE = '55000';
        END IF;
        SELECT value INTO v_terrain_tile
          FROM jsonb_array_elements(v_terrain_payload->'tiles')
         WHERE (value->>'world_x')::integer = v_target_x
           AND (value->>'world_y')::integer = v_target_y;
        IF v_terrain_tile IS NULL OR v_terrain_tile->>'tile_id' IS DISTINCT FROM 'earth' THEN
            RAISE EXCEPTION 'destination tile is not walkable published earth terrain'
                USING ERRCODE = '23514';
        END IF;

        IF NOT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_validation_report->'accepted_artifact_digests') item
             WHERE item->>0 = p_destination_region_id
               AND item->>1 = v_terrain_digest
        ) THEN
            RAISE EXCEPTION 'destination terrain digest is not in the published validation report'
                USING ERRCODE = '55000';
        END IF;
        SELECT count(*) INTO v_expected_layer_count
          FROM jsonb_array_elements(v_validation_report->'accepted_layer_artifact_digests') item
         WHERE item->>0 = p_destination_region_id;
        SELECT count(*) INTO v_stored_layer_count
          FROM public.world_creation_region_layers
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF v_expected_layer_count <> v_stored_layer_count OR EXISTS (
            SELECT 1
              FROM public.world_creation_region_layers l
             WHERE l.world_id = p_world_id
               AND l.definition_version = p_definition_version
               AND l.region_id = p_destination_region_id
               AND NOT EXISTS (
                   SELECT 1
                     FROM jsonb_array_elements(v_validation_report->'accepted_layer_artifact_digests') item
                    WHERE item->>0 = l.region_id
                      AND item->>1 = l.layer_id
                      AND item->>2 = l.content_digest
               )
        ) THEN
            RAISE EXCEPTION 'destination published layer set/digests differ from validation report'
                USING ERRCODE = '55000';
        END IF;

        v_blocked := false;
        FOR v_layer IN
            SELECT layer_id, layer_version, layer_kind, schema_version,
                   region_x, region_y, content_digest, payload
              FROM public.world_creation_region_layers
             WHERE world_id = p_world_id
               AND definition_version = p_definition_version
               AND region_id = p_destination_region_id
        LOOP
            IF v_layer.layer_kind NOT IN ('resource', 'object')
               OR v_layer.schema_version IS DISTINCT FROM 'region-element-layer-v1'
               OR v_layer.region_x IS DISTINCT FROM (v_destination_layout_region->>'x')::integer
               OR v_layer.region_y IS DISTINCT FROM (v_destination_layout_region->>'y')::integer
               OR v_layer.payload->>'layer_id' IS DISTINCT FROM v_layer.layer_id
               OR v_layer.payload->>'layer_version' IS DISTINCT FROM v_layer.layer_version
               OR v_layer.payload->>'layer_kind' IS DISTINCT FROM v_layer.layer_kind
               OR v_layer.payload->>'layer_schema_version' IS DISTINCT FROM v_layer.schema_version
               OR jsonb_typeof(v_layer.payload->'elements') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'published destination layer metadata/payload is malformed'
                    USING ERRCODE = '55000';
            END IF;
            FOR v_element IN
                SELECT value FROM jsonb_array_elements(v_layer.payload->'elements')
            LOOP
                IF jsonb_typeof(v_element->'world_x') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'world_y') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_width') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_height') IS DISTINCT FROM 'number' THEN
                    RAISE EXCEPTION 'published destination element footprint is malformed'
                        USING ERRCODE = '55000';
                END IF;
                v_element_x := (v_element->>'world_x')::integer;
                v_element_y := (v_element->>'world_y')::integer;
                v_element_width := (v_element->>'footprint_width')::integer;
                v_element_height := (v_element->>'footprint_height')::integer;
                IF v_element_width < 1 OR v_element_height < 1 THEN
                    RAISE EXCEPTION 'published destination element footprint is invalid'
                        USING ERRCODE = '55000';
                END IF;
                IF v_target_x < v_element_x OR v_target_y < v_element_y
                   OR v_target_x >= v_element_x + v_element_width
                   OR v_target_y >= v_element_y + v_element_height THEN
                    CONTINUE;
                END IF;

                IF v_layer.layer_kind = 'resource' THEN
                    v_blocked := true;
                ELSE
                    v_collision_grid := v_element #> '{properties,collision_grid}';
                    IF v_collision_grid IS NULL
                       OR jsonb_typeof(v_collision_grid) IS DISTINCT FROM 'array' THEN
                        v_blocked := true;
                    ELSIF jsonb_array_length(v_collision_grid) <> v_element_height THEN
                        v_blocked := true;
                    ELSE
                        v_local_x := v_target_x - v_element_x;
                        v_local_y := v_target_y - v_element_y;
                        v_collision_row := v_collision_grid->v_local_y;
                        IF jsonb_typeof(v_collision_row) IS DISTINCT FROM 'array' THEN
                            v_blocked := true;
                        ELSIF jsonb_array_length(v_collision_row) <> v_element_width THEN
                            v_blocked := true;
                        ELSE
                            v_collision_cell := v_collision_row->v_local_x;
                            IF jsonb_typeof(v_collision_cell) IS DISTINCT FROM 'boolean'
                               OR v_collision_cell = 'true'::jsonb THEN
                                v_blocked := true;
                            END IF;
                        END IF;
                    END IF;
                END IF;
                EXIT WHEN v_blocked;
            END LOOP;
            EXIT WHEN v_blocked;
        END LOOP;
        IF v_blocked THEN
            RAISE EXCEPTION 'destination tile is occupied by a published resource or object'
                USING ERRCODE = '23514';
        END IF;

        FOR v_element IN
            SELECT value FROM jsonb_array_elements(v_destination_state.state->'game.actors')
        LOOP
            IF jsonb_typeof(v_element) IS DISTINCT FROM 'object'
               OR v_element->>'kind' IS DISTINCT FROM 'player'
               OR v_element->>'region_id' IS DISTINCT FROM p_destination_region_id
               OR jsonb_typeof(v_element->'position') IS DISTINCT FROM 'object'
               OR jsonb_typeof(v_element->'position'->'x') IS DISTINCT FROM 'number'
               OR jsonb_typeof(v_element->'position'->'y') IS DISTINCT FROM 'number'
               OR (v_element->'position'->>'x') !~ '^-?[0-9]+        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)

           OR p_player_id IS NULL OR p_actor_id IS NULL
           OR p_player_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_actor_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_source_region_id IS NULL OR btrim(p_source_region_id) = ''
           OR p_destination_region_id IS NULL OR btrim(p_destination_region_id) = ''
           OR p_source_region_id = p_destination_region_id
           OR p_source_expected_state_version < 0
           OR p_destination_expected_state_version < 0
           OR p_command_source_id IS DISTINCT FROM 'player:' || p_player_id
           OR p_command_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_protocol_version <> 1
           OR p_payload_digest !~ '^[0-9a-f]{64}$'
           OR p_command_fingerprint !~ '^[0-9a-f]{64}$'
           OR p_direction NOT IN ('north', 'south', 'east', 'west') THEN
            RAISE EXCEPTION 'invalid actor Region transfer command identity or semantics'
                USING ERRCODE = '22023';
        END IF;

        v_expected_transfer_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_source_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_id, 'UTF8'),
            'sha256'
        ), 'hex');
        IF p_transfer_id IS DISTINCT FROM v_expected_transfer_id THEN
            RAISE EXCEPTION 'transfer_id is not the deterministic command transfer identity'
                USING ERRCODE = '22023';
        END IF;

        v_transfer_fingerprint := encode(digest(convert_to(
            concat_ws(chr(31), p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id, p_direction,
                p_source_expected_state_version::text,
                p_destination_expected_state_version::text,
                p_command_source_id, p_command_id, p_command_fingerprint),
            'UTF8'
        ), 'sha256'), 'hex');

        SELECT * INTO v_transfer
          FROM public.gameplay_actor_region_transfers
         WHERE world_id = p_world_id
           AND (transfer_id = p_transfer_id
                OR (command_source_id = p_command_source_id AND command_id = p_command_id))
         FOR UPDATE;
        v_existing_transfer := FOUND;
        IF v_existing_transfer THEN
            IF v_transfer.transfer_id IS DISTINCT FROM p_transfer_id
               OR v_transfer.player_id IS DISTINCT FROM p_player_id
               OR v_transfer.actor_id IS DISTINCT FROM p_actor_id
               OR v_transfer.source_region_id IS DISTINCT FROM p_source_region_id
               OR v_transfer.destination_region_id IS DISTINCT FROM p_destination_region_id
               OR v_transfer.semantic_fingerprint IS DISTINCT FROM v_transfer_fingerprint
               OR v_transfer.command_source_id IS DISTINCT FROM p_command_source_id
               OR v_transfer.command_id IS DISTINCT FROM p_command_id THEN
                RAISE EXCEPTION 'transfer identity was reused with different semantics'
                    USING ERRCODE = '23505';
            END IF;
            IF v_transfer.status = 'committed' THEN
                RETURN jsonb_build_object(
                    'world_id', p_world_id,
                    'transfer_id', p_transfer_id,
                    'actor_id', p_actor_id,
                    'player_id', p_player_id,
                    'source_region_id', p_source_region_id,
                    'destination_region_id', p_destination_region_id,
                    'source_state_version', v_transfer.source_committed_state_version,
                    'destination_state_version', v_transfer.destination_committed_state_version,
                    'event_ids', jsonb_build_array(
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_source_region_id, 'UTF8'), 'sha256'), 'hex'),
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_destination_region_id, 'UTF8'), 'sha256'), 'hex')
                    ),
                    'replayed', true
                );
            END IF;
            IF v_transfer.status NOT IN ('requested', 'prepared') THEN
                RAISE EXCEPTION 'transfer is terminal and cannot be committed: %', v_transfer.status;
            END IF;
            IF v_transfer.source_expected_state_version <> p_source_expected_state_version
               OR v_transfer.destination_expected_state_version <> p_destination_expected_state_version THEN
                RAISE EXCEPTION 'prepared transfer expected Region versions differ'
                    USING ERRCODE = '40001';
            END IF;
        END IF;

        -- Acquire both Owner fences in stable Region-id order. The helper checks
        -- the exact installed Owner proof, Coordinator proof, signed attestation,
        -- Control Plane revision/grant, and database-time lease.
        IF p_source_region_id < p_destination_region_id THEN
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
        ELSE
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
        END IF;

        SELECT * INTO v_receipt
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_receipt.ownership_unit_id IS DISTINCT FROM p_source_region_id
           OR v_receipt.actor_id IS DISTINCT FROM p_actor_id
           OR v_receipt.command_type IS DISTINCT FROM 'player.move'
           OR v_receipt.payload_version IS DISTINCT FROM p_protocol_version
           OR v_receipt.payload_digest IS DISTINCT FROM p_payload_digest
           OR v_receipt.semantic_fingerprint IS DISTINCT FROM p_command_fingerprint
           OR v_receipt.command_payload->>'player_id' IS DISTINCT FROM p_player_id
           OR v_receipt.command_payload->>'direction' IS DISTINCT FROM p_direction
           OR v_receipt.status IS DISTINCT FROM 'executing' THEN
            RAISE EXCEPTION 'source Region executing command receipt does not match transfer'
                USING ERRCODE = '23514';
        END IF;

        IF NOT v_existing_transfer THEN
            INSERT INTO public.gameplay_actor_region_transfers (
                world_id, transfer_id, player_id, actor_id,
                source_region_id, destination_region_id,
                source_expected_state_version, destination_expected_state_version,
                semantic_fingerprint, command_source_id, command_id,
                status, created_at, prepared_at
            ) VALUES (
                p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id,
                p_source_expected_state_version, p_destination_expected_state_version,
                v_transfer_fingerprint, p_command_source_id, p_command_id,
                'prepared', v_now, v_now
            );
        ELSE
            UPDATE public.gameplay_actor_region_transfers
               SET status = 'prepared', prepared_at = COALESCE(prepared_at, v_now)
             WHERE world_id = p_world_id AND transfer_id = p_transfer_id;
        END IF;

        -- State locks follow the same stable order as fence locks. Ordinary
        -- single-Region commits take only one of these locks and cannot invert it.
        FOR v_lock_row IN
            SELECT * FROM public.gameplay_region_states
             WHERE world_id = p_world_id
               AND ownership_unit_id IN (p_source_region_id, p_destination_region_id)
             ORDER BY ownership_unit_id
             FOR UPDATE
        LOOP
            v_found_states := v_found_states + 1;
            IF v_lock_row.ownership_unit_id = p_source_region_id THEN
                v_source_state := v_lock_row;
            ELSE
                v_destination_state := v_lock_row;
            END IF;
        END LOOP;
        IF v_found_states <> 2 THEN
            RAISE EXCEPTION 'source and destination Region states must both be initialized'
                USING ERRCODE = '55000';
        END IF;
        IF v_source_state.state_version <> p_source_expected_state_version
           OR v_destination_state.state_version <> p_destination_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict during actor transfer'
                USING ERRCODE = '40001';
        END IF;
        IF jsonb_typeof(v_source_state.state->'game.actors') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_destination_state.state->'game.actors') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'both Regions must have an installed game.actors resource'
                USING ERRCODE = '55000';
        END IF;

        SELECT * INTO v_directory
          FROM public.gameplay_player_actor_directory
         WHERE world_id = p_world_id AND player_id = p_player_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_directory.actor_id IS DISTINCT FROM p_actor_id
           OR v_directory.ownership_unit_id IS DISTINCT FROM p_source_region_id THEN
            RAISE EXCEPTION 'actor directory does not identify the source Region'
                USING ERRCODE = '23514';
        END IF;
        v_location_version := v_directory.location_version;

        SELECT value INTO v_source_actor
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
         WHERE value->>'actor_id' = p_actor_id
           AND value->>'player_id' = p_player_id
           AND value->>'kind' = 'player'
           AND value->>'region_id' = p_source_region_id;
        IF v_source_actor IS NULL THEN
            RAISE EXCEPTION 'source Region does not contain the directory player actor'
                USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->>'actor_id' = p_actor_id OR a->>'player_id' = p_player_id
        ) THEN
            RAISE EXCEPTION 'destination Region already contains this player or actor'
                USING ERRCODE = '23505';
        END IF;

        IF jsonb_typeof(v_source_actor->'position') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_source_actor->'position'->'x') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_source_actor->'position'->'y') IS DISTINCT FROM 'number'
           OR (v_source_actor->'position'->>'x') !~ '^-?[0-9]+$'
           OR (v_source_actor->'position'->>'y') !~ '^-?[0-9]+$' THEN
            RAISE EXCEPTION 'source player actor position is malformed'
                USING ERRCODE = '22023';
        END IF;
        v_source_x := (v_source_actor->'position'->>'x')::integer;
        v_source_y := (v_source_actor->'position'->>'y')::integer;
        v_target_x := v_source_x + CASE p_direction WHEN 'east' THEN 1 WHEN 'west' THEN -1 ELSE 0 END;
        v_target_y := v_source_y + CASE p_direction WHEN 'south' THEN 1 WHEN 'north' THEN -1 ELSE 0 END;

        SELECT v.layout INTO v_layout
          FROM public.world_creation_versions v
          JOIN public.world_creation_publications p
            ON p.world_id = v.world_id
           AND p.definition_version = v.definition_version
         WHERE v.world_id = p_world_id
           AND v.definition_version = p_definition_version
           AND p.manifest_digest = v.manifest_digest
         FOR SHARE OF v, p;
        IF NOT FOUND
           OR jsonb_typeof(v_layout->'regions') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_layout->'region_width_tiles') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_layout->'region_height_tiles') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'transfer World definition is not a valid published layout'
                USING ERRCODE = '55000';
        END IF;
        v_region_width := (v_layout->>'region_width_tiles')::integer;
        v_region_height := (v_layout->>'region_height_tiles')::integer;
        IF v_region_width < 1 OR v_region_height < 1 THEN
            RAISE EXCEPTION 'published Region dimensions are invalid'
                USING ERRCODE = '55000';
        END IF;

        SELECT value INTO v_source_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_source_region_id;
        SELECT value INTO v_destination_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_destination_region_id;
        IF v_source_layout_region IS NULL OR v_destination_layout_region IS NULL THEN
            RAISE EXCEPTION 'source or destination Region is outside the published layout'
                USING ERRCODE = '23514';
        END IF;

        IF floor(v_source_x::numeric / v_region_width) <> (v_source_layout_region->>'x')::integer
           OR floor(v_source_y::numeric / v_region_height) <> (v_source_layout_region->>'y')::integer
           OR floor(v_target_x::numeric / v_region_width) <> (v_destination_layout_region->>'x')::integer
           OR floor(v_target_y::numeric / v_region_height) <> (v_destination_layout_region->>'y')::integer THEN
            RAISE EXCEPTION 'actor direction does not cross from source into the declared destination Region'
                USING ERRCODE = '23514';
        END IF;

        SELECT payload INTO v_terrain_payload
          FROM public.world_creation_region_artifacts
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF NOT FOUND OR jsonb_typeof(v_terrain_payload->'tiles') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'destination Region has no published terrain artifact'
                USING ERRCODE = '55000';
        END IF;
        SELECT value INTO v_terrain_tile
          FROM jsonb_array_elements(v_terrain_payload->'tiles')
         WHERE (value->>'world_x')::integer = v_target_x
           AND (value->>'world_y')::integer = v_target_y;
        IF v_terrain_tile IS NULL OR v_terrain_tile->>'tile_id' IS DISTINCT FROM 'earth' THEN
            RAISE EXCEPTION 'destination tile is not walkable published earth terrain'
                USING ERRCODE = '23514';
        END IF;

        v_blocked := false;
        FOR v_layer IN
            SELECT layer_kind, payload
              FROM public.world_creation_region_layers
             WHERE world_id = p_world_id
               AND definition_version = p_definition_version
               AND region_id = p_destination_region_id
        LOOP
            IF jsonb_typeof(v_layer.payload->'elements') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'published destination layer is malformed'
                    USING ERRCODE = '55000';
            END IF;
            FOR v_element IN
                SELECT value FROM jsonb_array_elements(v_layer.payload->'elements')
            LOOP
                IF jsonb_typeof(v_element->'world_x') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'world_y') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_width') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_height') IS DISTINCT FROM 'number' THEN
                    RAISE EXCEPTION 'published destination element footprint is malformed'
                        USING ERRCODE = '55000';
                END IF;
                v_element_x := (v_element->>'world_x')::integer;
                v_element_y := (v_element->>'world_y')::integer;
                v_element_width := (v_element->>'footprint_width')::integer;
                v_element_height := (v_element->>'footprint_height')::integer;
                IF v_element_width < 1 OR v_element_height < 1 THEN
                    RAISE EXCEPTION 'published destination element footprint is invalid'
                        USING ERRCODE = '55000';
                END IF;
                IF v_target_x < v_element_x OR v_target_y < v_element_y
                   OR v_target_x >= v_element_x + v_element_width
                   OR v_target_y >= v_element_y + v_element_height THEN
                    CONTINUE;
                END IF;

                IF v_layer.layer_kind = 'resource' THEN
                    v_blocked := true;
                ELSE
                    v_collision_grid := v_element #> '{properties,collision_grid}';
                    IF v_collision_grid IS NULL
                       OR jsonb_typeof(v_collision_grid) IS DISTINCT FROM 'array'
                       OR jsonb_array_length(v_collision_grid) <> v_element_height THEN
                        v_blocked := true;
                    ELSE
                        v_local_x := v_target_x - v_element_x;
                        v_local_y := v_target_y - v_element_y;
                        v_collision_row := v_collision_grid->v_local_y;
                        IF jsonb_typeof(v_collision_row) IS DISTINCT FROM 'array'
                           OR jsonb_array_length(v_collision_row) <> v_element_width THEN
                            v_blocked := true;
                        ELSE
                            v_collision_cell := v_collision_row->v_local_x;
                            IF jsonb_typeof(v_collision_cell) IS DISTINCT FROM 'boolean'
                               OR v_collision_cell = 'true'::jsonb THEN
                                v_blocked := true;
                            END IF;
                        END IF;
                    END IF;
                END IF;
                EXIT WHEN v_blocked;
            END LOOP;
            EXIT WHEN v_blocked;
        END LOOP;
        IF v_blocked THEN
            RAISE EXCEPTION 'destination tile is occupied by a published resource or object'
                USING ERRCODE = '23514';
        END IF;

        SELECT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->'position'->>'x' = v_target_x::text
               AND a->'position'->>'y' = v_target_y::text
        ) INTO v_occupied;
        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)

           OR p_command_fingerprint IS NULL OR p_command_fingerprint !~ '^[0-9a-f]{64}
            RAISE EXCEPTION 'invalid actor Region transfer command identity or semantics'
                USING ERRCODE = '22023';
        END IF;

        v_expected_transfer_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_source_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_id, 'UTF8'),
            'sha256'
        ), 'hex');
        IF p_transfer_id IS DISTINCT FROM v_expected_transfer_id THEN
            RAISE EXCEPTION 'transfer_id is not the deterministic command transfer identity'
                USING ERRCODE = '22023';
        END IF;

        v_transfer_fingerprint := encode(digest(convert_to(
            concat_ws(chr(31), p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id, p_direction,
                p_source_expected_state_version::text,
                p_destination_expected_state_version::text,
                p_command_source_id, p_command_id, p_command_fingerprint),
            'UTF8'
        ), 'sha256'), 'hex');

        SELECT * INTO v_transfer
          FROM public.gameplay_actor_region_transfers
         WHERE world_id = p_world_id
           AND (transfer_id = p_transfer_id
                OR (command_source_id = p_command_source_id AND command_id = p_command_id))
         FOR UPDATE;
        v_existing_transfer := FOUND;
        IF v_existing_transfer THEN
            IF v_transfer.transfer_id IS DISTINCT FROM p_transfer_id
               OR v_transfer.player_id IS DISTINCT FROM p_player_id
               OR v_transfer.actor_id IS DISTINCT FROM p_actor_id
               OR v_transfer.source_region_id IS DISTINCT FROM p_source_region_id
               OR v_transfer.destination_region_id IS DISTINCT FROM p_destination_region_id
               OR v_transfer.semantic_fingerprint IS DISTINCT FROM v_transfer_fingerprint
               OR v_transfer.command_source_id IS DISTINCT FROM p_command_source_id
               OR v_transfer.command_id IS DISTINCT FROM p_command_id THEN
                RAISE EXCEPTION 'transfer identity was reused with different semantics'
                    USING ERRCODE = '23505';
            END IF;
            IF v_transfer.status = 'committed' THEN
                RETURN jsonb_build_object(
                    'world_id', p_world_id,
                    'transfer_id', p_transfer_id,
                    'actor_id', p_actor_id,
                    'player_id', p_player_id,
                    'source_region_id', p_source_region_id,
                    'destination_region_id', p_destination_region_id,
                    'source_state_version', v_transfer.source_committed_state_version,
                    'destination_state_version', v_transfer.destination_committed_state_version,
                    'event_ids', jsonb_build_array(
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_source_region_id, 'UTF8'), 'sha256'), 'hex'),
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_destination_region_id, 'UTF8'), 'sha256'), 'hex')
                    ),
                    'replayed', true
                );
            END IF;
            IF v_transfer.status NOT IN ('requested', 'prepared') THEN
                RAISE EXCEPTION 'transfer is terminal and cannot be committed: %', v_transfer.status;
            END IF;
            IF v_transfer.source_expected_state_version <> p_source_expected_state_version
               OR v_transfer.destination_expected_state_version <> p_destination_expected_state_version THEN
                RAISE EXCEPTION 'prepared transfer expected Region versions differ'
                    USING ERRCODE = '40001';
            END IF;
        END IF;

        -- Acquire both Owner fences in stable Region-id order. The helper checks
        -- the exact installed Owner proof, Coordinator proof, signed attestation,
        -- Control Plane revision/grant, and database-time lease.
        IF p_source_region_id < p_destination_region_id THEN
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
        ELSE
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
        END IF;

        SELECT * INTO v_receipt
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_receipt.ownership_unit_id IS DISTINCT FROM p_source_region_id
           OR v_receipt.actor_id IS DISTINCT FROM p_actor_id
           OR v_receipt.command_type IS DISTINCT FROM 'player.move'
           OR v_receipt.payload_version IS DISTINCT FROM p_protocol_version
           OR v_receipt.payload_digest IS DISTINCT FROM p_payload_digest
           OR v_receipt.semantic_fingerprint IS DISTINCT FROM p_command_fingerprint
           OR v_receipt.command_payload->>'player_id' IS DISTINCT FROM p_player_id
           OR v_receipt.command_payload->>'direction' IS DISTINCT FROM p_direction
           OR v_receipt.status IS DISTINCT FROM 'executing' THEN
            RAISE EXCEPTION 'source Region executing command receipt does not match transfer'
                USING ERRCODE = '23514';
        END IF;

        IF NOT v_existing_transfer THEN
            INSERT INTO public.gameplay_actor_region_transfers (
                world_id, transfer_id, player_id, actor_id,
                source_region_id, destination_region_id,
                source_expected_state_version, destination_expected_state_version,
                semantic_fingerprint, command_source_id, command_id,
                status, created_at, prepared_at
            ) VALUES (
                p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id,
                p_source_expected_state_version, p_destination_expected_state_version,
                v_transfer_fingerprint, p_command_source_id, p_command_id,
                'prepared', v_now, v_now
            );
        ELSE
            UPDATE public.gameplay_actor_region_transfers
               SET status = 'prepared', prepared_at = COALESCE(prepared_at, v_now)
             WHERE world_id = p_world_id AND transfer_id = p_transfer_id;
        END IF;

        -- State locks follow the same stable order as fence locks. Ordinary
        -- single-Region commits take only one of these locks and cannot invert it.
        FOR v_lock_row IN
            SELECT * FROM public.gameplay_region_states
             WHERE world_id = p_world_id
               AND ownership_unit_id IN (p_source_region_id, p_destination_region_id)
             ORDER BY ownership_unit_id
             FOR UPDATE
        LOOP
            v_found_states := v_found_states + 1;
            IF v_lock_row.ownership_unit_id = p_source_region_id THEN
                v_source_state := v_lock_row;
            ELSE
                v_destination_state := v_lock_row;
            END IF;
        END LOOP;
        IF v_found_states <> 2 THEN
            RAISE EXCEPTION 'source and destination Region states must both be initialized'
                USING ERRCODE = '55000';
        END IF;
        IF v_source_state.state_version <> p_source_expected_state_version
           OR v_destination_state.state_version <> p_destination_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict during actor transfer'
                USING ERRCODE = '40001';
        END IF;
        IF jsonb_typeof(v_source_state.state->'game.actors') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_destination_state.state->'game.actors') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'both Regions must have an installed game.actors resource'
                USING ERRCODE = '55000';
        END IF;

        SELECT * INTO v_directory
          FROM public.gameplay_player_actor_directory
         WHERE world_id = p_world_id AND player_id = p_player_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_directory.actor_id IS DISTINCT FROM p_actor_id
           OR v_directory.ownership_unit_id IS DISTINCT FROM p_source_region_id THEN
            RAISE EXCEPTION 'actor directory does not identify the source Region'
                USING ERRCODE = '23514';
        END IF;
        v_location_version := v_directory.location_version;

        SELECT value INTO v_source_actor
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
         WHERE value->>'actor_id' = p_actor_id
           AND value->>'player_id' = p_player_id
           AND value->>'kind' = 'player'
           AND value->>'region_id' = p_source_region_id;
        IF v_source_actor IS NULL THEN
            RAISE EXCEPTION 'source Region does not contain the directory player actor'
                USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->>'actor_id' = p_actor_id OR a->>'player_id' = p_player_id
        ) THEN
            RAISE EXCEPTION 'destination Region already contains this player or actor'
                USING ERRCODE = '23505';
        END IF;

        IF jsonb_typeof(v_source_actor->'position') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_source_actor->'position'->'x') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_source_actor->'position'->'y') IS DISTINCT FROM 'number'
           OR (v_source_actor->'position'->>'x') !~ '^-?[0-9]+$'
           OR (v_source_actor->'position'->>'y') !~ '^-?[0-9]+$' THEN
            RAISE EXCEPTION 'source player actor position is malformed'
                USING ERRCODE = '22023';
        END IF;
        v_source_x := (v_source_actor->'position'->>'x')::integer;
        v_source_y := (v_source_actor->'position'->>'y')::integer;
        v_target_x := v_source_x + CASE p_direction WHEN 'east' THEN 1 WHEN 'west' THEN -1 ELSE 0 END;
        v_target_y := v_source_y + CASE p_direction WHEN 'south' THEN 1 WHEN 'north' THEN -1 ELSE 0 END;

        SELECT v.layout INTO v_layout
          FROM public.world_creation_versions v
          JOIN public.world_creation_publications p
            ON p.world_id = v.world_id
           AND p.definition_version = v.definition_version
         WHERE v.world_id = p_world_id
           AND v.definition_version = p_definition_version
           AND p.manifest_digest = v.manifest_digest
         FOR SHARE OF v, p;
        IF NOT FOUND
           OR jsonb_typeof(v_layout->'regions') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_layout->'region_width_tiles') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_layout->'region_height_tiles') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'transfer World definition is not a valid published layout'
                USING ERRCODE = '55000';
        END IF;
        v_region_width := (v_layout->>'region_width_tiles')::integer;
        v_region_height := (v_layout->>'region_height_tiles')::integer;
        IF v_region_width < 1 OR v_region_height < 1 THEN
            RAISE EXCEPTION 'published Region dimensions are invalid'
                USING ERRCODE = '55000';
        END IF;

        SELECT value INTO v_source_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_source_region_id;
        SELECT value INTO v_destination_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_destination_region_id;
        IF v_source_layout_region IS NULL OR v_destination_layout_region IS NULL THEN
            RAISE EXCEPTION 'source or destination Region is outside the published layout'
                USING ERRCODE = '23514';
        END IF;

        IF floor(v_source_x::numeric / v_region_width) <> (v_source_layout_region->>'x')::integer
           OR floor(v_source_y::numeric / v_region_height) <> (v_source_layout_region->>'y')::integer
           OR floor(v_target_x::numeric / v_region_width) <> (v_destination_layout_region->>'x')::integer
           OR floor(v_target_y::numeric / v_region_height) <> (v_destination_layout_region->>'y')::integer THEN
            RAISE EXCEPTION 'actor direction does not cross from source into the declared destination Region'
                USING ERRCODE = '23514';
        END IF;

        SELECT payload INTO v_terrain_payload
          FROM public.world_creation_region_artifacts
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF NOT FOUND OR jsonb_typeof(v_terrain_payload->'tiles') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'destination Region has no published terrain artifact'
                USING ERRCODE = '55000';
        END IF;
        SELECT value INTO v_terrain_tile
          FROM jsonb_array_elements(v_terrain_payload->'tiles')
         WHERE (value->>'world_x')::integer = v_target_x
           AND (value->>'world_y')::integer = v_target_y;
        IF v_terrain_tile IS NULL OR v_terrain_tile->>'tile_id' IS DISTINCT FROM 'earth' THEN
            RAISE EXCEPTION 'destination tile is not walkable published earth terrain'
                USING ERRCODE = '23514';
        END IF;

        v_blocked := false;
        FOR v_layer IN
            SELECT layer_kind, payload
              FROM public.world_creation_region_layers
             WHERE world_id = p_world_id
               AND definition_version = p_definition_version
               AND region_id = p_destination_region_id
        LOOP
            IF jsonb_typeof(v_layer.payload->'elements') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'published destination layer is malformed'
                    USING ERRCODE = '55000';
            END IF;
            FOR v_element IN
                SELECT value FROM jsonb_array_elements(v_layer.payload->'elements')
            LOOP
                IF jsonb_typeof(v_element->'world_x') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'world_y') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_width') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_height') IS DISTINCT FROM 'number' THEN
                    RAISE EXCEPTION 'published destination element footprint is malformed'
                        USING ERRCODE = '55000';
                END IF;
                v_element_x := (v_element->>'world_x')::integer;
                v_element_y := (v_element->>'world_y')::integer;
                v_element_width := (v_element->>'footprint_width')::integer;
                v_element_height := (v_element->>'footprint_height')::integer;
                IF v_element_width < 1 OR v_element_height < 1 THEN
                    RAISE EXCEPTION 'published destination element footprint is invalid'
                        USING ERRCODE = '55000';
                END IF;
                IF v_target_x < v_element_x OR v_target_y < v_element_y
                   OR v_target_x >= v_element_x + v_element_width
                   OR v_target_y >= v_element_y + v_element_height THEN
                    CONTINUE;
                END IF;

                IF v_layer.layer_kind = 'resource' THEN
                    v_blocked := true;
                ELSE
                    v_collision_grid := v_element #> '{properties,collision_grid}';
                    IF v_collision_grid IS NULL
                       OR jsonb_typeof(v_collision_grid) IS DISTINCT FROM 'array'
                       OR jsonb_array_length(v_collision_grid) <> v_element_height THEN
                        v_blocked := true;
                    ELSE
                        v_local_x := v_target_x - v_element_x;
                        v_local_y := v_target_y - v_element_y;
                        v_collision_row := v_collision_grid->v_local_y;
                        IF jsonb_typeof(v_collision_row) IS DISTINCT FROM 'array'
                           OR jsonb_array_length(v_collision_row) <> v_element_width THEN
                            v_blocked := true;
                        ELSE
                            v_collision_cell := v_collision_row->v_local_x;
                            IF jsonb_typeof(v_collision_cell) IS DISTINCT FROM 'boolean'
                               OR v_collision_cell = 'true'::jsonb THEN
                                v_blocked := true;
                            END IF;
                        END IF;
                    END IF;
                END IF;
                EXIT WHEN v_blocked;
            END LOOP;
            EXIT WHEN v_blocked;
        END LOOP;
        IF v_blocked THEN
            RAISE EXCEPTION 'destination tile is occupied by a published resource or object'
                USING ERRCODE = '23514';
        END IF;

        SELECT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->'position'->>'x' = v_target_x::text
               AND a->'position'->>'y' = v_target_y::text
        ) INTO v_occupied;
        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)

           OR p_player_id IS NULL OR p_actor_id IS NULL
           OR p_player_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_actor_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_source_region_id IS NULL OR btrim(p_source_region_id) = ''
           OR p_destination_region_id IS NULL OR btrim(p_destination_region_id) = ''
           OR p_source_region_id = p_destination_region_id
           OR p_source_expected_state_version < 0
           OR p_destination_expected_state_version < 0
           OR p_command_source_id IS DISTINCT FROM 'player:' || p_player_id
           OR p_command_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_protocol_version <> 1
           OR p_payload_digest !~ '^[0-9a-f]{64}$'
           OR p_command_fingerprint !~ '^[0-9a-f]{64}$'
           OR p_direction NOT IN ('north', 'south', 'east', 'west') THEN
            RAISE EXCEPTION 'invalid actor Region transfer command identity or semantics'
                USING ERRCODE = '22023';
        END IF;

        v_expected_transfer_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_source_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_id, 'UTF8'),
            'sha256'
        ), 'hex');
        IF p_transfer_id IS DISTINCT FROM v_expected_transfer_id THEN
            RAISE EXCEPTION 'transfer_id is not the deterministic command transfer identity'
                USING ERRCODE = '22023';
        END IF;

        v_transfer_fingerprint := encode(digest(convert_to(
            concat_ws(chr(31), p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id, p_direction,
                p_source_expected_state_version::text,
                p_destination_expected_state_version::text,
                p_command_source_id, p_command_id, p_command_fingerprint),
            'UTF8'
        ), 'sha256'), 'hex');

        SELECT * INTO v_transfer
          FROM public.gameplay_actor_region_transfers
         WHERE world_id = p_world_id
           AND (transfer_id = p_transfer_id
                OR (command_source_id = p_command_source_id AND command_id = p_command_id))
         FOR UPDATE;
        v_existing_transfer := FOUND;
        IF v_existing_transfer THEN
            IF v_transfer.transfer_id IS DISTINCT FROM p_transfer_id
               OR v_transfer.player_id IS DISTINCT FROM p_player_id
               OR v_transfer.actor_id IS DISTINCT FROM p_actor_id
               OR v_transfer.source_region_id IS DISTINCT FROM p_source_region_id
               OR v_transfer.destination_region_id IS DISTINCT FROM p_destination_region_id
               OR v_transfer.semantic_fingerprint IS DISTINCT FROM v_transfer_fingerprint
               OR v_transfer.command_source_id IS DISTINCT FROM p_command_source_id
               OR v_transfer.command_id IS DISTINCT FROM p_command_id THEN
                RAISE EXCEPTION 'transfer identity was reused with different semantics'
                    USING ERRCODE = '23505';
            END IF;
            IF v_transfer.status = 'committed' THEN
                RETURN jsonb_build_object(
                    'world_id', p_world_id,
                    'transfer_id', p_transfer_id,
                    'actor_id', p_actor_id,
                    'player_id', p_player_id,
                    'source_region_id', p_source_region_id,
                    'destination_region_id', p_destination_region_id,
                    'source_state_version', v_transfer.source_committed_state_version,
                    'destination_state_version', v_transfer.destination_committed_state_version,
                    'event_ids', jsonb_build_array(
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_source_region_id, 'UTF8'), 'sha256'), 'hex'),
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_destination_region_id, 'UTF8'), 'sha256'), 'hex')
                    ),
                    'replayed', true
                );
            END IF;
            IF v_transfer.status NOT IN ('requested', 'prepared') THEN
                RAISE EXCEPTION 'transfer is terminal and cannot be committed: %', v_transfer.status;
            END IF;
            IF v_transfer.source_expected_state_version <> p_source_expected_state_version
               OR v_transfer.destination_expected_state_version <> p_destination_expected_state_version THEN
                RAISE EXCEPTION 'prepared transfer expected Region versions differ'
                    USING ERRCODE = '40001';
            END IF;
        END IF;

        -- Acquire both Owner fences in stable Region-id order. The helper checks
        -- the exact installed Owner proof, Coordinator proof, signed attestation,
        -- Control Plane revision/grant, and database-time lease.
        IF p_source_region_id < p_destination_region_id THEN
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
        ELSE
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
        END IF;

        SELECT * INTO v_receipt
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_receipt.ownership_unit_id IS DISTINCT FROM p_source_region_id
           OR v_receipt.actor_id IS DISTINCT FROM p_actor_id
           OR v_receipt.command_type IS DISTINCT FROM 'player.move'
           OR v_receipt.payload_version IS DISTINCT FROM p_protocol_version
           OR v_receipt.payload_digest IS DISTINCT FROM p_payload_digest
           OR v_receipt.semantic_fingerprint IS DISTINCT FROM p_command_fingerprint
           OR v_receipt.command_payload->>'player_id' IS DISTINCT FROM p_player_id
           OR v_receipt.command_payload->>'direction' IS DISTINCT FROM p_direction
           OR v_receipt.status IS DISTINCT FROM 'executing' THEN
            RAISE EXCEPTION 'source Region executing command receipt does not match transfer'
                USING ERRCODE = '23514';
        END IF;

        IF NOT v_existing_transfer THEN
            INSERT INTO public.gameplay_actor_region_transfers (
                world_id, transfer_id, player_id, actor_id,
                source_region_id, destination_region_id,
                source_expected_state_version, destination_expected_state_version,
                semantic_fingerprint, command_source_id, command_id,
                status, created_at, prepared_at
            ) VALUES (
                p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id,
                p_source_expected_state_version, p_destination_expected_state_version,
                v_transfer_fingerprint, p_command_source_id, p_command_id,
                'prepared', v_now, v_now
            );
        ELSE
            UPDATE public.gameplay_actor_region_transfers
               SET status = 'prepared', prepared_at = COALESCE(prepared_at, v_now)
             WHERE world_id = p_world_id AND transfer_id = p_transfer_id;
        END IF;

        -- State locks follow the same stable order as fence locks. Ordinary
        -- single-Region commits take only one of these locks and cannot invert it.
        FOR v_lock_row IN
            SELECT * FROM public.gameplay_region_states
             WHERE world_id = p_world_id
               AND ownership_unit_id IN (p_source_region_id, p_destination_region_id)
             ORDER BY ownership_unit_id
             FOR UPDATE
        LOOP
            v_found_states := v_found_states + 1;
            IF v_lock_row.ownership_unit_id = p_source_region_id THEN
                v_source_state := v_lock_row;
            ELSE
                v_destination_state := v_lock_row;
            END IF;
        END LOOP;
        IF v_found_states <> 2 THEN
            RAISE EXCEPTION 'source and destination Region states must both be initialized'
                USING ERRCODE = '55000';
        END IF;
        IF v_source_state.state_version <> p_source_expected_state_version
           OR v_destination_state.state_version <> p_destination_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict during actor transfer'
                USING ERRCODE = '40001';
        END IF;
        IF jsonb_typeof(v_source_state.state->'game.actors') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_destination_state.state->'game.actors') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'both Regions must have an installed game.actors resource'
                USING ERRCODE = '55000';
        END IF;

        SELECT * INTO v_directory
          FROM public.gameplay_player_actor_directory
         WHERE world_id = p_world_id AND player_id = p_player_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_directory.actor_id IS DISTINCT FROM p_actor_id
           OR v_directory.ownership_unit_id IS DISTINCT FROM p_source_region_id THEN
            RAISE EXCEPTION 'actor directory does not identify the source Region'
                USING ERRCODE = '23514';
        END IF;
        v_location_version := v_directory.location_version;

        SELECT value INTO v_source_actor
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
         WHERE value->>'actor_id' = p_actor_id
           AND value->>'player_id' = p_player_id
           AND value->>'kind' = 'player'
           AND value->>'region_id' = p_source_region_id;
        IF v_source_actor IS NULL THEN
            RAISE EXCEPTION 'source Region does not contain the directory player actor'
                USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->>'actor_id' = p_actor_id OR a->>'player_id' = p_player_id
        ) THEN
            RAISE EXCEPTION 'destination Region already contains this player or actor'
                USING ERRCODE = '23505';
        END IF;

        IF jsonb_typeof(v_source_actor->'position') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_source_actor->'position'->'x') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_source_actor->'position'->'y') IS DISTINCT FROM 'number'
           OR (v_source_actor->'position'->>'x') !~ '^-?[0-9]+$'
           OR (v_source_actor->'position'->>'y') !~ '^-?[0-9]+$' THEN
            RAISE EXCEPTION 'source player actor position is malformed'
                USING ERRCODE = '22023';
        END IF;
        v_source_x := (v_source_actor->'position'->>'x')::integer;
        v_source_y := (v_source_actor->'position'->>'y')::integer;
        v_target_x := v_source_x + CASE p_direction WHEN 'east' THEN 1 WHEN 'west' THEN -1 ELSE 0 END;
        v_target_y := v_source_y + CASE p_direction WHEN 'south' THEN 1 WHEN 'north' THEN -1 ELSE 0 END;

        SELECT v.layout INTO v_layout
          FROM public.world_creation_versions v
          JOIN public.world_creation_publications p
            ON p.world_id = v.world_id
           AND p.definition_version = v.definition_version
         WHERE v.world_id = p_world_id
           AND v.definition_version = p_definition_version
           AND p.manifest_digest = v.manifest_digest
         FOR SHARE OF v, p;
        IF NOT FOUND
           OR jsonb_typeof(v_layout->'regions') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_layout->'region_width_tiles') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_layout->'region_height_tiles') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'transfer World definition is not a valid published layout'
                USING ERRCODE = '55000';
        END IF;
        v_region_width := (v_layout->>'region_width_tiles')::integer;
        v_region_height := (v_layout->>'region_height_tiles')::integer;
        IF v_region_width < 1 OR v_region_height < 1 THEN
            RAISE EXCEPTION 'published Region dimensions are invalid'
                USING ERRCODE = '55000';
        END IF;

        SELECT value INTO v_source_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_source_region_id;
        SELECT value INTO v_destination_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_destination_region_id;
        IF v_source_layout_region IS NULL OR v_destination_layout_region IS NULL THEN
            RAISE EXCEPTION 'source or destination Region is outside the published layout'
                USING ERRCODE = '23514';
        END IF;

        IF floor(v_source_x::numeric / v_region_width) <> (v_source_layout_region->>'x')::integer
           OR floor(v_source_y::numeric / v_region_height) <> (v_source_layout_region->>'y')::integer
           OR floor(v_target_x::numeric / v_region_width) <> (v_destination_layout_region->>'x')::integer
           OR floor(v_target_y::numeric / v_region_height) <> (v_destination_layout_region->>'y')::integer THEN
            RAISE EXCEPTION 'actor direction does not cross from source into the declared destination Region'
                USING ERRCODE = '23514';
        END IF;

        SELECT payload INTO v_terrain_payload
          FROM public.world_creation_region_artifacts
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF NOT FOUND OR jsonb_typeof(v_terrain_payload->'tiles') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'destination Region has no published terrain artifact'
                USING ERRCODE = '55000';
        END IF;
        SELECT value INTO v_terrain_tile
          FROM jsonb_array_elements(v_terrain_payload->'tiles')
         WHERE (value->>'world_x')::integer = v_target_x
           AND (value->>'world_y')::integer = v_target_y;
        IF v_terrain_tile IS NULL OR v_terrain_tile->>'tile_id' IS DISTINCT FROM 'earth' THEN
            RAISE EXCEPTION 'destination tile is not walkable published earth terrain'
                USING ERRCODE = '23514';
        END IF;

        v_blocked := false;
        FOR v_layer IN
            SELECT layer_kind, payload
              FROM public.world_creation_region_layers
             WHERE world_id = p_world_id
               AND definition_version = p_definition_version
               AND region_id = p_destination_region_id
        LOOP
            IF jsonb_typeof(v_layer.payload->'elements') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'published destination layer is malformed'
                    USING ERRCODE = '55000';
            END IF;
            FOR v_element IN
                SELECT value FROM jsonb_array_elements(v_layer.payload->'elements')
            LOOP
                IF jsonb_typeof(v_element->'world_x') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'world_y') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_width') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_height') IS DISTINCT FROM 'number' THEN
                    RAISE EXCEPTION 'published destination element footprint is malformed'
                        USING ERRCODE = '55000';
                END IF;
                v_element_x := (v_element->>'world_x')::integer;
                v_element_y := (v_element->>'world_y')::integer;
                v_element_width := (v_element->>'footprint_width')::integer;
                v_element_height := (v_element->>'footprint_height')::integer;
                IF v_element_width < 1 OR v_element_height < 1 THEN
                    RAISE EXCEPTION 'published destination element footprint is invalid'
                        USING ERRCODE = '55000';
                END IF;
                IF v_target_x < v_element_x OR v_target_y < v_element_y
                   OR v_target_x >= v_element_x + v_element_width
                   OR v_target_y >= v_element_y + v_element_height THEN
                    CONTINUE;
                END IF;

                IF v_layer.layer_kind = 'resource' THEN
                    v_blocked := true;
                ELSE
                    v_collision_grid := v_element #> '{properties,collision_grid}';
                    IF v_collision_grid IS NULL
                       OR jsonb_typeof(v_collision_grid) IS DISTINCT FROM 'array'
                       OR jsonb_array_length(v_collision_grid) <> v_element_height THEN
                        v_blocked := true;
                    ELSE
                        v_local_x := v_target_x - v_element_x;
                        v_local_y := v_target_y - v_element_y;
                        v_collision_row := v_collision_grid->v_local_y;
                        IF jsonb_typeof(v_collision_row) IS DISTINCT FROM 'array'
                           OR jsonb_array_length(v_collision_row) <> v_element_width THEN
                            v_blocked := true;
                        ELSE
                            v_collision_cell := v_collision_row->v_local_x;
                            IF jsonb_typeof(v_collision_cell) IS DISTINCT FROM 'boolean'
                               OR v_collision_cell = 'true'::jsonb THEN
                                v_blocked := true;
                            END IF;
                        END IF;
                    END IF;
                END IF;
                EXIT WHEN v_blocked;
            END LOOP;
            EXIT WHEN v_blocked;
        END LOOP;
        IF v_blocked THEN
            RAISE EXCEPTION 'destination tile is occupied by a published resource or object'
                USING ERRCODE = '23514';
        END IF;

        SELECT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->'position'->>'x' = v_target_x::text
               AND a->'position'->>'y' = v_target_y::text
        ) INTO v_occupied;
        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)

           OR p_direction IS NULL OR p_direction NOT IN ('north', 'south', 'east', 'west') THEN
            RAISE EXCEPTION 'invalid actor Region transfer command identity or semantics'
                USING ERRCODE = '22023';
        END IF;

        v_expected_transfer_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_source_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_id, 'UTF8'),
            'sha256'
        ), 'hex');
        IF p_transfer_id IS DISTINCT FROM v_expected_transfer_id THEN
            RAISE EXCEPTION 'transfer_id is not the deterministic command transfer identity'
                USING ERRCODE = '22023';
        END IF;

        v_transfer_fingerprint := encode(digest(convert_to(
            concat_ws(chr(31), p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id, p_direction,
                p_source_expected_state_version::text,
                p_destination_expected_state_version::text,
                p_command_source_id, p_command_id, p_command_fingerprint),
            'UTF8'
        ), 'sha256'), 'hex');

        SELECT * INTO v_transfer
          FROM public.gameplay_actor_region_transfers
         WHERE world_id = p_world_id
           AND (transfer_id = p_transfer_id
                OR (command_source_id = p_command_source_id AND command_id = p_command_id))
         FOR UPDATE;
        v_existing_transfer := FOUND;
        IF v_existing_transfer THEN
            IF v_transfer.transfer_id IS DISTINCT FROM p_transfer_id
               OR v_transfer.player_id IS DISTINCT FROM p_player_id
               OR v_transfer.actor_id IS DISTINCT FROM p_actor_id
               OR v_transfer.source_region_id IS DISTINCT FROM p_source_region_id
               OR v_transfer.destination_region_id IS DISTINCT FROM p_destination_region_id
               OR v_transfer.semantic_fingerprint IS DISTINCT FROM v_transfer_fingerprint
               OR v_transfer.command_source_id IS DISTINCT FROM p_command_source_id
               OR v_transfer.command_id IS DISTINCT FROM p_command_id THEN
                RAISE EXCEPTION 'transfer identity was reused with different semantics'
                    USING ERRCODE = '23505';
            END IF;
            IF v_transfer.status = 'committed' THEN
                RETURN jsonb_build_object(
                    'world_id', p_world_id,
                    'transfer_id', p_transfer_id,
                    'actor_id', p_actor_id,
                    'player_id', p_player_id,
                    'source_region_id', p_source_region_id,
                    'destination_region_id', p_destination_region_id,
                    'source_state_version', v_transfer.source_committed_state_version,
                    'destination_state_version', v_transfer.destination_committed_state_version,
                    'event_ids', jsonb_build_array(
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_source_region_id, 'UTF8'), 'sha256'), 'hex'),
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_destination_region_id, 'UTF8'), 'sha256'), 'hex')
                    ),
                    'replayed', true
                );
            END IF;
            IF v_transfer.status NOT IN ('requested', 'prepared') THEN
                RAISE EXCEPTION 'transfer is terminal and cannot be committed: %', v_transfer.status;
            END IF;
            IF v_transfer.source_expected_state_version <> p_source_expected_state_version
               OR v_transfer.destination_expected_state_version <> p_destination_expected_state_version THEN
                RAISE EXCEPTION 'prepared transfer expected Region versions differ'
                    USING ERRCODE = '40001';
            END IF;
        END IF;

        -- Acquire both Owner fences in stable Region-id order. The helper checks
        -- the exact installed Owner proof, Coordinator proof, signed attestation,
        -- Control Plane revision/grant, and database-time lease.
        IF p_source_region_id < p_destination_region_id THEN
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
        ELSE
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
        END IF;

        SELECT * INTO v_receipt
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_receipt.ownership_unit_id IS DISTINCT FROM p_source_region_id
           OR v_receipt.actor_id IS DISTINCT FROM p_actor_id
           OR v_receipt.command_type IS DISTINCT FROM 'player.move'
           OR v_receipt.payload_version IS DISTINCT FROM p_protocol_version
           OR v_receipt.payload_digest IS DISTINCT FROM p_payload_digest
           OR v_receipt.semantic_fingerprint IS DISTINCT FROM p_command_fingerprint
           OR v_receipt.command_payload->>'player_id' IS DISTINCT FROM p_player_id
           OR v_receipt.command_payload->>'direction' IS DISTINCT FROM p_direction
           OR v_receipt.status IS DISTINCT FROM 'executing' THEN
            RAISE EXCEPTION 'source Region executing command receipt does not match transfer'
                USING ERRCODE = '23514';
        END IF;

        IF NOT v_existing_transfer THEN
            INSERT INTO public.gameplay_actor_region_transfers (
                world_id, transfer_id, player_id, actor_id,
                source_region_id, destination_region_id,
                source_expected_state_version, destination_expected_state_version,
                semantic_fingerprint, command_source_id, command_id,
                status, created_at, prepared_at
            ) VALUES (
                p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id,
                p_source_expected_state_version, p_destination_expected_state_version,
                v_transfer_fingerprint, p_command_source_id, p_command_id,
                'prepared', v_now, v_now
            );
        ELSE
            UPDATE public.gameplay_actor_region_transfers
               SET status = 'prepared', prepared_at = COALESCE(prepared_at, v_now)
             WHERE world_id = p_world_id AND transfer_id = p_transfer_id;
        END IF;

        -- State locks follow the same stable order as fence locks. Ordinary
        -- single-Region commits take only one of these locks and cannot invert it.
        FOR v_lock_row IN
            SELECT * FROM public.gameplay_region_states
             WHERE world_id = p_world_id
               AND ownership_unit_id IN (p_source_region_id, p_destination_region_id)
             ORDER BY ownership_unit_id
             FOR UPDATE
        LOOP
            v_found_states := v_found_states + 1;
            IF v_lock_row.ownership_unit_id = p_source_region_id THEN
                v_source_state := v_lock_row;
            ELSE
                v_destination_state := v_lock_row;
            END IF;
        END LOOP;
        IF v_found_states <> 2 THEN
            RAISE EXCEPTION 'source and destination Region states must both be initialized'
                USING ERRCODE = '55000';
        END IF;
        IF v_source_state.state_version <> p_source_expected_state_version
           OR v_destination_state.state_version <> p_destination_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict during actor transfer'
                USING ERRCODE = '40001';
        END IF;
        IF jsonb_typeof(v_source_state.state->'game.actors') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_destination_state.state->'game.actors') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'both Regions must have an installed game.actors resource'
                USING ERRCODE = '55000';
        END IF;

        SELECT * INTO v_directory
          FROM public.gameplay_player_actor_directory
         WHERE world_id = p_world_id AND player_id = p_player_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_directory.actor_id IS DISTINCT FROM p_actor_id
           OR v_directory.ownership_unit_id IS DISTINCT FROM p_source_region_id THEN
            RAISE EXCEPTION 'actor directory does not identify the source Region'
                USING ERRCODE = '23514';
        END IF;
        v_location_version := v_directory.location_version;

        SELECT value INTO v_source_actor
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
         WHERE value->>'actor_id' = p_actor_id
           AND value->>'player_id' = p_player_id
           AND value->>'kind' = 'player'
           AND value->>'region_id' = p_source_region_id;
        IF v_source_actor IS NULL THEN
            RAISE EXCEPTION 'source Region does not contain the directory player actor'
                USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->>'actor_id' = p_actor_id OR a->>'player_id' = p_player_id
        ) THEN
            RAISE EXCEPTION 'destination Region already contains this player or actor'
                USING ERRCODE = '23505';
        END IF;

        IF jsonb_typeof(v_source_actor->'position') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_source_actor->'position'->'x') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_source_actor->'position'->'y') IS DISTINCT FROM 'number'
           OR (v_source_actor->'position'->>'x') !~ '^-?[0-9]+$'
           OR (v_source_actor->'position'->>'y') !~ '^-?[0-9]+$' THEN
            RAISE EXCEPTION 'source player actor position is malformed'
                USING ERRCODE = '22023';
        END IF;
        v_source_x := (v_source_actor->'position'->>'x')::integer;
        v_source_y := (v_source_actor->'position'->>'y')::integer;
        v_target_x := v_source_x + CASE p_direction WHEN 'east' THEN 1 WHEN 'west' THEN -1 ELSE 0 END;
        v_target_y := v_source_y + CASE p_direction WHEN 'south' THEN 1 WHEN 'north' THEN -1 ELSE 0 END;

        SELECT v.layout INTO v_layout
          FROM public.world_creation_versions v
          JOIN public.world_creation_publications p
            ON p.world_id = v.world_id
           AND p.definition_version = v.definition_version
         WHERE v.world_id = p_world_id
           AND v.definition_version = p_definition_version
           AND p.manifest_digest = v.manifest_digest
         FOR SHARE OF v, p;
        IF NOT FOUND
           OR jsonb_typeof(v_layout->'regions') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_layout->'region_width_tiles') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_layout->'region_height_tiles') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'transfer World definition is not a valid published layout'
                USING ERRCODE = '55000';
        END IF;
        v_region_width := (v_layout->>'region_width_tiles')::integer;
        v_region_height := (v_layout->>'region_height_tiles')::integer;
        IF v_region_width < 1 OR v_region_height < 1 THEN
            RAISE EXCEPTION 'published Region dimensions are invalid'
                USING ERRCODE = '55000';
        END IF;

        SELECT value INTO v_source_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_source_region_id;
        SELECT value INTO v_destination_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_destination_region_id;
        IF v_source_layout_region IS NULL OR v_destination_layout_region IS NULL THEN
            RAISE EXCEPTION 'source or destination Region is outside the published layout'
                USING ERRCODE = '23514';
        END IF;

        IF floor(v_source_x::numeric / v_region_width) <> (v_source_layout_region->>'x')::integer
           OR floor(v_source_y::numeric / v_region_height) <> (v_source_layout_region->>'y')::integer
           OR floor(v_target_x::numeric / v_region_width) <> (v_destination_layout_region->>'x')::integer
           OR floor(v_target_y::numeric / v_region_height) <> (v_destination_layout_region->>'y')::integer THEN
            RAISE EXCEPTION 'actor direction does not cross from source into the declared destination Region'
                USING ERRCODE = '23514';
        END IF;

        SELECT payload INTO v_terrain_payload
          FROM public.world_creation_region_artifacts
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF NOT FOUND OR jsonb_typeof(v_terrain_payload->'tiles') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'destination Region has no published terrain artifact'
                USING ERRCODE = '55000';
        END IF;
        SELECT value INTO v_terrain_tile
          FROM jsonb_array_elements(v_terrain_payload->'tiles')
         WHERE (value->>'world_x')::integer = v_target_x
           AND (value->>'world_y')::integer = v_target_y;
        IF v_terrain_tile IS NULL OR v_terrain_tile->>'tile_id' IS DISTINCT FROM 'earth' THEN
            RAISE EXCEPTION 'destination tile is not walkable published earth terrain'
                USING ERRCODE = '23514';
        END IF;

        v_blocked := false;
        FOR v_layer IN
            SELECT layer_kind, payload
              FROM public.world_creation_region_layers
             WHERE world_id = p_world_id
               AND definition_version = p_definition_version
               AND region_id = p_destination_region_id
        LOOP
            IF jsonb_typeof(v_layer.payload->'elements') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'published destination layer is malformed'
                    USING ERRCODE = '55000';
            END IF;
            FOR v_element IN
                SELECT value FROM jsonb_array_elements(v_layer.payload->'elements')
            LOOP
                IF jsonb_typeof(v_element->'world_x') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'world_y') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_width') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_height') IS DISTINCT FROM 'number' THEN
                    RAISE EXCEPTION 'published destination element footprint is malformed'
                        USING ERRCODE = '55000';
                END IF;
                v_element_x := (v_element->>'world_x')::integer;
                v_element_y := (v_element->>'world_y')::integer;
                v_element_width := (v_element->>'footprint_width')::integer;
                v_element_height := (v_element->>'footprint_height')::integer;
                IF v_element_width < 1 OR v_element_height < 1 THEN
                    RAISE EXCEPTION 'published destination element footprint is invalid'
                        USING ERRCODE = '55000';
                END IF;
                IF v_target_x < v_element_x OR v_target_y < v_element_y
                   OR v_target_x >= v_element_x + v_element_width
                   OR v_target_y >= v_element_y + v_element_height THEN
                    CONTINUE;
                END IF;

                IF v_layer.layer_kind = 'resource' THEN
                    v_blocked := true;
                ELSE
                    v_collision_grid := v_element #> '{properties,collision_grid}';
                    IF v_collision_grid IS NULL
                       OR jsonb_typeof(v_collision_grid) IS DISTINCT FROM 'array'
                       OR jsonb_array_length(v_collision_grid) <> v_element_height THEN
                        v_blocked := true;
                    ELSE
                        v_local_x := v_target_x - v_element_x;
                        v_local_y := v_target_y - v_element_y;
                        v_collision_row := v_collision_grid->v_local_y;
                        IF jsonb_typeof(v_collision_row) IS DISTINCT FROM 'array'
                           OR jsonb_array_length(v_collision_row) <> v_element_width THEN
                            v_blocked := true;
                        ELSE
                            v_collision_cell := v_collision_row->v_local_x;
                            IF jsonb_typeof(v_collision_cell) IS DISTINCT FROM 'boolean'
                               OR v_collision_cell = 'true'::jsonb THEN
                                v_blocked := true;
                            END IF;
                        END IF;
                    END IF;
                END IF;
                EXIT WHEN v_blocked;
            END LOOP;
            EXIT WHEN v_blocked;
        END LOOP;
        IF v_blocked THEN
            RAISE EXCEPTION 'destination tile is occupied by a published resource or object'
                USING ERRCODE = '23514';
        END IF;

        SELECT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->'position'->>'x' = v_target_x::text
               AND a->'position'->>'y' = v_target_y::text
        ) INTO v_occupied;
        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)

           OR p_player_id IS NULL OR p_actor_id IS NULL
           OR p_player_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_actor_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_source_region_id IS NULL OR btrim(p_source_region_id) = ''
           OR p_destination_region_id IS NULL OR btrim(p_destination_region_id) = ''
           OR p_source_region_id = p_destination_region_id
           OR p_source_expected_state_version < 0
           OR p_destination_expected_state_version < 0
           OR p_command_source_id IS DISTINCT FROM 'player:' || p_player_id
           OR p_command_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_protocol_version <> 1
           OR p_payload_digest !~ '^[0-9a-f]{64}$'
           OR p_command_fingerprint !~ '^[0-9a-f]{64}$'
           OR p_direction NOT IN ('north', 'south', 'east', 'west') THEN
            RAISE EXCEPTION 'invalid actor Region transfer command identity or semantics'
                USING ERRCODE = '22023';
        END IF;

        v_expected_transfer_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_source_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_id, 'UTF8'),
            'sha256'
        ), 'hex');
        IF p_transfer_id IS DISTINCT FROM v_expected_transfer_id THEN
            RAISE EXCEPTION 'transfer_id is not the deterministic command transfer identity'
                USING ERRCODE = '22023';
        END IF;

        v_transfer_fingerprint := encode(digest(convert_to(
            concat_ws(chr(31), p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id, p_direction,
                p_source_expected_state_version::text,
                p_destination_expected_state_version::text,
                p_command_source_id, p_command_id, p_command_fingerprint),
            'UTF8'
        ), 'sha256'), 'hex');

        SELECT * INTO v_transfer
          FROM public.gameplay_actor_region_transfers
         WHERE world_id = p_world_id
           AND (transfer_id = p_transfer_id
                OR (command_source_id = p_command_source_id AND command_id = p_command_id))
         FOR UPDATE;
        v_existing_transfer := FOUND;
        IF v_existing_transfer THEN
            IF v_transfer.transfer_id IS DISTINCT FROM p_transfer_id
               OR v_transfer.player_id IS DISTINCT FROM p_player_id
               OR v_transfer.actor_id IS DISTINCT FROM p_actor_id
               OR v_transfer.source_region_id IS DISTINCT FROM p_source_region_id
               OR v_transfer.destination_region_id IS DISTINCT FROM p_destination_region_id
               OR v_transfer.semantic_fingerprint IS DISTINCT FROM v_transfer_fingerprint
               OR v_transfer.command_source_id IS DISTINCT FROM p_command_source_id
               OR v_transfer.command_id IS DISTINCT FROM p_command_id THEN
                RAISE EXCEPTION 'transfer identity was reused with different semantics'
                    USING ERRCODE = '23505';
            END IF;
            IF v_transfer.status = 'committed' THEN
                RETURN jsonb_build_object(
                    'world_id', p_world_id,
                    'transfer_id', p_transfer_id,
                    'actor_id', p_actor_id,
                    'player_id', p_player_id,
                    'source_region_id', p_source_region_id,
                    'destination_region_id', p_destination_region_id,
                    'source_state_version', v_transfer.source_committed_state_version,
                    'destination_state_version', v_transfer.destination_committed_state_version,
                    'event_ids', jsonb_build_array(
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_source_region_id, 'UTF8'), 'sha256'), 'hex'),
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_destination_region_id, 'UTF8'), 'sha256'), 'hex')
                    ),
                    'replayed', true
                );
            END IF;
            IF v_transfer.status NOT IN ('requested', 'prepared') THEN
                RAISE EXCEPTION 'transfer is terminal and cannot be committed: %', v_transfer.status;
            END IF;
            IF v_transfer.source_expected_state_version <> p_source_expected_state_version
               OR v_transfer.destination_expected_state_version <> p_destination_expected_state_version THEN
                RAISE EXCEPTION 'prepared transfer expected Region versions differ'
                    USING ERRCODE = '40001';
            END IF;
        END IF;

        -- Acquire both Owner fences in stable Region-id order. The helper checks
        -- the exact installed Owner proof, Coordinator proof, signed attestation,
        -- Control Plane revision/grant, and database-time lease.
        IF p_source_region_id < p_destination_region_id THEN
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
        ELSE
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
        END IF;

        SELECT * INTO v_receipt
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_receipt.ownership_unit_id IS DISTINCT FROM p_source_region_id
           OR v_receipt.actor_id IS DISTINCT FROM p_actor_id
           OR v_receipt.command_type IS DISTINCT FROM 'player.move'
           OR v_receipt.payload_version IS DISTINCT FROM p_protocol_version
           OR v_receipt.payload_digest IS DISTINCT FROM p_payload_digest
           OR v_receipt.semantic_fingerprint IS DISTINCT FROM p_command_fingerprint
           OR v_receipt.command_payload->>'player_id' IS DISTINCT FROM p_player_id
           OR v_receipt.command_payload->>'direction' IS DISTINCT FROM p_direction
           OR v_receipt.status IS DISTINCT FROM 'executing' THEN
            RAISE EXCEPTION 'source Region executing command receipt does not match transfer'
                USING ERRCODE = '23514';
        END IF;

        IF NOT v_existing_transfer THEN
            INSERT INTO public.gameplay_actor_region_transfers (
                world_id, transfer_id, player_id, actor_id,
                source_region_id, destination_region_id,
                source_expected_state_version, destination_expected_state_version,
                semantic_fingerprint, command_source_id, command_id,
                status, created_at, prepared_at
            ) VALUES (
                p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id,
                p_source_expected_state_version, p_destination_expected_state_version,
                v_transfer_fingerprint, p_command_source_id, p_command_id,
                'prepared', v_now, v_now
            );
        ELSE
            UPDATE public.gameplay_actor_region_transfers
               SET status = 'prepared', prepared_at = COALESCE(prepared_at, v_now)
             WHERE world_id = p_world_id AND transfer_id = p_transfer_id;
        END IF;

        -- State locks follow the same stable order as fence locks. Ordinary
        -- single-Region commits take only one of these locks and cannot invert it.
        FOR v_lock_row IN
            SELECT * FROM public.gameplay_region_states
             WHERE world_id = p_world_id
               AND ownership_unit_id IN (p_source_region_id, p_destination_region_id)
             ORDER BY ownership_unit_id
             FOR UPDATE
        LOOP
            v_found_states := v_found_states + 1;
            IF v_lock_row.ownership_unit_id = p_source_region_id THEN
                v_source_state := v_lock_row;
            ELSE
                v_destination_state := v_lock_row;
            END IF;
        END LOOP;
        IF v_found_states <> 2 THEN
            RAISE EXCEPTION 'source and destination Region states must both be initialized'
                USING ERRCODE = '55000';
        END IF;
        IF v_source_state.state_version <> p_source_expected_state_version
           OR v_destination_state.state_version <> p_destination_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict during actor transfer'
                USING ERRCODE = '40001';
        END IF;
        IF jsonb_typeof(v_source_state.state->'game.actors') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_destination_state.state->'game.actors') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'both Regions must have an installed game.actors resource'
                USING ERRCODE = '55000';
        END IF;

        SELECT * INTO v_directory
          FROM public.gameplay_player_actor_directory
         WHERE world_id = p_world_id AND player_id = p_player_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_directory.actor_id IS DISTINCT FROM p_actor_id
           OR v_directory.ownership_unit_id IS DISTINCT FROM p_source_region_id THEN
            RAISE EXCEPTION 'actor directory does not identify the source Region'
                USING ERRCODE = '23514';
        END IF;
        v_location_version := v_directory.location_version;

        SELECT value INTO v_source_actor
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
         WHERE value->>'actor_id' = p_actor_id
           AND value->>'player_id' = p_player_id
           AND value->>'kind' = 'player'
           AND value->>'region_id' = p_source_region_id;
        IF v_source_actor IS NULL THEN
            RAISE EXCEPTION 'source Region does not contain the directory player actor'
                USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->>'actor_id' = p_actor_id OR a->>'player_id' = p_player_id
        ) THEN
            RAISE EXCEPTION 'destination Region already contains this player or actor'
                USING ERRCODE = '23505';
        END IF;

        IF jsonb_typeof(v_source_actor->'position') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_source_actor->'position'->'x') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_source_actor->'position'->'y') IS DISTINCT FROM 'number'
           OR (v_source_actor->'position'->>'x') !~ '^-?[0-9]+$'
           OR (v_source_actor->'position'->>'y') !~ '^-?[0-9]+$' THEN
            RAISE EXCEPTION 'source player actor position is malformed'
                USING ERRCODE = '22023';
        END IF;
        v_source_x := (v_source_actor->'position'->>'x')::integer;
        v_source_y := (v_source_actor->'position'->>'y')::integer;
        v_target_x := v_source_x + CASE p_direction WHEN 'east' THEN 1 WHEN 'west' THEN -1 ELSE 0 END;
        v_target_y := v_source_y + CASE p_direction WHEN 'south' THEN 1 WHEN 'north' THEN -1 ELSE 0 END;

        SELECT v.layout INTO v_layout
          FROM public.world_creation_versions v
          JOIN public.world_creation_publications p
            ON p.world_id = v.world_id
           AND p.definition_version = v.definition_version
         WHERE v.world_id = p_world_id
           AND v.definition_version = p_definition_version
           AND p.manifest_digest = v.manifest_digest
         FOR SHARE OF v, p;
        IF NOT FOUND
           OR jsonb_typeof(v_layout->'regions') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_layout->'region_width_tiles') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_layout->'region_height_tiles') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'transfer World definition is not a valid published layout'
                USING ERRCODE = '55000';
        END IF;
        v_region_width := (v_layout->>'region_width_tiles')::integer;
        v_region_height := (v_layout->>'region_height_tiles')::integer;
        IF v_region_width < 1 OR v_region_height < 1 THEN
            RAISE EXCEPTION 'published Region dimensions are invalid'
                USING ERRCODE = '55000';
        END IF;

        SELECT value INTO v_source_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_source_region_id;
        SELECT value INTO v_destination_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_destination_region_id;
        IF v_source_layout_region IS NULL OR v_destination_layout_region IS NULL THEN
            RAISE EXCEPTION 'source or destination Region is outside the published layout'
                USING ERRCODE = '23514';
        END IF;

        IF floor(v_source_x::numeric / v_region_width) <> (v_source_layout_region->>'x')::integer
           OR floor(v_source_y::numeric / v_region_height) <> (v_source_layout_region->>'y')::integer
           OR floor(v_target_x::numeric / v_region_width) <> (v_destination_layout_region->>'x')::integer
           OR floor(v_target_y::numeric / v_region_height) <> (v_destination_layout_region->>'y')::integer THEN
            RAISE EXCEPTION 'actor direction does not cross from source into the declared destination Region'
                USING ERRCODE = '23514';
        END IF;

        SELECT payload INTO v_terrain_payload
          FROM public.world_creation_region_artifacts
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF NOT FOUND OR jsonb_typeof(v_terrain_payload->'tiles') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'destination Region has no published terrain artifact'
                USING ERRCODE = '55000';
        END IF;
        SELECT value INTO v_terrain_tile
          FROM jsonb_array_elements(v_terrain_payload->'tiles')
         WHERE (value->>'world_x')::integer = v_target_x
           AND (value->>'world_y')::integer = v_target_y;
        IF v_terrain_tile IS NULL OR v_terrain_tile->>'tile_id' IS DISTINCT FROM 'earth' THEN
            RAISE EXCEPTION 'destination tile is not walkable published earth terrain'
                USING ERRCODE = '23514';
        END IF;

        v_blocked := false;
        FOR v_layer IN
            SELECT layer_kind, payload
              FROM public.world_creation_region_layers
             WHERE world_id = p_world_id
               AND definition_version = p_definition_version
               AND region_id = p_destination_region_id
        LOOP
            IF jsonb_typeof(v_layer.payload->'elements') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'published destination layer is malformed'
                    USING ERRCODE = '55000';
            END IF;
            FOR v_element IN
                SELECT value FROM jsonb_array_elements(v_layer.payload->'elements')
            LOOP
                IF jsonb_typeof(v_element->'world_x') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'world_y') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_width') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_height') IS DISTINCT FROM 'number' THEN
                    RAISE EXCEPTION 'published destination element footprint is malformed'
                        USING ERRCODE = '55000';
                END IF;
                v_element_x := (v_element->>'world_x')::integer;
                v_element_y := (v_element->>'world_y')::integer;
                v_element_width := (v_element->>'footprint_width')::integer;
                v_element_height := (v_element->>'footprint_height')::integer;
                IF v_element_width < 1 OR v_element_height < 1 THEN
                    RAISE EXCEPTION 'published destination element footprint is invalid'
                        USING ERRCODE = '55000';
                END IF;
                IF v_target_x < v_element_x OR v_target_y < v_element_y
                   OR v_target_x >= v_element_x + v_element_width
                   OR v_target_y >= v_element_y + v_element_height THEN
                    CONTINUE;
                END IF;

                IF v_layer.layer_kind = 'resource' THEN
                    v_blocked := true;
                ELSE
                    v_collision_grid := v_element #> '{properties,collision_grid}';
                    IF v_collision_grid IS NULL
                       OR jsonb_typeof(v_collision_grid) IS DISTINCT FROM 'array'
                       OR jsonb_array_length(v_collision_grid) <> v_element_height THEN
                        v_blocked := true;
                    ELSE
                        v_local_x := v_target_x - v_element_x;
                        v_local_y := v_target_y - v_element_y;
                        v_collision_row := v_collision_grid->v_local_y;
                        IF jsonb_typeof(v_collision_row) IS DISTINCT FROM 'array'
                           OR jsonb_array_length(v_collision_row) <> v_element_width THEN
                            v_blocked := true;
                        ELSE
                            v_collision_cell := v_collision_row->v_local_x;
                            IF jsonb_typeof(v_collision_cell) IS DISTINCT FROM 'boolean'
                               OR v_collision_cell = 'true'::jsonb THEN
                                v_blocked := true;
                            END IF;
                        END IF;
                    END IF;
                END IF;
                EXIT WHEN v_blocked;
            END LOOP;
            EXIT WHEN v_blocked;
        END LOOP;
        IF v_blocked THEN
            RAISE EXCEPTION 'destination tile is occupied by a published resource or object'
                USING ERRCODE = '23514';
        END IF;

        SELECT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->'position'->>'x' = v_target_x::text
               AND a->'position'->>'y' = v_target_y::text
        ) INTO v_occupied;
        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)

               OR (v_element->'position'->>'y') !~ '^-?[0-9]+        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)

           OR p_player_id IS NULL OR p_actor_id IS NULL
           OR p_player_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_actor_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_source_region_id IS NULL OR btrim(p_source_region_id) = ''
           OR p_destination_region_id IS NULL OR btrim(p_destination_region_id) = ''
           OR p_source_region_id = p_destination_region_id
           OR p_source_expected_state_version < 0
           OR p_destination_expected_state_version < 0
           OR p_command_source_id IS DISTINCT FROM 'player:' || p_player_id
           OR p_command_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_protocol_version <> 1
           OR p_payload_digest !~ '^[0-9a-f]{64}$'
           OR p_command_fingerprint !~ '^[0-9a-f]{64}$'
           OR p_direction NOT IN ('north', 'south', 'east', 'west') THEN
            RAISE EXCEPTION 'invalid actor Region transfer command identity or semantics'
                USING ERRCODE = '22023';
        END IF;

        v_expected_transfer_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_source_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_id, 'UTF8'),
            'sha256'
        ), 'hex');
        IF p_transfer_id IS DISTINCT FROM v_expected_transfer_id THEN
            RAISE EXCEPTION 'transfer_id is not the deterministic command transfer identity'
                USING ERRCODE = '22023';
        END IF;

        v_transfer_fingerprint := encode(digest(convert_to(
            concat_ws(chr(31), p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id, p_direction,
                p_source_expected_state_version::text,
                p_destination_expected_state_version::text,
                p_command_source_id, p_command_id, p_command_fingerprint),
            'UTF8'
        ), 'sha256'), 'hex');

        SELECT * INTO v_transfer
          FROM public.gameplay_actor_region_transfers
         WHERE world_id = p_world_id
           AND (transfer_id = p_transfer_id
                OR (command_source_id = p_command_source_id AND command_id = p_command_id))
         FOR UPDATE;
        v_existing_transfer := FOUND;
        IF v_existing_transfer THEN
            IF v_transfer.transfer_id IS DISTINCT FROM p_transfer_id
               OR v_transfer.player_id IS DISTINCT FROM p_player_id
               OR v_transfer.actor_id IS DISTINCT FROM p_actor_id
               OR v_transfer.source_region_id IS DISTINCT FROM p_source_region_id
               OR v_transfer.destination_region_id IS DISTINCT FROM p_destination_region_id
               OR v_transfer.semantic_fingerprint IS DISTINCT FROM v_transfer_fingerprint
               OR v_transfer.command_source_id IS DISTINCT FROM p_command_source_id
               OR v_transfer.command_id IS DISTINCT FROM p_command_id THEN
                RAISE EXCEPTION 'transfer identity was reused with different semantics'
                    USING ERRCODE = '23505';
            END IF;
            IF v_transfer.status = 'committed' THEN
                RETURN jsonb_build_object(
                    'world_id', p_world_id,
                    'transfer_id', p_transfer_id,
                    'actor_id', p_actor_id,
                    'player_id', p_player_id,
                    'source_region_id', p_source_region_id,
                    'destination_region_id', p_destination_region_id,
                    'source_state_version', v_transfer.source_committed_state_version,
                    'destination_state_version', v_transfer.destination_committed_state_version,
                    'event_ids', jsonb_build_array(
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_source_region_id, 'UTF8'), 'sha256'), 'hex'),
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_destination_region_id, 'UTF8'), 'sha256'), 'hex')
                    ),
                    'replayed', true
                );
            END IF;
            IF v_transfer.status NOT IN ('requested', 'prepared') THEN
                RAISE EXCEPTION 'transfer is terminal and cannot be committed: %', v_transfer.status;
            END IF;
            IF v_transfer.source_expected_state_version <> p_source_expected_state_version
               OR v_transfer.destination_expected_state_version <> p_destination_expected_state_version THEN
                RAISE EXCEPTION 'prepared transfer expected Region versions differ'
                    USING ERRCODE = '40001';
            END IF;
        END IF;

        -- Acquire both Owner fences in stable Region-id order. The helper checks
        -- the exact installed Owner proof, Coordinator proof, signed attestation,
        -- Control Plane revision/grant, and database-time lease.
        IF p_source_region_id < p_destination_region_id THEN
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
        ELSE
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
        END IF;

        SELECT * INTO v_receipt
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_receipt.ownership_unit_id IS DISTINCT FROM p_source_region_id
           OR v_receipt.actor_id IS DISTINCT FROM p_actor_id
           OR v_receipt.command_type IS DISTINCT FROM 'player.move'
           OR v_receipt.payload_version IS DISTINCT FROM p_protocol_version
           OR v_receipt.payload_digest IS DISTINCT FROM p_payload_digest
           OR v_receipt.semantic_fingerprint IS DISTINCT FROM p_command_fingerprint
           OR v_receipt.command_payload->>'player_id' IS DISTINCT FROM p_player_id
           OR v_receipt.command_payload->>'direction' IS DISTINCT FROM p_direction
           OR v_receipt.status IS DISTINCT FROM 'executing' THEN
            RAISE EXCEPTION 'source Region executing command receipt does not match transfer'
                USING ERRCODE = '23514';
        END IF;

        IF NOT v_existing_transfer THEN
            INSERT INTO public.gameplay_actor_region_transfers (
                world_id, transfer_id, player_id, actor_id,
                source_region_id, destination_region_id,
                source_expected_state_version, destination_expected_state_version,
                semantic_fingerprint, command_source_id, command_id,
                status, created_at, prepared_at
            ) VALUES (
                p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id,
                p_source_expected_state_version, p_destination_expected_state_version,
                v_transfer_fingerprint, p_command_source_id, p_command_id,
                'prepared', v_now, v_now
            );
        ELSE
            UPDATE public.gameplay_actor_region_transfers
               SET status = 'prepared', prepared_at = COALESCE(prepared_at, v_now)
             WHERE world_id = p_world_id AND transfer_id = p_transfer_id;
        END IF;

        -- State locks follow the same stable order as fence locks. Ordinary
        -- single-Region commits take only one of these locks and cannot invert it.
        FOR v_lock_row IN
            SELECT * FROM public.gameplay_region_states
             WHERE world_id = p_world_id
               AND ownership_unit_id IN (p_source_region_id, p_destination_region_id)
             ORDER BY ownership_unit_id
             FOR UPDATE
        LOOP
            v_found_states := v_found_states + 1;
            IF v_lock_row.ownership_unit_id = p_source_region_id THEN
                v_source_state := v_lock_row;
            ELSE
                v_destination_state := v_lock_row;
            END IF;
        END LOOP;
        IF v_found_states <> 2 THEN
            RAISE EXCEPTION 'source and destination Region states must both be initialized'
                USING ERRCODE = '55000';
        END IF;
        IF v_source_state.state_version <> p_source_expected_state_version
           OR v_destination_state.state_version <> p_destination_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict during actor transfer'
                USING ERRCODE = '40001';
        END IF;
        IF jsonb_typeof(v_source_state.state->'game.actors') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_destination_state.state->'game.actors') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'both Regions must have an installed game.actors resource'
                USING ERRCODE = '55000';
        END IF;

        SELECT * INTO v_directory
          FROM public.gameplay_player_actor_directory
         WHERE world_id = p_world_id AND player_id = p_player_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_directory.actor_id IS DISTINCT FROM p_actor_id
           OR v_directory.ownership_unit_id IS DISTINCT FROM p_source_region_id THEN
            RAISE EXCEPTION 'actor directory does not identify the source Region'
                USING ERRCODE = '23514';
        END IF;
        v_location_version := v_directory.location_version;

        SELECT value INTO v_source_actor
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
         WHERE value->>'actor_id' = p_actor_id
           AND value->>'player_id' = p_player_id
           AND value->>'kind' = 'player'
           AND value->>'region_id' = p_source_region_id;
        IF v_source_actor IS NULL THEN
            RAISE EXCEPTION 'source Region does not contain the directory player actor'
                USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->>'actor_id' = p_actor_id OR a->>'player_id' = p_player_id
        ) THEN
            RAISE EXCEPTION 'destination Region already contains this player or actor'
                USING ERRCODE = '23505';
        END IF;

        IF jsonb_typeof(v_source_actor->'position') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_source_actor->'position'->'x') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_source_actor->'position'->'y') IS DISTINCT FROM 'number'
           OR (v_source_actor->'position'->>'x') !~ '^-?[0-9]+$'
           OR (v_source_actor->'position'->>'y') !~ '^-?[0-9]+$' THEN
            RAISE EXCEPTION 'source player actor position is malformed'
                USING ERRCODE = '22023';
        END IF;
        v_source_x := (v_source_actor->'position'->>'x')::integer;
        v_source_y := (v_source_actor->'position'->>'y')::integer;
        v_target_x := v_source_x + CASE p_direction WHEN 'east' THEN 1 WHEN 'west' THEN -1 ELSE 0 END;
        v_target_y := v_source_y + CASE p_direction WHEN 'south' THEN 1 WHEN 'north' THEN -1 ELSE 0 END;

        SELECT v.layout INTO v_layout
          FROM public.world_creation_versions v
          JOIN public.world_creation_publications p
            ON p.world_id = v.world_id
           AND p.definition_version = v.definition_version
         WHERE v.world_id = p_world_id
           AND v.definition_version = p_definition_version
           AND p.manifest_digest = v.manifest_digest
         FOR SHARE OF v, p;
        IF NOT FOUND
           OR jsonb_typeof(v_layout->'regions') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_layout->'region_width_tiles') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_layout->'region_height_tiles') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'transfer World definition is not a valid published layout'
                USING ERRCODE = '55000';
        END IF;
        v_region_width := (v_layout->>'region_width_tiles')::integer;
        v_region_height := (v_layout->>'region_height_tiles')::integer;
        IF v_region_width < 1 OR v_region_height < 1 THEN
            RAISE EXCEPTION 'published Region dimensions are invalid'
                USING ERRCODE = '55000';
        END IF;

        SELECT value INTO v_source_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_source_region_id;
        SELECT value INTO v_destination_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_destination_region_id;
        IF v_source_layout_region IS NULL OR v_destination_layout_region IS NULL THEN
            RAISE EXCEPTION 'source or destination Region is outside the published layout'
                USING ERRCODE = '23514';
        END IF;

        IF floor(v_source_x::numeric / v_region_width) <> (v_source_layout_region->>'x')::integer
           OR floor(v_source_y::numeric / v_region_height) <> (v_source_layout_region->>'y')::integer
           OR floor(v_target_x::numeric / v_region_width) <> (v_destination_layout_region->>'x')::integer
           OR floor(v_target_y::numeric / v_region_height) <> (v_destination_layout_region->>'y')::integer THEN
            RAISE EXCEPTION 'actor direction does not cross from source into the declared destination Region'
                USING ERRCODE = '23514';
        END IF;

        SELECT payload INTO v_terrain_payload
          FROM public.world_creation_region_artifacts
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF NOT FOUND OR jsonb_typeof(v_terrain_payload->'tiles') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'destination Region has no published terrain artifact'
                USING ERRCODE = '55000';
        END IF;
        SELECT value INTO v_terrain_tile
          FROM jsonb_array_elements(v_terrain_payload->'tiles')
         WHERE (value->>'world_x')::integer = v_target_x
           AND (value->>'world_y')::integer = v_target_y;
        IF v_terrain_tile IS NULL OR v_terrain_tile->>'tile_id' IS DISTINCT FROM 'earth' THEN
            RAISE EXCEPTION 'destination tile is not walkable published earth terrain'
                USING ERRCODE = '23514';
        END IF;

        v_blocked := false;
        FOR v_layer IN
            SELECT layer_kind, payload
              FROM public.world_creation_region_layers
             WHERE world_id = p_world_id
               AND definition_version = p_definition_version
               AND region_id = p_destination_region_id
        LOOP
            IF jsonb_typeof(v_layer.payload->'elements') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'published destination layer is malformed'
                    USING ERRCODE = '55000';
            END IF;
            FOR v_element IN
                SELECT value FROM jsonb_array_elements(v_layer.payload->'elements')
            LOOP
                IF jsonb_typeof(v_element->'world_x') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'world_y') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_width') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_height') IS DISTINCT FROM 'number' THEN
                    RAISE EXCEPTION 'published destination element footprint is malformed'
                        USING ERRCODE = '55000';
                END IF;
                v_element_x := (v_element->>'world_x')::integer;
                v_element_y := (v_element->>'world_y')::integer;
                v_element_width := (v_element->>'footprint_width')::integer;
                v_element_height := (v_element->>'footprint_height')::integer;
                IF v_element_width < 1 OR v_element_height < 1 THEN
                    RAISE EXCEPTION 'published destination element footprint is invalid'
                        USING ERRCODE = '55000';
                END IF;
                IF v_target_x < v_element_x OR v_target_y < v_element_y
                   OR v_target_x >= v_element_x + v_element_width
                   OR v_target_y >= v_element_y + v_element_height THEN
                    CONTINUE;
                END IF;

                IF v_layer.layer_kind = 'resource' THEN
                    v_blocked := true;
                ELSE
                    v_collision_grid := v_element #> '{properties,collision_grid}';
                    IF v_collision_grid IS NULL
                       OR jsonb_typeof(v_collision_grid) IS DISTINCT FROM 'array'
                       OR jsonb_array_length(v_collision_grid) <> v_element_height THEN
                        v_blocked := true;
                    ELSE
                        v_local_x := v_target_x - v_element_x;
                        v_local_y := v_target_y - v_element_y;
                        v_collision_row := v_collision_grid->v_local_y;
                        IF jsonb_typeof(v_collision_row) IS DISTINCT FROM 'array'
                           OR jsonb_array_length(v_collision_row) <> v_element_width THEN
                            v_blocked := true;
                        ELSE
                            v_collision_cell := v_collision_row->v_local_x;
                            IF jsonb_typeof(v_collision_cell) IS DISTINCT FROM 'boolean'
                               OR v_collision_cell = 'true'::jsonb THEN
                                v_blocked := true;
                            END IF;
                        END IF;
                    END IF;
                END IF;
                EXIT WHEN v_blocked;
            END LOOP;
            EXIT WHEN v_blocked;
        END LOOP;
        IF v_blocked THEN
            RAISE EXCEPTION 'destination tile is occupied by a published resource or object'
                USING ERRCODE = '23514';
        END IF;

        SELECT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->'position'->>'x' = v_target_x::text
               AND a->'position'->>'y' = v_target_y::text
        ) INTO v_occupied;
        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)

           OR p_command_fingerprint IS NULL OR p_command_fingerprint !~ '^[0-9a-f]{64}
            RAISE EXCEPTION 'invalid actor Region transfer command identity or semantics'
                USING ERRCODE = '22023';
        END IF;

        v_expected_transfer_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_source_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_id, 'UTF8'),
            'sha256'
        ), 'hex');
        IF p_transfer_id IS DISTINCT FROM v_expected_transfer_id THEN
            RAISE EXCEPTION 'transfer_id is not the deterministic command transfer identity'
                USING ERRCODE = '22023';
        END IF;

        v_transfer_fingerprint := encode(digest(convert_to(
            concat_ws(chr(31), p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id, p_direction,
                p_source_expected_state_version::text,
                p_destination_expected_state_version::text,
                p_command_source_id, p_command_id, p_command_fingerprint),
            'UTF8'
        ), 'sha256'), 'hex');

        SELECT * INTO v_transfer
          FROM public.gameplay_actor_region_transfers
         WHERE world_id = p_world_id
           AND (transfer_id = p_transfer_id
                OR (command_source_id = p_command_source_id AND command_id = p_command_id))
         FOR UPDATE;
        v_existing_transfer := FOUND;
        IF v_existing_transfer THEN
            IF v_transfer.transfer_id IS DISTINCT FROM p_transfer_id
               OR v_transfer.player_id IS DISTINCT FROM p_player_id
               OR v_transfer.actor_id IS DISTINCT FROM p_actor_id
               OR v_transfer.source_region_id IS DISTINCT FROM p_source_region_id
               OR v_transfer.destination_region_id IS DISTINCT FROM p_destination_region_id
               OR v_transfer.semantic_fingerprint IS DISTINCT FROM v_transfer_fingerprint
               OR v_transfer.command_source_id IS DISTINCT FROM p_command_source_id
               OR v_transfer.command_id IS DISTINCT FROM p_command_id THEN
                RAISE EXCEPTION 'transfer identity was reused with different semantics'
                    USING ERRCODE = '23505';
            END IF;
            IF v_transfer.status = 'committed' THEN
                RETURN jsonb_build_object(
                    'world_id', p_world_id,
                    'transfer_id', p_transfer_id,
                    'actor_id', p_actor_id,
                    'player_id', p_player_id,
                    'source_region_id', p_source_region_id,
                    'destination_region_id', p_destination_region_id,
                    'source_state_version', v_transfer.source_committed_state_version,
                    'destination_state_version', v_transfer.destination_committed_state_version,
                    'event_ids', jsonb_build_array(
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_source_region_id, 'UTF8'), 'sha256'), 'hex'),
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_destination_region_id, 'UTF8'), 'sha256'), 'hex')
                    ),
                    'replayed', true
                );
            END IF;
            IF v_transfer.status NOT IN ('requested', 'prepared') THEN
                RAISE EXCEPTION 'transfer is terminal and cannot be committed: %', v_transfer.status;
            END IF;
            IF v_transfer.source_expected_state_version <> p_source_expected_state_version
               OR v_transfer.destination_expected_state_version <> p_destination_expected_state_version THEN
                RAISE EXCEPTION 'prepared transfer expected Region versions differ'
                    USING ERRCODE = '40001';
            END IF;
        END IF;

        -- Acquire both Owner fences in stable Region-id order. The helper checks
        -- the exact installed Owner proof, Coordinator proof, signed attestation,
        -- Control Plane revision/grant, and database-time lease.
        IF p_source_region_id < p_destination_region_id THEN
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
        ELSE
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
        END IF;

        SELECT * INTO v_receipt
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_receipt.ownership_unit_id IS DISTINCT FROM p_source_region_id
           OR v_receipt.actor_id IS DISTINCT FROM p_actor_id
           OR v_receipt.command_type IS DISTINCT FROM 'player.move'
           OR v_receipt.payload_version IS DISTINCT FROM p_protocol_version
           OR v_receipt.payload_digest IS DISTINCT FROM p_payload_digest
           OR v_receipt.semantic_fingerprint IS DISTINCT FROM p_command_fingerprint
           OR v_receipt.command_payload->>'player_id' IS DISTINCT FROM p_player_id
           OR v_receipt.command_payload->>'direction' IS DISTINCT FROM p_direction
           OR v_receipt.status IS DISTINCT FROM 'executing' THEN
            RAISE EXCEPTION 'source Region executing command receipt does not match transfer'
                USING ERRCODE = '23514';
        END IF;

        IF NOT v_existing_transfer THEN
            INSERT INTO public.gameplay_actor_region_transfers (
                world_id, transfer_id, player_id, actor_id,
                source_region_id, destination_region_id,
                source_expected_state_version, destination_expected_state_version,
                semantic_fingerprint, command_source_id, command_id,
                status, created_at, prepared_at
            ) VALUES (
                p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id,
                p_source_expected_state_version, p_destination_expected_state_version,
                v_transfer_fingerprint, p_command_source_id, p_command_id,
                'prepared', v_now, v_now
            );
        ELSE
            UPDATE public.gameplay_actor_region_transfers
               SET status = 'prepared', prepared_at = COALESCE(prepared_at, v_now)
             WHERE world_id = p_world_id AND transfer_id = p_transfer_id;
        END IF;

        -- State locks follow the same stable order as fence locks. Ordinary
        -- single-Region commits take only one of these locks and cannot invert it.
        FOR v_lock_row IN
            SELECT * FROM public.gameplay_region_states
             WHERE world_id = p_world_id
               AND ownership_unit_id IN (p_source_region_id, p_destination_region_id)
             ORDER BY ownership_unit_id
             FOR UPDATE
        LOOP
            v_found_states := v_found_states + 1;
            IF v_lock_row.ownership_unit_id = p_source_region_id THEN
                v_source_state := v_lock_row;
            ELSE
                v_destination_state := v_lock_row;
            END IF;
        END LOOP;
        IF v_found_states <> 2 THEN
            RAISE EXCEPTION 'source and destination Region states must both be initialized'
                USING ERRCODE = '55000';
        END IF;
        IF v_source_state.state_version <> p_source_expected_state_version
           OR v_destination_state.state_version <> p_destination_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict during actor transfer'
                USING ERRCODE = '40001';
        END IF;
        IF jsonb_typeof(v_source_state.state->'game.actors') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_destination_state.state->'game.actors') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'both Regions must have an installed game.actors resource'
                USING ERRCODE = '55000';
        END IF;

        SELECT * INTO v_directory
          FROM public.gameplay_player_actor_directory
         WHERE world_id = p_world_id AND player_id = p_player_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_directory.actor_id IS DISTINCT FROM p_actor_id
           OR v_directory.ownership_unit_id IS DISTINCT FROM p_source_region_id THEN
            RAISE EXCEPTION 'actor directory does not identify the source Region'
                USING ERRCODE = '23514';
        END IF;
        v_location_version := v_directory.location_version;

        SELECT value INTO v_source_actor
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
         WHERE value->>'actor_id' = p_actor_id
           AND value->>'player_id' = p_player_id
           AND value->>'kind' = 'player'
           AND value->>'region_id' = p_source_region_id;
        IF v_source_actor IS NULL THEN
            RAISE EXCEPTION 'source Region does not contain the directory player actor'
                USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->>'actor_id' = p_actor_id OR a->>'player_id' = p_player_id
        ) THEN
            RAISE EXCEPTION 'destination Region already contains this player or actor'
                USING ERRCODE = '23505';
        END IF;

        IF jsonb_typeof(v_source_actor->'position') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_source_actor->'position'->'x') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_source_actor->'position'->'y') IS DISTINCT FROM 'number'
           OR (v_source_actor->'position'->>'x') !~ '^-?[0-9]+$'
           OR (v_source_actor->'position'->>'y') !~ '^-?[0-9]+$' THEN
            RAISE EXCEPTION 'source player actor position is malformed'
                USING ERRCODE = '22023';
        END IF;
        v_source_x := (v_source_actor->'position'->>'x')::integer;
        v_source_y := (v_source_actor->'position'->>'y')::integer;
        v_target_x := v_source_x + CASE p_direction WHEN 'east' THEN 1 WHEN 'west' THEN -1 ELSE 0 END;
        v_target_y := v_source_y + CASE p_direction WHEN 'south' THEN 1 WHEN 'north' THEN -1 ELSE 0 END;

        SELECT v.layout INTO v_layout
          FROM public.world_creation_versions v
          JOIN public.world_creation_publications p
            ON p.world_id = v.world_id
           AND p.definition_version = v.definition_version
         WHERE v.world_id = p_world_id
           AND v.definition_version = p_definition_version
           AND p.manifest_digest = v.manifest_digest
         FOR SHARE OF v, p;
        IF NOT FOUND
           OR jsonb_typeof(v_layout->'regions') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_layout->'region_width_tiles') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_layout->'region_height_tiles') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'transfer World definition is not a valid published layout'
                USING ERRCODE = '55000';
        END IF;
        v_region_width := (v_layout->>'region_width_tiles')::integer;
        v_region_height := (v_layout->>'region_height_tiles')::integer;
        IF v_region_width < 1 OR v_region_height < 1 THEN
            RAISE EXCEPTION 'published Region dimensions are invalid'
                USING ERRCODE = '55000';
        END IF;

        SELECT value INTO v_source_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_source_region_id;
        SELECT value INTO v_destination_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_destination_region_id;
        IF v_source_layout_region IS NULL OR v_destination_layout_region IS NULL THEN
            RAISE EXCEPTION 'source or destination Region is outside the published layout'
                USING ERRCODE = '23514';
        END IF;

        IF floor(v_source_x::numeric / v_region_width) <> (v_source_layout_region->>'x')::integer
           OR floor(v_source_y::numeric / v_region_height) <> (v_source_layout_region->>'y')::integer
           OR floor(v_target_x::numeric / v_region_width) <> (v_destination_layout_region->>'x')::integer
           OR floor(v_target_y::numeric / v_region_height) <> (v_destination_layout_region->>'y')::integer THEN
            RAISE EXCEPTION 'actor direction does not cross from source into the declared destination Region'
                USING ERRCODE = '23514';
        END IF;

        SELECT payload INTO v_terrain_payload
          FROM public.world_creation_region_artifacts
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF NOT FOUND OR jsonb_typeof(v_terrain_payload->'tiles') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'destination Region has no published terrain artifact'
                USING ERRCODE = '55000';
        END IF;
        SELECT value INTO v_terrain_tile
          FROM jsonb_array_elements(v_terrain_payload->'tiles')
         WHERE (value->>'world_x')::integer = v_target_x
           AND (value->>'world_y')::integer = v_target_y;
        IF v_terrain_tile IS NULL OR v_terrain_tile->>'tile_id' IS DISTINCT FROM 'earth' THEN
            RAISE EXCEPTION 'destination tile is not walkable published earth terrain'
                USING ERRCODE = '23514';
        END IF;

        v_blocked := false;
        FOR v_layer IN
            SELECT layer_kind, payload
              FROM public.world_creation_region_layers
             WHERE world_id = p_world_id
               AND definition_version = p_definition_version
               AND region_id = p_destination_region_id
        LOOP
            IF jsonb_typeof(v_layer.payload->'elements') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'published destination layer is malformed'
                    USING ERRCODE = '55000';
            END IF;
            FOR v_element IN
                SELECT value FROM jsonb_array_elements(v_layer.payload->'elements')
            LOOP
                IF jsonb_typeof(v_element->'world_x') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'world_y') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_width') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_height') IS DISTINCT FROM 'number' THEN
                    RAISE EXCEPTION 'published destination element footprint is malformed'
                        USING ERRCODE = '55000';
                END IF;
                v_element_x := (v_element->>'world_x')::integer;
                v_element_y := (v_element->>'world_y')::integer;
                v_element_width := (v_element->>'footprint_width')::integer;
                v_element_height := (v_element->>'footprint_height')::integer;
                IF v_element_width < 1 OR v_element_height < 1 THEN
                    RAISE EXCEPTION 'published destination element footprint is invalid'
                        USING ERRCODE = '55000';
                END IF;
                IF v_target_x < v_element_x OR v_target_y < v_element_y
                   OR v_target_x >= v_element_x + v_element_width
                   OR v_target_y >= v_element_y + v_element_height THEN
                    CONTINUE;
                END IF;

                IF v_layer.layer_kind = 'resource' THEN
                    v_blocked := true;
                ELSE
                    v_collision_grid := v_element #> '{properties,collision_grid}';
                    IF v_collision_grid IS NULL
                       OR jsonb_typeof(v_collision_grid) IS DISTINCT FROM 'array'
                       OR jsonb_array_length(v_collision_grid) <> v_element_height THEN
                        v_blocked := true;
                    ELSE
                        v_local_x := v_target_x - v_element_x;
                        v_local_y := v_target_y - v_element_y;
                        v_collision_row := v_collision_grid->v_local_y;
                        IF jsonb_typeof(v_collision_row) IS DISTINCT FROM 'array'
                           OR jsonb_array_length(v_collision_row) <> v_element_width THEN
                            v_blocked := true;
                        ELSE
                            v_collision_cell := v_collision_row->v_local_x;
                            IF jsonb_typeof(v_collision_cell) IS DISTINCT FROM 'boolean'
                               OR v_collision_cell = 'true'::jsonb THEN
                                v_blocked := true;
                            END IF;
                        END IF;
                    END IF;
                END IF;
                EXIT WHEN v_blocked;
            END LOOP;
            EXIT WHEN v_blocked;
        END LOOP;
        IF v_blocked THEN
            RAISE EXCEPTION 'destination tile is occupied by a published resource or object'
                USING ERRCODE = '23514';
        END IF;

        SELECT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->'position'->>'x' = v_target_x::text
               AND a->'position'->>'y' = v_target_y::text
        ) INTO v_occupied;
        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)

           OR p_player_id IS NULL OR p_actor_id IS NULL
           OR p_player_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_actor_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_source_region_id IS NULL OR btrim(p_source_region_id) = ''
           OR p_destination_region_id IS NULL OR btrim(p_destination_region_id) = ''
           OR p_source_region_id = p_destination_region_id
           OR p_source_expected_state_version < 0
           OR p_destination_expected_state_version < 0
           OR p_command_source_id IS DISTINCT FROM 'player:' || p_player_id
           OR p_command_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_protocol_version <> 1
           OR p_payload_digest !~ '^[0-9a-f]{64}$'
           OR p_command_fingerprint !~ '^[0-9a-f]{64}$'
           OR p_direction NOT IN ('north', 'south', 'east', 'west') THEN
            RAISE EXCEPTION 'invalid actor Region transfer command identity or semantics'
                USING ERRCODE = '22023';
        END IF;

        v_expected_transfer_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_source_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_id, 'UTF8'),
            'sha256'
        ), 'hex');
        IF p_transfer_id IS DISTINCT FROM v_expected_transfer_id THEN
            RAISE EXCEPTION 'transfer_id is not the deterministic command transfer identity'
                USING ERRCODE = '22023';
        END IF;

        v_transfer_fingerprint := encode(digest(convert_to(
            concat_ws(chr(31), p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id, p_direction,
                p_source_expected_state_version::text,
                p_destination_expected_state_version::text,
                p_command_source_id, p_command_id, p_command_fingerprint),
            'UTF8'
        ), 'sha256'), 'hex');

        SELECT * INTO v_transfer
          FROM public.gameplay_actor_region_transfers
         WHERE world_id = p_world_id
           AND (transfer_id = p_transfer_id
                OR (command_source_id = p_command_source_id AND command_id = p_command_id))
         FOR UPDATE;
        v_existing_transfer := FOUND;
        IF v_existing_transfer THEN
            IF v_transfer.transfer_id IS DISTINCT FROM p_transfer_id
               OR v_transfer.player_id IS DISTINCT FROM p_player_id
               OR v_transfer.actor_id IS DISTINCT FROM p_actor_id
               OR v_transfer.source_region_id IS DISTINCT FROM p_source_region_id
               OR v_transfer.destination_region_id IS DISTINCT FROM p_destination_region_id
               OR v_transfer.semantic_fingerprint IS DISTINCT FROM v_transfer_fingerprint
               OR v_transfer.command_source_id IS DISTINCT FROM p_command_source_id
               OR v_transfer.command_id IS DISTINCT FROM p_command_id THEN
                RAISE EXCEPTION 'transfer identity was reused with different semantics'
                    USING ERRCODE = '23505';
            END IF;
            IF v_transfer.status = 'committed' THEN
                RETURN jsonb_build_object(
                    'world_id', p_world_id,
                    'transfer_id', p_transfer_id,
                    'actor_id', p_actor_id,
                    'player_id', p_player_id,
                    'source_region_id', p_source_region_id,
                    'destination_region_id', p_destination_region_id,
                    'source_state_version', v_transfer.source_committed_state_version,
                    'destination_state_version', v_transfer.destination_committed_state_version,
                    'event_ids', jsonb_build_array(
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_source_region_id, 'UTF8'), 'sha256'), 'hex'),
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_destination_region_id, 'UTF8'), 'sha256'), 'hex')
                    ),
                    'replayed', true
                );
            END IF;
            IF v_transfer.status NOT IN ('requested', 'prepared') THEN
                RAISE EXCEPTION 'transfer is terminal and cannot be committed: %', v_transfer.status;
            END IF;
            IF v_transfer.source_expected_state_version <> p_source_expected_state_version
               OR v_transfer.destination_expected_state_version <> p_destination_expected_state_version THEN
                RAISE EXCEPTION 'prepared transfer expected Region versions differ'
                    USING ERRCODE = '40001';
            END IF;
        END IF;

        -- Acquire both Owner fences in stable Region-id order. The helper checks
        -- the exact installed Owner proof, Coordinator proof, signed attestation,
        -- Control Plane revision/grant, and database-time lease.
        IF p_source_region_id < p_destination_region_id THEN
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
        ELSE
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
        END IF;

        SELECT * INTO v_receipt
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_receipt.ownership_unit_id IS DISTINCT FROM p_source_region_id
           OR v_receipt.actor_id IS DISTINCT FROM p_actor_id
           OR v_receipt.command_type IS DISTINCT FROM 'player.move'
           OR v_receipt.payload_version IS DISTINCT FROM p_protocol_version
           OR v_receipt.payload_digest IS DISTINCT FROM p_payload_digest
           OR v_receipt.semantic_fingerprint IS DISTINCT FROM p_command_fingerprint
           OR v_receipt.command_payload->>'player_id' IS DISTINCT FROM p_player_id
           OR v_receipt.command_payload->>'direction' IS DISTINCT FROM p_direction
           OR v_receipt.status IS DISTINCT FROM 'executing' THEN
            RAISE EXCEPTION 'source Region executing command receipt does not match transfer'
                USING ERRCODE = '23514';
        END IF;

        IF NOT v_existing_transfer THEN
            INSERT INTO public.gameplay_actor_region_transfers (
                world_id, transfer_id, player_id, actor_id,
                source_region_id, destination_region_id,
                source_expected_state_version, destination_expected_state_version,
                semantic_fingerprint, command_source_id, command_id,
                status, created_at, prepared_at
            ) VALUES (
                p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id,
                p_source_expected_state_version, p_destination_expected_state_version,
                v_transfer_fingerprint, p_command_source_id, p_command_id,
                'prepared', v_now, v_now
            );
        ELSE
            UPDATE public.gameplay_actor_region_transfers
               SET status = 'prepared', prepared_at = COALESCE(prepared_at, v_now)
             WHERE world_id = p_world_id AND transfer_id = p_transfer_id;
        END IF;

        -- State locks follow the same stable order as fence locks. Ordinary
        -- single-Region commits take only one of these locks and cannot invert it.
        FOR v_lock_row IN
            SELECT * FROM public.gameplay_region_states
             WHERE world_id = p_world_id
               AND ownership_unit_id IN (p_source_region_id, p_destination_region_id)
             ORDER BY ownership_unit_id
             FOR UPDATE
        LOOP
            v_found_states := v_found_states + 1;
            IF v_lock_row.ownership_unit_id = p_source_region_id THEN
                v_source_state := v_lock_row;
            ELSE
                v_destination_state := v_lock_row;
            END IF;
        END LOOP;
        IF v_found_states <> 2 THEN
            RAISE EXCEPTION 'source and destination Region states must both be initialized'
                USING ERRCODE = '55000';
        END IF;
        IF v_source_state.state_version <> p_source_expected_state_version
           OR v_destination_state.state_version <> p_destination_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict during actor transfer'
                USING ERRCODE = '40001';
        END IF;
        IF jsonb_typeof(v_source_state.state->'game.actors') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_destination_state.state->'game.actors') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'both Regions must have an installed game.actors resource'
                USING ERRCODE = '55000';
        END IF;

        SELECT * INTO v_directory
          FROM public.gameplay_player_actor_directory
         WHERE world_id = p_world_id AND player_id = p_player_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_directory.actor_id IS DISTINCT FROM p_actor_id
           OR v_directory.ownership_unit_id IS DISTINCT FROM p_source_region_id THEN
            RAISE EXCEPTION 'actor directory does not identify the source Region'
                USING ERRCODE = '23514';
        END IF;
        v_location_version := v_directory.location_version;

        SELECT value INTO v_source_actor
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
         WHERE value->>'actor_id' = p_actor_id
           AND value->>'player_id' = p_player_id
           AND value->>'kind' = 'player'
           AND value->>'region_id' = p_source_region_id;
        IF v_source_actor IS NULL THEN
            RAISE EXCEPTION 'source Region does not contain the directory player actor'
                USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->>'actor_id' = p_actor_id OR a->>'player_id' = p_player_id
        ) THEN
            RAISE EXCEPTION 'destination Region already contains this player or actor'
                USING ERRCODE = '23505';
        END IF;

        IF jsonb_typeof(v_source_actor->'position') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_source_actor->'position'->'x') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_source_actor->'position'->'y') IS DISTINCT FROM 'number'
           OR (v_source_actor->'position'->>'x') !~ '^-?[0-9]+$'
           OR (v_source_actor->'position'->>'y') !~ '^-?[0-9]+$' THEN
            RAISE EXCEPTION 'source player actor position is malformed'
                USING ERRCODE = '22023';
        END IF;
        v_source_x := (v_source_actor->'position'->>'x')::integer;
        v_source_y := (v_source_actor->'position'->>'y')::integer;
        v_target_x := v_source_x + CASE p_direction WHEN 'east' THEN 1 WHEN 'west' THEN -1 ELSE 0 END;
        v_target_y := v_source_y + CASE p_direction WHEN 'south' THEN 1 WHEN 'north' THEN -1 ELSE 0 END;

        SELECT v.layout INTO v_layout
          FROM public.world_creation_versions v
          JOIN public.world_creation_publications p
            ON p.world_id = v.world_id
           AND p.definition_version = v.definition_version
         WHERE v.world_id = p_world_id
           AND v.definition_version = p_definition_version
           AND p.manifest_digest = v.manifest_digest
         FOR SHARE OF v, p;
        IF NOT FOUND
           OR jsonb_typeof(v_layout->'regions') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_layout->'region_width_tiles') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_layout->'region_height_tiles') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'transfer World definition is not a valid published layout'
                USING ERRCODE = '55000';
        END IF;
        v_region_width := (v_layout->>'region_width_tiles')::integer;
        v_region_height := (v_layout->>'region_height_tiles')::integer;
        IF v_region_width < 1 OR v_region_height < 1 THEN
            RAISE EXCEPTION 'published Region dimensions are invalid'
                USING ERRCODE = '55000';
        END IF;

        SELECT value INTO v_source_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_source_region_id;
        SELECT value INTO v_destination_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_destination_region_id;
        IF v_source_layout_region IS NULL OR v_destination_layout_region IS NULL THEN
            RAISE EXCEPTION 'source or destination Region is outside the published layout'
                USING ERRCODE = '23514';
        END IF;

        IF floor(v_source_x::numeric / v_region_width) <> (v_source_layout_region->>'x')::integer
           OR floor(v_source_y::numeric / v_region_height) <> (v_source_layout_region->>'y')::integer
           OR floor(v_target_x::numeric / v_region_width) <> (v_destination_layout_region->>'x')::integer
           OR floor(v_target_y::numeric / v_region_height) <> (v_destination_layout_region->>'y')::integer THEN
            RAISE EXCEPTION 'actor direction does not cross from source into the declared destination Region'
                USING ERRCODE = '23514';
        END IF;

        SELECT payload INTO v_terrain_payload
          FROM public.world_creation_region_artifacts
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF NOT FOUND OR jsonb_typeof(v_terrain_payload->'tiles') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'destination Region has no published terrain artifact'
                USING ERRCODE = '55000';
        END IF;
        SELECT value INTO v_terrain_tile
          FROM jsonb_array_elements(v_terrain_payload->'tiles')
         WHERE (value->>'world_x')::integer = v_target_x
           AND (value->>'world_y')::integer = v_target_y;
        IF v_terrain_tile IS NULL OR v_terrain_tile->>'tile_id' IS DISTINCT FROM 'earth' THEN
            RAISE EXCEPTION 'destination tile is not walkable published earth terrain'
                USING ERRCODE = '23514';
        END IF;

        v_blocked := false;
        FOR v_layer IN
            SELECT layer_kind, payload
              FROM public.world_creation_region_layers
             WHERE world_id = p_world_id
               AND definition_version = p_definition_version
               AND region_id = p_destination_region_id
        LOOP
            IF jsonb_typeof(v_layer.payload->'elements') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'published destination layer is malformed'
                    USING ERRCODE = '55000';
            END IF;
            FOR v_element IN
                SELECT value FROM jsonb_array_elements(v_layer.payload->'elements')
            LOOP
                IF jsonb_typeof(v_element->'world_x') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'world_y') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_width') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_height') IS DISTINCT FROM 'number' THEN
                    RAISE EXCEPTION 'published destination element footprint is malformed'
                        USING ERRCODE = '55000';
                END IF;
                v_element_x := (v_element->>'world_x')::integer;
                v_element_y := (v_element->>'world_y')::integer;
                v_element_width := (v_element->>'footprint_width')::integer;
                v_element_height := (v_element->>'footprint_height')::integer;
                IF v_element_width < 1 OR v_element_height < 1 THEN
                    RAISE EXCEPTION 'published destination element footprint is invalid'
                        USING ERRCODE = '55000';
                END IF;
                IF v_target_x < v_element_x OR v_target_y < v_element_y
                   OR v_target_x >= v_element_x + v_element_width
                   OR v_target_y >= v_element_y + v_element_height THEN
                    CONTINUE;
                END IF;

                IF v_layer.layer_kind = 'resource' THEN
                    v_blocked := true;
                ELSE
                    v_collision_grid := v_element #> '{properties,collision_grid}';
                    IF v_collision_grid IS NULL
                       OR jsonb_typeof(v_collision_grid) IS DISTINCT FROM 'array'
                       OR jsonb_array_length(v_collision_grid) <> v_element_height THEN
                        v_blocked := true;
                    ELSE
                        v_local_x := v_target_x - v_element_x;
                        v_local_y := v_target_y - v_element_y;
                        v_collision_row := v_collision_grid->v_local_y;
                        IF jsonb_typeof(v_collision_row) IS DISTINCT FROM 'array'
                           OR jsonb_array_length(v_collision_row) <> v_element_width THEN
                            v_blocked := true;
                        ELSE
                            v_collision_cell := v_collision_row->v_local_x;
                            IF jsonb_typeof(v_collision_cell) IS DISTINCT FROM 'boolean'
                               OR v_collision_cell = 'true'::jsonb THEN
                                v_blocked := true;
                            END IF;
                        END IF;
                    END IF;
                END IF;
                EXIT WHEN v_blocked;
            END LOOP;
            EXIT WHEN v_blocked;
        END LOOP;
        IF v_blocked THEN
            RAISE EXCEPTION 'destination tile is occupied by a published resource or object'
                USING ERRCODE = '23514';
        END IF;

        SELECT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->'position'->>'x' = v_target_x::text
               AND a->'position'->>'y' = v_target_y::text
        ) INTO v_occupied;
        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)

           OR p_direction IS NULL OR p_direction NOT IN ('north', 'south', 'east', 'west') THEN
            RAISE EXCEPTION 'invalid actor Region transfer command identity or semantics'
                USING ERRCODE = '22023';
        END IF;

        v_expected_transfer_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_source_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_id, 'UTF8'),
            'sha256'
        ), 'hex');
        IF p_transfer_id IS DISTINCT FROM v_expected_transfer_id THEN
            RAISE EXCEPTION 'transfer_id is not the deterministic command transfer identity'
                USING ERRCODE = '22023';
        END IF;

        v_transfer_fingerprint := encode(digest(convert_to(
            concat_ws(chr(31), p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id, p_direction,
                p_source_expected_state_version::text,
                p_destination_expected_state_version::text,
                p_command_source_id, p_command_id, p_command_fingerprint),
            'UTF8'
        ), 'sha256'), 'hex');

        SELECT * INTO v_transfer
          FROM public.gameplay_actor_region_transfers
         WHERE world_id = p_world_id
           AND (transfer_id = p_transfer_id
                OR (command_source_id = p_command_source_id AND command_id = p_command_id))
         FOR UPDATE;
        v_existing_transfer := FOUND;
        IF v_existing_transfer THEN
            IF v_transfer.transfer_id IS DISTINCT FROM p_transfer_id
               OR v_transfer.player_id IS DISTINCT FROM p_player_id
               OR v_transfer.actor_id IS DISTINCT FROM p_actor_id
               OR v_transfer.source_region_id IS DISTINCT FROM p_source_region_id
               OR v_transfer.destination_region_id IS DISTINCT FROM p_destination_region_id
               OR v_transfer.semantic_fingerprint IS DISTINCT FROM v_transfer_fingerprint
               OR v_transfer.command_source_id IS DISTINCT FROM p_command_source_id
               OR v_transfer.command_id IS DISTINCT FROM p_command_id THEN
                RAISE EXCEPTION 'transfer identity was reused with different semantics'
                    USING ERRCODE = '23505';
            END IF;
            IF v_transfer.status = 'committed' THEN
                RETURN jsonb_build_object(
                    'world_id', p_world_id,
                    'transfer_id', p_transfer_id,
                    'actor_id', p_actor_id,
                    'player_id', p_player_id,
                    'source_region_id', p_source_region_id,
                    'destination_region_id', p_destination_region_id,
                    'source_state_version', v_transfer.source_committed_state_version,
                    'destination_state_version', v_transfer.destination_committed_state_version,
                    'event_ids', jsonb_build_array(
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_source_region_id, 'UTF8'), 'sha256'), 'hex'),
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_destination_region_id, 'UTF8'), 'sha256'), 'hex')
                    ),
                    'replayed', true
                );
            END IF;
            IF v_transfer.status NOT IN ('requested', 'prepared') THEN
                RAISE EXCEPTION 'transfer is terminal and cannot be committed: %', v_transfer.status;
            END IF;
            IF v_transfer.source_expected_state_version <> p_source_expected_state_version
               OR v_transfer.destination_expected_state_version <> p_destination_expected_state_version THEN
                RAISE EXCEPTION 'prepared transfer expected Region versions differ'
                    USING ERRCODE = '40001';
            END IF;
        END IF;

        -- Acquire both Owner fences in stable Region-id order. The helper checks
        -- the exact installed Owner proof, Coordinator proof, signed attestation,
        -- Control Plane revision/grant, and database-time lease.
        IF p_source_region_id < p_destination_region_id THEN
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
        ELSE
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
        END IF;

        SELECT * INTO v_receipt
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_receipt.ownership_unit_id IS DISTINCT FROM p_source_region_id
           OR v_receipt.actor_id IS DISTINCT FROM p_actor_id
           OR v_receipt.command_type IS DISTINCT FROM 'player.move'
           OR v_receipt.payload_version IS DISTINCT FROM p_protocol_version
           OR v_receipt.payload_digest IS DISTINCT FROM p_payload_digest
           OR v_receipt.semantic_fingerprint IS DISTINCT FROM p_command_fingerprint
           OR v_receipt.command_payload->>'player_id' IS DISTINCT FROM p_player_id
           OR v_receipt.command_payload->>'direction' IS DISTINCT FROM p_direction
           OR v_receipt.status IS DISTINCT FROM 'executing' THEN
            RAISE EXCEPTION 'source Region executing command receipt does not match transfer'
                USING ERRCODE = '23514';
        END IF;

        IF NOT v_existing_transfer THEN
            INSERT INTO public.gameplay_actor_region_transfers (
                world_id, transfer_id, player_id, actor_id,
                source_region_id, destination_region_id,
                source_expected_state_version, destination_expected_state_version,
                semantic_fingerprint, command_source_id, command_id,
                status, created_at, prepared_at
            ) VALUES (
                p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id,
                p_source_expected_state_version, p_destination_expected_state_version,
                v_transfer_fingerprint, p_command_source_id, p_command_id,
                'prepared', v_now, v_now
            );
        ELSE
            UPDATE public.gameplay_actor_region_transfers
               SET status = 'prepared', prepared_at = COALESCE(prepared_at, v_now)
             WHERE world_id = p_world_id AND transfer_id = p_transfer_id;
        END IF;

        -- State locks follow the same stable order as fence locks. Ordinary
        -- single-Region commits take only one of these locks and cannot invert it.
        FOR v_lock_row IN
            SELECT * FROM public.gameplay_region_states
             WHERE world_id = p_world_id
               AND ownership_unit_id IN (p_source_region_id, p_destination_region_id)
             ORDER BY ownership_unit_id
             FOR UPDATE
        LOOP
            v_found_states := v_found_states + 1;
            IF v_lock_row.ownership_unit_id = p_source_region_id THEN
                v_source_state := v_lock_row;
            ELSE
                v_destination_state := v_lock_row;
            END IF;
        END LOOP;
        IF v_found_states <> 2 THEN
            RAISE EXCEPTION 'source and destination Region states must both be initialized'
                USING ERRCODE = '55000';
        END IF;
        IF v_source_state.state_version <> p_source_expected_state_version
           OR v_destination_state.state_version <> p_destination_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict during actor transfer'
                USING ERRCODE = '40001';
        END IF;
        IF jsonb_typeof(v_source_state.state->'game.actors') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_destination_state.state->'game.actors') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'both Regions must have an installed game.actors resource'
                USING ERRCODE = '55000';
        END IF;

        SELECT * INTO v_directory
          FROM public.gameplay_player_actor_directory
         WHERE world_id = p_world_id AND player_id = p_player_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_directory.actor_id IS DISTINCT FROM p_actor_id
           OR v_directory.ownership_unit_id IS DISTINCT FROM p_source_region_id THEN
            RAISE EXCEPTION 'actor directory does not identify the source Region'
                USING ERRCODE = '23514';
        END IF;
        v_location_version := v_directory.location_version;

        SELECT value INTO v_source_actor
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
         WHERE value->>'actor_id' = p_actor_id
           AND value->>'player_id' = p_player_id
           AND value->>'kind' = 'player'
           AND value->>'region_id' = p_source_region_id;
        IF v_source_actor IS NULL THEN
            RAISE EXCEPTION 'source Region does not contain the directory player actor'
                USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->>'actor_id' = p_actor_id OR a->>'player_id' = p_player_id
        ) THEN
            RAISE EXCEPTION 'destination Region already contains this player or actor'
                USING ERRCODE = '23505';
        END IF;

        IF jsonb_typeof(v_source_actor->'position') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_source_actor->'position'->'x') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_source_actor->'position'->'y') IS DISTINCT FROM 'number'
           OR (v_source_actor->'position'->>'x') !~ '^-?[0-9]+$'
           OR (v_source_actor->'position'->>'y') !~ '^-?[0-9]+$' THEN
            RAISE EXCEPTION 'source player actor position is malformed'
                USING ERRCODE = '22023';
        END IF;
        v_source_x := (v_source_actor->'position'->>'x')::integer;
        v_source_y := (v_source_actor->'position'->>'y')::integer;
        v_target_x := v_source_x + CASE p_direction WHEN 'east' THEN 1 WHEN 'west' THEN -1 ELSE 0 END;
        v_target_y := v_source_y + CASE p_direction WHEN 'south' THEN 1 WHEN 'north' THEN -1 ELSE 0 END;

        SELECT v.layout INTO v_layout
          FROM public.world_creation_versions v
          JOIN public.world_creation_publications p
            ON p.world_id = v.world_id
           AND p.definition_version = v.definition_version
         WHERE v.world_id = p_world_id
           AND v.definition_version = p_definition_version
           AND p.manifest_digest = v.manifest_digest
         FOR SHARE OF v, p;
        IF NOT FOUND
           OR jsonb_typeof(v_layout->'regions') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_layout->'region_width_tiles') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_layout->'region_height_tiles') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'transfer World definition is not a valid published layout'
                USING ERRCODE = '55000';
        END IF;
        v_region_width := (v_layout->>'region_width_tiles')::integer;
        v_region_height := (v_layout->>'region_height_tiles')::integer;
        IF v_region_width < 1 OR v_region_height < 1 THEN
            RAISE EXCEPTION 'published Region dimensions are invalid'
                USING ERRCODE = '55000';
        END IF;

        SELECT value INTO v_source_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_source_region_id;
        SELECT value INTO v_destination_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_destination_region_id;
        IF v_source_layout_region IS NULL OR v_destination_layout_region IS NULL THEN
            RAISE EXCEPTION 'source or destination Region is outside the published layout'
                USING ERRCODE = '23514';
        END IF;

        IF floor(v_source_x::numeric / v_region_width) <> (v_source_layout_region->>'x')::integer
           OR floor(v_source_y::numeric / v_region_height) <> (v_source_layout_region->>'y')::integer
           OR floor(v_target_x::numeric / v_region_width) <> (v_destination_layout_region->>'x')::integer
           OR floor(v_target_y::numeric / v_region_height) <> (v_destination_layout_region->>'y')::integer THEN
            RAISE EXCEPTION 'actor direction does not cross from source into the declared destination Region'
                USING ERRCODE = '23514';
        END IF;

        SELECT payload INTO v_terrain_payload
          FROM public.world_creation_region_artifacts
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF NOT FOUND OR jsonb_typeof(v_terrain_payload->'tiles') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'destination Region has no published terrain artifact'
                USING ERRCODE = '55000';
        END IF;
        SELECT value INTO v_terrain_tile
          FROM jsonb_array_elements(v_terrain_payload->'tiles')
         WHERE (value->>'world_x')::integer = v_target_x
           AND (value->>'world_y')::integer = v_target_y;
        IF v_terrain_tile IS NULL OR v_terrain_tile->>'tile_id' IS DISTINCT FROM 'earth' THEN
            RAISE EXCEPTION 'destination tile is not walkable published earth terrain'
                USING ERRCODE = '23514';
        END IF;

        v_blocked := false;
        FOR v_layer IN
            SELECT layer_kind, payload
              FROM public.world_creation_region_layers
             WHERE world_id = p_world_id
               AND definition_version = p_definition_version
               AND region_id = p_destination_region_id
        LOOP
            IF jsonb_typeof(v_layer.payload->'elements') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'published destination layer is malformed'
                    USING ERRCODE = '55000';
            END IF;
            FOR v_element IN
                SELECT value FROM jsonb_array_elements(v_layer.payload->'elements')
            LOOP
                IF jsonb_typeof(v_element->'world_x') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'world_y') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_width') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_height') IS DISTINCT FROM 'number' THEN
                    RAISE EXCEPTION 'published destination element footprint is malformed'
                        USING ERRCODE = '55000';
                END IF;
                v_element_x := (v_element->>'world_x')::integer;
                v_element_y := (v_element->>'world_y')::integer;
                v_element_width := (v_element->>'footprint_width')::integer;
                v_element_height := (v_element->>'footprint_height')::integer;
                IF v_element_width < 1 OR v_element_height < 1 THEN
                    RAISE EXCEPTION 'published destination element footprint is invalid'
                        USING ERRCODE = '55000';
                END IF;
                IF v_target_x < v_element_x OR v_target_y < v_element_y
                   OR v_target_x >= v_element_x + v_element_width
                   OR v_target_y >= v_element_y + v_element_height THEN
                    CONTINUE;
                END IF;

                IF v_layer.layer_kind = 'resource' THEN
                    v_blocked := true;
                ELSE
                    v_collision_grid := v_element #> '{properties,collision_grid}';
                    IF v_collision_grid IS NULL
                       OR jsonb_typeof(v_collision_grid) IS DISTINCT FROM 'array'
                       OR jsonb_array_length(v_collision_grid) <> v_element_height THEN
                        v_blocked := true;
                    ELSE
                        v_local_x := v_target_x - v_element_x;
                        v_local_y := v_target_y - v_element_y;
                        v_collision_row := v_collision_grid->v_local_y;
                        IF jsonb_typeof(v_collision_row) IS DISTINCT FROM 'array'
                           OR jsonb_array_length(v_collision_row) <> v_element_width THEN
                            v_blocked := true;
                        ELSE
                            v_collision_cell := v_collision_row->v_local_x;
                            IF jsonb_typeof(v_collision_cell) IS DISTINCT FROM 'boolean'
                               OR v_collision_cell = 'true'::jsonb THEN
                                v_blocked := true;
                            END IF;
                        END IF;
                    END IF;
                END IF;
                EXIT WHEN v_blocked;
            END LOOP;
            EXIT WHEN v_blocked;
        END LOOP;
        IF v_blocked THEN
            RAISE EXCEPTION 'destination tile is occupied by a published resource or object'
                USING ERRCODE = '23514';
        END IF;

        SELECT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->'position'->>'x' = v_target_x::text
               AND a->'position'->>'y' = v_target_y::text
        ) INTO v_occupied;
        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)

           OR p_player_id IS NULL OR p_actor_id IS NULL
           OR p_player_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_actor_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_source_region_id IS NULL OR btrim(p_source_region_id) = ''
           OR p_destination_region_id IS NULL OR btrim(p_destination_region_id) = ''
           OR p_source_region_id = p_destination_region_id
           OR p_source_expected_state_version < 0
           OR p_destination_expected_state_version < 0
           OR p_command_source_id IS DISTINCT FROM 'player:' || p_player_id
           OR p_command_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_protocol_version <> 1
           OR p_payload_digest !~ '^[0-9a-f]{64}$'
           OR p_command_fingerprint !~ '^[0-9a-f]{64}$'
           OR p_direction NOT IN ('north', 'south', 'east', 'west') THEN
            RAISE EXCEPTION 'invalid actor Region transfer command identity or semantics'
                USING ERRCODE = '22023';
        END IF;

        v_expected_transfer_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_source_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_id, 'UTF8'),
            'sha256'
        ), 'hex');
        IF p_transfer_id IS DISTINCT FROM v_expected_transfer_id THEN
            RAISE EXCEPTION 'transfer_id is not the deterministic command transfer identity'
                USING ERRCODE = '22023';
        END IF;

        v_transfer_fingerprint := encode(digest(convert_to(
            concat_ws(chr(31), p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id, p_direction,
                p_source_expected_state_version::text,
                p_destination_expected_state_version::text,
                p_command_source_id, p_command_id, p_command_fingerprint),
            'UTF8'
        ), 'sha256'), 'hex');

        SELECT * INTO v_transfer
          FROM public.gameplay_actor_region_transfers
         WHERE world_id = p_world_id
           AND (transfer_id = p_transfer_id
                OR (command_source_id = p_command_source_id AND command_id = p_command_id))
         FOR UPDATE;
        v_existing_transfer := FOUND;
        IF v_existing_transfer THEN
            IF v_transfer.transfer_id IS DISTINCT FROM p_transfer_id
               OR v_transfer.player_id IS DISTINCT FROM p_player_id
               OR v_transfer.actor_id IS DISTINCT FROM p_actor_id
               OR v_transfer.source_region_id IS DISTINCT FROM p_source_region_id
               OR v_transfer.destination_region_id IS DISTINCT FROM p_destination_region_id
               OR v_transfer.semantic_fingerprint IS DISTINCT FROM v_transfer_fingerprint
               OR v_transfer.command_source_id IS DISTINCT FROM p_command_source_id
               OR v_transfer.command_id IS DISTINCT FROM p_command_id THEN
                RAISE EXCEPTION 'transfer identity was reused with different semantics'
                    USING ERRCODE = '23505';
            END IF;
            IF v_transfer.status = 'committed' THEN
                RETURN jsonb_build_object(
                    'world_id', p_world_id,
                    'transfer_id', p_transfer_id,
                    'actor_id', p_actor_id,
                    'player_id', p_player_id,
                    'source_region_id', p_source_region_id,
                    'destination_region_id', p_destination_region_id,
                    'source_state_version', v_transfer.source_committed_state_version,
                    'destination_state_version', v_transfer.destination_committed_state_version,
                    'event_ids', jsonb_build_array(
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_source_region_id, 'UTF8'), 'sha256'), 'hex'),
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_destination_region_id, 'UTF8'), 'sha256'), 'hex')
                    ),
                    'replayed', true
                );
            END IF;
            IF v_transfer.status NOT IN ('requested', 'prepared') THEN
                RAISE EXCEPTION 'transfer is terminal and cannot be committed: %', v_transfer.status;
            END IF;
            IF v_transfer.source_expected_state_version <> p_source_expected_state_version
               OR v_transfer.destination_expected_state_version <> p_destination_expected_state_version THEN
                RAISE EXCEPTION 'prepared transfer expected Region versions differ'
                    USING ERRCODE = '40001';
            END IF;
        END IF;

        -- Acquire both Owner fences in stable Region-id order. The helper checks
        -- the exact installed Owner proof, Coordinator proof, signed attestation,
        -- Control Plane revision/grant, and database-time lease.
        IF p_source_region_id < p_destination_region_id THEN
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
        ELSE
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
        END IF;

        SELECT * INTO v_receipt
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_receipt.ownership_unit_id IS DISTINCT FROM p_source_region_id
           OR v_receipt.actor_id IS DISTINCT FROM p_actor_id
           OR v_receipt.command_type IS DISTINCT FROM 'player.move'
           OR v_receipt.payload_version IS DISTINCT FROM p_protocol_version
           OR v_receipt.payload_digest IS DISTINCT FROM p_payload_digest
           OR v_receipt.semantic_fingerprint IS DISTINCT FROM p_command_fingerprint
           OR v_receipt.command_payload->>'player_id' IS DISTINCT FROM p_player_id
           OR v_receipt.command_payload->>'direction' IS DISTINCT FROM p_direction
           OR v_receipt.status IS DISTINCT FROM 'executing' THEN
            RAISE EXCEPTION 'source Region executing command receipt does not match transfer'
                USING ERRCODE = '23514';
        END IF;

        IF NOT v_existing_transfer THEN
            INSERT INTO public.gameplay_actor_region_transfers (
                world_id, transfer_id, player_id, actor_id,
                source_region_id, destination_region_id,
                source_expected_state_version, destination_expected_state_version,
                semantic_fingerprint, command_source_id, command_id,
                status, created_at, prepared_at
            ) VALUES (
                p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id,
                p_source_expected_state_version, p_destination_expected_state_version,
                v_transfer_fingerprint, p_command_source_id, p_command_id,
                'prepared', v_now, v_now
            );
        ELSE
            UPDATE public.gameplay_actor_region_transfers
               SET status = 'prepared', prepared_at = COALESCE(prepared_at, v_now)
             WHERE world_id = p_world_id AND transfer_id = p_transfer_id;
        END IF;

        -- State locks follow the same stable order as fence locks. Ordinary
        -- single-Region commits take only one of these locks and cannot invert it.
        FOR v_lock_row IN
            SELECT * FROM public.gameplay_region_states
             WHERE world_id = p_world_id
               AND ownership_unit_id IN (p_source_region_id, p_destination_region_id)
             ORDER BY ownership_unit_id
             FOR UPDATE
        LOOP
            v_found_states := v_found_states + 1;
            IF v_lock_row.ownership_unit_id = p_source_region_id THEN
                v_source_state := v_lock_row;
            ELSE
                v_destination_state := v_lock_row;
            END IF;
        END LOOP;
        IF v_found_states <> 2 THEN
            RAISE EXCEPTION 'source and destination Region states must both be initialized'
                USING ERRCODE = '55000';
        END IF;
        IF v_source_state.state_version <> p_source_expected_state_version
           OR v_destination_state.state_version <> p_destination_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict during actor transfer'
                USING ERRCODE = '40001';
        END IF;
        IF jsonb_typeof(v_source_state.state->'game.actors') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_destination_state.state->'game.actors') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'both Regions must have an installed game.actors resource'
                USING ERRCODE = '55000';
        END IF;

        SELECT * INTO v_directory
          FROM public.gameplay_player_actor_directory
         WHERE world_id = p_world_id AND player_id = p_player_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_directory.actor_id IS DISTINCT FROM p_actor_id
           OR v_directory.ownership_unit_id IS DISTINCT FROM p_source_region_id THEN
            RAISE EXCEPTION 'actor directory does not identify the source Region'
                USING ERRCODE = '23514';
        END IF;
        v_location_version := v_directory.location_version;

        SELECT value INTO v_source_actor
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
         WHERE value->>'actor_id' = p_actor_id
           AND value->>'player_id' = p_player_id
           AND value->>'kind' = 'player'
           AND value->>'region_id' = p_source_region_id;
        IF v_source_actor IS NULL THEN
            RAISE EXCEPTION 'source Region does not contain the directory player actor'
                USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->>'actor_id' = p_actor_id OR a->>'player_id' = p_player_id
        ) THEN
            RAISE EXCEPTION 'destination Region already contains this player or actor'
                USING ERRCODE = '23505';
        END IF;

        IF jsonb_typeof(v_source_actor->'position') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_source_actor->'position'->'x') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_source_actor->'position'->'y') IS DISTINCT FROM 'number'
           OR (v_source_actor->'position'->>'x') !~ '^-?[0-9]+$'
           OR (v_source_actor->'position'->>'y') !~ '^-?[0-9]+$' THEN
            RAISE EXCEPTION 'source player actor position is malformed'
                USING ERRCODE = '22023';
        END IF;
        v_source_x := (v_source_actor->'position'->>'x')::integer;
        v_source_y := (v_source_actor->'position'->>'y')::integer;
        v_target_x := v_source_x + CASE p_direction WHEN 'east' THEN 1 WHEN 'west' THEN -1 ELSE 0 END;
        v_target_y := v_source_y + CASE p_direction WHEN 'south' THEN 1 WHEN 'north' THEN -1 ELSE 0 END;

        SELECT v.layout INTO v_layout
          FROM public.world_creation_versions v
          JOIN public.world_creation_publications p
            ON p.world_id = v.world_id
           AND p.definition_version = v.definition_version
         WHERE v.world_id = p_world_id
           AND v.definition_version = p_definition_version
           AND p.manifest_digest = v.manifest_digest
         FOR SHARE OF v, p;
        IF NOT FOUND
           OR jsonb_typeof(v_layout->'regions') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_layout->'region_width_tiles') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_layout->'region_height_tiles') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'transfer World definition is not a valid published layout'
                USING ERRCODE = '55000';
        END IF;
        v_region_width := (v_layout->>'region_width_tiles')::integer;
        v_region_height := (v_layout->>'region_height_tiles')::integer;
        IF v_region_width < 1 OR v_region_height < 1 THEN
            RAISE EXCEPTION 'published Region dimensions are invalid'
                USING ERRCODE = '55000';
        END IF;

        SELECT value INTO v_source_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_source_region_id;
        SELECT value INTO v_destination_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_destination_region_id;
        IF v_source_layout_region IS NULL OR v_destination_layout_region IS NULL THEN
            RAISE EXCEPTION 'source or destination Region is outside the published layout'
                USING ERRCODE = '23514';
        END IF;

        IF floor(v_source_x::numeric / v_region_width) <> (v_source_layout_region->>'x')::integer
           OR floor(v_source_y::numeric / v_region_height) <> (v_source_layout_region->>'y')::integer
           OR floor(v_target_x::numeric / v_region_width) <> (v_destination_layout_region->>'x')::integer
           OR floor(v_target_y::numeric / v_region_height) <> (v_destination_layout_region->>'y')::integer THEN
            RAISE EXCEPTION 'actor direction does not cross from source into the declared destination Region'
                USING ERRCODE = '23514';
        END IF;

        SELECT payload INTO v_terrain_payload
          FROM public.world_creation_region_artifacts
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF NOT FOUND OR jsonb_typeof(v_terrain_payload->'tiles') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'destination Region has no published terrain artifact'
                USING ERRCODE = '55000';
        END IF;
        SELECT value INTO v_terrain_tile
          FROM jsonb_array_elements(v_terrain_payload->'tiles')
         WHERE (value->>'world_x')::integer = v_target_x
           AND (value->>'world_y')::integer = v_target_y;
        IF v_terrain_tile IS NULL OR v_terrain_tile->>'tile_id' IS DISTINCT FROM 'earth' THEN
            RAISE EXCEPTION 'destination tile is not walkable published earth terrain'
                USING ERRCODE = '23514';
        END IF;

        v_blocked := false;
        FOR v_layer IN
            SELECT layer_kind, payload
              FROM public.world_creation_region_layers
             WHERE world_id = p_world_id
               AND definition_version = p_definition_version
               AND region_id = p_destination_region_id
        LOOP
            IF jsonb_typeof(v_layer.payload->'elements') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'published destination layer is malformed'
                    USING ERRCODE = '55000';
            END IF;
            FOR v_element IN
                SELECT value FROM jsonb_array_elements(v_layer.payload->'elements')
            LOOP
                IF jsonb_typeof(v_element->'world_x') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'world_y') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_width') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_height') IS DISTINCT FROM 'number' THEN
                    RAISE EXCEPTION 'published destination element footprint is malformed'
                        USING ERRCODE = '55000';
                END IF;
                v_element_x := (v_element->>'world_x')::integer;
                v_element_y := (v_element->>'world_y')::integer;
                v_element_width := (v_element->>'footprint_width')::integer;
                v_element_height := (v_element->>'footprint_height')::integer;
                IF v_element_width < 1 OR v_element_height < 1 THEN
                    RAISE EXCEPTION 'published destination element footprint is invalid'
                        USING ERRCODE = '55000';
                END IF;
                IF v_target_x < v_element_x OR v_target_y < v_element_y
                   OR v_target_x >= v_element_x + v_element_width
                   OR v_target_y >= v_element_y + v_element_height THEN
                    CONTINUE;
                END IF;

                IF v_layer.layer_kind = 'resource' THEN
                    v_blocked := true;
                ELSE
                    v_collision_grid := v_element #> '{properties,collision_grid}';
                    IF v_collision_grid IS NULL
                       OR jsonb_typeof(v_collision_grid) IS DISTINCT FROM 'array'
                       OR jsonb_array_length(v_collision_grid) <> v_element_height THEN
                        v_blocked := true;
                    ELSE
                        v_local_x := v_target_x - v_element_x;
                        v_local_y := v_target_y - v_element_y;
                        v_collision_row := v_collision_grid->v_local_y;
                        IF jsonb_typeof(v_collision_row) IS DISTINCT FROM 'array'
                           OR jsonb_array_length(v_collision_row) <> v_element_width THEN
                            v_blocked := true;
                        ELSE
                            v_collision_cell := v_collision_row->v_local_x;
                            IF jsonb_typeof(v_collision_cell) IS DISTINCT FROM 'boolean'
                               OR v_collision_cell = 'true'::jsonb THEN
                                v_blocked := true;
                            END IF;
                        END IF;
                    END IF;
                END IF;
                EXIT WHEN v_blocked;
            END LOOP;
            EXIT WHEN v_blocked;
        END LOOP;
        IF v_blocked THEN
            RAISE EXCEPTION 'destination tile is occupied by a published resource or object'
                USING ERRCODE = '23514';
        END IF;

        SELECT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->'position'->>'x' = v_target_x::text
               AND a->'position'->>'y' = v_target_y::text
        ) INTO v_occupied;
        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)
 THEN
                RAISE EXCEPTION 'destination player actor collection contains malformed state'
                    USING ERRCODE = '22023';
            END IF;
            IF (v_element->'position'->>'x')::integer = v_target_x
               AND (v_element->'position'->>'y')::integer = v_target_y THEN
                v_occupied := true;
            END IF;
        END LOOP;
        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)

           OR p_player_id IS NULL OR p_actor_id IS NULL
           OR p_player_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_actor_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_source_region_id IS NULL OR btrim(p_source_region_id) = ''
           OR p_destination_region_id IS NULL OR btrim(p_destination_region_id) = ''
           OR p_source_region_id = p_destination_region_id
           OR p_source_expected_state_version < 0
           OR p_destination_expected_state_version < 0
           OR p_command_source_id IS DISTINCT FROM 'player:' || p_player_id
           OR p_command_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_protocol_version <> 1
           OR p_payload_digest !~ '^[0-9a-f]{64}$'
           OR p_command_fingerprint !~ '^[0-9a-f]{64}$'
           OR p_direction NOT IN ('north', 'south', 'east', 'west') THEN
            RAISE EXCEPTION 'invalid actor Region transfer command identity or semantics'
                USING ERRCODE = '22023';
        END IF;

        v_expected_transfer_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_source_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_id, 'UTF8'),
            'sha256'
        ), 'hex');
        IF p_transfer_id IS DISTINCT FROM v_expected_transfer_id THEN
            RAISE EXCEPTION 'transfer_id is not the deterministic command transfer identity'
                USING ERRCODE = '22023';
        END IF;

        v_transfer_fingerprint := encode(digest(convert_to(
            concat_ws(chr(31), p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id, p_direction,
                p_source_expected_state_version::text,
                p_destination_expected_state_version::text,
                p_command_source_id, p_command_id, p_command_fingerprint),
            'UTF8'
        ), 'sha256'), 'hex');

        SELECT * INTO v_transfer
          FROM public.gameplay_actor_region_transfers
         WHERE world_id = p_world_id
           AND (transfer_id = p_transfer_id
                OR (command_source_id = p_command_source_id AND command_id = p_command_id))
         FOR UPDATE;
        v_existing_transfer := FOUND;
        IF v_existing_transfer THEN
            IF v_transfer.transfer_id IS DISTINCT FROM p_transfer_id
               OR v_transfer.player_id IS DISTINCT FROM p_player_id
               OR v_transfer.actor_id IS DISTINCT FROM p_actor_id
               OR v_transfer.source_region_id IS DISTINCT FROM p_source_region_id
               OR v_transfer.destination_region_id IS DISTINCT FROM p_destination_region_id
               OR v_transfer.semantic_fingerprint IS DISTINCT FROM v_transfer_fingerprint
               OR v_transfer.command_source_id IS DISTINCT FROM p_command_source_id
               OR v_transfer.command_id IS DISTINCT FROM p_command_id THEN
                RAISE EXCEPTION 'transfer identity was reused with different semantics'
                    USING ERRCODE = '23505';
            END IF;
            IF v_transfer.status = 'committed' THEN
                RETURN jsonb_build_object(
                    'world_id', p_world_id,
                    'transfer_id', p_transfer_id,
                    'actor_id', p_actor_id,
                    'player_id', p_player_id,
                    'source_region_id', p_source_region_id,
                    'destination_region_id', p_destination_region_id,
                    'source_state_version', v_transfer.source_committed_state_version,
                    'destination_state_version', v_transfer.destination_committed_state_version,
                    'event_ids', jsonb_build_array(
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_source_region_id, 'UTF8'), 'sha256'), 'hex'),
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_destination_region_id, 'UTF8'), 'sha256'), 'hex')
                    ),
                    'replayed', true
                );
            END IF;
            IF v_transfer.status NOT IN ('requested', 'prepared') THEN
                RAISE EXCEPTION 'transfer is terminal and cannot be committed: %', v_transfer.status;
            END IF;
            IF v_transfer.source_expected_state_version <> p_source_expected_state_version
               OR v_transfer.destination_expected_state_version <> p_destination_expected_state_version THEN
                RAISE EXCEPTION 'prepared transfer expected Region versions differ'
                    USING ERRCODE = '40001';
            END IF;
        END IF;

        -- Acquire both Owner fences in stable Region-id order. The helper checks
        -- the exact installed Owner proof, Coordinator proof, signed attestation,
        -- Control Plane revision/grant, and database-time lease.
        IF p_source_region_id < p_destination_region_id THEN
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
        ELSE
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
        END IF;

        SELECT * INTO v_receipt
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_receipt.ownership_unit_id IS DISTINCT FROM p_source_region_id
           OR v_receipt.actor_id IS DISTINCT FROM p_actor_id
           OR v_receipt.command_type IS DISTINCT FROM 'player.move'
           OR v_receipt.payload_version IS DISTINCT FROM p_protocol_version
           OR v_receipt.payload_digest IS DISTINCT FROM p_payload_digest
           OR v_receipt.semantic_fingerprint IS DISTINCT FROM p_command_fingerprint
           OR v_receipt.command_payload->>'player_id' IS DISTINCT FROM p_player_id
           OR v_receipt.command_payload->>'direction' IS DISTINCT FROM p_direction
           OR v_receipt.status IS DISTINCT FROM 'executing' THEN
            RAISE EXCEPTION 'source Region executing command receipt does not match transfer'
                USING ERRCODE = '23514';
        END IF;

        IF NOT v_existing_transfer THEN
            INSERT INTO public.gameplay_actor_region_transfers (
                world_id, transfer_id, player_id, actor_id,
                source_region_id, destination_region_id,
                source_expected_state_version, destination_expected_state_version,
                semantic_fingerprint, command_source_id, command_id,
                status, created_at, prepared_at
            ) VALUES (
                p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id,
                p_source_expected_state_version, p_destination_expected_state_version,
                v_transfer_fingerprint, p_command_source_id, p_command_id,
                'prepared', v_now, v_now
            );
        ELSE
            UPDATE public.gameplay_actor_region_transfers
               SET status = 'prepared', prepared_at = COALESCE(prepared_at, v_now)
             WHERE world_id = p_world_id AND transfer_id = p_transfer_id;
        END IF;

        -- State locks follow the same stable order as fence locks. Ordinary
        -- single-Region commits take only one of these locks and cannot invert it.
        FOR v_lock_row IN
            SELECT * FROM public.gameplay_region_states
             WHERE world_id = p_world_id
               AND ownership_unit_id IN (p_source_region_id, p_destination_region_id)
             ORDER BY ownership_unit_id
             FOR UPDATE
        LOOP
            v_found_states := v_found_states + 1;
            IF v_lock_row.ownership_unit_id = p_source_region_id THEN
                v_source_state := v_lock_row;
            ELSE
                v_destination_state := v_lock_row;
            END IF;
        END LOOP;
        IF v_found_states <> 2 THEN
            RAISE EXCEPTION 'source and destination Region states must both be initialized'
                USING ERRCODE = '55000';
        END IF;
        IF v_source_state.state_version <> p_source_expected_state_version
           OR v_destination_state.state_version <> p_destination_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict during actor transfer'
                USING ERRCODE = '40001';
        END IF;
        IF jsonb_typeof(v_source_state.state->'game.actors') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_destination_state.state->'game.actors') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'both Regions must have an installed game.actors resource'
                USING ERRCODE = '55000';
        END IF;

        SELECT * INTO v_directory
          FROM public.gameplay_player_actor_directory
         WHERE world_id = p_world_id AND player_id = p_player_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_directory.actor_id IS DISTINCT FROM p_actor_id
           OR v_directory.ownership_unit_id IS DISTINCT FROM p_source_region_id THEN
            RAISE EXCEPTION 'actor directory does not identify the source Region'
                USING ERRCODE = '23514';
        END IF;
        v_location_version := v_directory.location_version;

        SELECT value INTO v_source_actor
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
         WHERE value->>'actor_id' = p_actor_id
           AND value->>'player_id' = p_player_id
           AND value->>'kind' = 'player'
           AND value->>'region_id' = p_source_region_id;
        IF v_source_actor IS NULL THEN
            RAISE EXCEPTION 'source Region does not contain the directory player actor'
                USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->>'actor_id' = p_actor_id OR a->>'player_id' = p_player_id
        ) THEN
            RAISE EXCEPTION 'destination Region already contains this player or actor'
                USING ERRCODE = '23505';
        END IF;

        IF jsonb_typeof(v_source_actor->'position') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_source_actor->'position'->'x') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_source_actor->'position'->'y') IS DISTINCT FROM 'number'
           OR (v_source_actor->'position'->>'x') !~ '^-?[0-9]+$'
           OR (v_source_actor->'position'->>'y') !~ '^-?[0-9]+$' THEN
            RAISE EXCEPTION 'source player actor position is malformed'
                USING ERRCODE = '22023';
        END IF;
        v_source_x := (v_source_actor->'position'->>'x')::integer;
        v_source_y := (v_source_actor->'position'->>'y')::integer;
        v_target_x := v_source_x + CASE p_direction WHEN 'east' THEN 1 WHEN 'west' THEN -1 ELSE 0 END;
        v_target_y := v_source_y + CASE p_direction WHEN 'south' THEN 1 WHEN 'north' THEN -1 ELSE 0 END;

        SELECT v.layout INTO v_layout
          FROM public.world_creation_versions v
          JOIN public.world_creation_publications p
            ON p.world_id = v.world_id
           AND p.definition_version = v.definition_version
         WHERE v.world_id = p_world_id
           AND v.definition_version = p_definition_version
           AND p.manifest_digest = v.manifest_digest
         FOR SHARE OF v, p;
        IF NOT FOUND
           OR jsonb_typeof(v_layout->'regions') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_layout->'region_width_tiles') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_layout->'region_height_tiles') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'transfer World definition is not a valid published layout'
                USING ERRCODE = '55000';
        END IF;
        v_region_width := (v_layout->>'region_width_tiles')::integer;
        v_region_height := (v_layout->>'region_height_tiles')::integer;
        IF v_region_width < 1 OR v_region_height < 1 THEN
            RAISE EXCEPTION 'published Region dimensions are invalid'
                USING ERRCODE = '55000';
        END IF;

        SELECT value INTO v_source_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_source_region_id;
        SELECT value INTO v_destination_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_destination_region_id;
        IF v_source_layout_region IS NULL OR v_destination_layout_region IS NULL THEN
            RAISE EXCEPTION 'source or destination Region is outside the published layout'
                USING ERRCODE = '23514';
        END IF;

        IF floor(v_source_x::numeric / v_region_width) <> (v_source_layout_region->>'x')::integer
           OR floor(v_source_y::numeric / v_region_height) <> (v_source_layout_region->>'y')::integer
           OR floor(v_target_x::numeric / v_region_width) <> (v_destination_layout_region->>'x')::integer
           OR floor(v_target_y::numeric / v_region_height) <> (v_destination_layout_region->>'y')::integer THEN
            RAISE EXCEPTION 'actor direction does not cross from source into the declared destination Region'
                USING ERRCODE = '23514';
        END IF;

        SELECT payload INTO v_terrain_payload
          FROM public.world_creation_region_artifacts
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF NOT FOUND OR jsonb_typeof(v_terrain_payload->'tiles') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'destination Region has no published terrain artifact'
                USING ERRCODE = '55000';
        END IF;
        SELECT value INTO v_terrain_tile
          FROM jsonb_array_elements(v_terrain_payload->'tiles')
         WHERE (value->>'world_x')::integer = v_target_x
           AND (value->>'world_y')::integer = v_target_y;
        IF v_terrain_tile IS NULL OR v_terrain_tile->>'tile_id' IS DISTINCT FROM 'earth' THEN
            RAISE EXCEPTION 'destination tile is not walkable published earth terrain'
                USING ERRCODE = '23514';
        END IF;

        v_blocked := false;
        FOR v_layer IN
            SELECT layer_kind, payload
              FROM public.world_creation_region_layers
             WHERE world_id = p_world_id
               AND definition_version = p_definition_version
               AND region_id = p_destination_region_id
        LOOP
            IF jsonb_typeof(v_layer.payload->'elements') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'published destination layer is malformed'
                    USING ERRCODE = '55000';
            END IF;
            FOR v_element IN
                SELECT value FROM jsonb_array_elements(v_layer.payload->'elements')
            LOOP
                IF jsonb_typeof(v_element->'world_x') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'world_y') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_width') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_height') IS DISTINCT FROM 'number' THEN
                    RAISE EXCEPTION 'published destination element footprint is malformed'
                        USING ERRCODE = '55000';
                END IF;
                v_element_x := (v_element->>'world_x')::integer;
                v_element_y := (v_element->>'world_y')::integer;
                v_element_width := (v_element->>'footprint_width')::integer;
                v_element_height := (v_element->>'footprint_height')::integer;
                IF v_element_width < 1 OR v_element_height < 1 THEN
                    RAISE EXCEPTION 'published destination element footprint is invalid'
                        USING ERRCODE = '55000';
                END IF;
                IF v_target_x < v_element_x OR v_target_y < v_element_y
                   OR v_target_x >= v_element_x + v_element_width
                   OR v_target_y >= v_element_y + v_element_height THEN
                    CONTINUE;
                END IF;

                IF v_layer.layer_kind = 'resource' THEN
                    v_blocked := true;
                ELSE
                    v_collision_grid := v_element #> '{properties,collision_grid}';
                    IF v_collision_grid IS NULL
                       OR jsonb_typeof(v_collision_grid) IS DISTINCT FROM 'array'
                       OR jsonb_array_length(v_collision_grid) <> v_element_height THEN
                        v_blocked := true;
                    ELSE
                        v_local_x := v_target_x - v_element_x;
                        v_local_y := v_target_y - v_element_y;
                        v_collision_row := v_collision_grid->v_local_y;
                        IF jsonb_typeof(v_collision_row) IS DISTINCT FROM 'array'
                           OR jsonb_array_length(v_collision_row) <> v_element_width THEN
                            v_blocked := true;
                        ELSE
                            v_collision_cell := v_collision_row->v_local_x;
                            IF jsonb_typeof(v_collision_cell) IS DISTINCT FROM 'boolean'
                               OR v_collision_cell = 'true'::jsonb THEN
                                v_blocked := true;
                            END IF;
                        END IF;
                    END IF;
                END IF;
                EXIT WHEN v_blocked;
            END LOOP;
            EXIT WHEN v_blocked;
        END LOOP;
        IF v_blocked THEN
            RAISE EXCEPTION 'destination tile is occupied by a published resource or object'
                USING ERRCODE = '23514';
        END IF;

        SELECT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->'position'->>'x' = v_target_x::text
               AND a->'position'->>'y' = v_target_y::text
        ) INTO v_occupied;
        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)

           OR p_command_fingerprint IS NULL OR p_command_fingerprint !~ '^[0-9a-f]{64}
            RAISE EXCEPTION 'invalid actor Region transfer command identity or semantics'
                USING ERRCODE = '22023';
        END IF;

        v_expected_transfer_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_source_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_id, 'UTF8'),
            'sha256'
        ), 'hex');
        IF p_transfer_id IS DISTINCT FROM v_expected_transfer_id THEN
            RAISE EXCEPTION 'transfer_id is not the deterministic command transfer identity'
                USING ERRCODE = '22023';
        END IF;

        v_transfer_fingerprint := encode(digest(convert_to(
            concat_ws(chr(31), p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id, p_direction,
                p_source_expected_state_version::text,
                p_destination_expected_state_version::text,
                p_command_source_id, p_command_id, p_command_fingerprint),
            'UTF8'
        ), 'sha256'), 'hex');

        SELECT * INTO v_transfer
          FROM public.gameplay_actor_region_transfers
         WHERE world_id = p_world_id
           AND (transfer_id = p_transfer_id
                OR (command_source_id = p_command_source_id AND command_id = p_command_id))
         FOR UPDATE;
        v_existing_transfer := FOUND;
        IF v_existing_transfer THEN
            IF v_transfer.transfer_id IS DISTINCT FROM p_transfer_id
               OR v_transfer.player_id IS DISTINCT FROM p_player_id
               OR v_transfer.actor_id IS DISTINCT FROM p_actor_id
               OR v_transfer.source_region_id IS DISTINCT FROM p_source_region_id
               OR v_transfer.destination_region_id IS DISTINCT FROM p_destination_region_id
               OR v_transfer.semantic_fingerprint IS DISTINCT FROM v_transfer_fingerprint
               OR v_transfer.command_source_id IS DISTINCT FROM p_command_source_id
               OR v_transfer.command_id IS DISTINCT FROM p_command_id THEN
                RAISE EXCEPTION 'transfer identity was reused with different semantics'
                    USING ERRCODE = '23505';
            END IF;
            IF v_transfer.status = 'committed' THEN
                RETURN jsonb_build_object(
                    'world_id', p_world_id,
                    'transfer_id', p_transfer_id,
                    'actor_id', p_actor_id,
                    'player_id', p_player_id,
                    'source_region_id', p_source_region_id,
                    'destination_region_id', p_destination_region_id,
                    'source_state_version', v_transfer.source_committed_state_version,
                    'destination_state_version', v_transfer.destination_committed_state_version,
                    'event_ids', jsonb_build_array(
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_source_region_id, 'UTF8'), 'sha256'), 'hex'),
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_destination_region_id, 'UTF8'), 'sha256'), 'hex')
                    ),
                    'replayed', true
                );
            END IF;
            IF v_transfer.status NOT IN ('requested', 'prepared') THEN
                RAISE EXCEPTION 'transfer is terminal and cannot be committed: %', v_transfer.status;
            END IF;
            IF v_transfer.source_expected_state_version <> p_source_expected_state_version
               OR v_transfer.destination_expected_state_version <> p_destination_expected_state_version THEN
                RAISE EXCEPTION 'prepared transfer expected Region versions differ'
                    USING ERRCODE = '40001';
            END IF;
        END IF;

        -- Acquire both Owner fences in stable Region-id order. The helper checks
        -- the exact installed Owner proof, Coordinator proof, signed attestation,
        -- Control Plane revision/grant, and database-time lease.
        IF p_source_region_id < p_destination_region_id THEN
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
        ELSE
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
        END IF;

        SELECT * INTO v_receipt
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_receipt.ownership_unit_id IS DISTINCT FROM p_source_region_id
           OR v_receipt.actor_id IS DISTINCT FROM p_actor_id
           OR v_receipt.command_type IS DISTINCT FROM 'player.move'
           OR v_receipt.payload_version IS DISTINCT FROM p_protocol_version
           OR v_receipt.payload_digest IS DISTINCT FROM p_payload_digest
           OR v_receipt.semantic_fingerprint IS DISTINCT FROM p_command_fingerprint
           OR v_receipt.command_payload->>'player_id' IS DISTINCT FROM p_player_id
           OR v_receipt.command_payload->>'direction' IS DISTINCT FROM p_direction
           OR v_receipt.status IS DISTINCT FROM 'executing' THEN
            RAISE EXCEPTION 'source Region executing command receipt does not match transfer'
                USING ERRCODE = '23514';
        END IF;

        IF NOT v_existing_transfer THEN
            INSERT INTO public.gameplay_actor_region_transfers (
                world_id, transfer_id, player_id, actor_id,
                source_region_id, destination_region_id,
                source_expected_state_version, destination_expected_state_version,
                semantic_fingerprint, command_source_id, command_id,
                status, created_at, prepared_at
            ) VALUES (
                p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id,
                p_source_expected_state_version, p_destination_expected_state_version,
                v_transfer_fingerprint, p_command_source_id, p_command_id,
                'prepared', v_now, v_now
            );
        ELSE
            UPDATE public.gameplay_actor_region_transfers
               SET status = 'prepared', prepared_at = COALESCE(prepared_at, v_now)
             WHERE world_id = p_world_id AND transfer_id = p_transfer_id;
        END IF;

        -- State locks follow the same stable order as fence locks. Ordinary
        -- single-Region commits take only one of these locks and cannot invert it.
        FOR v_lock_row IN
            SELECT * FROM public.gameplay_region_states
             WHERE world_id = p_world_id
               AND ownership_unit_id IN (p_source_region_id, p_destination_region_id)
             ORDER BY ownership_unit_id
             FOR UPDATE
        LOOP
            v_found_states := v_found_states + 1;
            IF v_lock_row.ownership_unit_id = p_source_region_id THEN
                v_source_state := v_lock_row;
            ELSE
                v_destination_state := v_lock_row;
            END IF;
        END LOOP;
        IF v_found_states <> 2 THEN
            RAISE EXCEPTION 'source and destination Region states must both be initialized'
                USING ERRCODE = '55000';
        END IF;
        IF v_source_state.state_version <> p_source_expected_state_version
           OR v_destination_state.state_version <> p_destination_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict during actor transfer'
                USING ERRCODE = '40001';
        END IF;
        IF jsonb_typeof(v_source_state.state->'game.actors') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_destination_state.state->'game.actors') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'both Regions must have an installed game.actors resource'
                USING ERRCODE = '55000';
        END IF;

        SELECT * INTO v_directory
          FROM public.gameplay_player_actor_directory
         WHERE world_id = p_world_id AND player_id = p_player_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_directory.actor_id IS DISTINCT FROM p_actor_id
           OR v_directory.ownership_unit_id IS DISTINCT FROM p_source_region_id THEN
            RAISE EXCEPTION 'actor directory does not identify the source Region'
                USING ERRCODE = '23514';
        END IF;
        v_location_version := v_directory.location_version;

        SELECT value INTO v_source_actor
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
         WHERE value->>'actor_id' = p_actor_id
           AND value->>'player_id' = p_player_id
           AND value->>'kind' = 'player'
           AND value->>'region_id' = p_source_region_id;
        IF v_source_actor IS NULL THEN
            RAISE EXCEPTION 'source Region does not contain the directory player actor'
                USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->>'actor_id' = p_actor_id OR a->>'player_id' = p_player_id
        ) THEN
            RAISE EXCEPTION 'destination Region already contains this player or actor'
                USING ERRCODE = '23505';
        END IF;

        IF jsonb_typeof(v_source_actor->'position') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_source_actor->'position'->'x') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_source_actor->'position'->'y') IS DISTINCT FROM 'number'
           OR (v_source_actor->'position'->>'x') !~ '^-?[0-9]+$'
           OR (v_source_actor->'position'->>'y') !~ '^-?[0-9]+$' THEN
            RAISE EXCEPTION 'source player actor position is malformed'
                USING ERRCODE = '22023';
        END IF;
        v_source_x := (v_source_actor->'position'->>'x')::integer;
        v_source_y := (v_source_actor->'position'->>'y')::integer;
        v_target_x := v_source_x + CASE p_direction WHEN 'east' THEN 1 WHEN 'west' THEN -1 ELSE 0 END;
        v_target_y := v_source_y + CASE p_direction WHEN 'south' THEN 1 WHEN 'north' THEN -1 ELSE 0 END;

        SELECT v.layout INTO v_layout
          FROM public.world_creation_versions v
          JOIN public.world_creation_publications p
            ON p.world_id = v.world_id
           AND p.definition_version = v.definition_version
         WHERE v.world_id = p_world_id
           AND v.definition_version = p_definition_version
           AND p.manifest_digest = v.manifest_digest
         FOR SHARE OF v, p;
        IF NOT FOUND
           OR jsonb_typeof(v_layout->'regions') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_layout->'region_width_tiles') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_layout->'region_height_tiles') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'transfer World definition is not a valid published layout'
                USING ERRCODE = '55000';
        END IF;
        v_region_width := (v_layout->>'region_width_tiles')::integer;
        v_region_height := (v_layout->>'region_height_tiles')::integer;
        IF v_region_width < 1 OR v_region_height < 1 THEN
            RAISE EXCEPTION 'published Region dimensions are invalid'
                USING ERRCODE = '55000';
        END IF;

        SELECT value INTO v_source_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_source_region_id;
        SELECT value INTO v_destination_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_destination_region_id;
        IF v_source_layout_region IS NULL OR v_destination_layout_region IS NULL THEN
            RAISE EXCEPTION 'source or destination Region is outside the published layout'
                USING ERRCODE = '23514';
        END IF;

        IF floor(v_source_x::numeric / v_region_width) <> (v_source_layout_region->>'x')::integer
           OR floor(v_source_y::numeric / v_region_height) <> (v_source_layout_region->>'y')::integer
           OR floor(v_target_x::numeric / v_region_width) <> (v_destination_layout_region->>'x')::integer
           OR floor(v_target_y::numeric / v_region_height) <> (v_destination_layout_region->>'y')::integer THEN
            RAISE EXCEPTION 'actor direction does not cross from source into the declared destination Region'
                USING ERRCODE = '23514';
        END IF;

        SELECT payload INTO v_terrain_payload
          FROM public.world_creation_region_artifacts
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF NOT FOUND OR jsonb_typeof(v_terrain_payload->'tiles') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'destination Region has no published terrain artifact'
                USING ERRCODE = '55000';
        END IF;
        SELECT value INTO v_terrain_tile
          FROM jsonb_array_elements(v_terrain_payload->'tiles')
         WHERE (value->>'world_x')::integer = v_target_x
           AND (value->>'world_y')::integer = v_target_y;
        IF v_terrain_tile IS NULL OR v_terrain_tile->>'tile_id' IS DISTINCT FROM 'earth' THEN
            RAISE EXCEPTION 'destination tile is not walkable published earth terrain'
                USING ERRCODE = '23514';
        END IF;

        v_blocked := false;
        FOR v_layer IN
            SELECT layer_kind, payload
              FROM public.world_creation_region_layers
             WHERE world_id = p_world_id
               AND definition_version = p_definition_version
               AND region_id = p_destination_region_id
        LOOP
            IF jsonb_typeof(v_layer.payload->'elements') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'published destination layer is malformed'
                    USING ERRCODE = '55000';
            END IF;
            FOR v_element IN
                SELECT value FROM jsonb_array_elements(v_layer.payload->'elements')
            LOOP
                IF jsonb_typeof(v_element->'world_x') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'world_y') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_width') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_height') IS DISTINCT FROM 'number' THEN
                    RAISE EXCEPTION 'published destination element footprint is malformed'
                        USING ERRCODE = '55000';
                END IF;
                v_element_x := (v_element->>'world_x')::integer;
                v_element_y := (v_element->>'world_y')::integer;
                v_element_width := (v_element->>'footprint_width')::integer;
                v_element_height := (v_element->>'footprint_height')::integer;
                IF v_element_width < 1 OR v_element_height < 1 THEN
                    RAISE EXCEPTION 'published destination element footprint is invalid'
                        USING ERRCODE = '55000';
                END IF;
                IF v_target_x < v_element_x OR v_target_y < v_element_y
                   OR v_target_x >= v_element_x + v_element_width
                   OR v_target_y >= v_element_y + v_element_height THEN
                    CONTINUE;
                END IF;

                IF v_layer.layer_kind = 'resource' THEN
                    v_blocked := true;
                ELSE
                    v_collision_grid := v_element #> '{properties,collision_grid}';
                    IF v_collision_grid IS NULL
                       OR jsonb_typeof(v_collision_grid) IS DISTINCT FROM 'array'
                       OR jsonb_array_length(v_collision_grid) <> v_element_height THEN
                        v_blocked := true;
                    ELSE
                        v_local_x := v_target_x - v_element_x;
                        v_local_y := v_target_y - v_element_y;
                        v_collision_row := v_collision_grid->v_local_y;
                        IF jsonb_typeof(v_collision_row) IS DISTINCT FROM 'array'
                           OR jsonb_array_length(v_collision_row) <> v_element_width THEN
                            v_blocked := true;
                        ELSE
                            v_collision_cell := v_collision_row->v_local_x;
                            IF jsonb_typeof(v_collision_cell) IS DISTINCT FROM 'boolean'
                               OR v_collision_cell = 'true'::jsonb THEN
                                v_blocked := true;
                            END IF;
                        END IF;
                    END IF;
                END IF;
                EXIT WHEN v_blocked;
            END LOOP;
            EXIT WHEN v_blocked;
        END LOOP;
        IF v_blocked THEN
            RAISE EXCEPTION 'destination tile is occupied by a published resource or object'
                USING ERRCODE = '23514';
        END IF;

        SELECT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->'position'->>'x' = v_target_x::text
               AND a->'position'->>'y' = v_target_y::text
        ) INTO v_occupied;
        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)

           OR p_player_id IS NULL OR p_actor_id IS NULL
           OR p_player_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_actor_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_source_region_id IS NULL OR btrim(p_source_region_id) = ''
           OR p_destination_region_id IS NULL OR btrim(p_destination_region_id) = ''
           OR p_source_region_id = p_destination_region_id
           OR p_source_expected_state_version < 0
           OR p_destination_expected_state_version < 0
           OR p_command_source_id IS DISTINCT FROM 'player:' || p_player_id
           OR p_command_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_protocol_version <> 1
           OR p_payload_digest !~ '^[0-9a-f]{64}$'
           OR p_command_fingerprint !~ '^[0-9a-f]{64}$'
           OR p_direction NOT IN ('north', 'south', 'east', 'west') THEN
            RAISE EXCEPTION 'invalid actor Region transfer command identity or semantics'
                USING ERRCODE = '22023';
        END IF;

        v_expected_transfer_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_source_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_id, 'UTF8'),
            'sha256'
        ), 'hex');
        IF p_transfer_id IS DISTINCT FROM v_expected_transfer_id THEN
            RAISE EXCEPTION 'transfer_id is not the deterministic command transfer identity'
                USING ERRCODE = '22023';
        END IF;

        v_transfer_fingerprint := encode(digest(convert_to(
            concat_ws(chr(31), p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id, p_direction,
                p_source_expected_state_version::text,
                p_destination_expected_state_version::text,
                p_command_source_id, p_command_id, p_command_fingerprint),
            'UTF8'
        ), 'sha256'), 'hex');

        SELECT * INTO v_transfer
          FROM public.gameplay_actor_region_transfers
         WHERE world_id = p_world_id
           AND (transfer_id = p_transfer_id
                OR (command_source_id = p_command_source_id AND command_id = p_command_id))
         FOR UPDATE;
        v_existing_transfer := FOUND;
        IF v_existing_transfer THEN
            IF v_transfer.transfer_id IS DISTINCT FROM p_transfer_id
               OR v_transfer.player_id IS DISTINCT FROM p_player_id
               OR v_transfer.actor_id IS DISTINCT FROM p_actor_id
               OR v_transfer.source_region_id IS DISTINCT FROM p_source_region_id
               OR v_transfer.destination_region_id IS DISTINCT FROM p_destination_region_id
               OR v_transfer.semantic_fingerprint IS DISTINCT FROM v_transfer_fingerprint
               OR v_transfer.command_source_id IS DISTINCT FROM p_command_source_id
               OR v_transfer.command_id IS DISTINCT FROM p_command_id THEN
                RAISE EXCEPTION 'transfer identity was reused with different semantics'
                    USING ERRCODE = '23505';
            END IF;
            IF v_transfer.status = 'committed' THEN
                RETURN jsonb_build_object(
                    'world_id', p_world_id,
                    'transfer_id', p_transfer_id,
                    'actor_id', p_actor_id,
                    'player_id', p_player_id,
                    'source_region_id', p_source_region_id,
                    'destination_region_id', p_destination_region_id,
                    'source_state_version', v_transfer.source_committed_state_version,
                    'destination_state_version', v_transfer.destination_committed_state_version,
                    'event_ids', jsonb_build_array(
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_source_region_id, 'UTF8'), 'sha256'), 'hex'),
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_destination_region_id, 'UTF8'), 'sha256'), 'hex')
                    ),
                    'replayed', true
                );
            END IF;
            IF v_transfer.status NOT IN ('requested', 'prepared') THEN
                RAISE EXCEPTION 'transfer is terminal and cannot be committed: %', v_transfer.status;
            END IF;
            IF v_transfer.source_expected_state_version <> p_source_expected_state_version
               OR v_transfer.destination_expected_state_version <> p_destination_expected_state_version THEN
                RAISE EXCEPTION 'prepared transfer expected Region versions differ'
                    USING ERRCODE = '40001';
            END IF;
        END IF;

        -- Acquire both Owner fences in stable Region-id order. The helper checks
        -- the exact installed Owner proof, Coordinator proof, signed attestation,
        -- Control Plane revision/grant, and database-time lease.
        IF p_source_region_id < p_destination_region_id THEN
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
        ELSE
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
        END IF;

        SELECT * INTO v_receipt
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_receipt.ownership_unit_id IS DISTINCT FROM p_source_region_id
           OR v_receipt.actor_id IS DISTINCT FROM p_actor_id
           OR v_receipt.command_type IS DISTINCT FROM 'player.move'
           OR v_receipt.payload_version IS DISTINCT FROM p_protocol_version
           OR v_receipt.payload_digest IS DISTINCT FROM p_payload_digest
           OR v_receipt.semantic_fingerprint IS DISTINCT FROM p_command_fingerprint
           OR v_receipt.command_payload->>'player_id' IS DISTINCT FROM p_player_id
           OR v_receipt.command_payload->>'direction' IS DISTINCT FROM p_direction
           OR v_receipt.status IS DISTINCT FROM 'executing' THEN
            RAISE EXCEPTION 'source Region executing command receipt does not match transfer'
                USING ERRCODE = '23514';
        END IF;

        IF NOT v_existing_transfer THEN
            INSERT INTO public.gameplay_actor_region_transfers (
                world_id, transfer_id, player_id, actor_id,
                source_region_id, destination_region_id,
                source_expected_state_version, destination_expected_state_version,
                semantic_fingerprint, command_source_id, command_id,
                status, created_at, prepared_at
            ) VALUES (
                p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id,
                p_source_expected_state_version, p_destination_expected_state_version,
                v_transfer_fingerprint, p_command_source_id, p_command_id,
                'prepared', v_now, v_now
            );
        ELSE
            UPDATE public.gameplay_actor_region_transfers
               SET status = 'prepared', prepared_at = COALESCE(prepared_at, v_now)
             WHERE world_id = p_world_id AND transfer_id = p_transfer_id;
        END IF;

        -- State locks follow the same stable order as fence locks. Ordinary
        -- single-Region commits take only one of these locks and cannot invert it.
        FOR v_lock_row IN
            SELECT * FROM public.gameplay_region_states
             WHERE world_id = p_world_id
               AND ownership_unit_id IN (p_source_region_id, p_destination_region_id)
             ORDER BY ownership_unit_id
             FOR UPDATE
        LOOP
            v_found_states := v_found_states + 1;
            IF v_lock_row.ownership_unit_id = p_source_region_id THEN
                v_source_state := v_lock_row;
            ELSE
                v_destination_state := v_lock_row;
            END IF;
        END LOOP;
        IF v_found_states <> 2 THEN
            RAISE EXCEPTION 'source and destination Region states must both be initialized'
                USING ERRCODE = '55000';
        END IF;
        IF v_source_state.state_version <> p_source_expected_state_version
           OR v_destination_state.state_version <> p_destination_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict during actor transfer'
                USING ERRCODE = '40001';
        END IF;
        IF jsonb_typeof(v_source_state.state->'game.actors') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_destination_state.state->'game.actors') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'both Regions must have an installed game.actors resource'
                USING ERRCODE = '55000';
        END IF;

        SELECT * INTO v_directory
          FROM public.gameplay_player_actor_directory
         WHERE world_id = p_world_id AND player_id = p_player_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_directory.actor_id IS DISTINCT FROM p_actor_id
           OR v_directory.ownership_unit_id IS DISTINCT FROM p_source_region_id THEN
            RAISE EXCEPTION 'actor directory does not identify the source Region'
                USING ERRCODE = '23514';
        END IF;
        v_location_version := v_directory.location_version;

        SELECT value INTO v_source_actor
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
         WHERE value->>'actor_id' = p_actor_id
           AND value->>'player_id' = p_player_id
           AND value->>'kind' = 'player'
           AND value->>'region_id' = p_source_region_id;
        IF v_source_actor IS NULL THEN
            RAISE EXCEPTION 'source Region does not contain the directory player actor'
                USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->>'actor_id' = p_actor_id OR a->>'player_id' = p_player_id
        ) THEN
            RAISE EXCEPTION 'destination Region already contains this player or actor'
                USING ERRCODE = '23505';
        END IF;

        IF jsonb_typeof(v_source_actor->'position') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_source_actor->'position'->'x') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_source_actor->'position'->'y') IS DISTINCT FROM 'number'
           OR (v_source_actor->'position'->>'x') !~ '^-?[0-9]+$'
           OR (v_source_actor->'position'->>'y') !~ '^-?[0-9]+$' THEN
            RAISE EXCEPTION 'source player actor position is malformed'
                USING ERRCODE = '22023';
        END IF;
        v_source_x := (v_source_actor->'position'->>'x')::integer;
        v_source_y := (v_source_actor->'position'->>'y')::integer;
        v_target_x := v_source_x + CASE p_direction WHEN 'east' THEN 1 WHEN 'west' THEN -1 ELSE 0 END;
        v_target_y := v_source_y + CASE p_direction WHEN 'south' THEN 1 WHEN 'north' THEN -1 ELSE 0 END;

        SELECT v.layout INTO v_layout
          FROM public.world_creation_versions v
          JOIN public.world_creation_publications p
            ON p.world_id = v.world_id
           AND p.definition_version = v.definition_version
         WHERE v.world_id = p_world_id
           AND v.definition_version = p_definition_version
           AND p.manifest_digest = v.manifest_digest
         FOR SHARE OF v, p;
        IF NOT FOUND
           OR jsonb_typeof(v_layout->'regions') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_layout->'region_width_tiles') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_layout->'region_height_tiles') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'transfer World definition is not a valid published layout'
                USING ERRCODE = '55000';
        END IF;
        v_region_width := (v_layout->>'region_width_tiles')::integer;
        v_region_height := (v_layout->>'region_height_tiles')::integer;
        IF v_region_width < 1 OR v_region_height < 1 THEN
            RAISE EXCEPTION 'published Region dimensions are invalid'
                USING ERRCODE = '55000';
        END IF;

        SELECT value INTO v_source_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_source_region_id;
        SELECT value INTO v_destination_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_destination_region_id;
        IF v_source_layout_region IS NULL OR v_destination_layout_region IS NULL THEN
            RAISE EXCEPTION 'source or destination Region is outside the published layout'
                USING ERRCODE = '23514';
        END IF;

        IF floor(v_source_x::numeric / v_region_width) <> (v_source_layout_region->>'x')::integer
           OR floor(v_source_y::numeric / v_region_height) <> (v_source_layout_region->>'y')::integer
           OR floor(v_target_x::numeric / v_region_width) <> (v_destination_layout_region->>'x')::integer
           OR floor(v_target_y::numeric / v_region_height) <> (v_destination_layout_region->>'y')::integer THEN
            RAISE EXCEPTION 'actor direction does not cross from source into the declared destination Region'
                USING ERRCODE = '23514';
        END IF;

        SELECT payload INTO v_terrain_payload
          FROM public.world_creation_region_artifacts
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF NOT FOUND OR jsonb_typeof(v_terrain_payload->'tiles') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'destination Region has no published terrain artifact'
                USING ERRCODE = '55000';
        END IF;
        SELECT value INTO v_terrain_tile
          FROM jsonb_array_elements(v_terrain_payload->'tiles')
         WHERE (value->>'world_x')::integer = v_target_x
           AND (value->>'world_y')::integer = v_target_y;
        IF v_terrain_tile IS NULL OR v_terrain_tile->>'tile_id' IS DISTINCT FROM 'earth' THEN
            RAISE EXCEPTION 'destination tile is not walkable published earth terrain'
                USING ERRCODE = '23514';
        END IF;

        v_blocked := false;
        FOR v_layer IN
            SELECT layer_kind, payload
              FROM public.world_creation_region_layers
             WHERE world_id = p_world_id
               AND definition_version = p_definition_version
               AND region_id = p_destination_region_id
        LOOP
            IF jsonb_typeof(v_layer.payload->'elements') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'published destination layer is malformed'
                    USING ERRCODE = '55000';
            END IF;
            FOR v_element IN
                SELECT value FROM jsonb_array_elements(v_layer.payload->'elements')
            LOOP
                IF jsonb_typeof(v_element->'world_x') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'world_y') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_width') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_height') IS DISTINCT FROM 'number' THEN
                    RAISE EXCEPTION 'published destination element footprint is malformed'
                        USING ERRCODE = '55000';
                END IF;
                v_element_x := (v_element->>'world_x')::integer;
                v_element_y := (v_element->>'world_y')::integer;
                v_element_width := (v_element->>'footprint_width')::integer;
                v_element_height := (v_element->>'footprint_height')::integer;
                IF v_element_width < 1 OR v_element_height < 1 THEN
                    RAISE EXCEPTION 'published destination element footprint is invalid'
                        USING ERRCODE = '55000';
                END IF;
                IF v_target_x < v_element_x OR v_target_y < v_element_y
                   OR v_target_x >= v_element_x + v_element_width
                   OR v_target_y >= v_element_y + v_element_height THEN
                    CONTINUE;
                END IF;

                IF v_layer.layer_kind = 'resource' THEN
                    v_blocked := true;
                ELSE
                    v_collision_grid := v_element #> '{properties,collision_grid}';
                    IF v_collision_grid IS NULL
                       OR jsonb_typeof(v_collision_grid) IS DISTINCT FROM 'array'
                       OR jsonb_array_length(v_collision_grid) <> v_element_height THEN
                        v_blocked := true;
                    ELSE
                        v_local_x := v_target_x - v_element_x;
                        v_local_y := v_target_y - v_element_y;
                        v_collision_row := v_collision_grid->v_local_y;
                        IF jsonb_typeof(v_collision_row) IS DISTINCT FROM 'array'
                           OR jsonb_array_length(v_collision_row) <> v_element_width THEN
                            v_blocked := true;
                        ELSE
                            v_collision_cell := v_collision_row->v_local_x;
                            IF jsonb_typeof(v_collision_cell) IS DISTINCT FROM 'boolean'
                               OR v_collision_cell = 'true'::jsonb THEN
                                v_blocked := true;
                            END IF;
                        END IF;
                    END IF;
                END IF;
                EXIT WHEN v_blocked;
            END LOOP;
            EXIT WHEN v_blocked;
        END LOOP;
        IF v_blocked THEN
            RAISE EXCEPTION 'destination tile is occupied by a published resource or object'
                USING ERRCODE = '23514';
        END IF;

        SELECT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->'position'->>'x' = v_target_x::text
               AND a->'position'->>'y' = v_target_y::text
        ) INTO v_occupied;
        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)

           OR p_direction IS NULL OR p_direction NOT IN ('north', 'south', 'east', 'west') THEN
            RAISE EXCEPTION 'invalid actor Region transfer command identity or semantics'
                USING ERRCODE = '22023';
        END IF;

        v_expected_transfer_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_source_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_id, 'UTF8'),
            'sha256'
        ), 'hex');
        IF p_transfer_id IS DISTINCT FROM v_expected_transfer_id THEN
            RAISE EXCEPTION 'transfer_id is not the deterministic command transfer identity'
                USING ERRCODE = '22023';
        END IF;

        v_transfer_fingerprint := encode(digest(convert_to(
            concat_ws(chr(31), p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id, p_direction,
                p_source_expected_state_version::text,
                p_destination_expected_state_version::text,
                p_command_source_id, p_command_id, p_command_fingerprint),
            'UTF8'
        ), 'sha256'), 'hex');

        SELECT * INTO v_transfer
          FROM public.gameplay_actor_region_transfers
         WHERE world_id = p_world_id
           AND (transfer_id = p_transfer_id
                OR (command_source_id = p_command_source_id AND command_id = p_command_id))
         FOR UPDATE;
        v_existing_transfer := FOUND;
        IF v_existing_transfer THEN
            IF v_transfer.transfer_id IS DISTINCT FROM p_transfer_id
               OR v_transfer.player_id IS DISTINCT FROM p_player_id
               OR v_transfer.actor_id IS DISTINCT FROM p_actor_id
               OR v_transfer.source_region_id IS DISTINCT FROM p_source_region_id
               OR v_transfer.destination_region_id IS DISTINCT FROM p_destination_region_id
               OR v_transfer.semantic_fingerprint IS DISTINCT FROM v_transfer_fingerprint
               OR v_transfer.command_source_id IS DISTINCT FROM p_command_source_id
               OR v_transfer.command_id IS DISTINCT FROM p_command_id THEN
                RAISE EXCEPTION 'transfer identity was reused with different semantics'
                    USING ERRCODE = '23505';
            END IF;
            IF v_transfer.status = 'committed' THEN
                RETURN jsonb_build_object(
                    'world_id', p_world_id,
                    'transfer_id', p_transfer_id,
                    'actor_id', p_actor_id,
                    'player_id', p_player_id,
                    'source_region_id', p_source_region_id,
                    'destination_region_id', p_destination_region_id,
                    'source_state_version', v_transfer.source_committed_state_version,
                    'destination_state_version', v_transfer.destination_committed_state_version,
                    'event_ids', jsonb_build_array(
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_source_region_id, 'UTF8'), 'sha256'), 'hex'),
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_destination_region_id, 'UTF8'), 'sha256'), 'hex')
                    ),
                    'replayed', true
                );
            END IF;
            IF v_transfer.status NOT IN ('requested', 'prepared') THEN
                RAISE EXCEPTION 'transfer is terminal and cannot be committed: %', v_transfer.status;
            END IF;
            IF v_transfer.source_expected_state_version <> p_source_expected_state_version
               OR v_transfer.destination_expected_state_version <> p_destination_expected_state_version THEN
                RAISE EXCEPTION 'prepared transfer expected Region versions differ'
                    USING ERRCODE = '40001';
            END IF;
        END IF;

        -- Acquire both Owner fences in stable Region-id order. The helper checks
        -- the exact installed Owner proof, Coordinator proof, signed attestation,
        -- Control Plane revision/grant, and database-time lease.
        IF p_source_region_id < p_destination_region_id THEN
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
        ELSE
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
        END IF;

        SELECT * INTO v_receipt
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_receipt.ownership_unit_id IS DISTINCT FROM p_source_region_id
           OR v_receipt.actor_id IS DISTINCT FROM p_actor_id
           OR v_receipt.command_type IS DISTINCT FROM 'player.move'
           OR v_receipt.payload_version IS DISTINCT FROM p_protocol_version
           OR v_receipt.payload_digest IS DISTINCT FROM p_payload_digest
           OR v_receipt.semantic_fingerprint IS DISTINCT FROM p_command_fingerprint
           OR v_receipt.command_payload->>'player_id' IS DISTINCT FROM p_player_id
           OR v_receipt.command_payload->>'direction' IS DISTINCT FROM p_direction
           OR v_receipt.status IS DISTINCT FROM 'executing' THEN
            RAISE EXCEPTION 'source Region executing command receipt does not match transfer'
                USING ERRCODE = '23514';
        END IF;

        IF NOT v_existing_transfer THEN
            INSERT INTO public.gameplay_actor_region_transfers (
                world_id, transfer_id, player_id, actor_id,
                source_region_id, destination_region_id,
                source_expected_state_version, destination_expected_state_version,
                semantic_fingerprint, command_source_id, command_id,
                status, created_at, prepared_at
            ) VALUES (
                p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id,
                p_source_expected_state_version, p_destination_expected_state_version,
                v_transfer_fingerprint, p_command_source_id, p_command_id,
                'prepared', v_now, v_now
            );
        ELSE
            UPDATE public.gameplay_actor_region_transfers
               SET status = 'prepared', prepared_at = COALESCE(prepared_at, v_now)
             WHERE world_id = p_world_id AND transfer_id = p_transfer_id;
        END IF;

        -- State locks follow the same stable order as fence locks. Ordinary
        -- single-Region commits take only one of these locks and cannot invert it.
        FOR v_lock_row IN
            SELECT * FROM public.gameplay_region_states
             WHERE world_id = p_world_id
               AND ownership_unit_id IN (p_source_region_id, p_destination_region_id)
             ORDER BY ownership_unit_id
             FOR UPDATE
        LOOP
            v_found_states := v_found_states + 1;
            IF v_lock_row.ownership_unit_id = p_source_region_id THEN
                v_source_state := v_lock_row;
            ELSE
                v_destination_state := v_lock_row;
            END IF;
        END LOOP;
        IF v_found_states <> 2 THEN
            RAISE EXCEPTION 'source and destination Region states must both be initialized'
                USING ERRCODE = '55000';
        END IF;
        IF v_source_state.state_version <> p_source_expected_state_version
           OR v_destination_state.state_version <> p_destination_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict during actor transfer'
                USING ERRCODE = '40001';
        END IF;
        IF jsonb_typeof(v_source_state.state->'game.actors') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_destination_state.state->'game.actors') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'both Regions must have an installed game.actors resource'
                USING ERRCODE = '55000';
        END IF;

        SELECT * INTO v_directory
          FROM public.gameplay_player_actor_directory
         WHERE world_id = p_world_id AND player_id = p_player_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_directory.actor_id IS DISTINCT FROM p_actor_id
           OR v_directory.ownership_unit_id IS DISTINCT FROM p_source_region_id THEN
            RAISE EXCEPTION 'actor directory does not identify the source Region'
                USING ERRCODE = '23514';
        END IF;
        v_location_version := v_directory.location_version;

        SELECT value INTO v_source_actor
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
         WHERE value->>'actor_id' = p_actor_id
           AND value->>'player_id' = p_player_id
           AND value->>'kind' = 'player'
           AND value->>'region_id' = p_source_region_id;
        IF v_source_actor IS NULL THEN
            RAISE EXCEPTION 'source Region does not contain the directory player actor'
                USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->>'actor_id' = p_actor_id OR a->>'player_id' = p_player_id
        ) THEN
            RAISE EXCEPTION 'destination Region already contains this player or actor'
                USING ERRCODE = '23505';
        END IF;

        IF jsonb_typeof(v_source_actor->'position') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_source_actor->'position'->'x') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_source_actor->'position'->'y') IS DISTINCT FROM 'number'
           OR (v_source_actor->'position'->>'x') !~ '^-?[0-9]+$'
           OR (v_source_actor->'position'->>'y') !~ '^-?[0-9]+$' THEN
            RAISE EXCEPTION 'source player actor position is malformed'
                USING ERRCODE = '22023';
        END IF;
        v_source_x := (v_source_actor->'position'->>'x')::integer;
        v_source_y := (v_source_actor->'position'->>'y')::integer;
        v_target_x := v_source_x + CASE p_direction WHEN 'east' THEN 1 WHEN 'west' THEN -1 ELSE 0 END;
        v_target_y := v_source_y + CASE p_direction WHEN 'south' THEN 1 WHEN 'north' THEN -1 ELSE 0 END;

        SELECT v.layout INTO v_layout
          FROM public.world_creation_versions v
          JOIN public.world_creation_publications p
            ON p.world_id = v.world_id
           AND p.definition_version = v.definition_version
         WHERE v.world_id = p_world_id
           AND v.definition_version = p_definition_version
           AND p.manifest_digest = v.manifest_digest
         FOR SHARE OF v, p;
        IF NOT FOUND
           OR jsonb_typeof(v_layout->'regions') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_layout->'region_width_tiles') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_layout->'region_height_tiles') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'transfer World definition is not a valid published layout'
                USING ERRCODE = '55000';
        END IF;
        v_region_width := (v_layout->>'region_width_tiles')::integer;
        v_region_height := (v_layout->>'region_height_tiles')::integer;
        IF v_region_width < 1 OR v_region_height < 1 THEN
            RAISE EXCEPTION 'published Region dimensions are invalid'
                USING ERRCODE = '55000';
        END IF;

        SELECT value INTO v_source_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_source_region_id;
        SELECT value INTO v_destination_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_destination_region_id;
        IF v_source_layout_region IS NULL OR v_destination_layout_region IS NULL THEN
            RAISE EXCEPTION 'source or destination Region is outside the published layout'
                USING ERRCODE = '23514';
        END IF;

        IF floor(v_source_x::numeric / v_region_width) <> (v_source_layout_region->>'x')::integer
           OR floor(v_source_y::numeric / v_region_height) <> (v_source_layout_region->>'y')::integer
           OR floor(v_target_x::numeric / v_region_width) <> (v_destination_layout_region->>'x')::integer
           OR floor(v_target_y::numeric / v_region_height) <> (v_destination_layout_region->>'y')::integer THEN
            RAISE EXCEPTION 'actor direction does not cross from source into the declared destination Region'
                USING ERRCODE = '23514';
        END IF;

        SELECT payload INTO v_terrain_payload
          FROM public.world_creation_region_artifacts
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF NOT FOUND OR jsonb_typeof(v_terrain_payload->'tiles') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'destination Region has no published terrain artifact'
                USING ERRCODE = '55000';
        END IF;
        SELECT value INTO v_terrain_tile
          FROM jsonb_array_elements(v_terrain_payload->'tiles')
         WHERE (value->>'world_x')::integer = v_target_x
           AND (value->>'world_y')::integer = v_target_y;
        IF v_terrain_tile IS NULL OR v_terrain_tile->>'tile_id' IS DISTINCT FROM 'earth' THEN
            RAISE EXCEPTION 'destination tile is not walkable published earth terrain'
                USING ERRCODE = '23514';
        END IF;

        v_blocked := false;
        FOR v_layer IN
            SELECT layer_kind, payload
              FROM public.world_creation_region_layers
             WHERE world_id = p_world_id
               AND definition_version = p_definition_version
               AND region_id = p_destination_region_id
        LOOP
            IF jsonb_typeof(v_layer.payload->'elements') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'published destination layer is malformed'
                    USING ERRCODE = '55000';
            END IF;
            FOR v_element IN
                SELECT value FROM jsonb_array_elements(v_layer.payload->'elements')
            LOOP
                IF jsonb_typeof(v_element->'world_x') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'world_y') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_width') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_height') IS DISTINCT FROM 'number' THEN
                    RAISE EXCEPTION 'published destination element footprint is malformed'
                        USING ERRCODE = '55000';
                END IF;
                v_element_x := (v_element->>'world_x')::integer;
                v_element_y := (v_element->>'world_y')::integer;
                v_element_width := (v_element->>'footprint_width')::integer;
                v_element_height := (v_element->>'footprint_height')::integer;
                IF v_element_width < 1 OR v_element_height < 1 THEN
                    RAISE EXCEPTION 'published destination element footprint is invalid'
                        USING ERRCODE = '55000';
                END IF;
                IF v_target_x < v_element_x OR v_target_y < v_element_y
                   OR v_target_x >= v_element_x + v_element_width
                   OR v_target_y >= v_element_y + v_element_height THEN
                    CONTINUE;
                END IF;

                IF v_layer.layer_kind = 'resource' THEN
                    v_blocked := true;
                ELSE
                    v_collision_grid := v_element #> '{properties,collision_grid}';
                    IF v_collision_grid IS NULL
                       OR jsonb_typeof(v_collision_grid) IS DISTINCT FROM 'array'
                       OR jsonb_array_length(v_collision_grid) <> v_element_height THEN
                        v_blocked := true;
                    ELSE
                        v_local_x := v_target_x - v_element_x;
                        v_local_y := v_target_y - v_element_y;
                        v_collision_row := v_collision_grid->v_local_y;
                        IF jsonb_typeof(v_collision_row) IS DISTINCT FROM 'array'
                           OR jsonb_array_length(v_collision_row) <> v_element_width THEN
                            v_blocked := true;
                        ELSE
                            v_collision_cell := v_collision_row->v_local_x;
                            IF jsonb_typeof(v_collision_cell) IS DISTINCT FROM 'boolean'
                               OR v_collision_cell = 'true'::jsonb THEN
                                v_blocked := true;
                            END IF;
                        END IF;
                    END IF;
                END IF;
                EXIT WHEN v_blocked;
            END LOOP;
            EXIT WHEN v_blocked;
        END LOOP;
        IF v_blocked THEN
            RAISE EXCEPTION 'destination tile is occupied by a published resource or object'
                USING ERRCODE = '23514';
        END IF;

        SELECT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->'position'->>'x' = v_target_x::text
               AND a->'position'->>'y' = v_target_y::text
        ) INTO v_occupied;
        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)

           OR p_player_id IS NULL OR p_actor_id IS NULL
           OR p_player_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_actor_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_source_region_id IS NULL OR btrim(p_source_region_id) = ''
           OR p_destination_region_id IS NULL OR btrim(p_destination_region_id) = ''
           OR p_source_region_id = p_destination_region_id
           OR p_source_expected_state_version < 0
           OR p_destination_expected_state_version < 0
           OR p_command_source_id IS DISTINCT FROM 'player:' || p_player_id
           OR p_command_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           OR p_protocol_version <> 1
           OR p_payload_digest !~ '^[0-9a-f]{64}$'
           OR p_command_fingerprint !~ '^[0-9a-f]{64}$'
           OR p_direction NOT IN ('north', 'south', 'east', 'west') THEN
            RAISE EXCEPTION 'invalid actor Region transfer command identity or semantics'
                USING ERRCODE = '22023';
        END IF;

        v_expected_transfer_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_source_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_command_id, 'UTF8'),
            'sha256'
        ), 'hex');
        IF p_transfer_id IS DISTINCT FROM v_expected_transfer_id THEN
            RAISE EXCEPTION 'transfer_id is not the deterministic command transfer identity'
                USING ERRCODE = '22023';
        END IF;

        v_transfer_fingerprint := encode(digest(convert_to(
            concat_ws(chr(31), p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id, p_direction,
                p_source_expected_state_version::text,
                p_destination_expected_state_version::text,
                p_command_source_id, p_command_id, p_command_fingerprint),
            'UTF8'
        ), 'sha256'), 'hex');

        SELECT * INTO v_transfer
          FROM public.gameplay_actor_region_transfers
         WHERE world_id = p_world_id
           AND (transfer_id = p_transfer_id
                OR (command_source_id = p_command_source_id AND command_id = p_command_id))
         FOR UPDATE;
        v_existing_transfer := FOUND;
        IF v_existing_transfer THEN
            IF v_transfer.transfer_id IS DISTINCT FROM p_transfer_id
               OR v_transfer.player_id IS DISTINCT FROM p_player_id
               OR v_transfer.actor_id IS DISTINCT FROM p_actor_id
               OR v_transfer.source_region_id IS DISTINCT FROM p_source_region_id
               OR v_transfer.destination_region_id IS DISTINCT FROM p_destination_region_id
               OR v_transfer.semantic_fingerprint IS DISTINCT FROM v_transfer_fingerprint
               OR v_transfer.command_source_id IS DISTINCT FROM p_command_source_id
               OR v_transfer.command_id IS DISTINCT FROM p_command_id THEN
                RAISE EXCEPTION 'transfer identity was reused with different semantics'
                    USING ERRCODE = '23505';
            END IF;
            IF v_transfer.status = 'committed' THEN
                RETURN jsonb_build_object(
                    'world_id', p_world_id,
                    'transfer_id', p_transfer_id,
                    'actor_id', p_actor_id,
                    'player_id', p_player_id,
                    'source_region_id', p_source_region_id,
                    'destination_region_id', p_destination_region_id,
                    'source_state_version', v_transfer.source_committed_state_version,
                    'destination_state_version', v_transfer.destination_committed_state_version,
                    'event_ids', jsonb_build_array(
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_source_region_id, 'UTF8'), 'sha256'), 'hex'),
                        encode(digest(convert_to(p_world_id, 'UTF8') || decode('00', 'hex') || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex') || convert_to(p_destination_region_id, 'UTF8'), 'sha256'), 'hex')
                    ),
                    'replayed', true
                );
            END IF;
            IF v_transfer.status NOT IN ('requested', 'prepared') THEN
                RAISE EXCEPTION 'transfer is terminal and cannot be committed: %', v_transfer.status;
            END IF;
            IF v_transfer.source_expected_state_version <> p_source_expected_state_version
               OR v_transfer.destination_expected_state_version <> p_destination_expected_state_version THEN
                RAISE EXCEPTION 'prepared transfer expected Region versions differ'
                    USING ERRCODE = '40001';
            END IF;
        END IF;

        -- Acquire both Owner fences in stable Region-id order. The helper checks
        -- the exact installed Owner proof, Coordinator proof, signed attestation,
        -- Control Plane revision/grant, and database-time lease.
        IF p_source_region_id < p_destination_region_id THEN
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
        ELSE
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_destination_region_id, p_destination_capability
            );
            PERFORM public.gameplay_assert_transfer_fence(
                p_world_id, p_source_region_id, p_source_capability
            );
        END IF;

        SELECT * INTO v_receipt
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_receipt.ownership_unit_id IS DISTINCT FROM p_source_region_id
           OR v_receipt.actor_id IS DISTINCT FROM p_actor_id
           OR v_receipt.command_type IS DISTINCT FROM 'player.move'
           OR v_receipt.payload_version IS DISTINCT FROM p_protocol_version
           OR v_receipt.payload_digest IS DISTINCT FROM p_payload_digest
           OR v_receipt.semantic_fingerprint IS DISTINCT FROM p_command_fingerprint
           OR v_receipt.command_payload->>'player_id' IS DISTINCT FROM p_player_id
           OR v_receipt.command_payload->>'direction' IS DISTINCT FROM p_direction
           OR v_receipt.status IS DISTINCT FROM 'executing' THEN
            RAISE EXCEPTION 'source Region executing command receipt does not match transfer'
                USING ERRCODE = '23514';
        END IF;

        IF NOT v_existing_transfer THEN
            INSERT INTO public.gameplay_actor_region_transfers (
                world_id, transfer_id, player_id, actor_id,
                source_region_id, destination_region_id,
                source_expected_state_version, destination_expected_state_version,
                semantic_fingerprint, command_source_id, command_id,
                status, created_at, prepared_at
            ) VALUES (
                p_world_id, p_transfer_id, p_player_id, p_actor_id,
                p_source_region_id, p_destination_region_id,
                p_source_expected_state_version, p_destination_expected_state_version,
                v_transfer_fingerprint, p_command_source_id, p_command_id,
                'prepared', v_now, v_now
            );
        ELSE
            UPDATE public.gameplay_actor_region_transfers
               SET status = 'prepared', prepared_at = COALESCE(prepared_at, v_now)
             WHERE world_id = p_world_id AND transfer_id = p_transfer_id;
        END IF;

        -- State locks follow the same stable order as fence locks. Ordinary
        -- single-Region commits take only one of these locks and cannot invert it.
        FOR v_lock_row IN
            SELECT * FROM public.gameplay_region_states
             WHERE world_id = p_world_id
               AND ownership_unit_id IN (p_source_region_id, p_destination_region_id)
             ORDER BY ownership_unit_id
             FOR UPDATE
        LOOP
            v_found_states := v_found_states + 1;
            IF v_lock_row.ownership_unit_id = p_source_region_id THEN
                v_source_state := v_lock_row;
            ELSE
                v_destination_state := v_lock_row;
            END IF;
        END LOOP;
        IF v_found_states <> 2 THEN
            RAISE EXCEPTION 'source and destination Region states must both be initialized'
                USING ERRCODE = '55000';
        END IF;
        IF v_source_state.state_version <> p_source_expected_state_version
           OR v_destination_state.state_version <> p_destination_expected_state_version THEN
            RAISE EXCEPTION 'Region state_version conflict during actor transfer'
                USING ERRCODE = '40001';
        END IF;
        IF jsonb_typeof(v_source_state.state->'game.actors') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_destination_state.state->'game.actors') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'both Regions must have an installed game.actors resource'
                USING ERRCODE = '55000';
        END IF;

        SELECT * INTO v_directory
          FROM public.gameplay_player_actor_directory
         WHERE world_id = p_world_id AND player_id = p_player_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_directory.actor_id IS DISTINCT FROM p_actor_id
           OR v_directory.ownership_unit_id IS DISTINCT FROM p_source_region_id THEN
            RAISE EXCEPTION 'actor directory does not identify the source Region'
                USING ERRCODE = '23514';
        END IF;
        v_location_version := v_directory.location_version;

        SELECT value INTO v_source_actor
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
         WHERE value->>'actor_id' = p_actor_id
           AND value->>'player_id' = p_player_id
           AND value->>'kind' = 'player'
           AND value->>'region_id' = p_source_region_id;
        IF v_source_actor IS NULL THEN
            RAISE EXCEPTION 'source Region does not contain the directory player actor'
                USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->>'actor_id' = p_actor_id OR a->>'player_id' = p_player_id
        ) THEN
            RAISE EXCEPTION 'destination Region already contains this player or actor'
                USING ERRCODE = '23505';
        END IF;

        IF jsonb_typeof(v_source_actor->'position') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_source_actor->'position'->'x') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_source_actor->'position'->'y') IS DISTINCT FROM 'number'
           OR (v_source_actor->'position'->>'x') !~ '^-?[0-9]+$'
           OR (v_source_actor->'position'->>'y') !~ '^-?[0-9]+$' THEN
            RAISE EXCEPTION 'source player actor position is malformed'
                USING ERRCODE = '22023';
        END IF;
        v_source_x := (v_source_actor->'position'->>'x')::integer;
        v_source_y := (v_source_actor->'position'->>'y')::integer;
        v_target_x := v_source_x + CASE p_direction WHEN 'east' THEN 1 WHEN 'west' THEN -1 ELSE 0 END;
        v_target_y := v_source_y + CASE p_direction WHEN 'south' THEN 1 WHEN 'north' THEN -1 ELSE 0 END;

        SELECT v.layout INTO v_layout
          FROM public.world_creation_versions v
          JOIN public.world_creation_publications p
            ON p.world_id = v.world_id
           AND p.definition_version = v.definition_version
         WHERE v.world_id = p_world_id
           AND v.definition_version = p_definition_version
           AND p.manifest_digest = v.manifest_digest
         FOR SHARE OF v, p;
        IF NOT FOUND
           OR jsonb_typeof(v_layout->'regions') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_layout->'region_width_tiles') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_layout->'region_height_tiles') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'transfer World definition is not a valid published layout'
                USING ERRCODE = '55000';
        END IF;
        v_region_width := (v_layout->>'region_width_tiles')::integer;
        v_region_height := (v_layout->>'region_height_tiles')::integer;
        IF v_region_width < 1 OR v_region_height < 1 THEN
            RAISE EXCEPTION 'published Region dimensions are invalid'
                USING ERRCODE = '55000';
        END IF;

        SELECT value INTO v_source_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_source_region_id;
        SELECT value INTO v_destination_layout_region
          FROM jsonb_array_elements(v_layout->'regions')
         WHERE value->>'region_id' = p_destination_region_id;
        IF v_source_layout_region IS NULL OR v_destination_layout_region IS NULL THEN
            RAISE EXCEPTION 'source or destination Region is outside the published layout'
                USING ERRCODE = '23514';
        END IF;

        IF floor(v_source_x::numeric / v_region_width) <> (v_source_layout_region->>'x')::integer
           OR floor(v_source_y::numeric / v_region_height) <> (v_source_layout_region->>'y')::integer
           OR floor(v_target_x::numeric / v_region_width) <> (v_destination_layout_region->>'x')::integer
           OR floor(v_target_y::numeric / v_region_height) <> (v_destination_layout_region->>'y')::integer THEN
            RAISE EXCEPTION 'actor direction does not cross from source into the declared destination Region'
                USING ERRCODE = '23514';
        END IF;

        SELECT payload INTO v_terrain_payload
          FROM public.world_creation_region_artifacts
         WHERE world_id = p_world_id
           AND definition_version = p_definition_version
           AND region_id = p_destination_region_id;
        IF NOT FOUND OR jsonb_typeof(v_terrain_payload->'tiles') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'destination Region has no published terrain artifact'
                USING ERRCODE = '55000';
        END IF;
        SELECT value INTO v_terrain_tile
          FROM jsonb_array_elements(v_terrain_payload->'tiles')
         WHERE (value->>'world_x')::integer = v_target_x
           AND (value->>'world_y')::integer = v_target_y;
        IF v_terrain_tile IS NULL OR v_terrain_tile->>'tile_id' IS DISTINCT FROM 'earth' THEN
            RAISE EXCEPTION 'destination tile is not walkable published earth terrain'
                USING ERRCODE = '23514';
        END IF;

        v_blocked := false;
        FOR v_layer IN
            SELECT layer_kind, payload
              FROM public.world_creation_region_layers
             WHERE world_id = p_world_id
               AND definition_version = p_definition_version
               AND region_id = p_destination_region_id
        LOOP
            IF jsonb_typeof(v_layer.payload->'elements') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'published destination layer is malformed'
                    USING ERRCODE = '55000';
            END IF;
            FOR v_element IN
                SELECT value FROM jsonb_array_elements(v_layer.payload->'elements')
            LOOP
                IF jsonb_typeof(v_element->'world_x') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'world_y') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_width') IS DISTINCT FROM 'number'
                   OR jsonb_typeof(v_element->'footprint_height') IS DISTINCT FROM 'number' THEN
                    RAISE EXCEPTION 'published destination element footprint is malformed'
                        USING ERRCODE = '55000';
                END IF;
                v_element_x := (v_element->>'world_x')::integer;
                v_element_y := (v_element->>'world_y')::integer;
                v_element_width := (v_element->>'footprint_width')::integer;
                v_element_height := (v_element->>'footprint_height')::integer;
                IF v_element_width < 1 OR v_element_height < 1 THEN
                    RAISE EXCEPTION 'published destination element footprint is invalid'
                        USING ERRCODE = '55000';
                END IF;
                IF v_target_x < v_element_x OR v_target_y < v_element_y
                   OR v_target_x >= v_element_x + v_element_width
                   OR v_target_y >= v_element_y + v_element_height THEN
                    CONTINUE;
                END IF;

                IF v_layer.layer_kind = 'resource' THEN
                    v_blocked := true;
                ELSE
                    v_collision_grid := v_element #> '{properties,collision_grid}';
                    IF v_collision_grid IS NULL
                       OR jsonb_typeof(v_collision_grid) IS DISTINCT FROM 'array'
                       OR jsonb_array_length(v_collision_grid) <> v_element_height THEN
                        v_blocked := true;
                    ELSE
                        v_local_x := v_target_x - v_element_x;
                        v_local_y := v_target_y - v_element_y;
                        v_collision_row := v_collision_grid->v_local_y;
                        IF jsonb_typeof(v_collision_row) IS DISTINCT FROM 'array'
                           OR jsonb_array_length(v_collision_row) <> v_element_width THEN
                            v_blocked := true;
                        ELSE
                            v_collision_cell := v_collision_row->v_local_x;
                            IF jsonb_typeof(v_collision_cell) IS DISTINCT FROM 'boolean'
                               OR v_collision_cell = 'true'::jsonb THEN
                                v_blocked := true;
                            END IF;
                        END IF;
                    END IF;
                END IF;
                EXIT WHEN v_blocked;
            END LOOP;
            EXIT WHEN v_blocked;
        END LOOP;
        IF v_blocked THEN
            RAISE EXCEPTION 'destination tile is occupied by a published resource or object'
                USING ERRCODE = '23514';
        END IF;

        SELECT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_destination_state.state->'game.actors') a
             WHERE a->'position'->>'x' = v_target_x::text
               AND a->'position'->>'y' = v_target_y::text
        ) INTO v_occupied;
        IF v_occupied THEN
            RAISE EXCEPTION 'destination tile is occupied by another player actor'
                USING ERRCODE = '23514';
        END IF;

        v_moved_actor := jsonb_set(
            jsonb_set(v_source_actor, '{region_id}', to_jsonb(p_destination_region_id), true),
            '{position}', jsonb_build_object('x', v_target_x, 'y', v_target_y), true
        );
        SELECT COALESCE(jsonb_agg(value ORDER BY ordinality), '[]'::jsonb)
          INTO v_source_actors
          FROM jsonb_array_elements(v_source_state.state->'game.actors')
               WITH ORDINALITY AS actors(value, ordinality)
         WHERE value->>'actor_id' <> p_actor_id;
        v_destination_actors :=
            v_destination_state.state->'game.actors' || jsonb_build_array(v_moved_actor);

        v_source_next_version := v_source_state.state_version + 1;
        v_destination_next_version := v_destination_state.state_version + 1;

        -- The source update removes the directory row only because the prepared
        -- journal row above authorizes this exact actor/source pair. Destination
        -- insertion recreates the projection in the same SQL transaction.
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_source_state.state, '{game.actors}', v_source_actors, true),
               state_version = v_source_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_source_region_id;
        UPDATE public.gameplay_region_states
           SET state = jsonb_set(v_destination_state.state, '{game.actors}', v_destination_actors, true),
               state_version = v_destination_next_version,
               updated_at = v_now
         WHERE world_id = p_world_id AND ownership_unit_id = p_destination_region_id;

        UPDATE public.gameplay_player_actor_directory
           SET location_version = v_location_version + 1,
               updated_at = v_now
         WHERE world_id = p_world_id
           AND player_id = p_player_id
           AND actor_id = p_actor_id
           AND ownership_unit_id = p_destination_region_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'destination actor directory projection was not installed'
                USING ERRCODE = '23514';
        END IF;

        v_source_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_source_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_destination_event_id := encode(digest(
            convert_to(p_world_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_transfer_id, 'UTF8') || decode('00', 'hex')
            || convert_to(p_destination_region_id, 'UTF8'),
            'sha256'
        ), 'hex');
        v_source_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_source_x, 'y', v_source_y),
            'destination_position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        v_destination_event_payload := jsonb_build_object(
            'transfer_id', p_transfer_id, 'actor_id', p_actor_id,
            'player_id', p_player_id, 'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );

        INSERT INTO public.gameplay_domain_events (
            event_id, world_id, ownership_unit_id, aggregate_id,
            aggregate_version, event_index, event_type, payload, occurred_at
        ) VALUES
        (
            v_source_event_id, p_world_id, p_source_region_id, p_source_region_id,
            v_source_next_version, 0, 'player.actor.transferred_out',
            v_source_event_payload, v_now
        ),
        (
            v_destination_event_id, p_world_id, p_destination_region_id, p_destination_region_id,
            v_destination_next_version, 0, 'player.actor.transferred_in',
            v_destination_event_payload, v_now
        );
        INSERT INTO public.gameplay_outbox(event_id, available_at)
        VALUES (v_source_event_id, v_now), (v_destination_event_id, v_now);

        v_result := jsonb_build_object(
            'moved', true, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y)
        );
        UPDATE public.gameplay_command_receipts
           SET status = 'completed', result = v_result, error_code = NULL,
               completed_at = v_now,
               committed_state_version = v_source_next_version
         WHERE world_id = p_world_id
           AND source_id = p_command_source_id
           AND command_id = p_command_id;

        UPDATE public.gameplay_actor_region_transfers
           SET status = 'committed',
               source_committed_state_version = v_source_next_version,
               destination_committed_state_version = v_destination_next_version,
               committed_at = v_now
         WHERE world_id = p_world_id AND transfer_id = p_transfer_id;

        RETURN jsonb_build_object(
            'world_id', p_world_id, 'transfer_id', p_transfer_id,
            'actor_id', p_actor_id, 'player_id', p_player_id,
            'source_region_id', p_source_region_id,
            'destination_region_id', p_destination_region_id,
            'source_state_version', v_source_next_version,
            'destination_state_version', v_destination_next_version,
            'position', jsonb_build_object('x', v_target_x, 'y', v_target_y),
            'event_ids', jsonb_build_array(v_source_event_id, v_destination_event_id),
            'replayed', false
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_assert_transfer_fence(text,text,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM PUBLIC, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    ) FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_actor_region_transfer_commit_verified(
        text,text,text,text,text,text,text,bigint,bigint,text,text,integer,text,text,text,jsonb,jsonb
    );
    DROP FUNCTION IF EXISTS public.gameplay_assert_transfer_fence(text,text,jsonb);
    """)
