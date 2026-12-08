// Chrome images (SIGO-303): one quad per image, read at integer texels (placed on device pixels, so 1:1 with the source canvas).
// The texture holds premultiplied RGBA copied from a Canvas 2D source; blending is premultiplied alpha in gamma space, matching the page compositor
// on the non-sRGB surface format.

struct Uniforms {
    // Surface size (device pixels).
    viewport: vec2<f32>,
    // Top-left of the image on the surface (device pixels).
    origin: vec2<f32>,
    // Drawn image size (device pixels); the texture may be larger.
    size: vec2<f32>,
    pad: vec2<f32>,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var image: texture_2d<f32>;

struct Varyings {
    @builtin(position) position: vec4<f32>,
    @location(0) local: vec2<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> Varyings {
    let corner = vec2<f32>(f32(index & 1u), f32(index >> 1u));
    let local = corner * u.size;
    let pixel = u.origin + local;
    var out: Varyings;
    out.position = vec4<f32>(pixel.x / u.viewport.x * 2.0 - 1.0, 1.0 - pixel.y / u.viewport.y * 2.0, 0.0, 1.0);
    out.local = local;
    return out;
}

@fragment
fn fs_main(in: Varyings) -> @location(0) vec4<f32> {
    let last = max(vec2<u32>(u.size), vec2<u32>(1u)) - vec2<u32>(1u);
    let texel = min(vec2<u32>(floor(in.local)), last);
    return textureLoad(image, texel, 0);
}
