"""Per-world server runtime container. It is intentionally not wired into gameplay yet."""

from __future__ import annotations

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
            lambda change: self.simulation.set_mode(change.mode)
        )
        self._destroyed = False

    def set_mode(self, mode: str, *, reason: str = "unspecified") -> None:
        if self._destroyed:
            raise RuntimeError("world runtime is destroyed")
        self.activity.set_mode(mode, reason=reason)

    def diagnostics(self) -> dict:
        return {
            "world_id": self.world_id,
            "mode": self.activity.mode,
            "simulation": self.simulation.diagnostics(),
            "destroyed": self._destroyed,
        }

    def destroy(self) -> None:
        if self._destroyed:
            return
        self.activity.set_mode("SUSPENDED", reason="runtime-destroyed")
        self._unsubscribe_activity()
        self._destroyed = True
