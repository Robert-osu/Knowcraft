"""Deterministic dependency planning for the World Creation generation DAG.

ROLE: validate generation-module dependencies and produce a stable topological plan.
FLOW: module definitions -> identity/dependency validation -> cycle detection ->
deterministic topological order.
LEVELS: L1 = modular World Creation; L2 = generation pipeline planning; L3 = DAG planner.
STATUS: IMPLEMENTED IN SOURCE — deterministic dependency validation and ordering exist.
NEXT: add typed stage input/output execution and bounded cancellation.
LIMITS: planning does not execute stages, persist artifacts, or grant runtime capabilities.
"""

from __future__ import annotations

from collections.abc import Iterable

from .contracts import GenerationModuleDefinition


class GenerationPipelineError(ValueError):
    """Raised when the generation module graph is incomplete or cyclic."""


def plan_generation_pipeline(
    modules: Iterable[GenerationModuleDefinition],
) -> tuple[GenerationModuleDefinition, ...]:
    """Validate module identities/dependencies and return stable topological order."""
    definitions: dict[str, GenerationModuleDefinition] = {}
    for module in modules:
        if not isinstance(module, GenerationModuleDefinition):
            raise TypeError("pipeline accepts GenerationModuleDefinition values")
        if module.module_id in definitions:
            raise GenerationPipelineError(f"duplicate generation module: {module.module_id}")
        definitions[module.module_id] = module

    dependencies: dict[str, set[str]] = {
        module_id: set(module.dependencies)
        for module_id, module in definitions.items()
    }
    dependents: dict[str, set[str]] = {module_id: set() for module_id in definitions}

    for module_id, required in dependencies.items():
        missing = sorted(required - definitions.keys())
        if missing:
            raise GenerationPipelineError(
                f"module {module_id!r} has missing dependencies: {', '.join(missing)}"
            )
        for dependency in required:
            dependents[dependency].add(module_id)

    ready = sorted(module_id for module_id, required in dependencies.items() if not required)
    ordered: list[str] = []
    while ready:
        module_id = ready.pop(0)
        ordered.append(module_id)
        for dependent in sorted(dependents[module_id]):
            dependencies[dependent].discard(module_id)
            if not dependencies[dependent] and dependent not in ordered and dependent not in ready:
                ready.append(dependent)
        ready.sort()

    if len(ordered) != len(definitions):
        cyclic = sorted(module_id for module_id, required in dependencies.items() if required)
        raise GenerationPipelineError(
            "generation dependency cycle detected: " + ", ".join(cyclic)
        )
    return tuple(definitions[module_id] for module_id in ordered)
