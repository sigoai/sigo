//! Glyph instances (SIGO-184): a row of cells is converted via the font stack into glyphs to draw, one instance per glyph (rect + atlas slot + color).
//!
//! Contiguous cells in a row drawn with the same font and style are grouped into a run for rustybuzz shaping (ligatures, combining marks); geometric glyphs are drawn at the grid-snapped
//! cell dimensions; grapheme clusters missing from the font stack are handed to the platform rasterizer and aligned to the cell's top-left corner. All glyph positions are rounded to device pixels
//! (the atlas is sampled at integer texels with no subpixel positioning).

use bytemuck::{Pod, Zeroable};

use crate::atlas::{Atlas, AtlasFull, Bitmap, Entry, GlyphKey, GlyphStyle};
use crate::color::Paint;
use crate::font::{FaceId, Resolved, ShapedGlyph, Synthesis};
use crate::grid::{Cell, Grid, TextKey, TextRef, attrs};
use crate::numeric::{f32_from_i32, saturating_i32};
use crate::scene::{Inputs, Metrics, pack};

/// Scratch workspace reused across rows/frames for glyph building, eliminating per-row temporary Vec heap allocations.
#[derive(Default)]
pub struct GlyphScratch {
    paints: Vec<Paint>,
    run_chars: Vec<(char, u16)>,
    shaped: Vec<ShapedGlyph>,
}

/// Glyph instance flag bits (matching constants in `glyph.wgsl`).
pub mod glyph_flags {
    /// Slot is in the color page (premultiplied RGBA); otherwise in the coverage page.
    pub const COLOR: u32 = 1;
}

/// A single glyph instance: rectangle (device pixels x, y, w, h; may extend beyond the cell), atlas slot (x | y << 16, w | h << 16), color
/// (foreground RGB and coverage multiplier), and flags. The high 16 bits of the flags store the
/// texel offset of the mixed-color foreground weights, or zero when there are none.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Pod, Zeroable)]
pub struct GlyphInstance {
    pub rect: [f32; 4],
    pub slot: [u32; 2],
    pub color: u32,
    pub flags: u32,
}

/// Metadata for the run currently being accumulated (character buffer reuses [`GlyphScratch::run_chars`]).
#[derive(Clone, Copy)]
struct RunMeta {
    face: FaceId,
    synthesis: Synthesis,
    start: usize,
}

/// Text for a single cell (grapheme cluster text comes from the grid's intern table).
fn cell_text<'g>(grid: &'g Grid, cell: &Cell, buffer: &'g mut [u8; 4]) -> Option<&'g str> {
    if cell.attrs & attrs::INVISIBLE != 0 {
        return None;
    }
    match grid.text(cell.text) {
        TextRef::Blank | TextRef::Char(' ') => None,
        TextRef::Char(c) => Some(&*c.encode_utf8(buffer)),
        TextRef::Cluster(text) => Some(text),
    }
}

fn cell_style(cell: &Cell) -> GlyphStyle {
    GlyphStyle(
        (u8::from(cell.attrs & attrs::BOLD != 0) * GlyphStyle::BOLD)
            | (u8::from(cell.attrs & attrs::ITALIC != 0) * GlyphStyle::ITALIC),
    )
}

/// Baseline for row `y` (device pixels, rounded).
fn baseline(metrics: &Metrics, y: u16) -> f32 {
    (f32::from(y) * metrics.cell_height * metrics.dpr + metrics.baseline * metrics.dpr).round()
}

/// Rebuild glyph instances for viewport row `y` (clears and writes into `out`). Rows come from the interaction overlay (top rows are history rows during scrollback, SIGO-185),
/// and colors are remapped through the overlay for selection colors. Returns [`AtlasFull`] when the atlas reaches its limit; this row may be missing glyphs.
pub fn build_row(
    grid: &Grid,
    y: u16,
    inputs: &mut Inputs<'_>,
    scratch: &mut GlyphScratch,
    out: &mut Vec<GlyphInstance>,
) -> Result<(), AtlasFull> {
    let row: &[Cell] = inputs.overlay.row(grid, y).unwrap_or(&[]);
    build_cells(grid, row, y, true, inputs, scratch, out)
}

/// Lay out a row of cells as glyph instances at row `y` (clears and writes into `out`); applies selection/match colors for viewport row `y` when `restyle` is set.
/// Also used for the row just above the viewport during sub-row scrolling (SIGO-192), laid out at row 0 and shifted upward by the scene.
pub fn build_cells(
    grid: &Grid,
    row: &[Cell],
    y: u16,
    restyle: bool,
    inputs: &mut Inputs<'_>,
    scratch: &mut GlyphScratch,
    out: &mut Vec<GlyphInstance>,
) -> Result<(), AtlasFull> {
    out.clear();
    let overlay = inputs.overlay;
    let needs_restyle = restyle && overlay.has_restyle();
    let row = row.get(..usize::from(grid.cols())).unwrap_or(row);
    scratch.paints.clear();
    scratch.paints.reserve(row.len());
    for (x, cell) in row.iter().enumerate() {
        let paint = inputs.theme.paint(cell);
        scratch.paints.push(if needs_restyle {
            overlay.restyle(paint, u16::try_from(x).unwrap_or(u16::MAX), y)
        } else {
            paint
        });
    }
    let baseline = baseline(&inputs.metrics, y);
    let row_top = inputs.metrics.row_edge(usize::from(y));
    let row_height = u16::try_from(inputs.metrics.row_edge(usize::from(y) + 1) - row_top)
        .unwrap_or(1)
        .max(1);
    let mut failed = Ok(());
    let mut run: Option<RunMeta> = None;
    scratch.run_chars.clear();
    let mut buffer = [0u8; 4];
    for (x, cell) in row.iter().enumerate() {
        if cell.width == 0 {
            continue;
        }
        let Some(text) = cell_text(grid, cell, &mut buffer) else {
            // Ligatures do not cross whitespace: flush the current run on whitespace so trailing spaces do not enter shaping and word-level cache hit rates stay high during fast output.
            if let Some(done) = run.take()
                && let Err(full) = flush(done, baseline, 0, inputs, scratch, out)
            {
                failed = Err(full);
            }
            continue;
        };
        let style = cell_style(cell);
        let resolved = inputs.fonts.resolve(text, style.0);
        if let Resolved::Face(face, synthesis) = resolved {
            if run
                .as_ref()
                .is_some_and(|current| current.face != face || current.synthesis != synthesis)
                && let Some(done) = run.take()
                && let Err(full) = flush(done, baseline, 0, inputs, scratch, out)
            {
                failed = Err(full);
            }
            let current = run.get_or_insert_with(|| {
                scratch.run_chars.clear();
                RunMeta {
                    face,
                    synthesis,
                    start: x,
                }
            });
            let cell_index = u16::try_from(x - current.start).unwrap_or(u16::MAX);
            scratch
                .run_chars
                .extend(text.chars().map(|c| (c, cell_index)));
            continue;
        }
        if let Some(done) = run.take()
            && let Err(full) = flush(done, baseline, 0, inputs, scratch, out)
        {
            failed = Err(full);
        }
        let cluster = Cluster {
            key: cell.text,
            text,
            style,
            x,
            top: row_top,
            height: row_height,
            cells: cell.width,
        };
        #[expect(
            clippy::indexing_slicing,
            reason = "`scratch.paints` gets one entry per cell of `row` in the loop above and `x` enumerates the same `row`"
        )]
        let paint = scratch.paints[x];
        if let Err(full) = place_single(&cluster, resolved, paint, inputs, out) {
            failed = Err(full);
        }
    }
    if let Some(done) = run.take()
        && let Err(full) = flush(done, baseline, 0, inputs, scratch, out)
    {
        failed = Err(full);
    }
    failed
}

/// A single cell placed individually (not shaped with neighboring cells).
struct Cluster<'t> {
    key: TextKey,
    text: &'t str,
    style: GlyphStyle,
    x: usize,
    top: i32,
    height: u16,
    cells: u8,
}

/// Place a cell not in a run: a geometric glyph or a grapheme cluster drawn by the platform rasterizer, aligned to the cell's top-left corner.
fn place_single(
    cluster: &Cluster<'_>,
    resolved: Resolved,
    paint: Paint,
    inputs: &mut Inputs<'_>,
    out: &mut Vec<GlyphInstance>,
) -> Result<(), AtlasFull> {
    let metrics = inputs.metrics;
    let (x, cells) = (cluster.x, usize::from(cluster.cells.max(1)));
    let top = cluster.top;
    let height = cluster.height;
    let left = metrics.column_edge(x);
    let right = metrics.column_edge(x + cells);
    let width = u16::try_from(right - left).unwrap_or(1).max(1);
    let placed = match resolved {
        Resolved::Sprite(c) => {
            let key = GlyphKey::Sprite { c, width, height };
            lookup(inputs.atlas, key, || {
                crate::font::sprite::draw(c, width, height).map(|data| Bitmap {
                    width,
                    height,
                    left: 0,
                    top: 0,
                    color: false,
                    foreground: None,
                    data,
                })
            })
        }
        _ => {
            let key = GlyphKey::Platform {
                text: cluster.key,
                style: cluster.style,
                cells: cluster.cells,
            };
            // Add one extra cell width: emojis and symbols in browser fonts are often wider than a single cell (e.g. ❤️ occupies one cell), so overflow is still drawn,
            // and fully transparent columns on the right are trimmed after rasterization to avoid wasting atlas space.
            let extra = metrics.column_edge(x + cells + 1) - right;
            let slot_width = width.saturating_add(u16::try_from(extra).unwrap_or(0));
            let rasterizer = &mut *inputs.rasterizer;
            let (text, style) = (cluster.text, cluster.style);
            match inputs.atlas.get(&key) {
                Some(found) => Ok(found),
                None => {
                    let bitmap = rasterizer
                        .rasterize(text, style, slot_width, height)
                        .map(trim_right);
                    if rasterizer.last_was_placeholder() {
                        // Never write a placeholder into the atlas: rebuilding the row after the
                        // off-thread rasterizer completes will fetch and cache the real bitmap.
                        Ok(None)
                    } else {
                        inputs.atlas.insert(key, bitmap)
                    }
                }
            }
        }
    };
    if let Some(entry) = placed? {
        out.push(instance(&entry, left, top, paint));
    }
    Ok(())
}

/// Place a single cell (used for the interaction overlay's preedit string, SIGO-185): resolves, shapes, and rasterizes with the same rules as screen cells, using color `paint`.
pub fn place_cell(
    grid: &Grid,
    key: TextKey,
    (col, row, cells): (u16, u16, u8),
    paint: Paint,
    inputs: &mut Inputs<'_>,
    scratch: &mut GlyphScratch,
    out: &mut Vec<GlyphInstance>,
) -> Result<(), AtlasFull> {
    let cell = Cell {
        text: key,
        width: cells.max(1),
        ..Cell::BLANK
    };
    let mut buffer = [0u8; 4];
    let Some(text) = cell_text(grid, &cell, &mut buffer) else {
        return Ok(());
    };
    let style = GlyphStyle(0);
    let resolved = inputs.fonts.resolve(text, style.0);
    let x = usize::from(col);
    if let Resolved::Face(face, synthesis) = resolved {
        scratch.paints.clear();
        scratch.paints.push(paint);
        scratch.run_chars.clear();
        scratch.run_chars.extend(text.chars().map(|c| (c, 0)));
        return flush(
            RunMeta {
                face,
                synthesis,
                start: x,
            },
            baseline(&inputs.metrics, row),
            x,
            inputs,
            scratch,
            out,
        );
    }
    let top = inputs.metrics.row_edge(usize::from(row));
    let height = u16::try_from(inputs.metrics.row_edge(usize::from(row) + 1) - top)
        .unwrap_or(1)
        .max(1);
    let cluster = Cluster {
        key,
        text,
        style,
        x,
        top,
        height,
        cells,
    };
    place_single(&cluster, resolved, paint, inputs, out)
}

/// Trim fully transparent columns on the right edge of the bitmap (keeping at least one column).
fn trim_right(mut bitmap: Bitmap) -> Bitmap {
    let channels = if bitmap.color { 4 } else { 1 };
    let (width, height) = (usize::from(bitmap.width), usize::from(bitmap.height));
    let stride = width * channels;
    let alpha = |x: usize, y: usize| {
        bitmap
            .data
            .get(y * stride + x * channels + channels - 1)
            .copied()
            .unwrap_or(0)
    };
    let used = (0..width)
        .rev()
        .find(|x| (0..height).any(|y| alpha(*x, y) != 0))
        .map_or(1, |x| x + 1);
    if used == width {
        return bitmap;
    }
    bitmap.data = trim_rows(&bitmap.data, stride, used * channels);
    if let Some(foreground) = &mut bitmap.foreground {
        *foreground = trim_rows(foreground, width, used);
    }
    bitmap.width = u16::try_from(used).unwrap_or(bitmap.width);
    bitmap
}

fn trim_rows(data: &[u8], stride: usize, used: usize) -> Vec<u8> {
    data.chunks_exact(stride)
        .flat_map(|row| row.iter().take(used).copied())
        .collect()
}

pub(crate) fn atlas_flags(entry: &Entry) -> u32 {
    let color = if entry.color { glyph_flags::COLOR } else { 0 };
    let foreground_offset = if entry.has_foreground {
        entry.slot.width
    } else {
        0
    };
    color | (u32::from(foreground_offset) << 16)
}

fn lookup(
    atlas: &mut Atlas,
    key: GlyphKey,
    rasterize: impl FnOnce() -> Option<Bitmap>,
) -> Result<Option<Entry>, AtlasFull> {
    match atlas.get(&key) {
        Some(found) => Ok(found),
        None => atlas.insert(key, rasterize()),
    }
}

fn instance(entry: &Entry, x: i32, y: i32, paint: Paint) -> GlyphInstance {
    let slot = entry.slot;
    GlyphInstance {
        rect: [
            f32_from_i32(x),
            f32_from_i32(y),
            f32::from(slot.width),
            f32::from(slot.height),
        ],
        slot: [
            u32::from(slot.x) | u32::from(slot.y) << 16,
            u32::from(slot.width) | u32::from(slot.height) << 16,
        ],
        color: pack(paint.text, paint.coverage),
        flags: atlas_flags(entry),
    }
}

/// Shape a run and place its glyphs: each glyph is placed at the origin of its cluster's cell (grid line + baseline), plus shaping and bitmap offsets.
/// `scratch.paints[i]` is the color for cell `offset + i`.
fn flush(
    run: RunMeta,
    baseline: f32,
    offset: usize,
    inputs: &mut Inputs<'_>,
    scratch: &mut GlyphScratch,
    out: &mut Vec<GlyphInstance>,
) -> Result<(), AtlasFull> {
    inputs
        .fonts
        .shape_into(run.face, &scratch.run_chars, &mut scratch.shaped);
    let mut failed = Ok(());
    let synthesis_bits = u8::from(run.synthesis.bold) | u8::from(run.synthesis.italic) << 1;
    for glyph in &scratch.shaped {
        let x = run.start + usize::from(glyph.cell);
        let Some(&paint) = x
            .checked_sub(offset)
            .and_then(|index| scratch.paints.get(index))
        else {
            continue;
        };
        let key = GlyphKey::Face {
            face: run.face.0,
            glyph: glyph.glyph,
            synthesis: synthesis_bits,
        };
        let entry = match inputs.atlas.get(&key) {
            Some(found) => Ok(found),
            None => {
                let fonts = &mut *inputs.fonts;
                let raster = fonts
                    .rasterize(run.face, glyph.glyph, run.synthesis)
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
                inputs.atlas.insert(key, raster)
            }
        };
        match entry {
            Ok(Some(entry)) => {
                let origin_x = f32_from_i32(inputs.metrics.column_edge(x)) + glyph.x;
                let origin_y = baseline + glyph.y;
                let left = saturating_i32((origin_x + f32::from(entry.left)).round());
                let top = saturating_i32((origin_y - f32::from(entry.top)).round());
                out.push(instance(&entry, left, top, paint));
            }
            Ok(None) => {}
            Err(full) => failed = Err(full),
        }
    }
    failed
}
