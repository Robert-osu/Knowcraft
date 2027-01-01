"""Knowcraft World Creation subsystem.
ROLE: expose immutable world-generation contracts without importing Region Runtime.
FLOW: definition/layout/profile -> deterministic request -> terrain artifacts -> boundary and world validation.
LEVELS: L1 persistent World; L2 modular generation; L3 contracts, seed, terrain, boundaries, DAG, validator.
STATUS: PARTIAL — domain foundation, terrain generation, boundary reconciliation, and world validation exist.
NEXT: connected-feature routing, PostgreSQL persistence/publication, runtime handoff.
LIMITS: no DB, network, Scheduler, ownership, or gameplay operations; no import side effects.
"""
from .boundary_inputs import BoundaryInputs, generate_planned_terrain
from .boundaries import BoundaryReconciliationError, reconcile_region_boundary
from .contracts import (
    BoundaryReconciliation, GenerationModuleDefinition, GenerationRequest, RegionArtifact,
    RegionGenerationProfile, RegionLayout, RegionPlacementSpec, RegionCoordinate,
    WorldDefinition, WorldLifecycleState, WorldManifest,
)
from .layout import create_rectangular_layout
from .pipeline import GenerationPipelineError, plan_generation_pipeline
from .seed import DeterministicRandom, derive_seed
from .shared_edges import EdgeCrossing, SharedEdgePlan, plan_shared_edge
from .terrain import TerrainGenerationError, generate_terrain_region
from .validator import ValidationFinding, WorldValidationReport, validate_world

__all__ = [
    "BoundaryInputs", "generate_planned_terrain",
    "EdgeCrossing", "SharedEdgePlan", "plan_shared_edge",
    "BoundaryReconciliation", "BoundaryReconciliationError", "DeterministicRandom",
    "GenerationModuleDefinition", "GenerationPipelineError", "GenerationRequest",
    "RegionArtifact", "RegionCoordinate", "RegionGenerationProfile", "RegionLayout",
    "RegionPlacementSpec", "TerrainGenerationError", "ValidationFinding",
    "WorldDefinition", "WorldLifecycleState", "WorldManifest", "WorldValidationReport",
    "create_rectangular_layout", "derive_seed", "generate_terrain_region",
    "plan_generation_pipeline", "reconcile_region_boundary", "validate_world",
]
