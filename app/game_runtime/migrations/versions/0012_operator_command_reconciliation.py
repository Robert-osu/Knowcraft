"""Add an audited, operator-only resolution path for ambiguous command receipts.

Revision ID: 0012_operator_command_reconciliation
Revises: 0011_coordinator_ed25519_db
"""
from alembic import op

revision = "0012_operator_command_reconciliation"
down_revision = "0011_coordinator_ed25519_db"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    DO $$
    DECLARE
        r record;
    BEGIN
        SELECT * INTO r FROM pg_roles
         WHERE rolname = 'knowcraft_gameplay_reconciler';
        IF NOT FOUND THEN
            RAISE EXCEPTION
                'DBA must pre-create NOLOGIN role knowcraft_gameplay_reconciler';
        END IF;
        IF r.rolcanlogin OR r.rolsuper OR r.rolcreaterole OR r.rolbypassrls THEN
            RAISE EXCEPTION
                'knowcraft_gameplay_reconciler must be NOLOGIN, non-superuser, '
                'without CREATEROLE or BYPASSRLS';
        END IF;
    END
    $$;

    CREATE TABLE public.gameplay_command_reconciliations (
        reconciliation_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        world_id text NOT NULL,
        source_id text NOT NULL,
        command_id text NOT NULL,
        semantic_fingerprint text NOT NULL,
        ownership_unit_id text NOT NULL,
        decision text NOT NULL CHECK (decision IN ('REQUEUE', 'FAIL')),
        operator_db_role text NOT NULL,
        reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 20 AND 2000),
        previous_status text NOT NULL CHECK (previous_status = 'executing'),
        resulting_status text NOT NULL CHECK (resulting_status IN ('queued', 'failed')),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        CONSTRAINT fk_gameplay_reconciliation_receipt
            FOREIGN KEY (world_id, source_id, command_id)
            REFERENCES public.gameplay_command_receipts
                (world_id, source_id, command_id)
            ON DELETE RESTRICT
    );

    CREATE INDEX ix_gameplay_command_reconciliations_identity
        ON public.gameplay_command_reconciliations
            (world_id, source_id, command_id, reconciliation_id DESC);

    REVOKE ALL ON TABLE public.gameplay_command_reconciliations FROM PUBLIC;
    REVOKE ALL ON TABLE public.gameplay_command_reconciliations
        FROM knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    GRANT SELECT, INSERT ON TABLE public.gameplay_command_reconciliations
        TO knowcraft_gameplay_reconciler;
    GRANT USAGE, SELECT ON SEQUENCE
        public.gameplay_command_reconciliations_reconciliation_id_seq
        TO knowcraft_gameplay_reconciler;

    CREATE OR REPLACE FUNCTION public.gameplay_reconcile_command(
        p_world_id text,
        p_source_id text,
        p_command_id text,
        p_semantic_fingerprint text,
        p_decision text,
        p_reason text
    ) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $fn$
    DECLARE
        r public.gameplay_command_receipts%ROWTYPE;
        target_status text;
        operator_role text := session_user;
        reconciliation_id bigint;
    BEGIN
        IF NOT pg_has_role(session_user, 'knowcraft_gameplay_reconciler', 'member') THEN
            RAISE EXCEPTION 'operator reconciliation role required';
        END IF;
        IF p_decision NOT IN ('REQUEUE', 'FAIL') THEN
            RAISE EXCEPTION 'decision must be REQUEUE or FAIL';
        END IF;
        IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 20 AND 2000 THEN
            RAISE EXCEPTION 'a 20..2000 character reconciliation reason is required';
        END IF;

        SELECT * INTO r
          FROM public.gameplay_command_receipts
         WHERE world_id = p_world_id
           AND source_id = p_source_id
           AND command_id = p_command_id
         FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'command receipt does not exist';
        END IF;
        IF r.semantic_fingerprint <> p_semantic_fingerprint THEN
            RAISE EXCEPTION 'command semantic fingerprint mismatch';
        END IF;
        IF r.ownership_unit_id IS NULL THEN
            RAISE EXCEPTION 'legacy unscoped receipt requires a separate migration procedure';
        END IF;
        IF r.status <> 'executing' THEN
            RAISE EXCEPTION 'only EXECUTING receipts can be reconciled; current status: %', r.status;
        END IF;

        target_status := CASE p_decision
            WHEN 'REQUEUE' THEN 'queued'
            ELSE 'failed'
        END;

        UPDATE public.gameplay_command_receipts
           SET status = target_status,
               error_code = CASE WHEN target_status = 'failed'
                                 THEN 'operator_reconciled_failed' ELSE NULL END,
               completed_at = CASE WHEN target_status = 'failed'
                                   THEN clock_timestamp() ELSE NULL END
         WHERE world_id = p_world_id
           AND source_id = p_source_id
           AND command_id = p_command_id
           AND semantic_fingerprint = p_semantic_fingerprint
           AND status = 'executing';
        IF NOT FOUND THEN
            RAISE EXCEPTION 'receipt changed while reconciliation was being applied';
        END IF;

        INSERT INTO public.gameplay_command_reconciliations (
            world_id, source_id, command_id, semantic_fingerprint,
            ownership_unit_id, decision, operator_db_role, reason,
            previous_status, resulting_status
        ) VALUES (
            r.world_id, r.source_id, r.command_id, r.semantic_fingerprint,
            r.ownership_unit_id, p_decision, operator_role, btrim(p_reason),
            'executing', target_status
        ) RETURNING reconciliation_id INTO reconciliation_id;

        RETURN jsonb_build_object(
            'reconciliation_id', reconciliation_id,
            'world_id', r.world_id,
            'ownership_unit_id', r.ownership_unit_id,
            'source_id', r.source_id,
            'command_id', r.command_id,
            'decision', p_decision,
            'status', target_status,
            'operator_db_role', operator_role
        );
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.gameplay_reconcile_command(text,text,text,text,text,text)
        FROM PUBLIC, knowcraft_gameplay_runtime, knowcraft_gameplay_fencer;
    GRANT EXECUTE ON FUNCTION public.gameplay_reconcile_command(text,text,text,text,text,text)
        TO knowcraft_gameplay_reconciler;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON FUNCTION public.gameplay_reconcile_command(text,text,text,text,text,text)
        FROM knowcraft_gameplay_reconciler;
    DROP FUNCTION IF EXISTS public.gameplay_reconcile_command(text,text,text,text,text,text);
    DROP TABLE IF EXISTS public.gameplay_command_reconciliations;
    """)
