"""Verify Coordinator Ed25519 attestations inside PostgreSQL with pgsodium.

Revision ID: 0011_coordinator_ed25519_db
Revises: 0010_auth_write_boundary
"""
from alembic import op

revision = "0011_coordinator_ed25519_db"
down_revision = "0010_auth_write_boundary"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    DO $$
    BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pgsodium') THEN
            RAISE EXCEPTION
                'DBA must install pgsodium and CREATE EXTENSION pgsodium before migration 0011';
        END IF;
        IF to_regprocedure('pgsodium.crypto_sign_verify_detached(bytea,bytea,bytea)') IS NULL THEN
            RAISE EXCEPTION 'pgsodium Ed25519 verification function is unavailable';
        END IF;
        IF NOT has_function_privilege(
            current_user,
            'pgsodium.crypto_sign_verify_detached(bytea,bytea,bytea)',
            'EXECUTE'
        ) THEN
            RAISE EXCEPTION
                'migration/procedure owner requires EXECUTE on pgsodium.crypto_sign_verify_detached';
        END IF;
        IF EXISTS (
            SELECT 1
              FROM pg_proc p
             WHERE p.oid IN (
                 to_regprocedure('public.gameplay_install_fence(text,text,text,bigint,text,text,bigint,text,bigint,text,text,bigint,timestamptz,jsonb)'),
                 to_regprocedure('public.gameplay_revoke_fence(text,text,text,bigint,text,text,bigint,text,text,bigint)'),
                 to_regprocedure('public.gameplay_authoritative_commit(text,text,text,text,text,text,integer,text,text,text,bigint,text,text,bigint,text,text,bigint,bigint,jsonb,jsonb,jsonb)')
             )
               AND pg_get_userbyid(p.proowner) <> current_user
        ) THEN
            RAISE EXCEPTION
                'migration 0011 must run as the owner of the migration 0010 SECURITY DEFINER procedures';
        END IF;
    END
    $$;

    CREATE TABLE public.gameplay_coordinator_signing_keys (
        coordinator_id text NOT NULL CHECK (btrim(coordinator_id) <> ''),
        key_id text NOT NULL CHECK (btrim(key_id) <> ''),
        public_key bytea NOT NULL CHECK (octet_length(public_key) = 32),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        revoked_at timestamptz,
        PRIMARY KEY (coordinator_id, key_id)
    );

    REVOKE ALL ON TABLE public.gameplay_coordinator_signing_keys
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;

    CREATE OR REPLACE FUNCTION public.gameplay_verify_coordinator_attestation(
        p_world_id text,
        p_unit_id text,
        p_owner_id text,
        p_owner_epoch bigint,
        p_coordinator_id text,
        p_coordinator_epoch bigint,
        p_grant_id text,
        p_revision bigint,
        p_lease_expires_at timestamptz,
        p_key_id text,
        p_payload bytea,
        p_signature bytea
    ) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER VOLATILE
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    DECLARE
        v_payload jsonb;
        v_public_key bytea;
        v_field_count integer;
    BEGIN
        -- A single local process may act as both Owner and Coordinator. Remote
        -- Coordinators must always provide a signed, database-verifiable grant.
        IF p_coordinator_id = p_owner_id
           AND p_key_id IS NULL AND p_payload IS NULL AND p_signature IS NULL THEN
            RETURN true;
        END IF;

        IF p_key_id IS NULL OR btrim(p_key_id) = ''
           OR p_payload IS NULL OR octet_length(p_payload) < 2
           OR octet_length(p_payload) > 8192
           OR p_signature IS NULL OR octet_length(p_signature) <> 64
           OR p_grant_id IS NULL OR p_revision IS NULL OR p_lease_expires_at IS NULL THEN
            RETURN false;
        END IF;

        v_payload := convert_from(p_payload, 'UTF8')::jsonb;
        IF jsonb_typeof(v_payload) IS DISTINCT FROM 'object' THEN
            RETURN false;
        END IF;
        SELECT count(*) INTO v_field_count FROM jsonb_object_keys(v_payload);
        IF v_field_count <> 11
           OR jsonb_typeof(v_payload->'protocol_version') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_payload->'owner_epoch') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_payload->'coordinator_epoch') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_payload->'control_plane_revision') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_payload->'lease_expires_at') IS DISTINCT FROM 'string'
           OR v_payload->>'protocol_version' IS DISTINCT FROM '1'
           OR v_payload->>'world_id' IS DISTINCT FROM p_world_id
           OR v_payload->>'ownership_unit_id' IS DISTINCT FROM p_unit_id
           OR v_payload->>'owner_server_id' IS DISTINCT FROM p_owner_id
           OR (v_payload->>'owner_epoch')::bigint IS DISTINCT FROM p_owner_epoch
           OR v_payload->>'coordinator_server_id' IS DISTINCT FROM p_coordinator_id
           OR (v_payload->>'coordinator_epoch')::bigint IS DISTINCT FROM p_coordinator_epoch
           OR v_payload->>'grant_id' IS DISTINCT FROM p_grant_id
           OR (v_payload->>'control_plane_revision')::bigint IS DISTINCT FROM p_revision
           OR (v_payload->>'lease_expires_at')::timestamptz IS DISTINCT FROM p_lease_expires_at
           OR COALESCE(v_payload->>'lease_id', '') = '' THEN
            RETURN false;
        END IF;

        SELECT k.public_key INTO v_public_key
          FROM public.gameplay_coordinator_signing_keys AS k
         WHERE k.coordinator_id = p_coordinator_id
           AND k.key_id = p_key_id
           AND k.revoked_at IS NULL
         FOR SHARE;
        IF NOT FOUND THEN
            RETURN false;
        END IF;

        RETURN pgsodium.crypto_sign_verify_detached(
            p_signature, p_payload, v_public_key
        );
    EXCEPTION
        WHEN OTHERS THEN
            RETURN false;
    END
    $fn$;

    CREATE OR REPLACE FUNCTION public.gameplay_install_fence_verified(
        p_world_id text, p_unit_id text, p_owner_id text, p_owner_epoch bigint,
        p_owner_proof text, p_transition_id text, p_expected_previous_epoch bigint,
        p_coordinator_id text, p_coordinator_epoch bigint, p_coordinator_proof text,
        p_grant_id text, p_control_plane_revision bigint, p_lease_expires_at timestamptz,
        p_initial_state jsonb, p_attestation_key_id text, p_attestation_payload bytea,
        p_attestation_signature bytea
    ) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    BEGIN
        IF NOT public.gameplay_verify_coordinator_attestation(
            p_world_id, p_unit_id, p_owner_id, p_owner_epoch, p_coordinator_id,
            p_coordinator_epoch, p_grant_id, p_control_plane_revision,
            p_lease_expires_at, p_attestation_key_id, p_attestation_payload,
            p_attestation_signature
        ) THEN
            RAISE EXCEPTION 'Coordinator attestation rejected during fence installation'
                USING ERRCODE = '28000';
        END IF;
        RETURN public.gameplay_install_fence(
            p_world_id, p_unit_id, p_owner_id, p_owner_epoch, p_owner_proof,
            p_transition_id, p_expected_previous_epoch, p_coordinator_id,
            p_coordinator_epoch, p_coordinator_proof, p_grant_id,
            p_control_plane_revision, p_lease_expires_at, p_initial_state
        );
    END
    $fn$;

    CREATE OR REPLACE FUNCTION public.gameplay_revoke_fence_verified(
        p_world_id text, p_unit_id text, p_owner_id text, p_owner_epoch bigint,
        p_owner_proof text, p_coordinator_id text, p_coordinator_epoch bigint,
        p_coordinator_proof text, p_grant_id text, p_revision bigint,
        p_lease_expires_at timestamptz, p_attestation_key_id text,
        p_attestation_payload bytea, p_attestation_signature bytea
    ) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    BEGIN
        IF NOT public.gameplay_verify_coordinator_attestation(
            p_world_id, p_unit_id, p_owner_id, p_owner_epoch, p_coordinator_id,
            p_coordinator_epoch, p_grant_id, p_revision, p_lease_expires_at,
            p_attestation_key_id, p_attestation_payload, p_attestation_signature
        ) THEN
            RAISE EXCEPTION 'Coordinator attestation rejected during fence revocation'
                USING ERRCODE = '28000';
        END IF;
        -- A valid old signature must not revoke a renewed lease in the same grant.
        PERFORM 1 FROM public.gameplay_ownership_fences
         WHERE world_id = p_world_id AND ownership_unit_id = p_unit_id
           AND owner_id = p_owner_id AND ownership_epoch = p_owner_epoch
           AND coordinator_id = p_coordinator_id
           AND coordinator_epoch = p_coordinator_epoch
           AND grant_id IS NOT DISTINCT FROM p_grant_id
           AND control_plane_revision IS NOT DISTINCT FROM p_revision
           AND lease_expires_at IS NOT DISTINCT FROM p_lease_expires_at
         FOR UPDATE;
        IF NOT FOUND THEN
            RETURN false;
        END IF;
        RETURN public.gameplay_revoke_fence(
            p_world_id, p_unit_id, p_owner_id, p_owner_epoch, p_owner_proof,
            p_coordinator_id, p_coordinator_epoch, p_coordinator_proof,
            p_grant_id, p_revision
        );
    END
    $fn$;

    CREATE OR REPLACE FUNCTION public.gameplay_authoritative_commit_verified(
        p_world_id text, p_unit_id text, p_source_id text, p_command_id text,
        p_actor_id text, p_command_type text, p_protocol_version integer,
        p_payload_digest text, p_fingerprint text, p_owner_id text, p_owner_epoch bigint,
        p_owner_proof text, p_coordinator_id text, p_coordinator_epoch bigint,
        p_coordinator_proof text, p_grant_id text, p_revision bigint,
        p_expected_state_version bigint, p_state_patch jsonb, p_result jsonb,
        p_events jsonb, p_lease_expires_at timestamptz, p_attestation_key_id text,
        p_attestation_payload bytea, p_attestation_signature bytea
    ) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    BEGIN
        IF NOT public.gameplay_verify_coordinator_attestation(
            p_world_id, p_unit_id, p_owner_id, p_owner_epoch, p_coordinator_id,
            p_coordinator_epoch, p_grant_id, p_revision, p_lease_expires_at,
            p_attestation_key_id, p_attestation_payload, p_attestation_signature
        ) THEN
            RAISE EXCEPTION 'Coordinator attestation rejected during authoritative commit'
                USING ERRCODE = '28000';
        END IF;
        -- Bind the signed lease expiry to the currently installed fence while
        -- holding the same row lock used by the underlying authoritative commit.
        PERFORM 1 FROM public.gameplay_ownership_fences
         WHERE world_id = p_world_id AND ownership_unit_id = p_unit_id
           AND owner_id = p_owner_id AND ownership_epoch = p_owner_epoch
           AND coordinator_id = p_coordinator_id
           AND coordinator_epoch = p_coordinator_epoch
           AND grant_id IS NOT DISTINCT FROM p_grant_id
           AND control_plane_revision IS NOT DISTINCT FROM p_revision
           AND lease_expires_at IS NOT DISTINCT FROM p_lease_expires_at
         FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'signed Coordinator lease does not match installed fence'
                USING ERRCODE = '28000';
        END IF;
        RETURN public.gameplay_authoritative_commit(
            p_world_id, p_unit_id, p_source_id, p_command_id, p_actor_id,
            p_command_type, p_protocol_version, p_payload_digest, p_fingerprint,
            p_owner_id, p_owner_epoch, p_owner_proof, p_coordinator_id,
            p_coordinator_epoch, p_coordinator_proof, p_grant_id, p_revision,
            p_expected_state_version, p_state_patch, p_result, p_events
        );
    END
    $fn$;

    -- The original procedures remain implementation details callable only by
    -- their owner. Runtime/fencer roles can invoke only the verified entry points.
    REVOKE ALL ON FUNCTION public.gameplay_install_fence(text,text,text,bigint,text,text,bigint,text,bigint,text,text,bigint,timestamptz,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_revoke_fence(text,text,text,bigint,text,text,bigint,text,text,bigint)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_authoritative_commit(text,text,text,text,text,text,integer,text,text,text,bigint,text,text,bigint,text,text,bigint,bigint,jsonb,jsonb,jsonb)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;

    REVOKE ALL ON FUNCTION public.gameplay_verify_coordinator_attestation(text,text,text,bigint,text,bigint,text,bigint,timestamptz,text,bytea,bytea)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_install_fence_verified(text,text,text,bigint,text,text,bigint,text,bigint,text,text,bigint,timestamptz,jsonb,text,bytea,bytea)
        FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.gameplay_revoke_fence_verified(text,text,text,bigint,text,text,bigint,text,text,bigint,timestamptz,text,bytea,bytea)
        FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.gameplay_authoritative_commit_verified(text,text,text,text,text,text,integer,text,text,text,bigint,text,text,bigint,text,text,bigint,bigint,jsonb,jsonb,jsonb,timestamptz,text,bytea,bytea)
        FROM PUBLIC;

    GRANT EXECUTE ON FUNCTION public.gameplay_install_fence_verified(text,text,text,bigint,text,text,bigint,text,bigint,text,text,bigint,timestamptz,jsonb,text,bytea,bytea)
        TO knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_revoke_fence_verified(text,text,text,bigint,text,text,bigint,text,text,bigint,timestamptz,text,bytea,bytea)
        TO knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_authoritative_commit_verified(text,text,text,text,text,text,integer,text,text,text,bigint,text,text,bigint,text,text,bigint,bigint,jsonb,jsonb,jsonb,timestamptz,text,bytea,bytea)
        TO knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    GRANT EXECUTE ON FUNCTION public.gameplay_install_fence(text,text,text,bigint,text,text,bigint,text,bigint,text,text,bigint,timestamptz,jsonb)
        TO knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_revoke_fence(text,text,text,bigint,text,text,bigint,text,text,bigint)
        TO knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_authoritative_commit(text,text,text,text,text,text,integer,text,text,text,bigint,text,text,bigint,text,text,bigint,bigint,jsonb,jsonb,jsonb)
        TO knowcraft_gameplay_runtime;

    REVOKE ALL ON FUNCTION public.gameplay_install_fence_verified(text,text,text,bigint,text,text,bigint,text,bigint,text,text,bigint,timestamptz,jsonb,text,bytea,bytea)
        FROM knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_revoke_fence_verified(text,text,text,bigint,text,text,bigint,text,text,bigint,timestamptz,text,bytea,bytea)
        FROM knowcraft_gameplay_fencer;
    REVOKE ALL ON FUNCTION public.gameplay_authoritative_commit_verified(text,text,text,text,text,text,integer,text,text,text,bigint,text,text,bigint,text,text,bigint,bigint,jsonb,jsonb,jsonb,timestamptz,text,bytea,bytea)
        FROM knowcraft_gameplay_runtime;
    DROP FUNCTION IF EXISTS public.gameplay_authoritative_commit_verified(text,text,text,text,text,text,integer,text,text,text,bigint,text,text,bigint,text,text,bigint,bigint,jsonb,jsonb,jsonb,timestamptz,text,bytea,bytea);
    DROP FUNCTION IF EXISTS public.gameplay_revoke_fence_verified(text,text,text,bigint,text,text,bigint,text,text,bigint,timestamptz,text,bytea,bytea);
    DROP FUNCTION IF EXISTS public.gameplay_install_fence_verified(text,text,text,bigint,text,text,bigint,text,bigint,text,text,bigint,timestamptz,jsonb,text,bytea,bytea);
    DROP FUNCTION IF EXISTS public.gameplay_verify_coordinator_attestation(text,text,text,bigint,text,bigint,text,bigint,timestamptz,text,bytea,bytea);
    DROP TABLE IF EXISTS public.gameplay_coordinator_signing_keys;
    """)
