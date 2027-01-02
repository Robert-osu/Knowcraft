"""Immutable PostgreSQL publication and read boundary for generated Worlds.

ROLE: persist validated World definitions and Region artifacts, then expose only
published, digest-verified snapshots to Region Runtime.
FLOW: PreparedTerrainWorld (terrain + selected layers) -> validate exact coverage -> one publication transaction
-> digest-verified read-only published snapshot; no generation or gameplay writes occur here.
LEVELS: L1 World Creation publication; L2 PostgreSQL repository; L3 immutable rows,
manifest binding, idempotent publication, and read verification.
STATUS: SOURCE IMPLEMENTED — requires migrations 0015–0016 and the separately provisioned
publisher/runtime roles before use. Runtime bootstrap consumes the verified layer snapshot.
LIMITS: this repository does not create database roles, run migrations, generate
terrain, establish Region ownership, or mutate gameplay state.
"""
from __future__ import annotations

from dataclasses import dataclass
import json
from typing import Any, Mapping

from sqlalchemy import Engine, text

from .contracts import (
    RegionArtifact,
    RegionCoordinate,
    RegionGenerationProfile,
    RegionLayout,
    RegionPlacementSpec,
    WorldDefinition,
    WorldLifecycleState,
    WorldManifest,
    canonical_json,
)
from .layers import RegionLayerArtifact
from .validator import validate_world
from .terrain_world import PreparedTerrainWorld


class WorldPublicationError(RuntimeError):
    """A World cannot be safely persisted, published, or loaded."""


@dataclass(frozen=True, slots=True)
class PublishedWorldSnapshot:
    """Verified immutable inputs and initial Region artifacts for Runtime bootstrap."""

    manifest: WorldManifest
    definition: WorldDefinition
    layout: RegionLayout
    default_profile: RegionGenerationProfile
    region_profiles: Mapping[str, RegionGenerationProfile]
    validation_report: Mapping[str, Any]
    artifacts: tuple[RegionArtifact, ...]
    layer_artifacts: tuple[RegionLayerArtifact, ...] = ()


def _profile_payload(profile: RegionGenerationProfile) -> dict[str, Any]:
    return {
        "profile_id": profile.profile_id,
        "version": profile.version,
        "generator_id": profile.generator_id,
        "generator_version": profile.generator_version,
        "parameters_json": profile.parameters_json,
        "module_versions": [list(item) for item in profile.module_versions],
    }


def _definition_payload(definition: WorldDefinition) -> dict[str, Any]:
    return {
        "world_id": definition.world_id,
        "version": definition.version,
        "world_seed": definition.world_seed,
        "layout_id": definition.layout_id,
        "layout_version": definition.layout_version,
        "default_profile_id": definition.default_profile_id,
        "default_profile_version": definition.default_profile_version,
        "pipeline_version": definition.pipeline_version,
        "content_catalog_version": definition.content_catalog_version,
    }


def _layout_payload(layout: RegionLayout) -> dict[str, Any]:
    return {
        "layout_id": layout.layout_id,
        "version": layout.version,
        "region_width_tiles": layout.region_width_tiles,
        "region_height_tiles": layout.region_height_tiles,
        "regions": [
            {
                "region_id": item.region_id,
                "x": item.coordinate.x,
                "y": item.coordinate.y,
            }
            for item in layout.regions
        ],
    }


def _report_payload(report: Any) -> dict[str, Any]:
    return {
        "world_id": report.world_id,
        "layout_id": report.layout_id,
        "layout_version": report.layout_version,
        "definition_version": report.definition_version,
        "world_seed": report.world_seed,
        "pipeline_version": report.pipeline_version,
        "content_catalog_version": report.content_catalog_version,
        "region_width_tiles": report.region_width_tiles,
        "region_height_tiles": report.region_height_tiles,
        "expected_region_count": report.expected_region_count,
        "accepted_artifact_digests": [list(item) for item in report.accepted_artifact_digests],
        "accepted_layer_artifact_digests": [list(item) for item in report.accepted_layer_artifact_digests],
        "accepted_generation_fingerprints": [
            list(item) for item in report.accepted_generation_fingerprints
        ],
        "findings": [
            {
                "code": item.code,
                "severity": item.severity,
                "message": item.message,
                "region_id": item.region_id,
            }
            for item in report.findings
        ],
        "report_digest": report.report_digest,
        "status": report.status,
    }


class PostgresWorldRepository:
    """Trusted publisher plus read-only bootstrap access over the World Creation schema.

    Supply an Engine whose principal has SELECT/INSERT on World Creation relations
    for publish(). Runtime may call load_published() through its restricted gameplay
    Engine, which has SELECT-only grants on these relations. This adapter never
    performs gameplay-state writes or accepts a fencer session.
    """

    def __init__(self, engine: Engine) -> None:
        if not isinstance(engine, Engine):
            raise TypeError("engine must be a SQLAlchemy Engine")
        self._engine = engine

    def publish(
        self,
        prepared: PreparedTerrainWorld,
        *,
        default_profile: RegionGenerationProfile,
        region_profiles: Mapping[str, RegionGenerationProfile] | None = None,
    ) -> WorldManifest:
        """Persist and publish a validated terrain-only World atomically and idempotently."""
        if not isinstance(prepared, PreparedTerrainWorld):
            raise TypeError("prepared must be a PreparedTerrainWorld")
        if not prepared.validation.is_valid:
            raise WorldPublicationError("invalid WorldValidationReport cannot be published")
        if not isinstance(default_profile, RegionGenerationProfile):
            raise TypeError("default_profile must be a RegionGenerationProfile")
        profiles = {} if region_profiles is None else dict(region_profiles)
        verified_report = validate_world(
            prepared.definition,
            prepared.layout,
            prepared.artifacts,
            default_profile=default_profile,
            region_profiles=profiles,
            layer_artifacts=prepared.layer_artifacts,
        )
        if (
            not verified_report.is_valid
            or verified_report.report_digest != prepared.validation.report_digest
        ):
            raise WorldPublicationError("prepared World validation report does not match its inputs")
        expected_ids = {item.region_id for item in prepared.layout.regions}
        if set(profiles) - expected_ids:
            raise WorldPublicationError("profile override references an unknown Region")

        artifacts_by_id = {item.region_id: item for item in prepared.artifacts}
        if len(artifacts_by_id) != len(prepared.artifacts) or set(artifacts_by_id) != expected_ids:
            raise WorldPublicationError("artifact set does not exactly cover the planned Regions")
        for region in prepared.layout.regions:
            artifact = artifacts_by_id[region.region_id]
            if (
                artifact.world_id != prepared.definition.world_id
                or artifact.coordinate != region.coordinate
                or not artifact.verify_digest()
            ):
                raise WorldPublicationError(
                    f"artifact identity or digest verification failed: {region.region_id}"
                )

        accepted = dict(prepared.validation.accepted_artifact_digests)
        if accepted != {key: value.content_digest for key, value in artifacts_by_id.items()}:
            raise WorldPublicationError("validation report artifact digests do not match inputs")

        manifest = WorldManifest(
            world_id=prepared.definition.world_id,
            definition_version=prepared.definition.version,
            layout_id=prepared.layout.layout_id,
            layout_version=prepared.layout.version,
            world_seed=prepared.definition.world_seed,
            pipeline_version=prepared.definition.pipeline_version,
            content_catalog_version=prepared.definition.content_catalog_version,
            region_artifact_digests=tuple(
                (region_id, artifact.content_digest)
                for region_id, artifact in artifacts_by_id.items()
            ),
            region_layer_artifact_digests=tuple(
                (layer.region_id, layer.layer_id, layer.content_digest)
                for layer in prepared.layer_artifacts
            ),
            lifecycle_state=WorldLifecycleState.PUBLISHED,
        )
        definition_json = canonical_json(_definition_payload(prepared.definition))
        layout_json = canonical_json(_layout_payload(prepared.layout))
        profiles_json = canonical_json({
            "default": _profile_payload(default_profile),
            "regions": {key: _profile_payload(value) for key, value in sorted(profiles.items())},
        })
        report_json = canonical_json(_report_payload(prepared.validation))
        layers_by_identity = {(item.region_id, item.layer_id): item for item in prepared.layer_artifacts}
        if len(layers_by_identity) != len(prepared.layer_artifacts):
            raise WorldPublicationError("duplicate Region/layer artifact identities")
        expected_layer_digests = {(r, layer): digest for r, layer, digest in manifest.region_layer_artifact_digests}
        if expected_layer_digests != {key: value.content_digest for key, value in layers_by_identity.items()}:
            raise WorldPublicationError("manifest layer digests do not match prepared layer artifacts")

        with self._engine.begin() as connection:
            # Serialize publishers for this immutable World version without
            # requiring UPDATE privilege on append-only publication tables.
            # SELECT FOR UPDATE would violate the publisher's least-privilege
            # contract because PostgreSQL requires UPDATE for row locking.
            connection.execute(
                text("""
                    SELECT pg_advisory_xact_lock(
                        hashtextextended(:lock_key, 0)
                    )
                """),
                {"lock_key": f"{manifest.world_id}:{manifest.definition_version}"},
            )
            connection.execute(
                text("""
                    INSERT INTO public.world_creation_versions
                        (world_id, definition_version, layout_id, layout_version,
                         world_seed, pipeline_version, content_catalog_version,
                         definition, layout, profiles, validation_report,
                         validation_digest, manifest_digest)
                    VALUES
                        (:world_id, :definition_version, :layout_id, :layout_version,
                         :world_seed, :pipeline_version, :content_catalog_version,
                         CAST(:definition AS jsonb), CAST(:layout AS jsonb),
                         CAST(:profiles AS jsonb), CAST(:report AS jsonb),
                         :validation_digest, :manifest_digest)
                    ON CONFLICT (world_id, definition_version) DO NOTHING
                """),
                {
                    "world_id": manifest.world_id,
                    "definition_version": manifest.definition_version,
                    "layout_id": manifest.layout_id,
                    "layout_version": manifest.layout_version,
                    "world_seed": manifest.world_seed,
                    "pipeline_version": manifest.pipeline_version,
                    "content_catalog_version": manifest.content_catalog_version,
                    "definition": definition_json,
                    "layout": layout_json,
                    "profiles": profiles_json,
                    "report": report_json,
                    "validation_digest": prepared.validation.report_digest,
                    "manifest_digest": manifest.digest,
                },
            )
            stored = connection.execute(
                text("""
                    SELECT manifest_digest, validation_digest
                      FROM public.world_creation_versions
                     WHERE world_id = :world_id AND definition_version = :version
                """),
                {"world_id": manifest.world_id, "version": manifest.definition_version},
            ).mappings().one()
            if (
                stored["manifest_digest"] != manifest.digest
                or stored["validation_digest"] != prepared.validation.report_digest
            ):
                raise WorldPublicationError(
                    "World version already exists with different immutable inputs"
                )

            for region in prepared.layout.regions:
                artifact = artifacts_by_id[region.region_id]
                connection.execute(
                    text("""
                        INSERT INTO public.world_creation_region_artifacts
                            (world_id, definition_version, region_id, region_x, region_y,
                             generation_fingerprint, schema_version, content_digest, payload)
                        VALUES
                            (:world_id, :version, :region_id, :region_x, :region_y,
                             :fingerprint, :schema_version, :content_digest,
                             CAST(:payload AS jsonb))
                        ON CONFLICT (world_id, definition_version, region_id) DO NOTHING
                    """),
                    {
                        "world_id": manifest.world_id,
                        "version": manifest.definition_version,
                        "region_id": artifact.region_id,
                        "region_x": artifact.coordinate.x,
                        "region_y": artifact.coordinate.y,
                        "fingerprint": artifact.generation_fingerprint,
                        "schema_version": artifact.schema_version,
                        "content_digest": artifact.content_digest,
                        "payload": artifact.payload_json,
                    },
                )
                stored_artifact = connection.execute(
                    text("""
                        SELECT region_x, region_y, generation_fingerprint,
                               schema_version, content_digest, payload::text AS payload
                          FROM public.world_creation_region_artifacts
                         WHERE world_id = :world_id
                           AND definition_version = :version
                           AND region_id = :region_id
                    """),
                    {
                        "world_id": manifest.world_id,
                        "version": manifest.definition_version,
                        "region_id": artifact.region_id,
                    },
                ).mappings().one()
                if (
                    stored_artifact["region_x"] != artifact.coordinate.x
                    or stored_artifact["region_y"] != artifact.coordinate.y
                    or stored_artifact["generation_fingerprint"] != artifact.generation_fingerprint
                    or stored_artifact["schema_version"] != artifact.schema_version
                    or stored_artifact["content_digest"] != artifact.content_digest
                    or json.loads(stored_artifact["payload"]) != json.loads(artifact.payload_json)
                ):
                    raise WorldPublicationError(
                        f"immutable Region artifact conflict: {artifact.region_id}"
                    )

            for layer in prepared.layer_artifacts:
                connection.execute(
                    text("""
                        INSERT INTO public.world_creation_region_layers
                            (world_id, definition_version, region_id, layer_id, layer_version,
                             layer_kind, region_x, region_y, seed, generation_fingerprint,
                             schema_version, content_digest, payload)
                        VALUES
                            (:world_id, :version, :region_id, :layer_id, :layer_version,
                             :layer_kind, :region_x, :region_y, :seed, :fingerprint,
                             :schema_version, :content_digest, CAST(:payload AS jsonb))
                        ON CONFLICT (world_id, definition_version, region_id, layer_id) DO NOTHING
                    """),
                    {
                        "world_id": manifest.world_id, "version": manifest.definition_version,
                        "region_id": layer.region_id, "layer_id": layer.layer_id,
                        "layer_version": layer.layer_version, "layer_kind": layer.layer_kind,
                        "region_x": layer.region_x, "region_y": layer.region_y,
                        "seed": layer.seed, "fingerprint": layer.generation_fingerprint,
                        "schema_version": layer.schema_version, "content_digest": layer.content_digest,
                        "payload": layer.payload_json,
                    },
                )
                stored_layer = connection.execute(
                    text("""
                        SELECT layer_version, layer_kind, region_x, region_y, seed,
                               generation_fingerprint, schema_version, content_digest,
                               payload::text AS payload
                          FROM public.world_creation_region_layers
                         WHERE world_id = :world_id AND definition_version = :version
                           AND region_id = :region_id AND layer_id = :layer_id
                    """),
                    {"world_id": manifest.world_id, "version": manifest.definition_version,
                     "region_id": layer.region_id, "layer_id": layer.layer_id},
                ).mappings().one()
                if (
                    stored_layer["layer_version"] != layer.layer_version
                    or stored_layer["layer_kind"] != layer.layer_kind
                    or stored_layer["region_x"] != layer.region_x
                    or stored_layer["region_y"] != layer.region_y
                    or int(stored_layer["seed"]) != layer.seed
                    or stored_layer["generation_fingerprint"] != layer.generation_fingerprint
                    or stored_layer["schema_version"] != layer.schema_version
                    or stored_layer["content_digest"] != layer.content_digest
                    or json.loads(stored_layer["payload"]) != json.loads(layer.payload_json)
                ):
                    raise WorldPublicationError(
                        f"immutable Region layer conflict: {layer.region_id}/{layer.layer_id}"
                    )

            connection.execute(
                text("""
                    INSERT INTO public.world_creation_publications
                        (world_id, definition_version, manifest_digest)
                    VALUES (:world_id, :version, :manifest_digest)
                    ON CONFLICT (world_id, definition_version) DO NOTHING
                """),
                {
                    "world_id": manifest.world_id,
                    "version": manifest.definition_version,
                    "manifest_digest": manifest.digest,
                },
            )
            published = connection.execute(
                text("""
                    SELECT manifest_digest
                      FROM public.world_creation_publications
                     WHERE world_id = :world_id AND definition_version = :version
                """),
                {"world_id": manifest.world_id, "version": manifest.definition_version},
            ).scalar_one()
            if published != manifest.digest:
                raise WorldPublicationError("published manifest digest conflicts with this version")

        return manifest

    def load_published(self, world_id: str, definition_version: str | None = None) -> PublishedWorldSnapshot:
        """Load one published version and verify its complete manifest/artifact set."""
        if not isinstance(world_id, str) or not world_id.strip():
            raise ValueError("world_id is required")
        params: dict[str, Any] = {"world_id": world_id.strip()}
        version_filter = ""
        if definition_version is not None:
            if not isinstance(definition_version, str) or not definition_version.strip():
                raise ValueError("definition_version must be non-empty when supplied")
            params["version"] = definition_version.strip()
            version_filter = "AND p.definition_version = :version"

        with self._engine.connect() as connection:
            version = connection.execute(
                text(f"""
                    SELECT v.*, p.manifest_digest AS published_manifest_digest
                      FROM public.world_creation_publications p
                      JOIN public.world_creation_versions v
                        ON v.world_id = p.world_id
                       AND v.definition_version = p.definition_version
                     WHERE p.world_id = :world_id {version_filter}
                     ORDER BY p.published_at DESC, p.definition_version DESC
                     LIMIT 1
                """),
                params,
            ).mappings().first()
            if version is None:
                raise WorldPublicationError("published World version was not found")
            rows = connection.execute(
                text("""
                    SELECT region_id, region_x, region_y, generation_fingerprint,
                           schema_version, content_digest, payload::text AS payload
                      FROM public.world_creation_region_artifacts
                     WHERE world_id = :world_id AND definition_version = :version
                     ORDER BY region_y, region_x, region_id
                """),
                {"world_id": world_id.strip(), "version": version["definition_version"]},
            ).mappings().all()
            layer_rows = connection.execute(
                text("""
                    SELECT region_id, layer_id, layer_version, layer_kind, region_x, region_y,
                           seed, generation_fingerprint, schema_version, content_digest,
                           payload::text AS payload
                      FROM public.world_creation_region_layers
                     WHERE world_id = :world_id AND definition_version = :version
                     ORDER BY region_y, region_x, layer_id
                """),
                {"world_id": world_id.strip(), "version": version["definition_version"]},
            ).mappings().all()

        try:
            definition_data = version["definition"]
            layout_data = version["layout"]
            profiles_data = version["profiles"]
            report_data = version["validation_report"]
            definition = WorldDefinition(**definition_data)
            layout = RegionLayout(
                layout_id=layout_data["layout_id"],
                version=layout_data["version"],
                region_width_tiles=layout_data["region_width_tiles"],
                region_height_tiles=layout_data["region_height_tiles"],
                regions=tuple(
                    RegionPlacementSpec(
                        region_id=item["region_id"],
                        coordinate=RegionCoordinate(item["x"], item["y"]),
                    )
                    for item in layout_data["regions"]
                ),
            )
            def restore_profile(value: Mapping[str, Any]) -> RegionGenerationProfile:
                data = dict(value)
                data["module_versions"] = tuple(tuple(item) for item in data.get("module_versions", ()))
                return RegionGenerationProfile(**data)

            default_profile = restore_profile(profiles_data["default"])
            region_profiles = {
                key: restore_profile(value)
                for key, value in profiles_data["regions"].items()
            }
            artifacts = tuple(
                RegionArtifact(
                    world_id=world_id.strip(),
                    region_id=row["region_id"],
                    coordinate=RegionCoordinate(row["region_x"], row["region_y"]),
                    generation_fingerprint=row["generation_fingerprint"],
                    schema_version=row["schema_version"],
                    payload_json=canonical_json(json.loads(row["payload"])),
                    content_digest=row["content_digest"],
                )
                for row in rows
            )
            layer_artifacts = tuple(
                RegionLayerArtifact(
                    world_id=world_id.strip(), region_id=row["region_id"],
                    region_x=row["region_x"], region_y=row["region_y"],
                    layer_id=row["layer_id"], layer_version=row["layer_version"],
                    layer_kind=row["layer_kind"], schema_version=row["schema_version"],
                    seed=int(row["seed"]), generation_fingerprint=row["generation_fingerprint"],
                    payload_json=canonical_json(json.loads(row["payload"])),
                    content_digest=row["content_digest"],
                )
                for row in layer_rows
            )
            manifest = WorldManifest(
                world_id=definition.world_id,
                definition_version=definition.version,
                layout_id=layout.layout_id,
                layout_version=layout.version,
                world_seed=definition.world_seed,
                pipeline_version=definition.pipeline_version,
                content_catalog_version=definition.content_catalog_version,
                region_artifact_digests=tuple(
                    (item.region_id, item.content_digest) for item in artifacts
                ),
                region_layer_artifact_digests=tuple(
                    (item.region_id, item.layer_id, item.content_digest) for item in layer_artifacts
                ),
                lifecycle_state=WorldLifecycleState.PUBLISHED,
            )
        except (KeyError, TypeError, ValueError, json.JSONDecodeError) as exc:
            raise WorldPublicationError("published World snapshot is malformed") from exc

        expected_ids = {item.region_id for item in layout.regions}
        verified_report = validate_world(
            definition,
            layout,
            artifacts,
            default_profile=default_profile,
            region_profiles=region_profiles,
            layer_artifacts=layer_artifacts,
        )
        if (
            definition.world_id != world_id.strip()
            or definition.version != version["definition_version"]
            or set(item.region_id for item in artifacts) != expected_ids
            or len(artifacts) != len(expected_ids)
            or not all(item.verify_digest() for item in artifacts)
            or len(layer_artifacts) != len(manifest.region_layer_artifact_digests)
            or {(r, layer): digest for r, layer, digest in manifest.region_layer_artifact_digests}
               != {(item.region_id, item.layer_id): item.content_digest for item in layer_artifacts}
            or version["published_manifest_digest"] != manifest.digest
            or version["manifest_digest"] != manifest.digest
            or version["validation_digest"] != report_data.get("report_digest")
            or report_data.get("status") != "valid"
            or not verified_report.is_valid
            or verified_report.report_digest != report_data.get("report_digest")
        ):
            raise WorldPublicationError("published World manifest, validation report, or artifact verification failed")

        digest_map = dict(manifest.region_artifact_digests)
        if any(digest_map.get(item.region_id) != item.content_digest for item in artifacts):
            raise WorldPublicationError("published Region artifact digest does not match manifest")

        return PublishedWorldSnapshot(
            manifest=manifest,
            definition=definition,
            layout=layout,
            default_profile=default_profile,
            region_profiles=region_profiles,
            validation_report=report_data,
            artifacts=artifacts,
            layer_artifacts=layer_artifacts,
        )
