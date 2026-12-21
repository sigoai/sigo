// Glyph instances (SIGO-184): one quad per glyph, sampled from the atlas at integer texels (glyph positions are rounded to device pixels).
// The coverage page outputs premultiplied (text_color * a, a), and the color page is already premultiplied RGBA; the pipeline blends with premultiplied alpha in gamma space against the background,
// matching Canvas 2D (non-sRGB surface format). The text color alpha acts as a coverage multiplier (faint = half).

const COLOR: u32 = 1u;

// `scroll.x`: sub-row scroll downward offset (device pixels, SIGO-192); glyphs shift down along with cells.
struct Uniforms {
    viewport: vec2<f32>,
    underline: vec2<f32>,
    strike: vec2<f32>,
    scroll: vec2<f32>,
    // Cell origin position within the viewport (device pixels, padding for single-canvas in SIGO-286).
    origin: vec2<f32>,
    // Visual content scale factor (defaults to (1, 1); used during FLIP pane transitions).
    scale: vec2<f32>,
    // Corner radii `[tl, tr, br, bl]` in device pixels (consumed by corner.wgsl; shared uniform block).
    radius: vec4<f32>,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var coverage_atlas: texture_2d<f32>;
@group(0) @binding(2) var color_atlas: texture_2d<f32>;

struct Instance {
    @location(0) rect: vec4<f32>,
    @location(1) slot: vec2<u32>,
    @location(2) color: u32,
    @location(3) flags: u32,
}

struct Varyings {
    @builtin(position) position: vec4<f32>,
    @location(0) local: vec2<f32>,
    @location(1) @interpolate(flat) slot: vec2<u32>,
    @location(2) @interpolate(flat) color: vec4<f32>,
    @location(3) @interpolate(flat) flags: u32,
}

@vertex
fn vs_main(@builtin(vertex_index) index: u32, instance: Instance) -> Varyings {
    let corner = vec2<f32>(f32(index & 1u), f32(index >> 1u));
    let local = corner * instance.rect.zw;
    var pixel = (instance.rect.xy + local) * u.scale + u.origin;
    pixel.y = pixel.y + u.scroll.x * u.scale.y;
    var out: Varyings;
    out.position = vec4<f32>(pixel.x / u.viewport.x * 2.0 - 1.0, 1.0 - pixel.y / u.viewport.y * 2.0, 0.0, 1.0);
    out.local = local;
    out.slot = instance.slot;
    out.color = unpack4x8unorm(instance.color);
    out.flags = instance.flags;
    return out;
}

@fragment
fn fs_main(in: Varyings) -> @location(0) vec4<f32> {
    let size = vec2<u32>(in.slot.y & 0xffffu, in.slot.y >> 16u);
    let texel = min(vec2<u32>(floor(max(in.local, vec2<f32>(0.0)))), size - vec2<u32>(1u));
    let origin = vec2<u32>(in.slot.x & 0xffffu, in.slot.x >> 16u);
    if (in.flags & COLOR) != 0u {
        let fixed = textureLoad(color_atlas, origin + texel, 0);
        let foreground_offset = in.flags >> 16u;
        if foreground_offset != 0u {
            let weight = textureLoad(color_atlas, origin + texel + vec2<u32>(foreground_offset, 0u), 0).r;
            return vec4<f32>(fixed.rgb + in.color.rgb * weight, fixed.a) * in.color.a;
        }
        return fixed * in.color.a;
    }
    let alpha = textureLoad(coverage_atlas, origin + texel, 0).r * in.color.a;
    return vec4<f32>(in.color.rgb * alpha, alpha);
}
