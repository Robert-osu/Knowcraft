"""Versioned starting-base object catalogue and Region-local placement adapter.

The catalogue mirrors the current client building contract. It emits immutable
configuration only; it does not create live gameplay entities or mutate terrain.
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any
import json

from .contracts import GenerationModuleDefinition, GenerationRequest, RegionArtifact
from .layers import LAYER_SCHEMA_VERSION, RegionLayerArtifact
from .terrain import GENERATOR_ID as TERRAIN_GENERATOR_ID
from .starting_base_layout import (
    HEADQUARTERS_ANCHOR, HEADQUARTERS_FOOTPRINT,
    TERMINAL_OFFSET, TERMINAL_FOOTPRINT,
)

GENERATOR_ID = "knowcraft.objects.starting-base"
GENERATOR_VERSION = "1"
CATALOG_VERSION = "starting-base-v1"
GROUP_ID = "starting_base"

# These dimensions and tile-level contracts are copied from
# app/static/tile-world/core/building-system.js. Keep the catalogue versioned
# rather than coupling the server generator to browser JavaScript.
_HEADQUARTERS_COLLISION = (
    (False, False, True, True, False, False),
    (True, True, True, True, True, True),
    (True, True, True, True, True, True),
    (False, False, False, False, False, False),
    (False, False, False, False, False, False),
)
_HEADQUARTERS_OCCLUSION = (
    (True, True, True, True, True, True),
    (True, True, True, True, True, True),
    (False, False, False, False, False, False),
    (False, False, False, False, False, False),
    (False, False, False, False, False, False),
)
_TERMINAL_COLLISION = (
    (False, False, False, False),
    (False, True, True, False),
    (False, True, False, False),
    (False, False, False, False),
)
_TERMINAL_OCCLUSION = (
    (True, True, True, True),
    (True, True, True, True),
    (False, False, False, False),
    (False, False, False, False),
)


def _grid(rows: tuple[tuple[bool, ...], ...]) -> list[list[bool]]:
    return [list(row) for row in rows]


class StartingBaseObjectModule:
    """Emit the initial Headquarters + Terminal group in its owning Region."""

    def __init__(self) -> None:
        self._definition = GenerationModuleDefinition(
            module_id=GENERATOR_ID,
            version=GENERATOR_VERSION,
            dependencies=(TERRAIN_GENERATOR_ID,),
            output_schema_version=LAYER_SCHEMA_VERSION,
            max_output_bytes=262_144,
            output_kind="object",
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
            raise ValueError("starting-base module requires the terrain RegionArtifact")
        terrain_payload = json.loads(terrain.payload_json)
        if (
            terrain_payload.get("region_width_tiles") != request.region_width_tiles
            or terrain_payload.get("region_height_tiles") != request.region_height_tiles
            or not isinstance(terrain_payload.get("tiles"), list)
            or len(terrain_payload["tiles"]) != request.region_width_tiles * request.region_height_tiles
        ):
            raise ValueError("starting-base module received incompatible terrain geometry")

        elements: list[dict[str, Any]] = []
        # The initial client World places this group at (10,10) in Region (0,0).
        # Other Regions still receive an explicit empty object layer.
        if request.region.coordinate.x == 0 and request.region.coordinate.y == 0:
            if request.region_width_tiles < 16 or request.region_height_tiles < 16:
                raise ValueError("starting-base catalogue v1 requires a Region of at least 16x16")
            hx, hy = HEADQUARTERS_ANCHOR
            tx, ty = hx + TERMINAL_OFFSET[0], hy + TERMINAL_OFFSET[1]

            elements.extend((
                {
                    "element_id": f"{GROUP_ID}:headquarters",
                    "type_id": "headquarters",
                    "world_x": hx,
                    "world_y": hy,
                    "footprint_width": HEADQUARTERS_FOOTPRINT[0],
                    "footprint_height": HEADQUARTERS_FOOTPRINT[1],
                    "properties": {
                        "catalog_version": CATALOG_VERSION,
                        "name": "Штаб",
                        "asset": "/static/worlds/2d/headquarters/Isometric Sci-Fi Command Base-Photoroom.png",
                        "group_id": GROUP_ID,
                        "group_anchor": "headquarters",
                        "group_offset": {"x": 0, "y": 0},
                        "visual_width_tiles": 8,
                        "center_point": {"x": 3, "y": 2},
                        "center_point_world": {"x": hx + 3, "y": hy + 2},
                        "shadow": {
                            "opacity": 0.24, "length": 0.28, "flatten": 0.72,
                            "blur": 1.5, "crop_bottom": 0.37,
                        },
                        "collision_grid": _grid(_HEADQUARTERS_COLLISION),
                        "occlusion_grid": _grid(_HEADQUARTERS_OCCLUSION),
                        "spawn_points": [{"x": 2, "y": 3}, {"x": 3, "y": 3}],
                        "spawn_points_world": [
                            {"x": hx + 2, "y": hy + 3},
                            {"x": hx + 3, "y": hy + 3},
                        ],
                        # The legacy bootstrap chooses the rightmost available
                        # Headquarters spawn point for the initial player.
                        "initial_player_spawn": {"x": hx + 3, "y": hy + 3},
                    },
                },
                {
                    "element_id": f"{GROUP_ID}:terminal",
                    "type_id": "terminal",
                    "world_x": tx,
                    "world_y": ty,
                    "footprint_width": TERMINAL_FOOTPRINT[0],
                    "footprint_height": TERMINAL_FOOTPRINT[1],
                    "properties": {
                        "catalog_version": CATALOG_VERSION,
                        "name": "Терминал",
                        "asset": "/static/worlds/2d/headquarters/terminal.png",
                        "group_id": GROUP_ID,
                        "group_anchor": "headquarters",
                        "group_offset": {"x": -3, "y": 2},
                        "visual_width_tiles": 3,
                        "center_point": {"x": 2, "y": 2},
                        "center_point_world": {"x": tx + 2, "y": ty + 2},
                        "visual_offset_x": 19 / 60,
                        "visual_offset_y": -0.5,
                        "animation": {"frames": 3, "frame_duration_ms": 1050},
                        "shadow": {
                            "opacity": 0.34, "length": 0.42, "flatten": 0.58,
                            "blur": 2.0, "crop_bottom": 0.5,
                        },
                        "collision_grid": _grid(_TERMINAL_COLLISION),
                        "occlusion_grid": _grid(_TERMINAL_OCCLUSION),
                        "interaction_points": [
                            {"x": 2, "y": 2, "prompt": "Нажмите [Y], чтобы войти"}
                        ],
                        "interaction_points_world": [
                            {
                                "x": tx + 2,
                                "y": ty + 2,
                                "prompt": "Нажмите [Y], чтобы войти",
                            }
                        ],
                    },
                },
            ))

        return RegionLayerArtifact.create(
            request=request,
            layer_id=GENERATOR_ID,
            layer_version=GENERATOR_VERSION,
            layer_kind="object",
            elements=elements,
        )
