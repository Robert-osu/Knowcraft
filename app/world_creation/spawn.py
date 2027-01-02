"""Resolve deterministic safe player spawns from the immutable published World.

ROLE: derive preferred and fallback player slots from the published Headquarters.
FLOW: verify the published snapshot -> validate HQ/object/resource collision and terrain
      -> filter occupied coordinates -> return the next deterministic safe tile.
LEVELS: L1 World Creation bootstrap; L2 player placement; L3 pure resolver.
STATUS: PARTIAL — derives all safe passable Headquarters footprint cells; authoritative
        actor insertion serializes occupancy in the Region Scheduler transaction.
NEXT: add player relocation and a configurable capacity policy when building placement
      and expansion become authoritative gameplay operations.
LIMITS: this module does not create actors or mutate Region state. Its candidate is a
        projection only; the Region-owned actor collection reserves occupancy at commit.
"""
from __future__ import annotations

from dataclasses import dataclass
import json
from typing import Iterable, TYPE_CHECKING

from .objects import GENERATOR_ID as STARTING_BASE_LAYER_ID

if TYPE_CHECKING:
    from .postgres_repository import PublishedWorldSnapshot


class HeadquartersSpawnError(ValueError):
    """The published Headquarters has no valid available initial spawn tile."""


@dataclass(frozen=True, slots=True)
class WorldSpawnPoint:
    """A tile-level spawn candidate resolved against one published World version."""

    world_id: str
    region_id: str
    region_x: int
    region_y: int
    x: int
    y: int
    building_id: str
    group_id: str
    spawn_index: int


def _integer(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _coordinates(values: Iterable[tuple[int, int]]) -> frozenset[tuple[int, int]]:
    result: set[tuple[int, int]] = set()
    for value in values:
        if (
            not isinstance(value, (tuple, list))
            or len(value) != 2
            or not _integer(value[0])
            or not _integer(value[1])
        ):
            raise TypeError("occupied spawn coordinates must be integer (x, y) pairs")
        result.add((value[0], value[1]))
    return frozenset(result)


def _resolve_headquarters_spawn_point(
    snapshot: "PublishedWorldSnapshot",
    *,
    occupied: Iterable[tuple[int, int]] = (),
    verify_snapshot: bool = True,
) -> WorldSpawnPoint:
    """Return the preferred safe Headquarters spawn, falling back deterministically.

    This validates the complete published snapshot through the existing Runtime
    bootstrap adapter. It then checks the building collision grid, generated terrain,
    resource footprints, and caller-supplied occupancy projection. The function is
    intentionally pure: the caller still has to reserve the returned tile atomically.
    """
    from .postgres_repository import PublishedWorldSnapshot
    from .runtime_bootstrap import build_published_terrain_modules

    if not isinstance(snapshot, PublishedWorldSnapshot):
        raise TypeError("snapshot must be a PublishedWorldSnapshot")

    # The public entry verifies the complete snapshot. Runtime bootstrap calls the
    # internal resolver only after it has already completed that same verification.
    if verify_snapshot:
        build_published_terrain_modules(snapshot)

    layout = snapshot.layout
    width = layout.region_width_tiles
    if width < 1 or layout.region_height_tiles < 1:
        raise HeadquartersSpawnError("published World has invalid Region dimensions")

    object_layers = [
        layer for layer in snapshot.layer_artifacts
        if layer.layer_id == STARTING_BASE_LAYER_ID and layer.layer_kind == "object"
    ]
    headquarters: list[tuple[object, dict]] = []
    for layer in object_layers:
        payload = json.loads(layer.payload_json)
        for element in payload.get("elements", []):
            if (
                isinstance(element, dict)
                and element.get("type_id") == "headquarters"
                and element.get("element_id") == "starting_base:headquarters"
            ):
                headquarters.append((layer, element))

    if len(headquarters) != 1:
        raise HeadquartersSpawnError(
            "published World must contain exactly one starting Headquarters"
        )

    _layer, building = headquarters[0]
    properties = building.get("properties")
    if not isinstance(properties, dict):
        raise HeadquartersSpawnError("Headquarters properties are missing")

    origin_x, origin_y = building.get("world_x"), building.get("world_y")
    footprint_width = building.get("footprint_width")
    footprint_height = building.get("footprint_height")
    if not all(_integer(value) for value in (
        origin_x, origin_y, footprint_width, footprint_height
    )):
        raise HeadquartersSpawnError("Headquarters geometry is malformed")
    if footprint_width < 1 or footprint_height < 1:
        raise HeadquartersSpawnError("Headquarters footprint must be positive")

    collision = properties.get("collision_grid")
    local_points = properties.get("spawn_points")
    world_points = properties.get("spawn_points_world")
    preferred = properties.get("initial_player_spawn")
    if (
        not isinstance(collision, list)
        or len(collision) != footprint_height
        or any(
            not isinstance(row, list)
            or len(row) != footprint_width
            or any(type(cell) is not bool for cell in row)
            for row in collision
        )
        or not isinstance(local_points, list)
        or not isinstance(world_points, list)
        or len(local_points) != len(world_points)
        or not local_points
        or not isinstance(preferred, dict)
        or not _integer(preferred.get("x"))
        or not _integer(preferred.get("y"))
    ):
        raise HeadquartersSpawnError("Headquarters spawn metadata is malformed")

    preferred_coordinate = (preferred["x"], preferred["y"])
    candidates: list[tuple[int, int, int]] = []
    for index, (local, world) in enumerate(zip(local_points, world_points)):
        if (
            not isinstance(local, dict)
            or not isinstance(world, dict)
            or not _integer(local.get("x"))
            or not _integer(local.get("y"))
            or not _integer(world.get("x"))
            or not _integer(world.get("y"))
        ):
            raise HeadquartersSpawnError("Headquarters spawn point is malformed")
        x, y = world["x"], world["y"]
        if (x, y) != (origin_x + local["x"], origin_y + local["y"]):
            raise HeadquartersSpawnError("Headquarters local/world spawn coordinates differ")
        if not (0 <= local["x"] < footprint_width and 0 <= local["y"] < footprint_height):
            raise HeadquartersSpawnError("Headquarters spawn point is outside its footprint")
        if collision[local["y"]][local["x"]]:
            raise HeadquartersSpawnError("Headquarters spawn point is marked as blocked")
        candidates.append((index, x, y))

    if preferred_coordinate not in {(x, y) for _, x, y in candidates}:
        raise HeadquartersSpawnError("preferred initial spawn is not a Headquarters spawn point")

    # Authored spawn points are preferred, not a hard player-count cap.
    # Add each remaining passable Headquarters footprint cell deterministically.
    candidate_coordinates = {(x, y) for _, x, y in candidates}
    fallback_index = len(local_points)
    for local_y, row in enumerate(collision):
        for local_x, is_blocked in enumerate(row):
            coordinate = (origin_x + local_x, origin_y + local_y)
            if is_blocked or coordinate in candidate_coordinates:
                continue
            candidates.append((fallback_index, coordinate[0], coordinate[1]))
            fallback_index += 1
            candidate_coordinates.add(coordinate)

    occupied_coordinates = _coordinates(occupied)
    region_by_coordinate = {
        (placement.coordinate.x, placement.coordinate.y): placement.region_id
        for placement in layout.regions
    }
    terrain_by_region = {artifact.region_id: artifact for artifact in snapshot.artifacts}

    resource_cells: set[tuple[int, int]] = set()
    object_blocked_cells: set[tuple[int, int]] = set()
    for layer in snapshot.layer_artifacts:
        if layer.layer_kind not in ("resource", "object"):
            continue
        payload = json.loads(layer.payload_json)
        elements = payload.get("elements")
        if not isinstance(elements, list):
            raise HeadquartersSpawnError("published Region element layer is malformed")
        for element in elements:
            if not isinstance(element, dict):
                raise HeadquartersSpawnError("published Region element is malformed")
            x, y = element.get("world_x"), element.get("world_y")
            w, h = element.get("footprint_width"), element.get("footprint_height")
            if not all(_integer(value) for value in (x, y, w, h)) or w < 1 or h < 1:
                raise HeadquartersSpawnError("published Region element footprint is malformed")
            if layer.layer_kind == "resource":
                resource_cells.update(
                    (cell_x, cell_y)
                    for cell_y in range(y, y + h)
                    for cell_x in range(x, x + w)
                )
                continue

            properties = element.get("properties")
            collision_grid = properties.get("collision_grid") if isinstance(properties, dict) else None
            if (
                not isinstance(collision_grid, list)
                or len(collision_grid) != h
                or any(
                    not isinstance(row, list)
                    or len(row) != w
                    or any(type(cell) is not bool for cell in row)
                    for row in collision_grid
                )
            ):
                object_blocked_cells.update(
                    (cell_x, cell_y)
                    for cell_y in range(y, y + h)
                    for cell_x in range(x, x + w)
                )
                continue
            object_blocked_cells.update(
                (x + local_x, y + local_y)
                for local_y, row in enumerate(collision_grid)
                for local_x, is_blocked in enumerate(row)
                if is_blocked
            )

    safe: list[tuple[int, int, int, str, int, int]] = []
    for index, x, y in candidates:
        region_coordinate = (x // width, y // height)
        region_id = region_by_coordinate.get(region_coordinate)
        if region_id is None:
            continue
        terrain_artifact = terrain_by_region.get(region_id)
        if terrain_artifact is None:
            continue
        terrain_payload = json.loads(terrain_artifact.payload_json)
        tiles = terrain_payload.get("tiles")
        if not isinstance(tiles, list):
            raise HeadquartersSpawnError("published terrain has no tile collection")
        tile = next(
            (
                item for item in tiles
                if isinstance(item, dict)
                and item.get("world_x") == x
                and item.get("world_y") == y
            ),
            None,
        )
        # The current terrain catalogue defines earth as walkable and stone-cliff
        # as impassable. Unknown future tile types fail closed until classified.
        if not isinstance(tile, dict) or tile.get("tile_id") != "earth":
            continue
        if (
            (x, y) in resource_cells
            or (x, y) in object_blocked_cells
            or (x, y) in occupied_coordinates
        ):
            continue
        safe.append((index, x, y, region_id, region_coordinate[0], region_coordinate[1]))

    safe.sort(key=lambda item: (
        0 if (item[1], item[2]) == preferred_coordinate else 1,
        0 if item[0] < len(local_points) else 1,
        item[2], item[1], item[0],
    ))
    if not safe:
        raise HeadquartersSpawnError(
            "Headquarters has no safe unoccupied spawn tile in the published World"
        )

    index, x, y, region_id, region_x, region_y = safe[0]
    return WorldSpawnPoint(
        world_id=snapshot.definition.world_id,
        region_id=region_id,
        region_x=region_x,
        region_y=region_y,
        x=x,
        y=y,
        building_id="headquarters",
        group_id=str(properties.get("group_id", "starting_base")),
        spawn_index=index,
    )

def resolve_headquarters_spawn_point(
    snapshot: "PublishedWorldSnapshot",
    *,
    occupied: Iterable[tuple[int, int]] = (),
) -> WorldSpawnPoint:
    """Resolve one spawn candidate after verifying the published World snapshot."""
    return _resolve_headquarters_spawn_point(
        snapshot, occupied=occupied, verify_snapshot=True,
    )


def resolve_headquarters_spawn_point_from_verified_snapshot(
    snapshot: "PublishedWorldSnapshot",
    *,
    occupied: Iterable[tuple[int, int]] = (),
) -> WorldSpawnPoint:
    """Internal adapter for callers that already verified the full snapshot."""
    return _resolve_headquarters_spawn_point(
        snapshot, occupied=occupied, verify_snapshot=False,
    )
