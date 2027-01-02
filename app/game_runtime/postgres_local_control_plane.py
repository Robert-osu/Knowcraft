"""Durable single-node Control Plane adapter backed by PostgreSQL.

ROLE: issue and renew local Region Owner grants without replacing the
PostgreSQL authoritative commit boundary.
FLOW: call SECURITY DEFINER grant procedures through the restricted fencer role;
PostgreSQL serializes issuance and persists consumed Owner epochs across restarts.
STATUS: SOURCE IMPLEMENTED — requires migration 0022 and the existing fencer
credential. It is deliberately not a distributed consensus implementation.
LIMITS: Owner and Coordinator are colocated; remote Coordinator grants remain
disabled. Region state, receipts, events and outbox remain committed only by
PostgreSQL's authoritative gameplay procedures.
"""
from __future__ import annotations

import json
import secrets
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import text

from .gameplay_database import gameplay_fencer_session
from .ownership_protocol import RegionOwnershipGrant
from .postgres_authoritative_commit import (
    ControlPlaneCommitCapability,
    OwnerCommitCapability,
)


class LocalControlPlaneError(RuntimeError):
    """The PostgreSQL-backed local Control Plane rejected an operation."""


def _json_object(value: Any) -> dict[str, Any]:
    if isinstance(value, str):
        value = json.loads(value)
    if not isinstance(value, dict):
        raise LocalControlPlaneError("local Control Plane returned a malformed result")
    return value


def _timestamp(value: Any) -> datetime:
    if isinstance(value, datetime):
        return value
    if not isinstance(value, str):
        raise LocalControlPlaneError("local Control Plane omitted lease expiry")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise LocalControlPlaneError("local Control Plane returned invalid lease expiry") from exc
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise LocalControlPlaneError("local Control Plane lease expiry must be timezone-aware")
    return parsed


class PostgresLocalControlPlaneClient:
    """PostgreSQL-serialized local grants; no in-memory epoch authority exists."""

    def __init__(self, *, server_id: str, lease_ttl_seconds: int = 15) -> None:
        if not isinstance(server_id, str) or not server_id.strip():
            raise ValueError("server_id is required")
        if isinstance(lease_ttl_seconds, bool) or not isinstance(lease_ttl_seconds, int):
            raise ValueError("lease_ttl_seconds must be an integer")
        if not 6 <= lease_ttl_seconds <= 3600:
            raise ValueError("lease_ttl_seconds must be between 6 and 3600")
        self.server_id = server_id
        self.lease_ttl_seconds = lease_ttl_seconds

    def acquire_region(
        self, world_id: str, ownership_unit_id: str, *, owner_server_id: str,
        coordinator_server_id: str | None = None,
    ) -> RegionOwnershipGrant:
        coordinator_id = owner_server_id if coordinator_server_id is None else coordinator_server_id
        if owner_server_id != self.server_id or coordinator_id != self.server_id:
            raise LocalControlPlaneError(
                "local Control Plane only grants authority to its colocated Owner/Coordinator"
            )
        grant_id = "local:" + uuid.uuid4().hex
        transition_id = str(uuid.uuid4())
        owner_proof = secrets.token_urlsafe(48)
        coordinator_proof = secrets.token_urlsafe(48)
        try:
            with gameplay_fencer_session() as session:
                raw = session.execute(
                    text("""
                        SELECT public.gameplay_local_owner_grant_acquire(
                            :world_id, :unit_id, :owner_id, :coordinator_id,
                            :grant_id, :transition_id, :owner_proof,
                            :coordinator_proof, :lease_ttl
                        )
                    """),
                    {
                        "world_id": world_id,
                        "unit_id": ownership_unit_id,
                        "owner_id": owner_server_id,
                        "coordinator_id": coordinator_id,
                        "grant_id": grant_id,
                        "transition_id": transition_id,
                        "owner_proof": owner_proof,
                        "coordinator_proof": coordinator_proof,
                        "lease_ttl": self.lease_ttl_seconds,
                    },
                ).scalar_one()
        except Exception as exc:
            raise LocalControlPlaneError(
                f"PostgreSQL could not issue local Region grant: {exc}"
            ) from exc
        data = _json_object(raw)
        expiry = _timestamp(data.get("lease_expires_at"))
        owner = OwnerCommitCapability(
            owner_id=owner_server_id,
            ownership_epoch=int(data["owner_epoch"]),
            proof=owner_proof,
        )
        coordinator = ControlPlaneCommitCapability(
            coordinator_id=coordinator_id,
            coordinator_epoch=int(data["coordinator_epoch"]),
            proof=coordinator_proof,
            grant_id=grant_id,
            control_plane_revision=int(data["control_plane_revision"]),
            lease_expires_at=expiry,
        )
        return RegionOwnershipGrant(
            world_id=world_id,
            ownership_unit_id=ownership_unit_id,
            owner_server_id=owner_server_id,
            grant_id=grant_id,
            lease_id=grant_id,
            control_plane_revision=int(data["control_plane_revision"]),
            owner=owner,
            coordinator=coordinator,
            lease_expires_at=expiry,
            ownership_transition_id=transition_id,
            expected_previous_ownership_epoch=int(data["previous_ownership_epoch"]),
        )

    def renew_region(self, grant: RegionOwnershipGrant) -> RegionOwnershipGrant:
        if not grant.grant_id.startswith("local:"):
            raise LocalControlPlaneError("grant was not issued by the PostgreSQL local Control Plane")
        try:
            with gameplay_fencer_session() as session:
                raw = session.execute(
                    text("""
                        SELECT public.gameplay_local_owner_grant_renew(
                            :world_id, :unit_id, :grant_id, :revision, :lease_ttl
                        )
                    """),
                    {
                        "world_id": grant.world_id,
                        "unit_id": grant.ownership_unit_id,
                        "grant_id": grant.grant_id,
                        "revision": grant.control_plane_revision,
                        "lease_ttl": self.lease_ttl_seconds,
                    },
                ).scalar_one()
        except Exception as exc:
            raise LocalControlPlaneError(
                f"PostgreSQL could not renew local Region grant: {exc}"
            ) from exc
        data = _json_object(raw)
        expiry = _timestamp(data.get("lease_expires_at"))
        revision = int(data["control_plane_revision"])
        coordinator = ControlPlaneCommitCapability(
            coordinator_id=grant.coordinator.coordinator_id,
            coordinator_epoch=grant.coordinator.coordinator_epoch,
            proof=grant.coordinator.proof,
            grant_id=grant.grant_id,
            control_plane_revision=revision,
            lease_expires_at=expiry,
        )
        return RegionOwnershipGrant(
            world_id=grant.world_id,
            ownership_unit_id=grant.ownership_unit_id,
            owner_server_id=grant.owner_server_id,
            grant_id=grant.grant_id,
            lease_id=grant.lease_id,
            control_plane_revision=revision,
            owner=grant.owner,
            coordinator=coordinator,
            lease_expires_at=expiry,
            ownership_transition_id=grant.ownership_transition_id,
            expected_previous_ownership_epoch=int(data["previous_ownership_epoch"]),
        )

    def release_region(self, grant: RegionOwnershipGrant) -> None:
        if not grant.grant_id.startswith("local:"):
            raise LocalControlPlaneError("grant was not issued by the PostgreSQL local Control Plane")
        with gameplay_fencer_session() as session:
            # A stale release is intentionally a no-op: it must never revoke a successor.
            session.execute(
                text("""
                    SELECT public.gameplay_local_owner_grant_release(
                        :world_id, :unit_id, :grant_id, :revision
                    )
                """),
                {
                    "world_id": grant.world_id,
                    "unit_id": grant.ownership_unit_id,
                    "grant_id": grant.grant_id,
                    "revision": grant.control_plane_revision,
                },
            ).scalar_one()
