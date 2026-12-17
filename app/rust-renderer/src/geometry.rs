use bytemuck::{Pod, Zeroable};

pub const CHUNK_TILES: u32 = 32;
pub const TILE_SIZE: f32 = 32.0;

#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub struct Vertex {
    pub position: [f32; 2],
    pub uv: [f32; 2],
    pub color: [f32; 4],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TileInstance {
    pub local_x: u8,
    pub local_y: u8,
    pub tile_kind: u8,
    pub flags: u8,
}

#[derive(Clone, Debug, Default)]
pub struct Mesh {
    pub vertices: Vec<Vertex>,
}

#[derive(Clone, Debug, Default)]
pub struct SceneMesh {
    pub ground: Mesh,
    pub shadows: Mesh,
    pub drawables: Mesh,
}

/// Shared JS/WASM ABI: [local_x, local_y, tile_kind, flags] per tile.
pub fn decode_tile_records(bytes: &[u8]) -> Result<Vec<TileInstance>, &'static str> {
    if bytes.len() % 4 != 0 {
        return Err("Tile chunk data length must be divisible by four");
    }
    let mut tiles = Vec::with_capacity(bytes.len() / 4);
    for record in bytes.chunks_exact(4) {
        if u32::from(record[0]) >= CHUNK_TILES || u32::from(record[1]) >= CHUNK_TILES {
            return Err("Tile coordinates must be inside the 32x32 chunk");
        }
        tiles.push(TileInstance {
            local_x: record[0],
            local_y: record[1],
            tile_kind: record[2],
            flags: record[3],
        });
    }
    Ok(tiles)
}

fn transformed_uv(mut u: f32, v: f32, flags: u8) -> [f32; 2] {
    if flags & 4 != 0 {
        u = 1.0 - u;
    }
    match flags & 3 {
        1 => [1.0 - v, u],
        2 => [1.0 - u, 1.0 - v],
        3 => [v, 1.0 - u],
        _ => [u, v],
    }
}

/// Builds local chunk geometry with atlas UVs and deterministic tile transforms.
pub fn build_chunk_mesh(tiles: &[TileInstance], atlas_rects: &[f32]) -> Result<Mesh, &'static str> {
    if atlas_rects.len() % 4 != 0 {
        return Err("Texture atlas rectangles must contain four floats each");
    }
    let mut mesh = Mesh {
        vertices: Vec::with_capacity(tiles.len() * 6),
    };
    for tile in tiles {
        let atlas_index = usize::from(tile.tile_kind);
        let rect_offset = atlas_index * 4;
        if rect_offset + 3 >= atlas_rects.len() {
            return Err("Tile kind does not have a texture atlas rectangle");
        }
        let u0 = atlas_rects[rect_offset];
        let v0 = atlas_rects[rect_offset + 1];
        let u1 = atlas_rects[rect_offset + 2];
        let v1 = atlas_rects[rect_offset + 3];
        let x0 = f32::from(tile.local_x) * TILE_SIZE;
        let y0 = f32::from(tile.local_y) * TILE_SIZE;
        let x1 = x0 + TILE_SIZE;
        let y1 = y0 + TILE_SIZE;
        let corners = [
            ([x0, y0], [0.0, 0.0]),
            ([x1, y0], [1.0, 0.0]),
            ([x0, y1], [0.0, 1.0]),
            ([x0, y1], [0.0, 1.0]),
            ([x1, y0], [1.0, 0.0]),
            ([x1, y1], [1.0, 1.0]),
        ];
        mesh.vertices.extend(corners.into_iter().map(|(position, local_uv)| {
            let uv = transformed_uv(local_uv[0], local_uv[1], tile.flags);
            Vertex {
                position,
                uv: [
                    u0 + (u1 - u0) * uv[0],
                    v0 + (v1 - v0) * uv[1],
                ],
                color: [1.0, 1.0, 1.0, 1.0],
            }
        }));
    }
    Ok(mesh)
}


#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SceneTileInstance {
    pub local_x: u8,
    pub local_y: u8,
    pub tile_kind: u8,
    pub flags: u8,
    pub elevation: u8,
    pub lower_elevation: u8,
}

/// Scene ABI: [x, y, kind, variation, elevation_px, lower_elevation_px].
pub fn decode_scene_records(bytes: &[u8]) -> Result<Vec<SceneTileInstance>, &'static str> {
    if bytes.len() % 6 != 0 {
        return Err("Scene chunk data length must be divisible by six");
    }
    let mut tiles = Vec::with_capacity(bytes.len() / 6);
    for record in bytes.chunks_exact(6) {
        if u32::from(record[0]) >= CHUNK_TILES || u32::from(record[1]) >= CHUNK_TILES {
            return Err("Scene tile coordinates must be inside the 32x32 chunk");
        }
        tiles.push(SceneTileInstance {
            local_x: record[0], local_y: record[1], tile_kind: record[2],
            flags: record[3], elevation: record[4], lower_elevation: record[5],
        });
    }
    Ok(tiles)
}

fn append_quad(
    mesh: &mut Mesh,
    positions: [[f32; 2]; 4],
    uv_rect: [f32; 4],
    flags: u8,
) {
    append_quad_tinted(mesh, positions, uv_rect, flags, [1.0, 1.0, 1.0, 1.0]);
}

fn append_quad_tinted(
    mesh: &mut Mesh,
    positions: [[f32; 2]; 4],
    uv_rect: [f32; 4],
    flags: u8,
    color: [f32; 4],
) {
    let corners = [
        (positions[0], [0.0, 0.0]), (positions[1], [1.0, 0.0]),
        (positions[2], [0.0, 1.0]), (positions[2], [0.0, 1.0]),
        (positions[1], [1.0, 0.0]), (positions[3], [1.0, 1.0]),
    ];
    mesh.vertices.extend(corners.into_iter().map(|(position, local_uv)| {
        let uv = transformed_uv(local_uv[0], local_uv[1], flags);
        Vertex {
            position,
            uv: [
                uv_rect[0] + (uv_rect[2] - uv_rect[0]) * uv[0],
                uv_rect[1] + (uv_rect[3] - uv_rect[1]) * uv[1],
            ],
            color,
        }
    }));
}

/// Builds terrain, elevated cliff tops/faces, and oversized crystal props.
/// Shadow geometry is intentionally a separate pass and is not included here.
pub fn build_scene_mesh(
    tiles: &[SceneTileInstance],
    atlas_rects: &[f32],
) -> Result<Mesh, &'static str> {
    if atlas_rects.len() % 4 != 0 {
        return Err("Texture atlas rectangles must contain four floats each");
    }
    let rect_for = |kind: u8| -> Result<[f32; 4], &'static str> {
        let offset = usize::from(kind) * 4;
        if offset + 3 >= atlas_rects.len() {
            return Err("Scene tile kind does not have a texture atlas rectangle");
        }
        Ok([atlas_rects[offset], atlas_rects[offset + 1],
            atlas_rects[offset + 2], atlas_rects[offset + 3]])
    };
    let mut mesh = SceneMesh::default();

    // Ground is rendered first, matching the Canvas renderer's terrain pass.
    for tile in tiles.iter().filter(|tile| tile.tile_kind == 0) {
        let x = f32::from(tile.local_x) * TILE_SIZE;
        let y = f32::from(tile.local_y) * TILE_SIZE;
        append_quad(&mut mesh.ground, [[x, y], [x + TILE_SIZE, y],
            [x, y + TILE_SIZE], [x + TILE_SIZE, y + TILE_SIZE]],
            rect_for(tile.tile_kind)?, tile.flags);
    }

    // Cast layered, deterministic diagonal silhouettes onto the ground.
    // This mirrors the Canvas renderer's five crisp offset passes.
    let earth_rect = rect_for(0)?;
    for tile in tiles.iter().filter(|tile| tile.tile_kind == 1 && tile.elevation > 0) {
        let x = f32::from(tile.local_x) * TILE_SIZE;
        let y = f32::from(tile.local_y) * TILE_SIZE;
        let elevation = f32::from(tile.elevation);
        for step in (1_u8..=5).rev() {
            let alpha = 0.035 + f32::from(6 - step) * 0.018;
            let shadow_x = x + elevation * 0.48 + f32::from(step) * TILE_SIZE * 0.13;
            let shadow_y = y - elevation * 0.28 - f32::from(step) * TILE_SIZE * 0.075;
            append_quad_tinted(&mut mesh.shadows,
                [[shadow_x, shadow_y], [shadow_x + TILE_SIZE, shadow_y],
                 [shadow_x, shadow_y + TILE_SIZE],
                 [shadow_x + TILE_SIZE, shadow_y + TILE_SIZE]],
                earth_rect, 0, [0.09, 0.10, 0.125, alpha]);
        }
    }

    // Depth-sort elevated rocks and props by their ground contact row.
    let mut drawables: Vec<_> = tiles.iter()
        .filter(|tile| tile.tile_kind == 1 || tile.tile_kind == 2)
        .collect();
    drawables.sort_by_key(|tile| {
        let depth_fraction = if tile.tile_kind == 1 { 43 } else { 50 };
        (u16::from(tile.local_y) * 100 + depth_fraction, tile.local_x)
    });

    for tile in drawables {
        let x = f32::from(tile.local_x) * TILE_SIZE;
        let y = f32::from(tile.local_y) * TILE_SIZE;
        let rect = rect_for(tile.tile_kind)?;
        if tile.tile_kind == 1 {
            let elevation = f32::from(tile.elevation);
            let lower = f32::from(tile.lower_elevation).min(elevation);
            if elevation > 0.0 {
                // Visible front face: crop the lower 38% of the rock texture.
                if elevation > lower {
                    let face_rect = [rect[0], rect[1] + (rect[3] - rect[1]) * 0.62,
                        rect[2], rect[3]];
                    append_quad(&mut mesh.drawables,
                        [[x, y - elevation], [x + TILE_SIZE, y - elevation],
                         [x, y - lower], [x + TILE_SIZE, y - lower]],
                        face_rect, tile.flags);
                }
                // The Canvas renderer tiles the 128px rock texture at
                // its native world scale, so each 32px cell samples one quarter.
                // Chunk origins are 32-tile aligned and therefore preserve phase.
                let phase_x = f32::from(tile.local_x % 4) * 0.25;
                let phase_y = f32::from(tile.local_y % 4) * 0.25;
                let top_rect = [
                    rect[0] + (rect[2] - rect[0]) * phase_x,
                    rect[1] + (rect[3] - rect[1]) * phase_y,
                    rect[0] + (rect[2] - rect[0]) * (phase_x + 0.25),
                    rect[1] + (rect[3] - rect[1]) * (phase_y + 0.25),
                ];
                append_quad(&mut mesh.drawables,
                    [[x, y - elevation], [x + TILE_SIZE, y - elevation],
                     [x, y + TILE_SIZE - elevation],
                     [x + TILE_SIZE, y + TILE_SIZE - elevation]],
                    top_rect, 0);
            }
        } else {
            // Crystal definition: 56x60 px, centered on its tile, base-aligned.
            let width = 56.0;
            let height = 60.0;
            let left = x + (TILE_SIZE - width) * 0.5;
            let top = y + TILE_SIZE - height;
            append_quad(&mut mesh,
                [[left, top], [left + width, top],
                 [left, top + height], [left + width, top + height]],
                rect, 0);
        }
    }
    Ok(mesh)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scene_mesh_builds_cliff_faces_tops_and_crystal_props() {
        let rects = [0.0, 0.0, 0.33, 1.0, 0.33, 0.0, 0.66, 1.0, 0.66, 0.0, 1.0, 1.0];
        let tiles = [
            SceneTileInstance { local_x: 0, local_y: 0, tile_kind: 0, flags: 0, elevation: 0, lower_elevation: 0 },
            SceneTileInstance { local_x: 1, local_y: 0, tile_kind: 1, flags: 0, elevation: 23, lower_elevation: 0 },
            SceneTileInstance { local_x: 2, local_y: 0, tile_kind: 2, flags: 0, elevation: 0, lower_elevation: 0 },
        ];
        let mesh = build_scene_mesh(&tiles, &rects).unwrap();
        // Earth: 6, five shadow layers: 30, cliff face + top: 12,
        // crystal prop: 6 vertices.
        assert_eq!(mesh.ground.vertices.len(), 6);
        assert_eq!(mesh.shadows.vertices.len(), 30);
        assert_eq!(mesh.drawables.vertices.len(), 18);
        assert!((mesh.shadows.vertices[0].color[3] - 0.053).abs() < 1e-6);
        assert_eq!(mesh.drawables.vertices[0].position, [TILE_SIZE, -23.0]);
        assert_eq!(mesh.drawables.vertices[6].position, [TILE_SIZE, -23.0]);
        assert_eq!(mesh.drawables.vertices[12].position, [2.0 * TILE_SIZE - 12.0, -28.0]);
    }

    #[test]
    fn scene_records_validate_six_byte_layout() {
        let decoded = decode_scene_records(&[1, 2, 1, 5, 23, 0]).unwrap();
        assert_eq!(decoded[0].elevation, 23);
        assert_eq!(decoded[0].lower_elevation, 0);
        assert!(decode_scene_records(&[0, 0, 0, 0, 0]).is_err());
        assert!(decode_scene_records(&[32, 0, 0, 0, 0, 0]).is_err());
    }

    #[test]
    fn each_tile_produces_two_textured_triangles() {
        let mesh = build_chunk_mesh(&[
            TileInstance { local_x: 0, local_y: 0, tile_kind: 0, flags: 0 },
            TileInstance { local_x: 1, local_y: 0, tile_kind: 1, flags: 0 },
        ], &[0.0, 0.0, 0.5, 1.0, 0.5, 0.0, 1.0, 1.0]).unwrap();
        assert_eq!(mesh.vertices.len(), 12);
        assert_eq!(mesh.vertices[0].position, [0.0, 0.0]);
        assert_eq!(mesh.vertices[0].uv, [0.0, 0.0]);
        assert_eq!(mesh.vertices[6].position, [TILE_SIZE, 0.0]);
        assert_eq!(mesh.vertices[6].uv, [0.5, 0.0]);
    }

    #[test]
    fn decodes_shared_tile_record_format() {
        let tiles = decode_tile_records(&[3, 4, 2, 5]).unwrap();
        assert_eq!(tiles, vec![TileInstance { local_x: 3, local_y: 4, tile_kind: 2, flags: 5 }]);
    }

    #[test]
    fn rejects_invalid_records_and_missing_atlas_rects() {
        assert!(decode_tile_records(&[0, 0, 1]).is_err());
        assert!(decode_tile_records(&[32, 0, 1, 0]).is_err());
        let tile = TileInstance { local_x: 0, local_y: 0, tile_kind: 2, flags: 0 };
        assert!(build_chunk_mesh(&[tile], &[0.0, 0.0, 1.0]).is_err());
        assert!(build_chunk_mesh(&[tile], &[0.0, 0.0, 1.0, 1.0]).is_err());
    }

    #[test]
    fn variation_flags_rotate_and_flip_uvs() {
        assert_eq!(transformed_uv(0.0, 0.0, 0), [0.0, 0.0]);
        assert_eq!(transformed_uv(0.0, 0.0, 1), [1.0, 0.0]);
        assert_eq!(transformed_uv(0.0, 0.0, 4), [1.0, 0.0]);
    }
}
