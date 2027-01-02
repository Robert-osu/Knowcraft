"""Deterministic, side-effect-free validation of independently generated Regions.
ROLE: gate local Region artifacts and exact World coverage before persistence/publication.
FLOW: definition + layout + profiles + artifacts -> identity/provenance/integrity checks
      -> canonical immutable validation report.
LEVELS: L1 World Creation; L2 world validation; L3 coverage, local bounds, provenance, digest.
STATUS: PARTIAL — validates terrain plus exact profile-selected RegionLayerArtifact coverage, identity, version, bounds, fingerprints, and digests.
NEXT: add module-specific semantic validators for object/resource catalogue rules.
LIMITS: no neighbor reads, boundary reconciliation, persistence, publication, or runtime.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
from typing import Mapping, Sequence

from .contracts import (
    GenerationRequest,
    RegionArtifact,
    RegionGenerationProfile,
    RegionLayout,
    WorldDefinition,
    canonical_json,
)
from .terrain import ARTIFACT_SCHEMA_VERSION, GENERATOR_ID, GENERATOR_VERSION
from .layers import RegionLayerArtifact
from .starting_base_layout import is_starting_base_clearance_tile


def _terrain_payload_error(
    payload: object, *, coordinate: object, width: int, height: int, world_seed: int,
    generator_id: str, generator_version: str,
) -> str | None:
    """Validate that every terrain tile belongs to this Region and no tile is missing."""
    if not isinstance(payload, dict):
        return "terrain payload must be an object"
    supported_versions = {"1", GENERATOR_VERSION}
    if (
        generator_id != GENERATOR_ID
        or generator_version not in supported_versions
        or payload.get("generator_id") != generator_id
        or payload.get("generator_version") != generator_version
    ):
        return "terrain generator provenance does not match a supported version"
    payload_width = payload.get("region_width_tiles")
    payload_height = payload.get("region_height_tiles")
    if (
        isinstance(payload_width, bool) or not isinstance(payload_width, int)
        or isinstance(payload_height, bool) or not isinstance(payload_height, int)
        or payload_width != width or payload_height != height
    ):
        return "terrain dimensions do not match RegionLayout"

    expected_seed = int.from_bytes(
        hashlib.sha256(
            f"{generator_id}@{generator_version}:{world_seed}".encode("ascii")
        ).digest()[:4],
        "big",
        signed=False,
    )
    terrain_seed = payload.get("terrain_seed")
    if isinstance(terrain_seed, bool) or not isinstance(terrain_seed, int) or terrain_seed != expected_seed:
        return "terrain seed does not match the immutable World seed"

    tiles = payload.get("tiles")
    if not isinstance(tiles, list):
        return "terrain tiles must be a list"
    origin_x, origin_y = coordinate.x * width, coordinate.y * height
    expected = [
        (x, y)
        for y in range(origin_y, origin_y + height)
        for x in range(origin_x, origin_x + width)
    ]
    actual = []
    for tile in tiles:
        if not isinstance(tile, dict):
            return "terrain tile entries must be objects"
        x, y = tile.get("world_x"), tile.get("world_y")
        if (
            isinstance(x, bool) or not isinstance(x, int)
            or isinstance(y, bool) or not isinstance(y, int)
        ):
            return "terrain tile coordinates must be integers"
        if not isinstance(tile.get("tile_id"), str):
            return "terrain tile_id must be a string"
        variant = tile.get("ground_variant")
        if isinstance(variant, bool) or not isinstance(variant, int):
            return "terrain ground_variant must be an integer"
        if not isinstance(tile.get("crystal_anchor"), bool):
            return "terrain crystal_anchor must be a boolean"
        if generator_version == GENERATOR_VERSION and is_starting_base_clearance_tile(x, y) and (
            tile.get("tile_id") != "earth" or tile.get("crystal_anchor") is not False
        ):
            return "starting-base clearance must contain only earth without crystal anchors"
        actual.append((x, y))
    if actual != expected:
        return "terrain tiles must cover exactly this Region's bounds in canonical row-major order"
    return None


@dataclass(frozen=True, slots=True, order=True)
class ValidationFinding:
    """Stable machine-readable validation issue; message text is diagnostic only."""
    code: str
    severity: str
    message: str
    region_id: str = ""

    def __post_init__(self) -> None:
        if self.severity not in ("error", "warning"):
            raise ValueError("severity must be 'error' or 'warning'")
        if not self.code or not self.message:
            raise ValueError("finding code and message must be non-empty")


@dataclass(frozen=True, slots=True)
class WorldValidationReport:
    """Immutable deterministic result suitable for persistence and manifest binding."""
    world_id: str
    layout_id: str
    layout_version: str
    definition_version: str
    world_seed: int
    pipeline_version: str
    content_catalog_version: str
    region_width_tiles: int
    region_height_tiles: int
    expected_region_count: int
    accepted_artifact_digests: tuple[tuple[str, str], ...]
    accepted_generation_fingerprints: tuple[tuple[str, str], ...]
    findings: tuple[ValidationFinding, ...]
    report_digest: str
    accepted_layer_artifact_digests: tuple[tuple[str, str, str], ...] = ()

    @property
    def is_valid(self) -> bool:
        return not any(item.severity == "error" for item in self.findings)

    @property
    def status(self) -> str:
        return "valid" if self.is_valid else "invalid"


def _report(
    definition: WorldDefinition,
    layout: RegionLayout,
    accepted: list[tuple[str, str]],
    fingerprints: list[tuple[str, str]],
    layer_digests: list[tuple[str, str, str]],
    findings: list[ValidationFinding],
) -> WorldValidationReport:
    ordered_findings = tuple(sorted(
        findings,
        key=lambda item: (item.severity, item.code, item.region_id, item.message),
    ))
    accepted_tuple = tuple(sorted(accepted))
    fingerprints_tuple = tuple(sorted(fingerprints))
    layer_digests_tuple = tuple(sorted(layer_digests))
    body = {
        "world_id": definition.world_id,
        "definition_version": definition.version,
        "world_seed": definition.world_seed,
        "pipeline_version": definition.pipeline_version,
        "content_catalog_version": definition.content_catalog_version,
        "default_profile_id": definition.default_profile_id,
        "default_profile_version": definition.default_profile_version,
        "layout_id": layout.layout_id,
        "layout_version": layout.version,
        "region_width_tiles": layout.region_width_tiles,
        "region_height_tiles": layout.region_height_tiles,
        "expected_region_count": len(layout.regions),
        "accepted_artifact_digests": accepted_tuple,
        "accepted_generation_fingerprints": fingerprints_tuple,
        "findings": [
            {
                "code": item.code,
                "severity": item.severity,
                "message": item.message,
                "region_id": item.region_id,
            }
            for item in ordered_findings
        ],
    }
    if layer_digests_tuple:
        body["accepted_layer_artifact_digests"] = layer_digests_tuple
    digest = hashlib.sha256(canonical_json(body).encode("utf-8")).hexdigest()
    return WorldValidationReport(
        world_id=definition.world_id,
        layout_id=layout.layout_id,
        layout_version=layout.version,
        definition_version=definition.version,
        world_seed=definition.world_seed,
        pipeline_version=definition.pipeline_version,
        content_catalog_version=definition.content_catalog_version,
        region_width_tiles=layout.region_width_tiles,
        region_height_tiles=layout.region_height_tiles,
        expected_region_count=len(layout.regions),
        accepted_artifact_digests=accepted_tuple,
        accepted_layer_artifact_digests=layer_digests_tuple,
        accepted_generation_fingerprints=fingerprints_tuple,
        findings=ordered_findings,
        report_digest=digest,
    )


def validate_world(
    definition: WorldDefinition,
    layout: RegionLayout,
    artifacts: Sequence[RegionArtifact],
    *,
    default_profile: RegionGenerationProfile,
    region_profiles: Mapping[str, RegionGenerationProfile] | None = None,
    layer_artifacts: Sequence[RegionLayerArtifact] = (),
) -> WorldValidationReport:
    """Validate exact World coverage without requiring any neighboring artifact."""
    if not isinstance(definition, WorldDefinition):
        raise TypeError("definition must be a WorldDefinition")
    if not isinstance(layout, RegionLayout):
        raise TypeError("layout must be a RegionLayout")
    if not isinstance(default_profile, RegionGenerationProfile):
        raise TypeError("default_profile must be a RegionGenerationProfile")
    if not isinstance(artifacts, Sequence) or isinstance(artifacts, (str, bytes)):
        raise TypeError("artifacts must be a sequence of RegionArtifact values")
    if region_profiles is None:
        region_profiles = {}
    if not isinstance(region_profiles, Mapping):
        raise TypeError("region_profiles must be a mapping keyed by Region ID")
    if not isinstance(layer_artifacts, Sequence) or isinstance(layer_artifacts, (str, bytes)):
        raise TypeError("layer_artifacts must be a sequence of RegionLayerArtifact values")

    findings: list[ValidationFinding] = []
    accepted: list[tuple[str, str]] = []
    fingerprints: list[tuple[str, str]] = []
    accepted_layers: list[tuple[str, str, str]] = []

    if (layout.layout_id, layout.version) != (definition.layout_id, definition.layout_version):
        findings.append(ValidationFinding(
            "layout.definition_mismatch", "error",
            "RegionLayout identity/version does not match WorldDefinition.",
        ))
    if (default_profile.profile_id, default_profile.version) != (
        definition.default_profile_id, definition.default_profile_version
    ):
        findings.append(ValidationFinding(
            "profile.default_mismatch", "error",
            "Default generation profile identity/version does not match WorldDefinition.",
        ))

    by_id: dict[str, RegionArtifact] = {}
    for artifact in artifacts:
        if not isinstance(artifact, RegionArtifact):
            findings.append(ValidationFinding(
                "artifact.invalid_type", "error",
                "Artifact collection contains a value that is not a RegionArtifact.",
            ))
            continue
        if artifact.region_id in by_id:
            findings.append(ValidationFinding(
                "artifact.duplicate_region", "error",
                "More than one artifact was supplied for the same Region ID.",
                artifact.region_id,
            ))
            continue
        by_id[artifact.region_id] = artifact

    expected_by_id = {item.region_id: item for item in layout.regions}
    for override_id in sorted(set(region_profiles) - set(expected_by_id)):
        findings.append(ValidationFinding(
            "profile.unexpected_region_override", "error",
            "A profile override targets a Region that is not present in the planned layout.",
            override_id,
        ))
    for unexpected_id in sorted(set(by_id) - set(expected_by_id)):
        findings.append(ValidationFinding(
            "artifact.unexpected_region", "error",
            "Artifact Region ID is not present in the planned layout.",
            unexpected_id,
        ))
    for missing_id in sorted(set(expected_by_id) - set(by_id)):
        findings.append(ValidationFinding(
            "artifact.missing_region", "error",
            "Planned Region has no generated artifact.",
            missing_id,
        ))

    layers_by_identity: dict[tuple[str, str], RegionLayerArtifact] = {}
    for layer in layer_artifacts:
        if not isinstance(layer, RegionLayerArtifact):
            findings.append(ValidationFinding(
                "layer.invalid_type", "error",
                "Layer collection contains a value that is not a RegionLayerArtifact.",
            ))
            continue
        identity = (layer.region_id, layer.layer_id)
        if identity in layers_by_identity:
            findings.append(ValidationFinding(
                "layer.duplicate", "error", "Duplicate Region/layer artifact identity.", layer.region_id,
            ))
            continue
        layers_by_identity[identity] = layer

    for region_id, layer_id in sorted(layers_by_identity):
        if region_id not in expected_by_id:
            findings.append(ValidationFinding(
                "layer.unexpected_region", "error",
                "Layer artifact Region is not present in the planned layout.", region_id,
            ))

    for region_id in sorted(set(expected_by_id).intersection(by_id)):
        placement = expected_by_id[region_id]
        artifact = by_id[region_id]
        region_findings_before = len(findings)

        if artifact.world_id != definition.world_id:
            findings.append(ValidationFinding(
                "artifact.world_mismatch", "error",
                "Artifact belongs to a different World.", region_id,
            ))
        if artifact.coordinate != placement.coordinate:
            findings.append(ValidationFinding(
                "artifact.coordinate_mismatch", "error",
                "Artifact coordinate differs from the planned Region coordinate.", region_id,
            ))
        if not artifact.verify_digest():
            findings.append(ValidationFinding(
                "artifact.digest_mismatch", "error",
                "Artifact content digest does not match its canonical payload.", region_id,
            ))
        if artifact.schema_version != ARTIFACT_SCHEMA_VERSION:
            findings.append(ValidationFinding(
                "artifact.unsupported_schema", "error",
                f"Expected schema {ARTIFACT_SCHEMA_VERSION}; received {artifact.schema_version}.",
                region_id,
            ))

        profile = region_profiles.get(region_id, default_profile)
        if not isinstance(profile, RegionGenerationProfile):
            findings.append(ValidationFinding(
                "profile.invalid_region_profile", "error",
                "Region profile override is not a RegionGenerationProfile.", region_id,
            ))
            continue

        try:
            request = GenerationRequest(
                world_id=definition.world_id,
                world_seed=definition.world_seed,
                definition_version=definition.version,
                layout_version=layout.version,
                region=placement,
                region_width_tiles=layout.region_width_tiles,
                region_height_tiles=layout.region_height_tiles,
                profile=profile,
                pipeline_version=definition.pipeline_version,
                content_catalog_version=definition.content_catalog_version,
            )
            if artifact.generation_fingerprint != request.fingerprint:
                findings.append(ValidationFinding(
                    "artifact.input_fingerprint_mismatch", "error",
                    "Artifact fingerprint does not match immutable World/Region/profile inputs.",
                    region_id,
                ))
        except (TypeError, ValueError) as exc:
            findings.append(ValidationFinding(
                "artifact.expected_inputs_invalid", "error",
                f"Could not reconstruct expected generation inputs: {exc}", region_id,
            ))

        try:
            payload = json.loads(artifact.payload_json)
            if isinstance(payload, dict) and (
                "generation_grid" in payload or "boundary_inputs" in payload or "halo_tiles" in payload
            ):
                findings.append(ValidationFinding(
                    "artifact.legacy_boundary_schema", "error",
                    "Terrain artifact must contain only the Region-local v2 tile set.",
                    region_id,
                ))
            payload_error = _terrain_payload_error(
                payload,
                coordinate=placement.coordinate,
                width=layout.region_width_tiles,
                height=layout.region_height_tiles,
                world_seed=definition.world_seed,
                generator_id=profile.generator_id,
                generator_version=profile.generator_version,
            )
            if payload_error is not None:
                findings.append(ValidationFinding(
                    "artifact.terrain_payload_invalid", "error", payload_error, region_id,
                ))
        except (TypeError, json.JSONDecodeError, AttributeError):
            findings.append(ValidationFinding(
                "artifact.payload_invalid", "error",
                "Artifact payload is not a valid object.", region_id,
            ))

        expected_modules = dict(profile.module_versions)
        expected_module_ids = set(expected_modules)
        actual_region_layers = {
            layer_id: layer for (layer_region, layer_id), layer in layers_by_identity.items()
            if layer_region == region_id
        }
        for missing_layer in sorted(expected_module_ids - set(actual_region_layers)):
            findings.append(ValidationFinding(
                "layer.missing", "error",
                f"Selected generation module has no layer artifact: {missing_layer}.",
                region_id,
            ))
        for unexpected_layer in sorted(set(actual_region_layers) - expected_module_ids):
            findings.append(ValidationFinding(
                "layer.unexpected", "error",
                f"Layer is not selected by this Region profile: {unexpected_layer}.",
                region_id,
            ))
        for layer_id, layer in sorted(actual_region_layers.items()):
            if (
                layer.world_id != definition.world_id
                or layer.region_x != placement.coordinate.x
                or layer.region_y != placement.coordinate.y
                or layer.generation_fingerprint != request.fingerprint
                or layer.layer_version != expected_modules.get(layer_id)
                or not layer.verify_for(request)
            ):
                findings.append(ValidationFinding(
                    "layer.identity_or_integrity_invalid", "error",
                    "Layer identity, inputs, bounds, or digest verification failed.",
                    region_id,
                ))
            else:
                accepted_layers.append((region_id, layer_id, layer.content_digest))

        if len(findings) == region_findings_before:
            accepted.append((region_id, artifact.content_digest))
            fingerprints.append((region_id, artifact.generation_fingerprint))

    return _report(definition, layout, accepted, fingerprints, accepted_layers, findings)
