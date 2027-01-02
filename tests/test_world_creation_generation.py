"""Source-level coverage for profile-selected World Creation modules.

These tests are added for CI/local verification but are not executed by the
implementation workflow unless the repository owner explicitly authorizes it.
"""
from dataclasses import replace

import pytest

from app.world_creation import (
    GenerationExecutionError,
    initial_game_world,
    prepare_terrain_world,
)


def test_initial_world_prepares_terrain_and_profile_selected_resource_layers():
    definition, layout, profile = initial_game_world("world-generation-test", 42)

    prepared = prepare_terrain_world(
        definition,
        layout,
        default_profile=profile,
    )

    assert prepared.validation.is_valid
    assert len(prepared.artifacts) == len(layout.regions)
    assert len(prepared.layer_artifacts) == len(layout.regions)
    assert {
        (layer.region_id, layer.layer_id, layer.layer_version, layer.layer_kind)
        for layer in prepared.layer_artifacts
    } == {
        (
            region.region_id,
            profile.module_versions[0][0],
            profile.module_versions[0][1],
            "resource",
        )
        for region in layout.regions
    }
    assert len(prepared.validation.accepted_layer_artifact_digests) == len(layout.regions)


def test_initial_world_module_outputs_are_deterministic():
    definition, layout, profile = initial_game_world("world-generation-determinism", 987654)

    first = prepare_terrain_world(definition, layout, default_profile=profile)
    second = prepare_terrain_world(definition, layout, default_profile=profile)

    assert tuple(item.content_digest for item in first.artifacts) == tuple(
        item.content_digest for item in second.artifacts
    )
    assert tuple(item.content_digest for item in first.layer_artifacts) == tuple(
        item.content_digest for item in second.layer_artifacts
    )
    assert first.validation.report_digest == second.validation.report_digest


def test_profile_rejects_unavailable_selected_module_version():
    definition, layout, profile = initial_game_world("world-generation-version-test", 123)
    incompatible = replace(
        profile,
        module_versions=((profile.module_versions[0][0], "999"),),
    )

    with pytest.raises(GenerationExecutionError, match="profile selects"):
        prepare_terrain_world(
            definition,
            layout,
            default_profile=incompatible,
        )
