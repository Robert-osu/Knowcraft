use std::collections::HashMap;

use crate::geometry::{build_chunk_mesh, Mesh, TileInstance};

#[derive(Clone, Debug, Default)]
pub struct ChunkCache {
    chunks: HashMap<(i32, i32), CachedChunk>,
}

#[derive(Clone, Debug)]
struct CachedChunk {
    revision: u64,
    mesh: Mesh,
}

impl ChunkCache {
    /// Returns true only when the chunk data changed and its mesh was rebuilt.
    pub fn upsert(
        &mut self,
        x: i32,
        y: i32,
        revision: u64,
        tiles: &[TileInstance],
        atlas_rects: &[f32],
    ) -> Result<bool, &'static str> {
        if self.chunks.get(&(x, y)).is_some_and(|entry| entry.revision == revision) {
            return Ok(false);
        }
        let mesh = build_chunk_mesh(tiles, atlas_rects)?;
        self.chunks.insert((x, y), CachedChunk { revision, mesh });
        Ok(true)
    }

    pub fn remove(&mut self, x: i32, y: i32) -> bool {
        self.chunks.remove(&(x, y)).is_some()
    }

    pub fn mesh(&self, x: i32, y: i32) -> Option<&Mesh> {
        self.chunks.get(&(x, y)).map(|entry| &entry.mesh)
    }

    pub fn len(&self) -> usize {
        self.chunks.len()
    }

    pub fn is_empty(&self) -> bool {
        self.chunks.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unchanged_revision_does_not_rebuild_chunk() {
        let mut cache = ChunkCache::default();
        let tiles = [TileInstance { local_x: 0, local_y: 0, tile_kind: 0, flags: 0 }];
        let atlas = [0.0, 0.0, 1.0, 1.0];
        assert!(cache.upsert(2, -1, 7, &tiles, &atlas).unwrap());
        assert!(!cache.upsert(2, -1, 7, &[], &atlas).unwrap());
        assert_eq!(cache.mesh(2, -1).unwrap().vertices.len(), 6);
        assert!(cache.remove(2, -1));
        assert!(cache.is_empty());
    }

    #[test]
    fn invalid_atlas_does_not_replace_existing_chunk() {
        let mut cache = ChunkCache::default();
        let tiles = [TileInstance { local_x: 0, local_y: 0, tile_kind: 0, flags: 0 }];
        assert!(cache.upsert(0, 0, 1, &tiles, &[0.0, 0.0, 1.0, 1.0]).unwrap());
        assert!(cache.upsert(0, 0, 2, &tiles, &[]).is_err());
        assert_eq!(cache.mesh(0, 0).unwrap().vertices.len(), 6);
    }
}
