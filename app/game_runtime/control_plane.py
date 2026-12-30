"""Local metadata registry for world servers, Regions, and ownership epochs.

This implementation is process-local metadata only. It is not a consensus
system and cannot fence a server across process or network failures.
"""

from __future__ import annotations

from dataclasses import dataclass
from threading import RLock
from typing import Iterable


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
                or any(
                    isinstance(value, bool) or not isinstance(value, int)
                    for value in coordinate
                )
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
    status: str = "ACTIVE"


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
    """Process-local world directory with immutable startup placement.

    Metadata is authoritative only inside this process. Mutations are closed
    when seal() is called; live ownership transfer requires a future handoff
    protocol and durable fencing mechanism.
    """

    def __init__(self, world_id: str) -> None:
        if not isinstance(world_id, str) or not world_id.strip():
            raise ValueError("world_id is required")
        self.world_id = world_id
        self._servers: dict[str, ServerNode] = {}
        self._regions: dict[str, RegionPlacement] = {}
        self._chunk_owners: dict[ChunkCoordinate, str] = {}
        self._sealed = False
        self._lock = RLock()

    def _assert_open(self) -> None:
        if self._sealed:
            raise RuntimeError("world control-plane metadata is sealed")

    def register_server(self, server_id: str) -> ServerNode:
        with self._lock:
            self._assert_open()
            if not isinstance(server_id, str) or not server_id.strip():
                raise ValueError("server_id is required")
            if server_id in self._servers:
                raise ValueError(f"duplicate server: {server_id}")
            node = ServerNode(server_id=server_id)
            self._servers[server_id] = node
            return node

    def register_region(
        self,
        definition: RegionDefinition,
        *,
        owner_server_id: str,
        coordinator_server_id: str | None = None,
    ) -> RegionPlacement:
        with self._lock:
            self._assert_open()
            if not isinstance(definition, RegionDefinition):
                raise TypeError("definition must be a RegionDefinition")
            definition = RegionDefinition.create(definition.region_id, definition.chunks)
            if not isinstance(owner_server_id, str) or not owner_server_id.strip():
                raise ValueError("owner_server_id is required")
            coordinator_id = (
                owner_server_id if coordinator_server_id is None else coordinator_server_id
            )
            if not isinstance(coordinator_id, str) or not coordinator_id.strip():
                raise ValueError("coordinator_server_id is required")
            if owner_server_id not in self._servers:
                raise KeyError(f"unknown owner server: {owner_server_id}")
            if coordinator_id not in self._servers:
                raise KeyError(f"unknown coordinator server: {coordinator_id}")
            if definition.region_id in self._regions:
                raise ValueError(f"duplicate Region: {definition.region_id}")
            for coordinate in definition.chunks:
                owner = self._chunk_owners.get(coordinate)
                if owner is not None:
                    raise ValueError(
                        f"chunk {coordinate} already belongs to Region {owner}"
                    )
            placement = RegionPlacement(
                region_id=definition.region_id,
                chunks=definition.chunks,
                owner_server_id=owner_server_id,
                coordinator_server_id=coordinator_id,
            )
            self._regions[definition.region_id] = placement
            for coordinate in definition.chunks:
                self._chunk_owners[coordinate] = definition.region_id
            return placement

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

    def validate_ownership(
        self, region_id: str, *, server_id: str, ownership_epoch: int
    ) -> bool:
        if isinstance(ownership_epoch, bool) or not isinstance(ownership_epoch, int):
            return False
        with self._lock:
            placement = self._regions.get(region_id)
            return bool(
                placement is not None
                and placement.owner_server_id == server_id
                and placement.ownership_epoch == ownership_epoch
            )

    def seal(self) -> None:
        with self._lock:
            self._sealed = True

    @property
    def sealed(self) -> bool:
        with self._lock:
            return self._sealed

    def diagnostics(self) -> dict:
        with self._lock:
            return {
                "world_id": self.world_id,
                "sealed": self._sealed,
                "server_count": len(self._servers),
                "servers": {
                    server_id: {"status": node.status}
                    for server_id, node in self._servers.items()
                },
                "region_count": len(self._regions),
                "regions": {
                    region_id: {
                        "chunks": sorted(placement.chunks),
                        "owner_server_id": placement.owner_server_id,
                        "coordinator_server_id": placement.coordinator_server_id,
                        "ownership_epoch": placement.ownership_epoch,
                        "coordinator_epoch": placement.coordinator_epoch,
                    }
                    for region_id, placement in self._regions.items()
                },
            }
