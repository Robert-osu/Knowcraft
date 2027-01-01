"""Bind canonical shared-edge plans to generation without circular fingerprints.

ROLE: immutable boundary input envelope for a base GenerationRequest.
FLOW: base requests -> shared plans -> per-Region envelope -> artifact -> validation.
STATUS: implemented for explicit plans; feature routing and corner junctions are not implemented.
LIMITS: no persistence or runtime; the base request fingerprint excludes plans by design.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json

from .contracts import GenerationRequest, RegionArtifact, canonical_json
from .shared_edges import SharedEdgePlan
from .terrain import generate_terrain_region


@dataclass(frozen=True, slots=True)
class BoundaryInputs:
    """Plans incident to one base request; digest binds the request and sorted plans."""
    request: GenerationRequest
    plans: tuple[SharedEdgePlan, ...]

    def __post_init__(self) -> None:
        if not isinstance(self.request, GenerationRequest):
            raise TypeError("request must be a GenerationRequest")
        if not isinstance(self.plans, tuple) or any(not isinstance(p, SharedEdgePlan) for p in self.plans):
            raise TypeError("plans must be a tuple of SharedEdgePlan")
        seen = set()
        r = self.request
        for p in self.plans:
            rid = r.region.region_id
            if p.world_id != r.world_id or rid not in (p.first_region_id, p.second_region_id):
                raise ValueError("plan does not belong to this World/Region")
            first = rid == p.first_region_id
            expected = p.first_input_fingerprint if first else p.second_input_fingerprint
            if expected != r.fingerprint:
                raise ValueError("plan base input fingerprint mismatch")
            axis = p.axis
            c = r.region.coordinate
            width, height = r.region_width_tiles, r.region_height_tiles
            coordinate = ((c.x + (1 if first else 0)) * width if axis == "x"
                          else (c.y + (1 if first else 0)) * height)
            length = height if axis == "x" else width
            if coordinate != p.boundary_coordinate or length != p.edge_length:
                raise ValueError("plan geometry mismatch")
            key = (axis, coordinate)
            if key in seen:
                raise ValueError("duplicate plan for Region edge")
            seen.add(key)
        object.__setattr__(self, "plans", tuple(sorted(self.plans, key=lambda p: (p.axis, p.boundary_coordinate))))

    @property
    def digest(self) -> str:
        return hashlib.sha256(canonical_json({
            "version": "boundary-inputs-v1",
            "base_input_fingerprint": self.request.fingerprint,
            "plans": [p.digest for p in self.plans],
        }).encode("utf-8")).hexdigest()

    def descriptor(self) -> dict:
        return {"version": "boundary-inputs-v1", "digest": self.digest,
                "plan_digests": [p.digest for p in self.plans]}


def generate_planned_terrain(inputs: BoundaryInputs) -> RegionArtifact:
    """Generate base terrain and bind the boundary context into its payload.

    Terrain v1 has no connected features: plans are provenance only, not routing.
    """
    if not isinstance(inputs, BoundaryInputs):
        raise TypeError("inputs must be BoundaryInputs")
    base = generate_terrain_region(inputs.request)
    payload = json.loads(base.payload_json)
    payload["boundary_inputs"] = inputs.descriptor()
    return RegionArtifact.create(request=inputs.request, schema_version=base.schema_version, payload=payload)
