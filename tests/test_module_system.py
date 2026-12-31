"""Contract tests for application module registration and lifecycle behavior.

These tests are added as source coverage; they have not been executed in this task.
"""
import asyncio

import pytest

from app.module_system import ApplicationModuleHost, ModuleContext, ModuleRegistrationError


class FakeModule:
    def __init__(
        self,
        module_id,
        *,
        requires=(),
        provides=(),
        events=None,
        fail_start=False,
    ):
        self.module_id = module_id
        self.version = "1.0"
        self.requires = tuple(requires)
        self.provides = tuple(provides)
        self.events = events if events is not None else []
        self.fail_start = fail_start

    async def start(self, context):
        self.events.append(f"start:{self.module_id}")
        for capability in self.provides:
            context.publish(capability, {"owner": self.module_id})
        if self.fail_start:
            raise RuntimeError(f"{self.module_id} startup failed")

    async def stop(self, context):
        self.events.append(f"stop:{self.module_id}")


def test_dependency_order_and_reverse_shutdown():
    async def scenario():
        events = []
        consumer = FakeModule(
            "a-consumer", requires=("storage.read",), events=events
        )
        provider = FakeModule(
            "z-provider", provides=("storage.read",), events=events
        )
        host = ApplicationModuleHost()
        host.add(consumer)
        host.add(provider)

        await host.start()
        assert events == ["start:z-provider", "start:a-consumer"]
        assert host.context.require("storage.read") == {"owner": "z-provider"}

        await host.stop()
        assert events == [
            "start:z-provider",
            "start:a-consumer",
            "stop:a-consumer",
            "stop:z-provider",
        ]
        assert host.context.get("storage.read") is None
        assert host.state == "stopped"

    asyncio.run(scenario())


def test_startup_failure_rolls_back_failing_module_and_dependencies():
    async def scenario():
        events = []
        provider = FakeModule("provider", provides=("base.ready",), events=events)
        failing = FakeModule(
            "failing", requires=("base.ready",), events=events, fail_start=True
        )
        host = ApplicationModuleHost()
        host.add(failing)
        host.add(provider)

        with pytest.raises(RuntimeError, match="failing startup failed"):
            await host.start()

        assert events == [
            "start:provider",
            "start:failing",
            "stop:failing",
            "stop:provider",
        ]
        assert host.context.get("base.ready") is None
        assert host.state == "failed"

    asyncio.run(scenario())


def test_duplicate_capability_providers_are_rejected_before_start():
    host = ApplicationModuleHost()
    host.add(FakeModule("one", provides=("world.read",)))
    host.add(FakeModule("two", provides=("world.read",)))

    with pytest.raises(ModuleRegistrationError, match="multiple providers"):
        asyncio.run(host.start())


def test_missing_capability_is_rejected_before_start():
    host = ApplicationModuleHost()
    host.add(FakeModule("consumer", requires=("missing.service",)))

    with pytest.raises(ModuleRegistrationError, match="missing capability"):
        asyncio.run(host.start())


def test_dependency_cycles_are_rejected_before_start():
    host = ApplicationModuleHost()
    host.add(FakeModule("one", requires=("two.ready",), provides=("one.ready",)))
    host.add(FakeModule("two", requires=("one.ready",), provides=("two.ready",)))

    with pytest.raises(ModuleRegistrationError, match="dependency cycle"):
        asyncio.run(host.start())


def test_module_cannot_publish_an_undeclared_capability():
    class InvalidModule(FakeModule):
        async def start(self, context):
            context.publish("not.declared", object())

    host = ApplicationModuleHost()
    host.add(InvalidModule("invalid", provides=("declared",)))

    with pytest.raises(RuntimeError, match="did not declare"):
        asyncio.run(host.start())


def test_host_cannot_be_restarted_after_shutdown():
    async def scenario():
        host = ApplicationModuleHost()
        host.add(FakeModule("simple"))
        await host.start()
        await host.stop()

        with pytest.raises(RuntimeError, match="cannot start"):
            await host.start()

    asyncio.run(scenario())


def test_context_does_not_publish_outside_a_module_lifecycle():
    context = ModuleContext()
    with pytest.raises(RuntimeError, match="only be published"):
        context.publish("service", object())



def test_module_cannot_publish_capabilities_during_shutdown():
    class InvalidStopModule(FakeModule):
        async def stop(self, context):
            context.publish("late.service", object())

    async def scenario():
        host = ApplicationModuleHost()
        host.add(InvalidStopModule("invalid-stop", provides=("late.service",)))
        await host.start()
        with pytest.raises(RuntimeError, match="during module startup"):
            await host.stop()
        assert host.state == "failed"

    asyncio.run(scenario())



def test_module_must_publish_every_declared_capability():
    class IncompleteModule(FakeModule):
        async def start(self, context):
            self.events.append(f"start:{self.module_id}")

    async def scenario():
        host = ApplicationModuleHost()
        host.add(IncompleteModule("incomplete", provides=("world.snapshot",)))
        with pytest.raises(RuntimeError, match="did not publish declared capabilities"):
            await host.start()

    asyncio.run(scenario())
