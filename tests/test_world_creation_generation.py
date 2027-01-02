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


def test_initial_world_prepares_terrain_resource_and_starting_base_object_layers():
    definition, layout, profile = initial_game_world("world-generation-test", 42)

    prepared = prepare_terrain_world(
        definition,
        layout,
        default_profile=profile,
    )

    assert prepared.validation.is_valid
    assert len(prepared.artifacts) == len(layout.regions)
    assert len(prepared.layer_artifacts) == len(layout.regions) * 2
    expected_modules = dict(profile.module_versions)
    assert {
        (layer.region_id, layer.layer_id, layer.layer_version, layer.layer_kind)
        for layer in prepared.layer_artifacts
    } == {
        (region.region_id, module_id, version, kind)
        for region in layout.regions
        for module_id, version in expected_modules.items()
        for kind in (("object" if module_id.startswith("knowcraft.objects.") else "resource"),)
    }
    assert len(prepared.validation.accepted_layer_artifact_digests) == len(layout.regions) * 2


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



def test_starting_base_object_layer_matches_existing_client_building_contract():
    definition, layout, profile = initial_game_world("world-generation-base-test", 42)
    prepared = prepare_terrain_world(definition, layout, default_profile=profile)

    object_module_id = next(
        module_id for module_id, _ in profile.module_versions
        if module_id.startswith("knowcraft.objects.")
    )
    base_layer = next(
        layer for layer in prepared.layer_artifacts
        if layer.region_id == "region-0-0" and layer.layer_id == object_module_id
    )
    import json
    elements = json.loads(base_layer.payload_json)["elements"]
    by_type = {element["type_id"]: element for element in elements}

    headquarters = by_type["headquarters"]
    terminal = by_type["terminal"]
    assert (headquarters["world_x"], headquarters["world_y"]) == (10, 10)
    assert (headquarters["footprint_width"], headquarters["footprint_height"]) == (6, 5)
    assert headquarters["properties"]["spawn_points"] == [
        {"x": 2, "y": 3}, {"x": 3, "y": 3}
    ]
    assert headquarters["properties"]["spawn_points_world"] == [
        {"x": 12, "y": 13}, {"x": 13, "y": 13}
    ]
    assert headquarters["properties"]["initial_player_spawn"] == {"x": 13, "y": 13}
    assert (terminal["world_x"], terminal["world_y"]) == (7, 12)
    assert (terminal["footprint_width"], terminal["footprint_height"]) == (4, 4)
    assert terminal["properties"]["center_point"] == {"x": 2, "y": 2}
    assert terminal["properties"]["interaction_points"] == [
        {"x": 2, "y": 2, "prompt": "Нажмите [Y], чтобы войти"}
    ]
    assert terminal["properties"]["interaction_points_world"] == [
        {"x": 9, "y": 14, "prompt": "Нажмите [Y], чтобы войти"}
    ]


def test_starting_base_object_layer_is_empty_outside_anchor_region():
    definition, layout, profile = initial_game_world("world-generation-empty-object-test", 42)
    prepared = prepare_terrain_world(definition, layout, default_profile=profile)

    object_module_id = next(
        module_id for module_id, _ in profile.module_versions
        if module_id.startswith("knowcraft.objects.")
    )
    layers = {
        layer.region_id: layer for layer in prepared.layer_artifacts
        if layer.layer_id == object_module_id
    }
    import json
    assert json.loads(layers["region-0-0"].payload_json)["elements"]
    assert all(
        not json.loads(layer.payload_json)["elements"]
        for region_id, layer in layers.items()
        if region_id != "region-0-0"
    )


def test_starting_base_clearance_removes_rocks_and_crystal_anchors_across_region_edges():
    from app.world_creation.starting_base_layout import starting_base_clearance_bounds
    import json

    definition, layout, profile = initial_game_world("world-generation-clearance-test", 42)
    prepared = prepare_terrain_world(definition, layout, default_profile=profile)
    min_x, min_y, max_x, max_y = starting_base_clearance_bounds()
    cleared_tiles = []
    for artifact in prepared.artifacts:
        payload = json.loads(artifact.payload_json)
        for tile in payload["tiles"]:
            x, y = tile["world_x"], tile["world_y"]
            if min_x <= x <= max_x and min_y <= y <= max_y:
                cleared_tiles.append((x, y))
                assert tile["tile_id"] == "earth"
                assert tile["crystal_anchor"] is False

    assert len(cleared_tiles) == (max_x - min_x + 1) * (max_y - min_y + 1)
    assert {x // 16 for x, _ in cleared_tiles} == {0, 1}
    assert {y // 16 for _, y in cleared_tiles} == {0, 1}

    resource_layers = [layer for layer in prepared.layer_artifacts if layer.layer_kind == "resource"]
    for layer in resource_layers:
        elements = json.loads(layer.payload_json)["elements"]
        assert all(
            not (min_x <= item["world_x"] <= max_x and min_y <= item["world_y"] <= max_y)
            for item in elements
        )


def test_validator_keeps_read_compatibility_with_published_terrain_v1():
    import hashlib
    from app.world_creation.contracts import RegionCoordinate
    from app.world_creation.terrain import GENERATOR_ID
    from app.world_creation.validator import _terrain_payload_error

    world_seed = 42
    terrain_seed = int.from_bytes(
        hashlib.sha256(f"{GENERATOR_ID}@1:{world_seed}".encode("ascii")).digest()[:4],
        "big",
        signed=False,
    )
    payload = {
        "generator_id": GENERATOR_ID,
        "generator_version": "1",
        "region_width_tiles": 16,
        "region_height_tiles": 16,
        "terrain_seed": terrain_seed,
        "tiles": [
            {
                "world_x": x,
                "world_y": y,
                "ground_variant": 0,
                "tile_id": "stone-cliff" if (x, y) == (2, 5) else "earth",
                "crystal_anchor": False,
            }
            for y in range(16)
            for x in range(16)
        ],
    }

    assert _terrain_payload_error(
        payload,
        coordinate=RegionCoordinate(0, 0),
        width=16,
        height=16,
        world_seed=world_seed,
        generator_id=GENERATOR_ID,
        generator_version="1",
    ) is None


def test_validator_rejects_rocks_inside_terrain_v2_base_clearance():
    import hashlib
    from app.world_creation.contracts import RegionCoordinate
    from app.world_creation.terrain import GENERATOR_ID, GENERATOR_VERSION
    from app.world_creation.validator import _terrain_payload_error

    world_seed = 42
    terrain_seed = int.from_bytes(
        hashlib.sha256(
            f"{GENERATOR_ID}@{GENERATOR_VERSION}:{world_seed}".encode("ascii")
        ).digest()[:4],
        "big",
        signed=False,
    )
    payload = {
        "generator_id": GENERATOR_ID,
        "generator_version": GENERATOR_VERSION,
        "region_width_tiles": 16,
        "region_height_tiles": 16,
        "terrain_seed": terrain_seed,
        "tiles": [
            {
                "world_x": x,
                "world_y": y,
                "ground_variant": 0,
                "tile_id": "stone-cliff" if (x, y) == (2, 5) else "earth",
                "crystal_anchor": False,
            }
            for y in range(16)
            for x in range(16)
        ],
    }

    assert _terrain_payload_error(
        payload,
        coordinate=RegionCoordinate(0, 0),
        width=16,
        height=16,
        world_seed=world_seed,
        generator_id=GENERATOR_ID,
        generator_version=GENERATOR_VERSION,
    ) == "starting-base clearance must contain only earth without crystal anchors"
