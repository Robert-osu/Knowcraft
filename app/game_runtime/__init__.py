"""Public API for the Knowcraft server runtime package.

ROLE: expose runtime building blocks without starting a world or Region.
FLOW: FastAPI lifespan in app/main.py owns the application module host -> the gameplay
adapter owns ServerMultiRegionRuntime -> that host configures each Region's gameplay
modules before its Scheduler starts -> Scheduler commits through explicit persistence,
ownership, and recovery boundaries. This package only exports those building blocks.
LEVELS: L1 = server/Region/Owner/Coordinator/Worker architecture; L2 = runtime
subsystems (hosting, scheduling, ownership, persistence, recovery); L3 = concrete
Python modules, classes, adapters, and protocols.
STATUS: IMPLEMENTED IN SOURCE — public exports are defined and package import is
side-effect free; application lifespan composition is wired in app/main.py. The local PostgreSQL grant provider and etcd adapter are exported; migration and
deployment verification remain separate.
NEXT: keep exports aligned with the canonical host; retire the legacy single-Scheduler
host only after all compatibility callers have migrated.
LIMITS: exported interfaces do not imply that every distributed workflow is complete.
"""

from .activity import ServerWorldActivityManager
from .contracts import (
    COMMAND_STATUS_TRANSITIONS,
    CommandEnvelope,
    CommandIdentity,
    DomainEvent,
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
from .coordinator_capability import (
    CoordinatorAttestation,
    CoordinatorAttestationPayload,
    CoordinatorAttestationRejected,
    sign_coordinator_attestation,
    verify_coordinator_attestation,
)
from .postgres_local_control_plane import (
    LocalControlPlaneError,
    PostgresLocalControlPlaneClient,
)
from .etcd_control_plane import (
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
from .headquarters_assignment_consumer import (
    ASSIGNMENT_COMPLETED_EVENT,
    ASSIGNMENT_FAILED_EVENT,
    ASSIGNMENT_REPORT_CONSUMER_ID,
    create_headquarters_assignment_report_publisher,
)
from .postgres_event_inbox import (
    InboxConsumeResult,
    InboxIdentityConflict,
    InboxIncompleteDelivery,
    PostgresInboxConsumer,
    PostgresInboxPublisher,
)
from .postgres_outbox_relay import (
    OutboxDispatchResult,
    OutboxEvent,
    OutboxPublisher,
    OutboxRelayWorker,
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
from .scheduler import (
    EFFECT_POLICY_LOCAL_ONLY,
    EFFECT_POLICY_OUTBOX_ONLY,
    ServerSimulationScheduler,
    SimulationContext,
)
from .region_modules import (
    RegionModule,
    RegionModuleDefinition,
    RegionModuleContext,
    RegionModuleHost,
    RegionModuleRegistrationError,
    RegionEventBus,
    build_region_modules,
)
from .player_actors import (
    PlayerActorModule, PlayerSpawnSlot, player_actor_module_definition,
)
from .system_registry import (
    SystemDescriptor,
    SystemLifecycle,
    SystemRegistry,
    SystemRegistryError,
)

__all__ = [
    "CoordinatorAttestation",
    "CoordinatorAttestationPayload",
    "CoordinatorAttestationRejected",
    "sign_coordinator_attestation",
    "verify_coordinator_attestation",
    "ServerWorldActivityManager",
    "COMMAND_STATUS_TRANSITIONS",
    "CommandEnvelope",
    "CommandIdentity",
    "DomainEvent",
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
    "LocalControlPlaneError",
    "PostgresLocalControlPlaneClient",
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
    "OutboxRelayWorker",
    "PostgresOutboxRelay",
    "InboxConsumeResult",
    "InboxIdentityConflict",
    "InboxIncompleteDelivery",
    "PostgresInboxConsumer",
    "PostgresInboxPublisher",
    "ASSIGNMENT_COMPLETED_EVENT",
    "ASSIGNMENT_FAILED_EVENT",
    "ASSIGNMENT_REPORT_CONSUMER_ID",
    "create_headquarters_assignment_report_publisher",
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
    "EFFECT_POLICY_LOCAL_ONLY",
    "EFFECT_POLICY_OUTBOX_ONLY",
    "ServerSimulationScheduler",
    "SimulationContext",
    "RegionModule",
    "RegionModuleDefinition",
    "RegionModuleContext",
    "RegionModuleHost",
    "RegionModuleRegistrationError",
    "RegionEventBus",
    "build_region_modules",
    "PlayerActorModule",
    "PlayerSpawnSlot",
    "player_actor_module_definition",
    "ResourceDescriptor",
    "ResourceRegistry",
    "ResourceRegistryError",
    "SystemResourceAccess",
    "SystemDescriptor",
    "SystemLifecycle",
    "SystemRegistry",
    "SystemRegistryError",
]
