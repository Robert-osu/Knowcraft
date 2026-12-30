"""Lifecycle vocabulary and transition contract for one authoritative Region.

ROLE: describe legal lifecycle states, observable generation/epoch data, and
the API a future lifecycle coordinator must implement.
FLOW: CREATED -> ownership validation -> recovery -> initialization -> READY
-> RUNNING; shutdown/failure/fencing follow separate paths.
TODO: implement atomic compare-and-swap transitions, readiness gates, command
admission, per-Region supervision, drain, and real distributed fencing. This
module currently enforces none of those behaviors.
LEVELS: L1 independent Region lifecycle → L2 readiness, admission, drain, and failure transitions. (see docs/architecture/server-runtime-implementation-roadmap.md).
NEXT: Stage 4 — replace the host's local readiness marker with the full lifecycle coordinator, recovery, drain, and generation-aware transitions.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from enum import Enum
from typing import Protocol


class RegionLifecycleState(str, Enum):
    CREATED = "created"
    VALIDATING_OWNERSHIP = "validating_ownership"
    RECOVERING = "recovering"
    INITIALIZING = "initializing"
    READY = "ready"
    RUNNING = "running"
    DRAINING = "draining"
    CHECKPOINTING = "checkpointing"
    STOPPED = "stopped"
    FAILED = "failed"
    FENCED = "fenced"


# Specification only: a future lifecycle coordinator must enforce these
# transitions atomically for one Region generation.
REGION_LIFECYCLE_TRANSITIONS: dict[
    RegionLifecycleState, frozenset[RegionLifecycleState]
] = {
    RegionLifecycleState.CREATED: frozenset({
        RegionLifecycleState.VALIDATING_OWNERSHIP,
        RegionLifecycleState.STOPPED,
        RegionLifecycleState.FAILED,
    }),
    RegionLifecycleState.VALIDATING_OWNERSHIP: frozenset({
        RegionLifecycleState.RECOVERING,
        RegionLifecycleState.DRAINING,
        RegionLifecycleState.FAILED,
        RegionLifecycleState.FENCED,
    }),
    RegionLifecycleState.RECOVERING: frozenset({
        RegionLifecycleState.INITIALIZING,
        RegionLifecycleState.DRAINING,
        RegionLifecycleState.FAILED,
        RegionLifecycleState.FENCED,
    }),
    RegionLifecycleState.INITIALIZING: frozenset({
        RegionLifecycleState.READY,
        RegionLifecycleState.DRAINING,
        RegionLifecycleState.FAILED,
        RegionLifecycleState.FENCED,
    }),
    RegionLifecycleState.READY: frozenset({
        RegionLifecycleState.RUNNING,
        RegionLifecycleState.DRAINING,
        RegionLifecycleState.FAILED,
        RegionLifecycleState.FENCED,
    }),
    RegionLifecycleState.RUNNING: frozenset({
        RegionLifecycleState.DRAINING,
        RegionLifecycleState.FAILED,
        RegionLifecycleState.FENCED,
    }),
    RegionLifecycleState.DRAINING: frozenset({
        RegionLifecycleState.CHECKPOINTING,
        RegionLifecycleState.STOPPED,
        RegionLifecycleState.FAILED,
        RegionLifecycleState.FENCED,
    }),
    RegionLifecycleState.CHECKPOINTING: frozenset({
        RegionLifecycleState.STOPPED,
        RegionLifecycleState.FAILED,
        RegionLifecycleState.FENCED,
    }),
    RegionLifecycleState.FAILED: frozenset({RegionLifecycleState.STOPPED}),
    RegionLifecycleState.FENCED: frozenset({RegionLifecycleState.STOPPED}),
    RegionLifecycleState.STOPPED: frozenset(),
}


@dataclass(frozen=True, slots=True)
class RegionLifecycleSnapshot:
    world_id: str
    region_id: str
    generation: int
    state: RegionLifecycleState
    ownership_epoch: int
    coordinator_epoch: int
    changed_at: datetime | None = None
    failure_code: str | None = None
    failure_detail: str | None = None

    @property
    def accepts_commands(self) -> bool:
        """Only a running Region may admit authoritative gameplay commands."""
        return self.state is RegionLifecycleState.RUNNING


class RegionLifecycleController(Protocol):
    """Lifecycle coordination boundary; no implementation is selected yet."""

    def snapshot(self, world_id: str, region_id: str) -> RegionLifecycleSnapshot | None: ...

    def transition(
        self,
        world_id: str,
        region_id: str,
        *,
        expected_generation: int,
        expected_state: RegionLifecycleState,
        next_state: RegionLifecycleState,
        expected_ownership_epoch: int,
        expected_coordinator_epoch: int,
        reason: str | None = None,
    ) -> RegionLifecycleSnapshot: ...

    def mark_failed(
        self, world_id: str, region_id: str, *,
        expected_generation: int, code: str, detail: str,
    ) -> RegionLifecycleSnapshot: ...

    def mark_fenced(
        self, world_id: str, region_id: str, *,
        expected_generation: int, observed_ownership_epoch: int,
    ) -> RegionLifecycleSnapshot: ...
