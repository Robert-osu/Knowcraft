"""Server-side simulation scheduler skeleton; no game systems are attached yet."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable
import time


@dataclass(frozen=True, slots=True)
class SimulationContext:
    world_id: str
    timestamp: float
    delta_seconds: float
    mode: str


class ServerSimulationScheduler:
    MODES = frozenset({"ACTIVE", "LOW_ACTIVITY", "SUSPENDED"})

    def __init__(self, world_id: str, *, active_hz: float = 20.0, background_hz: float = 5.0) -> None:
        if not world_id:
            raise ValueError("world_id is required")
        if active_hz <= 0 or background_hz <= 0:
            raise ValueError("scheduler frequencies must be positive")
        self.world_id = world_id
        self.active_hz = active_hz
        self.background_hz = background_hz
        self.mode = "ACTIVE"
        self._systems: dict[str, Callable[[SimulationContext], None]] = {}
        self._last_tick: float | None = None

    def register(self, system_id: str, update: Callable[[SimulationContext], None]) -> None:
        if not system_id or system_id in self._systems:
            raise ValueError(f"invalid or duplicate simulation system: {system_id}")
        if not callable(update):
            raise TypeError("system update must be callable")
        self._systems[system_id] = update

    def unregister(self, system_id: str) -> bool:
        return self._systems.pop(system_id, None) is not None

    def set_mode(self, mode: str) -> None:
        if mode not in self.MODES:
            raise ValueError(f"unknown server simulation mode: {mode}")
        self.mode = mode
        self._last_tick = None

    def step(self, timestamp: float | None = None) -> SimulationContext | None:
        if self.mode == "SUSPENDED":
            self._last_tick = None
            return None
        now = time.monotonic() if timestamp is None else float(timestamp)
        delta = 0.0 if self._last_tick is None else max(0.0, now - self._last_tick)
        self._last_tick = now
        context = SimulationContext(self.world_id, now, min(delta, 0.25), self.mode)
        for update in tuple(self._systems.values()):
            update(context)
        return context

    def diagnostics(self) -> dict:
        return {
            "world_id": self.world_id,
            "mode": self.mode,
            "systems": list(self._systems),
            "active_hz": self.active_hz,
            "background_hz": self.background_hz,
            "scheduler_started": False,
        }
