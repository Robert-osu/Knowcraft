struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) color: vec3<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> VertexOutput {
    var positions = array<vec2<f32>, 3>(
        vec2<f32>(0.0, 0.68),
        vec2<f32>(-0.62, -0.48),
        vec2<f32>(0.62, -0.48)
    );
    var colors = array<vec3<f32>, 3>(
        vec3<f32>(0.35, 0.88, 0.72),
        vec3<f32>(0.25, 0.62, 0.95),
        vec3<f32>(0.72, 0.48, 0.96)
    );

    var output: VertexOutput;
    output.position = vec4<f32>(positions[index], 0.0, 1.0);
    output.color = colors[index];
    return output;
}

@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4<f32> {
    return vec4<f32>(input.color, 1.0);
}
