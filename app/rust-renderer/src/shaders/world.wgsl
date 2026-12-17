struct Camera {
    world_to_clip: vec4<f32>,
};

@group(0) @binding(0)
var<uniform> camera: Camera;

@group(1) @binding(0)
var world_atlas: texture_2d<f32>;

@group(1) @binding(1)
var world_sampler: sampler;

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) color: vec4<f32>,
};

@vertex
fn vs_main(
    @location(0) world_position: vec2<f32>,
    @location(1) uv: vec2<f32>,
    @location(2) color: vec4<f32>
) -> VertexOutput {
    var output: VertexOutput;
    let clip_position = world_position * camera.world_to_clip.xy + camera.world_to_clip.zw;
    output.position = vec4<f32>(clip_position, 0.0, 1.0);
    output.uv = uv;
    output.color = color;
    return output;
}

@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4<f32> {
    return textureSample(world_atlas, world_sampler, input.uv) * input.color;
}
