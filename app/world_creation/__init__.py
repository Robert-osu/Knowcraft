"""Knowcraft World Creation subsystem.
ROLE: expose immutable world-generation contracts without importing Region Runtime.
FLOW: definition/layout/profile -> deterministic request -> terrain artifacts with overlap halos -> boundary reconciliation.
LEVELS: L1 persistent World; L2 modular generation; L3 contracts, seed, terrain, boundaries, DAG.
STATUS: PARTIAL — domain contracts, layout, seed, DAG, terrain, and boundary reconciliation exist.
NEXT: world-level validation, PostgreSQL persistence/publication, runtime handoff.
LIMITS: no DB, network, Scheduler, ownership, or gameplay operations; no import side effects.
"""
from .boundaries import BoundaryReconciliationError, reconcile_region_boundary
from .contracts import (
    BoundaryReconciliation, GenerationModuleDefinition, GenerationRequest, RegionArtifact,
    RegionGenerationProfile, RegionLayout, RegionPlacementSpec, RegionCoordinate,
    WorldDefinition, WorldLifecycleState, WorldManifest,
)
from .layout import create_rectangular_layout
from .pipeline import GenerationPipelineError, plan_generation_pipeline
from .seed import DeterministicRandom, derive_seed
from .terrain import TerrainGenerationError, generate_terrain_region

__all__ = [
    "BoundaryReconciliation", "BoundaryReconciliationError", "DeterministicRandom",
    "GenerationModuleDefinition", "GenerationPipelineError", "GenerationRequest",
    "RegionArtifact", "RegionCoordinate", "RegionGenerationProfile", "RegionLayout",
    "RegionPlacementSpec", "TerrainGenerationError", "WorldDefinition",
    "WorldLifecycleState", "WorldManifest", "create_rectangular_layout", "derive_seed",
    "generate_terrain_region", "plan_generation_pipeline", "reconcile_region_boundary",
]
