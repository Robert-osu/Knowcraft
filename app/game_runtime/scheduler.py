"""Single authoritative simulation scheduler; the host owns its lifecycle."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import math
from threading import Event
import time
from typing import Any, Callable


@dataclass(frozen=True, slots=True)
class SimulationContext:
    world_id: str
    timestamp: float
    delta_seconds: float
    mode: str


@dataclass(frozen=True, slots=True)
class SimulationEvent:
    topic: str
    payload: Any


@dataclass(slots=True)
class _System:
    update: Callable[[SimulationContext], None]
    interval: float
    order: int
    next_due: float | None = None
    last_update: float | None = None


class ServerSimulationScheduler:
    """Call step from one host thread, or run with a host-owned stop signal.

    Events published during a tick are delivered at the start of the next
    tick. Handlers and systems run on the scheduler thread, in stable order.
    """

    MODES = frozenset({"ACTIVE", "LOW_ACTIVITY", "SUSPENDED"})

    def __init__(self, world_id: str, *, active_hz: float = 20.0, background_hz: float = 5.0) -> None:
        if not world_id:
            raise ValueError("world_id is required")
        if any(not math.isfinite(hz) or hz <= 0 for hz in (active_hz, background_hz)):
            raise ValueError("scheduler frequencies must be finite and positive")
        self.world_id = world_id
        self.active_hz = active_hz
        self.background_hz = background_hz
        self.mode = "ACTIVE"
        self._systems: dict[str, _System] = {}
        self._handlers: dict[str, list[Callable[[SimulationEvent], None]]] = {}
        self._events: deque[SimulationEvent] = deque()
        self._last_tick: float | None = None
        self._running = False
        self._stepping = False

    def register(self, system_id: str, update: Callable[[SimulationContext], None], *, hz: float | None = None, order: int = 0) -> None:
        if self._stepping:
            raise RuntimeError("cannot change systems during a tick")
        if not system_id or system_id in self._systems:
            raise ValueError(f"invalid or duplicate simulation system: {system_id}")
        if not callable(update):
            raise TypeError("system update must be callable")
        frequency = self.active_hz if hz is None else hz
        if not math.isfinite(frequency) or frequency <= 0:
            raise ValueError("system frequency must be finite and positive")
        self._systems[system_id] = _System(update, 1.0 / frequency, order)

    def unregister(self, system_id: str) -> bool:
        if self._stepping:
            raise RuntimeError("cannot change systems during a tick")
        return self._systems.pop(system_id, None) is not None

    def subscribe(self, topic: str, handler: Callable[[SimulationEvent], None]) -> Callable[[], None]:
        if not topic or not callable(handler):
            raise ValueError("event topic and handler are required")
        handlers = self._handlers.setdefault(topic, [])
        handlers.append(handler)
        def unsubscribe() -> None:
            if handler in handlers:
                handlers.remove(handler)
        return unsubscribe

    def publish(self, topic: str, payload: Any) -> None:
        if not topic:
            raise ValueError("event topic is required")
        self._events.append(SimulationEvent(topic, payload))

    def set_mode(self, mode: str) -> None:
        if mode not in self.MODES:
            raise ValueError(f"unknown server simulation mode: {mode}")
        if mode == self.mode:
            return
        self.mode = mode
        self._last_tick = None
        for system in self._systems.values():
            system.next_due = None
            system.last_update = None

    def step(self, timestamp: float | None = None) -> SimulationContext | None:
        if self._stepping:
            raise RuntimeError("simulation tick is already running")
        if self.mode == "SUSPENDED":
            return None
        now = time.monotonic() if timestamp is None else float(timestamp)
        if not math.isfinite(now) or (self._last_tick is not None and now < self._last_tick):
            raise ValueError("simulation timestamp must be finite and monotonic")
        delta = 0.0 if self._last_tick is None else now - self._last_tick
        self._last_tick = now
        context = SimulationContext(self.world_id, now, delta, self.mode)
        self._stepping = True
        try:
            # Freeze the batch: events produced by handlers or systems wait.
            for _ in range(len(self._events)):
                event = self._events.popleft()
                for handler in tuple(self._handlers.get(event.topic, ())):
                    handler(event)
            for system in sorted(self._systems.values(), key=lambda item: item.order):
                if system.next_due is not None and now < system.next_due:
                    continue
                elapsed = 0.0 if system.last_update is None else now - system.last_update
                system.update(SimulationContext(self.world_id, now, elapsed, self.mode))
                system.last_update = now
                # Preserve cadence without running an unbounded catch-up loop.
                if system.next_due is None:
                    system.next_due = now + system.interval
                else:
                    missed = math.floor((now - system.next_due) / system.interval) + 1
                    system.next_due += missed * system.interval
        finally:
            self._stepping = False
        return context

    def run(self, stop: Event) -> None:
        """Blocking host loop. Never started by client activity or construction."""
        if self._running:
            raise RuntimeError("scheduler is already running")
        self._running = True
        try:
            while not stop.is_set():
                started = time.monotonic()
                self.step(started)
                hz = self.active_hz if self.mode == "ACTIVE" else self.background_hz
                stop.wait(max(0.0, 1.0 / hz - (time.monotonic() - started)))
        finally:
            self._running = False

    def diagnostics(self) -> dict:
        return {
            "world_id": self.world_id,
            "mode": self.mode,
            "systems": [{"id": key, "hz": 1.0 / system.interval, "order": system.order}
                        for key, system in self._systems.items()],
            "active_hz": self.active_hz,
            "background_hz": self.background_hz,
            "scheduler_started": self._running,
            "pending_events": len(self._events),
        }
