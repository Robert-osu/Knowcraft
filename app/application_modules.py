"""Adapters that expose existing application workers through the module contract.

ROLE: bridge legacy application lifecycle functions into ApplicationModuleHost.
FLOW: host starts each adapter -> adapter owns its worker/runtime -> host stops it in
reverse dependency order and rolls back partial startup on failure.
LEVELS: L1 = application composition; L2 = module lifecycle; L3 = concrete adapters.
STATUS: PARTIAL — dialogue scheduling and the optional gameplay Region host are
managed through the module host; other application subsystems remain legacy-wired.
NEXT: migrate routers and domain subsystems only when their lifecycle ownership is clear.
LIMITS: adapters preserve existing worker/runtime behavior; they do not make legacy
subsystems independently deployable or alter their authority boundaries.
"""
from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

from .module_system import ModuleContext


class DialogueSchedulerModule:
    module_id = "dialogue.scheduler"
    version = "1.0"
    requires: tuple[str, ...] = ()
    provides = ("dialogue.scheduler.task",)

    def __init__(self, worker: Callable[[], Awaitable[Any]]) -> None:
        self._worker = worker
        self._task: asyncio.Task | None = None

    async def start(self, context: ModuleContext) -> None:
        self._task = asyncio.create_task(self._worker(), name=self.module_id)
        context.publish("dialogue.scheduler.task", self._task)

    async def stop(self, context: ModuleContext) -> None:
        task, self._task = self._task, None
        if task is None:
            return
        if not task.done():
            task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass


class GameplayRuntimeModule:
    module_id = "gameplay.runtime"
    version = "1.0"
    requires: tuple[str, ...] = ()
    provides = ("game.runtime",)

    def __init__(self, factory: Callable[[], Any]) -> None:
        self._factory = factory
        self._runtime: Any = None

    async def start(self, context: ModuleContext) -> None:
        self._runtime = self._factory()
        if self._runtime is not None:
            await asyncio.to_thread(self._runtime.start)
        context.publish("game.runtime", self._runtime)

    async def stop(self, context: ModuleContext) -> None:
        runtime, self._runtime = self._runtime, None
        try:
            if runtime is not None:
                await asyncio.to_thread(runtime.destroy)
        finally:
            if runtime is not None:
                from .game_runtime.gameplay_database import get_gameplay_engine
                await asyncio.to_thread(get_gameplay_engine().dispose)
