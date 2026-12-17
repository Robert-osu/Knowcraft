use bytemuck::{Pod, Zeroable};

pub const CHUNK_TILES: u32 = 32;
pub const TILE_SIZE: f32 = 32.0;

#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub struct Vertex {
    pub position: [f32; 2],
    pub uv: [f32; 2],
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
            }
        }));
    }
    Ok(mesh)
}

#[cfg(test)]
mod tests {
    use super::*;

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
