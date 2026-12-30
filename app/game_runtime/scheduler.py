"""Single authoritative simulation scheduler; the host owns its lifecycle."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import math
from queue import Empty, Full, Queue
from threading import Event
import time
from typing import Any, Callable

from .contracts import CommandEnvelope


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


@dataclass(frozen=True, slots=True)
class CommandResult:
    command_id: str
    status: str
    error: str | None = None


@dataclass(slots=True)
class _System:
    update: Callable[[SimulationContext], None]
    interval: float
    order: int
    next_due: float | None = None
    last_update: float | None = None


class ServerSimulationScheduler:
    """Owns the only execution thread allowed to commit world mutations.

    External producers may submit validated command envelopes to the
    thread-safe ingress queue. Registered command handlers execute only
    during the scheduler's command phase.
    """

    MODES = frozenset({"ACTIVE", "LOW_ACTIVITY", "SUSPENDED"})

    def __init__(
        self,
        world_id: str,
        *,
        active_hz: float = 20.0,
        background_hz: float = 5.0,
        command_queue_limit: int = 10000,
        max_commands_per_tick: int = 256,
    ) -> None:
        if not world_id:
            raise ValueError("world_id is required")
        if any(not math.isfinite(hz) or hz <= 0 for hz in (active_hz, background_hz)):
            raise ValueError("scheduler frequencies must be finite and positive")
        if command_queue_limit <= 0 or max_commands_per_tick <= 0:
            raise ValueError("command queue limits must be positive")
        self.world_id = world_id
        self.active_hz = active_hz
        self.background_hz = background_hz
        self.max_commands_per_tick = max_commands_per_tick
        self.mode = "ACTIVE"
        self._systems: dict[str, _System] = {}
        self._handlers: dict[str, list[Callable[[SimulationEvent], None]]] = {}
        self._events: deque[SimulationEvent] = deque()
        self._command_handlers: dict[str, Callable[[CommandEnvelope, SimulationContext], None]] = {}
        self._commands: Queue[CommandEnvelope] = Queue(maxsize=command_queue_limit)
        self._command_results: deque[CommandResult] = deque(maxlen=200)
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

    def register_command_handler(
        self,
        command_type: str,
        handler: Callable[[CommandEnvelope, SimulationContext], None],
    ) -> None:
        if self._stepping:
            raise RuntimeError("cannot change command handlers during a tick")
        if not command_type or not callable(handler):
            raise ValueError("command type and handler are required")
        if command_type in self._command_handlers:
            raise ValueError(f"duplicate command handler: {command_type}")
        self._command_handlers[command_type] = handler

    def unregister_command_handler(self, command_type: str) -> bool:
        if self._stepping:
            raise RuntimeError("cannot change command handlers during a tick")
        return self._command_handlers.pop(command_type, None) is not None

    def submit_command(self, command: CommandEnvelope) -> bool:
        """Thread-safe ingress. False means the bounded queue is full."""
        if not isinstance(command, CommandEnvelope):
            raise TypeError("command must be a CommandEnvelope")
        command.validate()
        if command.world_id != self.world_id:
            raise ValueError("command belongs to a different world")
        try:
            self._commands.put_nowait(command)
            return True
        except Full:
            return False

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

    def _process_commands(self, context: SimulationContext) -> None:
        for _ in range(self.max_commands_per_tick):
            try:
                command = self._commands.get_nowait()
            except Empty:
                break
            handler = self._command_handlers.get(command.command_type)
            if handler is None:
                self._command_results.append(
                    CommandResult(command.command_id, "rejected", "unknown command type")
                )
                continue
            try:
                handler(command, context)
            except Exception as exc:
                self._command_results.append(
                    CommandResult(command.command_id, "failed", f"{type(exc).__name__}: {exc}")
                )
            else:
                self._command_results.append(CommandResult(command.command_id, "processed"))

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
            # Events already queued at tick start are delivered before commands.
            event_count = len(self._events)
            for _ in range(event_count):
                event = self._events.popleft()
                for handler in tuple(self._handlers.get(event.topic, ())):
                    handler(event)
            # Commands are committed only here, on the simulation thread.
            self._process_commands(context)
            for system in sorted(self._systems.values(), key=lambda item: item.order):
                if system.next_due is not None and now < system.next_due:
                    continue
                elapsed = 0.0 if system.last_update is None else now - system.last_update
                system.update(SimulationContext(self.world_id, now, elapsed, self.mode))
                system.last_update = now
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
            "systems": [
                {"id": key, "hz": 1.0 / system.interval, "order": system.order}
                for key, system in self._systems.items()
            ],
            "active_hz": self.active_hz,
            "background_hz": self.background_hz,
            "scheduler_started": self._running,
            "pending_events": len(self._events),
            "pending_commands": self._commands.qsize(),
            "command_results": [
                {"command_id": item.command_id, "status": item.status, "error": item.error}
                for item in self._command_results
            ],
        }
