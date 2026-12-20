from app.thought_scheduler import SchedulerLimits, ThoughtScheduler


def test_coalescing_and_debounce():
    now = [0.0]
    scheduler = ThoughtScheduler(SchedulerLimits(debounce_seconds=1), lambda: now[0])
    calls = []
    scheduler.submit("fact", lambda: calls.append("old") or True)
    scheduler.submit("fact", lambda: calls.append("new") or True)
    assert scheduler.tick() == 0
    now[0] = 1
    assert scheduler.tick() == 1
    assert calls == ["new"]


def test_capacity_pause_and_resumable_steps():
    scheduler = ThoughtScheduler(SchedulerLimits(max_pending=1, max_steps_per_tick=2, debounce_seconds=0))
    calls = []
    assert scheduler.submit("a", lambda: calls.append(1) or False)
    assert not scheduler.submit("b", lambda: True)
    scheduler.paused = True
    assert scheduler.tick() == 0
    scheduler.paused = False
    assert scheduler.tick() == 2
    assert len(calls) == 2
    assert "a" in scheduler.pending


def test_priority_and_failure_retention():
    scheduler = ThoughtScheduler(SchedulerLimits(debounce_seconds=0))
    calls = []
    scheduler.submit("low", lambda: calls.append("low") or True)
    scheduler.submit("high", lambda: calls.append("high") or True, priority=10)
    scheduler.tick()
    assert calls == ["high", "low"]

    def fail():
        raise ValueError("failure")

    scheduler.submit("retry", fail)
    try:
        scheduler.tick()
    except ValueError:
        pass
    else:
        assert False
    assert "retry" in scheduler.pending
