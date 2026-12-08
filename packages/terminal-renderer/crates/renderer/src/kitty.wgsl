// Kitty images (SIGO-304): one quad per placement, sampled from the image's source rect with linear filtering.
// Texels are straight-alpha RGBA; the fragment premultiplies so blending matches the chrome image pipeline (gamma space, non-sRGB surface).

struct Uniforms {
    // Pane clip size (device pixels).
    viewport: vec2<f32>,
    // Grid origin within the clip including the sub-row scroll (device pixels).
    origin: vec2<f32>,
    // Visual content scale factor (defaults to (1, 1); used during FLIP pane transitions).
    scale: vec2<f32>,
    pad: vec2<f32>,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var image: texture_2d<f32>;
@group(0) @binding(2) var image_sampler: sampler;

struct Instance {
    // Destination rect relative to the grid origin: x, y, width, height (device pixels).
    @location(0) rect: vec4<f32>,
    // Normalized source rect: u0, v0, u1, v1.
    @location(1) uv: vec4<f32>,
}

struct Varyings {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) index: u32, instance: Instance) -> Varyings {
    let corner = vec2<f32>(f32(index & 1u), f32(index >> 1u));
    let pixel = u.origin + (instance.rect.xy + corner * instance.rect.zw) * u.scale;
    var out: Varyings;
    out.position = vec4<f32>(pixel.x / u.viewport.x * 2.0 - 1.0, 1.0 - pixel.y / u.viewport.y * 2.0, 0.0, 1.0);
    out.uv = mix(instance.uv.xy, instance.uv.zw, corner);
    return out;
}

@fragment
fn fs_main(in: Varyings) -> @location(0) vec4<f32> {
    let texel = textureSample(image, image_sampler, in.uv);
    return vec4<f32>(texel.rgb * texel.a, texel.a);
}
