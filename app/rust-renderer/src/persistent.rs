use std::collections::HashMap;

use wasm_bindgen::prelude::*;
use wgpu::util::DeviceExt;

use crate::camera::CameraUniform;
use crate::geometry::{build_chunk_mesh, build_scene_mesh, decode_scene_records, decode_tile_records, Mesh, Vertex, CHUNK_TILES, TILE_SIZE};

const SHADER: &str = include_str!("shaders/world.wgsl");
const VERTEX_ATTRIBUTES: [wgpu::VertexAttribute; 3] =
    wgpu::vertex_attr_array![0 => Float32x2, 1 => Float32x2, 2 => Float32x4];
const MAX_GPU_CHUNKS: usize = 256;

struct GpuChunk {
    revision: u32,
    vertex_buffer: wgpu::Buffer,
    vertex_count: u32,
    shadow_buffer: wgpu::Buffer,
    shadow_count: u32,
    drawable_buffer: wgpu::Buffer,
    drawable_count: u32,
    last_used: u64,
}


fn upload_vertex_buffer(device: &wgpu::Device, label: &str, mesh: &Mesh) -> wgpu::Buffer {
    if mesh.vertices.is_empty() {
        device.create_buffer(&wgpu::BufferDescriptor {
            label: Some(label),
            size: 4,
            usage: wgpu::BufferUsages::VERTEX,
            mapped_at_creation: false,
        })
    } else {
        device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some(label),
            contents: bytemuck::cast_slice(&mesh.vertices),
            usage: wgpu::BufferUsages::VERTEX,
        })
    }
}

/// Long-lived WebGPU renderer. Device, atlas, pipeline and chunk buffers survive
/// between JS calls; only chunks whose revision changes are uploaded again.
#[wasm_bindgen]
pub struct WebGpuRenderer {
    canvas: web_sys::HtmlCanvasElement,
    surface: wgpu::Surface<'static>,
    device: wgpu::Device,
    queue: wgpu::Queue,
    surface_config: wgpu::SurfaceConfiguration,
    pipeline: wgpu::RenderPipeline,
    camera_buffer: wgpu::Buffer,
    camera_bind_group: wgpu::BindGroup,
    _atlas_texture: wgpu::Texture,
    atlas_bind_group: wgpu::BindGroup,
    atlas_rects: Vec<f32>,
    chunks: HashMap<(i32, i32), GpuChunk>,
    use_clock: u64,
}

#[wasm_bindgen]
impl WebGpuRenderer {
    #[wasm_bindgen(js_name = create)]
    pub async fn create(
        canvas_id: &str,
        atlas_pixels: &[u8],
        atlas_width: u32,
        atlas_height: u32,
        atlas_rects: &[f32],
    ) -> Result<WebGpuRenderer, JsValue> {
        if atlas_width == 0 || atlas_height == 0 {
            return Err(JsValue::from_str("Texture atlas dimensions must be positive"));
        }
        let expected_bytes = (atlas_width as usize)
            .checked_mul(atlas_height as usize)
            .and_then(|pixels| pixels.checked_mul(4))
            .ok_or_else(|| JsValue::from_str("Texture atlas dimensions overflow"))?;
        if atlas_pixels.len() != expected_bytes {
            return Err(JsValue::from_str("Texture atlas pixel buffer has an invalid length"));
        }
        if atlas_rects.is_empty() || atlas_rects.len() % 4 != 0 {
            return Err(JsValue::from_str("Texture atlas rectangles must contain four floats each"));
        }

        let window = web_sys::window().ok_or_else(|| JsValue::from_str("Window is unavailable"))?;
        let document = window.document().ok_or_else(|| JsValue::from_str("Document is unavailable"))?;
        let element = document.get_element_by_id(canvas_id)
            .ok_or_else(|| JsValue::from_str("WebGPU canvas was not found"))?;
        let canvas = element.dyn_into::<web_sys::HtmlCanvasElement>()
            .map_err(|_| JsValue::from_str("The selected element is not a canvas"))?;

        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor {
            backends: wgpu::Backends::BROWSER_WEBGPU,
            ..Default::default()
        });
        let surface = instance
            .create_surface(wgpu::SurfaceTarget::Canvas(canvas.clone()))
            .map_err(|error| JsValue::from_str(&format!("Could not create WebGPU surface: {error}")))?;
        let adapter = instance
            .request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::HighPerformance,
                compatible_surface: Some(&surface),
                force_fallback_adapter: false,
            })
            .await
            .ok_or_else(|| JsValue::from_str("No compatible WebGPU adapter was found"))?;
        let (device, queue) = adapter
            .request_device(&wgpu::DeviceDescriptor {
                label: Some("Knowcraft persistent WebGPU device"),
                required_features: wgpu::Features::empty(),
                required_limits: wgpu::Limits::downlevel_defaults(),
                memory_hints: wgpu::MemoryHints::MemoryUsage,
            }, None)
            .await
            .map_err(|error| JsValue::from_str(&format!("Could not request WebGPU device: {error}")))?;

        let capabilities = surface.get_capabilities(&adapter);
        let format = capabilities.formats.iter().copied()
            .find(wgpu::TextureFormat::is_srgb)
            .or_else(|| capabilities.formats.first().copied())
            .ok_or_else(|| JsValue::from_str("WebGPU surface exposes no supported format"))?;
        let surface_config = wgpu::SurfaceConfiguration {
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            format,
            width: canvas.width().max(1),
            height: canvas.height().max(1),
            present_mode: wgpu::PresentMode::Fifo,
            alpha_mode: capabilities.alpha_modes[0],
            view_formats: vec![],
            desired_maximum_frame_latency: 2,
        };
        surface.configure(&device, &surface_config);

        let atlas_texture = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Knowcraft persistent world atlas"),
            size: wgpu::Extent3d { width: atlas_width, height: atlas_height, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8UnormSrgb,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &atlas_texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            atlas_pixels,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(atlas_width * 4),
                rows_per_image: Some(atlas_height),
            },
            wgpu::Extent3d { width: atlas_width, height: atlas_height, depth_or_array_layers: 1 },
        );
        let atlas_view = atlas_texture.create_view(&Default::default());
        let atlas_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("Knowcraft pixel-art sampler"),
            mag_filter: wgpu::FilterMode::Nearest,
            min_filter: wgpu::FilterMode::Nearest,
            mipmap_filter: wgpu::FilterMode::Nearest,
            ..Default::default()
        });

        let camera = CameraUniform::fit_viewport(0.0, 0.0, 1024.0, 1024.0);
        let camera_buffer = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("Knowcraft persistent camera uniform"),
            contents: bytemuck::bytes_of(&camera),
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        });

        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Knowcraft persistent world shader"),
            source: wgpu::ShaderSource::Wgsl(SHADER.into()),
        });
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("Knowcraft persistent world pipeline"),
            layout: None,
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs_main"),
                compilation_options: Default::default(),
                buffers: &[wgpu::VertexBufferLayout {
                    array_stride: std::mem::size_of::<Vertex>() as wgpu::BufferAddress,
                    step_mode: wgpu::VertexStepMode::Vertex,
                    attributes: &VERTEX_ATTRIBUTES,
                }],
            },
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs_main"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format,
                    blend: Some(wgpu::BlendState::ALPHA_BLENDING),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            multiview: None,
            cache: None,
        });

        let camera_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Knowcraft persistent camera bind group"),
            layout: &pipeline.get_bind_group_layout(0),
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: camera_buffer.as_entire_binding(),
            }],
        });
        let atlas_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Knowcraft persistent atlas bind group"),
            layout: &pipeline.get_bind_group_layout(1),
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&atlas_view) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&atlas_sampler) },
            ],
        });

        Ok(WebGpuRenderer {
            canvas,
            surface,
            device,
            queue,
            surface_config,
            pipeline,
            camera_buffer,
            camera_bind_group,
            _atlas_texture: atlas_texture,
            atlas_bind_group,
            atlas_rects: atlas_rects.to_vec(),
            chunks: HashMap::new(),
            use_clock: 0,
        })
    }

    #[wasm_bindgen(js_name = upsertChunk)]
    pub fn upsert_chunk(
        &mut self,
        chunk_x: i32,
        chunk_y: i32,
        revision: u32,
        tile_records: &[u8],
    ) -> Result<bool, JsValue> {
        self.use_clock = self.use_clock.wrapping_add(1);
        if let Some(chunk) = self.chunks.get_mut(&(chunk_x, chunk_y)) {
            if chunk.revision == revision {
                chunk.last_used = self.use_clock;
                return Ok(false);
            }
        }
        let is_new_chunk = !self.chunks.contains_key(&(chunk_x, chunk_y));
        let tiles = decode_tile_records(tile_records)
            .map_err(|error| JsValue::from_str(error))?;
        let mut mesh = build_chunk_mesh(&tiles, &self.atlas_rects)
            .map_err(|error| JsValue::from_str(error))?;
        let world_offset_x = chunk_x as f32 * CHUNK_TILES as f32 * TILE_SIZE;
        let world_offset_y = chunk_y as f32 * CHUNK_TILES as f32 * TILE_SIZE;
        for vertex in &mut mesh.vertices {
            vertex.position[0] += world_offset_x;
            vertex.position[1] += world_offset_y;
        }
        let vertex_count = mesh.vertices.len() as u32;
        let vertex_buffer = upload_vertex_buffer(&self.device, "Knowcraft cached terrain chunk buffer", &mesh);
        let empty_mesh = Mesh::default();
        let shadow_buffer = upload_vertex_buffer(&self.device, "Knowcraft empty shadow chunk buffer", &empty_mesh);
        let drawable_buffer = upload_vertex_buffer(&self.device, "Knowcraft empty drawable chunk buffer", &empty_mesh);
        if is_new_chunk && self.chunks.len() >= MAX_GPU_CHUNKS {
            if let Some(oldest_key) = self.chunks.iter()
                .min_by_key(|(_, chunk)| chunk.last_used)
                .map(|(key, _)| *key) {
                self.chunks.remove(&oldest_key);
            }
        }
        self.chunks.insert((chunk_x, chunk_y), GpuChunk {
            revision,
            vertex_buffer,
            vertex_count,
            shadow_buffer,
            shadow_count: 0,
            drawable_buffer,
            drawable_count: 0,
            last_used: self.use_clock,
        });
        Ok(true)
    }


    /// Uploads a full scene chunk containing ground, elevated rock faces/tops,
    /// and oversized crystal props. The six-byte record ABI is revision-aware.
    #[wasm_bindgen(js_name = upsertSceneChunk)]
    pub fn upsert_scene_chunk(
        &mut self,
        chunk_x: i32,
        chunk_y: i32,
        revision: u32,
        scene_records: &[u8],
    ) -> Result<bool, JsValue> {
        self.use_clock = self.use_clock.wrapping_add(1);
        if let Some(chunk) = self.chunks.get_mut(&(chunk_x, chunk_y)) {
            if chunk.revision == revision {
                chunk.last_used = self.use_clock;
                return Ok(false);
            }
        }
        let is_new_chunk = !self.chunks.contains_key(&(chunk_x, chunk_y));
        let tiles = decode_scene_records(scene_records)
            .map_err(|error| JsValue::from_str(error))?;
        let mut mesh = build_scene_mesh(&tiles, &self.atlas_rects)
            .map_err(|error| JsValue::from_str(error))?;
        let world_offset_x = chunk_x as f32 * CHUNK_TILES as f32 * TILE_SIZE;
        let world_offset_y = chunk_y as f32 * CHUNK_TILES as f32 * TILE_SIZE;
        for vertex in &mut mesh.ground.vertices {
            vertex.position[0] += world_offset_x;
            vertex.position[1] += world_offset_y;
        }
        for vertex in &mut mesh.shadows.vertices {
            vertex.position[0] += world_offset_x;
            vertex.position[1] += world_offset_y;
        }
        for vertex in &mut mesh.drawables.vertices {
            vertex.position[0] += world_offset_x;
            vertex.position[1] += world_offset_y;
        }
        let vertex_count = mesh.ground.vertices.len() as u32;
        let shadow_count = mesh.shadows.vertices.len() as u32;
        let drawable_count = mesh.drawables.vertices.len() as u32;
        let vertex_buffer = upload_vertex_buffer(&self.device, "Knowcraft scene ground chunk buffer", &mesh.ground);
        let shadow_buffer = upload_vertex_buffer(&self.device, "Knowcraft scene shadow chunk buffer", &mesh.shadows);
        let drawable_buffer = upload_vertex_buffer(&self.device, "Knowcraft scene drawable chunk buffer", &mesh.drawables);
        if is_new_chunk && self.chunks.len() >= MAX_GPU_CHUNKS {
            if let Some(oldest_key) = self.chunks.iter()
                .min_by_key(|(_, chunk)| chunk.last_used)
                .map(|(key, _)| *key) {
                self.chunks.remove(&oldest_key);
            }
        }
        self.chunks.insert((chunk_x, chunk_y), GpuChunk {
            revision, vertex_buffer, vertex_count, shadow_buffer, shadow_count,
            drawable_buffer, drawable_count, last_used: self.use_clock,
        });
        Ok(true)
    }

    #[wasm_bindgen(js_name = removeChunk)]
    pub fn remove_chunk(&mut self, chunk_x: i32, chunk_y: i32) -> bool {
        self.chunks.remove(&(chunk_x, chunk_y)).is_some()
    }

    #[wasm_bindgen(js_name = render)]
    pub fn render(
        &mut self,
        world_left: f32,
        world_top: f32,
        world_width: f32,
        world_height: f32,
    ) -> Result<(), JsValue> {
        let width = self.canvas.width().max(1);
        let height = self.canvas.height().max(1);
        if self.surface_config.width != width || self.surface_config.height != height {
            self.surface_config.width = width;
            self.surface_config.height = height;
            self.surface.configure(&self.device, &self.surface_config);
        }
        let camera = CameraUniform::fit_viewport(world_left, world_top, world_width, world_height);
        self.queue.write_buffer(&self.camera_buffer, 0, bytemuck::bytes_of(&camera));

        let view_right = world_left + world_width.max(1.0);
        let view_bottom = world_top + world_height.max(1.0);
        self.use_clock = self.use_clock.wrapping_add(1);

        let frame = self.surface.get_current_texture()
            .map_err(|error| JsValue::from_str(&format!("Could not acquire WebGPU frame: {error}")))?;
        let view = frame.texture.create_view(&Default::default());
        let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("Knowcraft persistent world encoder"),
        });
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("Knowcraft persistent world pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color { r: 0.055, g: 0.075, b: 0.13, a: 1.0 }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
            });
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, &self.camera_bind_group, &[]);
            pass.set_bind_group(1, &self.atlas_bind_group, &[]);
            // Collect visible chunks in stable world order. Draw each render
            // layer globally so a neighboring chunk's ground cannot cover a
            // prop or shadow that overhangs its owner.
            let mut chunk_keys: Vec<_> = self.chunks.keys().copied().collect();
            chunk_keys.sort_unstable_by_key(|(chunk_x, chunk_y)| (*chunk_y, *chunk_x));
            const DRAWABLE_OVERHANG: f32 = 64.0;
            let mut visible_keys = Vec::with_capacity(chunk_keys.len());
            for (chunk_x, chunk_y) in chunk_keys {
                let chunk_left = chunk_x as f32 * CHUNK_TILES as f32 * TILE_SIZE;
                let chunk_top = chunk_y as f32 * CHUNK_TILES as f32 * TILE_SIZE;
                let chunk_right = chunk_left + CHUNK_TILES as f32 * TILE_SIZE;
                let chunk_bottom = chunk_top + CHUNK_TILES as f32 * TILE_SIZE;
                if chunk_right + DRAWABLE_OVERHANG <= world_left ||
                    chunk_left - DRAWABLE_OVERHANG >= view_right ||
                    chunk_bottom + DRAWABLE_OVERHANG <= world_top ||
                    chunk_top - DRAWABLE_OVERHANG >= view_bottom {
                    continue;
                }
                if let Some(chunk) = self.chunks.get_mut(&(chunk_x, chunk_y)) {
                    chunk.last_used = self.use_clock;
                    visible_keys.push((chunk_x, chunk_y));
                }
            }
            // Pass 1: all ground.
            for key in &visible_keys {
                if let Some(chunk) = self.chunks.get(key) {
                    if chunk.vertex_count == 0 { continue; }
                    pass.set_vertex_buffer(0, chunk.vertex_buffer.slice(..));
                    pass.draw(0..chunk.vertex_count, 0..1);
                }
            }
            // Pass 2: translucent rock shadows.
            for key in &visible_keys {
                if let Some(chunk) = self.chunks.get(key) {
                    if chunk.shadow_count == 0 { continue; }
                    pass.set_vertex_buffer(0, chunk.shadow_buffer.slice(..));
                    pass.draw(0..chunk.shadow_count, 0..1);
                }
            }
            // Pass 3: depth-ordered cliffs and props.
            for key in &visible_keys {
                if let Some(chunk) = self.chunks.get(key) {
                    if chunk.drawable_count == 0 { continue; }
                    pass.set_vertex_buffer(0, chunk.drawable_buffer.slice(..));
                    pass.draw(0..chunk.drawable_count, 0..1);
                }
            }
        }
        self.queue.submit(Some(encoder.finish()));
        frame.present();
        Ok(())
    }

    #[wasm_bindgen(getter, js_name = chunkCount)]
    pub fn chunk_count(&self) -> u32 {
        self.chunks.len() as u32
    }
}
