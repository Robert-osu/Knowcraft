"""Public entry points for the Knowcraft server runtime scaffold.

ROLE: expose runtime building blocks without starting a world or Region.
FLOW: application host constructs the canonical Region Runtime -> Region Runtime
owns Scheduler instances -> Scheduler owns system/resource execution; metadata,
activity, command, and recovery contracts remain explicit interfaces.
LEVELS: L1 server runtime architecture -> L2 public package boundary -> L3 exports.
NEXT: keep the public API aligned with the application-lifespan-owned multi-Region
host and the etcd-backed consensus ownership adapter.
TODO: importing this package must remain side-effect free. Keep the legacy
single-Scheduler host exported only while compatibility callers require it.
"""

from .activity import ServerWorldActivityManager
from .contracts import (
    COMMAND_STATUS_TRANSITIONS,
    CommandEnvelope,
    CommandIdentity,
    CommandStatus,
)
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
from .coordinator_capability import (\n    CoordinatorAttestation,\n    CoordinatorAttestationPayload,\n    CoordinatorAttestationRejected,\n    sign_coordinator_attestation,\n    verify_coordinator_attestation,\n)\nfrom .etcd_control_plane import (
    EtcdControlPlaneError,
    EtcdV3ControlPlaneClient,
    RegionAlreadyOwned,
)
from .ownership_protocol import (
    ConsensusControlPlaneClient,
    OwnershipState,
    RegionOwnershipController,
    RegionOwnershipGrant,
)
from .postgres_gameplay_persistence import PostgresCommandReceiptRepository
from .postgres_outbox_relay import (
    OutboxDispatchResult,
    OutboxEvent,
    OutboxPublisher,
    PostgresOutboxRelay,
)
from .postgres_authoritative_commit import (
    AuthoritativeCommitResult,
    AuthoritativeEvent,
    CommandReceiptConflict,
    ControlPlaneCommitCapability,
    OwnerCommitCapability,
    OwnershipFenceRejected,
    PostgresAuthoritativeCommitter,
    RegionStateConflict,
    RegionStateSnapshot,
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
    "CoordinatorAttestation",\n    "CoordinatorAttestationPayload",\n    "CoordinatorAttestationRejected",\n    "sign_coordinator_attestation",\n    "verify_coordinator_attestation",\n    "ServerWorldActivityManager",
    "COMMAND_STATUS_TRANSITIONS",
    "CommandEnvelope",
    "CommandIdentity",
    "CommandStatus",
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
    "ConsensusControlPlaneClient",
    "EtcdControlPlaneError",
    "EtcdV3ControlPlaneClient",
    "RegionAlreadyOwned",
    "OwnershipState",
    "RegionOwnershipController",
    "RegionOwnershipGrant",
    "PostgresCommandReceiptRepository",
    "OutboxDispatchResult",
    "OutboxEvent",
    "OutboxPublisher",
    "PostgresOutboxRelay",
    "AuthoritativeCommitResult",
    "AuthoritativeEvent",
    "CommandReceiptConflict",
    "ControlPlaneCommitCapability",
    "OwnerCommitCapability",
    "OwnershipFenceRejected",
    "PostgresAuthoritativeCommitter",
    "RegionStateConflict",
    "RegionStateSnapshot",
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
