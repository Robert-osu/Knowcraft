"""Single-process host for independent Region Scheduler instances.

ROLE: restore local placement metadata, construct one Scheduler per locally
owned Region, route chunk-targeted commands, and supervise Region threads.
FLOW: load Control Plane -> build local Region shells -> register systems ->
start one scheduler thread per Region. Placement is static after startup.
TODO: enforce lifecycle/readiness before command admission, require an explicit
fencing epoch from trusted ingress, supervise partial startup/failures, and add
remote ownership handoff only after a distributed authority protocol exists.
LEVELS: L1 one-world multi-Region hosting → L2 lifecycle supervision and command ingress. (see docs/architecture/server-runtime-implementation-roadmap.md).
NEXT: Stage 1 — enforce RUNNING admission and require an explicit trusted ownership epoch on every ingress path.
"""
from __future__ import annotations
from dataclasses import dataclass, field
from threading import Event, Lock, Thread, current_thread
from typing import Any, Iterable, Mapping
from .contracts import CommandEnvelope
from .control_plane import (
    ChunkCoordinate, ControlPlaneRepository, RegionDefinition, WorldControlPlane,
)
from .scheduler import ServerSimulationScheduler

@dataclass(slots=True)
class _RegionEntry:
    definition: RegionDefinition
    scheduler: ServerSimulationScheduler
    stop: Event = field(default_factory=Event)
    thread: Thread | None = None
    error: str | None = None

class ServerMultiRegionRuntime:
    """Hosts independent Region schedulers and restores durable local placement."""
    def __init__(
        self, world_id: str, *, local_server_id: str = "local",
        scheduler_options: Mapping[str, Any] | None = None,
        repository: ControlPlaneRepository | None = None,
    ) -> None:
        if not isinstance(world_id, str) or not world_id.strip():
            raise ValueError("world_id is required")
        if not isinstance(local_server_id, str) or not local_server_id.strip():
            raise ValueError("local_server_id is required")
        if repository is None:
            from .persistence import SQLAlchemyWorldControlPlaneRepository
            repository = SQLAlchemyWorldControlPlaneRepository()
        self.world_id = world_id
        self.local_server_id = local_server_id
        self._scheduler_options = dict(scheduler_options or {})
        self._control_plane = WorldControlPlane(world_id, repository=repository)
        self._control_plane.register_server(local_server_id)
        self._regions: dict[str, _RegionEntry] = {}
        self._lock = Lock()
        self._started = False
        self._destroyed = False
        # Scheduler registrations are process-local and must be configured again.
        for placement in self._control_plane.placements():
            if placement.owner_server_id == self.local_server_id:
                definition = RegionDefinition.create(placement.region_id, placement.chunks)
                scheduler = ServerSimulationScheduler(self.world_id, **self._scheduler_options)
                self._regions[placement.region_id] = _RegionEntry(definition, scheduler)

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
                definition, owner_server_id=self.local_server_id
            )
            if placement.owner_server_id != self.local_server_id:
                raise RuntimeError(
                    f"Region {region_id} is assigned to {placement.owner_server_id}, "
                    f"not local server {self.local_server_id}"
                )
            entry = self._regions.get(region_id)
            if entry is not None:
                return entry.scheduler
            scheduler = ServerSimulationScheduler(self.world_id, **self._scheduler_options)
            self._regions[region_id] = _RegionEntry(definition, scheduler)
            return scheduler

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

    # TODO: reject ingress unless this Region is RUNNING in its lifecycle controller.
    # TODO: remote ingress must supply its observed epoch; do not infer it from placement.
    def submit_command(
        self, region_id: str, command: CommandEnvelope, *, source_id: str,
        ownership_epoch: int | None = None,
    ) -> bool:
        placement = self._control_plane.placement(region_id)
        epoch = placement.ownership_epoch if ownership_epoch is None else ownership_epoch
        if not self._control_plane.validate_ownership(
            region_id, server_id=self.local_server_id, ownership_epoch=epoch,
        ):
            return False
        return self.scheduler(region_id).submit_command(command, source_id=source_id)

    def submit_command_at(
        self, coordinate: ChunkCoordinate, command: CommandEnvelope, *,
        source_id: str, ownership_epoch: int | None = None,
    ) -> bool:
        placement = self._control_plane.resolve_chunk(coordinate)
        if placement is None:
            return False
        return self.submit_command(
            placement.region_id, command, source_id=source_id,
            ownership_epoch=ownership_epoch,
        )

    # TODO: replace direct thread start with per-Region ownership/recovery/readiness gates.
    def start(self) -> None:
        with self._lock:
            if self._destroyed:
                raise RuntimeError("multi-Region runtime is destroyed")
            if self._started:
                raise RuntimeError("multi-Region runtime has already been started")
            if not self._regions:
                raise RuntimeError("at least one locally owned Region must exist before start")
            self._control_plane.seal()
            self._started = True
            entries = tuple(self._regions.values())
            try:
                for entry in entries:
                    entry.stop.clear()
                    entry.thread = Thread(
                        target=self._run_region, args=(entry,),
                        name=f"region-{entry.definition.region_id}", daemon=False,
                    )
                    entry.thread.start()
            except Exception:
                for entry in entries:
                    entry.stop.set()
                for entry in entries:
                    if entry.thread is not None and entry.thread is not current_thread():
                        entry.thread.join()
                raise

    # One thread failure is recorded locally; a future supervisor decides retry/recovery.
    @staticmethod
    def _run_region(entry: _RegionEntry) -> None:
        try:
            entry.scheduler.run(entry.stop)
        except Exception as exc:
            entry.error = f"{type(exc).__name__}: {exc}"
            entry.stop.set()

    def stop(self) -> None:
        with self._lock:
            entries = tuple(self._regions.values())
            for entry in entries:
                entry.stop.set()
        for entry in entries:
            thread = entry.thread
            if thread is current_thread():
                raise RuntimeError("cannot stop multi-Region runtime from a Region thread")
            if thread is not None:
                thread.join()

    def diagnostics(self) -> dict[str, Any]:
        with self._lock:
            entries = tuple(self._regions.items())
            return {
                "world_id": self.world_id, "local_server_id": self.local_server_id,
                "started": self._started, "destroyed": self._destroyed,
                "control_plane": self._control_plane.diagnostics(),
                "region_count": len(entries),
                "regions": {
                    region_id: {
                        "chunks": sorted(entry.definition.chunks),
                        "thread_alive": entry.thread is not None and entry.thread.is_alive(),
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
