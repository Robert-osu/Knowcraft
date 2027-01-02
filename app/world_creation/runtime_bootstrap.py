"""Read-only handoff from a published World to Region Runtime.

ROLE: adapt verified immutable terrain and Region-layer artifacts into Runtime configuration capabilities.
FLOW: verify published snapshot -> expose immutable terrain/generated-layer capabilities per Region ->
register each 16x16 tile Region as its singleton runtime Chunk before host start.
LEVELS: L1 = persistent World bootstrap; L2 = World Creation/Region Runtime boundary;
L3 = build_published_terrain_modules and register_published_regions.
STATUS: PARTIAL — verified terrain/resource/object providers, deterministic placement, server walkability projection, and initial player spawn/movement module are implemented in source.
NEXT: actor transfer between Regions and broader mutable gameplay projections; database provisioning and runtime verification still gate deployment.
LIMITS: does not generate, publish, mutate gameplay state, acquire ownership, install
fences, start Runtime, create entities, or provide client transport.
"""
from __future__ import annotations

from dataclasses import dataclass
import json
from types import MappingProxyType
from typing import Any, Mapping, TYPE_CHECKING

from .contracts import GenerationRequest, RegionArtifact
from .postgres_repository import PublishedWorldSnapshot
from .terrain import ARTIFACT_SCHEMA_VERSION
from .terrain_projection import project_terrain

if TYPE_CHECKING:
    from app.game_runtime.region_runtime import ServerMultiRegionRuntime
    from app.game_runtime.region_modules import RegionModuleDefinition


@dataclass(frozen=True, slots=True)
class PublishedRegionTerrain:
    """Immutable, verified terrain input available to modules in one Region."""

    world_id: str
    region_id: str
    region_x: int
    region_y: int
    schema_version: str
    generation_fingerprint: str
    content_digest: str
    terrain_seed: int
    width_tiles: int
    height_tiles: int
    tiles: tuple[Mapping[str, Any], ...]


class _PublishedTerrainModule:
    module_id = "world_creation.terrain"
    version = ARTIFACT_SCHEMA_VERSION
    requires: tuple[str, ...] = ()
    provides = ("world.terrain",)

    def __init__(self, terrain: PublishedRegionTerrain) -> None:
        self._terrain = terrain

    def register(self, context: Any) -> None:
        # World Creation output is immutable configuration, not a mutable
        # Scheduler resource and not part of the gameplay write transaction.
        context.publish("world.terrain", self._terrain)


class _PublishedRegionLayersModule:
    module_id = "world_creation.region_layers"
    version = "region-element-layer-v1"
    requires: tuple[str, ...] = ()
    provides = ("world.generated_layers",)

    def __init__(self, layers: tuple[Mapping[str, Any], ...]) -> None:
        self._layers = layers

    def register(self, context: Any) -> None:
        context.publish("world.generated_layers", self._layers)


def _request_for_snapshot(snapshot: PublishedWorldSnapshot, region_id: str) -> GenerationRequest:
    placement = snapshot.layout.region(region_id)
    profile = snapshot.region_profiles.get(region_id, snapshot.default_profile)
    return GenerationRequest(
        world_id=snapshot.definition.world_id,
        world_seed=snapshot.definition.world_seed,
        definition_version=snapshot.definition.version,
        layout_version=snapshot.layout.version,
        region=placement,
        region_width_tiles=snapshot.layout.region_width_tiles,
        region_height_tiles=snapshot.layout.region_height_tiles,
        profile=profile,
        pipeline_version=snapshot.definition.pipeline_version,
        content_catalog_version=snapshot.definition.content_catalog_version,
    )


def _terrain_for_region(
    artifact: RegionArtifact, *, width_tiles: int, height_tiles: int,
) -> PublishedRegionTerrain:
    projected = project_terrain(artifact)
    payload = projected["terrain"]
    if (
        payload.get("region_width_tiles") != width_tiles
        or payload.get("region_height_tiles") != height_tiles
        or not isinstance(payload.get("tiles"), list)
        or len(payload["tiles"]) != width_tiles * height_tiles
    ):
        raise ValueError(
            f"published terrain dimensions do not match layout: {artifact.region_id}"
        )
    tiles = tuple(
        MappingProxyType(dict(tile))
        for tile in payload["tiles"]
        if isinstance(tile, dict)
    )
    if len(tiles) != len(payload["tiles"]):
        raise ValueError(f"published terrain contains a malformed tile: {artifact.region_id}")
    return PublishedRegionTerrain(
        world_id=artifact.world_id,
        region_id=artifact.region_id,
        region_x=artifact.coordinate.x,
        region_y=artifact.coordinate.y,
        schema_version=artifact.schema_version,
        generation_fingerprint=artifact.generation_fingerprint,
        content_digest=artifact.content_digest,
        terrain_seed=payload["terrain_seed"],
        width_tiles=width_tiles,
        height_tiles=height_tiles,
        tiles=tiles,
    )


def build_published_terrain_modules(
    snapshot: PublishedWorldSnapshot,
) -> tuple["RegionModuleDefinition", ...]:
    """Build RegionModule providers for verified terrain and immutable resource/object Region layers.

    Pass the returned definitions to ServerMultiRegionRuntime(region_modules=...)
    before registering Regions or starting the host. Resource and object layers are
    exposed as immutable configuration; this does not instantiate gameplay entities.
    """
    from app.game_runtime.region_modules import RegionModuleDefinition

    if not isinstance(snapshot, PublishedWorldSnapshot):
        raise TypeError("snapshot must be a PublishedWorldSnapshot")
    manifest = snapshot.manifest
    definition = snapshot.definition
    layout = snapshot.layout
    if (
        manifest.world_id != definition.world_id
        or definition.layout_id != layout.layout_id
        or definition.layout_version != layout.version
        or definition.default_profile_id != snapshot.default_profile.profile_id
        or definition.default_profile_version != snapshot.default_profile.version
        or manifest.definition_version != definition.version
        or manifest.layout_id != layout.layout_id
        or manifest.layout_version != layout.version
        or manifest.world_seed != definition.world_seed
        or manifest.pipeline_version != definition.pipeline_version
        or manifest.content_catalog_version != definition.content_catalog_version
        or manifest.lifecycle_state.value != "published"
    ):
        raise ValueError("published manifest and World definition/layout identities differ")
    if snapshot.layout.region_width_tiles != 16 or snapshot.layout.region_height_tiles != 16:
        raise ValueError(
            "initial Runtime mapping requires one 16x16 tile Region per singleton Chunk"
        )

    expected = {item.region_id: item for item in snapshot.layout.regions}
    artifacts = {item.region_id: item for item in snapshot.artifacts}
    if len(artifacts) != len(snapshot.artifacts) or set(artifacts) != set(expected):
        raise ValueError("published terrain artifacts do not exactly cover the layout")
    if dict(manifest.region_artifact_digests) != {
        region_id: artifact.content_digest for region_id, artifact in artifacts.items()
    }:
        raise ValueError("published manifest terrain digests do not match snapshot")
    layer_by_identity = {
        (item.region_id, item.layer_id): item for item in snapshot.layer_artifacts
    }
    if len(layer_by_identity) != len(snapshot.layer_artifacts):
        raise ValueError("published World contains duplicate Region/layer artifacts")
    expected_layer_digests = {
        (region_id, layer_id): digest
        for region_id, layer_id, digest in manifest.region_layer_artifact_digests
    }
    if expected_layer_digests != {
        key: value.content_digest for key, value in layer_by_identity.items()
    }:
        raise ValueError("published manifest layer digests do not match snapshot")

    terrain_by_region: dict[str, PublishedRegionTerrain] = {}
    for region_id, placement in expected.items():
        artifact = artifacts[region_id]
        if (
            artifact.world_id != snapshot.definition.world_id
            or artifact.coordinate != placement.coordinate
            or artifact.schema_version != ARTIFACT_SCHEMA_VERSION
            or not artifact.verify_digest()
        ):
            raise ValueError(f"published terrain identity or schema mismatch: {region_id}")
        terrain_by_region[region_id] = _terrain_for_region(
            artifact,
            width_tiles=snapshot.layout.region_width_tiles,
            height_tiles=snapshot.layout.region_height_tiles,
        )

    layers_by_region: dict[str, tuple[Mapping[str, Any], ...]] = {}
    for region_id, placement in expected.items():
        region_layers: list[Mapping[str, Any]] = []
        request = _request_for_snapshot(snapshot, region_id)
        expected_modules = dict(request.profile.module_versions)
        actual_module_ids = {
            layer_id for (layer_region, layer_id) in layer_by_identity
            if layer_region == region_id
        }
        if actual_module_ids != set(expected_modules):
            raise ValueError(f"published Region layer set differs from its profile: {region_id}")
        for (layer_region, layer_id), layer in sorted(layer_by_identity.items()):
            if layer_region != region_id:
                continue
            if (
                layer.world_id != definition.world_id
                or layer.region_x != placement.coordinate.x
                or layer.region_y != placement.coordinate.y
                or layer.layer_version != expected_modules.get(layer_id)
                or not layer.verify_for(request)
            ):
                raise ValueError(f"published Region layer identity or integrity mismatch: {region_id}")
            region_layers.append(MappingProxyType({
                "layer_id": layer.layer_id,
                "layer_version": layer.layer_version,
                "layer_kind": layer.layer_kind,
                "schema_version": layer.schema_version,
                "seed": layer.seed,
                "content_digest": layer.content_digest,
                "payload_json": layer.payload_json,
            }))
        layers_by_region[region_id] = tuple(region_layers)

    def factory(region_id: str) -> _PublishedTerrainModule:
        try:
            terrain = terrain_by_region[region_id]
        except KeyError as exc:
            raise ValueError(f"published World has no terrain for Region {region_id}") from exc
        return _PublishedTerrainModule(terrain)

    def layer_factory(region_id: str) -> _PublishedRegionLayersModule:
        try:
            layers = layers_by_region[region_id]
        except KeyError as exc:
            raise ValueError(f"published World has no layer set for Region {region_id}") from exc
        return _PublishedRegionLayersModule(layers)

    from .spawn import resolve_headquarters_spawn_point_from_verified_snapshot
    from app.game_runtime.player_actors import (
        PlayerSpawnSlot, player_actor_module_definition,
    )

    # Derive the server's immutable movement mask from the exact published
    # terrain and generated layers. Unknown object collision metadata fails
    # closed by blocking its full footprint.
    walkable_cells_by_region: dict[str, frozenset[tuple[int, int]]] = {}
    for region_id, terrain in terrain_by_region.items():
        walkable = {
            (tile["world_x"], tile["world_y"])
            for tile in terrain.tiles
            if tile.get("tile_id") == "earth"
            and isinstance(tile.get("world_x"), int)
            and not isinstance(tile.get("world_x"), bool)
            and isinstance(tile.get("world_y"), int)
            and not isinstance(tile.get("world_y"), bool)
        }
        blocked: set[tuple[int, int]] = set()
        for layer in layers_by_region[region_id]:
            if layer["layer_kind"] not in ("resource", "object"):
                continue
            payload = json.loads(layer["payload_json"])
            elements = payload.get("elements")
            if not isinstance(elements, list):
                raise ValueError(f"published layer has no element list: {region_id}")
            for element in elements:
                if not isinstance(element, dict):
                    raise ValueError(f"published layer contains malformed element: {region_id}")
                x, y = element.get("world_x"), element.get("world_y")
                width, height = element.get("footprint_width"), element.get("footprint_height")
                if any(
                    isinstance(value, bool) or not isinstance(value, int)
                    for value in (x, y, width, height)
                ) or width < 1 or height < 1:
                    raise ValueError(f"published element has malformed footprint: {region_id}")
                properties = element.get("properties")
                collision = properties.get("collision_grid") if isinstance(properties, dict) else None
                if layer["layer_kind"] == "object" and collision is not None:
                    if (
                        not isinstance(collision, list) or len(collision) != height
                        or any(
                            not isinstance(row, list) or len(row) != width
                            or any(type(cell) is not bool for cell in row)
                            for row in collision
                        )
                    ):
                        raise ValueError(f"published object collision grid is malformed: {region_id}")
                    blocked.update(
                        (x + local_x, y + local_y)
                        for local_y, row in enumerate(collision)
                        for local_x, is_blocked in enumerate(row)
                        if is_blocked
                    )
                else:
                    blocked.update(
                        (cell_x, cell_y)
                        for cell_y in range(y, y + height)
                        for cell_x in range(x, x + width)
                    )
        walkable_cells_by_region[region_id] = frozenset(walkable - blocked)

    # Build a deterministic pool from all currently safe HQ footprint cells. The
    # resolver filters collision, resources, terrain, and already reserved positions.
    spawn_slots: list[PlayerSpawnSlot] = []
    if any(
        layer.layer_id == "knowcraft.objects.starting-base"
        and layer.layer_kind == "object"
        for layer in snapshot.layer_artifacts
    ):
        occupied: set[tuple[int, int]] = set()
        for _ in range(64):
            try:
                point = resolve_headquarters_spawn_point_from_verified_snapshot(
                    snapshot, occupied=occupied,
                )
            except ValueError:
                break
            coordinate = (point.x, point.y)
            if coordinate in occupied:
                raise RuntimeError("Headquarters spawn resolver returned an occupied tile")
            spawn_slots.append(PlayerSpawnSlot(
                world_id=point.world_id,
                region_id=point.region_id,
                region_x=point.region_x,
                region_y=point.region_y,
                x=point.x,
                y=point.y,
                building_id=point.building_id,
                group_id=point.group_id,
                spawn_index=point.spawn_index,
            ))
            occupied.add(coordinate)
        if not spawn_slots:
            raise ValueError("published starting Headquarters has no safe spawn slots")

    definitions = [
        RegionModuleDefinition(
            module_id="world_creation.terrain",
            version=ARTIFACT_SCHEMA_VERSION,
            requires=(),
            provides=("world.terrain",),
            factory=factory,
        ),
        RegionModuleDefinition(
            module_id="world_creation.region_layers",
            version="region-element-layer-v1",
            requires=(),
            provides=("world.generated_layers",),
            factory=layer_factory,
        ),
    ]
    if spawn_slots:
        definitions.append(player_actor_module_definition(
            tuple(spawn_slots), walkable_cells_by_region,
        ))
    return tuple(definitions)


def register_published_regions(
    runtime: "ServerMultiRegionRuntime",
    snapshot: PublishedWorldSnapshot,
) -> tuple[str, ...]:
    """Register the published layout before Runtime.start(); never starts it."""
    if not isinstance(snapshot, PublishedWorldSnapshot):
        raise TypeError("snapshot must be a PublishedWorldSnapshot")
    manifest = snapshot.manifest
    definition = snapshot.definition
    layout = snapshot.layout
    if (
        runtime.world_id != definition.world_id
        or manifest.world_id != definition.world_id
        or manifest.definition_version != definition.version
        or manifest.layout_id != layout.layout_id
        or manifest.layout_version != layout.version
        or manifest.world_seed != definition.world_seed
        or manifest.pipeline_version != definition.pipeline_version
        or manifest.content_catalog_version != definition.content_catalog_version
        or manifest.lifecycle_state.value != "published"
    ):
        raise ValueError("Runtime and published World identities/configuration differ")
    artifact_digests = {
        item.region_id: item.content_digest for item in snapshot.artifacts
    }
    layer_digests = {
        (item.region_id, item.layer_id): item.content_digest for item in snapshot.layer_artifacts
    }
    if (
        len(artifact_digests) != len(snapshot.artifacts)
        or set(artifact_digests) != {item.region_id for item in layout.regions}
        or dict(manifest.region_artifact_digests) != artifact_digests
        or len(layer_digests) != len(snapshot.layer_artifacts)
        or {(r, layer): digest for r, layer, digest in manifest.region_layer_artifact_digests} != layer_digests
    ):
        raise ValueError("published manifest does not exactly cover the Region artifacts and layers")
    if snapshot.layout.region_width_tiles != 16 or snapshot.layout.region_height_tiles != 16:
        raise ValueError(
            "initial Runtime mapping requires one 16x16 tile Region per singleton Chunk"
        )

    expected = {
        placement.region_id: frozenset({
            (placement.coordinate.x, placement.coordinate.y)
        })
        for placement in layout.regions
    }
    existing = {
        placement.region_id: placement for placement in runtime.control_plane.placements()
    }
    if set(existing) - set(expected):
        raise ValueError(
            "Runtime contains persisted Regions outside the published World layout: "
            + ", ".join(sorted(set(existing) - set(expected)))
        )
    for region_id, placement in existing.items():
        if placement.chunks != expected[region_id]:
            raise ValueError(
                f"persisted Region placement conflicts with published World: {region_id}"
            )

    registered: list[str] = []
    for placement in layout.regions:
        # The accepted initial mapping is Region(x,y) -> singleton Chunk(x,y).
        runtime.register_region(placement.region_id, expected[placement.region_id])
        registered.append(placement.region_id)
    return tuple(registered)
