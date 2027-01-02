"""Initial playable World configuration.

ROLE: define the bounded 64x64 World for the first server/client integration.
STATUS: PARTIAL — configuration only; not persisted or published.
LIMITS: no runtime, database, character or client side effects. Each Region
owns exactly 16x16 tiles. The caller supplies the World identity and seed.
"""
from __future__ import annotations

from .contracts import (
    RegionCoordinate, RegionGenerationProfile, RegionLayout, RegionPlacementSpec,
    WorldDefinition,
)
from .terrain import GENERATOR_ID, GENERATOR_VERSION
from .resources import GENERATOR_ID as RESOURCE_GENERATOR_ID, GENERATOR_VERSION as RESOURCE_GENERATOR_VERSION
from .objects import GENERATOR_ID as OBJECT_GENERATOR_ID, GENERATOR_VERSION as OBJECT_GENERATOR_VERSION


def initial_game_world(
    world_id: str, world_seed: int,
) -> tuple[WorldDefinition, RegionLayout, RegionGenerationProfile]:
    """Build immutable inputs for terrain and selected-layer preparation; never publish."""
    profile = RegionGenerationProfile(
        profile_id="default-terrain",
        version="3",
        generator_id=GENERATOR_ID,
        generator_version=GENERATOR_VERSION,
        module_versions=(
            (OBJECT_GENERATOR_ID, OBJECT_GENERATOR_VERSION),
            (RESOURCE_GENERATOR_ID, RESOURCE_GENERATOR_VERSION),
        ),
    )
    layout = RegionLayout(
        layout_id="initial-64",
        version="1",
        region_width_tiles=16,
        region_height_tiles=16,
        regions=tuple(
            RegionPlacementSpec(
                region_id=f"region-{x}-{y}",
                coordinate=RegionCoordinate(x, y),
            )
            for y in range(4)
            for x in range(4)
        ),
    )
    definition = WorldDefinition(
        world_id=world_id,
        version="3",
        world_seed=world_seed,
        layout_id=layout.layout_id,
        layout_version=layout.version,
        default_profile_id=profile.profile_id,
        default_profile_version=profile.version,
        pipeline_version="3",
        content_catalog_version="2",
    )
    return definition, layout, profile
