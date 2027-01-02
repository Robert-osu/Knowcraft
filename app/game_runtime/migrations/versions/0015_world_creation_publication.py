"""Add immutable World Creation versions, Region artifacts, and publication markers.

Revision ID: 0015_world_creation_publication
Revises: 0014_headquarters_assignment_reports
"""
from alembic import op

revision = "0015_world_creation_publication"
down_revision = "0014_headquarters_assignment_reports"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    CREATE TABLE public.world_creation_versions (
        world_id text NOT NULL CHECK (length(btrim(world_id)) BETWEEN 1 AND 120),
        definition_version text NOT NULL CHECK (length(btrim(definition_version)) BETWEEN 1 AND 80),
        layout_id text NOT NULL CHECK (length(btrim(layout_id)) BETWEEN 1 AND 120),
        layout_version text NOT NULL CHECK (length(btrim(layout_version)) BETWEEN 1 AND 80),
        world_seed numeric(20, 0) NOT NULL CHECK (world_seed >= 0 AND world_seed < 18446744073709551616),
        pipeline_version text NOT NULL CHECK (length(btrim(pipeline_version)) BETWEEN 1 AND 80),
        content_catalog_version text NOT NULL CHECK (length(btrim(content_catalog_version)) BETWEEN 1 AND 80),
        definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
        layout jsonb NOT NULL CHECK (jsonb_typeof(layout) = 'object'),
        profiles jsonb NOT NULL CHECK (jsonb_typeof(profiles) = 'object'),
        validation_report jsonb NOT NULL CHECK (jsonb_typeof(validation_report) = 'object'),
        validation_digest char(64) NOT NULL CHECK (validation_digest ~ '^[0-9a-f]{64}$'),
        manifest_digest char(64) NOT NULL CHECK (manifest_digest ~ '^[0-9a-f]{64}$'),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (world_id, definition_version)
    );

    CREATE TABLE public.world_creation_region_artifacts (
        world_id text NOT NULL,
        definition_version text NOT NULL,
        region_id text NOT NULL CHECK (length(btrim(region_id)) BETWEEN 1 AND 160),
        region_x integer NOT NULL,
        region_y integer NOT NULL,
        generation_fingerprint char(64) NOT NULL CHECK (generation_fingerprint ~ '^[0-9a-f]{64}$'),
        schema_version text NOT NULL CHECK (length(btrim(schema_version)) BETWEEN 1 AND 80),
        content_digest char(64) NOT NULL CHECK (content_digest ~ '^[0-9a-f]{64}$'),
        payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (world_id, definition_version, region_id),
        CONSTRAINT fk_world_creation_artifact_version
            FOREIGN KEY (world_id, definition_version)
            REFERENCES public.world_creation_versions (world_id, definition_version)
            ON DELETE RESTRICT
    );

    CREATE INDEX ix_world_creation_artifacts_coordinate
        ON public.world_creation_region_artifacts
           (world_id, definition_version, region_y, region_x);

    CREATE TABLE public.world_creation_publications (
        world_id text NOT NULL,
        definition_version text NOT NULL,
        manifest_digest char(64) NOT NULL CHECK (manifest_digest ~ '^[0-9a-f]{64}$'),
        published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (world_id, definition_version),
        CONSTRAINT fk_world_creation_publication_version
            FOREIGN KEY (world_id, definition_version)
            REFERENCES public.world_creation_versions (world_id, definition_version)
            ON DELETE RESTRICT
    );

    REVOKE ALL ON TABLE
        public.world_creation_versions,
        public.world_creation_region_artifacts,
        public.world_creation_publications
        FROM PUBLIC;

    -- Publisher is a separately provisioned component role. It may append and
    -- verify immutable records but cannot rewrite or remove a published version.
    GRANT SELECT, INSERT ON TABLE
        public.world_creation_versions,
        public.world_creation_region_artifacts,
        public.world_creation_publications
        TO knowcraft_world_publisher;

    -- Region Runtime receives published inputs only; it cannot author or mutate them.
    GRANT SELECT ON TABLE
        public.world_creation_versions,
        public.world_creation_region_artifacts,
        public.world_creation_publications
        TO knowcraft_gameplay_runtime;

    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE
        public.world_creation_versions,
        public.world_creation_region_artifacts,
        public.world_creation_publications
        FROM PUBLIC, knowcraft_world_publisher, knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON TABLE
        public.world_creation_versions,
        public.world_creation_region_artifacts,
        public.world_creation_publications
        FROM knowcraft_world_publisher, knowcraft_gameplay_runtime;
    DROP TABLE IF EXISTS public.world_creation_publications;
    DROP TABLE IF EXISTS public.world_creation_region_artifacts;
    DROP TABLE IF EXISTS public.world_creation_versions;
    """)
