// Rounded corner mask pass (single-canvas pane cards): draws up to 4 corner quads in the same RenderPass using
// Porter-Duff DstIn (`out = dst * alpha`) to smoothly mask premultiplied pane pixels to CSS border-radius curves.

struct Uniforms {
    viewport: vec2<f32>,
    underline: vec2<f32>,
    strike: vec2<f32>,
    scroll: vec2<f32>,
    origin: vec2<f32>,
    scale: vec2<f32>,
    // Corner radii `[tl, tr, br, bl]` in device pixels, already clamped to pane bounds.
    radius: vec4<f32>,
}

@group(0) @binding(0) var<uniform> u: Uniforms;

struct Varyings {
    @builtin(position) position: vec4<f32>,
    @location(0) offset: vec2<f32>,
    @location(1) @interpolate(flat) radius: f32,
}

@vertex
fn vs_main(
    @builtin(vertex_index) index: u32,
    @builtin(instance_index) corner_id: u32,
) -> Varyings {
    var out: Varyings;
    var r = u.radius.x;
    if corner_id == 1u {
        r = u.radius.y;
    } else if corner_id == 2u {
        r = u.radius.z;
    } else if corner_id == 3u {
        r = u.radius.w;
    }
    if r <= 0.0 || u.viewport.x <= 0.0 || u.viewport.y <= 0.0 {
        out.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);
        out.offset = vec2<f32>(0.0, 0.0);
        out.radius = 0.0;
        return out;
    }
    let span = vec2<f32>(min(ceil(r), u.viewport.x), min(ceil(r), u.viewport.y));
    let right = corner_id == 1u || corner_id == 2u;
    let bottom = corner_id == 2u || corner_id == 3u;
    let box_origin = vec2<f32>(
        select(0.0, u.viewport.x - span.x, right),
        select(0.0, u.viewport.y - span.y, bottom),
    );
    let quad = vec2<f32>(f32(index & 1u), f32(index >> 1u));
    let pixel = box_origin + quad * span;
    let center = vec2<f32>(
        select(r, u.viewport.x - r, right),
        select(r, u.viewport.y - r, bottom),
    );
    let sign = vec2<f32>(select(-1.0, 1.0, right), select(-1.0, 1.0, bottom));
    out.position = vec4<f32>(
        pixel.x / u.viewport.x * 2.0 - 1.0,
        1.0 - pixel.y / u.viewport.y * 2.0,
        0.0,
        1.0,
    );
    out.offset = (pixel - center) * sign;
    out.radius = r;
    return out;
}

@fragment
fn fs_main(in: Varyings) -> @location(0) vec4<f32> {
    let dist = length(max(in.offset, vec2<f32>(0.0)));
    let alpha = clamp(in.radius - dist + 0.5, 0.0, 1.0);
    return vec4<f32>(0.0, 0.0, 0.0, alpha);
}
