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
