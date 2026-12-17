use wasm_bindgen::JsValue;
use wgpu::util::DeviceExt;

use crate::camera::CameraUniform;
use crate::chunks::ChunkCache;
use crate::geometry::{decode_tile_records, TileInstance, Vertex, CHUNK_TILES};

const SHADER: &str = include_str!("shaders/world.wgsl");
const VERTEX_ATTRIBUTES: [wgpu::VertexAttribute; 2] =
    wgpu::vertex_attr_array![0 => Float32x2, 1 => Float32x2];

pub async fn render_test_triangle(
    canvas: web_sys::HtmlCanvasElement,
    tile_records: &[u8],
    atlas_pixels: &[u8],
    atlas_width: u32,
    atlas_height: u32,
    atlas_rects: &[f32],
) -> Result<(), JsValue> {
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

    let tiles = decode_tile_records(tile_records)
        .map_err(|error| JsValue::from_str(error))?;
    let mut chunk_cache = ChunkCache::default();
    chunk_cache.upsert(0, 0, 1, &tiles, atlas_rects)
        .map_err(|error| JsValue::from_str(error))?;
    let mesh = chunk_cache.mesh(0, 0)
        .ok_or_else(|| JsValue::from_str("Terrain chunk mesh was not generated"))?;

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
            label: Some("Knowcraft WebGPU device"),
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
    surface.configure(
        &device,
        &wgpu::SurfaceConfiguration {
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            format,
            width: canvas.width().max(1),
            height: canvas.height().max(1),
            present_mode: wgpu::PresentMode::Fifo,
            alpha_mode: capabilities.alpha_modes[0],
            view_formats: vec![],
            desired_maximum_frame_latency: 2,
        },
    );

    let atlas_texture = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("Knowcraft world texture atlas"),
        size: wgpu::Extent3d { width: atlas_width, height: atlas_height, depth_or_array_layers: 1 },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba8UnormSrgb,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    });
    queue.write_texture(
        wgpu::ImageCopyTexture {
            texture: &atlas_texture,
            mip_level: 0,
            origin: wgpu::Origin3d::ZERO,
            aspect: wgpu::TextureAspect::All,
        },
        atlas_pixels,
        wgpu::ImageDataLayout {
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

    let vertex_buffer = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some("Knowcraft terrain chunk vertex buffer"),
        contents: bytemuck::cast_slice(&mesh.vertices),
        usage: wgpu::BufferUsages::VERTEX,
    });
    let camera = CameraUniform::fit_world(
        (CHUNK_TILES as f32) * 32.0,
        (CHUNK_TILES as f32) * 32.0,
    );
    let camera_buffer = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some("Knowcraft camera uniform"),
        contents: bytemuck::bytes_of(&camera),
        usage: wgpu::BufferUsages::UNIFORM,
    });

    let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("Knowcraft textured terrain shader"),
        source: wgpu::ShaderSource::Wgsl(SHADER.into()),
    });
    let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some("Knowcraft textured terrain pipeline"),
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
                blend: Some(wgpu::BlendState::REPLACE),
                write_mask: wgpu::ColorWrites::ALL,
            })],
        }),
        multiview: None,
        cache: None,
    });

    let camera_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("Knowcraft camera bind group"),
        layout: &pipeline.get_bind_group_layout(0),
        entries: &[wgpu::BindGroupEntry {
            binding: 0,
            resource: camera_buffer.as_entire_binding(),
        }],
    });
    let atlas_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("Knowcraft atlas bind group"),
        layout: &pipeline.get_bind_group_layout(1),
        entries: &[
            wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&atlas_view) },
            wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&atlas_sampler) },
        ],
    });

    let frame = surface
        .get_current_texture()
        .map_err(|error| JsValue::from_str(&format!("Could not acquire WebGPU frame: {error}")))?;
    let view = frame.texture.create_view(&Default::default());
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("Knowcraft terrain encoder"),
    });
    {
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("Knowcraft terrain render pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &view,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color {
                        r: 0.055, g: 0.075, b: 0.13, a: 1.0,
                    }),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
        });
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &camera_bind_group, &[]);
        pass.set_bind_group(1, &atlas_bind_group, &[]);
        pass.set_vertex_buffer(0, vertex_buffer.slice(..));
        pass.draw(0..mesh.vertices.len() as u32, 0..1);
    }
    queue.submit(Some(encoder.finish()));
    frame.present();
    Ok(())
}
