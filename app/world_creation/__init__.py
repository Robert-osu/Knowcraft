"""Knowcraft World Creation subsystem.
ROLE: define, generate, and validate independent Region artifacts before publication.
FLOW: definition/layout/profile -> registered deterministic module DAG -> validation.
LEVELS: L1 World; L2 modular generation; L3 contracts, registry, executor, seed, terrain, layers, validator.
STATUS: PARTIAL — executable registry/DAG, terrain/resource/starting-base object modules, layer validation, immutable PostgreSQL persistence, read-only Runtime handoff, and a verified Headquarters spawn-candidate resolver are implemented.
NEXT: mutable durable Region-state snapshots and live replication; keep account/player identity outside immutable World Creation.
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
from .generation import (
    GenerationExecutionError, GenerationExecutor, GenerationModule,
    GenerationModuleRegistry, build_default_generation_registry,
)
from .layout import create_rectangular_layout
from .layers import LAYER_SCHEMA_VERSION, RegionLayerArtifact, RegionLayerError
from .pipeline import GenerationPipelineError, plan_generation_pipeline
from .seed import DeterministicRandom, derive_seed
from .terrain_world import PreparedTerrainWorld, prepare_terrain_world
from .terrain_projection import project_terrain
from .terrain import TerrainGenerationError, generate_terrain_region
from .resources import CrystalAnchorResourceModule
from .objects import StartingBaseObjectModule
from .game_world import initial_game_world
from .validator import ValidationFinding, WorldValidationReport, validate_world
from .postgres_repository import (
    PostgresWorldRepository, PublishedWorldSnapshot, WorldPublicationError,
)
from .runtime_bootstrap import (
    PublishedRegionTerrain, build_published_terrain_modules, register_published_regions,
)
from .client_snapshot import project_published_world_snapshot
from .spawn import (
    HeadquartersSpawnError, WorldSpawnPoint, resolve_headquarters_spawn_point,
)

__all__ = [
    "DeterministicRandom", "GenerationModuleDefinition", "GenerationPipelineError",
    "GenerationExecutionError", "GenerationExecutor", "GenerationModule",
    "GenerationModuleRegistry", "build_default_generation_registry",
    "GenerationRequest", "RegionArtifact", "RegionCoordinate", "RegionGenerationProfile",
    "RegionLayout", "RegionPlacementSpec", "RegionLayerArtifact", "RegionLayerError",
    "LAYER_SCHEMA_VERSION", "TerrainGenerationError", "ValidationFinding",
    "WorldDefinition", "WorldLifecycleState", "WorldManifest", "WorldValidationReport",
    "create_rectangular_layout", "derive_seed", "generate_terrain_region",
    "plan_generation_pipeline", "validate_world", "PreparedTerrainWorld",
    "prepare_terrain_world", "project_terrain", "initial_game_world", "CrystalAnchorResourceModule",
    "StartingBaseObjectModule", "PostgresWorldRepository",
    "PublishedWorldSnapshot", "WorldPublicationError", "PublishedRegionTerrain",
    "build_published_terrain_modules", "register_published_regions",
    "project_published_world_snapshot",
    "HeadquartersSpawnError", "WorldSpawnPoint", "resolve_headquarters_spawn_point",
]
