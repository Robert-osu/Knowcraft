"""Control Plane Region ownership lifecycle and PostgreSQL fencing handoff.

ROLE: coordinate acquisition, installation, renewal, and revocation of Region grants.
FLOW: obtain grant from a linearizable Control Plane -> verify Coordinator attestation
-> install monotonically increasing epochs/proofs in PostgreSQL -> permit Region
activation only after the DB fence is installed -> revoke exact fence before release.
LEVELS: L1 = single-writer Region authority architecture; L2 = ownership lifecycle
and DB fencing handoff; L3 = RegionOwnershipController, grant, and protocol interfaces.
STATUS: PARTIAL — ownership lifecycle and PostgreSQL fence handoff are implemented;
a durable PostgreSQL Local Control Plane provider and etcd adapter implement grant
issuance. Distributed consensus membership and authenticated remote Coordinator
grant issuance remain gated.
NEXT: complete independent Coordinator authorization, authenticated exchange, and
operational key provisioning before enabling remote Coordinator grants.
LIMITS: this module does not implement Raft. A trusted linearizable Control Plane
client supplies grants. PostgreSQL independently checks lease expiry and fencing
credentials inside every authoritative commit.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from enum import Enum
from threading import RLock
from typing import Protocol

from .postgres_authoritative_commit import (
    ControlPlaneCommitCapability,
    OwnerCommitCapability,
    PostgresAuthoritativeCommitter,
    RegionStateSnapshot,
)


class OwnershipState(str, Enum):
    IDLE = "IDLE"
    ACQUIRING = "ACQUIRING"
    FENCING = "FENCING"
    ACTIVE = "ACTIVE"
    RENEWING = "RENEWING"
    RELEASING = "RELEASING"
    RELEASED = "RELEASED"
    LOST = "LOST"
    FAILED = "FAILED"


@dataclass(frozen=True, slots=True)
class RegionOwnershipGrant:
    """One linearizable Control Plane grant for a specific Region incarnation."""

    world_id: str
    ownership_unit_id: str
    owner_server_id: str
    grant_id: str
    lease_id: str
    control_plane_revision: int
    owner: OwnerCommitCapability
    coordinator: ControlPlaneCommitCapability
    lease_expires_at: datetime
    ownership_transition_id: str
    expected_previous_ownership_epoch: int | None = None

    def __post_init__(self) -> None:
        for name, value in (
            ("world_id", self.world_id),
            ("ownership_unit_id", self.ownership_unit_id),
            ("owner_server_id", self.owner_server_id),
            ("grant_id", self.grant_id),
            ("lease_id", self.lease_id),
            ("ownership_transition_id", self.ownership_transition_id),
        ):
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"{name} is required")
        if (
            isinstance(self.control_plane_revision, bool)
            or not isinstance(self.control_plane_revision, int)
            or self.control_plane_revision < 1
        ):
            raise ValueError("control_plane_revision must be positive")
        if not isinstance(self.owner, OwnerCommitCapability):
            raise TypeError("owner must be OwnerCommitCapability")
        if not isinstance(self.coordinator, ControlPlaneCommitCapability):
            raise TypeError("coordinator must be ControlPlaneCommitCapability")
        if self.owner.owner_id != self.owner_server_id:
            raise ValueError("grant owner identity does not match owner capability")
        if self.coordinator.grant_id not in (None, self.grant_id):
            raise ValueError("Coordinator capability refers to a different grant")
        if self.coordinator.control_plane_revision not in (
            None, self.control_plane_revision
        ):
            raise ValueError("Coordinator capability has a different Control Plane revision")
        if self.coordinator.lease_expires_at not in (None, self.lease_expires_at):
            raise ValueError("Coordinator capability has a different lease expiry")
        if (
            not isinstance(self.lease_expires_at, datetime)
            or self.lease_expires_at.tzinfo is None
            or self.lease_expires_at.utcoffset() is None
        ):
            raise ValueError("lease_expires_at must be timezone-aware")
        if self.coordinator.lease_expires_at is None:
            raise ValueError("Control Plane grant must bind lease expiry into Coordinator capability")
        if self.expected_previous_ownership_epoch is not None and (
            isinstance(self.expected_previous_ownership_epoch, bool)
            or not isinstance(self.expected_previous_ownership_epoch, int)
            or self.expected_previous_ownership_epoch < 0
            or self.expected_previous_ownership_epoch >= self.owner.ownership_epoch
        ):
            raise ValueError("expected_previous_ownership_epoch must be nonnegative and below owner epoch")


class ConsensusControlPlaneClient(Protocol):
    """Adapter contract for a trusted Control Plane grant issuer (local or distributed).

    Implementations must persist ownership_epoch/coordinator_epoch monotonically
    and return a grant only after its durable issuance decision is committed. Every network
    call must have a bounded deadline shorter than the remaining lease. Network
    errors are not proof of revocation; callers fail closed when renewal cannot
    complete before the lease deadline.
    """

    def acquire_region(
        self, world_id: str, ownership_unit_id: str, *, owner_server_id: str,
        coordinator_server_id: str | None = None,
    ) -> RegionOwnershipGrant: ...

    def renew_region(self, grant: RegionOwnershipGrant) -> RegionOwnershipGrant: ...

    def release_region(self, grant: RegionOwnershipGrant) -> None:
        """Compare-and-release this exact grant_id/revision; never release a successor."""
        ...


class RegionOwnershipController:
    """Acquire -> install DB fence -> activate; renew or fail closed; release."""

    def __init__(
        self,
        client: ConsensusControlPlaneClient,
        committer: PostgresAuthoritativeCommitter,
        *,
        world_id: str,
        ownership_unit_id: str,
        owner_server_id: str,
        coordinator_server_id: str | None = None,
    ) -> None:
        self._client = client
        self._committer = committer
        self.world_id = world_id
        self.ownership_unit_id = ownership_unit_id
        self.owner_server_id = owner_server_id
        if coordinator_server_id is not None and (
            not isinstance(coordinator_server_id, str) or not coordinator_server_id.strip()
        ):
            raise ValueError("coordinator_server_id must be a non-empty string when provided")
        self.coordinator_server_id = coordinator_server_id or owner_server_id
        self._state = OwnershipState.IDLE
        self._grant: RegionOwnershipGrant | None = None
        self._snapshot: RegionStateSnapshot | None = None
        self._lock = RLock()

    @property
    def state(self) -> OwnershipState:
        with self._lock:
            return self._state

    @property
    def grant(self) -> RegionOwnershipGrant | None:
        with self._lock:
            return self._grant

    @property
    def snapshot(self) -> RegionStateSnapshot | None:
        with self._lock:
            return self._snapshot

    def _validate_scope(self, grant: RegionOwnershipGrant) -> None:
        if not isinstance(grant, RegionOwnershipGrant):
            raise TypeError("Control Plane must return RegionOwnershipGrant")
        if (
            grant.world_id != self.world_id
            or grant.ownership_unit_id != self.ownership_unit_id
            or grant.owner_server_id != self.owner_server_id
            or grant.coordinator.coordinator_id != self.coordinator_server_id
        ):
            raise RuntimeError("Control Plane grant scope does not match this Region host")
        if grant.lease_expires_at <= datetime.now(timezone.utc):
            raise RuntimeError("Control Plane returned an expired ownership grant")

    def acquire_and_fence(
        self, *, initial_state: dict | None = None
    ) -> RegionStateSnapshot:
        with self._lock:
            if self._state not in (OwnershipState.IDLE, OwnershipState.RELEASED):
                raise RuntimeError(f"cannot acquire Region while state is {self._state.value}")
            self._state = OwnershipState.ACQUIRING
        try:
            grant = self._client.acquire_region(
                self.world_id, self.ownership_unit_id,
                owner_server_id=self.owner_server_id,
                coordinator_server_id=self.coordinator_server_id,
            )
            if isinstance(grant, RegionOwnershipGrant):
                with self._lock:
                    self._grant = grant
                    self._state = OwnershipState.FENCING
            self._validate_scope(grant)
            snapshot = self._committer.install_fence(
                self.world_id,
                self.ownership_unit_id,
                grant.owner,
                grant.coordinator,
                expected_previous_ownership_epoch=(
                    grant.expected_previous_ownership_epoch
                    if grant.expected_previous_ownership_epoch is not None
                    else grant.owner.ownership_epoch - 1
                ),
                transition_id=grant.ownership_transition_id,
                initial_state=initial_state,
            )
            # This is the only activation point: consensus grant exists AND the
            # PostgreSQL fence for that exact grant has committed.
            with self._lock:
                self._grant = grant
                self._snapshot = snapshot
                self._state = OwnershipState.ACTIVE
            return snapshot
        except Exception:
            with self._lock:
                has_grant = self._grant is not None
            if has_grant:
                try:
                    self.release()
                except Exception:
                    # The Region remains non-active. A DB fence that could not
                    # be revoked is still bounded by its persisted lease expiry.
                    pass
            with self._lock:
                if self._state not in (OwnershipState.RELEASED, OwnershipState.LOST):
                    self._state = OwnershipState.FAILED
            raise

    def renew(self) -> RegionOwnershipGrant:
        with self._lock:
            if self._state != OwnershipState.ACTIVE or self._grant is None:
                raise RuntimeError("only an ACTIVE Region ownership can be renewed")
            previous = self._grant
            self._state = OwnershipState.RENEWING
        try:
            renewed = self._client.renew_region(previous)
            if previous.lease_expires_at <= datetime.now(timezone.utc):
                raise RuntimeError("renewal response arrived after the previous lease expired")
            self._validate_scope(renewed)
            if (
                renewed.grant_id != previous.grant_id
                or renewed.ownership_transition_id != previous.ownership_transition_id
                or renewed.owner != previous.owner
                or renewed.coordinator.coordinator_id != previous.coordinator.coordinator_id
                or renewed.coordinator.coordinator_epoch != previous.coordinator.coordinator_epoch
                or renewed.coordinator.proof != previous.coordinator.proof
                or renewed.control_plane_revision < previous.control_plane_revision
                or renewed.lease_expires_at <= previous.lease_expires_at
            ):
                raise RuntimeError(
                    "lease renewal changed authority identity/epoch or did not advance expiry"
                )
            self._committer.install_fence(
                self.world_id, self.ownership_unit_id,
                renewed.owner, renewed.coordinator,
                expected_previous_ownership_epoch=(
                    renewed.expected_previous_ownership_epoch
                    if renewed.expected_previous_ownership_epoch is not None
                    else renewed.owner.ownership_epoch - 1
                ),
                transition_id=renewed.ownership_transition_id,
            )
            with self._lock:
                self._grant = renewed
                self._state = OwnershipState.ACTIVE
            return renewed
        except Exception:
            with self._lock:
                self._state = OwnershipState.LOST
            raise

    def assert_commit_allowed(self) -> None:
        with self._lock:
            grant = self._grant
            state = self._state
        if state != OwnershipState.ACTIVE or grant is None:
            raise RuntimeError(f"Region ownership is not ACTIVE: {state.value}")
        if grant.lease_expires_at <= datetime.now(timezone.utc):
            with self._lock:
                self._state = OwnershipState.LOST
            raise RuntimeError("Region ownership lease expired; execution must stop")

    def release(self) -> None:
        with self._lock:
            if self._state in (OwnershipState.IDLE, OwnershipState.RELEASED):
                self._state = OwnershipState.RELEASED
                return
            if self._grant is None:
                self._state = OwnershipState.LOST
                return
            grant = self._grant
            self._state = OwnershipState.RELEASING
        try:
            # Revoke the DB capability first. Only then may the consensus service
            # make this ownership slot available to another server.
            revoked = self._committer.revoke_fence(
                self.world_id, self.ownership_unit_id,
                grant.owner, grant.coordinator,
            )
            if not revoked:
                raise RuntimeError(
                    "PostgreSQL did not revoke this exact ownership fence; "
                    "the consensus grant must remain unavailable until lease expiry"
                )
            self._client.release_region(grant)
        except Exception:
            with self._lock:
                self._state = OwnershipState.LOST
            raise
        with self._lock:
            self._grant = None
            self._snapshot = None
            self._state = OwnershipState.RELEASED
