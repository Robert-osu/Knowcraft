"""Concrete PostgreSQL transaction boundary for authoritative Region commands.

ROLE: atomically commit authoritative Region state and its durable command outcome,
and expose read-only versioned projections of committed Region events.
FLOW: lock the ownership-fence row -> validate Owner/Coordinator identity, epochs,
proof, and lease -> check expected Region state_version -> write new state, COMPLETED
receipt, domain events, and outbox rows in one transaction -> publish only after COMMIT;
readers resume events by the committed Region version and event_index.
LEVELS: L1 = authoritative single-writer commit architecture; L2 = transactional
gameplay persistence and fencing; L3 = PostgresAuthoritativeCommitter.
STATUS: SOURCE IMPLEMENTED — ordinary Region commits and the dual-fence
actor-transfer committer adapter use PostgreSQL SECURITY DEFINER boundaries.
NEXT: connect the transfer adapter to a two-Scheduler prepare/freeze/publish protocol
and complete cross-server Region-owner routing before enabling boundary movement.
LIMITS: this is a gameplay-specific adapter, not a generic transaction manager.
The transfer SQL migration is source-only and has not been applied; this adapter
does not itself freeze Schedulers or publish in-memory Region state.
PostgreSQL SECURITY DEFINER procedures own every authoritative write. Runtime and
fencer connections are forced into separate NOLOGIN roles with SELECT-only table
grants; Owner/Coordinator proofs, installed grant metadata, lease, receipt identity,
and Region state version are checked inside PostgreSQL. Remote Coordinator Ed25519 attestations are verified inside PostgreSQL by pgsodium against a restricted key registry.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
import base64
from dataclasses import dataclass
from datetime import datetime
import hashlib
import json
from typing import Any

from sqlalchemy import and_, or_, select, text

from .contracts import CommandEnvelope, CommandStatus
from .coordinator_capability import CoordinatorAttestation
from .gameplay_database import gameplay_fencer_session, gameplay_session
from .gameplay_models import (
    CommandReceiptRecord, DomainEventRecordModel, PlayerActorDirectoryRecord,
    RegionStateRecord,
)
from .postgres_gameplay_persistence import _plain_json


class OwnershipFenceRejected(RuntimeError):
    """The caller does not hold the currently installed Region Owner capability."""


class RegionStateConflict(RuntimeError):
    """The caller's expected Region state version is stale."""


class CommandReceiptConflict(RuntimeError):
    """A command identity was reused with different semantics or invalid status."""


@dataclass(frozen=True, slots=True)
class OwnerCommitCapability:
    """Secret proof held by the trusted Region Owner process.

    proof must be high entropy and must never be sent by an untrusted client. Only
    its SHA-256 digest is stored in PostgreSQL. The Control Plane must authorize
    installation/rotation before this capability is installed for an epoch.
    """

    owner_id: str
    ownership_epoch: int
    proof: str

    def __post_init__(self) -> None:
        if not isinstance(self.owner_id, str) or not self.owner_id.strip():
            raise ValueError("owner_id is required")
        if (
            isinstance(self.ownership_epoch, bool)
            or not isinstance(self.ownership_epoch, int)
            or self.ownership_epoch < 1
        ):
            raise ValueError("ownership_epoch must be a positive integer")
        if not isinstance(self.proof, str) or len(self.proof.encode("utf-8")) < 32:
            raise ValueError("Owner proof must contain at least 32 bytes of entropy")


@dataclass(frozen=True, slots=True)
class ControlPlaneCommitCapability:
    """Proof derived from the current linearizable Control Plane grant.

    The grant must be issued by the trusted consensus-backed Control Plane. This
    adapter does not implement Raft or mint grants; PostgreSQL verifies remote
    Coordinator signatures against its pinned public-key registry and checks the
    signed grant against the installed fence.
    """

    coordinator_id: str
    coordinator_epoch: int
    proof: str
    grant_id: str | None = None
    control_plane_revision: int | None = None
    lease_expires_at: datetime | None = None
    attestation: CoordinatorAttestation | None = None

    def __post_init__(self) -> None:
        if self.grant_id is not None and (
            not isinstance(self.grant_id, str) or not self.grant_id.strip()
        ):
            raise ValueError("grant_id must be a non-empty string when provided")
        if self.control_plane_revision is not None and (
            isinstance(self.control_plane_revision, bool)
            or not isinstance(self.control_plane_revision, int)
            or self.control_plane_revision < 1
        ):
            raise ValueError("control_plane_revision must be a positive integer")
        if self.lease_expires_at is not None and (
            not isinstance(self.lease_expires_at, datetime)
            or self.lease_expires_at.tzinfo is None
            or self.lease_expires_at.utcoffset() is None
        ):
            raise ValueError("lease_expires_at must be timezone-aware")
        grant_metadata = (
            self.grant_id, self.control_plane_revision, self.lease_expires_at
        )
        if any(value is not None for value in grant_metadata) and not all(
            value is not None for value in grant_metadata
        ):
            raise ValueError("grant_id, Control Plane revision, and lease expiry must be supplied together")
        if not isinstance(self.coordinator_id, str) or not self.coordinator_id.strip():
            raise ValueError("coordinator_id is required")
        if (
            isinstance(self.coordinator_epoch, bool)
            or not isinstance(self.coordinator_epoch, int)
            or self.coordinator_epoch < 1
        ):
            raise ValueError("coordinator_epoch must be a positive integer")
        if not isinstance(self.proof, str) or len(self.proof.encode("utf-8")) < 32:
            raise ValueError("Coordinator proof must contain at least 32 bytes of entropy")
        if self.attestation is not None and not isinstance(
            self.attestation, CoordinatorAttestation
        ):
            raise TypeError("attestation must be CoordinatorAttestation when provided")


@dataclass(frozen=True, slots=True)
class AuthoritativeEvent:
    event_type: str
    payload: Mapping[str, Any]

    def __post_init__(self) -> None:
        if not isinstance(self.event_type, str) or not self.event_type.strip():
            raise ValueError("event_type is required")
        if len(self.event_type) > 160:
            raise ValueError("event_type exceeds 160 characters")
        if not isinstance(self.payload, Mapping):
            raise TypeError("event payload must be a mapping")


@dataclass(frozen=True, slots=True)
class RegionStateSnapshot:
    world_id: str
    ownership_unit_id: str
    state_version: int
    state: Mapping[str, Any]


@dataclass(frozen=True, slots=True)
class PlayerActorLocationSnapshot:
    """Read-only world directory entry for one authenticated player actor."""

    world_id: str
    player_id: str
    actor_id: str
    ownership_unit_id: str
    location_version: int
    updated_at: datetime


@dataclass(frozen=True, slots=True)
class ActorRegionTransferCommitResult:
    """Atomic two-Region actor handoff committed by PostgreSQL."""

    world_id: str
    transfer_id: str
    actor_id: str
    player_id: str
    source_region_id: str
    destination_region_id: str
    source_state_version: int
    destination_state_version: int
    position: Mapping[str, int]
    event_ids: tuple[str, ...]
    replayed: bool = False


@dataclass(frozen=True, slots=True)
class AuthoritativeCommitResult:
    world_id: str
    ownership_unit_id: str
    command_id: str
    state_version: int
    result: Mapping[str, Any] | None
    event_ids: tuple[str, ...]
    replayed: bool = False


def _required_id(name: str, value: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{name} is required")
    return value


def _event_id(
    world_id: str, source_id: str, command_id: str, index: int
) -> str:
    identity = f"{world_id}\0{source_id}\0{command_id}\0{index}".encode("utf-8")
    return hashlib.sha256(identity).hexdigest()


def _attestation_db_parameters(
    coordinator: ControlPlaneCommitCapability,
) -> dict[str, Any]:
    attestation = coordinator.attestation
    if attestation is None:
        return {
            "attestation_key_id": None,
            "attestation_payload": None,
            "attestation_signature": None,
        }
    return {
        "attestation_key_id": attestation.key_id,
        "attestation_payload": attestation.payload.canonical_bytes(),
        "attestation_signature": attestation.signature_bytes(),
    }


class PostgresAuthoritativeCommitter:
    """Commit Region state, receipt, domain events, and outbox as one PG transaction."""

    def __init__(self) -> None:
        # Coordinator public keys are provisioned in PostgreSQL's restricted
        # gameplay_coordinator_signing_keys registry. The database verifies every
        # remote attestation at the SECURITY DEFINER commit/fence entry points.
        pass

    def _validate_coordinator_attestation(
        self,
        world_id: str,
        ownership_unit_id: str,
        owner: OwnerCommitCapability,
        coordinator: ControlPlaneCommitCapability,
    ) -> None:
        attestation = coordinator.attestation
        if attestation is None:
            if coordinator.coordinator_id != owner.owner_id:
                raise OwnershipFenceRejected(
                    "remote Coordinator requires an independently signed attestation"
                )
            return
        payload = attestation.payload
        expected_expiry = coordinator.lease_expires_at
        if (
            payload.world_id != world_id
            or payload.ownership_unit_id != ownership_unit_id
            or payload.owner_server_id != owner.owner_id
            or payload.owner_epoch != owner.ownership_epoch
            or payload.coordinator_server_id != coordinator.coordinator_id
            or payload.coordinator_epoch != coordinator.coordinator_epoch
            or payload.grant_id != coordinator.grant_id
            or payload.control_plane_revision != coordinator.control_plane_revision
            or expected_expiry is None
            or payload.lease_expires_at != expected_expiry
        ):
            raise OwnershipFenceRejected(
                "Coordinator attestation does not bind the exact Owner/Region grant"
            )
        # Cryptographic verification is intentionally performed by PostgreSQL
        # against its own pinned key registry, not by this application process.

    def install_fence(
        self,
        world_id: str,
        ownership_unit_id: str,
        capability: OwnerCommitCapability,
        coordinator_capability: ControlPlaneCommitCapability,
        *,
        expected_previous_ownership_epoch: int,
        transition_id: str,
        initial_state: Mapping[str, Any] | None = None,
    ) -> RegionStateSnapshot:
        """Install a consensus-authorized Owner/Coordinator grant and Region state.

        Call only after the trusted Control Plane has authorized this exact grant.
        Owner epoch changes require an exact compare-and-swap from the expected
        installed epoch to a strictly greater issued epoch; skipped, consumed grants
        are permitted and the Control Plane transition ID is persisted.
        Replays of the same epoch/transition are idempotent; renewals cannot change
        the transition identity.
        """
        _required_id("world_id", world_id)
        _required_id("ownership_unit_id", ownership_unit_id)
        _required_id("transition_id", transition_id)
        if len(transition_id) > 160:
            raise ValueError("transition_id exceeds 160 characters")
        if (
            isinstance(expected_previous_ownership_epoch, bool)
            or not isinstance(expected_previous_ownership_epoch, int)
            or expected_previous_ownership_epoch < 0
        ):
            raise ValueError("expected_previous_ownership_epoch must be nonnegative")
        if capability.ownership_epoch <= expected_previous_ownership_epoch:
            raise OwnershipFenceRejected(
                "new Owner epoch must be greater than the expected previous installed epoch"
            )
        state = _plain_json({} if initial_state is None else initial_state)
        if not isinstance(state, dict):
            raise TypeError("initial Region state must be a JSON object")
        self._validate_coordinator_attestation(
            world_id, ownership_unit_id, capability, coordinator_capability
        )

        with gameplay_fencer_session() as session:
            row = session.execute(
                text("""
                    SELECT public.gameplay_install_fence_verified(
                        :world_id, :unit_id, :owner_id, :owner_epoch, :owner_proof,
                        :transition_id, :expected_previous_epoch, :coordinator_id,
                        :coordinator_epoch, :coordinator_proof, :grant_id,
                        :control_plane_revision, :lease_expires_at,
                        CAST(:initial_state AS jsonb), :attestation_key_id,
                        :attestation_payload, :attestation_signature
                    )
                """),
                {
                    "world_id": world_id,
                    "unit_id": ownership_unit_id,
                    "owner_id": capability.owner_id,
                    "owner_epoch": capability.ownership_epoch,
                    "owner_proof": capability.proof,
                    "transition_id": transition_id,
                    "expected_previous_epoch": expected_previous_ownership_epoch,
                    "coordinator_id": coordinator_capability.coordinator_id,
                    "coordinator_epoch": coordinator_capability.coordinator_epoch,
                    "coordinator_proof": coordinator_capability.proof,
                    "grant_id": coordinator_capability.grant_id,
                    "control_plane_revision": coordinator_capability.control_plane_revision,
                    "lease_expires_at": coordinator_capability.lease_expires_at,
                    "initial_state": json.dumps(state, separators=(",", ":")),
                    **_attestation_db_parameters(coordinator_capability),
                },
            ).scalar_one()
        return RegionStateSnapshot(
            world_id=row["world_id"],
            ownership_unit_id=row["ownership_unit_id"],
            state_version=row["state_version"],
            state=_plain_json(row["state"]),
        )

    def revoke_fence(
        self,
        world_id: str,
        ownership_unit_id: str,
        capability: OwnerCommitCapability,
        coordinator_capability: ControlPlaneCommitCapability,
    ) -> bool:
        """Expire this exact DB fence before releasing its consensus grant.

        Returns False when a newer Owner/Coordinator fence has already superseded
        this grant. A stale process can therefore never revoke a successor.
        """
        _required_id("world_id", world_id)
        _required_id("ownership_unit_id", ownership_unit_id)
        self._validate_coordinator_attestation(
            world_id, ownership_unit_id, capability, coordinator_capability
        )
        with gameplay_fencer_session() as session:
            return bool(session.execute(
                text("""
                    SELECT public.gameplay_revoke_fence_verified(
                        :world_id, :unit_id, :owner_id, :owner_epoch, :owner_proof,
                        :coordinator_id, :coordinator_epoch, :coordinator_proof,
                        :grant_id, :revision, :lease_expires_at, :attestation_key_id,
                        :attestation_payload, :attestation_signature
                    )
                """),
                {
                    "world_id": world_id,
                    "unit_id": ownership_unit_id,
                    "owner_id": capability.owner_id,
                    "owner_epoch": capability.ownership_epoch,
                    "owner_proof": capability.proof,
                    "coordinator_id": coordinator_capability.coordinator_id,
                    "coordinator_epoch": coordinator_capability.coordinator_epoch,
                    "coordinator_proof": coordinator_capability.proof,
                    "grant_id": coordinator_capability.grant_id,
                    "revision": coordinator_capability.control_plane_revision,
                    "lease_expires_at": coordinator_capability.lease_expires_at,
                    **_attestation_db_parameters(coordinator_capability),
                },
            ).scalar_one())

    @staticmethod
    def _transfer_capability_payload(
        owner: OwnerCommitCapability,
        coordinator: ControlPlaneCommitCapability,
    ) -> dict[str, Any]:
        attestation = coordinator.attestation
        return {
            "owner_id": owner.owner_id,
            "owner_epoch": owner.ownership_epoch,
            "owner_proof": owner.proof,
            "coordinator_id": coordinator.coordinator_id,
            "coordinator_epoch": coordinator.coordinator_epoch,
            "coordinator_proof": coordinator.proof,
            "grant_id": coordinator.grant_id,
            "control_plane_revision": coordinator.control_plane_revision,
            "lease_expires_at": (
                None if coordinator.lease_expires_at is None
                else coordinator.lease_expires_at.isoformat()
            ),
            "attestation_key_id": None if attestation is None else attestation.key_id,
            "attestation_payload": (
                None if attestation is None
                else base64.b64encode(attestation.payload.canonical_bytes()).decode("ascii")
            ),
            "attestation_signature": (
                None if attestation is None
                else base64.b64encode(attestation.signature_bytes()).decode("ascii")
            ),
        }

    def commit_actor_region_transfer(
        self,
        *,
        world_id: str,
        definition_version: str,
        player_id: str,
        actor_id: str,
        source_region_id: str,
        destination_region_id: str,
        source_expected_state_version: int,
        destination_expected_state_version: int,
        source_id: str,
        command: CommandEnvelope,
        source_owner: OwnerCommitCapability,
        source_coordinator: ControlPlaneCommitCapability,
        destination_owner: OwnerCommitCapability,
        destination_coordinator: ControlPlaneCommitCapability,
    ) -> ActorRegionTransferCommitResult:
        """Atomically transfer one player actor using both current Region capabilities.

        The database derives the target tile from the direction in the durable
        executing receipt. Callers cannot provide replacement Region state,
        destination coordinates, walkability flags, or actor projections.
        """
        _required_id("world_id", world_id)
        _required_id("definition_version", definition_version)
        _required_id("player_id", player_id)
        _required_id("actor_id", actor_id)
        _required_id("source_region_id", source_region_id)
        _required_id("destination_region_id", destination_region_id)
        _required_id("source_id", source_id)
        if source_region_id == destination_region_id:
            raise ValueError("actor transfer requires distinct source and destination Regions")
        if not isinstance(command, CommandEnvelope):
            raise TypeError("command must be a CommandEnvelope")
        if (
            command.world_id != world_id
            or command.actor_id != actor_id
            or command.command_type != "player.move"
            or command.payload.get("player_id") != player_id
            or command.payload.get("direction") not in ("north", "south", "east", "west")
            or source_id != f"player:{player_id}"
        ):
            raise ValueError("transfer command does not match trusted player/actor identity")
        for name, value in (
            ("source_expected_state_version", source_expected_state_version),
            ("destination_expected_state_version", destination_expected_state_version),
        ):
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise ValueError(f"{name} must be a non-negative integer")
        if not isinstance(source_owner, OwnerCommitCapability):
            raise TypeError("source_owner must be OwnerCommitCapability")
        if not isinstance(destination_owner, OwnerCommitCapability):
            raise TypeError("destination_owner must be OwnerCommitCapability")
        if not isinstance(source_coordinator, ControlPlaneCommitCapability):
            raise TypeError("source_coordinator must be ControlPlaneCommitCapability")
        if not isinstance(destination_coordinator, ControlPlaneCommitCapability):
            raise TypeError("destination_coordinator must be ControlPlaneCommitCapability")

        self._validate_coordinator_attestation(
            world_id, source_region_id, source_owner, source_coordinator,
        )
        self._validate_coordinator_attestation(
            world_id, destination_region_id, destination_owner, destination_coordinator,
        )
        transfer_id = hashlib.sha256(
            world_id.encode("utf-8") + b"\0"
            + source_id.encode("utf-8") + b"\0"
            + command.command_id.encode("utf-8")
        ).hexdigest()
        source_capability = json.dumps(
            self._transfer_capability_payload(source_owner, source_coordinator),
            separators=(",", ":"), ensure_ascii=False,
        )
        destination_capability = json.dumps(
            self._transfer_capability_payload(destination_owner, destination_coordinator),
            separators=(",", ":"), ensure_ascii=False,
        )

        with gameplay_session() as session:
            row = session.execute(
                text("""
                    SELECT public.gameplay_actor_region_transfer_commit_verified(
                        :world_id, :definition_version, :transfer_id, :player_id,
                        :actor_id, :source_region_id, :destination_region_id,
                        :source_expected_state_version, :destination_expected_state_version,
                        :command_source_id, :command_id, :protocol_version,
                        :payload_digest, :command_fingerprint, :direction,
                        CAST(:source_capability AS jsonb),
                        CAST(:destination_capability AS jsonb)
                    )
                """),
                {
                    "world_id": world_id,
                    "definition_version": definition_version,
                    "transfer_id": transfer_id,
                    "player_id": player_id,
                    "actor_id": actor_id,
                    "source_region_id": source_region_id,
                    "destination_region_id": destination_region_id,
                    "source_expected_state_version": source_expected_state_version,
                    "destination_expected_state_version": destination_expected_state_version,
                    "command_source_id": source_id,
                    "command_id": command.command_id,
                    "protocol_version": command.protocol_version,
                    "payload_digest": command.payload_digest,
                    "command_fingerprint": command.fingerprint(),
                    "direction": command.payload["direction"],
                    "source_capability": source_capability,
                    "destination_capability": destination_capability,
                },
            ).scalar_one()
        result = _plain_json(row)
        if not isinstance(result, Mapping):
            raise RuntimeError("PostgreSQL actor transfer returned a malformed result")
        position = result.get("position")
        event_ids = result.get("event_ids")
        if (
            not isinstance(position, Mapping)
            or any(isinstance(position.get(axis), bool) or not isinstance(position.get(axis), int)
                   for axis in ("x", "y"))
            or not isinstance(event_ids, list)
        ):
            raise RuntimeError("PostgreSQL actor transfer result is incomplete")
        return ActorRegionTransferCommitResult(
            world_id=str(result["world_id"]),
            transfer_id=str(result["transfer_id"]),
            actor_id=str(result["actor_id"]),
            player_id=str(result["player_id"]),
            source_region_id=str(result["source_region_id"]),
            destination_region_id=str(result["destination_region_id"]),
            source_state_version=int(result["source_state_version"]),
            destination_state_version=int(result["destination_state_version"]),
            position={"x": position["x"], "y": position["y"]},
            event_ids=tuple(str(event_id) for event_id in event_ids),
            replayed=bool(result.get("replayed", False)),
        )

    def load_player_actor_location(
        self, world_id: str, player_id: str,
    ) -> PlayerActorLocationSnapshot | None:
        """Resolve a player actor's current Region from the DB-maintained directory.

        The directory is a read-only projection of committed Region state. It is
        never accepted as an authority claim from the client and does not replace
        the Region-state read used to validate the actor projection.
        """
        _required_id("world_id", world_id)
        _required_id("player_id", player_id)
        with gameplay_session() as session:
            row = session.get(
                PlayerActorDirectoryRecord, (world_id, player_id),
            )
            if row is None:
                return None
            return PlayerActorLocationSnapshot(
                world_id=row.world_id,
                player_id=row.player_id,
                actor_id=row.actor_id,
                ownership_unit_id=row.ownership_unit_id,
                location_version=row.location_version,
                updated_at=row.updated_at,
            )

    def load_region_state(
        self, world_id: str, ownership_unit_id: str
    ) -> RegionStateSnapshot:
        """Read the latest committed Region snapshot for startup/recovery."""
        _required_id("world_id", world_id)
        _required_id("ownership_unit_id", ownership_unit_id)
        with gameplay_session() as session:
            row = session.get(RegionStateRecord, (world_id, ownership_unit_id))
            if row is None:
                raise KeyError(
                    f"Region state is not initialized: {world_id}/{ownership_unit_id}"
                )
            return RegionStateSnapshot(
                world_id=world_id,
                ownership_unit_id=ownership_unit_id,
                state_version=row.state_version,
                state=_plain_json(row.state),
            )

    def list_region_events_after(
        self, world_id: str, ownership_unit_id: str, *,
        after_state_version: int, after_event_index: int, limit: int = 128,
    ) -> tuple[dict[str, Any], ...]:
        """Read committed Region events after a snapshot/event cursor.

        The authoritative SQL function assigns aggregate_id=ownership_unit_id
        and aggregate_version=next_state_version in the same transaction as
        the Region state. This is a SELECT-only client replay projection.
        """
        _required_id("world_id", world_id)
        _required_id("ownership_unit_id", ownership_unit_id)
        for name, value, minimum in (
            ("after_state_version", after_state_version, 0),
            ("after_event_index", after_event_index, -1),
            ("limit", limit, 1),
        ):
            if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
                raise ValueError(f"{name} must be an integer >= {minimum}")
        if limit > 512:
            raise ValueError("event read limit must not exceed 512")
        with gameplay_session() as session:
            rows = session.scalars(
                select(DomainEventRecordModel).where(
                    DomainEventRecordModel.world_id == world_id,
                    DomainEventRecordModel.ownership_unit_id == ownership_unit_id,
                    DomainEventRecordModel.aggregate_id == ownership_unit_id,
                    (
                        DomainEventRecordModel.aggregate_version > after_state_version
                        if after_event_index == -1
                        else or_(
                            DomainEventRecordModel.aggregate_version > after_state_version,
                            and_(
                                DomainEventRecordModel.aggregate_version == after_state_version,
                                DomainEventRecordModel.event_index > after_event_index,
                            ),
                        )
                    ),
                ).order_by(
                    DomainEventRecordModel.aggregate_version,
                    DomainEventRecordModel.event_index,
                ).limit(limit)
            ).all()
            return tuple({
                "event_id": row.event_id,
                "region_id": row.ownership_unit_id,
                "state_version": row.aggregate_version,
                "event_index": row.event_index,
                "event_type": row.event_type,
                "payload": _plain_json(row.payload),
                "occurred_at": row.occurred_at.isoformat(),
            } for row in rows)

    def list_world_events_after(
        self,
        world_id: str,
        cursors: Mapping[str, tuple[int, int]],
        *,
        limit: int = 512,
    ) -> tuple[dict[str, Any], ...]:
        """Read a bounded batch of events for many Region cursors in one query."""
        _required_id("world_id", world_id)
        if not isinstance(cursors, Mapping):
            raise TypeError("cursors must map Region IDs to (state_version, event_index)")
        if len(cursors) > 512:
            raise ValueError("at most 512 Region cursors may be read at once")
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 2048:
            raise ValueError("limit must be between 1 and 2048")
        conditions = []
        for region_id, cursor in cursors.items():
            _required_id("ownership_unit_id", region_id)
            if (
                not isinstance(cursor, tuple) or len(cursor) != 2
                or any(isinstance(value, bool) or not isinstance(value, int) for value in cursor)
                or cursor[0] < 0 or cursor[1] < -1
            ):
                raise ValueError("each Region cursor must be a nonnegative version/index tuple")
            conditions.append(and_(
                DomainEventRecordModel.ownership_unit_id == region_id,
                DomainEventRecordModel.aggregate_id == region_id,
                (
                    DomainEventRecordModel.aggregate_version > cursor[0]
                    if cursor[1] == -1
                    else or_(
                        DomainEventRecordModel.aggregate_version > cursor[0],
                        and_(
                            DomainEventRecordModel.aggregate_version == cursor[0],
                            DomainEventRecordModel.event_index > cursor[1],
                        ),
                    )
                ),
            ))
        if not conditions:
            return ()
        with gameplay_session() as session:
            rows = session.scalars(
                select(DomainEventRecordModel).where(
                    DomainEventRecordModel.world_id == world_id,
                    or_(*conditions),
                ).order_by(
                    DomainEventRecordModel.aggregate_version,
                    DomainEventRecordModel.event_index,
                    DomainEventRecordModel.ownership_unit_id,
                ).limit(limit)
            ).all()
            return tuple({
                "event_id": row.event_id,
                "region_id": row.ownership_unit_id,
                "state_version": row.aggregate_version,
                "event_index": row.event_index,
                "event_type": row.event_type,
                "payload": _plain_json(row.payload),
                "occurred_at": row.occurred_at.isoformat(),
            } for row in rows)

    def commit_command(
        self,
        command: CommandEnvelope,
        *,
        source_id: str,
        ownership_unit_id: str,
        capability: OwnerCommitCapability,
        coordinator_capability: ControlPlaneCommitCapability,
        expected_state_version: int,
        state_patch: Mapping[str, Any],
        result: Mapping[str, Any] | None = None,
        events: Sequence[AuthoritativeEvent] = (),
    ) -> AuthoritativeCommitResult:
        """Atomically commit one executing command under the current DB Owner fence.

        The command receipt must already exist in EXECUTING state. A completed
        matching receipt is returned as a replay without reapplying state/events.
        Fence installation and commits serialize on the same PostgreSQL row lock.
        """
        _required_id("source_id", source_id)
        _required_id("ownership_unit_id", ownership_unit_id)
        if command.world_id.strip() == "":
            raise ValueError("command.world_id is required")
        self._validate_coordinator_attestation(
            command.world_id, ownership_unit_id, capability, coordinator_capability
        )
        if (
            isinstance(expected_state_version, bool)
            or not isinstance(expected_state_version, int)
            or expected_state_version < 0
        ):
            raise ValueError("expected_state_version must be a nonnegative integer")
        if not isinstance(state_patch, Mapping):
            raise TypeError("state_patch must be a mapping")
        if result is not None and not isinstance(result, Mapping):
            raise TypeError("command result must be a mapping or None")

        patch = _plain_json(state_patch)
        result_value = None if result is None else _plain_json(result)
        event_values = tuple(events)
        if any(not isinstance(event, AuthoritativeEvent) for event in event_values):
            raise TypeError("events must contain AuthoritativeEvent values")
        event_payloads = tuple(_plain_json(event.payload) for event in event_values)
        fingerprint = command.fingerprint()

        event_rows = [
            {
                "event_id": _event_id(command.world_id, source_id, command.command_id, index),
                "event_index": index,
                "event_type": event.event_type,
                "payload": payload,
            }
            for index, (event, payload) in enumerate(zip(event_values, event_payloads))
        ]
        with gameplay_session() as session:
            committed_row = session.execute(
                text("""
                    SELECT public.gameplay_authoritative_commit_verified(
                        :world_id, :unit_id, :source_id, :command_id, :actor_id,
                        :command_type, :protocol_version, :payload_digest, :fingerprint,
                        :owner_id, :owner_epoch, :owner_proof, :coordinator_id,
                        :coordinator_epoch, :coordinator_proof, :grant_id, :revision,
                        :expected_state_version, CAST(:state_patch AS jsonb),
                        CAST(:result AS jsonb), CAST(:events AS jsonb),
                        :lease_expires_at, :attestation_key_id, :attestation_payload,
                        :attestation_signature
                    )
                """),
                {
                    "world_id": command.world_id,
                    "unit_id": ownership_unit_id,
                    "source_id": source_id,
                    "command_id": command.command_id,
                    "actor_id": command.actor_id,
                    "command_type": command.command_type,
                    "protocol_version": command.protocol_version,
                    "payload_digest": command.payload_digest,
                    "fingerprint": fingerprint,
                    "owner_id": capability.owner_id,
                    "owner_epoch": capability.ownership_epoch,
                    "owner_proof": capability.proof,
                    "coordinator_id": coordinator_capability.coordinator_id,
                    "coordinator_epoch": coordinator_capability.coordinator_epoch,
                    "coordinator_proof": coordinator_capability.proof,
                    "grant_id": coordinator_capability.grant_id,
                    "revision": coordinator_capability.control_plane_revision,
                    "expected_state_version": expected_state_version,
                    "state_patch": json.dumps(patch, separators=(",", ":")),
                    "result": None if result_value is None else json.dumps(result_value, separators=(",", ":")),
                    "events": json.dumps(event_rows, separators=(",", ":")),
                    "lease_expires_at": coordinator_capability.lease_expires_at,
                    **_attestation_db_parameters(coordinator_capability),
                },
            ).scalar_one()
        return AuthoritativeCommitResult(
            world_id=committed_row["world_id"],
            ownership_unit_id=committed_row["ownership_unit_id"],
            command_id=committed_row["command_id"],
            state_version=committed_row["state_version"],
            result=committed_row["result"],
            event_ids=tuple(committed_row["event_ids"]),
            replayed=committed_row.get("replayed", False),
        )

