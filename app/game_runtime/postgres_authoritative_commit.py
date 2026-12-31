"""Concrete PostgreSQL transaction boundary for authoritative Region commands.

ROLE: atomically commit authoritative Region state and its durable command outcome.
FLOW: lock the ownership-fence row -> validate Owner/Coordinator identity, epochs,
proof, and lease -> check expected Region state_version -> write new state, COMPLETED
receipt, domain events, and outbox rows in one transaction -> publish only after COMMIT.
LEVELS: L1 = authoritative single-writer commit architecture; L2 = transactional
gameplay persistence and fencing; L3 = PostgresAuthoritativeCommitter.
STATUS: IMPLEMENTED — command and autonomous Region commits share the PostgreSQL
fence, state-version, receipt, event, and outbox transaction boundary.
NEXT: preserve this as the only authoritative write path and evolve it with explicit
schema migrations and the remaining authenticated Coordinator workflow.
LIMITS: this is a gameplay-specific adapter, not a generic transaction manager.
PostgreSQL hashes presented Owner/Coordinator proofs and matches the installed grant
identity/revision and lease under the fence-row lock. Ed25519 attestation verification
still occurs in the application; restricted database procedures/roles remain open.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import hmac
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert

from .contracts import CommandEnvelope, CommandStatus
from .coordinator_capability import (
    CoordinatorAttestation,
    CoordinatorAttestationRejected,
    verify_coordinator_attestation,
)
from .gameplay_database import gameplay_session
from .gameplay_models import (
    CommandReceiptRecord,
    DomainEventRecordModel,
    OutboxRecord,
    OwnershipFenceRecord,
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
    adapter does not implement Raft or mint grants; it checks that the supplied
    Coordinator identity, epoch, and proof match the fence installed by that
    trusted Control Plane path.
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


def _proof_digest(proof: str) -> str:
    return hashlib.sha256(proof.encode("utf-8")).hexdigest()


def _event_id(
    world_id: str, source_id: str, command_id: str, index: int
) -> str:
    identity = f"{world_id}\0{source_id}\0{command_id}\0{index}".encode("utf-8")
    return hashlib.sha256(identity).hexdigest()


class PostgresAuthoritativeCommitter:
    """Commit Region state, receipt, domain events, and outbox as one PG transaction."""

    def __init__(
        self,
        *,
        trusted_coordinator_keys: Mapping[str, Mapping[str, bytes]] | None = None,
    ) -> None:
        # Trust is keyed by Coordinator server ID, then immutable deployment key ID.
        # Never accept public keys carried by an attestation or supplied by an Owner.
        self._trusted_coordinator_keys = {
            coordinator_id: dict(keys)
            for coordinator_id, keys in (trusted_coordinator_keys or {}).items()
        }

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
        trusted_keys = self._trusted_coordinator_keys.get(coordinator.coordinator_id)
        if not trusted_keys:
            raise OwnershipFenceRejected(
                f"no trusted signing keys configured for Coordinator {coordinator.coordinator_id!r}"
            )
        try:
            verify_coordinator_attestation(
                attestation, trusted_public_keys=trusted_keys
            )
        except CoordinatorAttestationRejected as exc:
            raise OwnershipFenceRejected(str(exc)) from exc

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
        previous epoch to previous+1 and persist the Control Plane transition ID.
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
        if capability.ownership_epoch != expected_previous_ownership_epoch + 1:
            raise OwnershipFenceRejected(
                "new Owner epoch must equal expected previous epoch plus one"
            )
        state = _plain_json({} if initial_state is None else initial_state)
        if not isinstance(state, dict):
            raise TypeError("initial Region state must be a JSON object")
        self._validate_coordinator_attestation(
            world_id, ownership_unit_id, capability, coordinator_capability
        )
        proof_hash = _proof_digest(capability.proof)

        with gameplay_session() as session:
            inserted = session.execute(
                pg_insert(OwnershipFenceRecord)
                .values(
                    world_id=world_id,
                    ownership_unit_id=ownership_unit_id,
                    owner_id=capability.owner_id,
                    ownership_epoch=capability.ownership_epoch,
                    owner_proof_hash=proof_hash,
                    ownership_transition_id=transition_id,
                    coordinator_id=coordinator_capability.coordinator_id,
                    coordinator_epoch=coordinator_capability.coordinator_epoch,
                    coordinator_proof_hash=_proof_digest(coordinator_capability.proof),
                    grant_id=coordinator_capability.grant_id,
                    control_plane_revision=coordinator_capability.control_plane_revision,
                )
                .on_conflict_do_nothing(
                    index_elements=[
                        OwnershipFenceRecord.world_id,
                        OwnershipFenceRecord.ownership_unit_id,
                    ]
                )
                .returning(OwnershipFenceRecord.world_id)
            ).scalar_one_or_none()
            is_new_fence = inserted is not None
            fence = session.scalar(
                select(OwnershipFenceRecord)
                .where(
                    OwnershipFenceRecord.world_id == world_id,
                    OwnershipFenceRecord.ownership_unit_id == ownership_unit_id,
                )
                .with_for_update()
            )
            if fence is None:
                raise RuntimeError("ownership fence insert completed without a readable row")
            previous_ownership_epoch = 0 if is_new_fence else fence.ownership_epoch
            previous_coordinator_epoch = fence.coordinator_epoch

            if is_new_fence:
                if expected_previous_ownership_epoch != 0 or capability.ownership_epoch != 1:
                    raise OwnershipFenceRejected(
                        "initial Owner installation must transition from epoch 0 to epoch 1"
                    )
                fence.ownership_transition_id = transition_id
            elif expected_previous_ownership_epoch == fence.ownership_epoch - 1:
                if capability.ownership_epoch != fence.ownership_epoch:
                    raise OwnershipFenceRejected(
                        "expected previous epoch does not match installed Owner epoch"
                    )
                if fence.ownership_transition_id is None:
                    fence.ownership_transition_id = transition_id
                elif fence.ownership_transition_id != transition_id:
                    raise OwnershipFenceRejected(
                        "transition ID does not match the installed Owner epoch"
                    )
            elif expected_previous_ownership_epoch == fence.ownership_epoch:
                if capability.ownership_epoch != fence.ownership_epoch + 1:
                    raise OwnershipFenceRejected(
                        "Owner handoff must advance ownership_epoch by exactly one"
                    )
                if fence.ownership_transition_id == transition_id:
                    raise OwnershipFenceRejected(
                        "a transition ID cannot be reused for a different Owner epoch"
                    )
                fence.owner_id = capability.owner_id
                fence.ownership_epoch = capability.ownership_epoch
                fence.owner_proof_hash = proof_hash
                fence.ownership_transition_id = transition_id
                fence.installed_at = datetime.now(timezone.utc)
            else:
                raise OwnershipFenceRejected(
                    "expected previous ownership epoch does not match PostgreSQL fence"
                )

            if not is_new_fence and capability.ownership_epoch == previous_ownership_epoch + 1:
                pass
            elif fence.owner_id != capability.owner_id:
                raise OwnershipFenceRejected(
                    "owner identity cannot change without an exact epoch transition"
                )
            elif fence.owner_proof_hash is None:
                fence.owner_proof_hash = proof_hash
            elif not hmac.compare_digest(fence.owner_proof_hash, proof_hash):
                raise OwnershipFenceRejected(
                    "Owner proof cannot rotate without advancing ownership_epoch"
                )

            coordinator_hash = _proof_digest(coordinator_capability.proof)
            if fence.coordinator_epoch is None:
                fence.coordinator_id = coordinator_capability.coordinator_id
                fence.coordinator_epoch = coordinator_capability.coordinator_epoch
                fence.coordinator_proof_hash = coordinator_hash
            elif coordinator_capability.coordinator_epoch < fence.coordinator_epoch:
                raise OwnershipFenceRejected("coordinator_epoch cannot move backwards")
            elif coordinator_capability.coordinator_epoch == fence.coordinator_epoch:
                if (
                    fence.coordinator_id != coordinator_capability.coordinator_id
                    or fence.coordinator_proof_hash is None
                    or not hmac.compare_digest(
                        fence.coordinator_proof_hash, coordinator_hash
                    )
                ):
                    raise OwnershipFenceRejected(
                        "Coordinator identity/proof cannot change without advancing "
                        "coordinator_epoch"
                    )
            else:
                fence.coordinator_id = coordinator_capability.coordinator_id
                fence.coordinator_epoch = coordinator_capability.coordinator_epoch
                fence.coordinator_proof_hash = coordinator_hash

            requested_grant_id = coordinator_capability.grant_id
            requested_revision = coordinator_capability.control_plane_revision
            if requested_grant_id is not None:
                if (
                    fence.control_plane_revision is not None
                    and requested_revision < fence.control_plane_revision
                ):
                    raise OwnershipFenceRejected(
                        "Control Plane revision cannot move backwards"
                    )
                if (
                    fence.grant_id is not None
                    and coordinator_capability.coordinator_epoch == previous_coordinator_epoch
                    and fence.grant_id != requested_grant_id
                ):
                    raise OwnershipFenceRejected(
                        "Control Plane grant identity cannot change within one Coordinator epoch"
                    )
                fence.grant_id = requested_grant_id
                fence.control_plane_revision = requested_revision
            elif fence.grant_id is not None or fence.control_plane_revision is not None:
                raise OwnershipFenceRejected(
                    "installed consensus grant metadata cannot be downgraded"
                )

            requested_expiry = coordinator_capability.lease_expires_at
            if requested_expiry is not None:
                if (
                    fence.lease_expires_at is not None
                    and requested_expiry < fence.lease_expires_at
                    and capability.ownership_epoch == previous_ownership_epoch
                    and coordinator_capability.coordinator_epoch == previous_coordinator_epoch
                ):
                    raise OwnershipFenceRejected(
                        "ownership lease expiry cannot move backwards within one grant epoch"
                    )
                database_now = session.scalar(select(func.clock_timestamp()))
                if database_now is None or requested_expiry <= database_now:
                    raise OwnershipFenceRejected(
                        "consensus ownership grant is already expired according to PostgreSQL"
                    )
                fence.lease_expires_at = requested_expiry

            session.execute(
                pg_insert(RegionStateRecord)
                .values(
                    world_id=world_id,
                    ownership_unit_id=ownership_unit_id,
                    state_version=0,
                    state=state,
                )
                .on_conflict_do_nothing(
                    index_elements=[
                        RegionStateRecord.world_id,
                        RegionStateRecord.ownership_unit_id,
                    ]
                )
            )
            state_row = session.scalar(
                select(RegionStateRecord).where(
                    RegionStateRecord.world_id == world_id,
                    RegionStateRecord.ownership_unit_id == ownership_unit_id,
                )
            )
            if state_row is None:
                raise RuntimeError("Region state initialization produced no row")
            snapshot = RegionStateSnapshot(
                world_id=world_id,
                ownership_unit_id=ownership_unit_id,
                state_version=state_row.state_version,
                state=_plain_json(state_row.state),
            )
        return snapshot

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
        with gameplay_session() as session:
            fence = session.scalar(
                select(OwnershipFenceRecord)
                .where(
                    OwnershipFenceRecord.world_id == world_id,
                    OwnershipFenceRecord.ownership_unit_id == ownership_unit_id,
                    OwnershipFenceRecord.owner_id == capability.owner_id,
                    OwnershipFenceRecord.ownership_epoch == capability.ownership_epoch,
                    func.encode(func.digest(func.convert_to(capability.proof, "UTF8"), "sha256"), "hex")
                    == OwnershipFenceRecord.owner_proof_hash,
                    OwnershipFenceRecord.coordinator_id
                    == coordinator_capability.coordinator_id,
                    OwnershipFenceRecord.coordinator_epoch
                    == coordinator_capability.coordinator_epoch,
                    func.encode(func.digest(func.convert_to(coordinator_capability.proof, "UTF8"), "sha256"), "hex")
                    == OwnershipFenceRecord.coordinator_proof_hash,
                    OwnershipFenceRecord.grant_id == coordinator_capability.grant_id,
                    OwnershipFenceRecord.control_plane_revision
                    == coordinator_capability.control_plane_revision,
                )
                .with_for_update()
            )
            if fence is None:
                return False
            fence.lease_expires_at = func.clock_timestamp()
            session.flush()
            return True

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
        now = datetime.now(timezone.utc)
        receipt_key = (command.world_id, source_id, command.command_id)

        with gameplay_session() as session:
            # This is the serialization point shared with install_fence(). An old
            # Owner cannot pass a preflight check and then commit after handoff.
            # Credential comparisons are part of the SQL predicate itself. The
            # matching row is then locked until COMMIT, serializing this write with
            # every fence installation/ownership handoff for the Region.
            fence = session.scalar(
                select(OwnershipFenceRecord)
                .where(
                    OwnershipFenceRecord.world_id == command.world_id,
                    OwnershipFenceRecord.ownership_unit_id == ownership_unit_id,
                    OwnershipFenceRecord.owner_id == capability.owner_id,
                    OwnershipFenceRecord.ownership_epoch == capability.ownership_epoch,
                    func.encode(func.digest(func.convert_to(capability.proof, "UTF8"), "sha256"), "hex")
                    == OwnershipFenceRecord.owner_proof_hash,
                    OwnershipFenceRecord.coordinator_id
                    == coordinator_capability.coordinator_id,
                    OwnershipFenceRecord.coordinator_epoch
                    == coordinator_capability.coordinator_epoch,
                    func.encode(func.digest(func.convert_to(coordinator_capability.proof, "UTF8"), "sha256"), "hex")
                    == OwnershipFenceRecord.coordinator_proof_hash,
                    OwnershipFenceRecord.grant_id == coordinator_capability.grant_id,
                    OwnershipFenceRecord.control_plane_revision
                    == coordinator_capability.control_plane_revision,
                )
                .with_for_update()
            )
            if fence is None:
                raise OwnershipFenceRejected(
                    "Owner or Coordinator identity, proof, or epoch does not match "
                    "the PostgreSQL fence"
                )
            # Check expiry only after acquiring the fence row lock. PostgreSQL
            # now() is transaction-start time and can be stale after lock waits;
            # clock_timestamp() observes the actual DB clock at this point.
            database_now = session.scalar(select(func.clock_timestamp()))
            if (
                fence.lease_expires_at is not None
                and (database_now is None or fence.lease_expires_at <= database_now)
            ):
                raise OwnershipFenceRejected("PostgreSQL ownership lease has expired")

            receipt = session.scalar(
                select(CommandReceiptRecord)
                .where(
                    CommandReceiptRecord.world_id == receipt_key[0],
                    CommandReceiptRecord.source_id == receipt_key[1],
                    CommandReceiptRecord.command_id == receipt_key[2],
                )
                .with_for_update()
            )
            if receipt is None:
                raise CommandReceiptConflict(
                    "command must have a durable receipt before authoritative execution"
                )
            if (
                receipt.ownership_unit_id != ownership_unit_id
                or receipt.actor_id != command.actor_id
                or receipt.command_type != command.command_type
                or receipt.payload_version != command.protocol_version
                or receipt.payload_digest != command.payload_digest
                or receipt.semantic_fingerprint != fingerprint
            ):
                raise CommandReceiptConflict(
                    "command identity was reused with different command semantics"
                )
            if receipt.status == CommandStatus.COMPLETED.value:
                committed_version = receipt.committed_state_version
                if committed_version is None:
                    # Compatibility for receipts completed before this column existed.
                    current_state = session.get(
                        RegionStateRecord, (command.world_id, ownership_unit_id)
                    )
                    committed_version = (
                        expected_state_version
                        if current_state is None else current_state.state_version
                    )
                return AuthoritativeCommitResult(
                    world_id=command.world_id,
                    ownership_unit_id=ownership_unit_id,
                    command_id=command.command_id,
                    state_version=committed_version,
                    result=_plain_json(receipt.result) if receipt.result is not None else None,
                    event_ids=(),
                    replayed=True,
                )
            if receipt.status != CommandStatus.EXECUTING.value:
                raise CommandReceiptConflict(
                    f"receipt must be EXECUTING, found {receipt.status}"
                )

            # Check the version only after the completed-receipt replay path. A
            # legitimate retry may arrive after later commands advanced the Region.
            state_row = session.scalar(
                select(RegionStateRecord)
                .where(
                    RegionStateRecord.world_id == command.world_id,
                    RegionStateRecord.ownership_unit_id == ownership_unit_id,
                )
                .with_for_update()
            )
            if state_row is None:
                raise KeyError("Region state is not initialized")
            if state_row.state_version != expected_state_version:
                raise RegionStateConflict(
                    f"expected Region state_version {expected_state_version}, "
                    f"found {state_row.state_version}"
                )

            next_version = state_row.state_version + 1
            next_state = dict(state_row.state)
            next_state.update(patch)
            updated_version = session.execute(
                update(RegionStateRecord)
                .where(
                    RegionStateRecord.world_id == command.world_id,
                    RegionStateRecord.ownership_unit_id == ownership_unit_id,
                    RegionStateRecord.state_version == expected_state_version,
                )
                .values(
                    state=next_state,
                    state_version=next_version,
                    updated_at=now,
                )
                .returning(RegionStateRecord.state_version)
            ).scalar_one_or_none()
            if updated_version is None:
                raise RegionStateConflict(
                    "Region state_version changed before the conditional update"
                )
            next_version = updated_version

            receipt.status = CommandStatus.COMPLETED.value
            receipt.result = result_value
            receipt.error_code = None
            receipt.completed_at = now
            receipt.committed_state_version = next_version

            event_ids: list[str] = []
            for index, (event, payload) in enumerate(zip(event_values, event_payloads)):
                event_id = _event_id(
                    command.world_id, source_id, command.command_id, index
                )
                event_ids.append(event_id)
                session.add(
                    DomainEventRecordModel(
                        event_id=event_id,
                        world_id=command.world_id,
                        ownership_unit_id=ownership_unit_id,
                        aggregate_id=ownership_unit_id,
                        aggregate_version=next_version,
                        event_index=index,
                        event_type=event.event_type,
                        payload=payload,
                        occurred_at=now,
                    )
                )
                session.add(OutboxRecord(event_id=event_id, available_at=now))

            session.flush()
            committed = AuthoritativeCommitResult(
                world_id=command.world_id,
                ownership_unit_id=ownership_unit_id,
                command_id=command.command_id,
                state_version=next_version,
                result=result_value,
                event_ids=tuple(event_ids),
            )
        # gameplay_session exits (and PostgreSQL COMMIT succeeds) before success
        # is returned to the Scheduler. A commit error propagates to the caller.
        return committed
