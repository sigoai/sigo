//! Title bar text through the shared glyph atlas (SIGO-529, ADR-0047 decision 2): a run of UI text is resolved and shaped with the same
//! rustybuzz / swash [`FontStack`] as terminal cells, its glyphs are rasterized once into the shared [`Atlas`], and the run becomes
//! [`GlyphInstance`]s that the glyph pipeline draws. No per-run bitmap is rasterized or uploaded.
//!
//! Unlike terminal cells, glyphs are placed by accumulated advance (proportional text). Clusters the font stack cannot draw (geometric
//! sprites and platform-only clusters such as CJK or color emoji) are skipped for now.

use crate::atlas::{Atlas, AtlasFull, Bitmap, GlyphKey};
use crate::chrome::Rgba;
use crate::font::{FaceId, FontStack, Resolved, ShapedGlyph, Style, Synthesis};
use crate::glyphs::{GlyphInstance, glyph_flags};

/// One title bar text run (device pixels).
#[derive(Clone, Debug, PartialEq)]
pub struct TextRun<'a> {
    pub text: &'a str,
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

/// Byte range of consecutive chars drawn by one face (`None`: not drawable by the font stack).
type Segment = (usize, usize, Option<(FaceId, Synthesis)>);

/// Consecutive chars drawn by one face.
fn segments(fonts: &mut FontStack, text: &str, bold: bool) -> Vec<Segment> {
    let style = if bold { Style::BOLD } else { 0 };
    let mut out: Vec<Segment> = Vec::new();
    let mut buffer = [0u8; 4];
    for (index, c) in text.char_indices() {
        let face = match fonts.resolve(c.encode_utf8(&mut buffer), style) {
            Resolved::Face(face, synthesis) => Some((face, synthesis)),
            Resolved::Sprite(_) | Resolved::Platform => None,
        };
        let end = index + c.len_utf8();
        match out.last_mut() {
            Some((_, last_end, last_face)) if *last_face == face => *last_end = end,
            _ => out.push((index, end, face)),
        }
    }
    out
}

/// Lay out `run` into glyph instances appended to `out`, rasterizing missing glyphs into `atlas`. Returns the run's advance width.
pub fn layout_text(
    fonts: &mut FontStack,
    atlas: &mut Atlas,
    run: &TextRun<'_>,
    out: &mut Vec<GlyphInstance>,
) -> Result<f32, AtlasFull> {
    let color = u32::from(run.color[0])
        | u32::from(run.color[1]) << 8
        | u32::from(run.color[2]) << 16
        | u32::from(run.color[3]) << 24;
    let (clip_left, clip_right) = (run.clip[0].round(), run.clip[1].round());
    let mut shaped: Vec<ShapedGlyph> = Vec::new();
    let mut pen = run.x;
    for (start, end, face) in segments(fonts, run.text, run.bold) {
        let Some((face, synthesis)) = face else {
            continue;
        };
        let width = fonts.shape_line(face, &run.text[start..end], &mut shaped);
        let synthesis_bits = u8::from(synthesis.bold) | u8::from(synthesis.italic) << 1;
        for glyph in &shaped {
            let key = GlyphKey::Face {
                face: face.0,
                glyph: glyph.glyph,
                synthesis: synthesis_bits,
            };
            let entry = match atlas.get(&key) {
                Some(found) => found,
                None => {
                    let bitmap = fonts
                        .rasterize(face, glyph.glyph, synthesis)
                        .and_then(|raster| {
                            Some(Bitmap {
                                width: raster.width,
                                height: raster.height,
                                left: i16::try_from(raster.left).ok()?,
                                top: i16::try_from(raster.top).ok()?,
                                color: raster.color,
                                data: raster.data,
                            })
                        });
                    atlas.insert(key, bitmap)?
                }
            };
            let Some(entry) = entry else {
                continue;
            };
            let slot = entry.slot;
            let left = (pen + glyph.x + f32::from(entry.left)).round();
            let top = (run.baseline + glyph.y - f32::from(entry.top)).round();
            // Crop whole texel columns outside the clip (glyphs are drawn at integer pixels, one texel per pixel).
            let right = left + f32::from(slot.width);
            let cut_left = (clip_left - left).max(0.0);
            let cut_right = (right - clip_right).max(0.0);
            let width = f32::from(slot.width) - cut_left - cut_right;
            if width <= 0.0 {
                continue;
            }
            let texel_x = u32::from(slot.x) + cut_left as u32;
            out.push(GlyphInstance {
                rect: [left + cut_left, top, width, f32::from(slot.height)],
                slot: [
                    texel_x | u32::from(slot.y) << 16,
                    width as u32 | u32::from(slot.height) << 16,
                ],
                color,
                flags: if entry.color { glyph_flags::COLOR } else { 0 },
            });
        }
        pen += width;
    }
    Ok(pen - run.x)
}

/// Advance width of `text` as [`layout_text`] lays it out (device pixels), for ellipsis fitting.
pub fn measure_text(fonts: &mut FontStack, text: &str, bold: bool) -> f32 {
    let mut shaped = Vec::new();
    segments(fonts, text, bold)
        .into_iter()
        .filter_map(|(start, end, face)| Some((start, end, face?)))
        .map(|(start, end, (face, _))| fonts.shape_line(face, &text[start..end], &mut shaped))
        .sum()
}

#[cfg(test)]
#[path = "chrome_text_tests.rs"]
mod tests;
