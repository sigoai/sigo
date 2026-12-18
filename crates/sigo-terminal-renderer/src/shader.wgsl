// One instance per cell: a single quad draws background, glyph (atlas coverage), underline, and strikethrough; cursor uses SOLID instances.
// Blending is done in gamma space (mix(bg, fg, coverage)), matching Canvas 2D compositing; the canvas format is non-sRGB.

const GLYPH: u32 = 1u;
const SOLID: u32 = 2u;
const UNDERLINE: u32 = 4u;
const STRIKE: u32 = 8u;
// Do not translate with sub-row scrolling (scrollbar, SIGO-192).
const PINNED: u32 = 16u;
// Capsule in `fg` (radius half the shorter side), antialiased over `bg` (scrollbar thumb).
const CAPSULE: u32 = 32u;
// Underline style (bits 8-10, matching ghostty values): 0/1 single, 2 double, 3 curly, 4 dotted, 5 dashed.
const UNDERLINE_STYLE_SHIFT: u32 = 8u;
const TAU: f32 = 6.2831853;

// `scroll.x`: sub-row scroll downward offset (device pixels, SIGO-192); `scroll.y` is unused.
struct Uniforms {
    viewport: vec2<f32>,
    underline: vec2<f32>,
    strike: vec2<f32>,
    scroll: vec2<f32>,
    // Cell grid origin in the viewport (device pixels, padding for SIGO-286 single canvas).
    origin: vec2<f32>,
    // Visual content scale factor (defaults to (1, 1); used during FLIP pane transitions).
    scale: vec2<f32>,
    // Corner radii `[tl, tr, br, bl]` in device pixels (consumed by corner.wgsl; shared uniform block).
    radius: vec4<f32>,
}

@group(0) @binding(0) var<uniform> u: Uniforms;

struct Instance {
    @location(0) rect: vec4<f32>,
    @location(1) fg: u32,
    @location(2) bg: u32,
    @location(3) flags: u32,
}

struct Varyings {
    @builtin(position) position: vec4<f32>,
    @location(0) local: vec2<f32>,
    @location(1) @interpolate(flat) fg: vec4<f32>,
    @location(2) @interpolate(flat) bg: vec4<f32>,
    @location(3) @interpolate(flat) flags: u32,
    @location(4) @interpolate(flat) size: vec2<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) index: u32, instance: Instance) -> Varyings {
    let corner = vec2<f32>(f32(index & 1u), f32(index >> 1u));
    let local = corner * instance.rect.zw;
    var pixel = (instance.rect.xy + local) * u.scale + u.origin;
    if (instance.flags & PINNED) == 0u {
        pixel.y = pixel.y + u.scroll.x * u.scale.y;
    }
    var out: Varyings;
    out.position = vec4<f32>(pixel.x / u.viewport.x * 2.0 - 1.0, 1.0 - pixel.y / u.viewport.y * 2.0, 0.0, 1.0);
    out.local = local;
    out.fg = unpack4x8unorm(instance.fg);
    out.bg = unpack4x8unorm(instance.bg);
    out.flags = instance.flags;
    out.size = instance.rect.zw;
    return out;
}

/// Overlap ratio between pixel row [row, row+1) and band [band.x, band.y): a 1px line at a half-pixel splits across two rows like Canvas.
fn band_coverage(row: f32, band: vec2<f32>) -> f32 {
    return clamp(min(row + 1.0, band.y) - max(row, band.x), 0.0, 1.0);
}

/// Underline coverage at this pixel: `row` is the cell-local pixel row, `x` is the canvas pixel column (dotted, dashed, and curly patterns align to it so adjacent cells connect seamlessly).
fn underline_coverage(row: f32, x: f32, style: u32) -> f32 {
    let band = u.underline;
    let thickness = max(band.y - band.x, 1.0);
    if style == 2u {
        // Double: one line in place, another two line-widths above (going downward would clip outside the cell; a half-pixel line blurs across two rows and a 1-width gap would merge into a solid block).
        let upper = band - vec2<f32>(3.0 * thickness);
        return max(band_coverage(row, band), band_coverage(row, upper));
    }
    if style == 3u {
        // Curly: oscillates one line-width above and below the base line with an 8-width period; antialiased by vertical distance from pixel center to curve.
        let center = (band.x + band.y) * 0.5;
        let wave = center + thickness * sin(x / (8.0 * thickness) * TAU);
        let distance = abs(row + 0.5 - wave);
        return clamp(thickness * 0.5 + 0.5 - distance, 0.0, 1.0);
    }
    if style == 4u {
        // Dotted: one line-width dot, one line-width gap.
        let on = fract(floor(x / thickness) * 0.5) < 0.25;
        return select(0.0, band_coverage(row, band), on);
    }
    if style == 5u {
        // Dashed: three line-widths dash, two line-widths gap.
        let on = fract(x / (5.0 * thickness)) < 0.6;
        return select(0.0, band_coverage(row, band), on);
    }
    return band_coverage(row, band);
}

@fragment
fn fs_main(in: Varyings) -> @location(0) vec4<f32> {
    if (in.flags & CAPSULE) != 0u {
        // Signed distance to a rounded box whose radius is half the shorter side; one pixel of coverage antialiases the edge.
        let half = in.size * 0.5;
        let radius = min(half.x, half.y);
        let p = abs(in.local - half) - (half - vec2<f32>(radius));
        let distance = length(max(p, vec2<f32>(0.0))) + min(max(p.x, p.y), 0.0) - radius;
        return vec4<f32>(mix(in.bg.rgb, in.fg.rgb, clamp(0.5 - distance, 0.0, 1.0)), 1.0);
    }
    if (in.flags & SOLID) != 0u {
        return vec4<f32>(in.fg.rgb, 1.0);
    }
    var coverage = 0.0;
    let row = floor(in.local.y);
    if (in.flags & UNDERLINE) != 0u {
        let style = (in.flags >> UNDERLINE_STYLE_SHIFT) & 7u;
        coverage = max(coverage, underline_coverage(row, floor(in.position.x), style));
    }
    if (in.flags & STRIKE) != 0u {
        coverage = max(coverage, band_coverage(row, u.strike));
    }
    return vec4<f32>(mix(in.bg.rgb, in.fg.rgb, coverage * in.fg.a), 1.0);
}
