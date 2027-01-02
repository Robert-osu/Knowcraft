"""Multi-layer World Creation orchestration through the module executor.

ROLE: execute registered Region generation modules and validate World coverage.
STATUS: partial; terrain and selected Region layer outputs are aggregated and validated.
LIMITS: object placement and live gameplay entity initialization remain separate.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass

from .contracts import (
    GenerationRequest, RegionArtifact, RegionGenerationProfile, RegionLayout,
    WorldDefinition,
)
from .generation import (
    GenerationExecutor, GenerationModuleRegistry, build_default_generation_registry,
)
from .layers import RegionLayerArtifact
from .validator import WorldValidationReport, validate_world


@dataclass(frozen=True, slots=True)
class PreparedTerrainWorld:
    definition: WorldDefinition
    layout: RegionLayout
    artifacts: tuple[RegionArtifact, ...]
    validation: WorldValidationReport
    layer_artifacts: tuple[RegionLayerArtifact, ...] = ()


def prepare_terrain_world(
    definition: WorldDefinition,
    layout: RegionLayout,
    *,
    default_profile: RegionGenerationProfile,
    region_profiles: Mapping[str, RegionGenerationProfile] | None = None,
    module_registry: GenerationModuleRegistry | None = None,
) -> PreparedTerrainWorld:
    """Generate each Region via its registered module and validate World coverage.

    The profile's generator ID selects the executable root module. Its declared
    dependencies are resolved and executed by GenerationExecutor. The caller
    must check validation.is_valid before publication; this function has no
    persistence or runtime side effects.
    """
    if not isinstance(definition, WorldDefinition) or not isinstance(layout, RegionLayout):
        raise TypeError("definition and layout must be WorldDefinition and RegionLayout")
    if not isinstance(default_profile, RegionGenerationProfile):
        raise TypeError("default_profile must be a RegionGenerationProfile")
    profiles = {} if region_profiles is None else dict(region_profiles)
    unknown = set(profiles) - {region.region_id for region in layout.regions}
    if unknown:
        raise ValueError("unknown Region profile overrides: " + ", ".join(sorted(unknown)))

    registry = module_registry or build_default_generation_registry()
    executor = GenerationExecutor(registry)
    artifacts_list: list[RegionArtifact] = []
    layer_artifacts_list: list[RegionLayerArtifact] = []
    for region in layout.regions:
        request = GenerationRequest(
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
        )
        outputs = executor.execute(request)
        artifact = outputs[request.profile.generator_id]
        if not isinstance(artifact, RegionArtifact):
            raise TypeError(
                "terrain preparation root module must return a RegionArtifact"
            )
        artifacts_list.append(artifact)
        for module_id, output in outputs.items():
            if module_id == request.profile.generator_id:
                continue
            if not isinstance(output, RegionLayerArtifact):
                raise TypeError(
                    f"selected generation module {module_id!r} returned an "
                    "unsupported artifact type; only RegionLayerArtifact is accepted "
                    "for non-root outputs"
                )
            layer_artifacts_list.append(output)

    artifacts = tuple(artifacts_list)
    layer_artifacts = tuple(layer_artifacts_list)
    report = validate_world(
        definition, layout, artifacts,
        default_profile=default_profile, region_profiles=profiles,
        layer_artifacts=layer_artifacts,
    )
    return PreparedTerrainWorld(
        definition, layout, artifacts, report, layer_artifacts,
    )
