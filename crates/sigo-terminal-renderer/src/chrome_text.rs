//! Title bar text through the glyph atlas (SIGO-529, ADR-0049 decision 2): a run of UI text is measured, shaped, and rasterized with the
//! same rustybuzz / swash [`FontStack`] as terminal cells, its glyphs are rasterized once into an [`Atlas`] drawn by the glyph pipeline,
//! and the run becomes [`GlyphInstance`]s. No per-run bitmap is rasterized or uploaded.
//!
//! The UI font is Inter (Regular 400 and SemiBold 600, the weights the chrome tokens use), bundled so title bars look the same on every
//! platform. Fallback follows terminal text: characters Inter lacks go to the built-in JetBrains Mono faces, and clusters no bundled face
//! can draw (CJK, color emoji) go to the platform rasterizer ([`UiPlatform`]: the browser font stack on wasm), into the same atlas.
//! Unlike terminal cells, glyphs are placed by accumulated advance (proportional text).
//!
//! `fonts/Inter-*.ttf` are static instances of `@fontsource-variable/inter` (Inter 4, `inter-latin-wght-normal.woff2`, the file the Web
//! UI loads for Latin) at `wght` 400 and 600, made with fontTools `varLib.instancer` and `pyftsubset --unicodes='*' --layout-features='*'
//! --drop-tables+=STAT`. Licensed under the SIL Open Font License (`fonts/Inter-OFL.txt`).

use std::sync::Arc;

use rustc_hash::FxHashMap as HashMap;

use crate::atlas::{Atlas, AtlasFull, Bitmap, Entry, GlyphKey};
use crate::chrome::Rgba;
use crate::font::{FaceId, FontStack, Resolved, ShapedGlyph, Style, Synthesis};
use crate::glyphs::{GlyphInstance, atlas_flags};
use crate::numeric::{saturating_u16, saturating_u32};

const INTER_REGULAR: &[u8] = include_bytes!("../fonts/Inter-Regular.ttf");
const INTER_SEMIBOLD: &[u8] = include_bytes!("../fonts/Inter-SemiBold.ttf");
/// Family name the bundled Inter faces are registered under.
const UI_FAMILY: &str = "inter";

/// One title bar text run (device pixels).
#[derive(Clone, Debug, PartialEq)]
pub struct TextRun<'a> {
    pub text: &'a str,
    /// Font size in device pixels.
    pub size: f32,
    /// CSS weight 600 and above.
    pub bold: bool,
    /// Straight-alpha color; alpha becomes the glyph coverage multiplier.
    pub color: Rgba,
    /// Pen position: left edge and baseline.
    pub x: f32,
    pub baseline: f32,
    /// Horizontal clip `[left, right)`.
    pub clip: [f32; 2],
}

/// Platform rasterizer for UI clusters no bundled face covers (on wasm, the browser font stack in the UI font family).
pub trait UiPlatform {
    /// Advance width of `text` at `size` device pixels.
    fn advance(&mut self, text: &str, bold: bool, size: f32) -> f32;
    /// `text` drawn with its baseline origin at `(0, 0)`: `left` / `top` place the bitmap's top-left from the origin (`top` upward, like
    /// font glyphs). `None` when nothing is drawn.
    fn rasterize(&mut self, text: &str, bold: bool, size: f32) -> Option<Bitmap>;
}

/// Byte range of one piece of a run: consecutive clusters of one face, or a single cluster for the platform rasterizer.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Piece {
    Face(usize, usize, FaceId, Synthesis),
    Platform(usize, usize),
}

/// Whether `c` continues the cluster before it (combining marks, joiners, selectors, emoji modifiers and tags).
fn extends(c: char) -> bool {
    matches!(
        u32::from(c),
        0x0300..=0x036f
            | 0x1ab0..=0x1aff
            | 0x20d0..=0x20ff
            | 0xfe00..=0xfe0f
            | 0xfe20..=0xfe2f
            | 0x200d
            | 0x1f3fb..=0x1f3ff
            | 0xe0020..=0xe007f
            | 0xe0100..=0xe01ef
    )
}

fn regional(c: char) -> bool {
    matches!(u32::from(c), 0x1f1e6..=0x1f1ff)
}

/// Approximate grapheme clusters of `text` as byte ranges (enough for title text: marks, ZWJ sequences, modifiers, flags).
fn clusters(text: &str) -> Vec<(usize, usize)> {
    let mut out: Vec<(usize, usize)> = Vec::new();
    let mut previous: Option<char> = None;
    let mut regional_run = 0usize;
    for (index, c) in text.char_indices() {
        let end = index + c.len_utf8();
        let joins =
            extends(c) || previous == Some('\u{200d}') || (regional(c) && regional_run % 2 == 1);
        regional_run = if regional(c) { regional_run + 1 } else { 0 };
        match out.last_mut() {
            Some((_, last_end)) if joins => *last_end = end,
            _ => out.push((index, end)),
        }
        previous = Some(c);
    }
    out
}

/// Quantized size for atlas keys (quarter device pixels).
fn size_key(size: f32) -> u16 {
    saturating_u16((size * 4.0).round().clamp(1.0, f32::from(u16::MAX)))
}

/// UI text engine: the font stack with Inter as its primary family, plus interned platform clusters for atlas keys (never forgotten, so
/// keys stay valid in every atlas that uses this engine).
pub struct UiText {
    fonts: FontStack,
    clusters: HashMap<String, u32>,
    shaped: Vec<ShapedGlyph>,
}

impl Default for UiText {
    fn default() -> Self {
        Self::new()
    }
}

impl UiText {
    pub fn new() -> Self {
        let mut fonts = FontStack::new();
        for (bytes, style) in [(INTER_REGULAR, 0), (INTER_SEMIBOLD, Style::BOLD)] {
            fonts
                .add_shared_face(Arc::from(bytes), UI_FAMILY, style)
                .unwrap_or_else(|error| unreachable!("bundled Inter is unreadable: {error}"));
        }
        fonts.set_families(UI_FAMILY);
        Self {
            fonts,
            clusters: HashMap::default(),
            shaped: Vec::new(),
        }
    }

    fn pieces(&mut self, text: &str, bold: bool) -> Vec<Piece> {
        let style = if bold { Style::BOLD } else { 0 };
        let mut out: Vec<Piece> = Vec::new();
        for (start, end) in clusters(text) {
            match self.fonts.resolve(&text[start..end], style) {
                Resolved::Face(face, synthesis) => match out.last_mut() {
                    Some(Piece::Face(_, last_end, last_face, last_synthesis))
                        if *last_face == face && *last_synthesis == synthesis =>
                    {
                        *last_end = end;
                    }
                    _ => out.push(Piece::Face(start, end, face, synthesis)),
                },
                // Geometric sprites are drawn at cell size in terminals; in UI text the platform draws them like any other character.
                Resolved::Sprite(_) | Resolved::Platform => out.push(Piece::Platform(start, end)),
            }
        }
        out
    }

    /// Advance width of `text` as [`Self::layout`] lays it out (device pixels), for ellipsis fitting.
    pub fn measure(
        &mut self,
        platform: &mut dyn UiPlatform,
        text: &str,
        bold: bool,
        size: f32,
    ) -> f32 {
        self.fonts.set_size(size);
        let mut width = 0.0;
        for piece in self.pieces(text, bold) {
            width += match piece {
                Piece::Face(start, end, face, _) => {
                    self.fonts
                        .shape_line(face, &text[start..end], &mut self.shaped)
                }
                Piece::Platform(start, end) => platform.advance(&text[start..end], bold, size),
            };
        }
        width
    }

    /// Inter's ascent and descent (both positive, device pixels) at `size`, for placing the baseline in a line box.
    pub fn metrics(&mut self, size: f32) -> (f32, f32) {
        self.fonts.set_size(size);
        match self.fonts.resolve("H", 0) {
            Resolved::Face(face, _) => self.fonts.line_metrics(face),
            _ => (size * 0.8, size * 0.2),
        }
    }

    /// Lay `run` out into glyph instances appended to `out`, rasterizing missing glyphs into `atlas`. Returns the run's advance width.
    pub fn layout(
        &mut self,
        platform: &mut dyn UiPlatform,
        atlas: &mut Atlas,
        run: &TextRun<'_>,
        out: &mut Vec<GlyphInstance>,
    ) -> Result<f32, AtlasFull> {
        let color = u32::from(run.color[0])
            | u32::from(run.color[1]) << 8
            | u32::from(run.color[2]) << 16
            | u32::from(run.color[3]) << 24;
        let clip = (run.clip[0].round(), run.clip[1].round());
        let size = size_key(run.size);
        self.fonts.set_size(run.size);
        let mut pen = run.x;
        for piece in self.pieces(run.text, run.bold) {
            match piece {
                Piece::Face(start, end, face, synthesis) => {
                    let width =
                        self.fonts
                            .shape_line(face, &run.text[start..end], &mut self.shaped);
                    let synthesis_bits = u8::from(synthesis.bold) | u8::from(synthesis.italic) << 1;
                    for index in 0..self.shaped.len() {
                        let Some(&glyph) = self.shaped.get(index) else {
                            break;
                        };
                        let key = GlyphKey::Ui {
                            size,
                            face: face.0,
                            glyph: glyph.glyph,
                            synthesis: synthesis_bits,
                        };
                        let entry = match atlas.get(&key) {
                            Some(found) => found,
                            None => {
                                let bitmap = self
                                    .fonts
                                    .rasterize(face, glyph.glyph, synthesis)
                                    .and_then(|raster| {
                                        Some(Bitmap {
                                            width: raster.width,
                                            height: raster.height,
                                            left: i16::try_from(raster.left).ok()?,
                                            top: i16::try_from(raster.top).ok()?,
                                            color: raster.color,
                                            foreground: None,
                                            data: raster.data,
                                        })
                                    });
                                atlas.insert(key, bitmap)?
                            }
                        };
                        if let Some(entry) = entry {
                            place(
                                out,
                                entry,
                                pen + glyph.x,
                                run.baseline + glyph.y,
                                clip,
                                color,
                            );
                        }
                    }
                    pen += width;
                }
                Piece::Platform(start, end) => {
                    let cluster = &run.text[start..end];
                    let next = u32::try_from(self.clusters.len()).unwrap_or(u32::MAX);
                    let text = *self.clusters.entry(cluster.to_owned()).or_insert(next);
                    let key = GlyphKey::UiPlatform {
                        text,
                        size,
                        bold: run.bold,
                    };
                    let entry = match atlas.get(&key) {
                        Some(found) => found,
                        None => {
                            atlas.insert(key, platform.rasterize(cluster, run.bold, run.size))?
                        }
                    };
                    if let Some(entry) = entry {
                        place(out, entry, pen, run.baseline, clip, color);
                    }
                    pen += platform.advance(cluster, run.bold, run.size);
                }
            }
        }
        Ok(pen - run.x)
    }
}

/// Push one glyph whose baseline origin is at `(x, baseline)`, cropping whole texel columns outside the horizontal clip.
fn place(
    out: &mut Vec<GlyphInstance>,
    entry: Entry,
    x: f32,
    baseline: f32,
    (clip_left, clip_right): (f32, f32),
    color: u32,
) {
    let slot = entry.slot;
    let left = (x + f32::from(entry.left)).round();
    let top = (baseline - f32::from(entry.top)).round();
    // Glyphs are drawn at integer pixels, one texel per pixel.
    let right = left + f32::from(slot.width);
    let cut_left = (clip_left - left).max(0.0);
    let cut_right = (right - clip_right).max(0.0);
    let width = f32::from(slot.width) - cut_left - cut_right;
    if width <= 0.0 {
        return;
    }
    let texel_x = u32::from(slot.x) + saturating_u32(cut_left);
    out.push(GlyphInstance {
        rect: [left + cut_left, top, width, f32::from(slot.height)],
        slot: [
            texel_x | u32::from(slot.y) << 16,
            saturating_u32(width) | u32::from(slot.height) << 16,
        ],
        color,
        flags: atlas_flags(&entry),
    });
}

#[cfg(test)]
#[path = "chrome_text_tests.rs"]
mod tests;
