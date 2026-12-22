//! Font stack (SIGO-184): font selection, rustybuzz shaping, swash rasterization, and geometric sprites. Platform-independent (shared by wasm and native).
//!
//! - Built-in fonts: four static weights of JetBrains Mono (Regular / Bold / Italic / BoldItalic) compiled into the binary (`fonts/`, OFL),
//!   identical across browsers and native targets, matching the bundled Web fonts.
//! - Local fonts: callers pass in font file bytes (on wasm, read by the main thread via `queryLocalFonts`), grouped by family name.
//! - Each character is resolved in order: geometric sprite ([`sprite`]) -> primary font -> local fallback families (Nerd Font, etc.) -> built-in fonts
//!   -> platform rasterizer ([`Resolved::Platform`]: browser font stack on wasm, handling CJK and color emoji).
//!   The primary font is the first usable entry in the CSS font-family list: bundled/generic families use built-in fonts, local families with bytes use local fonts,
//!   and local families without bytes (no permission, or WebKit lacking `queryLocalFonts`) delegate the whole run to the platform rasterizer without silently substituting another font.
//! - Shaping operates on runs of consecutive cells with the same face and style within a line; each code point's cluster is its cell index,
//!   and ligatures and combining marks are positioned by cell (each glyph is placed at its cluster's cell plus shaping offsets without accumulating advance, so cells never drift).

pub mod sprite;

use rustc_hash::FxHashMap as HashMap;
use std::sync::Arc;

use swash::scale::image::Content;
use swash::scale::{Render, ScaleContext, Source, StrikeWith};
use swash::zeno::{Angle, Format, Transform};

use crate::numeric::f32_from_i32;

const BUILTIN: [(&[u8], u8); 4] = [
    (include_bytes!("../../fonts/JetBrainsMono-Regular.ttf"), 0),
    (
        include_bytes!("../../fonts/JetBrainsMono-Bold.ttf"),
        Style::BOLD,
    ),
    (
        include_bytes!("../../fonts/JetBrainsMono-Italic.ttf"),
        Style::ITALIC,
    ),
    (
        include_bytes!("../../fonts/JetBrainsMono-BoldItalic.ttf"),
        Style::BOLD | Style::ITALIC,
    ),
];

/// Possible CSS names for the built-in font (lowercase); generic families also map to built-in fonts.
const BUILTIN_NAMES: [&str; 8] = [
    "jetbrains mono",
    "jetbrains mono variable",
    "monospace",
    "ui-monospace",
    "sans-serif",
    "serif",
    "system-ui",
    "-apple-system",
];

/// Bold / italic bitflags (same values as [`crate::atlas::GlyphStyle`]).
pub struct Style;

impl Style {
    pub const BOLD: u8 = 1;
    pub const ITALIC: u8 = 2;
}

/// Unusable font file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FontError(pub String);

impl std::fmt::Display for FontError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for FontError {}

/// Index of a font face in the font stack.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct FaceId(pub u16);

/// Missing weights or italics are synthesized algorithmically: swash emboldening and skew.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Synthesis {
    pub bold: bool,
    pub italic: bool,
}

/// Determines how a character (grapheme cluster) should be drawn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Resolved {
    /// Geometric sprite drawn at cell dimensions.
    Sprite(char),
    /// Face from the font stack (participates in shaping).
    Face(FaceId, Synthesis),
    /// Absent from the font stack: delegate to platform rasterizer.
    Platform,
}

/// One glyph from shaping output (relative to run start).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ShapedGlyph {
    /// Cell containing this glyph (run-relative index, i.e. cluster).
    pub cell: u16,
    pub glyph: u16,
    /// Offset relative to cell origin (on baseline) in device pixels; +y is downward.
    pub x: f32,
    pub y: f32,
}

/// Rasterized glyph: `left`/`top` are offsets of the bitmap top-left relative to the baseline origin, with +`top` upward (swash convention).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RasterGlyph {
    pub left: i32,
    pub top: i32,
    pub width: u16,
    pub height: u16,
    /// Color (premultiplied RGBA, 4 bytes per pixel); otherwise single-channel coverage.
    pub color: bool,
    pub data: Vec<u8>,
}

struct Face {
    plans: HashMap<[u8; 4], rustybuzz::ShapePlan>,
    bytes: Arc<[u8]>,
    index: u32,
    /// Table-directory offset and cache key of the swash view, parsed once at construction so
    /// [`Face::swash`] rebuilds the borrowed view without reparsing or a fallible lookup.
    swash_offset: u32,
    swash_key: swash::CacheKey,
    units_per_em: f32,
    family: Option<String>,
    style: u8,
}

impl Face {
    fn new(bytes: Arc<[u8]>, family: Option<String>, style: u8) -> Result<Self, FontError> {
        let index = 0;
        let units_per_em = rustybuzz::Face::from_slice(&bytes, index)
            .ok_or_else(|| FontError("invalid TrueType / OpenType font".into()))?
            .units_per_em();
        let units_per_em = f32_from_i32(units_per_em);
        let swash = swash::FontRef::from_index(&bytes, index as usize)
            .ok_or_else(|| FontError("swash failed to parse font".into()))?;
        let (swash_offset, swash_key) = (swash.offset, swash.key);
        Ok(Self {
            plans: HashMap::default(),
            bytes,
            index,
            swash_offset,
            swash_key,
            units_per_em,
            family,
            style,
        })
    }

    fn swash(&self) -> swash::FontRef<'_> {
        swash::FontRef {
            data: &self.bytes,
            offset: self.swash_offset,
            key: self.swash_key,
        }
    }

    fn has(&self, c: char) -> bool {
        self.swash().charmap().map(c) != 0
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Primary {
    Builtin,
    Local,
    Platform,
}

/// Shaping cache key: hash of the `(char, cell)` sequence in the run; collisions are checked element-by-element on hit.
struct ShapeEntry {
    face: FaceId,
    text: Box<[(char, u16)]>,
    glyphs: Vec<ShapedGlyph>,
}

/// Shaping cache cap (number of runs); cleared wholesale when exceeded (hit rate only drops after screen switches or long scrollback).
const SHAPE_CACHE_LIMIT: usize = 8192;

pub struct FontStack {
    faces: Vec<Face>,
    /// Local faces start at this index, after the built-in faces.
    builtin_count: usize,
    families: Vec<String>,
    primary: Primary,
    /// Family name (lowercase) when the primary font is a local family.
    primary_family: Option<String>,
    /// Pixel font size (CSS font size * DPR).
    size: f32,
    resolved: HashMap<(char, u8), Resolved>,
    /// Direct lookup table for ASCII resolution results (queried per cell per frame; faster than a hash map).
    ascii: [[Option<Resolved>; 128]; 4],
    shaped: HashMap<u64, ShapeEntry>,
    scale: ScaleContext,
    buffer: Option<rustybuzz::UnicodeBuffer>,
}

impl Default for FontStack {
    fn default() -> Self {
        Self::new()
    }
}

impl FontStack {
    pub fn new() -> Self {
        // The bundled faces are covered by `builtin_faces_all_load`; a face that fails to parse is
        // skipped so its characters fall through to the platform rasterizer instead of aborting.
        let faces = BUILTIN
            .iter()
            .filter_map(|(bytes, style)| Face::new(Arc::from(*bytes), None, *style).ok())
            .collect::<Vec<_>>();
        Self {
            builtin_count: faces.len(),
            faces,
            families: vec!["jetbrains mono".into()],
            primary: Primary::Builtin,
            primary_family: None,
            size: 16.0,
            resolved: HashMap::default(),
            ascii: [[None; 128]; 4],
            shaped: HashMap::default(),
            scale: ScaleContext::new(),
            buffer: None,
        }
    }

    /// Pixel font size (CSS font size * DPR). Clear the atlas when changed.
    #[expect(
        clippy::float_cmp,
        reason = "exact change detection: any different size invalidates the shaped cache"
    )]
    pub fn set_size(&mut self, size: f32) {
        if size != self.size && size.is_finite() && size > 0.0 {
            self.size = size;
            self.shaped.clear();
        }
    }

    pub fn size(&self) -> f32 {
        self.size
    }

    /// CSS font-family list (comma-separated, optionally quoted): determines the primary font.
    pub fn set_families(&mut self, list: &str) {
        self.families = parse_families(list);
        self.choose_primary();
    }

    /// Registers a local font file. `family` is the family name and `style` is [`Style`] bitflags. Re-selects the primary font after registration.
    pub fn add_face(
        &mut self,
        bytes: Vec<u8>,
        family: &str,
        style: u8,
    ) -> Result<FaceId, FontError> {
        self.add_shared_face(Arc::from(bytes), family, style)
    }

    /// Same as [`FontStack::add_face`], with bytes shared by the caller (multiple panes in one Worker each hold a FontStack while storing only one copy of local font bytes, SIGO-187).
    pub fn add_shared_face(
        &mut self,
        bytes: Arc<[u8]>,
        family: &str,
        style: u8,
    ) -> Result<FaceId, FontError> {
        let family = family.trim().to_lowercase();
        if family.is_empty() {
            return Err(FontError("字体族名为空".into()));
        }
        let face = Face::new(bytes, Some(family), style & (Style::BOLD | Style::ITALIC))?;
        let id = FaceId(u16::try_from(self.faces.len()).map_err(|_| FontError("字体太多".into()))?);
        self.faces.push(face);
        self.choose_primary();
        Ok(id)
    }

    /// Whether this local font `Arc` is already registered under `family` and `style`.
    pub fn has_shared_face(&self, bytes: &Arc<[u8]>, family: &str, style: u8) -> bool {
        let family = family.trim().to_lowercase();
        let style = style & (Style::BOLD | Style::ITALIC);
        let local = self.faces.get(self.builtin_count..).unwrap_or_default();
        local.iter().any(|face| {
            Arc::ptr_eq(&face.bytes, bytes)
                && face.family.as_deref() == Some(family.as_str())
                && face.style == style
        })
    }

    /// Removes all local faces (re-registered by the caller when font settings change).
    pub fn clear_local(&mut self) {
        self.faces.truncate(self.builtin_count);
        self.choose_primary();
    }

    fn has_local_family(&self, name: &str) -> bool {
        self.faces
            .get(self.builtin_count..)
            .unwrap_or_default()
            .iter()
            .any(|face| face.family.as_deref() == Some(name))
    }

    fn choose_primary(&mut self) {
        // Inspect only the first family in the list: it is the user's chosen font (bundled/generic maps to built-in); use its bytes if available,
        // otherwise (no permission, or WebKit without queryLocalFonts) delegate to the platform rasterizer to preserve the user's chosen font.
        let primary = match self.families.first() {
            Some(name) if self.has_local_family(name) => (Primary::Local, Some(name.clone())),
            Some(name) if !BUILTIN_NAMES.contains(&name.as_str()) => (Primary::Platform, None),
            _ => (Primary::Builtin, None),
        };
        (self.primary, self.primary_family) = primary;
        self.resolved.clear();
        self.ascii = [[None; 128]; 4];
        self.shaped.clear();
    }

    /// Picks a face by style within a set of faces: prefers an exact style match, falling back to regular with synthesized bold/italic.
    fn pick(&self, family: Option<&str>, style: u8, c: char) -> Option<(FaceId, Synthesis)> {
        let candidates = || {
            self.faces
                .iter()
                .enumerate()
                .filter(move |(index, face)| match family {
                    None => *index < self.builtin_count,
                    Some(name) => {
                        *index >= self.builtin_count && face.family.as_deref() == Some(name)
                    }
                })
        };
        let exact = candidates().find(|(_, face)| face.style == style && face.has(c));
        let (index, face) = exact
            .or_else(|| {
                candidates().find(|(_, face)| face.style & style == face.style && face.has(c))
            })
            .or_else(|| candidates().find(|(_, face)| face.has(c)))?;
        let synthesis = Synthesis {
            bold: style & Style::BOLD != 0 && face.style & Style::BOLD == 0,
            italic: style & Style::ITALIC != 0 && face.style & Style::ITALIC == 0,
        };
        Some((FaceId(u16::try_from(index).ok()?), synthesis))
    }

    /// Determines how to draw this grapheme cluster (first char `c`, full text `text`). Cached by (first char, style); multi-code-point clusters are not cached.
    pub fn resolve(&mut self, text: &str, style: u8) -> Resolved {
        let mut chars = text.chars();
        let Some(first) = chars.next() else {
            return Resolved::Platform;
        };
        let single = chars.next().is_none();
        let style = style & (Style::BOLD | Style::ITALIC);
        if single && first.is_ascii() {
            if let Some(&Some(found)) = self
                .ascii
                .get(usize::from(style))
                .and_then(|row| row.get(first as usize))
            {
                return found;
            }
        } else if single && let Some(found) = self.resolved.get(&(first, style)) {
            return *found;
        }
        let found = self.resolve_uncached(text, first, style);
        if single && first.is_ascii() {
            if let Some(slot) = self
                .ascii
                .get_mut(usize::from(style))
                .and_then(|row| row.get_mut(first as usize))
            {
                *slot = Some(found);
            }
        } else if single {
            self.resolved.insert((first, style), found);
        }
        found
    }

    fn resolve_uncached(&self, text: &str, first: char, style: u8) -> Resolved {
        if sprite::is_sprite(first) {
            return Resolved::Sprite(first);
        }
        // Multi-code-point grapheme clusters (emoji sequences, combining marks) require the face to cover every non-control code point, otherwise delegate to the platform.
        let covers = |id: FaceId| {
            let Some(face) = self.faces.get(usize::from(id.0)) else {
                return false;
            };
            text.chars()
                .filter(|c| !matches!(c, '\u{200d}' | '\u{fe0e}' | '\u{fe0f}'))
                .all(|c| face.has(c))
        };
        // Emoji requested in color presentation (with VS16) skip text faces.
        if text.contains('\u{fe0f}') {
            return Resolved::Platform;
        }
        let mut order: Vec<Option<&str>> = Vec::new();
        match self.primary {
            Primary::Platform => return Resolved::Platform,
            Primary::Local => order.push(self.primary_family.as_deref()),
            Primary::Builtin => {}
        }
        // Local fallback families: families registered beyond the primary font (Nerd Font, etc.), in registration order.
        let mut seen: Vec<&str> = Vec::new();
        for face in self.faces.get(self.builtin_count..).unwrap_or_default() {
            if let Some(name) = face.family.as_deref()
                && Some(name) != self.primary_family.as_deref()
                && !seen.contains(&name)
            {
                seen.push(name);
            }
        }
        if self.primary == Primary::Builtin {
            order.push(None);
            order.extend(seen.iter().map(|name| Some(*name)));
        } else {
            order.extend(seen.iter().map(|name| Some(*name)));
            order.push(None);
        }
        for family in order {
            if let Some((id, synthesis)) = self.pick(family, style, first)
                && covers(id)
            {
                return Resolved::Face(id, synthesis);
            }
        }
        Resolved::Platform
    }

    /// Shapes a run: `cells` are `(char, run-relative cell index)`; multiple code points in the same cell (combining marks) share the same index.
    pub fn shape(&mut self, face: FaceId, cells: &[(char, u16)]) -> &[ShapedGlyph] {
        let key = shape_hash(face, cells);
        let hit = self
            .shaped
            .get(&key)
            .is_some_and(|entry| entry.face == face && *entry.text == *cells);
        if !hit {
            if self.shaped.len() >= SHAPE_CACHE_LIMIT {
                self.shaped.clear();
            }
            let glyphs = self.shape_uncached(face, cells);
            self.shaped.insert(
                key,
                ShapeEntry {
                    face,
                    text: cells.into(),
                    glyphs,
                },
            );
        }
        self.shaped.get(&key).map_or(&[], |entry| &entry.glyphs)
    }

    /// Shapes a run into a caller-reused `out` buffer, avoiding per-run `.to_vec()` allocations on the hot path.
    pub fn shape_into(&mut self, face: FaceId, cells: &[(char, u16)], out: &mut Vec<ShapedGlyph>) {
        out.clear();
        out.extend_from_slice(self.shape(face, cells));
    }

    fn shape_uncached(&mut self, id: FaceId, cells: &[(char, u16)]) -> Vec<ShapedGlyph> {
        let mut buffer = self.buffer.take().unwrap_or_default();
        for (c, cell) in cells {
            buffer.add(*c, u32::from(*cell));
        }
        buffer.guess_segment_properties();
        // Terminals do not perform bidirectional layout: always shape left-to-right.
        buffer.set_direction(rustybuzz::Direction::LeftToRight);
        let script = buffer.script();
        let Some(face) = self.faces.get_mut(usize::from(id.0)) else {
            self.buffer = Some(buffer);
            return Vec::new();
        };
        let Some(shaper) = rustybuzz::Face::from_slice(&face.bytes, face.index) else {
            self.buffer = Some(buffer);
            return Vec::new();
        };
        let tag = script.tag().to_bytes();
        let plan = face.plans.entry(tag).or_insert_with(|| {
            rustybuzz::ShapePlan::new(
                &shaper,
                rustybuzz::Direction::LeftToRight,
                Some(script),
                None,
                &[],
            )
        });
        let output = rustybuzz::shape_with_plan(&shaper, plan, buffer);
        let scale = self.size / face.units_per_em;
        let glyphs = output
            .glyph_infos()
            .iter()
            .zip(output.glyph_positions())
            .map(|(info, position)| ShapedGlyph {
                cell: u16::try_from(info.cluster).unwrap_or(u16::MAX),
                glyph: u16::try_from(info.glyph_id).unwrap_or(0),
                x: f32_from_i32(position.x_offset) * scale,
                y: -f32_from_i32(position.y_offset) * scale,
            })
            .collect();
        self.buffer = Some(output.clear());
        glyphs
    }

    /// Shapes one line of proportional text (UI labels such as pane title bars, SIGO-529) into `out`: unlike [`Self::shape`], glyphs are
    /// placed by accumulated advance (`x` is the pen offset from the line start plus the shaping offset) and `cell` is the char index of the
    /// glyph's cluster. Returns the line's advance width in device pixels. Not cached (callers cache by run).
    pub fn shape_line(&mut self, id: FaceId, text: &str, out: &mut Vec<ShapedGlyph>) -> f32 {
        out.clear();
        let mut buffer = self.buffer.take().unwrap_or_default();
        for (index, c) in text.chars().enumerate() {
            buffer.add(c, u32::try_from(index).unwrap_or(u32::MAX));
        }
        buffer.guess_segment_properties();
        buffer.set_direction(rustybuzz::Direction::LeftToRight);
        let script = buffer.script();
        let Some(face) = self.faces.get_mut(usize::from(id.0)) else {
            self.buffer = Some(buffer);
            return 0.0;
        };
        let Some(shaper) = rustybuzz::Face::from_slice(&face.bytes, face.index) else {
            self.buffer = Some(buffer);
            return 0.0;
        };
        let plan = face
            .plans
            .entry(script.tag().to_bytes())
            .or_insert_with(|| {
                rustybuzz::ShapePlan::new(
                    &shaper,
                    rustybuzz::Direction::LeftToRight,
                    Some(script),
                    None,
                    &[],
                )
            });
        let output = rustybuzz::shape_with_plan(&shaper, plan, buffer);
        let scale = self.size / face.units_per_em;
        let mut pen = 0.0f32;
        for (info, position) in output.glyph_infos().iter().zip(output.glyph_positions()) {
            out.push(ShapedGlyph {
                cell: u16::try_from(info.cluster).unwrap_or(u16::MAX),
                glyph: u16::try_from(info.glyph_id).unwrap_or(0),
                x: pen + f32_from_i32(position.x_offset) * scale,
                y: -f32_from_i32(position.y_offset) * scale,
            });
            pen += f32_from_i32(position.x_advance) * scale;
        }
        self.buffer = Some(output.clear());
        pen
    }

    /// Ascent and descent of `face` (both positive) in device pixels at the current size.
    pub fn line_metrics(&self, face: FaceId) -> (f32, f32) {
        let Some(face) = self.faces.get(usize::from(face.0)) else {
            return (0.0, 0.0);
        };
        let metrics = face.swash().metrics(&[]);
        let scale = self.size / f32::from(metrics.units_per_em.max(1));
        (metrics.ascent * scale, metrics.descent * scale)
    }

    /// Glyph ID for this character in the face (for tests and diagnostics).
    pub fn glyph_id(&self, face: FaceId, c: char) -> u16 {
        self.faces
            .get(usize::from(face.0))
            .map_or(0, |face| face.swash().charmap().map(c))
    }

    /// Rasterizes a glyph with swash: color glyphs (COLR, sbix/CBDT bitmaps) produce premultiplied RGBA, others produce grayscale coverage. Returns `None` for empty glyphs.
    pub fn rasterize(
        &mut self,
        face: FaceId,
        glyph: u16,
        synthesis: Synthesis,
    ) -> Option<RasterGlyph> {
        let face = self.faces.get(usize::from(face.0))?;
        let font = face.swash();
        let mut scaler = self.scale.builder(font).size(self.size).hint(false).build();
        let sources = [
            Source::ColorOutline(0),
            Source::ColorBitmap(StrikeWith::BestFit),
            Source::Outline,
        ];
        let mut render = Render::new(&sources);
        render.format(Format::Alpha);
        if synthesis.bold {
            // Matches browser synthetic bold closely: adds roughly 1/24 em to each side of strokes.
            render.embolden((self.size / 24.0).max(0.5));
        }
        if synthesis.italic {
            render.transform(Some(Transform::skew(
                Angle::from_degrees(14.0),
                Angle::ZERO,
            )));
        }
        let image = render.render(&mut scaler, glyph)?;
        let placement = image.placement;
        if placement.width == 0 || placement.height == 0 {
            return None;
        }
        let color = matches!(image.content, Content::Color);
        let mut data = image.data;
        match image.content {
            Content::Color => premultiply(&mut data),
            Content::SubpixelMask => {
                data = data
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .map(|pixel| pixel[1])
                    .collect();
            }
            Content::Mask => {}
        }
        if !color && data.iter().all(|alpha| *alpha == 0) {
            return None;
        }
        Some(RasterGlyph {
            left: placement.left,
            top: placement.top,
            width: u16::try_from(placement.width).ok()?,
            height: u16::try_from(placement.height).ok()?,
            color,
            data,
        })
    }
}

/// Converts unpremultiplied RGBA to premultiplied in place (shaders blend with premultiplied alpha).
pub fn premultiply(rgba: &mut [u8]) {
    for pixel in rgba.as_chunks_mut::<4>().0 {
        let alpha = u16::from(pixel[3]);
        for channel in &mut pixel[..3] {
            *channel = u8::try_from((u16::from(*channel) * alpha + 127) / 255).unwrap_or(u8::MAX);
        }
    }
}

/// Splits a CSS font-family list into lowercase family names.
pub fn parse_families(list: &str) -> Vec<String> {
    list.split(',')
        .map(|name| name.trim().trim_matches(['"', '\'']).trim().to_lowercase())
        .filter(|name| !name.is_empty())
        .collect()
}

/// FNV-1a: fast and allocation-free (computed every frame for the shaping cache).
fn shape_hash(face: FaceId, cells: &[(char, u16)]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64 ^ u64::from(face.0);
    for (c, cell) in cells {
        for byte in (u32::from(*c) | u32::from(*cell) << 21).to_le_bytes() {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
    }
    hash
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
