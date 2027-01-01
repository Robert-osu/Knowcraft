"""Terrain-only World Creation orchestration.

ROLE: generate independent Region terrain artifacts and validate World coverage.
STATUS: partial; in-memory preparation only, not publication or gameplay.
LIMITS: no database, runtime ownership, client transport or object generation.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass

from .contracts import (
    GenerationRequest, RegionArtifact, RegionGenerationProfile, RegionLayout,
    WorldDefinition,
)
from .terrain import generate_terrain_region
from .validator import WorldValidationReport, validate_world


@dataclass(frozen=True, slots=True)
class PreparedTerrainWorld:
    definition: WorldDefinition
    layout: RegionLayout
    artifacts: tuple[RegionArtifact, ...]
    validation: WorldValidationReport


def prepare_terrain_world(
    definition: WorldDefinition,
    layout: RegionLayout,
    *,
    default_profile: RegionGenerationProfile,
    region_profiles: Mapping[str, RegionGenerationProfile] | None = None,
) -> PreparedTerrainWorld:
    """Generate each Region independently, then validate the complete World.

    The caller must check validation.is_valid before any publication. This
    function has no persistence or runtime side effects.
    """
    if not isinstance(definition, WorldDefinition) or not isinstance(layout, RegionLayout):
        raise TypeError("definition and layout must be WorldDefinition and RegionLayout")
    if not isinstance(default_profile, RegionGenerationProfile):
        raise TypeError("default_profile must be a RegionGenerationProfile")
    profiles = {} if region_profiles is None else dict(region_profiles)
    unknown = set(profiles) - {region.region_id for region in layout.regions}
    if unknown:
        raise ValueError("unknown Region profile overrides: " + ", ".join(sorted(unknown)))
    artifacts = tuple(
        generate_terrain_region(GenerationRequest(
            world_id=definition.world_id,
            world_seed=definition.world_seed,
            definition_version=definition.version,
            layout_version=layout.version,
            region=region,
            region_width_tiles=layout.region_width_tiles,
            region_height_tiles=layout.region_height_tiles,
            profile=profiles.get(region.region_id, default_profile),
            pipeline_version=definition.pipeline_version,
            content_catalog_version=definition.content_catalog_version,
        ))
        for region in layout.regions
    )
    report = validate_world(
        definition, layout, artifacts,
        default_profile=default_profile, region_profiles=profiles,
    )
    return PreparedTerrainWorld(definition, layout, artifacts, report)
