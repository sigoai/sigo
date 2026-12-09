//! Native pane chrome (SIGO-529, ADR-0047 decision 2): pane title bars, divider accent lines, and drag dims drawn by the renderer in the same
//! surface pass as the terminal cells, from design tokens and structured metadata only (no DOM snapshot, no per-title-bar bitmap upload).
//!
//! The page lays a title bar out into three primitives (device pixels) and hands them to the surface each frame:
//! - rounded rects (per-corner radii, fill, inside stroke) drawn analytically by the chrome shader,
//! - text runs rasterized once by the platform (browser canvas on wasm) and cached as premultiplied RGBA sprites,
//! - vector icons (SVG path data with solid, `currentColor`, or linear-gradient paint, strokes, blur, and clip paths) rasterized here with
//!   `zeno` (the path rasterizer behind `swash`) and cached as sprites.
//!
//! Sprites are packed into one RGBA page with the glyph atlas shelf packer ([`crate::atlas`]); a full page is evicted and the frame's sprites
//! are rebuilt, like the glyph atlas. Everything here is CPU-only and native-testable; [`crate::gpu_chrome`] uploads and draws it.

use rustc_hash::FxHashMap as HashMap;
use swash::zeno::{self, Cap, Fill, Join, Mask, Stroke, Transform};

use crate::atlas::{AtlasFull, Page, Slot};

/// Straight-alpha RGBA color (0-255 per channel).
pub type Rgba = [u8; 4];

/// How a vector layer is painted.
#[derive(Clone, Debug, PartialEq)]
pub enum Paint {
    Solid(Rgba),
    /// The tint the icon is drawn with (`currentColor`).
    Current,
    /// Linear gradient in the icon's user space (`gradientUnits="userSpaceOnUse"`).
    Linear(LinearGradient),
}

#[derive(Clone, Debug, PartialEq)]
pub struct LinearGradient {
    pub from: [f32; 2],
    pub to: [f32; 2],
    /// `(offset 0..1, color)`, ascending.
    pub stops: Vec<(f32, Rgba)>,
}

/// One shape of a vector icon: SVG path data with its paint (in viewBox user units).
#[derive(Clone, Debug)]
pub struct VectorLayer {
    pub path: String,
    pub fill: Option<Paint>,
    pub even_odd: bool,
    pub stroke: Option<Paint>,
    pub stroke_width: f32,
    pub cap: Cap,
    pub join: Join,
    /// Gaussian blur standard deviation (user units); 0 = none.
    pub blur: f32,
    /// Path whose (nonzero) coverage masks this layer.
    pub clip: Option<String>,
}

/// A vector icon: viewBox `[x, y, width, height]` fitted into a square (`xMidYMid meet`) and its layers in paint order.
#[derive(Clone, Debug)]
pub struct VectorIcon {
    pub view_box: [f32; 4],
    pub layers: Vec<VectorLayer>,
}

/// A rasterized sprite: premultiplied RGBA, with its top-left at `(left, top)` from the point it is drawn at.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sprite {
    pub width: u16,
    pub height: u16,
    pub left: i32,
    pub top: i32,
    pub data: Vec<u8>,
}

/// Platform text rasterizer for title bar runs (browser canvas on wasm): draws `text` in a CSS `font` (device pixels) and `color` with its
/// baseline origin at `(0, 0)`; the sprite offset places it. `None` when nothing is drawn.
pub trait TextRaster {
    fn rasterize(&mut self, text: &str, font: &str, color: Rgba) -> Option<Sprite>;
}

/// Premultiply a straight-alpha color into normalized floats.
pub fn premultiply(color: Rgba) -> [f32; 4] {
    let alpha = f32::from(color[3]) / 255.0;
    [
        f32::from(color[0]) / 255.0 * alpha,
        f32::from(color[1]) / 255.0 * alpha,
        f32::from(color[2]) / 255.0 * alpha,
        alpha,
    ]
}

/// `xMidYMid meet` mapping of a viewBox into a `size` x `size` box: `(scale, dx, dy)`.
fn fit(view_box: [f32; 4], size: f32) -> (f32, f32, f32) {
    let [x, y, width, height] = view_box;
    if width <= 0.0 || height <= 0.0 {
        return (1.0, 0.0, 0.0);
    }
    let scale = (size / width).min(size / height);
    (
        scale,
        (size - width * scale) / 2.0 - x * scale,
        (size - height * scale) / 2.0 - y * scale,
    )
}

/// Coverage of `path` (0-255) on a `width` x `height` grid after `transform`.
fn coverage(
    path: &str,
    style: zeno::Style<'_>,
    transform: Transform,
    width: u32,
    height: u32,
) -> Vec<u8> {
    let mut buffer = vec![0u8; (width * height) as usize];
    Mask::new(path)
        .style(style)
        .transform(Some(transform))
        .size(width, height)
        .render_into(&mut buffer, None);
    buffer
}

/// Box sizes approximating a gaussian of `sigma` with three successive box blurs.
fn box_sizes(sigma: f32) -> [usize; 3] {
    let ideal = (12.0 * sigma * sigma / 3.0 + 1.0).sqrt();
    let mut lower = ideal.floor() as i64;
    if lower % 2 == 0 {
        lower -= 1;
    }
    let lower = lower.max(1);
    let upper = lower + 2;
    let lower_f = lower as f32;
    let count = ((12.0 * sigma * sigma - 3.0 * lower_f * lower_f - 12.0 * lower_f - 9.0)
        / (-4.0 * lower_f - 4.0))
        .round() as i64;
    let size = |index: i64| (if index < count { lower } else { upper }).max(1) as usize;
    [size(0), size(1), size(2)]
}

/// One running-sum box blur pass of odd width `size` along rows (`horizontal`) or columns, edges treated as transparent.
fn box_pass(values: &mut [f32], width: usize, height: usize, size: usize, horizontal: bool) {
    let radius = size / 2;
    let (lines, length) = if horizontal {
        (height, width)
    } else {
        (width, height)
    };
    let index = |line: usize, at: usize| {
        if horizontal {
            line * width + at
        } else {
            at * width + line
        }
    };
    let mut line_values = vec![0f32; length];
    let scale = 1.0 / size as f32;
    for line in 0..lines {
        for (at, value) in line_values.iter_mut().enumerate() {
            *value = values[index(line, at)];
        }
        let mut sum: f32 = line_values.iter().take(radius + 1).sum();
        for at in 0..length {
            values[index(line, at)] = sum * scale;
            let add = at + radius + 1;
            if add < length {
                sum += line_values[add];
            }
            if at >= radius {
                sum -= line_values[at - radius];
            }
        }
    }
}

/// Gaussian blur (three box passes per axis) of a coverage grid.
fn blur(values: &mut [f32], width: usize, height: usize, sigma: f32) {
    if sigma <= 0.0 {
        return;
    }
    for size in box_sizes(sigma) {
        box_pass(values, width, height, size, true);
        box_pass(values, width, height, size, false);
    }
}

/// Straight color of `paint` at user-space point `point`.
fn paint_at(paint: &Paint, tint: Rgba, point: [f32; 2]) -> Rgba {
    match paint {
        Paint::Solid(color) => *color,
        Paint::Current => tint,
        Paint::Linear(gradient) => {
            let axis = [
                gradient.to[0] - gradient.from[0],
                gradient.to[1] - gradient.from[1],
            ];
            let length = axis[0] * axis[0] + axis[1] * axis[1];
            let t = if length > 0.0 {
                (((point[0] - gradient.from[0]) * axis[0]
                    + (point[1] - gradient.from[1]) * axis[1])
                    / length)
                    .clamp(0.0, 1.0)
            } else {
                0.0
            };
            gradient_at(&gradient.stops, t)
        }
    }
}

fn gradient_at(stops: &[(f32, Rgba)], t: f32) -> Rgba {
    let Some(&(first_offset, first)) = stops.first() else {
        return [0; 4];
    };
    if t <= first_offset {
        return first;
    }
    for pair in stops.windows(2) {
        let [(a_offset, a), (b_offset, b)] = [pair[0], pair[1]];
        if t <= b_offset {
            let span = b_offset - a_offset;
            let k = if span > 0.0 {
                (t - a_offset) / span
            } else {
                1.0
            };
            let mix =
                |x: u8, y: u8| (f32::from(x) + (f32::from(y) - f32::from(x)) * k).round() as u8;
            return [
                mix(a[0], b[0]),
                mix(a[1], b[1]),
                mix(a[2], b[2]),
                mix(a[3], b[3]),
            ];
        }
    }
    stops.last().map_or([0; 4], |&(_, color)| color)
}

/// Composite one painted coverage grid over the premultiplied `target` (source-over).
fn composite(
    target: &mut [u8],
    size: u32,
    covered: &[f32],
    paint: &Paint,
    tint: Rgba,
    (scale, dx, dy): (f32, f32, f32),
) {
    for y in 0..size {
        for x in 0..size {
            let at = (y * size + x) as usize;
            let cover = covered[at].clamp(0.0, 1.0);
            if cover <= 0.0 {
                continue;
            }
            let point = [
                ((x as f32 + 0.5) - dx) / scale,
                ((y as f32 + 0.5) - dy) / scale,
            ];
            let color = premultiply(paint_at(paint, tint, point));
            let pixel = &mut target[at * 4..at * 4 + 4];
            let source_alpha = color[3] * cover;
            for channel in 0..4 {
                let source = color[channel] * cover;
                let dest = f32::from(pixel[channel]) / 255.0;
                pixel[channel] = ((source + dest * (1.0 - source_alpha)) * 255.0)
                    .round()
                    .clamp(0.0, 255.0) as u8;
            }
        }
    }
}

/// Rasterize `icon` into a `size` x `size` premultiplied RGBA sprite with `currentColor` = `tint`; `None` when fully transparent.
pub fn rasterize_icon(icon: &VectorIcon, size: u32, tint: Rgba) -> Option<Sprite> {
    if size == 0 || size > u32::from(u16::MAX) {
        return None;
    }
    let mapping = fit(icon.view_box, size as f32);
    let (scale, dx, dy) = mapping;
    let mut target = vec![0u8; (size * size * 4) as usize];
    for layer in &icon.layers {
        let sigma = layer.blur * scale;
        // Blurred layers spread ink from outside the box back into it: rasterize with a margin, blur, then crop.
        let margin = if sigma > 0.0 {
            (sigma * 3.0).ceil() as u32
        } else {
            0
        };
        let padded = size + 2 * margin;
        let transform = Transform::new(
            scale,
            0.0,
            0.0,
            scale,
            dx + margin as f32,
            dy + margin as f32,
        );
        let clip = layer.clip.as_deref().map(|clip| {
            coverage(
                clip,
                Fill::NonZero.into(),
                Transform::new(scale, 0.0, 0.0, scale, dx, dy),
                size,
                size,
            )
        });
        let mut paint_layer = |style: zeno::Style<'_>, paint: &Paint| {
            let mask = coverage(&layer.path, style, transform, padded, padded);
            let mut values: Vec<f32> = mask.iter().map(|&value| f32::from(value) / 255.0).collect();
            blur(&mut values, padded as usize, padded as usize, sigma);
            let mut covered = vec![0f32; (size * size) as usize];
            for y in 0..size {
                for x in 0..size {
                    let mut value = values[((y + margin) * padded + x + margin) as usize];
                    if let Some(clip) = &clip {
                        value *= f32::from(clip[(y * size + x) as usize]) / 255.0;
                    }
                    covered[(y * size + x) as usize] = value;
                }
            }
            composite(&mut target, size, &covered, paint, tint, mapping);
        };
        if let Some(fill) = &layer.fill {
            let rule = if layer.even_odd {
                Fill::EvenOdd
            } else {
                Fill::NonZero
            };
            paint_layer(rule.into(), fill);
        }
        if let Some(stroke) = &layer.stroke
            && layer.stroke_width > 0.0
        {
            let mut style = Stroke::new(layer.stroke_width);
            style.cap(layer.cap).join(layer.join);
            paint_layer(style.into(), stroke);
        }
    }
    if target.as_chunks::<4>().0.iter().all(|pixel| pixel[3] == 0) {
        return None;
    }
    let side = u16::try_from(size).ok()?;
    Some(Sprite {
        width: side,
        height: side,
        left: 0,
        top: 0,
        data: target,
    })
}

/// Identifies a cached chrome sprite.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum SpriteKey {
    Text {
        text: String,
        font: String,
        color: Rgba,
    },
    Icon {
        icon: u32,
        size: u32,
        tint: Rgba,
    },
}

/// A sprite in the chrome page.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Placed {
    pub slot: Slot,
    pub left: i32,
    pub top: i32,
}

/// Chrome sprite page: one premultiplied RGBA page with shelf packing, doubling up to `max_size`; full at the cap means evict all.
pub struct SpriteAtlas {
    page: Page,
    max_size: u16,
    entries: HashMap<SpriteKey, Option<Placed>>,
    uploads: Vec<(Slot, Vec<u8>)>,
    /// Bumped whenever the page is cleared or resized (the GPU texture must be rebuilt).
    generation: u64,
}

impl SpriteAtlas {
    pub fn new(initial: u16, max_size: u16) -> Self {
        let initial = initial.clamp(1, max_size.max(1));
        Self {
            page: Page::new(initial),
            max_size: max_size.max(initial),
            entries: HashMap::default(),
            uploads: Vec::new(),
            generation: 0,
        }
    }

    pub fn size(&self) -> u16 {
        self.page.size
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    /// Drop every sprite (page size kept): tokens, fonts, or DPR changed, or the page filled up.
    pub fn clear(&mut self) {
        self.page = Page::new(self.page.size);
        self.entries.clear();
        self.uploads.clear();
        self.generation += 1;
    }

    pub fn take_uploads(&mut self) -> Vec<(Slot, Vec<u8>)> {
        std::mem::take(&mut self.uploads)
    }

    /// Cached sprite for `key`, rasterizing it with `make` on first use. Doubling the page clears it (the caller restarts the frame).
    pub fn sprite(
        &mut self,
        key: &SpriteKey,
        make: impl FnOnce() -> Option<Sprite>,
    ) -> Result<Option<Placed>, AtlasFull> {
        if let Some(entry) = self.entries.get(key) {
            return Ok(*entry);
        }
        let Some(sprite) = make().filter(|sprite| sprite.width > 0 && sprite.height > 0) else {
            self.entries.insert(key.clone(), None);
            return Ok(None);
        };
        if sprite.width > self.max_size || sprite.height > self.max_size {
            self.entries.insert(key.clone(), None);
            return Ok(None);
        }
        let Some(slot) = self.page.allocate(sprite.width, sprite.height) else {
            let grown = self.page.size.saturating_mul(2).min(self.max_size);
            self.page = Page::new(grown);
            self.entries.clear();
            self.uploads.clear();
            self.generation += 1;
            return Err(AtlasFull);
        };
        let placed = Placed {
            slot,
            left: sprite.left,
            top: sprite.top,
        };
        self.entries.insert(key.clone(), Some(placed));
        self.uploads.push((slot, sprite.data));
        Ok(Some(placed))
    }
}

/// One chrome draw request of the frame (device pixels).
#[derive(Clone, Debug, PartialEq)]
pub enum ChromeOp {
    Rect {
        rect: [f32; 4],
        radius: [f32; 4],
        fill: Rgba,
        stroke: Rgba,
        stroke_width: f32,
    },
    Text {
        text: String,
        font: String,
        color: Rgba,
        /// Pen position: left edge and baseline.
        x: f32,
        baseline: f32,
        /// Horizontal clip `[left, right)`.
        clip: [f32; 2],
    },
    Icon {
        icon: u32,
        x: f32,
        y: f32,
        size: u32,
        tint: Rgba,
    },
}

/// Instance data of one chrome quad (seven vec4 vertex attributes, WebGL2-compatible).
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
pub struct ChromeInstance {
    /// x, y, width, height (device pixels).
    pub rect: [f32; 4],
    /// Corner radii tl, tr, br, bl.
    pub radius: [f32; 4],
    /// Premultiplied fill.
    pub fill: [f32; 4],
    /// Premultiplied inside stroke.
    pub stroke: [f32; 4],
    /// Sprite slot x, y, width, height in page texels.
    pub sprite: [f32; 4],
    /// Clip left, top, right, bottom (device pixels).
    pub clip: [f32; 4],
    /// stroke width, opacity, kind (0 shape, 1 sprite), unused.
    pub params: [f32; 4],
}

const NO_CLIP: [f32; 4] = [-1.0e9, -1.0e9, 1.0e9, 1.0e9];

fn sprite_instance(placed: Placed, x: f32, y: f32, clip: [f32; 4]) -> ChromeInstance {
    let slot = placed.slot;
    ChromeInstance {
        rect: [
            (x.round() as i32 + placed.left) as f32,
            (y.round() as i32 + placed.top) as f32,
            f32::from(slot.width),
            f32::from(slot.height),
        ],
        radius: [0.0; 4],
        fill: [0.0; 4],
        stroke: [0.0; 4],
        sprite: [
            f32::from(slot.x),
            f32::from(slot.y),
            f32::from(slot.width),
            f32::from(slot.height),
        ],
        clip,
        params: [0.0, 1.0, 1.0, 0.0],
    }
}

/// Resolve ops into instances; on a full page either fail (`partial == false`) or return what was resolved so far.
fn instances_once(
    ops: &[ChromeOp],
    atlas: &mut SpriteAtlas,
    icons: &HashMap<u32, VectorIcon>,
    text: &mut dyn TextRaster,
    partial: bool,
) -> Result<Vec<ChromeInstance>, AtlasFull> {
    let mut instances = Vec::with_capacity(ops.len());
    for op in ops {
        match resolve(op, atlas, icons, text) {
            Ok(Some(instance)) => instances.push(instance),
            Ok(None) => {}
            Err(full) if !partial => return Err(full),
            Err(_) => break,
        }
    }
    Ok(instances)
}

fn resolve(
    op: &ChromeOp,
    atlas: &mut SpriteAtlas,
    icons: &HashMap<u32, VectorIcon>,
    text: &mut dyn TextRaster,
) -> Result<Option<ChromeInstance>, AtlasFull> {
    match op {
        ChromeOp::Rect {
            rect,
            radius,
            fill,
            stroke,
            stroke_width,
        } => {
            if rect[2] <= 0.0
                || rect[3] <= 0.0
                || (fill[3] == 0 && (stroke[3] == 0 || *stroke_width <= 0.0))
            {
                return Ok(None);
            }
            Ok(Some(ChromeInstance {
                rect: *rect,
                radius: *radius,
                fill: premultiply(*fill),
                stroke: premultiply(*stroke),
                sprite: [0.0; 4],
                clip: NO_CLIP,
                params: [*stroke_width, 1.0, 0.0, 0.0],
            }))
        }
        ChromeOp::Text {
            text: run,
            font,
            color,
            x,
            baseline,
            clip,
        } => {
            if run.is_empty() || clip[1] <= clip[0] {
                return Ok(None);
            }
            let key = SpriteKey::Text {
                text: run.clone(),
                font: font.clone(),
                color: *color,
            };
            let placed = atlas.sprite(&key, || text.rasterize(run, font, *color))?;
            Ok(placed.map(|placed| {
                sprite_instance(
                    placed,
                    *x,
                    *baseline,
                    [clip[0], NO_CLIP[1], clip[1], NO_CLIP[3]],
                )
            }))
        }
        ChromeOp::Icon {
            icon,
            x,
            y,
            size,
            tint,
        } => {
            let Some(vector) = icons.get(icon) else {
                return Ok(None);
            };
            let key = SpriteKey::Icon {
                icon: *icon,
                size: *size,
                tint: *tint,
            };
            let placed = atlas.sprite(&key, || rasterize_icon(vector, *size, *tint))?;
            Ok(placed.map(|placed| sprite_instance(placed, *x, *y, NO_CLIP)))
        }
    }
}

/// Resolve the frame's ops into instances, rasterizing and packing sprites on first use. A full page is grown (or evicted at the cap) and
/// the frame rebuilt; when even an empty page at the cap cannot hold the frame, the ops that do not fit are dropped.
pub fn build_instances(
    ops: &[ChromeOp],
    atlas: &mut SpriteAtlas,
    icons: &HashMap<u32, VectorIcon>,
    text: &mut dyn TextRaster,
) -> Vec<ChromeInstance> {
    for _ in 0..4 {
        if let Ok(instances) = instances_once(ops, atlas, icons, text, false) {
            return instances;
        }
    }
    instances_once(ops, atlas, icons, text, true).unwrap_or_default()
}

#[cfg(test)]
#[path = "chrome_tests.rs"]
mod tests;
