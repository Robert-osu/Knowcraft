"""Versioned command/message contracts for the authoritative runtime.

ROLE: define immutable command data and stable identity primitives.
FLOW: trusted ingress resolves source_id -> validates CommandEnvelope -> derives
CommandIdentity -> routes the immutable envelope to the owning Region Scheduler.
TODO: implement receipt-backed deduplication and transactional command execution;
these require the Stage 2 transaction boundary and later durable repository.
LEVELS: L1 explicit message boundaries and safe retries -> L2 command protocol.
NEXT: Stage 2 — connect identity/fingerprint to scheduler receipts and transactions.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum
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


class CommandStatus(StrEnum):
    """Externally meaningful command lifecycle states."""

    RECEIVED = "received"
    QUEUED = "queued"
    EXECUTING = "executing"
    COMPLETED = "completed"
    REJECTED = "rejected"
    FAILED = "failed"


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
