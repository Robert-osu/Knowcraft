"""Read-only client projection of a generated terrain artifact.

ROLE: adapt World Creation terrain output for the authenticated published-World snapshot.
STATUS: IMPLEMENTED IN SOURCE — verified immutable terrain projection; no mutable gameplay state.
LIMITS: never use this projection as a replacement for authoritative runtime state.
"""
from __future__ import annotations

import json
from typing import Any

from .contracts import RegionArtifact
from .terrain import ARTIFACT_SCHEMA_VERSION


def project_terrain(artifact: RegionArtifact) -> dict[str, Any]:
    """Return a detached JSON-compatible view of a verified terrain artifact."""
    if not isinstance(artifact, RegionArtifact):
        raise TypeError("artifact must be a RegionArtifact")
    if artifact.schema_version != ARTIFACT_SCHEMA_VERSION:
        raise ValueError("unsupported terrain artifact schema")
    if not artifact.verify_digest():
        raise ValueError("terrain artifact digest mismatch")
    payload = json.loads(artifact.payload_json)
    return {
        "world_id": artifact.world_id,
        "region_id": artifact.region_id,
        "region_x": artifact.coordinate.x,
        "region_y": artifact.coordinate.y,
        "generation_fingerprint": artifact.generation_fingerprint,
        "content_digest": artifact.content_digest,
        "schema_version": artifact.schema_version,
        "terrain": payload,
    }

def project_terrain_world(world: "PreparedTerrainWorld") -> dict[str, Any]:
    """Project only a fully validated prepared terrain world; not a live snapshot."""
    from .terrain_world import PreparedTerrainWorld

    if not isinstance(world, PreparedTerrainWorld):
        raise TypeError("world must be a PreparedTerrainWorld")
    if not world.validation.is_valid:
        raise ValueError("cannot project an invalid terrain world")
    return {
        "world_id": world.definition.world_id,
        "definition_version": world.definition.version,
        "layout_id": world.layout.layout_id,
        "layout_version": world.layout.version,
        "region_width_tiles": world.layout.region_width_tiles,
        "region_height_tiles": world.layout.region_height_tiles,
        "validation_digest": world.validation.report_digest,
        "regions": [project_terrain(artifact) for artifact in world.artifacts],
    }
