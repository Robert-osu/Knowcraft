"""Knowcraft World Creation subsystem.
ROLE: define, generate, and validate independent Region artifacts before publication.
FLOW: definition/layout/profile -> deterministic Region-local generation -> World validation.
LEVELS: L1 World; L2 modular generation; L3 contracts, seed, terrain, layers, DAG, validator.
STATUS: PARTIAL — domain foundation, Region-local terrain generation, layer artifact contracts, validation, and immutable PostgreSQL publication/read adapters exist in source.
NEXT: concrete resource/object generators, layer manifest integration, and database role provisioning/migration; published terrain loading is wired as an opt-in application-lifespan path.
LIMITS: no cross-Region generation dependency, automatic DB setup, network, Scheduler, ownership, or gameplay.
"""
from .contracts import (
    GenerationModuleDefinition,
    GenerationRequest,
    RegionArtifact,
    RegionGenerationProfile,
    RegionLayout,
    RegionPlacementSpec,
    RegionCoordinate,
    WorldDefinition,
    WorldLifecycleState,
    WorldManifest,
)
from .layout import create_rectangular_layout
from .layers import LAYER_SCHEMA_VERSION, RegionLayerArtifact, RegionLayerError
from .pipeline import GenerationPipelineError, plan_generation_pipeline
from .seed import DeterministicRandom, derive_seed
from .terrain_world import PreparedTerrainWorld, prepare_terrain_world
from .terrain_projection import project_terrain
from .terrain import TerrainGenerationError, generate_terrain_region
from .validator import ValidationFinding, WorldValidationReport, validate_world
from .postgres_repository import (
    PostgresWorldRepository, PublishedWorldSnapshot, WorldPublicationError,
)
from .runtime_bootstrap import (
    PublishedRegionTerrain, build_published_terrain_modules, register_published_regions,
)

__all__ = [
    "DeterministicRandom", "GenerationModuleDefinition", "GenerationPipelineError",
    "GenerationRequest", "RegionArtifact", "RegionCoordinate", "RegionGenerationProfile",
    "RegionLayout", "RegionPlacementSpec", "RegionLayerArtifact", "RegionLayerError",
    "LAYER_SCHEMA_VERSION", "TerrainGenerationError", "ValidationFinding",
    "WorldDefinition", "WorldLifecycleState", "WorldManifest", "WorldValidationReport",
    "create_rectangular_layout", "derive_seed", "generate_terrain_region",
    "plan_generation_pipeline", "validate_world", "PreparedTerrainWorld",
    "prepare_terrain_world", "project_terrain", "PostgresWorldRepository",
    "PublishedWorldSnapshot", "WorldPublicationError", "PublishedRegionTerrain",
    "build_published_terrain_modules", "register_published_regions",
]
