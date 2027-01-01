"""Knowcraft World Creation subsystem.

ROLE: expose immutable world-generation contracts without importing Region Runtime.
FLOW: definition/layout/profile -> deterministic request -> planned generation DAG ->
immutable Region artifacts -> validated manifest (persistence/publication adapters follow).
LEVELS: L1 = persistent World creation; L2 = deterministic modular generation; L3 = contracts,
seed derivation, and pipeline planning.
STATUS: PARTIAL — pure domain contracts, layout planning, seed derivation, and DAG planning
exist in source. Generation stages, boundary reconciliation, validation, persistence,
publication, and runtime handoff are not yet integrated.
NEXT: implement canonical boundary contracts and the first pure terrain/profile stages.
LIMITS: this package performs no database, network, Scheduler, Region ownership, or gameplay
operations. Importing it has no startup side effects.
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
from .pipeline import GenerationPipelineError, plan_generation_pipeline
from .seed import DeterministicRandom, derive_seed

__all__ = [
    "DeterministicRandom",
    "GenerationModuleDefinition",
    "GenerationPipelineError",
    "GenerationRequest",
    "RegionArtifact",
    "RegionCoordinate",
    "RegionGenerationProfile",
    "RegionLayout",
    "RegionPlacementSpec",
    "WorldDefinition",
    "WorldLifecycleState",
    "WorldManifest",
    "create_rectangular_layout",
    "derive_seed",
    "plan_generation_pipeline",
]
