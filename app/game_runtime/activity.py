"""Server-side activity policy signals, not a load balancer or world clock.

ROLE: publish explicit world activity mode changes to subscribed runtime components.
FLOW: validate requested mode -> create an ActivityChange -> notify listeners ->
the runtime forwards the mode request to hosted Region schedulers.
LEVELS: L1 persistent simulation independent of player presence -> L2 activity
policy -> L3 activity manager.
NEXT: Stage 3 — define synchronization and listener-failure isolation before
supporting concurrent callers.
TODO: LOW_ACTIVITY may reduce evaluation frequency only when systems preserve
elapsed logical time and due transitions. SUSPENDED is explicit lifecycle/admission
control, not an automatic no-player or overload optimization. This class does not
measure capacity, prioritize workload classes, or distribute work.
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
