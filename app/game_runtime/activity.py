"""Server-side simulation activity policy, independent from client visibility.

ROLE: represent ACTIVE/LOW_ACTIVITY/SUSPENDED and notify the runtime host.
FLOW: host changes policy -> listeners request a scheduler mode change -> the
scheduler applies it at a tick boundary.
TODO: define thread-safety and listener-failure isolation before external use.
LEVELS: L1 continuous server-owned simulation → L2 activity policy and diagnostics. (see docs/architecture/server-runtime-implementation-roadmap.md).
NEXT: Stage 3 — define thread safety and isolate listener failures before concurrent use.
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
