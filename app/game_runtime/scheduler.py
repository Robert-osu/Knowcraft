"""Authoritative in-process Scheduler for one Region.

ROLE: own one Region's bounded command admission, tick execution, system ordering,
event dispatch, and Scheduler-local state mutation.
FLOW: accept trusted commands through bounded per-source queues -> select work using
local DRR and per-tick budgets -> execute systems serially in dependency order ->
stage declared resource replacements and events for commands and autonomous
systems -> publish the in-memory transaction after successful callback completion.
LEVELS: L1 single-server Region execution, fairness, bounded work, and future
multi-server single-writer authority -> L2 scheduling and execution -> L3 per-Region
Scheduler.
NEXT: connect PostgresCommandReceiptRepository and PostgresAuthoritativeCommitter
to this command path; provision consensus-authorized Owner/Coordinator capabilities
and restore the persisted Region resource snapshot before readiness. Autonomous
system updates also need durable execution identities before they can be published
as authoritative state.
TODO: the PostgreSQL transaction adapter now exists, but Scheduler is not wired to
it yet. This Scheduler still publishes command and system changes in memory only;
its local diagnostics are not durable receipts. Transaction guarantees cover
declared resource capabilities and staged events only. They do not roll back
captured mutable state or external effects.
DRR and budgets are local, not cluster-wide. System evaluation cadence must preserve
elapsed logical time.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from types import MappingProxyType
import math
from threading import Event, Lock, get_ident
import time
from typing import Any, Callable, Mapping

from .contracts import CommandEnvelope
from .system_registry import SystemRegistry
from .resources import ResourceRegistry, CommandResourceTransaction


@dataclass(frozen=True, slots=True)
class SimulationContext:
    world_id: str
    timestamp: float
    delta_seconds: float
    mode: str
    resources: Mapping[str, Any] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class SimulationEvent:
    topic: str
    payload: Any


@dataclass(frozen=True, slots=True)
class CommandResult:
    """Bounded process-local diagnostic; never a durable command receipt."""

    command_id: str
    source_id: str
    status: str
    error: str | None = None
    replayed: bool = False


@dataclass(slots=True)
class _System:
    update: Callable[[SimulationContext], None]
    interval: float
    order: int
    next_due: float | None = None
    last_update: float | None = None


@dataclass(frozen=True, slots=True)
class _CommandHandlerRegistration:
    handler: Callable[[CommandEnvelope, SimulationContext], None]
    cost: Callable[[CommandEnvelope], int]
    owner_system_id: str
    read_resources: tuple[str, ...]
    write_resources: tuple[str, ...]


@dataclass(slots=True)
class _CommandSourceQueue:
    commands: deque[CommandEnvelope] = field(default_factory=deque)
    deficit: int = 0
    needs_quantum: bool = True


class ServerSimulationScheduler:
    """Owns the only execution thread allowed to commit world mutations.

    External producers submit commands under a trusted server-assigned source ID.
    Commands are isolated by source and serviced with Deficit Round Robin (DRR)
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
        command_queue_limit_per_source: int = 1000,
        event_queue_limit: int = 10000,
        max_commands_per_tick: int = 256,
        command_quantum: int = 10,
        max_command_cost: int = 100,
        max_command_cost_per_tick: int = 1000,
        max_command_processing_ms: float = 10.0,
    ) -> None:
        if not world_id:
            raise ValueError("world_id is required")
        if any(not math.isfinite(hz) or hz <= 0 for hz in (active_hz, background_hz)):
            raise ValueError("scheduler frequencies must be finite and positive")
        if min(
            command_queue_limit,
            command_queue_limit_per_source,
            event_queue_limit,
            max_commands_per_tick,
            command_quantum,
            max_command_cost,
            max_command_cost_per_tick,
        ) <= 0:
            raise ValueError("command scheduling limits must be positive")
        if not math.isfinite(max_command_processing_ms) or max_command_processing_ms <= 0:
            raise ValueError("command processing budget must be finite and positive")

        self.world_id = world_id
        self.active_hz = active_hz
        self.background_hz = background_hz
        self.command_queue_limit = command_queue_limit
        self.command_queue_limit_per_source = command_queue_limit_per_source
        self.event_queue_limit = event_queue_limit
        self.max_commands_per_tick = max_commands_per_tick
        self.command_quantum = command_quantum
        self.max_command_cost = max_command_cost
        self.max_command_cost_per_tick = max_command_cost_per_tick
        self.max_command_processing_seconds = max_command_processing_ms / 1000.0

        self.mode = "ACTIVE"
        self._systems: dict[str, _System] = {}
        self._system_registry = SystemRegistry()
        self._resource_registry = ResourceRegistry()
        self._active_system_id: str | None = None
        self._active_resource_token: object | None = None
        self._active_command_owner: str | None = None
        self._active_command_token: object | None = None
        self._active_command_events: list[SimulationEvent] | None = None
        self._command_handlers_validated = False
        self._handlers: dict[str, list[Callable[[SimulationEvent], None]]] = {}
        self._events: deque[SimulationEvent] = deque()
        self._execution_lock = Lock()
        self._owner_thread_id: int | None = None
        self._execution_started = False
        self._pending_mode_lock = Lock()
        self._pending_mode: str | None = None
        self._command_handlers: dict[str, _CommandHandlerRegistration] = {}
        self._command_sources: dict[str, _CommandSourceQueue] = {}
        self._active_command_sources: deque[str] = deque()
        self._command_lock = Lock()
        self._command_admission_token: object | None = None
        # Suspension closes ingress synchronously, before the mode change is applied
        # by the scheduler thread at its next tick boundary.
        self._command_admission_suspended = False
        self._suspended_command_rejections = 0
        self._pending_command_count = 0
        self._command_results: deque[CommandResult] = deque(maxlen=200)
        self._last_tick: float | None = None
        self._running = False
        self._stepping = False

    def _assert_configuration_open(self) -> None:
        if self._execution_started:
            raise RuntimeError("scheduler configuration is sealed after execution starts")

    def _claim_execution_thread(self) -> None:
        thread_id = get_ident()
        if self._owner_thread_id is None:
            self._owner_thread_id = thread_id
        elif self._owner_thread_id != thread_id:
            raise RuntimeError("scheduler execution is owned by another thread")
        self._execution_started = True

    def _assert_system_resource_context(self, system_id: str, access_token: object) -> None:
        self._assert_scheduler_context()
        if self._active_system_id != system_id or self._active_resource_token is not access_token:
            raise RuntimeError(
                f"resource capability for {system_id} is not active in this callback"
            )

    def _assert_command_resource_context(self, owner_system_id: str, token: object) -> None:
        self._assert_scheduler_context()
        if (
            self._active_command_owner != owner_system_id
            or self._active_command_token is not token
        ):
            raise RuntimeError(
                f"command resource capability for {owner_system_id} is not active"
            )

    def _assert_scheduler_context(self) -> None:
        if not self._stepping or self._owner_thread_id != get_ident():
            raise RuntimeError("operation is only allowed inside the scheduler execution context")

    def register(
        self,
        system_id: str,
        update: Callable[[SimulationContext], None],
        *,
        hz: float | None = None,
        order: int = 0,
        requires: tuple[str, ...] = (),
        before: tuple[str, ...] = (),
        after: tuple[str, ...] = (),
        initialize: Callable[[], None] | None = None,
        shutdown: Callable[[], None] | None = None,
        read_resources: tuple[str, ...] = (),
        write_resources: tuple[str, ...] = (),
    ) -> None:
        self._assert_configuration_open()
        if not system_id or system_id in self._systems:
            raise ValueError(f"invalid or duplicate simulation system: {system_id}")
        if not callable(update):
            raise TypeError("system update must be callable")
        frequency = self.active_hz if hz is None else hz
        if not math.isfinite(frequency) or frequency <= 0:
            raise ValueError("system frequency must be finite and positive")
        interval = 1.0 / frequency
        self._system_registry.register(
            system_id,
            update,
            interval_seconds=interval,
            priority=order,
            requires=requires,
            before=before,
            after=after,
            initialize=initialize,
            shutdown=shutdown,
            read_resources=read_resources,
            write_resources=write_resources,
        )
        self._systems[system_id] = _System(update, interval, order)

    def register_resource(self, resource_id: str, initial_value: Any, *, owner_system_id: str) -> None:
        """Register an isolated state value before the first simulation tick."""
        self._assert_configuration_open()
        self._resource_registry.register(
            resource_id, initial_value, owner_system_id=owner_system_id
        )

    def unregister(self, system_id: str) -> bool:
        self._assert_configuration_open()
        removed = self._system_registry.unregister(system_id)
        self._systems.pop(system_id, None)
        return removed

    def register_command_handler(
        self,
        command_type: str,
        handler: Callable[..., Any],
        *,
        owner_system_id: str,
        read_resources: tuple[str, ...] = (),
        write_resources: tuple[str, ...] = (),
        cost: Callable[[CommandEnvelope], int],
    ) -> None:
        self._assert_configuration_open()
        if (
            not command_type or not callable(handler) or not callable(cost)
            or not isinstance(owner_system_id, str) or not owner_system_id.strip()
        ):
            raise ValueError("command type, handler, owner system, and cost estimator are required")
        if command_type in self._command_handlers:
            raise ValueError(f"duplicate command handler: {command_type}")
        normalized: dict[str, tuple[str, ...]] = {}
        for name, values in (("read_resources", read_resources), ("write_resources", write_resources)):
            if isinstance(values, str):
                raise TypeError(f"{name} must be a sequence of resource IDs, not a string")
            items = tuple(values)
            if any(not isinstance(item, str) or not item.strip() for item in items):
                raise ValueError(f"{name} contains an invalid resource ID")
            if len(set(items)) != len(items):
                raise ValueError(f"{name} contains duplicate resource IDs")
            normalized[name] = items
        if set(normalized["read_resources"]) & set(normalized["write_resources"]):
            # Write access implies read access; avoid ambiguous duplicate declarations.
            raise ValueError("resource IDs must not appear in both read_resources and write_resources")
        self._command_handlers[command_type] = _CommandHandlerRegistration(
            handler, cost, owner_system_id,
            normalized["read_resources"], normalized["write_resources"],
        )

    def unregister_command_handler(self, command_type: str) -> bool:
        self._assert_configuration_open()
        return self._command_handlers.pop(command_type, None) is not None

    def bind_command_admission(self, token: object) -> None:
        """Bind a host-owned capability; direct queue ingress is then disabled."""
        if token is None:
            raise ValueError("command admission token is required")
        with self._command_lock:
            if self._command_admission_token is not None:
                raise RuntimeError("command admission is already bound to a host")
            if self._pending_command_count:
                raise RuntimeError("cannot bind command admission with queued commands")
            self._command_admission_token = token

    def submit_command(
        self, command: CommandEnvelope, *, source_id: str,
        _admission_token: object | None = None,
    ) -> bool:
        """Thread-safe ingress; hosted schedulers require their host's private token.

        Returns False when host admission is not authorized or a queue is full.
        source_id must be assigned by trusted server context; actor_id is only data.
        """
        if not isinstance(command, CommandEnvelope):
            raise TypeError("command must be a CommandEnvelope")
        command.validate()
        if command.world_id != self.world_id:
            raise ValueError("command belongs to a different world")
        if not isinstance(source_id, str) or not source_id.strip():
            raise ValueError("trusted source_id is required")

        with self._command_lock:
            if self._command_admission_suspended:
                return False
            if (
                self._command_admission_token is not None
                and _admission_token is not self._command_admission_token
            ):
                return False
            source = self._command_sources.get(source_id)
            if self._pending_command_count >= self.command_queue_limit:
                return False
            if source is not None and len(source.commands) >= self.command_queue_limit_per_source:
                return False
            if source is None:
                source = _CommandSourceQueue()
                self._command_sources[source_id] = source
                self._active_command_sources.append(source_id)
            source.commands.append(command)
            self._pending_command_count += 1
            self._command_results.append(
                CommandResult(command.command_id, source_id, "queued")
            )
            return True

    def subscribe(self, topic: str, handler: Callable[[SimulationEvent], None]) -> Callable[[], None]:
        self._assert_configuration_open()
        if not topic or not callable(handler):
            raise ValueError("event topic and handler are required")
        handlers = self._handlers.setdefault(topic, [])
        handlers.append(handler)

        def unsubscribe() -> None:
            self._assert_configuration_open()
            if handler in handlers:
                handlers.remove(handler)

        return unsubscribe

    def publish(self, topic: str, payload: Any) -> None:
        """Stage command events until commit; other scheduler events enqueue directly."""
        self._assert_scheduler_context()
        if not topic:
            raise ValueError("event topic is required")
        event = SimulationEvent(topic, payload)
        if self._active_command_events is not None:
            self._active_command_events.append(event)
            return
        if len(self._events) >= self.event_queue_limit:
            raise OverflowError("simulation event queue is full")
        self._events.append(event)

    def request_mode(self, mode: str) -> None:
        """Request a mode change; suspension closes ingress immediately.

        The current tick may finish, but no later command can enter the queue.
        Commands still queued at the suspension boundary are explicitly rejected
        rather than replayed blindly after resume.
        """
        if mode not in self.MODES:
            raise ValueError(f"unknown server simulation mode: {mode}")
        with self._pending_mode_lock:
            self._pending_mode = mode
        if mode == "SUSPENDED":
            with self._command_lock:
                self._command_admission_suspended = True
                rejected = self._pending_command_count
                for source_id, source in self._command_sources.items():
                    for command in source.commands:
                        self._command_results.append(CommandResult(
                            command.command_id, source_id, "rejected",
                            "command discarded because Region entered SUSPENDED",
                        ))
                self._command_sources.clear()
                self._active_command_sources.clear()
                self._pending_command_count = 0
                self._suspended_command_rejections += rejected

    @property
    def command_admission_open(self) -> bool:
        """Whether producers may currently enqueue commands."""
        with self._command_lock:
            return not self._command_admission_suspended

    def set_mode(self, mode: str) -> None:
        """Compatibility alias; mode changes are deferred to a tick boundary."""
        self.request_mode(mode)

    def _apply_pending_mode(self) -> None:
        with self._pending_mode_lock:
            mode = self._pending_mode
            self._pending_mode = None
        if mode is None:
            return
        if mode != self.mode:
            self.mode = mode
            self._last_tick = None
            for system in self._systems.values():
                system.next_due = None
                system.last_update = None
        # Reopen ingress only on the scheduler thread, at the tick boundary
        # that actually applies a non-suspended mode.
        with self._command_lock:
            self._command_admission_suspended = mode == "SUSPENDED"

    def _record_command_result(
        self, command: CommandEnvelope, source_id: str, status: str,
        error: str | None = None, replayed: bool = False,
    ) -> None:
        with self._command_lock:
            self._command_results.append(
                CommandResult(command.command_id, source_id, status, error, replayed)
            )

    def _process_commands(self, context: SimulationContext) -> None:
        started = time.monotonic()
        processed = 0
        consumed_cost = 0

        # DRR gives each active source a bounded visit; cost is an estimated work unit.
        # One DRR visit per source per tick. Deficits carry over when the next
        # command costs more than the current quantum, as in the original DRR.
        with self._command_lock:
            source_visits = len(self._active_command_sources)

        for _ in range(source_visits):
            if processed >= self.max_commands_per_tick:
                break
            if consumed_cost >= self.max_command_cost_per_tick:
                break
            if time.monotonic() - started >= self.max_command_processing_seconds:
                break

            with self._command_lock:
                if not self._active_command_sources:
                    break
                source_id = self._active_command_sources.popleft()
                source = self._command_sources.get(source_id)
                if source is None or not source.commands:
                    self._command_sources.pop(source_id, None)
                    continue
                if source.needs_quantum:
                    source.deficit += self.command_quantum
                    source.needs_quantum = False

            while processed < self.max_commands_per_tick:
                if consumed_cost >= self.max_command_cost_per_tick:
                    break
                if time.monotonic() - started >= self.max_command_processing_seconds:
                    break

                with self._command_lock:
                    current = self._command_sources.get(source_id)
                    if current is None or not current.commands:
                        break
                    command = current.commands[0]

                registration = self._command_handlers.get(command.command_type)
                if registration is None:
                    cost = 1
                    handler = None
                    cost_error = None
                else:
                    handler = registration.handler
                    cost_estimator = registration.cost
                    try:
                        cost = cost_estimator(command)
                        if isinstance(cost, bool) or not isinstance(cost, int) or cost <= 0:
                            raise ValueError("command cost must be a positive integer")
                        cost_error = None
                    except Exception as exc:
                        cost = 1
                        cost_error = f"invalid command cost: {type(exc).__name__}: {exc}"

                with self._command_lock:
                    current = self._command_sources.get(source_id)
                    if current is None or not current.commands or current.commands[0] is not command:
                        break
                    if cost_error is None and cost <= self.max_command_cost:
                        if cost > current.deficit:
                            current.needs_quantum = True
                            break
                        if consumed_cost + cost > self.max_command_cost_per_tick:
                            break
                    current.commands.popleft()
                    self._pending_command_count -= 1
                    if cost_error is None and cost <= self.max_command_cost:
                        current.deficit -= cost

                processed += 1
                if cost_error is not None:
                    self._record_command_result(command, source_id, "rejected", cost_error)
                    continue
                if cost > self.max_command_cost:
                    self._record_command_result(
                        command, source_id, "rejected",
                        f"command cost {cost} exceeds maximum {self.max_command_cost}",
                    )
                    continue
                consumed_cost += cost
                if handler is None:
                    self._record_command_result(command, source_id, "rejected", "unknown command type")
                    continue
                # This status describes execution start, not a committed outcome.
                self._record_command_result(command, source_id, "executing")
                transaction: CommandResourceTransaction | None = None
                staged_events: list[SimulationEvent] = []
                token = object()
                try:
                    assert registration is not None
                    self._active_command_owner = registration.owner_system_id
                    self._active_command_token = token
                    self._active_command_events = staged_events
                    transaction = self._resource_registry.command_transaction(
                        owner_system_id=registration.owner_system_id,
                        read_resources=registration.read_resources,
                        write_resources=registration.write_resources,
                        assert_active=lambda owner=registration.owner_system_id, access_token=token:
                            self._assert_command_resource_context(owner, access_token),
                    )
                    command_context = SimulationContext(
                        context.world_id, context.timestamp, context.delta_seconds,
                        context.mode,
                        resources=MappingProxyType(transaction.access_map()),
                    )
                    handler(command, command_context)
                    if len(self._events) + len(staged_events) > self.event_queue_limit:
                        raise OverflowError("simulation event queue is full at command commit")
                    prepared_resources = transaction.prepare()
                    # TODO(authoritative PostgreSQL commit): replace this local-only
                    # publication path with one DB transaction that validates the
                    # Owner capability and current ownership_epoch under a locked
                    # gameplay_ownership_fences row, checks command_id/fingerprint
                    # and expected state_version, then writes Region state, COMPLETED
                    # receipt, domain events, and outbox rows atomically. The DB
                    # commit must succeed before publishing prepared_resources or
                    # staged_events locally. A failed/stale commit must roll back
                    # this resource transaction and must not emit success.
                    #
                    # Until that adapter is integrated, this is deliberately only
                    # an in-memory commit; the local "completed" diagnostic below
                    # is NOT a durable receipt or proof of Owner authority.
                    transaction.commit()
                    self._events.extend(staged_events)
                    # "completed" here means only that the in-memory transaction
                    # committed. Durable completion requires the state, outcome,
                    # events, receipt, and Owner fence to share one commit boundary.
                    self._record_command_result(command, source_id, "completed")
                except Exception as exc:
                    if transaction is not None:
                        transaction.rollback()
                    self._record_command_result(
                        command, source_id, "failed", f"{type(exc).__name__}: {exc}"
                    )
                finally:
                    self._active_command_owner = None
                    self._active_command_token = None
                    self._active_command_events = None

            with self._command_lock:
                current = self._command_sources.get(source_id)
                if current is not None:
                    if current.commands:
                        self._active_command_sources.append(source_id)
                    else:
                        current.deficit = 0
                        self._command_sources.pop(source_id, None)

            if (
                consumed_cost >= self.max_command_cost_per_tick
                or time.monotonic() - started >= self.max_command_processing_seconds
            ):
                break

    def step(self, timestamp: float | None = None) -> SimulationContext | None:
        if not self._execution_lock.acquire(blocking=False):
            raise RuntimeError("simulation tick is already running")
        try:
            self._claim_execution_thread()
            self._stepping = True
            try:
                # Apply external control-plane requests only on the owner thread.
                self._apply_pending_mode()
                if self.mode == "SUSPENDED":
                    return None
                now = time.monotonic() if timestamp is None else float(timestamp)
                if not math.isfinite(now) or (self._last_tick is not None and now < self._last_tick):
                    raise ValueError("simulation timestamp must be finite and monotonic")
                delta = 0.0 if self._last_tick is None else now - self._last_tick
                self._last_tick = now
                context = SimulationContext(self.world_id, now, delta, self.mode)
                # Snapshot events before initialization so events emitted by
                # lifecycle callbacks are deferred to the following tick.
                event_count = len(self._events)
                # The stepping guard is active before lifecycle callbacks run.
                ordered_systems = self._system_registry.ordered_systems()
                self._resource_registry.seal(ordered_systems)
                if not self._command_handlers_validated:
                    registered_system_ids = {
                        descriptor.system_id for descriptor in ordered_systems
                    }
                    for command_type, registration in self._command_handlers.items():
                        if registration.owner_system_id not in registered_system_ids:
                            raise RuntimeError(
                                f"command handler {command_type} references unknown owner system "
                                f"{registration.owner_system_id}"
                            )
                        self._resource_registry.validate_command_access(
                            registration.owner_system_id,
                            registration.read_resources,
                            registration.write_resources,
                        )
                    self._command_handlers_validated = True
                self._system_registry.start()
                # Deliver only events that were already queued at tick start.
                # TODO: isolate subscriber failures and define event identity/order guarantees.
                for _ in range(event_count):
                    event = self._events.popleft()
                    for handler in tuple(self._handlers.get(event.topic, ())):
                        handler(event)
                # Commands execute only on the Region Scheduler thread. The
                # PostgreSQL authoritative committer now exists, but this dispatch
                # path is not wired to its receipt lifecycle or Owner/Coordinator
                # capabilities yet; local execution is not durable idempotency.
                self._process_commands(context)
                for descriptor in ordered_systems:
                    system = self._systems[descriptor.system_id]
                    if system.next_due is not None and now < system.next_due:
                        continue
                    elapsed = 0.0 if system.last_update is None else now - system.last_update
                    access_token = object()
                    # Autonomous systems use the same staged resource boundary as
                    # commands. A failed update must not publish partial writes.
                    transaction = self._resource_registry.command_transaction(
                        owner_system_id=descriptor.system_id,
                        read_resources=descriptor.read_resources,
                        write_resources=descriptor.write_resources,
                        assert_active=lambda system_id=descriptor.system_id, token=access_token:
                            self._assert_system_resource_context(system_id, token),
                    )
                    staged_events: list[SimulationEvent] = []
                    self._active_system_id = descriptor.system_id
                    self._active_resource_token = access_token
                    self._active_command_events = staged_events
                    try:
                        system_context = SimulationContext(
                            context.world_id, now, elapsed, self.mode,
                            resources=MappingProxyType(transaction.access_map()),
                        )
                        system.update(system_context)
                        if len(self._events) + len(staged_events) > self.event_queue_limit:
                            raise OverflowError("simulation event queue is full at system commit")
                        transaction.prepare()
                        transaction.commit()
                        self._events.extend(staged_events)
                    except Exception:
                        transaction.rollback()
                        self._system_registry.mark_failed(descriptor.system_id)
                        raise
                    finally:
                        self._active_system_id = None
                        self._active_resource_token = None
                        self._active_command_events = None
                    system.last_update = now
                    if system.next_due is None:
                        system.next_due = now + system.interval
                    else:
                        missed = math.floor((now - system.next_due) / system.interval) + 1
                        system.next_due += missed * system.interval
                return context
            finally:
                self._stepping = False
        finally:
            self._execution_lock.release()

    def run(self, stop: Event) -> None:
        """Blocking host loop. Never started by client activity or construction."""
        self._claim_execution_thread()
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
            try:
                self._system_registry.shutdown()
            finally:
                self._running = False

    def shutdown_systems(self) -> None:
        """Stop systems only from their owning scheduler thread."""
        if self._owner_thread_id != get_ident():
            raise RuntimeError("systems must be shut down by the scheduler owner thread")
        if self._stepping:
            raise RuntimeError("cannot shut down systems during a simulation tick")
        self._system_registry.shutdown()

    def diagnostics(self) -> dict:
        with self._command_lock:
            pending_by_source = {
                source_id: len(source.commands)
                for source_id, source in self._command_sources.items()
            }
            pending_commands = self._pending_command_count
            active_sources = len(self._active_command_sources)
            command_results = [
                {
                    "command_id": item.command_id,
                    "source_id": item.source_id,
                    "status": item.status,
                    "error": item.error,
                    "replayed": item.replayed,
                }
                for item in self._command_results
            ]
        return {
            "world_id": self.world_id,
            "mode": self.mode,
            "systems": [
                {
                    "id": descriptor.system_id,
                    "hz": 1.0 / descriptor.interval_seconds,
                    "order": descriptor.priority,
                    "requires": list(descriptor.requires),
                    "before": list(descriptor.before),
                    "after": list(descriptor.after),
                    "read_resources": list(descriptor.read_resources),
                    "write_resources": list(descriptor.write_resources),
                }
                for descriptor in (
                    self._system_registry.ordered_systems()
                    if self._system_registry.sealed
                    else self._system_registry.registered_systems()
                )
            ],
            "active_hz": self.active_hz,
            "background_hz": self.background_hz,
            "scheduler_started": self._running,
            "system_registry_sealed": self._system_registry.sealed,
            "system_lifecycle": self._system_registry.states(),
            "resource_registry": self._resource_registry.diagnostics(),
            "pending_events": len(self._events),
            "event_queue_limit": self.event_queue_limit,
            "execution_started": self._execution_started,
            "execution_owner_set": self._owner_thread_id is not None,
            "pending_commands": pending_commands,
            "active_command_sources": active_sources,
            "command_admission_open": self.command_admission_open,
            "suspended_command_rejections": self._suspended_command_rejections,
            "pending_commands_by_source": pending_by_source,
            "command_results": command_results,
        }
