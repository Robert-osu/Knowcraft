"""Add an append-only consumer projection for Headquarters bot assignment reports.

Revision ID: 0014_headquarters_assignment_reports
Revises: 0013_event_consumer_inbox
"""
from alembic import op

revision = "0014_headquarters_assignment_reports"
down_revision = "0013_event_consumer_inbox"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    CREATE TABLE public.gameplay_headquarters_assignment_reports (
        world_id text NOT NULL CHECK (length(btrim(world_id)) BETWEEN 1 AND 160),
        ownership_unit_id text NOT NULL CHECK (length(btrim(ownership_unit_id)) BETWEEN 1 AND 160),
        assignment_id text NOT NULL CHECK (length(btrim(assignment_id)) BETWEEN 1 AND 160),
        base_id text NOT NULL CHECK (length(btrim(base_id)) BETWEEN 1 AND 160),
        bot_id text NOT NULL CHECK (length(btrim(bot_id)) BETWEEN 1 AND 160),
        task_type text NOT NULL CHECK (length(btrim(task_type)) BETWEEN 1 AND 120),
        status text NOT NULL CHECK (status IN ('completed', 'failed')),
        result jsonb NULL CHECK (result IS NULL OR jsonb_typeof(result) = 'object'),
        error_code text NULL CHECK (error_code IS NULL OR length(btrim(error_code)) BETWEEN 1 AND 160),
        source_event_id text NOT NULL CHECK (length(btrim(source_event_id)) BETWEEN 1 AND 160),
        occurred_at timestamptz NOT NULL,
        received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (world_id, assignment_id),
        CONSTRAINT uq_gameplay_hq_assignment_report_event
            UNIQUE (world_id, source_event_id),
        CONSTRAINT ck_gameplay_hq_assignment_report_error
            CHECK (
                (status = 'completed' AND error_code IS NULL)
                OR (status = 'failed' AND error_code IS NOT NULL)
            )
    );

    CREATE INDEX ix_gameplay_hq_assignment_reports_base
        ON public.gameplay_headquarters_assignment_reports (world_id, base_id, received_at DESC);
    CREATE INDEX ix_gameplay_hq_assignment_reports_bot
        ON public.gameplay_headquarters_assignment_reports (world_id, bot_id, received_at DESC);

    CREATE TABLE public.gameplay_headquarters_assignment_report_conflicts (
        world_id text NOT NULL CHECK (length(btrim(world_id)) BETWEEN 1 AND 160),
        ownership_unit_id text NOT NULL CHECK (length(btrim(ownership_unit_id)) BETWEEN 1 AND 160),
        assignment_id text NOT NULL CHECK (length(btrim(assignment_id)) BETWEEN 1 AND 160),
        existing_event_id text NOT NULL CHECK (length(btrim(existing_event_id)) BETWEEN 1 AND 160),
        conflict_event_id text NOT NULL CHECK (length(btrim(conflict_event_id)) BETWEEN 1 AND 160),
        conflict_event_type text NOT NULL CHECK (length(btrim(conflict_event_type)) BETWEEN 1 AND 160),
        reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 200),
        occurred_at timestamptz NOT NULL,
        received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (world_id, conflict_event_id)
    );

    CREATE INDEX ix_gameplay_hq_assignment_report_conflicts_assignment
        ON public.gameplay_headquarters_assignment_report_conflicts
           (world_id, assignment_id, received_at DESC);

    REVOKE ALL ON TABLE public.gameplay_headquarters_assignment_reports FROM PUBLIC;
    REVOKE ALL ON TABLE public.gameplay_headquarters_assignment_report_conflicts FROM PUBLIC;
    REVOKE ALL ON TABLE public.gameplay_headquarters_assignment_reports,
        public.gameplay_headquarters_assignment_report_conflicts
        FROM knowcraft_gameplay_runtime, knowcraft_gameplay_fencer,
             knowcraft_gameplay_reconciler, knowcraft_gameplay_runtime_login,
             knowcraft_gameplay_fencer_login;
    GRANT SELECT, INSERT ON TABLE public.gameplay_headquarters_assignment_reports,
        public.gameplay_headquarters_assignment_report_conflicts
        TO knowcraft_gameplay_event_consumer;
    """)
    

def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON TABLE public.gameplay_headquarters_assignment_reports,
        public.gameplay_headquarters_assignment_report_conflicts
        FROM knowcraft_gameplay_event_consumer;
    DROP TABLE IF EXISTS public.gameplay_headquarters_assignment_report_conflicts;
    DROP TABLE IF EXISTS public.gameplay_headquarters_assignment_reports;
    """)
