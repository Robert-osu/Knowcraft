"""Single-process host for independent Region schedulers.

This host uses a local World Control Plane for chunk routing and ownership
metadata. It does not implement remote servers, durable metadata, consensus,
live ownership transfer, or distributed fencing.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from threading import Event, Lock, Thread, current_thread
from typing import Iterable, Mapping

from .contracts import CommandEnvelope
from .control_plane import ChunkCoordinate, RegionDefinition, WorldControlPlane
from .scheduler import ServerSimulationScheduler


@dataclass(slots=True)
class _RegionEntry:
    definition: RegionDefinition
    scheduler: ServerSimulationScheduler
    stop: Event = field(default_factory=Event)
    thread: Thread | None = None
    error: str | None = None


class ServerMultiRegionRuntime:
    """Hosts multiple independent Region schedulers inside one server process.

    Region placement is registered before startup and sealed when execution
    begins. A future distributed implementation must replace this local
    metadata boundary with durable ownership and fencing protocols.
    """

    def __init__(
        self,
        world_id: str,
        *,
        local_server_id: str = "local",
        scheduler_options: Mapping[str, Any] | None = None,
    ) -> None:
        if not isinstance(world_id, str) or not world_id.strip():
            raise ValueError("world_id is required")
        if not isinstance(local_server_id, str) or not local_server_id.strip():
            raise ValueError("local_server_id is required")
        self.world_id = world_id
        self.local_server_id = local_server_id
        self._scheduler_options = dict(scheduler_options or {})
        self._control_plane = WorldControlPlane(world_id)
        self._control_plane.register_server(local_server_id)
        self._regions: dict[str, _RegionEntry] = {}
        self._lock = Lock()
        self._started = False
        self._destroyed = False

    @property
    def control_plane(self) -> WorldControlPlane:
        return self._control_plane

    def register_region(
        self, region_id: str, chunks: Iterable[ChunkCoordinate]
    ) -> ServerSimulationScheduler:
        """Register a locally hosted Region before startup."""
        with self._lock:
            if self._destroyed:
                raise RuntimeError("multi-Region runtime is destroyed")
            if self._started:
                raise RuntimeError("Regions cannot be registered after runtime start")
            definition = RegionDefinition.create(region_id, chunks)
            if definition.region_id in self._regions:
                raise ValueError(f"duplicate Region: {definition.region_id}")
            scheduler = ServerSimulationScheduler(self.world_id, **self._scheduler_options)
            self._control_plane.register_region(
                definition, owner_server_id=self.local_server_id
            )
            self._regions[definition.region_id] = _RegionEntry(definition, scheduler)
            return scheduler

    def scheduler(self, region_id: str) -> ServerSimulationScheduler:
        with self._lock:
            try:
                return self._regions[region_id].scheduler
            except KeyError as exc:
                raise KeyError(f"unknown Region: {region_id}") from exc

    def region_for_chunk(self, coordinate: ChunkCoordinate) -> str | None:
        placement = self._control_plane.resolve_chunk(coordinate)
        return None if placement is None else placement.region_id

    def submit_command(
        self,
        region_id: str,
        command: CommandEnvelope,
        *,
        source_id: str,
        ownership_epoch: int | None = None,
    ) -> bool:
        """Submit by Region ID, rejecting stale or non-local ownership."""
        placement = self._control_plane.placement(region_id)
        epoch = placement.ownership_epoch if ownership_epoch is None else ownership_epoch
        if not self._control_plane.validate_ownership(
            region_id,
            server_id=self.local_server_id,
            ownership_epoch=epoch,
        ):
            return False
        return self.scheduler(region_id).submit_command(command, source_id=source_id)

    def submit_command_at(
        self,
        coordinate: ChunkCoordinate,
        command: CommandEnvelope,
        *,
        source_id: str,
        ownership_epoch: int | None = None,
    ) -> bool:
        """Resolve a world chunk through the directory and submit to its owner."""
        placement = self._control_plane.resolve_chunk(coordinate)
        if placement is None:
            return False
        return self.submit_command(
            placement.region_id,
            command,
            source_id=source_id,
            ownership_epoch=ownership_epoch,
        )

    def start(self) -> None:
        with self._lock:
            if self._destroyed:
                raise RuntimeError("multi-Region runtime is destroyed")
            if self._started:
                raise RuntimeError("multi-Region runtime has already been started")
            if not self._regions:
                raise RuntimeError("at least one Region must be registered before start")
            self._control_plane.seal()
            self._started = True
            entries = tuple(self._regions.values())
            try:
                for entry in entries:
                    entry.stop.clear()
                    entry.thread = Thread(
                        target=self._run_region,
                        args=(entry,),
                        name=f"region-{entry.definition.region_id}",
                        daemon=False,
                    )
                    entry.thread.start()
            except Exception:
                for entry in entries:
                    entry.stop.set()
                for entry in entries:
                    if entry.thread is not None and entry.thread is not current_thread():
                        entry.thread.join()
                raise

    @staticmethod
    def _run_region(entry: _RegionEntry) -> None:
        try:
            entry.scheduler.run(entry.stop)
        except Exception as exc:
            # Keep this path independent of the host lock: start() may be
            # joining partially started threads while holding that lock.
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
                "world_id": self.world_id,
                "local_server_id": self.local_server_id,
                "started": self._started,
                "destroyed": self._destroyed,
                "control_plane": self._control_plane.diagnostics(),
                "region_count": len(entries),
                "regions": {
                    region_id: {
                        "chunks": sorted(entry.definition.chunks),
                        "thread_alive": entry.thread is not None and entry.thread.is_alive(),
                        "error": entry.error,
                        "scheduler": entry.scheduler.diagnostics(),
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
