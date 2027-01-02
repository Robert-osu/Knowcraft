"""Persist immutable versioned World Creation Region layers.

Revision ID: 0016_world_creation_region_layers
Revises: 0015_world_creation_publication
"""
from alembic import op

revision = "0016_world_creation_region_layers"
down_revision = "0015_world_creation_publication"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    CREATE TABLE public.world_creation_region_layers (
        world_id text NOT NULL,
        definition_version text NOT NULL,
        region_id text NOT NULL CHECK (length(btrim(region_id)) BETWEEN 1 AND 160),
        layer_id text NOT NULL CHECK (length(btrim(layer_id)) BETWEEN 1 AND 160),
        layer_version text NOT NULL CHECK (length(btrim(layer_version)) BETWEEN 1 AND 80),
        layer_kind text NOT NULL CHECK (layer_kind IN ('resource', 'object')),
        region_x integer NOT NULL,
        region_y integer NOT NULL,
        seed numeric(20, 0) NOT NULL CHECK (seed >= 0 AND seed < 18446744073709551616),
        generation_fingerprint char(64) NOT NULL CHECK (generation_fingerprint ~ '^[0-9a-f]{64}$'),
        schema_version text NOT NULL CHECK (length(btrim(schema_version)) BETWEEN 1 AND 80),
        content_digest char(64) NOT NULL CHECK (content_digest ~ '^[0-9a-f]{64}$'),
        payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (world_id, definition_version, region_id, layer_id),
        CONSTRAINT fk_world_creation_layer_version
            FOREIGN KEY (world_id, definition_version)
            REFERENCES public.world_creation_versions (world_id, definition_version)
            ON DELETE RESTRICT,
        CONSTRAINT fk_world_creation_layer_region_artifact
            FOREIGN KEY (world_id, definition_version, region_id)
            REFERENCES public.world_creation_region_artifacts
                (world_id, definition_version, region_id)
            ON DELETE RESTRICT
    );

    CREATE INDEX ix_world_creation_layers_coordinate
        ON public.world_creation_region_layers
           (world_id, definition_version, region_y, region_x, layer_id);

    REVOKE ALL ON TABLE public.world_creation_region_layers FROM PUBLIC;
    GRANT SELECT, INSERT ON TABLE public.world_creation_region_layers TO knowcraft_world_publisher;
    GRANT SELECT ON TABLE public.world_creation_region_layers TO knowcraft_gameplay_runtime;
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.world_creation_region_layers
        FROM PUBLIC, knowcraft_world_publisher, knowcraft_gameplay_runtime;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON TABLE public.world_creation_region_layers
        FROM knowcraft_world_publisher, knowcraft_gameplay_runtime;
    DROP TABLE IF EXISTS public.world_creation_region_layers;
    """)
