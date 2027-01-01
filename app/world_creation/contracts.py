"""Immutable domain contracts for deterministic World Creation.

ROLE: define validated value objects and canonical fingerprints for world generation.
FLOW: immutable WorldDefinition + RegionLayout + profile -> GenerationRequest ->
RegionArtifact -> WorldManifest.
LEVELS: L1 = persistent World creation; L2 = generation domain contracts; L3 = typed
dataclasses, canonical JSON, artifact digests, and lifecycle vocabulary.
STATUS: PARTIAL — foundational contracts are implemented in source; persistence,
publication guards, and cross-Region validation are not yet implemented.
NEXT: add boundary descriptors and generation/validation report contracts.
LIMITS: no database, network, Scheduler, ownership, or gameplay mutation is performed here.

The initial spatial adapter maps one generated 16x16 Region to one runtime Chunk
coordinate; Region Runtime remains authoritative for placement, ownership, scheduling,
and gameplay after publication.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
import hashlib
import json
from typing import Any, Mapping


def canonical_json(value: Any) -> str:
    """Serialize JSON-compatible data with a stable byte representation."""
    try:
        return json.dumps(
            value,
            ensure_ascii=False,
            allow_nan=False,
            sort_keys=True,
            separators=(",", ":"),
        )
    except (TypeError, ValueError) as exc:
        raise ValueError("value must contain only finite JSON-compatible data") from exc


def _required_text(value: str, field_name: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field_name} must be a non-empty string")
    return value.strip()


def _positive_int(value: int, field_name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ValueError(f"{field_name} must be a positive integer")
    return value


def _sha256_hex(value: str, field_name: str) -> str:
    if (
        not isinstance(value, str)
        or len(value) != 64
        or any(character not in "0123456789abcdef" for character in value)
    ):
        raise ValueError(f"{field_name} must be a lowercase SHA-256 hex digest")
    return value


@dataclass(frozen=True, slots=True, order=True)
class RegionCoordinate:
    x: int
    y: int

    def __post_init__(self) -> None:
        if any(isinstance(v, bool) or not isinstance(v, int) for v in (self.x, self.y)):
            raise ValueError("Region coordinates must be integers")


@dataclass(frozen=True, slots=True)
class RegionPlacementSpec:
    region_id: str
    coordinate: RegionCoordinate

    def __post_init__(self) -> None:
        object.__setattr__(self, "region_id", _required_text(self.region_id, "region_id"))
        if not isinstance(self.coordinate, RegionCoordinate):
            raise TypeError("coordinate must be a RegionCoordinate")


@dataclass(frozen=True, slots=True)
class RegionLayout:
    layout_id: str
    version: str
    region_width_tiles: int
    region_height_tiles: int
    regions: tuple[RegionPlacementSpec, ...]

    def __post_init__(self) -> None:
        object.__setattr__(self, "layout_id", _required_text(self.layout_id, "layout_id"))
        object.__setattr__(self, "version", _required_text(self.version, "layout version"))
        _positive_int(self.region_width_tiles, "region_width_tiles")
        _positive_int(self.region_height_tiles, "region_height_tiles")
        if not isinstance(self.regions, tuple) or not self.regions:
            raise ValueError("regions must be a non-empty tuple")
        if any(not isinstance(item, RegionPlacementSpec) for item in self.regions):
            raise TypeError("regions must contain RegionPlacementSpec values")
        ids = [item.region_id for item in self.regions]
        coordinates = [item.coordinate for item in self.regions]
        if len(ids) != len(set(ids)):
            raise ValueError("Region IDs must be unique within a layout")
        if len(coordinates) != len(set(coordinates)):
            raise ValueError("Region coordinates must be unique within a layout")
        ordered = tuple(sorted(self.regions, key=lambda item: (item.coordinate.y, item.coordinate.x)))
        object.__setattr__(self, "regions", ordered)

    def region(self, region_id: str) -> RegionPlacementSpec:
        for item in self.regions:
            if item.region_id == region_id:
                return item
        raise KeyError(f"unknown Region ID: {region_id}")

    def neighbors(self, region_id: str) -> tuple[str, ...]:
        current = self.region(region_id).coordinate
        by_coordinate = {item.coordinate: item.region_id for item in self.regions}
        adjacent = (
            RegionCoordinate(current.x - 1, current.y),
            RegionCoordinate(current.x + 1, current.y),
            RegionCoordinate(current.x, current.y - 1),
            RegionCoordinate(current.x, current.y + 1),
        )
        return tuple(sorted(by_coordinate[pos] for pos in adjacent if pos in by_coordinate))


@dataclass(frozen=True, slots=True)
class WorldDefinition:
    world_id: str
    version: str
    world_seed: int
    layout_id: str
    layout_version: str
    default_profile_id: str
    default_profile_version: str
    pipeline_version: str
    content_catalog_version: str

    def __post_init__(self) -> None:
        for field_name in (
            "world_id", "version", "layout_id", "layout_version",
            "default_profile_id", "default_profile_version",
            "pipeline_version", "content_catalog_version",
        ):
            object.__setattr__(self, field_name, _required_text(getattr(self, field_name), field_name))
        if (
            isinstance(self.world_seed, bool)
            or not isinstance(self.world_seed, int)
            or not 0 <= self.world_seed < 2**64
        ):
            raise ValueError("world_seed must be an unsigned 64-bit integer")


@dataclass(frozen=True, slots=True)
class RegionGenerationProfile:
    profile_id: str
    version: str
    generator_id: str
    generator_version: str
    parameters_json: str = "{}"

    def __post_init__(self) -> None:
        for field_name in ("profile_id", "version", "generator_id", "generator_version"):
            object.__setattr__(self, field_name, _required_text(getattr(self, field_name), field_name))
        try:
            decoded = json.loads(self.parameters_json)
        except (TypeError, json.JSONDecodeError) as exc:
            raise ValueError("parameters_json must contain a JSON object") from exc
        if not isinstance(decoded, dict):
            raise ValueError("parameters_json must contain a JSON object")
        object.__setattr__(self, "parameters_json", canonical_json(decoded))


@dataclass(frozen=True, slots=True)
class GenerationModuleDefinition:
    module_id: str
    version: str
    dependencies: tuple[str, ...] = ()
    input_schema_version: str = "1"
    output_schema_version: str = "1"
    seed_derivation_version: str = "sha256-v1"
    requires_boundary_context: bool = False
    max_output_bytes: int = 1_048_576

    def __post_init__(self) -> None:
        for field_name in (
            "module_id", "version", "input_schema_version",
            "output_schema_version", "seed_derivation_version",
        ):
            object.__setattr__(self, field_name, _required_text(getattr(self, field_name), field_name))
        if not isinstance(self.dependencies, tuple):
            raise TypeError("dependencies must be a tuple")
        dependencies = tuple(_required_text(item, "dependency") for item in self.dependencies)
        if len(dependencies) != len(set(dependencies)):
            raise ValueError("module dependencies must be unique")
        if self.module_id in dependencies:
            raise ValueError("a generation module cannot depend on itself")
        object.__setattr__(self, "dependencies", dependencies)
        _positive_int(self.max_output_bytes, "max_output_bytes")
        if not isinstance(self.requires_boundary_context, bool):
            raise TypeError("requires_boundary_context must be a bool")


@dataclass(frozen=True, slots=True)
class GenerationRequest:
    world_id: str
    world_seed: int
    definition_version: str
    layout_version: str
    region: RegionPlacementSpec
    region_width_tiles: int
    region_height_tiles: int
    profile: RegionGenerationProfile
    pipeline_version: str
    content_catalog_version: str

    def __post_init__(self) -> None:
        for field_name in (
            "world_id", "definition_version", "layout_version",
            "pipeline_version", "content_catalog_version",
        ):
            object.__setattr__(self, field_name, _required_text(getattr(self, field_name), field_name))
        if isinstance(self.world_seed, bool) or not isinstance(self.world_seed, int) or not 0 <= self.world_seed < 2**64:
            raise ValueError("world_seed must be an unsigned 64-bit integer")
        if not isinstance(self.region, RegionPlacementSpec):
            raise TypeError("region must be a RegionPlacementSpec")
        if not isinstance(self.profile, RegionGenerationProfile):
            raise TypeError("profile must be a RegionGenerationProfile")
        _positive_int(self.region_width_tiles, "region_width_tiles")
        _positive_int(self.region_height_tiles, "region_height_tiles")

    @property
    def fingerprint(self) -> str:
        value = {
            "world_id": self.world_id,
            "world_seed": self.world_seed,
            "definition_version": self.definition_version,
            "layout_version": self.layout_version,
            "region_id": self.region.region_id,
            "region_x": self.region.coordinate.x,
            "region_y": self.region.coordinate.y,
            "region_width_tiles": self.region_width_tiles,
            "region_height_tiles": self.region_height_tiles,
            "profile_id": self.profile.profile_id,
            "profile_version": self.profile.version,
            "generator_id": self.profile.generator_id,
            "generator_version": self.profile.generator_version,
            "parameters_json": self.profile.parameters_json,
            "pipeline_version": self.pipeline_version,
            "content_catalog_version": self.content_catalog_version,
        }
        return hashlib.sha256(canonical_json(value).encode("utf-8")).hexdigest()


@dataclass(frozen=True, slots=True)
class RegionArtifact:
    world_id: str
    region_id: str
    coordinate: RegionCoordinate
    generation_fingerprint: str
    schema_version: str
    payload_json: str
    content_digest: str

    def __post_init__(self) -> None:
        object.__setattr__(self, "world_id", _required_text(self.world_id, "world_id"))
        object.__setattr__(self, "region_id", _required_text(self.region_id, "region_id"))
        object.__setattr__(self, "schema_version", _required_text(self.schema_version, "schema_version"))
        if not isinstance(self.coordinate, RegionCoordinate):
            raise TypeError("coordinate must be a RegionCoordinate")
        _sha256_hex(self.generation_fingerprint, "generation_fingerprint")
        _sha256_hex(self.content_digest, "content_digest")
        try:
            decoded = json.loads(self.payload_json)
        except (TypeError, json.JSONDecodeError) as exc:
            raise ValueError("payload_json must contain a JSON object") from exc
        if not isinstance(decoded, dict) or canonical_json(decoded) != self.payload_json:
            raise ValueError("payload_json must be a canonical JSON object")
        expected = hashlib.sha256(self.payload_json.encode("utf-8")).hexdigest()
        if expected != self.content_digest:
            raise ValueError("content_digest does not match payload_json")

    @classmethod
    def create(
        cls,
        *,
        request: GenerationRequest,
        schema_version: str,
        payload: Mapping[str, Any],
    ) -> "RegionArtifact":
        if not isinstance(payload, Mapping):
            raise TypeError("artifact payload must be a mapping")
        serialized = canonical_json(dict(payload))
        digest = hashlib.sha256(serialized.encode("utf-8")).hexdigest()
        return cls(
            world_id=request.world_id,
            region_id=request.region.region_id,
            coordinate=request.region.coordinate,
            generation_fingerprint=request.fingerprint,
            schema_version=_required_text(schema_version, "schema_version"),
            payload_json=serialized,
            content_digest=digest,
        )

    def verify_digest(self) -> bool:
        actual = hashlib.sha256(self.payload_json.encode("utf-8")).hexdigest()
        return actual == self.content_digest


class WorldLifecycleState(str, Enum):
    DRAFT = "draft"
    PLANNED = "planned"
    GENERATING = "generating"
    VALIDATING = "validating"
    READY_TO_PERSIST = "ready_to_persist"
    PERSISTED = "persisted"
    PUBLISHED = "published"
    FAILED = "failed"
    CANCELLED = "cancelled"


@dataclass(frozen=True, slots=True)
class WorldManifest:
    world_id: str
    definition_version: str
    layout_id: str
    layout_version: str
    world_seed: int
    pipeline_version: str
    content_catalog_version: str
    region_artifact_digests: tuple[tuple[str, str], ...]
    lifecycle_state: WorldLifecycleState = WorldLifecycleState.PERSISTED

    def __post_init__(self) -> None:
        for field_name in (
            "world_id", "definition_version", "layout_id", "layout_version",
            "pipeline_version", "content_catalog_version",
        ):
            object.__setattr__(self, field_name, _required_text(getattr(self, field_name), field_name))
        if isinstance(self.world_seed, bool) or not isinstance(self.world_seed, int) or not 0 <= self.world_seed < 2**64:
            raise ValueError("world_seed must be an unsigned 64-bit integer")
        if not isinstance(self.lifecycle_state, WorldLifecycleState):
            raise TypeError("lifecycle_state must be a WorldLifecycleState")
        if not isinstance(self.region_artifact_digests, tuple):
            raise TypeError("region_artifact_digests must be a tuple")
        normalized = tuple(sorted(
            ((_required_text(region_id, "region_id"), _required_text(digest, "artifact digest"))
             for region_id, digest in self.region_artifact_digests),
            key=lambda item: item[0],
        ))
        if len({region_id for region_id, _ in normalized}) != len(normalized):
            raise ValueError("manifest Region artifact IDs must be unique")
        for _, digest in normalized:
            _sha256_hex(digest, "artifact digest")
        object.__setattr__(self, "region_artifact_digests", normalized)

    @property
    def digest(self) -> str:
        value = {
            "world_id": self.world_id,
            "definition_version": self.definition_version,
            "layout_id": self.layout_id,
            "layout_version": self.layout_version,
            "world_seed": self.world_seed,
            "pipeline_version": self.pipeline_version,
            "content_catalog_version": self.content_catalog_version,
            "region_artifact_digests": self.region_artifact_digests,
        }
        return hashlib.sha256(canonical_json(value).encode("utf-8")).hexdigest()


@dataclass(frozen=True, slots=True)
class BoundaryReconciliation:
    """Proof that adjacent generated artifacts agree on their shared halo."""
    world_id: str
    first_region_id: str
    second_region_id: str
    axis: str
    boundary_coordinate: int
    shared_sample_count: int
    shared_digest: str

    def __post_init__(self) -> None:
        for name in ("world_id", "first_region_id", "second_region_id"):
            object.__setattr__(self, name, _required_text(getattr(self, name), name))
        if self.first_region_id == self.second_region_id:
            raise ValueError("a boundary must connect two different Regions")
        if self.axis not in ("x", "y"):
            raise ValueError("boundary axis must be 'x' or 'y'")
        if isinstance(self.boundary_coordinate, bool) or not isinstance(self.boundary_coordinate, int):
            raise ValueError("boundary_coordinate must be an integer")
        _positive_int(self.shared_sample_count, "shared_sample_count")
        _sha256_hex(self.shared_digest, "shared_digest")
