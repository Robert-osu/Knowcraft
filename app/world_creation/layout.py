"""Deterministic finite Region layout planning."""

from __future__ import annotations

from .contracts import RegionLayout, RegionPlacementSpec, RegionCoordinate


def create_rectangular_layout(
    *,
    layout_id: str,
    version: str,
    width: int,
    height: int,
    region_width_tiles: int = 16,
    region_height_tiles: int = 16,
    region_id_prefix: str = "region",
) -> RegionLayout:
    """Create a stable row-major grid; width/height count Regions, not tiles."""
    for name, value in (("width", width), ("height", height)):
        if isinstance(value, bool) or not isinstance(value, int) or value < 1:
            raise ValueError(f"{name} must be a positive integer")
    if not isinstance(region_id_prefix, str) or not region_id_prefix.strip():
        raise ValueError("region_id_prefix is required")
    regions = tuple(
        RegionPlacementSpec(
            region_id=f"{region_id_prefix}-{x:03d}-{y:03d}",
            coordinate=RegionCoordinate(x=x, y=y),
        )
        for y in range(height)
        for x in range(width)
    )
    return RegionLayout(
        layout_id=layout_id,
        version=version,
        region_width_tiles=region_width_tiles,
        region_height_tiles=region_height_tiles,
        regions=regions,
    )
