"""Coordinator-issued, versioned Ed25519 attestations for Region ownership grants.

ROLE: define the signed cryptographic proof that a trusted Coordinator authorized
a specific Region ownership grant.
FLOW: Coordinator signs a versioned grant payload -> PostgreSQL verifies it with
pgsodium and a database-pinned public key -> the commit adapter checks the installed fence.
LEVELS: L1 = Coordinator/Owner trust architecture; L2 = grant attestation and proof
validation; L3 = Ed25519 payload, signing, and verification primitives.
STATUS: PARTIAL — Ed25519 signing and local verification primitives are implemented;
PostgreSQL performs authoritative verification through pgsodium. Authenticated
remote Coordinator exchange and independent grant authorization workflow remain open.
NEXT: implement authenticated Coordinator-to-Owner capability exchange and key
provisioning/rotation before allowing remote grants.
LIMITS: signing keys remain Coordinator-only and public keys are pinned out-of-band.
This module does not implement Raft, transport authentication, or network exchange.
"""
from __future__ import annotations

import base64
from dataclasses import dataclass
from datetime import datetime, timezone
import json
from typing import Mapping

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)


class CoordinatorAttestationRejected(RuntimeError):
    """A Coordinator attestation is malformed, untrusted, or invalid."""


def _required_text(name: str, value: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{name} is required")
    return value


def _positive_integer(name: str, value: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ValueError(f"{name} must be a positive integer")
    return value


def _expiry_text(value: datetime) -> str:
    if (
        not isinstance(value, datetime)
        or value.tzinfo is None
        or value.utcoffset() is None
    ):
        raise ValueError("lease_expires_at must be timezone-aware")
    return value.astimezone(timezone.utc).isoformat(timespec="microseconds").replace(
        "+00:00", "Z"
    )


def _b64url_encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _b64url_decode(value: str) -> bytes:
    if not isinstance(value, str) or not value:
        raise CoordinatorAttestationRejected("attestation signature is missing")
    try:
        padded = value + "=" * (-len(value) % 4)
        return base64.b64decode(
            padded.encode("ascii"), altchars=b"-_", validate=True
        )
    except (ValueError, UnicodeEncodeError) as exc:
        raise CoordinatorAttestationRejected(
            "attestation signature is not valid base64url"
        ) from exc


@dataclass(frozen=True, slots=True)
class CoordinatorAttestationPayload:
    world_id: str
    ownership_unit_id: str
    grant_id: str
    lease_id: str
    owner_server_id: str
    owner_epoch: int
    coordinator_server_id: str
    coordinator_epoch: int
    control_plane_revision: int
    lease_expires_at: datetime
    protocol_version: int = 1

    def __post_init__(self) -> None:
        for name in (
            "world_id", "ownership_unit_id", "grant_id", "lease_id",
            "owner_server_id", "coordinator_server_id",
        ):
            _required_text(name, getattr(self, name))
        for name in (
            "owner_epoch", "coordinator_epoch", "control_plane_revision",
        ):
            _positive_integer(name, getattr(self, name))
        if isinstance(self.protocol_version, bool) or self.protocol_version != 1:
            raise ValueError("unsupported Coordinator attestation protocol version")
        _expiry_text(self.lease_expires_at)

    def as_dict(self) -> dict[str, str | int]:
        return {
            "protocol_version": self.protocol_version,
            "world_id": self.world_id,
            "ownership_unit_id": self.ownership_unit_id,
            "grant_id": self.grant_id,
            "lease_id": self.lease_id,
            "owner_server_id": self.owner_server_id,
            "owner_epoch": self.owner_epoch,
            "coordinator_server_id": self.coordinator_server_id,
            "coordinator_epoch": self.coordinator_epoch,
            "control_plane_revision": self.control_plane_revision,
            "lease_expires_at": _expiry_text(self.lease_expires_at),
        }

    def canonical_bytes(self) -> bytes:
        return json.dumps(
            self.as_dict(),
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
        ).encode("utf-8")


@dataclass(frozen=True, slots=True)
class CoordinatorAttestation:
    """Signed grant payload; it deliberately carries no public key."""

    payload: CoordinatorAttestationPayload
    key_id: str
    signature: str

    def __post_init__(self) -> None:
        if not isinstance(self.payload, CoordinatorAttestationPayload):
            raise TypeError("payload must be CoordinatorAttestationPayload")
        _required_text("key_id", self.key_id)
        _required_text("signature", self.signature)

    def as_dict(self) -> dict[str, object]:
        return {
            "key_id": self.key_id,
            "payload": self.payload.as_dict(),
            "signature": self.signature,
        }

    def signature_bytes(self) -> bytes:
        """Return the detached Ed25519 signature as raw bytes for PostgreSQL."""
        return _b64url_decode(self.signature)


def sign_coordinator_attestation(
    payload: CoordinatorAttestationPayload,
    *,
    key_id: str,
    private_key: bytes,
) -> CoordinatorAttestation:
    """Sign a canonical grant payload using a raw 32-byte Ed25519 private key."""
    if not isinstance(payload, CoordinatorAttestationPayload):
        raise TypeError("payload must be CoordinatorAttestationPayload")
    _required_text("key_id", key_id)
    if not isinstance(private_key, bytes) or len(private_key) != 32:
        raise ValueError("Ed25519 private key must be exactly 32 raw bytes")
    try:
        signer = Ed25519PrivateKey.from_private_bytes(private_key)
        signature = signer.sign(payload.canonical_bytes())
    except (TypeError, ValueError) as exc:
        raise ValueError("invalid Ed25519 private key") from exc
    return CoordinatorAttestation(
        payload=payload,
        key_id=key_id,
        signature=_b64url_encode(signature),
    )


def verify_coordinator_attestation(
    attestation: CoordinatorAttestation,
    *,
    trusted_public_keys: Mapping[str, bytes],
) -> None:
    """Optional application-side preflight; PostgreSQL remains the commit authority."""
    if not isinstance(attestation, CoordinatorAttestation):
        raise TypeError("attestation must be CoordinatorAttestation")
    if not isinstance(trusted_public_keys, Mapping):
        raise TypeError("trusted_public_keys must be a mapping")
    public_key = trusted_public_keys.get(attestation.key_id)
    if not isinstance(public_key, bytes) or len(public_key) != 32:
        raise CoordinatorAttestationRejected(
            f"no trusted Ed25519 public key is configured for key_id {attestation.key_id!r}"
        )
    signature = _b64url_decode(attestation.signature)
    try:
        Ed25519PublicKey.from_public_bytes(public_key).verify(
            signature, attestation.payload.canonical_bytes()
        )
    except (InvalidSignature, ValueError, TypeError) as exc:
        raise CoordinatorAttestationRejected(
            "Coordinator attestation signature verification failed"
        ) from exc
