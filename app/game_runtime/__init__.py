"""Public entry points for the Knowcraft server runtime scaffold.

ROLE: expose the runtime building blocks without starting a world or Region.
FLOW: host -> Region Runtime -> Scheduler -> systems/resources; metadata and
recovery contracts are separate interfaces.
TODO: keep exports aligned with the chosen canonical host as the scaffold grows.
LEVELS: L1 runtime architecture → L2 public package boundary. (see docs/architecture/server-runtime-implementation-roadmap.md).
NEXT: keep exports aligned with the canonical Region host; no runtime behavior belongs here.
"""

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
