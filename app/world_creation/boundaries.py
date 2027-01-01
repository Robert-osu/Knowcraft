"""Cross-Region overlap reconciliation.
ROLE: prove adjacent Region artifacts agree on shared terrain samples.
FLOW: two artifacts -> cardinal adjacency/identity checks -> coordinate intersection ->
canonical equality -> digest-bearing reconciliation record.
LEVELS: L1 World Creation; L2 boundary reconciliation; L3 overlap verifier.
STATUS: IMPLEMENTED IN SOURCE — cardinal overlap comparison and digest record.
NEXT: explicit shared-boundary plans for profile-driven connected features.
LIMITS: verifies but never mutates, repairs, blends, or persists artifacts.
"""
from __future__ import annotations
import hashlib, json
from typing import Any
from .contracts import BoundaryReconciliation, RegionArtifact, canonical_json

class BoundaryReconciliationError(ValueError):
    """Region artifacts cannot be reconciled without mutation."""

def _grid(artifact: RegionArtifact) -> tuple[dict[tuple[int,int],dict[str,Any]],int,int,int]:
    if not artifact.verify_digest():
        raise BoundaryReconciliationError(f"Region {artifact.region_id} has an invalid artifact digest")
    try:
        payload=json.loads(artifact.payload_json)
        grid=payload["generation_grid"]
        width,height,halo=(payload["region_width_tiles"],payload["region_height_tiles"],payload["halo_tiles"])
        interior=payload["tiles"]
    except (TypeError,json.JSONDecodeError,KeyError) as exc:
        raise BoundaryReconciliationError(f"Region {artifact.region_id} has an incomplete terrain artifact") from exc
    for name,value in (("region_width_tiles",width),("region_height_tiles",height),("halo_tiles",halo)):
        if isinstance(value,bool) or not isinstance(value,int) or value<1:
            raise BoundaryReconciliationError(f"{name} must be a positive integer")
    if not isinstance(grid,list) or not isinstance(interior,list):
        raise BoundaryReconciliationError("terrain grids must be lists")

    origin_x=artifact.coordinate.x*width
    origin_y=artifact.coordinate.y*height
    expected={(x,y) for y in range(origin_y-halo,origin_y+height+halo)
                      for x in range(origin_x-halo,origin_x+width+halo)}
    result={}
    for tile in grid:
        if not isinstance(tile,dict):
            raise BoundaryReconciliationError("generation grid entries must be objects")
        x,y=tile.get("world_x"),tile.get("world_y")
        if isinstance(x,bool) or not isinstance(x,int) or isinstance(y,bool) or not isinstance(y,int):
            raise BoundaryReconciliationError("generation grid coordinates must be integers")
        key=(x,y)
        if key in result:
            raise BoundaryReconciliationError(f"duplicate generation coordinate: {key}")
        result[key]=tile
    if set(result)!=expected:
        raise BoundaryReconciliationError(
            f"Region {artifact.region_id} generation grid does not match its declared bounds and halo"
        )
    expected_interior=[
        result[(x,y)]
        for y in range(origin_y,origin_y+height)
        for x in range(origin_x,origin_x+width)
    ]
    if canonical_json(interior)!=canonical_json(expected_interior):
        raise BoundaryReconciliationError(
            f"Region {artifact.region_id} interior tiles do not match its generation grid"
        )
    return result,width,height,halo

def reconcile_region_boundary(first: RegionArtifact,second: RegionArtifact)->BoundaryReconciliation:
    """Compare the complete coordinate intersection of two cardinally adjacent halos."""
    if not isinstance(first,RegionArtifact) or not isinstance(second,RegionArtifact):
        raise TypeError("boundary reconciliation requires two RegionArtifact values")
    if first.world_id!=second.world_id: raise BoundaryReconciliationError("cannot reconcile Regions from different worlds")
    if first.region_id==second.region_id: raise BoundaryReconciliationError("cannot reconcile a Region with itself")
    dx=second.coordinate.x-first.coordinate.x; dy=second.coordinate.y-first.coordinate.y
    if abs(dx)+abs(dy)!=1: raise BoundaryReconciliationError("Regions must be cardinally adjacent")
    a,aw,ah,ahalo=_grid(first)
    b,bw,bh,bhalo=_grid(second)
    if (aw,ah,ahalo)!=(bw,bh,bhalo):
        raise BoundaryReconciliationError("adjacent Region artifacts must use identical dimensions and halo widths")
    expected_count=(2*ahalo*(ah+2*ahalo)) if dx else (2*bhalo*(aw+2*bhalo))
    shared=sorted(set(a).intersection(b),key=lambda p:(p[1],p[0]))
    if len(shared)!=expected_count:
        raise BoundaryReconciliationError(
            f"expected {expected_count} shared halo samples, received {len(shared)}"
        )
    samples=[]
    for coord in shared:
        if canonical_json(a[coord])!=canonical_json(b[coord]):
            raise BoundaryReconciliationError(f"boundary mismatch at world tile ({coord[0]}, {coord[1]})")
        samples.append({"world_x":coord[0],"world_y":coord[1],"tile":a[coord]})
    digest=hashlib.sha256(canonical_json(samples).encode("utf-8")).hexdigest()
    axis="x" if dx else "y"
    edge=max(first.coordinate.x,second.coordinate.x) if dx else max(first.coordinate.y,second.coordinate.y)
    ids=sorted((first.region_id,second.region_id))
    return BoundaryReconciliation(world_id=first.world_id,first_region_id=ids[0],
        second_region_id=ids[1],axis=axis,boundary_coordinate=edge,
        shared_sample_count=len(samples),shared_digest=digest)
