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
from .region_lifecycle import (
    REGION_LIFECYCLE_TRANSITIONS,
    RegionLifecycleController,
    RegionLifecycleSnapshot,
    RegionLifecycleState,
)
from .persistence import (
    ConcurrentControlPlaneUpdate,
    SQLAlchemyWorldControlPlaneRepository,
    WorldControlPlaneRecord,
)
from .gameplay_persistence import (
    CheckpointRepository,
    CommandReceipt,
    CommandReceiptRepository,
    DomainEventRecord,
    EventJournalRepository,
    GameplayPersistence,
    RecoveryPlan,
    RecoveryPlanner,
    RecoveryRequest,
    RuntimeCheckpoint,
    TaskAssignmentRecord,
    TaskAssignmentRepository,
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
    "REGION_LIFECYCLE_TRANSITIONS",
    "RegionLifecycleController",
    "RegionLifecycleSnapshot",
    "RegionLifecycleState",
    "ConcurrentControlPlaneUpdate",
    "SQLAlchemyWorldControlPlaneRepository",
    "WorldControlPlaneRecord",
    "CheckpointRepository",
    "CommandReceipt",
    "CommandReceiptRepository",
    "DomainEventRecord",
    "EventJournalRepository",
    "GameplayPersistence",
    "RecoveryPlan",
    "RecoveryPlanner",
    "RecoveryRequest",
    "RuntimeCheckpoint",
    "TaskAssignmentRecord",
    "TaskAssignmentRepository",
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
