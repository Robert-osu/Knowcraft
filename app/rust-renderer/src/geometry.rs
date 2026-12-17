use bytemuck::{Pod, Zeroable};

pub const CHUNK_TILES: u32 = 32;
pub const TILE_SIZE: f32 = 32.0;

#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub struct Vertex {
    pub position: [f32; 2],
    pub color: [f32; 3],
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


/// Decodes the shared JS/WASM chunk ABI: [local_x, local_y, tile_kind, flags].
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

fn color_for_kind(kind: u8) -> [f32; 3] {
    match kind {
        1 => [0.34, 0.36, 0.39], // stone
        2 => [0.18, 0.72, 0.82], // crystal
        _ => [0.30, 0.48, 0.27], // ground placeholder
    }
}

/// Builds a chunk mesh in local world-pixel coordinates.
/// Texture-atlas UVs and per-tile transforms will be added with the asset adapter.
pub fn build_chunk_mesh(tiles: &[TileInstance]) -> Mesh {
    let mut mesh = Mesh {
        vertices: Vec::with_capacity(tiles.len() * 6),
    };
    for tile in tiles {
        let x0 = f32::from(tile.local_x) * TILE_SIZE;
        let y0 = f32::from(tile.local_y) * TILE_SIZE;
        let x1 = x0 + TILE_SIZE;
        let y1 = y0 + TILE_SIZE;
        let color = color_for_kind(tile.tile_kind);
        let corners = [
            [x0, y0], [x1, y0], [x0, y1],
            [x0, y1], [x1, y0], [x1, y1],
        ];
        mesh.vertices.extend(corners.into_iter().map(|position| Vertex {
            position,
            color,
        }));
    }
    mesh
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_tile_produces_two_triangles() {
        let mesh = build_chunk_mesh(&[
            TileInstance { local_x: 0, local_y: 0, tile_kind: 0, flags: 0 },
            TileInstance { local_x: 1, local_y: 0, tile_kind: 1, flags: 0 },
        ]);
        assert_eq!(mesh.vertices.len(), 12);
        assert_eq!(mesh.vertices[0].position, [0.0, 0.0]);
        assert_eq!(mesh.vertices[6].position, [TILE_SIZE, 0.0]);
    }
}
