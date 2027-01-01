"""Deterministic, side-effect-free validation of a complete generated World.
ROLE: gate World Creation artifacts before persistence/publication.
FLOW: definition + layout + profiles + artifacts -> identity/provenance/integrity checks
      -> cardinal boundary checks -> canonical immutable validation report.
LEVELS: L1 World Creation; L2 world validation; L3 coverage, provenance, digest, seams.
STATUS: IMPLEMENTED IN SOURCE — validates the currently supported terrain artifact schema.
NEXT: extend schema-specific validators as additional generation modules are introduced.
LIMITS: no persistence, publication, regeneration, mutation, runtime, or wall-clock data.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
from typing import Mapping, Sequence

from .boundaries import BoundaryReconciliationError, reconcile_region_boundary
from .boundary_inputs import BoundaryInputs
from .shared_edges import SharedEdgePlan
from .contracts import (
    GenerationRequest,
    RegionArtifact,
    RegionGenerationProfile,
    RegionLayout,
    WorldDefinition,
    canonical_json,
)
from .terrain import ARTIFACT_SCHEMA_VERSION, GENERATOR_ID, GENERATOR_VERSION


def _terrain_payload_error(payload: object, *, coordinate: object, width: int, height: int, world_seed: int) -> str | None:
    """Validate the complete local terrain-v1 grid, including isolated Regions."""
    if not isinstance(payload, dict):
        return "terrain payload must be an object"
    if payload.get("generator_id") != GENERATOR_ID or payload.get("generator_version") != GENERATOR_VERSION:
        return "terrain generator provenance does not match the supported generator"
    payload_width = payload.get("region_width_tiles")
    payload_height = payload.get("region_height_tiles")
    if (
        isinstance(payload_width, bool) or not isinstance(payload_width, int)
        or isinstance(payload_height, bool) or not isinstance(payload_height, int)
        or payload_width != width or payload_height != height
    ):
        return "terrain dimensions do not match RegionLayout"
    halo = payload.get("halo_tiles")
    if isinstance(halo, bool) or not isinstance(halo, int) or halo < 1:
        return "halo_tiles must be a positive integer"
    expected_seed = int.from_bytes(
        hashlib.sha256(f"{GENERATOR_ID}@{GENERATOR_VERSION}:{world_seed}".encode("ascii")).digest()[:4],
        "big",
        signed=False,
    )
    terrain_seed = payload.get("terrain_seed")
    if isinstance(terrain_seed, bool) or not isinstance(terrain_seed, int) or terrain_seed != expected_seed:
        return "terrain seed does not match the immutable World seed"
    grid, interior = payload.get("generation_grid"), payload.get("tiles")
    if not isinstance(grid, list) or not isinstance(interior, list):
        return "terrain generation_grid and tiles must be lists"
    origin_x, origin_y = coordinate.x * width, coordinate.y * height
    expected_grid = {
        (x, y)
        for y in range(origin_y - halo, origin_y + height + halo)
        for x in range(origin_x - halo, origin_x + width + halo)
    }
    indexed = {}
    for tile in grid:
        if not isinstance(tile, dict):
            return "terrain grid entries must be objects"
        x, y = tile.get("world_x"), tile.get("world_y")
        if isinstance(x, bool) or not isinstance(x, int) or isinstance(y, bool) or not isinstance(y, int):
            return "terrain tile coordinates must be integers"
        if not isinstance(tile.get("tile_id"), str):
            return "terrain tile_id must be a string"
        variant = tile.get("ground_variant")
        if isinstance(variant, bool) or not isinstance(variant, int):
            return "terrain ground_variant must be an integer"
        if not isinstance(tile.get("crystal_anchor"), bool):
            return "terrain crystal_anchor must be a boolean"
        key = (x, y)
        if key in indexed:
            return "terrain generation_grid contains duplicate coordinates"
        indexed[key] = tile
    if set(indexed) != expected_grid:
        return "terrain generation_grid does not exactly match declared Region bounds and halo"
    expected_interior = [
        indexed[(x, y)]
        for y in range(origin_y, origin_y + height)
        for x in range(origin_x, origin_x + width)
    ]
    if canonical_json(interior) != canonical_json(expected_interior):
        return "terrain interior tiles do not match the corresponding generation_grid cells"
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
    boundary_digests: tuple[tuple[str, str, str], ...]
    findings: tuple[ValidationFinding, ...]
    report_digest: str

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
    boundaries: list[tuple[str, str, str]],
    findings: list[ValidationFinding],
) -> WorldValidationReport:
    ordered_findings = tuple(sorted(
        findings,
        key=lambda item: (item.severity, item.code, item.region_id, item.message),
    ))
    accepted_tuple = tuple(sorted(accepted))
    fingerprints_tuple = tuple(sorted(fingerprints))
    boundary_tuple = tuple(sorted(boundaries))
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
        "boundary_digests": boundary_tuple,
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
        accepted_generation_fingerprints=fingerprints_tuple,
        boundary_digests=boundary_tuple,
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
    edge_plans: tuple[SharedEdgePlan, ...] | None = None,
) -> WorldValidationReport:
    """Validate an exact artifact set against immutable world inputs.

    region_profiles is keyed by Region ID and overrides default_profile. The selected
    profile is used to reconstruct each GenerationRequest fingerprint; validation
    therefore checks the complete immutable generation-input tuple, not just labels.
    """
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

    if edge_plans is not None and (
        not isinstance(edge_plans, tuple) or any(not isinstance(p, SharedEdgePlan) for p in edge_plans)
    ):
        raise TypeError("edge_plans must be a tuple of SharedEdgePlan values")

    findings: list[ValidationFinding] = []
    accepted: list[tuple[str, str]] = []
    fingerprints: list[tuple[str, str]] = []
    boundary_records: list[tuple[str, str, str]] = []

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

    # None selects legacy terrain-only validation; a tuple requires one plan
    # for every cardinal adjacency, including edges with no crossings.
    plans_by_region: dict[str, list[SharedEdgePlan]] = {rid: [] for rid in expected_by_id}
    if edge_plans is not None:
        expected_edges = {
            frozenset((rid, neighbor))
            for rid in expected_by_id for neighbor in layout.neighbors(rid)
        }
        seen_edges: set[frozenset[str]] = set()
        for plan in edge_plans:
            pair = frozenset((plan.first_region_id, plan.second_region_id))
            if pair not in expected_edges or pair in seen_edges:
                findings.append(ValidationFinding(
                    "boundary.unexpected_or_duplicate_plan", "error",
                    "Edge plan is not a unique cardinal layout adjacency.",
                    plan.first_region_id,
                ))
                continue
            seen_edges.add(pair)
            for rid in pair:
                plans_by_region[rid].append(plan)
        for pair in sorted(expected_edges - seen_edges, key=lambda p: sorted(p)):
            findings.append(ValidationFinding(
                "boundary.missing_plan", "error",
                "Cardinal layout adjacency has no shared edge plan.", min(pair),
            ))

    valid_for_boundary: dict[str, RegionArtifact] = {}
    for region_id in sorted(set(expected_by_id).intersection(by_id)):
        placement = expected_by_id[region_id]
        artifact = by_id[region_id]
        region_findings_before = len(findings)

        if artifact.world_id != definition.world_id:
            findings.append(ValidationFinding(
                "artifact.world_mismatch", "error",
                "Artifact belongs to a different World.",
                region_id,
            ))
        if artifact.coordinate != placement.coordinate:
            findings.append(ValidationFinding(
                "artifact.coordinate_mismatch", "error",
                "Artifact coordinate differs from the planned Region coordinate.",
                region_id,
            ))
        if not artifact.verify_digest():
            findings.append(ValidationFinding(
                "artifact.digest_mismatch", "error",
                "Artifact content digest does not match its canonical payload.",
                region_id,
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
                "Region profile override is not a RegionGenerationProfile.",
                region_id,
            ))
            continue

        request = None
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
                    "Artifact fingerprint does not match the immutable World/Region/profile inputs.",
                    region_id,
                ))
        except (TypeError, ValueError) as exc:
            findings.append(ValidationFinding(
                "artifact.expected_inputs_invalid", "error",
                f"Could not reconstruct expected generation inputs: {exc}",
                region_id,
            ))

        try:
            payload = json.loads(artifact.payload_json)
            if edge_plans is None:
                if isinstance(payload, dict) and "boundary_inputs" in payload:
                    findings.append(ValidationFinding(
                        "boundary.inputs_missing", "error",
                        "Artifact declares boundary inputs but no plans were supplied.", region_id,
                    ))
            else:
                try:
                    inputs = BoundaryInputs(request, tuple(plans_by_region[region_id]))
                    if not isinstance(payload, dict) or payload.get("boundary_inputs") != inputs.descriptor():
                        findings.append(ValidationFinding(
                            "boundary.inputs_mismatch", "error",
                            "Artifact boundary descriptor does not match the supplied plans.", region_id,
                        ))
                except (TypeError, ValueError) as exc:
                    findings.append(ValidationFinding(
                        "boundary.inputs_invalid", "error", str(exc), region_id,
                    ))
            payload_error = _terrain_payload_error(
                payload,
                coordinate=placement.coordinate,
                width=layout.region_width_tiles,
                height=layout.region_height_tiles,
                world_seed=definition.world_seed,
            )
            if payload_error is not None:
                findings.append(ValidationFinding(
                    "artifact.terrain_payload_invalid", "error", payload_error, region_id,
                ))
        except (TypeError, json.JSONDecodeError, AttributeError):
            findings.append(ValidationFinding(
                "artifact.payload_invalid", "error",
                "Artifact payload is not a valid object.",
                region_id,
            ))

        if len(findings) == region_findings_before:
            accepted.append((region_id, artifact.content_digest))
            fingerprints.append((region_id, artifact.generation_fingerprint))
            valid_for_boundary[region_id] = artifact

    # Validate every cardinal adjacency declared by the layout exactly once.
    for placement in layout.regions:
        first_id = placement.region_id
        for second_id in layout.neighbors(first_id):
            if first_id >= second_id:
                continue
            first = valid_for_boundary.get(first_id)
            second = valid_for_boundary.get(second_id)
            if first is None or second is None:
                continue
            try:
                proof = reconcile_region_boundary(first, second)
                boundary_records.append((
                    proof.first_region_id,
                    proof.second_region_id,
                    proof.shared_digest,
                ))
            except (BoundaryReconciliationError, TypeError, ValueError) as exc:
                findings.append(ValidationFinding(
                    "boundary.reconciliation_failed", "error",
                    f"Adjacent Region boundary validation failed: {exc}",
                    first_id,
                ))

    return _report(definition, layout, accepted, fingerprints, boundary_records, findings)
