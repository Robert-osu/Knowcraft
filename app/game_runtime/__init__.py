"""Server-authoritative runtime foundation for Knowcraft worlds."""

from .activity import ServerWorldActivityManager
from .runtime import ServerWorldRuntime
from .control_plane import (
    ChunkCoordinate,
    RegionDefinition,
    RegionPlacement,
    ServerNode,
    WorldControlPlane,
)
from .region_runtime import ServerMultiRegionRuntime
from .persistence import (
    ConcurrentControlPlaneUpdate,
    SQLAlchemyWorldControlPlaneRepository,
    WorldControlPlaneRecord,
)
from .gameplay_persistence import (
    CommandExecution,
    DomainEvent,
    DurableCommandOutcome,
    GameplayPersistenceConflict,
    SQLAlchemyGameplayRepository,
)
from .resources import ResourceDescriptor, ResourceRegistry, ResourceRegistryError, SystemResourceAccess
from .scheduler import ServerSimulationScheduler
from .system_registry import (
    SystemDescriptor,
    SystemLifecycle,
    SystemRegistry,
    SystemRegistryError,
)

__all__ = [
    "ServerWorldActivityManager",
    "ServerWorldRuntime",
    "ChunkCoordinate",
    "RegionDefinition",
    "RegionPlacement",
    "ServerNode",
    "WorldControlPlane",
    "ServerMultiRegionRuntime",
    "ConcurrentControlPlaneUpdate",
    "SQLAlchemyWorldControlPlaneRepository",
    "WorldControlPlaneRecord",
    "CommandExecution",
    "DomainEvent",
    "DurableCommandOutcome",
    "GameplayPersistenceConflict",
    "SQLAlchemyGameplayRepository",
    "ServerSimulationScheduler",
    "ResourceDescriptor",
    "ResourceRegistry",
    "ResourceRegistryError",
    "SystemResourceAccess",
    "SystemDescriptor",
    "SystemLifecycle",
    "SystemRegistry",
    "SystemRegistryError",
]
