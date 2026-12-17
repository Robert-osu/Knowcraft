use bytemuck::{Pod, Zeroable};

#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub struct CameraUniform {
    /// scale_x, scale_y, offset_x, offset_y
    pub world_to_clip: [f32; 4],
}

impl CameraUniform {
    pub fn fit_viewport(world_left: f32, world_top: f32, world_width: f32, world_height: f32) -> Self {
        let safe_width = world_width.max(1.0);
        let safe_height = world_height.max(1.0);
        let scale_x = 2.0 / safe_width;
        let scale_y = -2.0 / safe_height;
        Self {
            world_to_clip: [
                scale_x,
                scale_y,
                -1.0 - world_left * scale_x,
                1.0 - world_top * scale_y,
            ],
        }
    }

    pub fn fit_world(world_width: f32, world_height: f32) -> Self {
        let safe_width = world_width.max(1.0);
        let safe_height = world_height.max(1.0);
        Self {
            world_to_clip: [
                2.0 / safe_width,
                -2.0 / safe_height,
                -1.0,
                1.0,
            ],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn viewport_origin_maps_to_top_left_clip_corner() {
        let camera = CameraUniform::fit_viewport(320.0, -64.0, 640.0, 480.0);
        let [sx, sy, ox, oy] = camera.world_to_clip;
        assert!((320.0 * sx + ox + 1.0).abs() < f32::EPSILON);
        assert!((-64.0 * sy + oy - 1.0).abs() < f32::EPSILON);
        assert!((960.0 * sx + ox - 1.0).abs() < f32::EPSILON);
        assert!((416.0 * sy + oy + 1.0).abs() < f32::EPSILON);
    }

    #[test]
    fn world_bounds_map_to_clip_bounds() {
        let camera = CameraUniform::fit_world(1024.0, 1024.0);
        let [sx, sy, ox, oy] = camera.world_to_clip;
        assert!((0.0 * sx + ox + 1.0).abs() < f32::EPSILON);
        assert!((1024.0 * sx + ox - 1.0).abs() < f32::EPSILON);
        assert!((0.0 * sy + oy - 1.0).abs() < f32::EPSILON);
        assert!((1024.0 * sy + oy + 1.0).abs() < f32::EPSILON);
    }
}
