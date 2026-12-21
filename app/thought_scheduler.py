"""Bounded, cooperative scheduler for background knowledge work.

No worker is started implicitly. Callers must supply bounded, resumable steps;
a time budget cannot preempt a step already running.
"""
from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass
from time import monotonic
from typing import Callable


@dataclass(frozen=True)
class SchedulerLimits:
    max_pending: int = 256
    max_steps_per_tick: int = 4
    tick_budget_seconds: float = 0.005
    debounce_seconds: float = 1.0

    def __post_init__(self):
        if (self.max_pending < 1 or self.max_steps_per_tick < 1
                or self.tick_budget_seconds <= 0 or self.debounce_seconds < 0):
            raise ValueError("Invalid scheduler limits")


@dataclass
class Task:
    key: str
    priority: int
    ready_at: float
    step: Callable[[], bool]


class ThoughtScheduler:
    """Single-owner scheduler. A step returns True when complete.

    Repeated keys replace pending work; callers must preserve all changes in
    the replacement step. Overflow is reported, never silently discarded.
    """
    def __init__(self, limits: SchedulerLimits | None = None, clock=monotonic):
        self.limits = limits or SchedulerLimits()
        self.clock = clock
        self.pending: OrderedDict[str, Task] = OrderedDict()
        self.paused = False

    def submit(self, key: str, step: Callable[[], bool], priority: int = 0) -> bool:
        if not key or not callable(step):
            raise ValueError("A task key and step are required")
        if key not in self.pending and len(self.pending) >= self.limits.max_pending:
            return False
        previous = self.pending.get(key)
        # Keep the first deadline: continuous updates must not starve a task.
        ready = previous.ready_at if previous else self.clock() + self.limits.debounce_seconds
        self.pending[key] = Task(key, priority, ready, step)
        return True

    def tick(self) -> int:
        """Run a bounded number of ready steps; caller controls scheduling."""
        if self.paused:
            return 0
        deadline = self.clock() + self.limits.tick_budget_seconds
        count = 0
        while count < self.limits.max_steps_per_tick and self.clock() < deadline:
            now = self.clock()
            ready = [task for task in self.pending.values() if task.ready_at <= now]
            if not ready:
                break
            task = max(ready, key=lambda item: item.priority)
            # Remove before executing so a step may submit a replacement.
            del self.pending[task.key]
            try:
                complete = task.step()
            except Exception as error:
                # Preserve work for explicit retry and retain the exact failing task in the traceback.
                if hasattr(error, "add_note"):
                    error.add_note(f"ThoughtScheduler task_key={task.key!r} priority={task.priority}")
                if task.key not in self.pending:
                    self.pending[task.key] = task
                raise
            count += 1
            if not complete and task.key not in self.pending:
                task.ready_at = self.clock()
                self.pending[task.key] = task
        return count
