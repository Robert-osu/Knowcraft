"""Shared edge contracts for future connected-feature generation.
ROLE: bind explicit feature crossings to one canonical pair of adjacent Regions.
FLOW: two immutable generation requests + declared crossings -> shared edge plan.
STATUS: contract/planner implemented; boundary_inputs binds plans to terrain artifact provenance.
Connected-feature generators and routing are not implemented.
LIMITS: no feature routing, corner junctions, generation, persistence or runtime operations.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib

from .contracts import GenerationRequest, canonical_json

BOUNDARY_PLAN_VERSION = "shared-edge-v1"


def _text(value: str, name: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{name} must be a non-empty string")
    return value.strip()


@dataclass(frozen=True, slots=True, order=True)
class EdgeCrossing:
    """A declared feature crossing at an offset along the shared edge.

    Offset increases in world Y for an x-normal edge, world X for a y-normal
    edge. Corner cells are excluded; corner junctions need a separate contract.
    Feature IDs identify the same feature on both sides, not a generated object.
    """
    offset: int
    feature_id: str
    feature_kind: str

    def __post_init__(self) -> None:
        if isinstance(self.offset, bool) or not isinstance(self.offset, int) or self.offset < 1:
            raise ValueError("crossing offset must be a positive integer")
        object.__setattr__(self, "feature_id", _text(self.feature_id, "feature_id"))
        object.__setattr__(self, "feature_kind", _text(self.feature_kind, "feature_kind"))


@dataclass(frozen=True, slots=True)
class SharedEdgePlan:
    """Immutable canonical plan; use plan_shared_edge to construct it."""
    world_id: str
    first_region_id: str
    second_region_id: str
    first_input_fingerprint: str
    second_input_fingerprint: str
    axis: str
    boundary_coordinate: int
    edge_length: int
    crossings: tuple[EdgeCrossing, ...]
    version: str = BOUNDARY_PLAN_VERSION

    def __post_init__(self) -> None:
        for name in ("world_id", "first_region_id", "second_region_id", "version"):
            object.__setattr__(self, name, _text(getattr(self, name), name))
        if self.version != BOUNDARY_PLAN_VERSION:
            raise ValueError("unsupported shared edge plan version")
        if self.first_region_id == self.second_region_id:
            raise ValueError("shared edge requires distinct Regions")
        for value in (self.first_input_fingerprint, self.second_input_fingerprint):
            if not isinstance(value, str) or len(value) != 64 or any(c not in "0123456789abcdef" for c in value):
                raise ValueError("invalid generation input fingerprint")
        if self.axis not in ("x", "y"):
            raise ValueError("axis must be x or y")
        if isinstance(self.boundary_coordinate, bool) or not isinstance(self.boundary_coordinate, int):
            raise ValueError("boundary coordinate must be an integer")
        if isinstance(self.edge_length, bool) or not isinstance(self.edge_length, int) or self.edge_length < 1:
            raise ValueError("edge length must be a positive integer")
        if not isinstance(self.crossings, tuple) or any(not isinstance(c, EdgeCrossing) for c in self.crossings):
            raise TypeError("crossings must be a tuple of EdgeCrossing values")
        if any(c.offset >= self.edge_length - 1 for c in self.crossings):
            raise ValueError("crossing must be inside the edge, excluding corner cells")
        if len({c.offset for c in self.crossings}) != len(self.crossings):
            raise ValueError("crossings cannot occupy the same edge offset")
        if len({c.feature_id for c in self.crossings}) != len(self.crossings):
            raise ValueError("feature IDs must be unique on an edge")
        object.__setattr__(self, "crossings", tuple(sorted(self.crossings)))

    @property
    def digest(self) -> str:
        body = {
            "version": self.version, "world_id": self.world_id,
            "first_region_id": self.first_region_id, "second_region_id": self.second_region_id,
            "first_input_fingerprint": self.first_input_fingerprint,
            "second_input_fingerprint": self.second_input_fingerprint,
            "axis": self.axis, "boundary_coordinate": self.boundary_coordinate,
            "edge_length": self.edge_length,
            "crossings": [{"offset": c.offset, "feature_id": c.feature_id, "feature_kind": c.feature_kind}
                          for c in self.crossings],
        }
        return hashlib.sha256(canonical_json(body).encode("utf-8")).hexdigest()

    def crossings_for(self, region_id: str) -> tuple[EdgeCrossing, ...]:
        if region_id not in (self.first_region_id, self.second_region_id):
            raise KeyError(f"Region {region_id} is not part of this edge")
        return self.crossings


def plan_shared_edge(
    first: GenerationRequest,
    second: GenerationRequest,
    crossings: tuple[EdgeCrossing, ...] = (),
) -> SharedEdgePlan:
    """Plan an edge from explicit world-level crossings, independent of argument order.

    The lower-coordinate Region is always first. Boundary coordinate is the
    world-tile coordinate of the first tile on the higher-coordinate side.
    Both requests must belong to the same immutable world generation snapshot.
    """
    if not isinstance(first, GenerationRequest) or not isinstance(second, GenerationRequest):
        raise TypeError("shared edge planning requires two GenerationRequest values")
    if first.region.region_id == second.region.region_id:
        raise ValueError("shared edge requires distinct Regions")
    def snapshot(request: GenerationRequest) -> tuple:
        return (request.world_id, request.world_seed, request.definition_version,
                request.layout_version, request.region_width_tiles, request.region_height_tiles,
                request.pipeline_version, request.content_catalog_version)
    if snapshot(first) != snapshot(second):
        raise ValueError("requests must share the same world generation snapshot")
    a, b = first.region.coordinate, second.region.coordinate
    dx, dy = b.x - a.x, b.y - a.y
    if abs(dx) + abs(dy) != 1:
        raise ValueError("Regions must be cardinally adjacent")
    if dx < 0 or dy < 0:
        first, second = second, first
    high = second.region.coordinate
    axis = "x" if dx else "y"
    width, height = first.region_width_tiles, first.region_height_tiles
    return SharedEdgePlan(
        world_id=first.world_id,
        first_region_id=first.region.region_id,
        second_region_id=second.region.region_id,
        first_input_fingerprint=first.fingerprint,
        second_input_fingerprint=second.fingerprint,
        axis=axis,
        boundary_coordinate=high.x * width if axis == "x" else high.y * height,
        edge_length=height if axis == "x" else width,
        crossings=crossings,
    )
