"""Single-process host for independent Region schedulers.

This is the first multi-Region execution layer. It deliberately does not
implement remote workers, ownership transfer, persistence, or leader election.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from threading import Event, Lock, Thread, current_thread
from typing import Any, Iterable, Mapping

from .contracts import CommandEnvelope
from .scheduler import ServerSimulationScheduler


ChunkCoordinate = tuple[int, int]


@dataclass(frozen=True, slots=True)
class RegionDefinition:
    """Stable Region identity and its connected set of world chunk coordinates."""

    region_id: str
    chunks: frozenset[ChunkCoordinate]

    @classmethod
    def create(
        cls, region_id: str, chunks: Iterable[ChunkCoordinate]
    ) -> "RegionDefinition":
        if not isinstance(region_id, str) or not region_id.strip():
            raise ValueError("region_id is required")
        normalized: set[ChunkCoordinate] = set()
        for coordinate in chunks:
            if (
                not isinstance(coordinate, tuple)
                or len(coordinate) != 2
                or any(isinstance(value, bool) or not isinstance(value, int) for value in coordinate)
            ):
                raise ValueError("chunk coordinates must be (int, int) tuples")
            normalized.add(coordinate)
        if not normalized:
            raise ValueError("a Region must contain at least one chunk")
        if not _is_connected(normalized):
            raise ValueError("Region chunks must form one edge-connected area")
        return cls(region_id=region_id, chunks=frozenset(normalized))


@dataclass(slots=True)
class _RegionEntry:
    definition: RegionDefinition
    scheduler: ServerSimulationScheduler
    stop: Event = field(default_factory=Event)
    thread: Thread | None = None
    error: str | None = None


def _is_connected(chunks: set[ChunkCoordinate]) -> bool:
    remaining = set(chunks)
    pending = [remaining.pop()]
    while pending:
        x, y = pending.pop()
        for neighbor in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if neighbor in remaining:
                remaining.remove(neighbor)
                pending.append(neighbor)
    return not remaining


class ServerMultiRegionRuntime:
    """Hosts multiple independent Region schedulers inside one server process.

    Region registration is intentionally static for this first stage: all
    Regions are defined before start. Live split/merge and ownership handoff
    will be added later through explicit transfer protocols.
    """

    def __init__(self, world_id: str, *, scheduler_options: Mapping[str, Any] | None = None) -> None:
        if not isinstance(world_id, str) or not world_id.strip():
            raise ValueError("world_id is required")
        self.world_id = world_id
        self._scheduler_options = dict(scheduler_options or {})
        self._regions: dict[str, _RegionEntry] = {}
        self._chunk_owners: dict[ChunkCoordinate, str] = {}
        self._lock = Lock()
        self._started = False
        self._destroyed = False

    def register_region(
        self, region_id: str, chunks: Iterable[ChunkCoordinate]
    ) -> ServerSimulationScheduler:
        """Register a Region and return its scheduler for pre-start configuration."""
        with self._lock:
            if self._destroyed:
                raise RuntimeError("multi-Region runtime is destroyed")
            if self._started:
                raise RuntimeError("Regions cannot be registered after runtime start")
            definition = RegionDefinition.create(region_id, chunks)
            if definition.region_id in self._regions:
                raise ValueError(f"duplicate Region: {definition.region_id}")
            overlaps = {
                coordinate: self._chunk_owners[coordinate]
                for coordinate in definition.chunks
                if coordinate in self._chunk_owners
            }
            if overlaps:
                coordinate, owner = next(iter(overlaps.items()))
                raise ValueError(
                    f"chunk {coordinate} already belongs to Region {owner}"
                )
            scheduler = ServerSimulationScheduler(self.world_id, **self._scheduler_options)
            self._regions[definition.region_id] = _RegionEntry(definition, scheduler)
            for coordinate in definition.chunks:
                self._chunk_owners[coordinate] = definition.region_id
            return scheduler

    def scheduler(self, region_id: str) -> ServerSimulationScheduler:
        with self._lock:
            try:
                return self._regions[region_id].scheduler
            except KeyError as exc:
                raise KeyError(f"unknown Region: {region_id}") from exc

    def region_for_chunk(self, coordinate: ChunkCoordinate) -> str | None:
        with self._lock:
            return self._chunk_owners.get(coordinate)

    def submit_command(
        self, region_id: str, command: CommandEnvelope, *, source_id: str
    ) -> bool:
        """Route a world command to exactly one local Region scheduler."""
        return self.scheduler(region_id).submit_command(command, source_id=source_id)

    def start(self) -> None:
        with self._lock:
            if self._destroyed:
                raise RuntimeError("multi-Region runtime is destroyed")
            if self._started:
                raise RuntimeError("multi-Region runtime has already been started")
            if not self._regions:
                raise RuntimeError("at least one Region must be registered before start")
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
                "started": self._started,
                "destroyed": self._destroyed,
                "region_count": len(entries),
                "chunk_count": len(self._chunk_owners),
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
