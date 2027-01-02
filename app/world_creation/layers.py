"""Independent, deterministic, Region-bounded resource/object layer artifacts.

ROLE: define the common output contract for resource and object generation stages.
FLOW: GenerationRequest + layer identity + derived seed + placements -> immutable layer artifact.
LEVELS: L1 World Creation; L2 independent Region layers; L3 local bounds, canonical output, digest.
STATUS: PARTIAL — crystal-anchor resource adapter, versioned starting-base object catalogue, immutable PostgreSQL layer persistence, and read-only Runtime configuration handoff are implemented.
LIMITS: catalogue expansion, neighbor reads, cross-Region footprints, authoritative entity creation, and gameplay mutation are not implemented.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
from typing import Any, Iterable, Mapping

from .contracts import GenerationRequest, canonical_json
from .seed import derive_seed

LAYER_SCHEMA_VERSION = "region-element-layer-v1"
LAYER_KINDS = frozenset({"resource", "object"})


class RegionLayerError(ValueError):
    """A generated layer is invalid for its immutable Region inputs."""


@dataclass(frozen=True, slots=True)
class RegionLayerArtifact:
    """Immutable, independently versioned output for one Region and one content layer."""

    world_id: str
    region_id: str
    region_x: int
    region_y: int
    layer_id: str
    layer_version: str
    layer_kind: str
    schema_version: str
    seed: int
    generation_fingerprint: str
    payload_json: str
    content_digest: str

    def __post_init__(self) -> None:
        for name in ("world_id", "region_id", "layer_id", "layer_version", "schema_version"):
            value = getattr(self, name)
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"{name} must be a non-empty string")
            object.__setattr__(self, name, value.strip())
        if self.layer_kind not in LAYER_KINDS:
            raise ValueError("layer_kind must be 'resource' or 'object'")
        for name in ("region_x", "region_y", "seed"):
            value = getattr(self, name)
            if isinstance(value, bool) or not isinstance(value, int):
                raise ValueError(f"{name} must be an integer")
        for name in ("generation_fingerprint", "content_digest"):
            value = getattr(self, name)
            if (
                not isinstance(value, str) or len(value) != 64
                or any(char not in "0123456789abcdef" for char in value)
            ):
                raise ValueError(f"{name} must be a lowercase SHA-256 digest")
        try:
            decoded = json.loads(self.payload_json)
        except (TypeError, json.JSONDecodeError) as exc:
            raise ValueError("payload_json must contain canonical JSON") from exc
        if not isinstance(decoded, dict) or canonical_json(decoded) != self.payload_json:
            raise ValueError("payload_json must be a canonical JSON object")
        if hashlib.sha256(self.payload_json.encode("utf-8")).hexdigest() != self.content_digest:
            raise ValueError("content_digest does not match payload_json")

    @classmethod
    def create(
        cls,
        *,
        request: GenerationRequest,
        layer_id: str,
        layer_version: str,
        layer_kind: str,
        elements: Iterable[Mapping[str, Any]],
    ) -> "RegionLayerArtifact":
        if not isinstance(request, GenerationRequest):
            raise TypeError("request must be a GenerationRequest")
        if layer_kind not in LAYER_KINDS:
            raise RegionLayerError("layer_kind must be 'resource' or 'object'")
        if not isinstance(layer_id, str) or not layer_id.strip():
            raise RegionLayerError("layer_id is required")
        if not isinstance(layer_version, str) or not layer_version.strip():
            raise RegionLayerError("layer_version is required")

        layer_id = layer_id.strip()
        layer_version = layer_version.strip()

        origin_x = request.region.coordinate.x * request.region_width_tiles
        origin_y = request.region.coordinate.y * request.region_height_tiles
        max_x = origin_x + request.region_width_tiles
        max_y = origin_y + request.region_height_tiles
        normalized: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        for raw in elements:
            if not isinstance(raw, Mapping):
                raise RegionLayerError("each element must be a mapping")
            element = dict(raw)
            element_id = element.get("element_id")
            type_id = element.get("type_id")
            x, y = element.get("world_x"), element.get("world_y")
            width, height = element.get("footprint_width"), element.get("footprint_height")
            if not isinstance(element_id, str) or not element_id.strip():
                raise RegionLayerError("element_id must be a non-empty string")
            element_id = element_id.strip()
            if element_id in seen_ids:
                raise RegionLayerError(f"duplicate element_id: {element_id}")
            seen_ids.add(element_id)
            if not isinstance(type_id, str) or not type_id.strip():
                raise RegionLayerError(f"element {element_id!r} has no type_id")
            type_id = type_id.strip()
            for name, value in (("world_x", x), ("world_y", y),
                                ("footprint_width", width), ("footprint_height", height)):
                if isinstance(value, bool) or not isinstance(value, int):
                    raise RegionLayerError(f"element {element_id!r}: {name} must be an integer")
            if width < 1 or height < 1:
                raise RegionLayerError(f"element {element_id!r} footprint must be positive")
            if x < origin_x or y < origin_y or x + width > max_x or y + height > max_y:
                raise RegionLayerError(
                    f"element {element_id!r} footprint extends outside Region bounds"
                )
            properties = element.get("properties", {})
            if not isinstance(properties, Mapping):
                raise RegionLayerError(f"element {element_id!r} properties must be an object")
            normalized.append({
                "element_id": element_id.strip(),
                "type_id": type_id.strip(),
                "world_x": x,
                "world_y": y,
                "footprint_width": width,
                "footprint_height": height,
                "properties": dict(properties),
            })

        normalized.sort(key=lambda item: (
            item["world_y"], item["world_x"], item["element_id"],
        ))
        seed = derive_seed(
            request.world_seed,
            region_x=request.region.coordinate.x,
            region_y=request.region.coordinate.y,
            module_id=layer_id,
            module_version=layer_version,
        )
        payload = {
            "layer_id": layer_id.strip(),
            "layer_version": layer_version.strip(),
            "layer_kind": layer_kind,
            "layer_schema_version": LAYER_SCHEMA_VERSION,
            "elements": normalized,
        }
        serialized = canonical_json(payload)
        digest = hashlib.sha256(serialized.encode("utf-8")).hexdigest()
        return cls(
            world_id=request.world_id,
            region_id=request.region.region_id,
            region_x=request.region.coordinate.x,
            region_y=request.region.coordinate.y,
            layer_id=layer_id.strip(),
            layer_version=layer_version.strip(),
            layer_kind=layer_kind,
            schema_version=LAYER_SCHEMA_VERSION,
            seed=seed,
            generation_fingerprint=request.fingerprint,
            payload_json=serialized,
            content_digest=digest,
        )

    def verify_for(self, request: GenerationRequest) -> bool:
        """Rebuild and compare the artifact against immutable inputs and Region bounds."""
        if not isinstance(request, GenerationRequest):
            return False
        try:
            payload = json.loads(self.payload_json)
            if not isinstance(payload, dict) or not isinstance(payload.get("elements"), list):
                return False
            rebuilt = RegionLayerArtifact.create(
                request=request,
                layer_id=self.layer_id,
                layer_version=self.layer_version,
                layer_kind=self.layer_kind,
                elements=payload["elements"],
            )
        except (TypeError, ValueError, KeyError, json.JSONDecodeError):
            return False
        return (
            self.world_id == rebuilt.world_id
            and self.region_id == rebuilt.region_id
            and self.region_x == rebuilt.region_x
            and self.region_y == rebuilt.region_y
            and self.schema_version == rebuilt.schema_version
            and self.seed == rebuilt.seed
            and self.generation_fingerprint == rebuilt.generation_fingerprint
            and self.payload_json == rebuilt.payload_json
            and self.content_digest == rebuilt.content_digest
        )
