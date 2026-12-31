"""Legacy single-Scheduler host retained for compatibility.

ROLE: preserve the compatibility host that owns one Scheduler thread and activity
policy while callers migrate to the canonical multi-Region host.
FLOW: construct without starting -> start one Scheduler loop -> request stop and
join -> detach activity notifications on destroy.
LEVELS: L1 = server runtime hosting architecture; L2 = legacy single-world hosting;
L3 = ServerWorldRuntime compatibility adapter.
STATUS: IMPLEMENTED — compatibility host remains available; canonical hosting is
provided by ServerMultiRegionRuntime.
NEXT: retire this adapter only after all imports and callers use the multi-Region host.
LIMITS: never instantiate this alongside the canonical host for the same world;
competing lifecycle owners would make simulation authority ambiguous.
"""

from __future__ import annotations

from threading import Event, Lock, Thread, current_thread

from .activity import ServerWorldActivityManager
from .scheduler import ServerSimulationScheduler


class ServerWorldRuntime:
    MODES = ServerWorldActivityManager.MODES

    def __init__(self, world_id: str) -> None:
        if not isinstance(world_id, str) or not world_id.strip():
            raise ValueError("world_id is required")
        self.world_id = world_id
        self.activity = ServerWorldActivityManager()
        self.simulation = ServerSimulationScheduler(world_id)
        self._unsubscribe_activity = self.activity.subscribe(
            lambda change: self.simulation.request_mode(change.mode)
        )
        self._lock = Lock()
        self._stop = Event()
        self._thread: Thread | None = None
        self._destroyed = False
        self._ever_started = False
        self._error: str | None = None

    def start(self) -> None:
        """Start the single owned loop; construction never starts it."""
        with self._lock:
            if self._destroyed:
                raise RuntimeError("world runtime is destroyed")
            if self._ever_started:
                raise RuntimeError("world runtime cannot be restarted; create a new runtime")
            if self._thread is not None and self._thread.is_alive():
                raise RuntimeError("world runtime is already running or stopping")
            self._stop.clear()
            self._error = None
            self._thread = Thread(target=self._run, name=f"world-{self.world_id}", daemon=False)
            self._thread.start()
            self._ever_started = True

    def _run(self) -> None:
        try:
            self.simulation.run(self._stop)
        except Exception as exc:
            with self._lock:
                self._error = f"{type(exc).__name__}: {exc}"

    def stop(self) -> None:
        """Signal shutdown and wait for the owned loop to exit."""
        with self._lock:
            thread = self._thread
            if thread is current_thread():
                raise RuntimeError("cannot join the simulation thread from itself")
            self._stop.set()
        if thread is not None:
            thread.join()

    def set_mode(self, mode: str, *, reason: str = "unspecified") -> None:
        with self._lock:
            if self._destroyed:
                raise RuntimeError("world runtime is destroyed")
            self.activity.set_mode(mode, reason=reason)

    def diagnostics(self) -> dict:
        with self._lock:
            return {
                "world_id": self.world_id,
                "mode": self.activity.mode,
                "simulation": self.simulation.diagnostics(),
                "thread_alive": self._thread is not None and self._thread.is_alive(),
                "error": self._error,
                "destroyed": self._destroyed,
            }

    def destroy(self) -> None:
        """Stop the loop before detaching the activity listener."""
        with self._lock:
            if self._thread is current_thread():
                raise RuntimeError("cannot destroy runtime from its simulation thread")
            if self._destroyed:
                return
            self._destroyed = True
            self._stop.set()
        self.stop()
        self._unsubscribe_activity()
        self.activity.set_mode("SUSPENDED", reason="runtime-destroyed")
