"""SQLAlchemy adapter for durable local World Control Plane snapshots.

ROLE: persist one versioned local placement snapshot per world using optimistic
revisions during the single-server deployment phase.
FLOW: Control Plane loads a snapshot during construction -> metadata changes are
saved with an expected revision -> stale local writers are rejected.
LEVELS: L1 single-server start and incremental scale-out -> L2 local Control Plane
metadata persistence -> L3 SQLAlchemy snapshot adapter.
NEXT: retain this adapter for local directory metadata. When multi-server
coordination is required, select the metadata store used by the ready-made
consensus-backed Control Plane.
TODO: this adapter provides local database durability and compare-and-swap only;
it is not gameplay persistence, consensus, membership, lease management, or
distributed fencing. PostgreSQL is selected separately for transactional gameplay
state; this adapter does not implement that store or its fencing boundary.
"""

from __future__ import annotations
import json
from datetime import datetime, timezone
from typing import Any
from sqlalchemy import Integer, String, Text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, mapped_column
from ..database import Base, SessionLocal

CONTROL_PLANE_SCHEMA_VERSION = 1

class WorldControlPlaneRecord(Base):
    """One atomic metadata snapshot per persistent world."""
    __tablename__ = "game_world_control_plane"
    world_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False)
    snapshot_json: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(String(40), nullable=False)

class ConcurrentControlPlaneUpdate(RuntimeError):
    """Raised when a snapshot is written against an obsolete revision."""

class SQLAlchemyWorldControlPlaneRepository:
    # Compare-and-swap revision prevents stale local writers from overwriting snapshots.
    # It does not elect an owner or fence a server isolated by a network partition.
    """Atomic snapshot storage with optimistic revision checks.

    This is durable local storage, not distributed consensus or fencing.
    """
    def load_world(self, world_id: str) -> tuple[dict[str, Any], int] | None:
        with SessionLocal() as session:
            record = session.get(WorldControlPlaneRecord, world_id)
            if record is None:
                return None
            if record.schema_version != CONTROL_PLANE_SCHEMA_VERSION:
                raise RuntimeError(
                    "unsupported world control-plane schema version: "
                    f"{record.schema_version}"
                )
            try:
                snapshot = json.loads(record.snapshot_json)
            except (TypeError, json.JSONDecodeError) as exc:
                raise RuntimeError(
                    f"invalid persisted control-plane snapshot for world {world_id}"
                ) from exc
            if not isinstance(snapshot, dict):
                raise RuntimeError(
                    f"persisted control-plane snapshot for world {world_id} is not an object"
                )
            return snapshot, record.revision

    def save_world(
        self, world_id: str, snapshot: dict[str, Any], *, expected_revision: int
    ) -> int:
        serialized = json.dumps(
            snapshot, ensure_ascii=False, sort_keys=True, separators=(",", ":")
        )
        stamp = datetime.now(timezone.utc).isoformat()
        next_revision = expected_revision + 1
        try:
            with SessionLocal.begin() as session:
                if expected_revision == 0:
                    session.add(WorldControlPlaneRecord(
                        world_id=world_id,
                        schema_version=CONTROL_PLANE_SCHEMA_VERSION,
                        revision=next_revision,
                        snapshot_json=serialized,
                        updated_at=stamp,
                    ))
                    session.flush()
                else:
                    result = session.execute(
                        update(WorldControlPlaneRecord)
                        .where(
                            WorldControlPlaneRecord.world_id == world_id,
                            WorldControlPlaneRecord.revision == expected_revision,
                        )
                        .values(
                            schema_version=CONTROL_PLANE_SCHEMA_VERSION,
                            revision=next_revision,
                            snapshot_json=serialized,
                            updated_at=stamp,
                        )
                    )
                    if result.rowcount != 1:
                        raise ConcurrentControlPlaneUpdate(
                            "control-plane snapshot revision changed; reload metadata before writing"
                        )
        except IntegrityError as exc:
            raise ConcurrentControlPlaneUpdate(
                "control-plane snapshot was created by another writer"
            ) from exc
        return next_revision
