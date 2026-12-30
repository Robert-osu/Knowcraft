"""Local world directory and placement metadata for Region ownership.

ROLE: map chunks to Regions and retain intended Owner/Coordinator identities and
their independent epochs in the single-server Control Plane scaffold.
FLOW: validate connected Region definitions -> register the local server and Region
placement -> resolve chunks -> validate the supplied local ownership epoch ->
persist a revisioned placement snapshot.
LEVELS: L1 single-server start with a scale-out path; single-writer authority and
separate Owner/Coordinator roles -> L2 world directory and placement -> L3 local
Control Plane scaffold.
NEXT: keep the local directory aligned with the single-server runtime. When
multi-server operation is introduced, adopt a ready-made consensus-backed Control
Plane and integrate it without merging Owner and Coordinator permissions.
TODO: this module is not a Raft implementation; its local epoch comparison is not
a distributed lease, ownership grant, or database commit fence. PostgreSQL is the
selected gameplay database, but this module does not connect to it or install
gameplay fencing. Worker/task placement is independent of Region ownership and
must not mutate Owner or ownership_epoch.
"""

from __future__ import annotations
from dataclasses import dataclass
from threading import RLock
from typing import Any, Iterable, Protocol

ChunkCoordinate = tuple[int, int]

class ControlPlaneRepository(Protocol):
    def load_world(self, world_id: str) -> tuple[dict[str, Any], int] | None: ...
    def save_world(
        self, world_id: str, snapshot: dict[str, Any], *, expected_revision: int
    ) -> int: ...

@dataclass(frozen=True, slots=True)
class RegionDefinition:
    """Stable Region identity and its connected set of world chunk coordinates."""
    region_id: str
    chunks: frozenset[ChunkCoordinate]

    @classmethod
    def create(cls, region_id: str, chunks: Iterable[ChunkCoordinate]) -> "RegionDefinition":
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

@dataclass(frozen=True, slots=True)
class ServerNode:
    server_id: str
    status: str = "UNKNOWN"

@dataclass(frozen=True, slots=True)
class RegionPlacement:
    region_id: str
    chunks: frozenset[ChunkCoordinate]
    owner_server_id: str
    coordinator_server_id: str
    ownership_epoch: int = 1
    coordinator_epoch: int = 1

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

class WorldControlPlane:
    """World directory with immutable startup placement and optional durability."""
    def __init__(
        self, world_id: str, *, repository: ControlPlaneRepository | None = None
    ) -> None:
        if not isinstance(world_id, str) or not world_id.strip():
            raise ValueError("world_id is required")
        self.world_id = world_id
        self._repository = repository
        self._revision = 0
        self._servers: dict[str, ServerNode] = {}
        self._regions: dict[str, RegionPlacement] = {}
        self._chunk_owners: dict[ChunkCoordinate, str] = {}
        self._sealed = False
        self._lock = RLock()
        if self._repository is not None:
            self._restore()

    def _restore(self) -> None:
        loaded = self._repository.load_world(self.world_id)
        if loaded is None:
            return
        snapshot, revision = loaded
        if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
            raise RuntimeError("persisted control-plane revision is invalid")
        servers, regions = snapshot.get("servers"), snapshot.get("regions")
        if not isinstance(servers, list) or not isinstance(regions, list):
            raise RuntimeError("persisted control-plane snapshot has invalid collections")
        restored_servers: dict[str, ServerNode] = {}
        for server_id in servers:
            if (
                not isinstance(server_id, str) or not server_id.strip()
                or server_id in restored_servers
            ):
                raise RuntimeError("persisted control-plane contains an invalid server identity")
            # Liveness never survives a process restart.
            restored_servers[server_id] = ServerNode(server_id=server_id, status="UNKNOWN")
        restored_regions: dict[str, RegionPlacement] = {}
        restored_chunk_owners: dict[ChunkCoordinate, str] = {}
        for item in regions:
            if not isinstance(item, dict):
                raise RuntimeError("persisted control-plane contains an invalid Region")
            try:
                definition = RegionDefinition.create(
                    item["region_id"], (tuple(coordinate) for coordinate in item["chunks"])
                )
                owner_server_id = item["owner_server_id"]
                coordinator_server_id = item["coordinator_server_id"]
                ownership_epoch = item["ownership_epoch"]
                coordinator_epoch = item["coordinator_epoch"]
            except (KeyError, TypeError, ValueError) as exc:
                raise RuntimeError("persisted control-plane Region is malformed") from exc
            if (
                not isinstance(owner_server_id, str)
                or not isinstance(coordinator_server_id, str)
                or owner_server_id not in restored_servers
                or coordinator_server_id not in restored_servers
                or isinstance(ownership_epoch, bool)
                or not isinstance(ownership_epoch, int) or ownership_epoch < 1
                or isinstance(coordinator_epoch, bool)
                or not isinstance(coordinator_epoch, int) or coordinator_epoch < 1
                or definition.region_id in restored_regions
            ):
                raise RuntimeError("persisted control-plane Region metadata is inconsistent")
            placement = RegionPlacement(
                region_id=definition.region_id, chunks=definition.chunks,
                owner_server_id=owner_server_id,
                coordinator_server_id=coordinator_server_id,
                ownership_epoch=ownership_epoch, coordinator_epoch=coordinator_epoch,
            )
            for coordinate in definition.chunks:
                if coordinate in restored_chunk_owners:
                    raise RuntimeError("persisted Regions contain overlapping chunks")
                restored_chunk_owners[coordinate] = definition.region_id
            restored_regions[definition.region_id] = placement
        self._servers = restored_servers
        self._regions = restored_regions
        self._chunk_owners = restored_chunk_owners
        self._revision = revision

    def _snapshot(
        self, *, servers: dict[str, ServerNode] | None = None,
        regions: dict[str, RegionPlacement] | None = None,
    ) -> dict[str, Any]:
        server_map = self._servers if servers is None else servers
        region_map = self._regions if regions is None else regions
        return {
            "servers": sorted(server_map),
            "regions": [
                {
                    "region_id": p.region_id,
                    "chunks": [list(c) for c in sorted(p.chunks)],
                    "owner_server_id": p.owner_server_id,
                    "coordinator_server_id": p.coordinator_server_id,
                    "ownership_epoch": p.ownership_epoch,
                    "coordinator_epoch": p.coordinator_epoch,
                }
                for p in sorted(region_map.values(), key=lambda value: value.region_id)
            ],
        }

    # Persist a complete replacement snapshot before publishing it in memory.
    # TODO (scale-out): replace local metadata coordination with a ready-made consensus-backed service when multiple servers share ownership.
    def _persist(
        self, *, servers: dict[str, ServerNode] | None = None,
        regions: dict[str, RegionPlacement] | None = None,
    ) -> None:
        if self._repository is not None:
            self._revision = self._repository.save_world(
                self.world_id, self._snapshot(servers=servers, regions=regions),
                expected_revision=self._revision,
            )

    def _assert_open(self) -> None:
        if self._sealed:
            raise RuntimeError("world control-plane metadata is sealed")

    def register_server(self, server_id: str) -> ServerNode:
        with self._lock:
            self._assert_open()
            if not isinstance(server_id, str) or not server_id.strip():
                raise ValueError("server_id is required")
            existing = self._servers.get(server_id)
            if existing is not None:
                active = ServerNode(server_id=server_id, status="ACTIVE")
                self._servers[server_id] = active
                return active
            node = ServerNode(server_id=server_id, status="ACTIVE")
            next_servers = dict(self._servers)
            next_servers[server_id] = node
            self._persist(servers=next_servers)
            self._servers = next_servers
            return node

    def register_region(
        self, definition: RegionDefinition, *, owner_server_id: str,
        coordinator_server_id: str | None = None,
    ) -> RegionPlacement:
        with self._lock:
            self._assert_open()
            if not isinstance(definition, RegionDefinition):
                raise TypeError("definition must be a RegionDefinition")
            definition = RegionDefinition.create(definition.region_id, definition.chunks)
            if not isinstance(owner_server_id, str) or not owner_server_id.strip():
                raise ValueError("owner_server_id is required")
            coordinator_id = owner_server_id if coordinator_server_id is None else coordinator_server_id
            if not isinstance(coordinator_id, str) or not coordinator_id.strip():
                raise ValueError("coordinator_server_id is required")
            if owner_server_id not in self._servers:
                raise KeyError(f"unknown owner server: {owner_server_id}")
            if coordinator_id not in self._servers:
                raise KeyError(f"unknown coordinator server: {coordinator_id}")
            existing = self._regions.get(definition.region_id)
            if existing is not None:
                if (
                    existing.chunks == definition.chunks
                    and existing.owner_server_id == owner_server_id
                    and existing.coordinator_server_id == coordinator_id
                ):
                    return existing
                raise ValueError(f"persisted Region configuration conflicts: {definition.region_id}")
            for coordinate in definition.chunks:
                owner = self._chunk_owners.get(coordinate)
                if owner is not None:
                    raise ValueError(f"chunk {coordinate} already belongs to Region {owner}")
            placement = RegionPlacement(
                region_id=definition.region_id, chunks=definition.chunks,
                owner_server_id=owner_server_id, coordinator_server_id=coordinator_id,
            )
            next_regions = dict(self._regions)
            next_regions[definition.region_id] = placement
            self._persist(regions=next_regions)
            self._regions = next_regions
            for coordinate in definition.chunks:
                self._chunk_owners[coordinate] = definition.region_id
            return placement

    def placements(self) -> tuple[RegionPlacement, ...]:
        with self._lock:
            return tuple(sorted(self._regions.values(), key=lambda item: item.region_id))

    def placement(self, region_id: str) -> RegionPlacement:
        with self._lock:
            try:
                return self._regions[region_id]
            except KeyError as exc:
                raise KeyError(f"unknown Region: {region_id}") from exc

    def resolve_chunk(self, coordinate: ChunkCoordinate) -> RegionPlacement | None:
        with self._lock:
            region_id = self._chunk_owners.get(coordinate)
            return None if region_id is None else self._regions[region_id]

    # TODO (scale-out): this local metadata comparison is not distributed fencing; distributed commit and assignment boundaries must validate the current Owner and Coordinator epochs independently.
    def validate_ownership(
        self, region_id: str, *, server_id: str, ownership_epoch: int
    ) -> bool:
        if isinstance(ownership_epoch, bool) or not isinstance(ownership_epoch, int):
            return False
        with self._lock:
            placement = self._regions.get(region_id)
            return bool(
                placement is not None and placement.owner_server_id == server_id
                and placement.ownership_epoch == ownership_epoch
            )

    def seal(self) -> None:
        with self._lock:
            self._sealed = True

    @property
    def sealed(self) -> bool:
        with self._lock:
            return self._sealed

    @property
    def revision(self) -> int:
        with self._lock:
            return self._revision

    def diagnostics(self) -> dict:
        with self._lock:
            return {
                "world_id": self.world_id, "sealed": self._sealed,
                "revision": self._revision, "durable": self._repository is not None,
                "server_count": len(self._servers),
                "servers": {
                    server_id: {"status": node.status}
                    for server_id, node in self._servers.items()
                },
                "region_count": len(self._regions),
                "regions": {
                    region_id: {
                        "chunks": sorted(p.chunks),
                        "owner_server_id": p.owner_server_id,
                        "coordinator_server_id": p.coordinator_server_id,
                        "ownership_epoch": p.ownership_epoch,
                        "coordinator_epoch": p.coordinator_epoch,
                    }
                    for region_id, p in self._regions.items()
                },
            }
