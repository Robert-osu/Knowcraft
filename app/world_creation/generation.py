"""Executable, deterministic World Creation module registry and runner.

Modules are pure functions of an immutable GenerationRequest and the outputs of
their declared direct dependencies. The registry owns executable implementations;
GenerationModuleDefinition remains the versioned, serializable metadata contract.
"""
from __future__ import annotations

from collections.abc import Mapping
import hashlib
import json
from types import MappingProxyType
from typing import Any, Protocol, runtime_checkable

from .contracts import GenerationModuleDefinition, GenerationRequest, canonical_json
from .pipeline import plan_generation_pipeline


class GenerationExecutionError(ValueError):
    """A generation module is missing, incompatible, or returned an invalid output."""


@runtime_checkable
class GenerationModule(Protocol):
    """Executable generation stage; implementations must be deterministic and side-effect-free."""

    @property
    def definition(self) -> GenerationModuleDefinition: ...

    def execute(
        self,
        request: GenerationRequest,
        dependencies: Mapping[str, Any],
    ) -> Any: ...


class GenerationModuleRegistry:
    """Explicit registry of executable module implementations, keyed by stable module ID."""

    def __init__(self) -> None:
        self._modules: dict[str, GenerationModule] = {}

    def register(self, module: GenerationModule) -> None:
        if not isinstance(module, GenerationModule):
            raise TypeError("module must expose a GenerationModule definition and execute method")
        definition = module.definition
        if not isinstance(definition, GenerationModuleDefinition):
            raise TypeError("module.definition must be a GenerationModuleDefinition")
        if not callable(module.execute):
            raise TypeError("module.execute must be callable")
        if definition.module_id in self._modules:
            raise GenerationExecutionError(
                f"generation module already registered: {definition.module_id}"
            )
        self._modules[definition.module_id] = module

    def get(self, module_id: str) -> GenerationModule:
        try:
            return self._modules[module_id]
        except KeyError as exc:
            raise GenerationExecutionError(
                f"generation module is not registered: {module_id}"
            ) from exc

    @property
    def definitions(self) -> tuple[GenerationModuleDefinition, ...]:
        return tuple(
            self._modules[module_id].definition
            for module_id in sorted(self._modules)
        )

    def __contains__(self, module_id: str) -> bool:
        return module_id in self._modules


class GenerationExecutor:
    """Resolve and execute one selected module and its declared dependency closure."""

    def __init__(self, registry: GenerationModuleRegistry) -> None:
        if not isinstance(registry, GenerationModuleRegistry):
            raise TypeError("registry must be a GenerationModuleRegistry")
        self._registry = registry

    def execute(self, request: GenerationRequest) -> Mapping[str, Any]:
        if not isinstance(request, GenerationRequest):
            raise TypeError("request must be a GenerationRequest")
        root_id = request.profile.generator_id
        root = self._registry.get(root_id)
        if root.definition.version != request.profile.generator_version:
            raise GenerationExecutionError(
                f"profile selects {root_id}@{request.profile.generator_version}, "
                f"but registry provides {root.definition.version}"
            )

        required: set[str] = set()

        def include(module_name: str) -> None:
            if module_name in required:
                return
            module = self._registry.get(module_name)
            required.add(module_name)
            for dependency in module.definition.dependencies:
                include(dependency)

        include(root_id)
        for selected_id, selected_version in request.profile.module_versions:
            selected = self._registry.get(selected_id)
            if selected.definition.version != selected_version:
                raise GenerationExecutionError(
                    f"profile selects {selected_id}@{selected_version}, "
                    f"but registry provides {selected.definition.version}"
                )
            include(selected_id)
        definitions = tuple(
            self._registry.get(name).definition for name in sorted(required)
        )
        ordered = plan_generation_pipeline(definitions)
        outputs: dict[str, Any] = {}

        for definition in ordered:
            module = self._registry.get(definition.module_id)
            dependency_outputs = MappingProxyType({
                dependency: outputs[dependency]
                for dependency in definition.dependencies
            })
            output = module.execute(request, dependency_outputs)
            self._validate_output(request, definition, output)
            outputs[definition.module_id] = output

        return MappingProxyType(outputs)

    @staticmethod
    def _validate_output(
        request: GenerationRequest,
        definition: GenerationModuleDefinition,
        output: Any,
    ) -> None:
        if output is None:
            raise GenerationExecutionError(
                f"module {definition.module_id!r} returned no output"
            )
        for field_name, expected in (
            ("world_id", request.world_id),
            ("region_id", request.region.region_id),
            ("generation_fingerprint", request.fingerprint),
            ("schema_version", definition.output_schema_version),
        ):
            actual = getattr(output, field_name, None)
            if actual != expected:
                raise GenerationExecutionError(
                    f"module {definition.module_id!r} output {field_name} mismatch"
                )
        coordinate = getattr(output, "coordinate", None)
        if coordinate is not None and coordinate != request.region.coordinate:
            raise GenerationExecutionError(
                f"module {definition.module_id!r} output Region coordinate mismatch"
            )
        if hasattr(output, "region_x") or hasattr(output, "region_y"):
            if (
                getattr(output, "region_x", None) != request.region.coordinate.x
                or getattr(output, "region_y", None) != request.region.coordinate.y
            ):
                raise GenerationExecutionError(
                    f"module {definition.module_id!r} output Region coordinate mismatch"
                )
        if definition.output_kind in ("resource", "object") and getattr(output, "layer_kind", None) != definition.output_kind:
            raise GenerationExecutionError(
                f"module {definition.module_id!r} output kind does not match its definition"
            )
        payload_json = getattr(output, "payload_json", None)
        content_digest = getattr(output, "content_digest", None)
        if not isinstance(payload_json, str) or not isinstance(content_digest, str):
            raise GenerationExecutionError(
                f"module {definition.module_id!r} output must expose "
                "canonical payload_json and content_digest"
            )
        try:
            payload = json.loads(payload_json)
        except json.JSONDecodeError as exc:
            raise GenerationExecutionError(
                f"module {definition.module_id!r} output payload is not valid JSON"
            ) from exc
        if not isinstance(payload, dict) or canonical_json(payload) != payload_json:
            raise GenerationExecutionError(
                f"module {definition.module_id!r} output payload is not canonical JSON"
            )
        actual_digest = hashlib.sha256(payload_json.encode("utf-8")).hexdigest()
        if content_digest != actual_digest:
            raise GenerationExecutionError(
                f"module {definition.module_id!r} output digest mismatch"
            )
        if len(payload_json.encode("utf-8")) > definition.max_output_bytes:
            raise GenerationExecutionError(
                f"module {definition.module_id!r} exceeded its output byte limit"
            )


class _TerrainGenerationModule:
    """Adapter that exposes the existing terrain algorithm as an executable module."""

    def __init__(self) -> None:
        from .terrain import (
            ARTIFACT_SCHEMA_VERSION, GENERATOR_ID, GENERATOR_VERSION,
        )

        self._definition = GenerationModuleDefinition(
            module_id=GENERATOR_ID,
            version=GENERATOR_VERSION,
            output_schema_version=ARTIFACT_SCHEMA_VERSION,
            max_output_bytes=1_048_576,
        )

    @property
    def definition(self) -> GenerationModuleDefinition:
        return self._definition

    def execute(
        self,
        request: GenerationRequest,
        dependencies: Mapping[str, Any],
    ) -> Any:
        if dependencies:
            raise GenerationExecutionError(
                "terrain adapter does not declare or consume dependency outputs"
            )
        from .terrain import generate_terrain_region

        return generate_terrain_region(request)


def build_default_generation_registry() -> GenerationModuleRegistry:
    """Create the built-in registry; callers may register additional modules."""
    registry = GenerationModuleRegistry()
    registry.register(_TerrainGenerationModule())
    from .resources import CrystalAnchorResourceModule
    from .objects import StartingBaseObjectModule
    registry.register(CrystalAnchorResourceModule())
    registry.register(StartingBaseObjectModule())
    return registry
