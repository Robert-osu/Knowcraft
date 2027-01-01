"""Knowcraft World Creation subsystem.
ROLE: define, generate, and validate independent Region artifacts before publication.
FLOW: definition/layout/profile -> deterministic Region-local generation -> World validation.
LEVELS: L1 World; L2 modular generation; L3 contracts, seed, terrain, layers, DAG, validator.
STATUS: PARTIAL — domain foundation, Region-local terrain generation, layer artifact contracts, and world validation exist.
NEXT: concrete resource/object generators, layer manifest integration, PostgreSQL persistence/publication, runtime handoff.
LIMITS: no cross-Region generation dependency, DB, network, Scheduler, ownership, or gameplay.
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

__all__ = [
    "DeterministicRandom", "GenerationModuleDefinition", "GenerationPipelineError",
    "GenerationRequest", "RegionArtifact", "RegionCoordinate", "RegionGenerationProfile",
    "RegionLayout", "RegionPlacementSpec", "RegionLayerArtifact", "RegionLayerError",
    "LAYER_SCHEMA_VERSION", "TerrainGenerationError", "ValidationFinding",
    "WorldDefinition", "WorldLifecycleState", "WorldManifest", "WorldValidationReport",
    "create_rectangular_layout", "derive_seed", "generate_terrain_region",
    "plan_generation_pipeline", "validate_world", "PreparedTerrainWorld",
    "prepare_terrain_world", "project_terrain",
]
