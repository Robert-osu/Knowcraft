"""Server-side activity policy signals; not a load balancer or world clock.

L1 — The persistent world advances independently of player presence.
L2 — This manager publishes ACTIVE, LOW_ACTIVITY, and SUSPENDED policy changes.
L3 — The runtime forwards changes to each hosted Region Scheduler.
L4 — LOW_ACTIVITY may reduce evaluation frequency only when systems account for
elapsed Region logical time and due events. SUSPENDED is lifecycle/admission
control, not an automatic no-player or overload optimization.
L5 — Thread-safety and listener-failure isolation remain future work.

BOUNDARY: this class does not measure server capacity, prioritize workload
classes, choose fidelity for operations, or distribute work between servers.
See server-capacity-and-work-placement-design.md and
simulation-execution-fidelity-design.md.
"""

from __future__ import annotations
from dataclasses import dataclass
from typing import Callable


@dataclass(frozen=True, slots=True)
class ActivityChange:
    previous_mode: str
    mode: str
    reason: str


class ServerWorldActivityManager:
    MODES = frozenset({"ACTIVE", "LOW_ACTIVITY", "SUSPENDED"})

    def __init__(self, initial_mode: str = "ACTIVE") -> None:
        if initial_mode not in self.MODES:
            raise ValueError(f"unknown server activity mode: {initial_mode}")
        self._mode = initial_mode
        self._listeners: set[Callable[[ActivityChange], None]] = set()

    @property
    def mode(self) -> str:
        return self._mode

    # TODO: protect mode/listener mutation if callers may invoke this concurrently.
    def set_mode(self, mode: str, *, reason: str = "unspecified") -> bool:
        if mode not in self.MODES:
            raise ValueError(f"unknown server activity mode: {mode}")
        if mode == self._mode:
            return False
        change = ActivityChange(self._mode, mode, str(reason))
        self._mode = mode
        # TODO: isolate listener exceptions so one observer cannot block others.
        for listener in tuple(self._listeners):
            listener(change)
        return True

    def subscribe(self, listener: Callable[[ActivityChange], None]) -> Callable[[], None]:
        if not callable(listener):
            raise TypeError("listener must be callable")
        self._listeners.add(listener)
        return lambda: self._listeners.discard(listener)
