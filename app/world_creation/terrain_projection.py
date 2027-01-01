"""Read-only client projection of a generated terrain artifact.

ROLE: adapt World Creation terrain output for a future client snapshot.
STATUS: PARTIAL — projection only; no publication, HTTP transport or gameplay state.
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
