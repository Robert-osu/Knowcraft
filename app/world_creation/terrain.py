"""Versioned coordinate-hash terrain generator.
ROLE: port the existing client coordinate-hash rock distribution and jittered Voronoi field.
FLOW: GenerationRequest -> absolute-coordinate terrain -> interior + one-tile halo -> artifact.
LEVELS: L1 World Creation; L2 terrain; L3 JS-compatible 32-bit hashes, Voronoi, rocks, crystals.
STATUS: PARTIAL — first terrain/resource-anchor field; no rivers, height, object placement yet.
NEXT: add separately versioned biome/resource stages and explicit profile parameters.
LIMITS: signed 32-bit world coordinates; no global RNG or runtime APIs.
"""
from __future__ import annotations
import hashlib
import json
from typing import Any
from .contracts import GenerationRequest, RegionArtifact

GENERATOR_ID = "knowcraft.terrain.coordinate-hash"
GENERATOR_VERSION = "1"
ARTIFACT_SCHEMA_VERSION = "terrain-region-v1"
HALO_TILES = 1
_REGION_SIZE = 30

class TerrainGenerationError(ValueError):
    """Terrain inputs cannot be represented deterministically."""

def _u32(v: int) -> int: return v & 0xFFFFFFFF
def _i32(v: int) -> int:
    v &= 0xFFFFFFFF
    return v - 0x100000000 if v & 0x80000000 else v
def _imul(a: int, b: int) -> int: return _i32((a & 0xFFFFFFFF) * (b & 0xFFFFFFFF))

def _variation_hash(x: int, y: int, seed: int) -> int:
    value = _i32(_imul(x,374761393)+_imul(y,668265263)+_imul(seed,1442695041))
    value = _imul(value ^ (_u32(value)>>13),1274126177)
    return _u32(_i32(value ^ (_u32(value)>>16)))

def _distribution_hash(x: int, y: int) -> int:
    value = _imul(_i32(x)^0x9E3779B9,0x85EBCA6B)
    value = _i32(value ^ _imul(_i32(y)^0xC2B2AE35,0x27D4EB2F))
    value = _i32(value ^ (_u32(value)>>15))
    value = _imul(value,0x2C1B3C6D)
    return _u32(_i32(value ^ (_u32(value)>>12)))

def _ground_variant(x: int, y: int, seed: int) -> int:
    gx,gy=x//_REGION_SIZE,y//_REGION_SIZE
    nearest=float("inf"); variant=0
    ss=_i32(seed^0x51ED270B); vs=_i32(seed^0x2C9277B5)
    for oy in (-1,0,1):
        for ox in (-1,0,1):
            sx,sy=gx+ox,gy+oy
            h=_variation_hash(sx,sy,ss)
            jx=0.18+((h&0xFFFF)/0xFFFF)*0.64
            jy=0.18+(((h>>16)&0xFFFF)/0xFFFF)*0.64
            dx=x+0.5-(sx+jx)*_REGION_SIZE
            dy=y+0.5-(sy+jy)*_REGION_SIZE
            distance=dx*dx+dy*dy
            if distance<nearest:
                nearest=distance; variant=_variation_hash(sx,sy,vs)%5
    return variant

def _tile_id(x: int,y: int,variant: int) -> str:
    chance=45 if variant==4 else 245
    return "stone-cliff" if _distribution_hash(x,y)%1000<chance else "earth"

def _crystal_candidate(x: int,y: int,seed: int) -> bool:
    roll=_distribution_hash(x,y)%1000
    rock=45 if _ground_variant(x,y,seed)==4 else 245
    return rock<=roll<rock+(235 if rock==45 else 12)

def _crystal_anchor(x: int,y: int,seed: int) -> bool:
    if not _crystal_candidate(x,y,seed): return False
    priority=_distribution_hash(x,y)
    for oy in (-1,0,1):
        for ox in (-1,0,1):
            if not ox and not oy: continue
            nx,ny=x+ox,y+oy
            if not _crystal_candidate(nx,ny,seed): continue
            other=_distribution_hash(nx,ny)
            if other<priority or (other==priority and (ny<y or (ny==y and nx<x))):
                return False
    return True

def _tile(x: int,y: int,seed: int) -> dict[str,Any]:
    variant=_ground_variant(x,y,seed)
    return {"world_x":x,"world_y":y,"ground_variant":variant,
            "tile_id":_tile_id(x,y,variant),"crystal_anchor":_crystal_anchor(x,y,seed)}

def generate_terrain_region(request: GenerationRequest, *, halo_tiles: int=HALO_TILES) -> RegionArtifact:
    """Generate interior tiles and a one-tile coordinate overlap for seam validation."""
    if not isinstance(request,GenerationRequest): raise TypeError("request must be a GenerationRequest")
    if (request.profile.generator_id != GENERATOR_ID
            or request.profile.generator_version != GENERATOR_VERSION):
        raise TerrainGenerationError(
            f"terrain generator requires profile generator {GENERATOR_ID}@{GENERATOR_VERSION}"
        )
    if isinstance(halo_tiles,bool) or not isinstance(halo_tiles,int) or halo_tiles<1:
        raise ValueError("halo_tiles must be a positive integer")
    params=json.loads(request.profile.parameters_json)
    if params:
        raise TerrainGenerationError(
            "terrain generator v1 does not accept Region-local parameters; "
            "the shared terrain field is derived only from WorldDefinition.world_seed"
        )
    seed_value=int.from_bytes(
        hashlib.sha256(
            f"{GENERATOR_ID}@{GENERATOR_VERSION}:{request.world_seed}".encode("ascii")
        ).digest()[:4],
        "big",
        signed=False,
    )
    seed=_i32(seed_value)
    ox=request.region.coordinate.x*request.region_width_tiles
    oy=request.region.coordinate.y*request.region_height_tiles
    minx,miny=ox-halo_tiles,oy-halo_tiles
    maxx,maxy=ox+request.region_width_tiles+halo_tiles-1,oy+request.region_height_tiles+halo_tiles-1
    if any(v<-(2**31) or v>2**31-1 for v in (minx,miny,maxx,maxy)):
        raise TerrainGenerationError("world tile coordinates exceed signed 32-bit generator range")
    grid=[_tile(x,y,seed) for y in range(miny,maxy+1) for x in range(minx,maxx+1)]
    interior=[t for t in grid if ox<=t["world_x"]<ox+request.region_width_tiles
              and oy<=t["world_y"]<oy+request.region_height_tiles]
    return RegionArtifact.create(request=request,schema_version=ARTIFACT_SCHEMA_VERSION,payload={
        "generator_id":GENERATOR_ID,"generator_version":GENERATOR_VERSION,
        "region_width_tiles":request.region_width_tiles,
        "region_height_tiles":request.region_height_tiles,"halo_tiles":halo_tiles,
        "terrain_seed":seed_value,"tiles":interior,"generation_grid":grid,
    })
