"""Versioned command/message contracts and stable command identity primitives.

ROLE: validate detached immutable command data and define semantic command identity.
FLOW: trusted ingress assigns source_id -> CommandEnvelope validates and freezes its
JSON payload and computes a canonical digest -> CommandIdentity/fingerprint support
routing, conflict detection, and durable receipt-backed deduplication.
LEVELS: L1 = server ingress and command identity architecture; L2 = command/event protocol;
L3 = CommandEnvelope, DomainEvent, CommandIdentity, status vocabulary, and message contracts.
STATUS: PARTIAL — immutable command and versioned event envelopes, canonical command
identity, fingerprints, and status transitions are implemented; authenticated remote
ingress and durable consumer deployment remain outstanding.
NEXT: complete authenticated remote ingress and expose durable lifecycle status
retrieval through the PostgreSQL receipt boundary.
LIMITS: fingerprints do not authenticate callers. source_id must be assigned by
trusted server ingress; client-provided identity is not proof of identity. Exactly-once
effects require the authoritative PostgreSQL transaction and idempotent consumers.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import Enum
import hashlib
import json
import math
from types import MappingProxyType
from typing import Any

PROTOCOL_VERSION = 1
MESSAGE_COMMAND = "world.command"
MESSAGE_SNAPSHOT = "world.snapshot"
MESSAGE_EVENT = "world.event"
MESSAGE_ERROR = "world.error"


class CommandStatus(str, Enum):
    """Externally meaningful command lifecycle states."""

    RECEIVED = "received"
    QUEUED = "queued"
    EXECUTING = "executing"
    COMPLETED = "completed"
    REJECTED = "rejected"
    FAILED = "failed"


# Repositories must enforce these transitions atomically with compare-and-set.
# EXECUTING is deliberately non-terminal: after a crash its outcome is ambiguous
# and requires reconciliation; it must never be blindly replayed.
COMMAND_STATUS_TRANSITIONS = {
    CommandStatus.RECEIVED: frozenset({
        CommandStatus.QUEUED, CommandStatus.REJECTED,
    }),
    CommandStatus.QUEUED: frozenset({
        CommandStatus.EXECUTING, CommandStatus.REJECTED,
    }),
    CommandStatus.EXECUTING: frozenset({
        CommandStatus.COMPLETED, CommandStatus.FAILED,
    }),
    CommandStatus.COMPLETED: frozenset(),
    CommandStatus.REJECTED: frozenset(),
    CommandStatus.FAILED: frozenset(),
}


@dataclass(frozen=True, slots=True)
class DomainEvent:
    """Versioned domain fact carried by the Region event bus and durable Outbox."""
    event_type: str
    aggregate_id: str
    payload: Mapping[str, Any]
    schema_version: int = 1

    def __post_init__(self) -> None:
        if not isinstance(self.event_type, str) or not self.event_type.strip():
            raise ValueError("event_type is required")
        if len(self.event_type) > 160:
            raise ValueError("event_type exceeds 160 characters")
        if not isinstance(self.aggregate_id, str) or not self.aggregate_id.strip():
            raise ValueError("aggregate_id is required")
        if (
            isinstance(self.schema_version, bool)
            or not isinstance(self.schema_version, int)
            or self.schema_version < 1
        ):
            raise ValueError("schema_version must be a positive integer")
        if not isinstance(self.payload, Mapping):
            raise TypeError("event payload must be a mapping")
        normalized = _normalize_json(self.payload, path="event.payload")
        object.__setattr__(self, "payload", _freeze_json(normalized))

    def to_wire_payload(self) -> dict[str, Any]:
        return {
            "schema_version": self.schema_version,
            "aggregate_id": self.aggregate_id,
            "data": dict(self.payload),
        }

    @classmethod
    def from_wire_payload(
        cls, event_type: str, payload: Mapping[str, Any]
    ) -> "DomainEvent":
        if not isinstance(payload, Mapping):
            raise TypeError("domain event envelope must be a mapping")
        return cls(
            event_type=event_type,
            aggregate_id=payload.get("aggregate_id"),
            schema_version=payload.get("schema_version"),
            payload=payload.get("data"),
        )


@dataclass(frozen=True, slots=True)
class CommandIdentity:
    """Deduplication key; source_id is assigned by trusted server ingress."""

    world_id: str
    source_id: str
    command_id: str

    def __post_init__(self) -> None:
        for name, value in (
            ("world_id", self.world_id),
            ("source_id", self.source_id),
            ("command_id", self.command_id),
        ):
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"{name} is required")


def _normalize_json(value: Any, *, path: str = "payload", depth: int = 0) -> Any:
    """Validate and detach a JSON-compatible value for deterministic hashing."""
    if depth > 32:
        raise ValueError(f"{path} exceeds maximum nesting depth")
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(f"{path} contains a non-finite number")
        return value
    if isinstance(value, Mapping):
        normalized: dict[str, Any] = {}
        for key, item in value.items():
            if not isinstance(key, str):
                raise TypeError(f"{path} mapping keys must be strings")
            normalized[key] = _normalize_json(
                item, path=f"{path}.{key}", depth=depth + 1
            )
        return normalized
    if isinstance(value, (list, tuple)):
        return [
            _normalize_json(item, path=f"{path}[{index}]", depth=depth + 1)
            for index, item in enumerate(value)
        ]
    raise TypeError(
        f"{path} contains unsupported value type {type(value).__name__}; "
        "only JSON values are allowed"
    )


def _freeze_json(value: Any) -> Any:
    """Recursively freeze an already validated detached JSON value."""
    if isinstance(value, dict):
        return MappingProxyType({
            key: _freeze_json(item) for key, item in value.items()
        })
    if isinstance(value, list):
        return tuple(_freeze_json(item) for item in value)
    return value


@dataclass(frozen=True, slots=True)
class CommandEnvelope:
    world_id: str
    command_id: str
    actor_id: str
    command_type: str
    payload: Mapping[str, Any]
    protocol_version: int = PROTOCOL_VERSION
    payload_digest: str = field(init=False)

    def __post_init__(self) -> None:
        self.validate()
        normalized = _normalize_json(self.payload)
        canonical = json.dumps(
            normalized,
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
            allow_nan=False,
        ).encode("utf-8")
        object.__setattr__(self, "payload", _freeze_json(normalized))
        object.__setattr__(
            self, "payload_digest", hashlib.sha256(canonical).hexdigest()
        )

    def identity(self, source_id: str) -> CommandIdentity:
        """Build the deduplication key using trusted ingress metadata."""
        return CommandIdentity(self.world_id, source_id, self.command_id)

    def fingerprint(self) -> str:
        """Fingerprint all command semantics, excluding transport identity."""
        semantic_content = {
            "world_id": self.world_id,
            "actor_id": self.actor_id,
            "command_type": self.command_type,
            "protocol_version": self.protocol_version,
            "payload_digest": self.payload_digest,
        }
        canonical = json.dumps(
            semantic_content,
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
        ).encode("utf-8")
        return hashlib.sha256(canonical).hexdigest()

    def validate(self) -> None:
        for name, value in (
            ("world_id", self.world_id),
            ("command_id", self.command_id),
            ("actor_id", self.actor_id),
            ("command_type", self.command_type),
        ):
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"{name} is required")
        if isinstance(self.protocol_version, bool) or self.protocol_version != PROTOCOL_VERSION:
            raise ValueError("unsupported protocol version")
        if not isinstance(self.payload, Mapping):
            raise TypeError("command payload must be a mapping")
