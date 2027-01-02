"""Deterministic resource layer adapter for existing terrain crystal anchors."""
from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from .contracts import GenerationModuleDefinition, GenerationRequest, RegionArtifact
from .layers import LAYER_SCHEMA_VERSION, RegionLayerArtifact
from .terrain import GENERATOR_ID as TERRAIN_GENERATOR_ID

GENERATOR_ID = "knowcraft.resources.crystal-anchors"
GENERATOR_VERSION = "1"


class CrystalAnchorResourceModule:
    """Materialize legacy crystal anchors as a separately versioned resource layer."""

    def __init__(self) -> None:
        self._definition = GenerationModuleDefinition(
            module_id=GENERATOR_ID,
            version=GENERATOR_VERSION,
            dependencies=(TERRAIN_GENERATOR_ID,),
            output_schema_version=LAYER_SCHEMA_VERSION,
            max_output_bytes=1_048_576,
            output_kind="resource",
        )

    @property
    def definition(self) -> GenerationModuleDefinition:
        return self._definition

    def execute(
        self,
        request: GenerationRequest,
        dependencies: Mapping[str, Any],
    ) -> RegionLayerArtifact:
        terrain = dependencies.get(TERRAIN_GENERATOR_ID)
        if not isinstance(terrain, RegionArtifact):
            raise ValueError("crystal resource module requires the terrain RegionArtifact")
        payload = json.loads(terrain.payload_json)
        tiles = payload.get("tiles")
        if not isinstance(tiles, list):
            raise ValueError("terrain artifact has no tile collection")
        elements = [
            {
                "element_id": f"crystal-{tile['world_x']}-{tile['world_y']}",
                "type_id": "crystal",
                "world_x": tile["world_x"],
                "world_y": tile["world_y"],
                "footprint_width": 1,
                "footprint_height": 1,
                "properties": {"placement_source": "terrain.crystal_anchor"},
            }
            for tile in tiles
            if isinstance(tile, dict) and tile.get("crystal_anchor") is True
        ]
        return RegionLayerArtifact.create(
            request=request,
            layer_id=GENERATOR_ID,
            layer_version=GENERATOR_VERSION,
            layer_kind="resource",
            elements=elements,
        )
