"""Per-world server runtime container. It is intentionally not wired into gameplay yet."""

from __future__ import annotations

from .activity import ServerWorldActivityManager\nfrom .scheduler import ServerSimulationScheduler


class ServerWorldRuntime:
    MODES = frozenset({"ACTIVE", "LOW_ACTIVITY", "SUSPENDED"})

    def __init__(self, world_id: str) -> None:
        if not isinstance(world_id, str) or not world_id.strip():
            raise ValueError("world_id is required")
        self.world_id = world_id
        self.mode = "ACTIVE"
        self.simulation = ServerSimulationScheduler(world_id)
        self._destroyed = False

    def set_mode(self, mode: str, *, reason: str = "unspecified") -> None:
        if self._destroyed:
            raise RuntimeError("world runtime is destroyed")
        if mode not in self.MODES:
            raise ValueError(f"unknown world mode: {mode}")
        self.mode = mode
        self.simulation.set_mode(mode)
        self.last_mode_reason = str(reason)

    def diagnostics(self) -> dict:
        return {
            "world_id": self.world_id,
            "mode": self.activity.mode,
            "last_mode_reason": getattr(self, "last_mode_reason", "initial"),
            "simulation": self.simulation.diagnostics(),
            "destroyed": self._destroyed,
        }

    def destroy(self) -> None:
        self.simulation.set_mode("SUSPENDED")
        self._destroyed = True
