"""Add a restricted Inbox ledger for idempotent downstream consumers.

Revision ID: 0013_event_consumer_inbox
Revises: 0012_operator_command_reconciliation
"""
from alembic import op

revision = "0013_event_consumer_inbox"
down_revision = "0012_operator_command_reconciliation"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    DO $$
    DECLARE
        r record;
    BEGIN
        SELECT * INTO r FROM pg_roles
         WHERE rolname = 'knowcraft_gameplay_event_consumer';
        IF NOT FOUND THEN
            RAISE EXCEPTION
                'DBA must pre-create NOLOGIN role knowcraft_gameplay_event_consumer';
        END IF;
        IF r.rolcanlogin OR r.rolsuper OR r.rolcreaterole OR r.rolbypassrls THEN
            RAISE EXCEPTION
                'knowcraft_gameplay_event_consumer must be NOLOGIN, non-superuser, '
                'without CREATEROLE or BYPASSRLS';
        END IF;
        IF EXISTS (
            SELECT 1 FROM pg_auth_members m
            WHERE m.member = (SELECT oid FROM pg_roles
                               WHERE rolname = 'knowcraft_gameplay_event_consumer')
        ) OR EXISTS (
            SELECT 1 FROM pg_auth_members m
            JOIN pg_roles member_role ON member_role.oid = m.member
            WHERE m.roleid = (SELECT oid FROM pg_roles
                               WHERE rolname = 'knowcraft_gameplay_event_consumer')
              AND member_role.rolname IN (
                  'knowcraft_gameplay_runtime_login', 'knowcraft_gameplay_fencer_login',
                  'knowcraft_gameplay_reconciler'
              )
        ) THEN
            RAISE EXCEPTION
                'event consumer role must not inherit gameplay runtime/fencer/reconciler authority';
        END IF;
    END
    $$;

    CREATE TABLE public.gameplay_event_inbox (
        consumer_id text NOT NULL CHECK (length(btrim(consumer_id)) BETWEEN 1 AND 160),
        event_id text NOT NULL CHECK (length(btrim(event_id)) BETWEEN 1 AND 160),
        event_type text NOT NULL CHECK (length(btrim(event_type)) BETWEEN 1 AND 160),
        event_digest char(64) NOT NULL CHECK (event_digest ~ '^[0-9a-f]{64}$'),
        status text NOT NULL CHECK (status IN ('processing', 'processed')),
        received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        processed_at timestamptz NULL,
        PRIMARY KEY (consumer_id, event_id),
        CONSTRAINT ck_gameplay_event_inbox_processed_at
            CHECK (
                (status = 'processing' AND processed_at IS NULL)
                OR (status = 'processed' AND processed_at IS NOT NULL)
            )
    );

    CREATE INDEX ix_gameplay_event_inbox_processed_at
        ON public.gameplay_event_inbox (processed_at);

    REVOKE ALL ON TABLE public.gameplay_event_inbox FROM PUBLIC;
    REVOKE ALL ON TABLE public.gameplay_event_inbox
        FROM knowcraft_gameplay_runtime, knowcraft_gameplay_fencer,
             knowcraft_gameplay_reconciler;
    GRANT SELECT, INSERT ON TABLE public.gameplay_event_inbox
        TO knowcraft_gameplay_event_consumer;
    GRANT UPDATE (status, processed_at) ON TABLE public.gameplay_event_inbox
        TO knowcraft_gameplay_event_consumer;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON TABLE public.gameplay_event_inbox
        FROM knowcraft_gameplay_event_consumer;
    DROP TABLE IF EXISTS public.gameplay_event_inbox;
    """)
