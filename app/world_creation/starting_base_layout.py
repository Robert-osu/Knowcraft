"""Shared deterministic geometry for the initial Headquarters + Terminal group.

The combined building envelope is surrounded by a fixed, five-tile clear zone.
World Creation applies this geometry in every Region, including Regions crossed by
that zone, so no Region needs to inspect a neighboring artifact.
"""
from __future__ import annotations

HEADQUARTERS_ANCHOR = (10, 10)
HEADQUARTERS_FOOTPRINT = (6, 5)
TERMINAL_OFFSET = (-3, 2)
TERMINAL_FOOTPRINT = (4, 4)
STARTING_BASE_CLEARANCE_RADIUS = 5


def starting_base_clearance_bounds() -> tuple[int, int, int, int]:
    """Return inclusive world-coordinate bounds of the base envelope plus clearance."""
    hx, hy = HEADQUARTERS_ANCHOR
    tx, ty = hx + TERMINAL_OFFSET[0], hy + TERMINAL_OFFSET[1]
    min_x = min(hx, tx) - STARTING_BASE_CLEARANCE_RADIUS
    min_y = min(hy, ty) - STARTING_BASE_CLEARANCE_RADIUS
    max_x = max(
        hx + HEADQUARTERS_FOOTPRINT[0] - 1,
        tx + TERMINAL_FOOTPRINT[0] - 1,
    ) + STARTING_BASE_CLEARANCE_RADIUS
    max_y = max(
        hy + HEADQUARTERS_FOOTPRINT[1] - 1,
        ty + TERMINAL_FOOTPRINT[1] - 1,
    ) + STARTING_BASE_CLEARANCE_RADIUS
    return min_x, min_y, max_x, max_y


def is_starting_base_clearance_tile(x: int, y: int) -> bool:
    """Whether a world tile belongs to the deterministic starting-base clear zone."""
    min_x, min_y, max_x, max_y = starting_base_clearance_bounds()
    return min_x <= x <= max_x and min_y <= y <= max_y
