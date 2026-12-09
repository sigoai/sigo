// Native pane chrome (SIGO-529, ADR-0047 decision 2): one instanced quad per title bar rect, text run, icon, divider accent line, or drag dim,
// drawn after the panes in the single-canvas pass. Shapes are analytic rounded rects (per-corner radii, fill, inside stroke); sprites are read
// 1:1 from the chrome page (premultiplied RGBA, placed on whole device pixels). Output is premultiplied, blended over the panes in gamma space
// on the non-sRGB surface format like the page compositor.

struct Uniforms {
    viewport: vec2<f32>,
    pad: vec2<f32>,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var page: texture_2d<f32>;

struct Instance {
    @location(0) rect: vec4<f32>,
    @location(1) radius: vec4<f32>,
    @location(2) fill: vec4<f32>,
    @location(3) stroke: vec4<f32>,
    @location(4) sprite: vec4<f32>,
    @location(5) clip: vec4<f32>,
    @location(6) params: vec4<f32>,
}

struct Varyings {
    @builtin(position) position: vec4<f32>,
    @location(0) local: vec2<f32>,
    @location(1) @interpolate(flat) size: vec2<f32>,
    @location(2) @interpolate(flat) radius: vec4<f32>,
    @location(3) @interpolate(flat) fill: vec4<f32>,
    @location(4) @interpolate(flat) stroke: vec4<f32>,
    @location(5) @interpolate(flat) sprite: vec4<f32>,
    @location(6) @interpolate(flat) clip: vec4<f32>,
    @location(7) @interpolate(flat) params: vec4<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) index: u32, instance: Instance) -> Varyings {
    let corner = vec2<f32>(f32(index & 1u), f32(index >> 1u));
    let local = corner * instance.rect.zw;
    let pixel = instance.rect.xy + local;
    var out: Varyings;
    out.position = vec4<f32>(pixel.x / u.viewport.x * 2.0 - 1.0, 1.0 - pixel.y / u.viewport.y * 2.0, 0.0, 1.0);
    out.local = local;
    out.size = instance.rect.zw;
    out.radius = instance.radius;
    out.fill = instance.fill;
    out.stroke = instance.stroke;
    out.sprite = instance.sprite;
    out.clip = instance.clip;
    out.params = instance.params;
    return out;
}

/// Signed distance to a rounded box centred at the origin with half size `half` and corner radius `r`.
fn rounded_box(p: vec2<f32>, half: vec2<f32>, r: f32) -> f32 {
    let q = abs(p) - half + vec2<f32>(r, r);
    return min(max(q.x, q.y), 0.0) + length(max(q, vec2<f32>(0.0, 0.0))) - r;
}

@fragment
fn fs_main(in: Varyings) -> @location(0) vec4<f32> {
    let pixel = in.position.xy;
    if pixel.x < in.clip.x || pixel.y < in.clip.y || pixel.x >= in.clip.z || pixel.y >= in.clip.w {
        discard;
    }
    let opacity = in.params.y;
    if in.params.z > 0.5 {
        let last = max(vec2<i32>(in.sprite.zw), vec2<i32>(1, 1)) - vec2<i32>(1, 1);
        let texel = vec2<i32>(in.sprite.xy) + min(vec2<i32>(floor(in.local)), last);
        return textureLoad(page, texel, 0) * opacity;
    }
    let half = in.size * 0.5;
    let p = in.local - half;
    // Corner radii tl, tr, br, bl, picked by quadrant and clamped to the box.
    var r = in.radius.x;
    if p.x >= 0.0 && p.y < 0.0 {
        r = in.radius.y;
    } else if p.x >= 0.0 && p.y >= 0.0 {
        r = in.radius.z;
    } else if p.x < 0.0 && p.y >= 0.0 {
        r = in.radius.w;
    }
    r = clamp(r, 0.0, min(half.x, half.y));
    let distance = rounded_box(p, half, r);
    let outer = clamp(0.5 - distance, 0.0, 1.0);
    let width = in.params.x;
    if width <= 0.0 {
        return in.fill * outer * opacity;
    }
    let inner = clamp(0.5 - (distance + width), 0.0, 1.0);
    let ring = max(outer - inner, 0.0);
    return (in.stroke * ring + in.fill * inner) * opacity;
}
