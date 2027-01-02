"""One-shot, least-privilege publisher for the initial World v4.

This command is intended for an isolated Railway test-only publisher service.
It discovers the seed from the currently published World for KNOWCRAFT_WORLD_ID,
generates v4 deterministically, validates the complete 64x64 artifact set, and
publishes through the append-only knowcraft_world_publisher database role.
"""
from __future__ import annotations

import json
import os
import sys

from sqlalchemy import create_engine, text
from sqlalchemy.engine import URL

from . import PostgresWorldRepository, initial_game_world, prepare_terrain_world
from .starting_base_layout import starting_base_clearance_bounds


def _required_env(name: str) -> str:
    value = os.getenv(name, "").strip()
    if not value:
        raise RuntimeError(f"required publisher setting is missing: {name}")
    return value


def main() -> int:
    world_id = _required_env("KNOWCRAFT_WORLD_ID")
    host = _required_env("PGHOST")
    database = _required_env("PGDATABASE")
    password = _required_env("PUBLISHER_LOGIN_PASSWORD")
    dba_username = _required_env("DBA_PGUSER")
    dba_password = _required_env("DBA_PGPASSWORD")
    port = int(os.getenv("PGPORT", "5432"))

    # Provision only the dedicated publisher login; never use the DBA identity
    # for World publication itself. The DBA must explicitly hold CREATEROLE or
    # superuser authority, otherwise this step fails before any World write.
    dba_engine = create_engine(
        URL.create(
            "postgresql+psycopg", username=dba_username, password=dba_password,
            host=host, port=port, database=database,
        ),
        pool_pre_ping=True,
        connect_args={"connect_timeout": 10},
    )
    try:
        try:
            with dba_engine.begin() as connection:
                authority = connection.execute(text("""
                    SELECT r.rolsuper, r.rolcreaterole,
                           EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :role_name) AS role_exists
                      FROM pg_roles AS r
                     WHERE r.rolname = current_user
                """), {"role_name": "knowcraft_world_publisher"}).mappings().one()
                if not (authority["rolsuper"] or authority["rolcreaterole"]):
                    raise RuntimeError("DBA login lacks authority to provision the dedicated publisher role")
                if not authority["role_exists"]:
                    raise RuntimeError("dedicated knowcraft_world_publisher role is not provisioned")
                try:
                    # Keep the password out of SQL text and sanitize any DB error:
                    # SQLAlchemy exceptions may otherwise include bound parameters.
                    connection.execute(
                        text("SELECT set_config('app.world_publisher_password', CAST(:password AS text), true)"),
                        {"password": password},
                    )
                    connection.exec_driver_sql("""
                        DO $publisher$
                        DECLARE new_password text;
                        BEGIN
                            new_password := current_setting('app.world_publisher_password');
                            EXECUTE format(
                                'ALTER ROLE %%I WITH LOGIN PASSWORD %%L',
                                'knowcraft_world_publisher',
                                new_password
                            );
                        END;
                        $publisher$ LANGUAGE plpgsql
                    """)
                except Exception as error:
                    original = getattr(error, "orig", None)
                    diagnostic = getattr(original, "diag", None)
                    sqlstate = getattr(original, "sqlstate", None)
                    message = getattr(diagnostic, "message_primary", None)
                    safe_message = message if isinstance(message, str) else "database rejected the credential update"
                    raise RuntimeError(
                        f"publisher role credential provisioning failed ({type(error).__name__}, "
                        f"SQLSTATE={sqlstate or 'unknown'}): {safe_message}"
                    ) from None
        except RuntimeError:
            raise
        except Exception as error:
            raise RuntimeError(
                f"publisher DBA connection failed ({type(error).__name__})"
            ) from None
    finally:
        dba_engine.dispose()

    url = URL.create(
        "postgresql+psycopg",
        username="knowcraft_world_publisher",
        password=password,
        host=host,
        port=port,
        database=database,
    )
    engine = create_engine(url, pool_pre_ping=True, connect_args={"connect_timeout": 10})
    try:
        with engine.connect() as connection:
            current = connection.execute(
                text("""
                    SELECT v.world_seed, v.definition_version
                      FROM public.world_creation_versions AS v
                      JOIN public.world_creation_publications AS p
                        ON p.world_id = v.world_id
                       AND p.definition_version = v.definition_version
                     WHERE v.world_id = :world_id
                     ORDER BY p.published_at DESC, p.definition_version DESC
                     LIMIT 1
                """),
                {"world_id": world_id},
            ).mappings().first()
        if current is None:
            raise RuntimeError(
                "no published World exists for KNOWCRAFT_WORLD_ID; refusing to guess a seed"
            )
        previous_version = str(current["definition_version"])
        world_seed = int(current["world_seed"])
        if previous_version.isdigit() and int(previous_version) > 4:
            raise RuntimeError(
                f"published World version {previous_version} is newer than requested v4"
            )

        definition, layout, profile = initial_game_world(world_id, world_seed)
        prepared = prepare_terrain_world(
            definition, layout, default_profile=profile,
        )
        if not prepared.validation.is_valid:
            findings = [
                {"code": item.code, "region_id": item.region_id}
                for item in prepared.validation.findings
                if item.severity == "error"
            ]
            raise RuntimeError(
                "World v4 validation failed: " + json.dumps(findings, ensure_ascii=True)
            )

        min_x, min_y, max_x, max_y = starting_base_clearance_bounds()
        clear_count = 0
        for artifact in prepared.artifacts:
            payload = json.loads(artifact.payload_json)
            for tile in payload["tiles"]:
                x, y = tile["world_x"], tile["world_y"]
                if min_x <= x <= max_x and min_y <= y <= max_y:
                    if tile["tile_id"] != "earth" or tile["crystal_anchor"] is not False:
                        raise RuntimeError("clearance invariant failed before publication")
                    clear_count += 1
        expected_clear_count = (max_x - min_x + 1) * (max_y - min_y + 1)
        if clear_count != expected_clear_count:
            raise RuntimeError(
                f"clearance coverage mismatch: {clear_count}/{expected_clear_count}"
            )

        resource_elements = []
        object_elements = []
        for layer in prepared.layer_artifacts:
            elements = json.loads(layer.payload_json)["elements"]
            if layer.layer_kind == "resource":
                resource_elements.extend(elements)
            elif layer.layer_kind == "object":
                object_elements.extend(elements)
        if any(
            min_x <= item["world_x"] <= max_x and min_y <= item["world_y"] <= max_y
            for item in resource_elements
        ):
            raise RuntimeError("resource layer contains an element inside the clear zone")
        expected_objects = {
            ("starting_base:headquarters", 10, 10),
            ("starting_base:terminal", 7, 12),
        }
        actual_objects = {
            (item["element_id"], item["world_x"], item["world_y"])
            for item in object_elements
        }
        if not expected_objects.issubset(actual_objects):
            raise RuntimeError("starting-base object layer is incomplete")

        repository = PostgresWorldRepository(engine)
        manifest = repository.publish(prepared, default_profile=profile)
        snapshot = repository.load_published(world_id, definition.version)
        if (
            snapshot.manifest.digest != manifest.digest
            or len(snapshot.artifacts) != 16
            or len(snapshot.layer_artifacts) != len(prepared.layer_artifacts)
        ):
            raise RuntimeError("published World read-back verification failed")

        print(json.dumps({
            "status": "published_and_verified",
            "world_id": world_id,
            "world_seed": world_seed,
            "previous_version": previous_version,
            "published_version": definition.version,
            "manifest_digest": manifest.digest,
            "regions": len(snapshot.region_artifacts),
            "layers": len(snapshot.layer_artifacts),
            "clearance_bounds": [min_x, min_y, max_x, max_y],
            "clearance_tiles": clear_count,
            "resource_elements": len(resource_elements),
            "object_elements": len(object_elements),
        }, ensure_ascii=True, sort_keys=True))
        return 0
    finally:
        engine.dispose()


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(
            json.dumps({
                "status": "failed",
                "error_type": type(error).__name__,
                "message": str(error),
            }, ensure_ascii=True),
            file=sys.stderr,
        )
        raise
