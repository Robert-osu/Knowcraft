"""Read-only, integrity-checked projection of a published World for browser bootstrap.

ROLE: adapt World Creation artifacts to the authenticated Gateway's initial client snapshot.
FLOW: verified PublishedWorldSnapshot -> manifest/digest checks -> detached JSON projection.
STATUS: IMPLEMENTED IN SOURCE — immutable published World projection only.
LIMITS: not a live Region-state snapshot and not an authorization/ownership decision.
"""
from __future__ import annotations

import json
from typing import Any

from .contracts import WorldLifecycleState
from .postgres_repository import PublishedWorldSnapshot
from .terrain_projection import project_terrain
from .runtime_bootstrap import _request_for_snapshot


def project_published_world_snapshot(snapshot: PublishedWorldSnapshot) -> dict[str, Any]:
    """Build a detached JSON-safe snapshot from verified immutable publication artifacts."""
    if not isinstance(snapshot, PublishedWorldSnapshot):
        raise TypeError("snapshot must be a PublishedWorldSnapshot")
    manifest = snapshot.manifest
    definition = snapshot.definition
    layout = snapshot.layout
    if (
        manifest.lifecycle_state is not WorldLifecycleState.PUBLISHED
        or manifest.world_id != definition.world_id
        or manifest.definition_version != definition.version
        or manifest.layout_id != layout.layout_id
        or manifest.layout_version != layout.version
        or manifest.world_seed != definition.world_seed
        or manifest.pipeline_version != definition.pipeline_version
        or manifest.content_catalog_version != definition.content_catalog_version
    ):
        raise ValueError("published World manifest does not match its definition/layout")

    artifacts = {item.region_id: item for item in snapshot.artifacts}
    expected_regions = {item.region_id: item for item in layout.regions}
    if len(artifacts) != len(snapshot.artifacts) or set(artifacts) != set(expected_regions):
        raise ValueError("published terrain artifacts do not exactly cover the World layout")
    if dict(manifest.region_artifact_digests) != {
        region_id: item.content_digest for region_id, item in artifacts.items()
    }:
        raise ValueError("published terrain digests do not match the World manifest")

    layers_by_region: dict[str, list[dict[str, Any]]] = {
        region_id: [] for region_id in expected_regions
    }
    layer_digests: dict[tuple[str, str], str] = {}
    for layer in snapshot.layer_artifacts:
        key = (layer.region_id, layer.layer_id)
        if key in layer_digests or layer.region_id not in expected_regions:
            raise ValueError("published World contains duplicate or unknown Region layers")
        if not layer.verify_for(_request_for_snapshot(snapshot, layer.region_id)):
            raise ValueError(f"published Region layer integrity check failed: {layer.region_id}/{layer.layer_id}")
        layer_digests[key] = layer.content_digest
        layers_by_region[layer.region_id].append({
            "layer_id": layer.layer_id,
            "layer_version": layer.layer_version,
            "layer_kind": layer.layer_kind,
            "schema_version": layer.schema_version,
            "content_digest": layer.content_digest,
            "payload": json.loads(layer.payload_json),
        })
    expected_layer_digests = {
        (region_id, layer_id): digest
        for region_id, layer_id, digest in manifest.region_layer_artifact_digests
    }
    if expected_layer_digests != layer_digests:
        raise ValueError("published Region layer digests do not match the World manifest")

    regions: list[dict[str, Any]] = []
    for placement in layout.regions:
        artifact = artifacts[placement.region_id]
        if artifact.coordinate != placement.coordinate or not artifact.verify_digest():
            raise ValueError(f"published terrain identity/digest mismatch: {placement.region_id}")
        terrain = project_terrain(artifact)["terrain"]
        if (
            terrain.get("region_width_tiles") != layout.region_width_tiles
            or terrain.get("region_height_tiles") != layout.region_height_tiles
            or not isinstance(terrain.get("tiles"), list)
            or len(terrain["tiles"]) != layout.region_width_tiles * layout.region_height_tiles
        ):
            raise ValueError(f"published terrain geometry mismatch: {placement.region_id}")
        regions.append({
            "region_id": placement.region_id,
            "region_x": placement.coordinate.x,
            "region_y": placement.coordinate.y,
            "terrain_digest": artifact.content_digest,
            "terrain": terrain,
            "layers": sorted(layers_by_region[placement.region_id], key=lambda item: item["layer_id"]),
        })

    return {
        "world": {
            "world_id": definition.world_id,
            "definition_version": definition.version,
            "layout_id": layout.layout_id,
            "layout_version": layout.version,
            # Preserve the full unsigned 64-bit seed; JavaScript numbers cannot represent it exactly.
            "world_seed": str(definition.world_seed),
            "pipeline_version": definition.pipeline_version,
            "content_catalog_version": definition.content_catalog_version,
            "manifest_digest": manifest.digest,
            "region_width_tiles": layout.region_width_tiles,
            "region_height_tiles": layout.region_height_tiles,
            "region_count": len(regions),
        },
        "regions": regions,
    }
