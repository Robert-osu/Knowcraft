"""Versioned command/message envelope shared conceptually with the client.

ROLE: define the protocol-level identity and shape of an incoming command.
FLOW: gateway validates/authenticates sender -> creates envelope -> runtime
routes it to the owning Region Scheduler.
TODO: freeze/copy nested payload data; add trusted-source metadata, size limits,
capability checks, and an explicit protocol evolution policy.
LEVELS: L1 explicit message boundaries → L2 command protocol and ingress. (see docs/architecture/server-runtime-implementation-roadmap.md).
NEXT: Stage 2 — define deep immutability, trusted source metadata, payload limits, and protocol evolution.
"""

from dataclasses import dataclass
from typing import Any

PROTOCOL_VERSION = 1
MESSAGE_COMMAND = "world.command"
MESSAGE_SNAPSHOT = "world.snapshot"
MESSAGE_EVENT = "world.event"
MESSAGE_ERROR = "world.error"


@dataclass(frozen=True, slots=True)
class CommandEnvelope:
    world_id: str
    command_id: str
    actor_id: str
    command_type: str
    # TODO: frozen=True is shallow; copy/freeze nested payloads at ingress.
    payload: dict[str, Any]
    protocol_version: int = PROTOCOL_VERSION

    def validate(self) -> None:
        if not self.world_id or not self.world_id.strip():
            raise ValueError("world_id is required")
        if not self.command_id or not self.command_id.strip():
            raise ValueError("command_id is required for idempotency")
        if not self.actor_id or not self.actor_id.strip():
            raise ValueError("actor_id is required")
        if not self.command_type or not self.command_type.strip():
            raise ValueError("command_type is required")
        if self.protocol_version != PROTOCOL_VERSION:
            raise ValueError("unsupported protocol version")
