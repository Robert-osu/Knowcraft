"""Local host and ingress boundary for independently scheduled Regions.

ROLE: own local Region Schedulers, their threads, readiness, command routing, and
configuration-time installation of gameplay modules.
FLOW: restore local placements -> create one Scheduler per hosted Region -> register
the configured Region module graph -> initialize on first successful tick -> admit
commands while readiness and epoch checks pass -> stop and join every owned Region thread.
LEVELS: L1 = server/Region hosting and authority architecture; L2 = runtime hosting,
readiness, and ingress; L3 = ServerMultiRegionRuntime and Region host entries.
STATUS: PARTIAL — local multi-Region hosting, per-Region scheduling, readiness, player actor bootstrap, DB-directory-backed actor location lookup, trusted direction-only movement admission, local dual-Region freeze/commit/restore orchestration, ownership grant renewal, PostgreSQL fence revocation, internal durable command-status retrieval, allowlisted committed actor snapshots, ordered Region event reads, and configuration-time gameplay module registration are wired. The host can
own an injected Outbox relay worker. A first Headquarters assignment-report consumer
and publisher factory now exist, backed by a restricted append-only report projection
and transactional Inbox deduplication.
NEXT: add authenticated cross-server Region-owner routing and live repair for failed
local transfer publication; process restart rehydrates committed Region snapshots. Inject the assignment-report publisher from application
lifespan, emit assignment terminal events from the authoritative bot workflow,
provision migration 0014 and the consumer login, and expose consumer/relay health.
LIMITS: local WorldControlPlane is placement metadata only. etcd grants provide
consensus ownership; PostgreSQL fences commits. A Region must stop on renewal failure
and release its grant only after exact DB-fence revocation.
"""

from __future__ import annotations
from contextlib import ExitStack
import logging
import traceback
from dataclasses import dataclass, field, replace
from uuid import NAMESPACE_URL, UUID, uuid5
from datetime import datetime, timezone
from threading import Event, Lock, Thread, current_thread
import time
from typing import Any, Callable, Iterable, Mapping
from .contracts import CommandEnvelope, CommandStatus
from .gameplay_persistence import CommandReceipt
from .gameplay_persistence import CommandStatusSnapshot
from .control_plane import (
    ChunkCoordinate, ControlPlaneRepository, RegionDefinition, WorldControlPlane,
)
from .scheduler import ServerSimulationScheduler
from .region_modules import RegionModuleDefinition, RegionModuleHost
from .postgres_authoritative_commit import (
    ControlPlaneCommitCapability, OwnerCommitCapability, PostgresAuthoritativeCommitter,
)
from .postgres_gameplay_persistence import PostgresCommandReceiptRepository
from .ownership_protocol import (
    ConsensusControlPlaneClient, RegionOwnershipController,
)
from .postgres_outbox_relay import OutboxPublisher, OutboxRelayWorker, PostgresOutboxRelay

logger = logging.getLogger(__name__)


def _safe_exception_diagnostic(exc: BaseException) -> tuple[str, str | None]:
    """Return exception metadata without SQL parameters or authority secrets."""
    error_type = type(exc).__name__
    sqlstate = getattr(exc, "sqlstate", None) or getattr(exc, "pgcode", None)
    if sqlstate is not None:
        sqlstate = str(sqlstate)
    # SQLAlchemy wraps DBAPI errors with statement/parameter fields. Never log
    # the wrapper text or repr: those can contain Owner/Coordinator proofs.
    original = getattr(exc, "orig", None)
    if original is not None:
        error_type = f"{error_type}/{type(original).__name__}"
        sqlstate = (
            getattr(original, "sqlstate", None)
            or getattr(original, "pgcode", None)
            or sqlstate
        )
        sqlstate = None if sqlstate is None else str(sqlstate)
    return error_type, sqlstate


def _log_region_exception(region_id: str, phase: str, exc: BaseException) -> None:
    """Log failure location and traceback frames without exception/SQL parameters."""
    error_type, sqlstate = _safe_exception_diagnostic(exc)
    frames = "".join(traceback.format_tb(exc.__traceback__))
    logger.error(
        "Region %s failed during %s: exception=%s sqlstate=%s\\n%s",
        region_id, phase, error_type, sqlstate or "unavailable", frames,
    )

@dataclass(slots=True)
class _RegionEntry:
    definition: RegionDefinition
    scheduler: ServerSimulationScheduler
    stop: Event = field(default_factory=Event)
    thread: Thread | None = None
    error: str | None = None
    ready: bool = False
    state: str = "created"
    admission_token: object = field(default_factory=object)
    admission_lock: Lock = field(default_factory=Lock)
    ownership_controller: RegionOwnershipController | None = None
    installed_capabilities: tuple[
        OwnerCommitCapability, ControlPlaneCommitCapability
    ] | None = None
    ownership_renew_stop: Event = field(default_factory=Event)
    ownership_thread: Thread | None = None

class ServerMultiRegionRuntime:
    """Hosts independent Region schedulers and restores durable local placement."""
    def __init__(
        self, world_id: str, *, local_server_id: str = "local",
        coordinator_server_id: str | None = None,
        scheduler_options: Mapping[str, Any] | None = None,
        repository: ControlPlaneRepository | None = None,
        postgres_committer: PostgresAuthoritativeCommitter | None = None,
        receipt_repository: PostgresCommandReceiptRepository | None = None,
        authority_provider: Callable[
            [str], tuple[OwnerCommitCapability, ControlPlaneCommitCapability]
        ] | None = None,
        consensus_control_plane: ConsensusControlPlaneClient | None = None,
        ownership_renew_interval_seconds: float = 5.0,
        outbox_publisher: OutboxPublisher | Callable | None = None,
        region_modules: Iterable[RegionModuleDefinition] = (),
        player_spawn_region_id: str | None = None,
        published_world_definition_version: str | None = None,
        outbox_batch_size: int = 100,
        outbox_poll_interval_seconds: float = 0.5,
    ) -> None:
        if not isinstance(world_id, str) or not world_id.strip():
            raise ValueError("world_id is required")
        if not isinstance(local_server_id, str) or not local_server_id.strip():
            raise ValueError("local_server_id is required")
        if repository is None:
            from .persistence import SQLAlchemyWorldControlPlaneRepository
            repository = SQLAlchemyWorldControlPlaneRepository()
        self.world_id = world_id
        if player_spawn_region_id is not None and (
            not isinstance(player_spawn_region_id, str) or not player_spawn_region_id.strip()
        ):
            raise ValueError("player_spawn_region_id must be a non-empty Region ID when provided")
        self.player_spawn_region_id = player_spawn_region_id
        if published_world_definition_version is not None and (
            not isinstance(published_world_definition_version, str)
            or not published_world_definition_version.strip()
        ):
            raise ValueError("published_world_definition_version must be non-empty when provided")
        self.published_world_definition_version = (
            None if published_world_definition_version is None
            else published_world_definition_version.strip()
        )
        self.local_server_id = local_server_id
        if coordinator_server_id is not None and (not isinstance(coordinator_server_id, str) or not coordinator_server_id.strip()):
            raise ValueError("coordinator_server_id must be a non-empty string when provided")
        self.coordinator_server_id = coordinator_server_id or local_server_id
        self._scheduler_options = dict(scheduler_options or {})
        # Immutable definitions are shared; each Region receives a fresh runtime module
        # instance from every definition factory before Scheduler startup.
        self._region_module_host = RegionModuleHost(region_modules)
        if (
            not isinstance(ownership_renew_interval_seconds, (int, float))
            or isinstance(ownership_renew_interval_seconds, bool)
            or ownership_renew_interval_seconds <= 0
        ):
            raise ValueError("ownership_renew_interval_seconds must be positive")
        if authority_provider is not None and consensus_control_plane is not None:
            raise ValueError("choose authority_provider or consensus_control_plane, not both")
        if (
            any(value is not None for value in (
                postgres_committer, receipt_repository, authority_provider,
                consensus_control_plane,
            ))
            and (
                postgres_committer is None
                or (authority_provider is None and consensus_control_plane is None)
            )
        ):
            raise ValueError(
                "PostgreSQL Region hosting requires a committer and one trusted Control Plane adapter"
            )
        self._ownership_renew_interval_seconds = float(ownership_renew_interval_seconds)
        self._consensus_control_plane = consensus_control_plane
        self._postgres_committer = postgres_committer
        self._receipt_repository = (
            receipt_repository if receipt_repository is not None
            else (
                PostgresCommandReceiptRepository()
                if postgres_committer is not None else None
            )
        )
        self._authority_provider = authority_provider
        if outbox_publisher is not None and postgres_committer is None:
            raise ValueError("Outbox delivery requires PostgreSQL-authoritative Region hosting")
        self._outbox_relay_worker = (
            None if outbox_publisher is None else OutboxRelayWorker(
                PostgresOutboxRelay(outbox_publisher),
                batch_size=outbox_batch_size,
                poll_interval_seconds=outbox_poll_interval_seconds,
            )
        )
        self._control_plane = WorldControlPlane(world_id, repository=repository)
        self._control_plane.register_server(local_server_id)
        if self.coordinator_server_id != local_server_id:
            self._control_plane.register_server(self.coordinator_server_id)
        self._regions: dict[str, _RegionEntry] = {}
        self._lock = Lock()
        self._started = False
        self._start_attempted = False
        self._destroyed = False
        # Scheduler registrations are process-local and must be configured again.
        for placement in self._control_plane.placements():
            if placement.owner_server_id == self.local_server_id:
                definition = RegionDefinition.create(placement.region_id, placement.chunks)
                self._regions[placement.region_id] = self._create_region_entry(definition)

    def _create_region_entry(self, definition: RegionDefinition) -> _RegionEntry:
        scheduler = ServerSimulationScheduler(self.world_id, **self._scheduler_options)
        # All domain registrations happen before authority setup and before the
        # Scheduler's first step seals its system/resource/handler registries.
        self._region_module_host.configure(definition.region_id, scheduler)
        entry = _RegionEntry(definition, scheduler)
        # Hosted schedulers reject direct ingress; only this Region host owns the token.
        scheduler.bind_command_admission(entry.admission_token)
        return entry

    @property
    def control_plane(self) -> WorldControlPlane:
        return self._control_plane

    def register_region(
        self, region_id: str, chunks: Iterable[ChunkCoordinate]
    ) -> ServerSimulationScheduler:
        """Register a Region or confirm its persisted placement before startup."""
        with self._lock:
            if self._destroyed:
                raise RuntimeError("multi-Region runtime is destroyed")
            if self._started:
                raise RuntimeError("Regions cannot be registered after runtime start")
            definition = RegionDefinition.create(region_id, chunks)
            placement = self._control_plane.register_region(
                definition, owner_server_id=self.local_server_id,
                coordinator_server_id=self.coordinator_server_id,
            )
            if placement.owner_server_id != self.local_server_id:
                raise RuntimeError(
                    f"Region {region_id} is assigned to {placement.owner_server_id}, "
                    f"not local server {self.local_server_id}"
                )
            entry = self._regions.get(region_id)
            if entry is not None:
                return entry.scheduler
            entry = self._create_region_entry(definition)
            self._regions[region_id] = entry
            return entry.scheduler

    def scheduler(self, region_id: str) -> ServerSimulationScheduler:
        with self._lock:
            try:
                return self._regions[region_id].scheduler
            except KeyError as exc:
                raise KeyError(
                    f"Region {region_id} is not hosted by server {self.local_server_id}"
                ) from exc

    def region_for_chunk(self, coordinate: ChunkCoordinate) -> str | None:
        placement = self._control_plane.resolve_chunk(coordinate)
        return None if placement is None else placement.region_id

    def submit_command(
        self, region_id: str, command: CommandEnvelope, *, source_id: str,
        ownership_epoch: int,
    ) -> bool:
        # The epoch is mandatory: absence must never be replaced with current metadata.
        if isinstance(ownership_epoch, bool) or not isinstance(ownership_epoch, int):
            return False
        with self._lock:
            entry = self._regions.get(region_id)
            if entry is None:
                return False
            admission_lock = entry.admission_lock
        # Serialize admission only within this Region. PostgreSQL latency for one
        # Region must not hold the host-wide lock or stall unrelated Regions.
        with admission_lock:
            with self._lock:
                if (
                    self._destroyed or not self._started
                    or self._regions.get(region_id) is not entry
                    or not entry.ready or entry.state != "running"
                    or not entry.scheduler.command_admission_open
                    or entry.stop.is_set() or entry.thread is None
                    or not entry.thread.is_alive()
                ):
                    return False
                if entry.ownership_controller is None:
                    if not self._control_plane.validate_ownership(
                        region_id, server_id=self.local_server_id,
                        ownership_epoch=ownership_epoch,
                    ):
                        return False
            if entry.ownership_controller is not None:
                grant = entry.ownership_controller.grant
                if (
                    grant is None
                    or grant.owner_server_id != self.local_server_id
                    or grant.owner.ownership_epoch != ownership_epoch
                ):
                    return False
                try:
                    entry.ownership_controller.assert_commit_allowed()
                except RuntimeError:
                    return False
            return entry.scheduler.submit_command(
                command, source_id=source_id,
                _admission_token=entry.admission_token,
            )

    def get_player_actor_location(self, *, player_id: str) -> dict[str, Any] | None:
        """Resolve authenticated player identity through the DB-maintained directory."""
        if self._postgres_committer is None:
            raise RuntimeError("player actor directory requires PostgreSQL-authoritative hosting")
        try:
            canonical_player_id = str(UUID(player_id))
        except (ValueError, TypeError, AttributeError) as exc:
            raise ValueError("player_id must be a UUID string") from exc
        if canonical_player_id != player_id:
            raise ValueError("player_id must use canonical UUID form")
        location = self._postgres_committer.load_player_actor_location(
            self.world_id, canonical_player_id,
        )
        if location is None:
            return None
        return {
            "world_id": location.world_id,
            "player_id": location.player_id,
            "actor_id": location.actor_id,
            "region_id": location.ownership_unit_id,
            "location_version": location.location_version,
            "updated_at": location.updated_at.isoformat(),
        }

    def ensure_player_actor(
        self, region_id: str, *, player_id: str,
    ) -> dict[str, Any]:
        """Return an existing player actor or durably queue its Headquarters spawn.

        player_id must come from authenticated Identity context. This method
        constructs all command identity fields itself; it accepts no actor ID,
        source ID, or coordinates from the caller.
        """
        if not isinstance(player_id, str):
            raise TypeError("authenticated player_id must be a UUID string")
        try:
            canonical_player_id = str(UUID(player_id))
        except (ValueError, TypeError, AttributeError) as exc:
            raise ValueError("authenticated player_id must be a UUID string") from exc
        if canonical_player_id != player_id:
            raise ValueError("authenticated player_id must use canonical UUID form")
        if self._postgres_committer is None:
            raise RuntimeError("player actor bootstrap requires PostgreSQL-authoritative Region hosting")

        # Once an actor exists, its database directory location wins over the
        # initial Headquarters spawn Region. Never create a second actor because
        # the authenticated player's actor has moved elsewhere.
        location = self.get_player_actor_location(player_id=canonical_player_id)
        if location is not None:
            located_region_id = location["region_id"]
            with self._lock:
                located_entry = self._regions.get(located_region_id)
                if (
                    self._destroyed or not self._started or located_entry is None
                    or not located_entry.ready or located_entry.state != "running"
                ):
                    raise RuntimeError(
                        "player actor is owned by a Region not hosted and ready on this server"
                    )
            existing_actor = self.get_player_actor(
                located_region_id, player_id=canonical_player_id,
            )
            if (
                existing_actor is None
                or existing_actor.get("actor_id") != location["actor_id"]
                or existing_actor.get("region_id") != located_region_id
            ):
                raise RuntimeError("player actor directory does not match committed Region state")
            return {"status": "existing", "actor": existing_actor}

        with self._lock:
            entry = self._regions.get(region_id)
            if (
                self._destroyed or not self._started or entry is None
                or not entry.ready or entry.state != "running"
            ):
                raise RuntimeError("player spawn Region is not ready on this server")
            controller = entry.ownership_controller
            placement = self._control_plane.placement(region_id)
            if placement is None or placement.owner_server_id != self.local_server_id:
                raise RuntimeError("player spawn Region is not locally owned")
            if controller is not None:
                grant = controller.grant
                if grant is None:
                    raise RuntimeError("player spawn Region has no active ownership grant")
                ownership_epoch = grant.owner.ownership_epoch
                controller.assert_commit_allowed()
            else:
                ownership_epoch = placement.ownership_epoch

        current = self._postgres_committer.load_region_state(
            self.world_id, region_id,
        )
        actors = current.state.get("game.actors")
        if not isinstance(actors, list):
            raise RuntimeError(
                "Region state has no game.actors resource; PlayerActorModule was not installed"
            )
        existing = next(
            (actor for actor in actors if isinstance(actor, dict)
             and actor.get("player_id") == canonical_player_id),
            None,
        )
        if existing is not None:
            return {"status": "existing", "actor": dict(existing)}

        actor_id = str(uuid5(
            NAMESPACE_URL, f"knowcraft:{self.world_id}:player:{canonical_player_id}",
        ))
        command_id = f"player-spawn:{canonical_player_id}"
        source_id = f"player:{canonical_player_id}"
        prior = self.get_command_status(
            region_id, source_id=source_id, command_id=command_id,
        )
        if prior is not None:
            status_value = prior.status.value
            if status_value in ("failed", "rejected"):
                raise RuntimeError(f"player spawn command is terminal: {status_value}")
            if status_value == "completed":
                raise RuntimeError("player spawn receipt completed without its actor state")
            if status_value == "executing":
                return {
                    "status": "pending",
                    "actor_id": actor_id,
                    "player_id": canonical_player_id,
                    "region_id": region_id,
                    "command_id": command_id,
                }
        command = CommandEnvelope(
            world_id=self.world_id,
            command_id=command_id,
            actor_id=actor_id,
            command_type="player.spawn",
            payload={"player_id": canonical_player_id},
        )
        queued = self.submit_command(
            region_id,
            command,
            source_id=source_id,
            ownership_epoch=ownership_epoch,
        )
        if not queued:
            raise RuntimeError("player spawn command was not admitted by the Region")
        return {
            "status": "queued",
            "actor_id": actor_id,
            "player_id": canonical_player_id,
            "region_id": region_id,
            "command_id": command_id,
        }

    def get_player_actor(
        self, region_id: str, *, player_id: str,
    ) -> dict[str, Any] | None:
        """Read the committed player actor projection from its owning Region."""
        if self._postgres_committer is None:
            raise RuntimeError("player actor lookup requires PostgreSQL-authoritative Region hosting")
        current = self._postgres_committer.load_region_state(self.world_id, region_id)
        actors = current.state.get("game.actors")
        if not isinstance(actors, list):
            raise RuntimeError(
                "Region state has no game.actors resource; PlayerActorModule was not installed"
            )
        actor = next(
            (item for item in actors if isinstance(item, dict)
             and item.get("player_id") == player_id),
            None,
        )
        return None if actor is None else dict(actor)

    def _region_commit_capabilities(
        self, entry: _RegionEntry, region_id: str,
    ) -> tuple[OwnerCommitCapability, ControlPlaneCommitCapability]:
        placement = self._control_plane.placement(region_id)
        if placement is None or placement.owner_server_id != self.local_server_id:
            raise RuntimeError("both transfer Regions must be locally owned")
        controller = entry.ownership_controller
        if controller is not None:
            grant = controller.grant
            if grant is None:
                raise RuntimeError("transfer Region has no active ownership grant")
            controller.assert_commit_allowed()
            owner, coordinator = grant.owner, grant.coordinator
        elif entry.installed_capabilities is not None:
            owner, coordinator = entry.installed_capabilities
            if not self._control_plane.validate_ownership(
                region_id,
                server_id=self.local_server_id,
                ownership_epoch=owner.ownership_epoch,
            ):
                raise RuntimeError("transfer Region placement epoch no longer matches its Owner capability")
        else:
            raise RuntimeError("transfer Region has no installed PostgreSQL capabilities")
        if owner.owner_id != self.local_server_id:
            raise RuntimeError("transfer Owner capability does not belong to this server")
        return owner, coordinator

    @staticmethod
    def _wait_for_region_modes(
        entries: tuple[_RegionEntry, ...],
        modes: str | Mapping[str, str],
        *,
        timeout_seconds: float,
    ) -> None:
        def expected_mode(entry: _RegionEntry) -> str:
            if isinstance(modes, Mapping):
                value = modes.get(entry.definition.region_id)
                if value not in ("ACTIVE", "LOW_ACTIVITY", "SUSPENDED"):
                    raise RuntimeError("transfer resume mode is missing or invalid")
                return value
            return modes

        deadline = time.monotonic() + timeout_seconds
        while True:
            if all(
                entry.scheduler.mode == expected_mode(entry)
                and entry.scheduler.command_admission_open
                    == (expected_mode(entry) != "SUSPENDED")
                for entry in entries
            ):
                return
            if any(entry.error is not None or entry.stop.is_set() for entry in entries):
                raise RuntimeError("Region failed while changing transfer suspension state")
            if time.monotonic() >= deadline:
                raise TimeoutError(f"Regions did not reach requested transfer modes before timeout")
            time.sleep(0.01)

    def _commit_local_player_transfer(
        self,
        *,
        player_id: str,
        actor_id: str,
        source_region_id: str,
        destination_region_id: str,
        command: CommandEnvelope,
    ) -> bool:
        """Freeze two local Region schedulers around one atomic PostgreSQL handoff.

        This deliberately pauses both Regions briefly. Remote destination owners
        are rejected until authenticated internal Region RPC is implemented.
        """
        if (
            self._postgres_committer is None
            or self._receipt_repository is None
            or self.published_world_definition_version is None
        ):
            return False
        with self._lock:
            source_entry = self._regions.get(source_region_id)
            destination_entry = self._regions.get(destination_region_id)
            if (
                self._destroyed or not self._started
                or source_entry is None or destination_entry is None
                or source_entry is destination_entry
                or not source_entry.ready or source_entry.state != "running"
                or not destination_entry.ready or destination_entry.state != "running"
            ):
                return False

        ordered_entries = tuple(sorted(
            (source_entry, destination_entry),
            key=lambda entry: entry.definition.region_id,
        ))
        with ExitStack() as stack:
            for entry in ordered_entries:
                stack.enter_context(entry.admission_lock)

            with self._lock:
                if (
                    self._destroyed
                    or self._regions.get(source_region_id) is not source_entry
                    or self._regions.get(destination_region_id) is not destination_entry
                    or any(entry.state != "running" or not entry.ready for entry in ordered_entries)
                ):
                    return False
            prior_modes = {
                entry.definition.region_id: entry.scheduler.mode
                for entry in ordered_entries
            }
            if any(
                prior_modes[entry.definition.region_id] not in ("ACTIVE", "LOW_ACTIVITY")
                or not entry.scheduler.command_admission_open
                for entry in ordered_entries
            ):
                return False

            deadline = time.monotonic() + 10.0
            while any(
                entry.scheduler.diagnostics()["pending_commands"] > 0
                for entry in ordered_entries
            ):
                if any(entry.error is not None or entry.stop.is_set() for entry in ordered_entries):
                    raise RuntimeError("Region failed while draining commands for actor transfer")
                if time.monotonic() >= deadline:
                    raise TimeoutError("Region command queues did not drain for actor transfer")
                time.sleep(0.01)

            suspension_requested = False
            committed = False
            try:
                suspension_requested = True
                for entry in ordered_entries:
                    entry.scheduler.request_mode("SUSPENDED")
                self._wait_for_region_modes(
                    ordered_entries, "SUSPENDED", timeout_seconds=5.0,
                )

                source_snapshot = self._postgres_committer.load_region_state(
                    self.world_id, source_region_id,
                )
                destination_snapshot = self._postgres_committer.load_region_state(
                    self.world_id, destination_region_id,
                )
                for entry, snapshot in (
                    (source_entry, source_snapshot),
                    (destination_entry, destination_snapshot),
                ):
                    if entry.scheduler.durable_state_version != snapshot.state_version:
                        raise RuntimeError(
                            "suspended Scheduler version differs from authoritative Region state"
                        )

                source_actors = source_snapshot.state.get("game.actors")
                destination_actors = destination_snapshot.state.get("game.actors")
                if not isinstance(source_actors, list) or not isinstance(destination_actors, list):
                    raise RuntimeError("both transfer Regions require a game.actors resource")
                source_actor = next((
                    actor for actor in source_actors
                    if isinstance(actor, dict)
                    and actor.get("actor_id") == actor_id
                    and actor.get("player_id") == player_id
                    and actor.get("region_id") == source_region_id
                ), None)
                if source_actor is None:
                    raise RuntimeError("source Region no longer contains the authenticated player actor")

                receipt = CommandReceipt(
                    world_id=command.world_id,
                    source_id=f"player:{player_id}",
                    command_id=command.command_id,
                    actor_id=actor_id,
                    command_type=command.command_type,
                    payload_version=command.protocol_version,
                    payload_digest=command.payload_digest,
                    semantic_fingerprint=command.fingerprint(),
                    status=CommandStatus.RECEIVED,
                    created_at=datetime.now(timezone.utc),
                    ownership_unit_id=source_region_id,
                    payload=command.payload,
                )
                _, stored = self._receipt_repository.claim(receipt)
                if (
                    stored.semantic_fingerprint != command.fingerprint()
                    or stored.ownership_unit_id != source_region_id
                ):
                    raise RuntimeError("transfer command receipt conflicts with its source Region")

                if stored.status is CommandStatus.RECEIVED:
                    queued = replace(stored, status=CommandStatus.QUEUED)
                    if self._receipt_repository.transition(
                        queued, expected_status=CommandStatus.RECEIVED,
                    ):
                        stored = queued
                    else:
                        stored = self._receipt_repository.get(
                            command.world_id, receipt.source_id, command.command_id,
                        )
                if stored is not None and stored.status is CommandStatus.COMPLETED:
                    # A queued retry may have been restored and consumed by the
                    # Scheduler while both Regions were draining. It is already
                    # terminal; do not reinterpret its result as a Region transfer.
                    for entry in ordered_entries:
                        entry.scheduler.request_mode(
                            prior_modes[entry.definition.region_id],
                        )
                    self._wait_for_region_modes(
                        ordered_entries, prior_modes, timeout_seconds=5.0,
                    )
                    return True
                if stored is None or stored.status is not CommandStatus.QUEUED:
                    raise RuntimeError("transfer command receipt is not durably queued")

                # Capture both current grants only after the local Schedulers are
                # frozen and the command queues are drained, minimizing lease age.
                source_owner, source_coordinator = self._region_commit_capabilities(
                    source_entry, source_region_id,
                )
                destination_owner, destination_coordinator = self._region_commit_capabilities(
                    destination_entry, destination_region_id,
                )
                try:
                    self._postgres_committer.commit_actor_region_transfer(
                        world_id=self.world_id,
                        definition_version=self.published_world_definition_version,
                        player_id=player_id,
                        actor_id=actor_id,
                        source_region_id=source_region_id,
                        destination_region_id=destination_region_id,
                        source_expected_state_version=source_snapshot.state_version,
                        destination_expected_state_version=destination_snapshot.state_version,
                        source_id=receipt.source_id,
                        command=command,
                        source_owner=source_owner,
                        source_coordinator=source_coordinator,
                        destination_owner=destination_owner,
                        destination_coordinator=destination_coordinator,
                    )
                    committed = True
                except Exception:
                    # The DB may have committed before the connection/result failed.
                    # The receipt is in the same transaction as both Region states:
                    # COMPLETED proves commit; QUEUED proves rollback. Any other
                    # visible state is unresolved and must keep both Regions closed.
                    try:
                        latest = self._receipt_repository.get(
                            self.world_id, receipt.source_id, command.command_id,
                        )
                    except Exception:
                        # An unreadable receipt leaves the commit outcome ambiguous.
                        committed = True
                        raise
                    if latest is not None and latest.status is CommandStatus.COMPLETED:
                        committed = True
                    else:
                        if latest is not None and latest.status in (
                            CommandStatus.RECEIVED, CommandStatus.QUEUED,
                        ):
                            rejected = replace(
                                latest,
                                status=CommandStatus.REJECTED,
                                error_code="ACTOR_TRANSFER_NOT_COMMITTED",
                            )
                            try:
                                self._receipt_repository.transition(
                                    rejected, expected_status=latest.status,
                                )
                                latest = self._receipt_repository.get(
                                    self.world_id, receipt.source_id, command.command_id,
                                )
                            except Exception:
                                # Reconciliation itself failed; never reopen either
                                # Region while the DB commit outcome is uncertain.
                                committed = True
                                raise
                        if latest is not None and latest.status is CommandStatus.COMPLETED:
                            committed = True
                        elif latest is not None and latest.status in (
                            CommandStatus.FAILED, CommandStatus.REJECTED,
                        ):
                            committed = False
                        else:
                            # An unresolved receipt cannot prove that both durable
                            # Regions stayed on the pre-transfer state. Keep both
                            # Schedulers closed until authoritative recovery.
                            committed = True
                            raise RuntimeError(
                                "actor transfer outcome remains unresolved; Regions are fenced locally"
                            )

                source_committed = self._postgres_committer.load_region_state(
                    self.world_id, source_region_id,
                )
                destination_committed = self._postgres_committer.load_region_state(
                    self.world_id, destination_region_id,
                )
                source_entry.scheduler.request_authoritative_restore(source_committed)
                destination_entry.scheduler.request_authoritative_restore(destination_committed)
                restore_deadline = time.monotonic() + 5.0
                while (
                    source_entry.scheduler.durable_state_version != source_committed.state_version
                    or destination_entry.scheduler.durable_state_version != destination_committed.state_version
                ):
                    if time.monotonic() >= restore_deadline:
                        raise TimeoutError("Region schedulers did not publish committed transfer snapshots")
                    time.sleep(0.01)

                for entry in ordered_entries:
                    entry.scheduler.request_mode(
                        prior_modes[entry.definition.region_id],
                    )
                self._wait_for_region_modes(
                    ordered_entries, prior_modes, timeout_seconds=5.0,
                )
                return True
            except Exception as exc:
                if committed:
                    # Never resume a Region whose durable state was committed but
                    # not published locally. Close ingress and require recovery.
                    for entry in ordered_entries:
                        entry.scheduler.request_mode("SUSPENDED")
                    with self._lock:
                        for entry in ordered_entries:
                            entry.error = (
                                f"actor transfer committed but local publication failed: "
                                f"{type(exc).__name__}"
                            )
                            entry.state = "failed"
                elif suspension_requested:
                    for entry in ordered_entries:
                        entry.scheduler.request_mode(
                            prior_modes[entry.definition.region_id],
                        )
                    try:
                        self._wait_for_region_modes(
                            ordered_entries, prior_modes, timeout_seconds=5.0,
                        )
                    except Exception:
                        with self._lock:
                            for entry in ordered_entries:
                                entry.error = "Region failed to resume after an aborted actor transfer"
                                entry.state = "failed"
                raise

    def submit_player_move(
        self, *, player_id: str, command_id: str, direction: str,
    ) -> bool:
        """Admit a one-cell move for the authenticated player's current Region.

        Actor/source identity and Region are derived by the host. The client supplies
        only a unique command ID and one cardinal direction; it never supplies a
        destination, actor ID, source ID, or ownership epoch.
        """
        if not isinstance(player_id, str) or not isinstance(command_id, str):
            return False
        try:
            canonical_player_id = str(UUID(player_id))
            canonical_command_id = str(UUID(command_id))
        except (ValueError, TypeError, AttributeError):
            return False
        if canonical_player_id != player_id or canonical_command_id != command_id:
            return False
        if direction not in ("north", "south", "east", "west"):
            return False
        if self._postgres_committer is None or self._receipt_repository is None:
            return False

        actor_id = str(uuid5(
            NAMESPACE_URL, f"knowcraft:{self.world_id}:player:{canonical_player_id}",
        ))
        command = CommandEnvelope(
            world_id=self.world_id,
            command_id=canonical_command_id,
            actor_id=actor_id,
            command_type="player.move",
            payload={
                "player_id": canonical_player_id,
                "direction": direction,
            },
        )
        source_id = f"player:{canonical_player_id}"
        existing_receipt = self._receipt_repository.get(
            self.world_id, source_id, canonical_command_id,
        )
        if existing_receipt is not None:
            if existing_receipt.semantic_fingerprint != command.fingerprint():
                return False
            if existing_receipt.status is CommandStatus.COMPLETED:
                # A retry of a committed transfer is acknowledged without applying
                # the same direction again from the actor's new Region.
                return True
            if existing_receipt.status in (
                CommandStatus.FAILED, CommandStatus.REJECTED,
                CommandStatus.EXECUTING,
            ):
                return False

        location = self._postgres_committer.load_player_actor_location(
            self.world_id, canonical_player_id,
        )
        region_id = (
            location.ownership_unit_id
            if location is not None else self.player_spawn_region_id
        )
        if not region_id:
            return False

        with self._lock:
            entry = self._regions.get(region_id)
            if (
                self._destroyed or not self._started or entry is None
                or not entry.ready or entry.state != "running"
            ):
                return False
            controller = entry.ownership_controller
            placement = self._control_plane.placement(region_id)
            if placement is None or placement.owner_server_id != self.local_server_id:
                return False
            if controller is not None:
                grant = controller.grant
                if grant is None:
                    return False
                ownership_epoch = grant.owner.ownership_epoch
                try:
                    controller.assert_commit_allowed()
                except RuntimeError:
                    return False
            else:
                ownership_epoch = placement.ownership_epoch

        if (
            existing_receipt is not None
            and existing_receipt.ownership_unit_id != region_id
        ):
            return False
        actor = self.get_player_actor(region_id, player_id=canonical_player_id)
        if (
            actor is None or actor.get("actor_id") != actor_id
            or actor.get("region_id") != region_id
            or (location is not None and location.actor_id != actor_id)
        ):
            return False
        # A cardinal step outside this Region is handled by the dual-Region
        # transaction, never by mutating either Scheduler's local position.
        published = getattr(self, "published_world_snapshot", None)
        world_metadata = published.get("world") if isinstance(published, dict) else None
        position = actor.get("position")
        if (
            self.published_world_definition_version is not None
            and isinstance(world_metadata, dict)
            and isinstance(position, dict)
            and all(
                isinstance(position.get(axis), int) and not isinstance(position.get(axis), bool)
                for axis in ("x", "y")
            )
        ):
            width = world_metadata.get("region_width_tiles")
            height = world_metadata.get("region_height_tiles")
            if (
                isinstance(width, int) and not isinstance(width, bool) and width > 0
                and isinstance(height, int) and not isinstance(height, bool) and height > 0
            ):
                target_x = position["x"] + (
                    1 if direction == "east" else -1 if direction == "west" else 0
                )
                target_y = position["y"] + (
                    1 if direction == "south" else -1 if direction == "north" else 0
                )
                target_placement = self._control_plane.resolve_chunk(
                    (target_x // width, target_y // height)
                )
                if target_placement is not None and target_placement.region_id != region_id:
                    return self._commit_local_player_transfer(
                        player_id=canonical_player_id,
                        actor_id=actor_id,
                        source_region_id=region_id,
                        destination_region_id=target_placement.region_id,
                        command=command,
                    )

        return self.submit_command(
            region_id,
            command,
            source_id=f"player:{canonical_player_id}",
            ownership_epoch=ownership_epoch,
        )

    def get_region_runtime_snapshot(self, region_id: str) -> dict[str, Any]:
        """Read an allowlisted player-actor projection and its committed version."""
        if self._postgres_committer is None:
            raise RuntimeError("runtime snapshots require PostgreSQL-authoritative Region hosting")
        if self._control_plane.placement(region_id) is None:
            raise KeyError(f"unknown Region: {region_id}")
        try:
            current = self._postgres_committer.load_region_state(self.world_id, region_id)
        except KeyError:
            # A published Region may not yet have acquired its first Owner fence.
            # Its initial committed projection is empty at version zero.
            return {
                "region_id": region_id,
                "state_version": 0,
                "event_index": -1,
                "actors": [],
            }
        actors = current.state.get("game.actors", [])
        if actors is None:
            actors = []
        if not isinstance(actors, list):
            raise RuntimeError("persisted game.actors resource is malformed")
        projected_actors: list[dict[str, Any]] = []
        for actor in actors:
            if not isinstance(actor, dict):
                raise RuntimeError("persisted game.actors contains a malformed actor")
            position = actor.get("position")
            if (
                not isinstance(actor.get("actor_id"), str)
                or not isinstance(actor.get("player_id"), str)
                or not isinstance(actor.get("region_id"), str)
                or not isinstance(position, dict)
                or isinstance(position.get("x"), bool)
                or not isinstance(position.get("x"), int)
                or isinstance(position.get("y"), bool)
                or not isinstance(position.get("y"), int)
            ):
                raise RuntimeError("persisted player actor projection is malformed")
            item = {
                "actor_id": actor["actor_id"],
                "player_id": actor["player_id"],
                "kind": actor.get("kind", "player"),
                "region_id": actor["region_id"],
                "position": {"x": position["x"], "y": position["y"]},
            }
            spawn = actor.get("spawn")
            if isinstance(spawn, dict):
                item["spawn"] = {
                    key: spawn[key] for key in ("building_id", "group_id", "spawn_index")
                    if key in spawn
                }
            projected_actors.append(item)
        return {
            "region_id": region_id,
            "state_version": current.state_version,
            # The snapshot already contains every event at this version.
            "event_index": 2147483647,
            "actors": projected_actors,
        }

    def get_region_events_after(
        self, region_id: str, *, after_state_version: int,
        after_event_index: int, limit: int = 128,
    ) -> tuple[dict[str, Any], ...]:
        """Read committed Domain Events after a Region snapshot cursor."""
        if self._postgres_committer is None:
            raise RuntimeError("event replication requires PostgreSQL-authoritative Region hosting")
        if self._control_plane.placement(region_id) is None:
            raise KeyError(f"unknown Region: {region_id}")
        return self._postgres_committer.list_region_events_after(
            self.world_id, region_id,
            after_state_version=after_state_version,
            after_event_index=after_event_index,
            limit=limit,
        )

    def get_world_events_after(
        self,
        cursors: Mapping[str, tuple[int, int]],
        *,
        limit: int = 512,
    ) -> tuple[dict[str, Any], ...]:
        """Read one bounded batch across the world's Region cursors."""
        if self._postgres_committer is None:
            raise RuntimeError("event replication requires PostgreSQL-authoritative Region hosting")
        for region_id in cursors:
            if self._control_plane.placement(region_id) is None:
                raise KeyError(f"unknown Region: {region_id}")
        return self._postgres_committer.list_world_events_after(
            self.world_id, cursors, limit=limit,
        )

    def get_command_status(
        self, region_id: str, *, source_id: str, command_id: str,
    ) -> CommandStatusSnapshot | None:
        """Read a Region-scoped durable receipt through the trusted host boundary.

        Authentication/authorization of source_id belongs to the caller (future
        Network Gateway); this method deliberately does not treat it as proof.
        Status reads remain available while a Region is stopped or recovering.
        """
        with self._lock:
            entry = self._regions.get(region_id)
            if entry is None or self._destroyed:
                return None
            scheduler = entry.scheduler
        return scheduler.get_command_status(
            source_id=source_id, command_id=command_id,
        )

    def submit_command_at(
        self, coordinate: ChunkCoordinate, command: CommandEnvelope, *,
        source_id: str, ownership_epoch: int,
    ) -> bool:
        placement = self._control_plane.resolve_chunk(coordinate)
        if placement is None:
            return False
        return self.submit_command(
            placement.region_id, command, source_id=source_id,
            ownership_epoch=ownership_epoch,
        )

    def start(self) -> None:
        start_error: Exception | None = None
        with self._lock:
            if self._destroyed:
                raise RuntimeError("multi-Region runtime is destroyed")
            if self._start_attempted:
                raise RuntimeError("multi-Region runtime can only be started once")
            if not self._regions:
                raise RuntimeError("at least one locally owned Region must exist before start")
            self._control_plane.seal()
            self._start_attempted = True
            self._started = True
            entries = tuple(self._regions.values())
            try:
                for entry in entries:
                    if self._postgres_committer is not None:
                        assert self._receipt_repository is not None
                        if self._consensus_control_plane is not None:
                            controller = RegionOwnershipController(
                                self._consensus_control_plane,
                                self._postgres_committer,
                                world_id=self.world_id,
                                ownership_unit_id=entry.definition.region_id,
                                owner_server_id=self.local_server_id,
                                coordinator_server_id=self.coordinator_server_id,
                            )
                            snapshot = controller.acquire_and_fence(
                                initial_state=entry.scheduler.initial_resource_snapshot(),
                            )
                            grant = controller.grant
                            if grant is None:
                                raise RuntimeError("ownership controller activated without a grant")
                            owner_capability = grant.owner
                            coordinator_capability = grant.coordinator
                            entry.ownership_controller = controller
                        else:
                            assert self._authority_provider is not None
                            owner_capability, coordinator_capability = self._authority_provider(
                                entry.definition.region_id
                            )
                            snapshot = self._postgres_committer.install_fence(
                                self.world_id,
                                entry.definition.region_id,
                                owner_capability,
                                coordinator_capability,
                                initial_state=entry.scheduler.initial_resource_snapshot(),
                            )
                            # The provider path has no lifecycle controller, so the
                            # host must retain the exact capabilities for DB revocation.
                            entry.installed_capabilities = (
                                owner_capability, coordinator_capability
                            )
                        entry.scheduler.configure_postgres_authority(
                            ownership_unit_id=entry.definition.region_id,
                            committer=self._postgres_committer,
                            receipt_repository=self._receipt_repository,
                            owner_capability=owner_capability,
                            coordinator_capability=coordinator_capability,
                            initial_snapshot=snapshot,
                        )
                    entry.stop.clear()
                    entry.ready = False
                    entry.state = "starting"
                    entry.thread = Thread(
                        target=self._run_region, args=(entry,),
                        name=f"region-{entry.definition.region_id}", daemon=False,
                    )
                    entry.thread.start()
                if self._outbox_relay_worker is not None:
                    self._outbox_relay_worker.start()
            except Exception as exc:
                start_error = exc
                _log_region_exception("runtime", "startup authority installation", exc)
                self._started = False
                for entry in entries:
                    entry.ready = False
                    entry.state = "stopping"
                    entry.stop.set()
        if start_error is not None:
            if self._outbox_relay_worker is not None:
                self._outbox_relay_worker.stop()
            for entry in entries:
                if (
                    entry.thread is not None and entry.thread is not current_thread()
                    and entry.thread.ident is not None
                ):
                    entry.thread.join()
                if (
                    entry.ownership_controller is not None
                    or entry.installed_capabilities is not None
                ):
                    try:
                        self._release_entry_ownership(entry)
                    except Exception as release_exc:
                        _log_region_exception(
                            entry.definition.region_id, "startup ownership cleanup", release_exc,
                        )
                        error_type, sqlstate = _safe_exception_diagnostic(release_exc)
                        entry.error = (
                            f"ownership cleanup failed: {error_type} (SQLSTATE {sqlstate})"
                            if sqlstate else f"ownership cleanup failed: {error_type}"
                        )
            with self._lock:
                for entry in entries:
                    if entry.state != "failed":
                        entry.state = "stopped"
            error_type, sqlstate = _safe_exception_diagnostic(start_error)
            detail = f" (SQLSTATE {sqlstate})" if sqlstate else ""
            raise RuntimeError(
                f"Region runtime startup failed: {error_type}{detail}; see server diagnostics"
            ) from None

    def _release_entry_ownership(self, entry: _RegionEntry) -> None:
        """Revoke the exact DB fence before releasing any consensus grant."""
        if entry.ownership_controller is not None:
            entry.ownership_controller.release()
            return
        capabilities = entry.installed_capabilities
        if capabilities is None:
            return
        if self._postgres_committer is None:
            raise RuntimeError("installed Region capabilities have no PostgreSQL committer")
        owner_capability, coordinator_capability = capabilities
        revoked = self._postgres_committer.revoke_fence(
            self.world_id, entry.definition.region_id,
            owner_capability, coordinator_capability,
        )
        if not revoked:
            raise RuntimeError(
                "PostgreSQL did not revoke the exact installed Region fence"
            )
        entry.installed_capabilities = None

    # The first successful tick initializes systems and opens local readiness.
    # A suspended Scheduler is not a failed Region: wait for an explicit resume,
    # then perform that first successful tick before accepting commands.
    def _run_region(self, entry: _RegionEntry) -> None:
        try:
            if entry.stop.is_set():
                return
            if entry.ownership_controller is not None:
                entry.ownership_renew_stop.clear()
                entry.ownership_thread = Thread(
                    target=self._renew_region_ownership,
                    args=(entry,),
                    name=f"region-ownership-renew-{entry.definition.region_id}",
                    daemon=True,
                )
                entry.ownership_thread.start()
            while not entry.stop.is_set():
                initial_context = entry.scheduler.step()
                if initial_context is not None:
                    break
                if entry.scheduler.mode != "SUSPENDED":
                    raise RuntimeError(
                        "Region scheduler returned no initialization tick outside SUSPENDED mode"
                    )
                with self._lock:
                    if self._destroyed or not self._started or entry.stop.is_set():
                        return
                    entry.ready = False
                    entry.state = "suspended"
                entry.stop.wait(1.0 / entry.scheduler.background_hz)
            if entry.stop.is_set():
                return
            with self._lock:
                if self._destroyed or not self._started or entry.stop.is_set():
                    return
                entry.ready = True
                entry.state = "running"
            entry.scheduler.run(entry.stop)
        except Exception as exc:
            _log_region_exception(entry.definition.region_id, "scheduler execution", exc)
            error_type, sqlstate = _safe_exception_diagnostic(exc)
            with self._lock:
                entry.error = (
                    f"{error_type} (SQLSTATE {sqlstate})"
                    if sqlstate else error_type
                )
                entry.ready = False
                entry.state = "failed"
            entry.stop.set()
        finally:
            entry.ownership_renew_stop.set()
            if (
                entry.ownership_thread is not None
                and entry.ownership_thread is not current_thread()
            ):
                entry.ownership_thread.join()
            if (
                entry.ownership_controller is not None
                or entry.installed_capabilities is not None
            ):
                try:
                    self._release_entry_ownership(entry)
                except Exception as exc:
                    _log_region_exception(
                        entry.definition.region_id, "ownership release", exc,
                    )
                    error_type, sqlstate = _safe_exception_diagnostic(exc)
                    with self._lock:
                        entry.error = (
                            f"ownership release failed: {error_type} (SQLSTATE {sqlstate})"
                            if sqlstate else f"ownership release failed: {error_type}"
                        )
                        entry.state = "failed"
            with self._lock:
                entry.ready = False
                if entry.state != "failed":
                    entry.state = "stopped"

    def _renew_region_ownership(self, entry: _RegionEntry) -> None:
        """Renew before expiry; any uncertainty closes this Region fail-closed."""
        controller = entry.ownership_controller
        if controller is None:
            return
        while True:
            grant = controller.grant
            if grant is None:
                entry.stop.set()
                return
            remaining = (grant.lease_expires_at - datetime.now(timezone.utc)).total_seconds()
            if remaining <= 0:
                with self._lock:
                    entry.error = "ownership lease expired before renewal"
                    entry.ready = False
                    entry.state = "failed"
                entry.stop.set()
                return
            wait_seconds = min(self._ownership_renew_interval_seconds, remaining / 3.0)
            if entry.ownership_renew_stop.wait(max(0.001, wait_seconds)):
                return
            try:
                def renew_capabilities() -> tuple[
                    OwnerCommitCapability, ControlPlaneCommitCapability
                ]:
                    renewed = controller.renew()
                    return renewed.owner, renewed.coordinator

                entry.scheduler.renew_postgres_authority(renew_capabilities)
            except Exception as exc:
                _log_region_exception(
                    entry.definition.region_id, "ownership renewal", exc,
                )
                error_type, sqlstate = _safe_exception_diagnostic(exc)
                with self._lock:
                    entry.error = (
                        f"ownership renewal failed: {error_type} (SQLSTATE {sqlstate})"
                        if sqlstate else f"ownership renewal failed: {error_type}"
                    )
                    entry.ready = False
                    entry.state = "failed"
                entry.stop.set()
                return

    def stop(self) -> None:
        with self._lock:
            self._started = False
            entries = tuple(self._regions.values())
            for entry in entries:
                entry.ready = False
                if entry.state != "failed":
                    entry.state = "stopping"
                entry.stop.set()
        # Wait for any admission already linearized against this Region.
        # New admissions observe _started=False and are rejected.
        for entry in entries:
            with entry.admission_lock:
                pass
        for entry in entries:
            thread = entry.thread
            if thread is current_thread():
                raise RuntimeError("cannot stop multi-Region runtime from a Region thread")
            if thread is not None and thread.ident is not None:
                thread.join()
        if self._outbox_relay_worker is not None:
            self._outbox_relay_worker.stop()
        with self._lock:
            for entry in entries:
                if entry.state != "failed":
                    entry.state = "stopped"

    def diagnostics(self) -> dict[str, Any]:
        with self._lock:
            entries = tuple(self._regions.items())
            return {
                "world_id": self.world_id, "local_server_id": self.local_server_id,
                "started": self._started, "destroyed": self._destroyed,
                "control_plane": self._control_plane.diagnostics(),
                "region_count": len(entries),
                "outbox_relay": (
                    {"enabled": False, "reason": "publisher_not_configured"}
                    if self._outbox_relay_worker is None
                    else self._outbox_relay_worker.diagnostics()
                ),
                "regions": {
                    region_id: {
                        "chunks": sorted(entry.definition.chunks),
                        "state": (
                            "suspended"
                            if not entry.scheduler.command_admission_open
                            else entry.state
                        ),
                        "ready": entry.ready and entry.scheduler.command_admission_open,
                        "thread_alive": entry.thread is not None and entry.thread.is_alive(),
                        "ownership": (
                            None if entry.ownership_controller is None else {
                                "state": entry.ownership_controller.state.value,
                                "owner_epoch": (
                                    None if entry.ownership_controller.grant is None
                                    else entry.ownership_controller.grant.owner.ownership_epoch
                                ),
                                "coordinator_epoch": (
                                    None if entry.ownership_controller.grant is None
                                    else entry.ownership_controller.grant.coordinator.coordinator_epoch
                                ),
                                "lease_expires_at": (
                                    None if entry.ownership_controller.grant is None
                                    else entry.ownership_controller.grant.lease_expires_at.isoformat()
                                ),
                            }
                        ),
                        "error": entry.error, "scheduler": entry.scheduler.diagnostics(),
                    }
                    for region_id, entry in entries
                },
            }

    def destroy(self) -> None:
        with self._lock:
            if self._destroyed:
                return
            self._destroyed = True
        self.stop()
