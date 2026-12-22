//! Turns the screen mirror into GPU instances: one cell instance per cell (background + underline/strikethrough), with 4 cursor instances at the end; glyphs form a separate group of
//! glyph instances ([`crate::glyphs`], SIGO-184) that can extend beyond their own cell (italics, ligatures, wide glyphs). Draw order is cells, glyphs, then cursor.
//!
//! Only dirty rows are rebuilt, returning changed cell instance ranges so the GPU uploads only those ranges; glyph instances are uploaded as a whole group when changed. Geometry and cursor shapes match CanvasRenderer:
//! solid block / bar (width max(2, floor(cell_width * 0.15))) / underline (height max(2, floor(cell_height * 0.15))), and a 1px hollow box when unfocused;
//! underline is a 1px line 2px below the baseline, and strikethrough is at half the cell height. All coordinates are in device pixels.

use std::ops::Range;

use bytemuck::{Pod, Zeroable};

use crate::atlas::{Atlas, AtlasFull, Rasterizer};
use crate::color::{Paint, Rgb, Theme};
use crate::font::FontStack;
use crate::glyphs::{self, GlyphInstance, GlyphScratch};
use crate::grid::{Cell, Grid, UnderlineStyle, attrs};
use crate::numeric::{f32_from_i32, f32_from_usize, saturating_i32, saturating_u16};
use crate::overlay::Overlay;

/// Cell instance flags (matching constants of the same name in the shader).
pub mod flags {
    pub const SOLID: u32 = 2;
    pub const UNDERLINE: u32 = 4;
    pub const STRIKE: u32 = 8;
    /// Do not translate with sub-row scrolling (scrollbar, SIGO-192).
    pub const PINNED: u32 = 16;
    /// Capsule in `fg`, antialiased over `bg` (scrollbar thumb).
    pub const CAPSULE: u32 = 32;
    /// Underline style (bits 8-10, set together with UNDERLINE; single underline sets no extra bits).
    pub const UNDERLINE_DOUBLE: u32 = 2 << 8;
    pub const UNDERLINE_CURLY: u32 = 3 << 8;
    pub const UNDERLINE_DOTTED: u32 = 4 << 8;
    pub const UNDERLINE_DASHED: u32 = 5 << 8;
}

/// A single cell instance: rect (device pixels x, y, w, h), line color (underline/strikethrough, including coverage multiplier), background color, and flags.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Pod, Zeroable)]
pub struct Instance {
    pub rect: [f32; 4],
    pub fg: u32,
    pub bg: u32,
    pub flags: u32,
    pub pad: u32,
}

/// Number of instances reserved for the cursor per frame (four edges of a hollow box).
pub const CURSOR_INSTANCES: usize = 4;

/// Pack into r | g<<8 | b<<16 | a<<24 (unpacked with unpack4x8unorm in the shader).
pub fn pack(rgb: Rgb, alpha: u8) -> u32 {
    u32::from(rgb.0) | u32::from(rgb.1) << 8 | u32::from(rgb.2) << 16 | u32::from(alpha) << 24
}

/// Cell metrics (CSS pixels, equivalent to CanvasRenderer.getMetrics) and device pixel ratio.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Metrics {
    pub cell_width: f32,
    pub cell_height: f32,
    pub baseline: f32,
    pub dpr: f32,
}

impl Default for Metrics {
    fn default() -> Self {
        Self {
            cell_width: 9.0,
            cell_height: 17.0,
            baseline: 13.0,
            dpr: 1.0,
        }
    }
}

impl Metrics {
    pub fn device_cell(&self) -> (f32, f32) {
        (self.cell_width * self.dpr, self.cell_height * self.dpr)
    }

    /// Size of one cell slot in device pixels (rounded up).
    pub fn slot(&self) -> (u16, u16) {
        let (width, height) = self.device_cell();
        (saturating_u16(width.ceil()), saturating_u16(height.ceil()))
    }

    /// Underline band (cell-local device pixel Y coordinates, [start, end)): centered 1px line 2px below the baseline.
    pub fn underline(&self) -> (f32, f32) {
        (
            (self.baseline + 1.5) * self.dpr,
            (self.baseline + 2.5) * self.dpr,
        )
    }

    /// Device pixel position of grid line `index` (rounded): adjacent cells share the same line so geometric glyphs join seamlessly without gaps.
    pub fn column_edge(&self, index: usize) -> i32 {
        saturating_i32((f32_from_usize(index) * self.cell_width * self.dpr).round())
    }

    pub fn row_edge(&self, index: usize) -> i32 {
        saturating_i32((f32_from_usize(index) * self.cell_height * self.dpr).round())
    }

    /// Strikethrough band: centered 1px line at half the cell height.
    pub fn strike(&self) -> (f32, f32) {
        let middle = self.cell_height / 2.0;
        ((middle - 0.5) * self.dpr, (middle + 0.5) * self.dpr)
    }
}

/// Cursor shape from appearance settings (always drawn as a hollow box when unfocused).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CursorStyle {
    Block,
    Bar,
    Underline,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CursorLook {
    pub style: CursorStyle,
    pub focused: bool,
}

impl Default for CursorLook {
    fn default() -> Self {
        Self {
            style: CursorStyle::Block,
            focused: true,
        }
    }
}

/// Result of a [`Scene::update`] call.
#[derive(Debug, Default, PartialEq)]
pub struct Update {
    /// Instance count changed (grid resized); the GPU must recreate the instance buffer and upload it in full.
    pub resized: bool,
    /// Changed instance ranges (adjacent ranges merged).
    pub ranges: Vec<Range<usize>>,
    /// Screen glyph instances changed (count or content); the GPU uploads incrementally per [`Self::glyph_ranges`].
    pub glyphs: bool,
    /// Ranges of screen glyph instances to write to the GPU (adjacent ranges merged).
    pub glyph_ranges: Vec<Range<usize>>,
    /// Overlay glyph instances (preedit / predictive echo) changed and need re-uploading.
    pub overlay_glyphs: bool,
}

/// All inputs required to build the scene.
pub struct Inputs<'a> {
    pub theme: &'a Theme,
    pub metrics: Metrics,
    pub cursor: CursorLook,
    pub atlas: &'a mut Atlas,
    pub fonts: &'a mut FontStack,
    /// Fallback for grapheme clusters missing from the font stack (wasm: browser font stack).
    pub rasterizer: &'a mut dyn Rasterizer,
    /// Interactive overlay (selection, links, scrollbar, blink, preedit, scrollback history; SIGO-185).
    pub overlay: &'a Overlay,
}

#[derive(Default)]
pub struct Scene {
    instances: Vec<Instance>,
    /// Per-row glyph instances; `glyphs` is the flattened list concatenated by row.
    row_glyphs: Vec<Vec<GlyphInstance>>,
    /// Start offset and length of each row's glyphs within `glyphs`, for incremental patching and partial uploads.
    row_glyph_offsets: Vec<usize>,
    row_glyph_lens: Vec<usize>,
    glyphs: Vec<GlyphInstance>,
    /// Glyphs above the overlay (preedit string): re-uploaded only on content change, drawn after overlay instances.
    overlay_glyphs: Vec<GlyphInstance>,
    next_overlay_glyphs: Vec<GlyphInstance>,
    cols: u16,
    rows: u16,
    /// Instance slots reserved for the interactive overlay (after cursor; doubled on demand, see [`Overlay::layer_len`]).
    layer: usize,
    /// Glyphs for the row just above the viewport during sub-row scrolling (SIGO-192); cell instances are in [`Self::above_range`].
    above_glyphs: Vec<GlyphInstance>,
    /// Whether the row above the viewport is currently non-empty and active (skip per-frame clearing and upload when not sub-row scrolling).
    above_active: bool,
    /// Precomputed device pixel boundaries per column to avoid repeated float multiplication and rounding per cell.
    col_edges: Vec<f32>,
    col_edges_metrics: Option<Metrics>,
    /// Scratch buffer for cursor + overlay instances used to detect changes.
    cursor_layer_scratch: Vec<Instance>,
    /// Row indices rebuilt in the current frame (reused buffer).
    dirty_rows: Vec<usize>,
    /// Reused scratch workspace for building glyphs.
    glyph_scratch: GlyphScratch,
}

impl Scene {
    /// Cell instances with cursor instances at the end.
    pub fn instances(&self) -> &[Instance] {
        &self.instances
    }

    /// Glyph instances (drawn after cells and before the cursor).
    pub fn glyphs(&self) -> &[GlyphInstance] {
        &self.glyphs
    }

    /// Number of cell instances; followed by cursor and overlay instances (drawn on top of glyphs).
    pub fn cell_count(&self) -> usize {
        usize::from(self.cols) * usize::from(self.rows)
    }

    /// Cell instances for the row above the viewport (SIGO-192, partially exposed during sub-row scrolling): placed after the overlay and drawn with cells before glyphs.
    pub fn above_range(&self) -> Range<usize> {
        self.instances.len() - usize::from(self.cols)..self.instances.len()
    }

    /// Whether the row above the viewport currently needs drawing (skips an empty draw call when not sub-row scrolling).
    pub fn above_active(&self) -> bool {
        self.above_active
    }

    /// Glyph instances above the overlay (preedit string, SIGO-185), re-uploaded on change.
    pub fn overlay_glyphs(&self) -> &[GlyphInstance] {
        &self.overlay_glyphs
    }

    fn ensure_col_edges(&mut self, metrics: Metrics) {
        let needed = usize::from(self.cols) + 3;
        if self.col_edges_metrics == Some(metrics) && self.col_edges.len() >= needed {
            return;
        }
        self.col_edges.clear();
        self.col_edges.reserve(needed);
        for index in 0..needed {
            self.col_edges
                .push(f32_from_i32(metrics.column_edge(index)));
        }
        self.col_edges_metrics = Some(metrics);
    }

    fn build_overlay_glyphs(&mut self, grid: &Grid, inputs: &mut Inputs<'_>) -> bool {
        if !inputs.overlay.has_overlay_glyphs() {
            if self.overlay_glyphs.is_empty() {
                return false;
            }
            self.overlay_glyphs.clear();
            return true;
        }
        self.next_overlay_glyphs.clear();
        let overlay = inputs.overlay;
        let theme = inputs.theme;
        // Predictive echo (SIGO-191) below, preedit on top.
        for cell in overlay.prediction(grid) {
            let paint = Paint {
                background: theme.background,
                text: theme.foreground,
                coverage: 255,
            };
            let _ = glyphs::place_cell(
                grid,
                cell.text,
                (cell.col, cell.row, cell.width),
                paint,
                inputs,
                &mut self.glyph_scratch,
                &mut self.next_overlay_glyphs,
            );
        }
        for (cell, color) in overlay.preedit_glyphs(grid, theme) {
            let paint = Paint {
                background: theme.background,
                text: color,
                coverage: 255,
            };
            // If the atlas is full, draw only background and underline (the next frame will recycle the atlas and rebuild).
            let _ = glyphs::place_cell(
                grid,
                cell.text,
                (cell.col, cell.row, cell.width),
                paint,
                inputs,
                &mut self.glyph_scratch,
                &mut self.next_overlay_glyphs,
            );
        }
        if self.next_overlay_glyphs == self.overlay_glyphs {
            return false;
        }
        std::mem::swap(&mut self.overlay_glyphs, &mut self.next_overlay_glyphs);
        true
    }

    /// Rebuild instances for dirty rows of the grid and clear the grid's dirty flags.
    pub fn update(&mut self, grid: &mut Grid, inputs: &mut Inputs<'_>) -> Update {
        let mut update = Update::default();
        let layer = inputs.overlay.layer_len();
        if grid.cols() != self.cols
            || grid.rows() != self.rows
            || self.instances.is_empty()
            || layer > self.layer
        {
            self.cols = grid.cols();
            self.rows = grid.rows();
            self.layer = self.layer.max(layer).next_power_of_two();
            let count = usize::from(self.cols) * usize::from(self.rows)
                + CURSOR_INSTANCES
                + self.layer
                + usize::from(self.cols);
            self.instances = vec![Instance::default(); count];
            let rows = usize::from(self.rows);
            self.row_glyphs = vec![Vec::new(); rows];
            self.row_glyph_offsets = vec![0; rows];
            self.row_glyph_lens = vec![0; rows];
            self.glyphs.clear();
            self.above_glyphs.clear();
            self.above_active = false;
            grid.invalidate();
            update.resized = true;
        }
        self.ensure_col_edges(inputs.metrics);
        let mut full_glyph_rebuild = update.resized;
        self.dirty_rows.clear();
        if self.rebuild_rows(grid, inputs, &mut update.ranges).is_err() {
            // Atlas reached capacity: recycle (clear) and rebuild the current screen once, keeping only active glyphs;
            // in the extreme case where even one screen of glyphs does not fit, omit the ones that do not fit.
            inputs.atlas.reset();
            grid.invalidate();
            update.ranges.clear();
            self.dirty_rows.clear();
            full_glyph_rebuild = true;
            let _ = self.rebuild_rows(grid, inputs, &mut update.ranges);
        }
        let rebuilt = !self.dirty_rows.is_empty();
        let mut above_changed = false;
        let mut above_len_changed = false;
        if rebuilt {
            // Rebuild the top row whenever cells are rebuilt (including full invalidation): it only changes when history changes, which invalidates the full screen.
            let prev_above_len = self.above_glyphs.len();
            let prev_above_active = self.above_active;
            let _ = self.build_above(grid, inputs);
            above_changed = prev_above_active || self.above_active;
            above_len_changed = self.above_glyphs.len() != prev_above_len;
            self.sync_glyphs(
                full_glyph_rebuild,
                above_changed,
                above_len_changed,
                &mut update.glyph_ranges,
            );
            update.glyphs = true;
        }
        let cursor_start = usize::from(self.cols) * usize::from(self.rows);
        let layer_end = self.above_range().start;
        let cursor_layer_len = layer_end - cursor_start;
        self.cursor_layer_scratch
            .resize(cursor_layer_len, Instance::default());
        let (cursor_slots, overlay_slots) = self
            .cursor_layer_scratch
            .split_at_mut_checked(CURSOR_INSTANCES)
            .unwrap_or_default();
        Self::build_cursor(grid, inputs, cursor_slots);
        inputs
            .overlay
            .build(overlay_slots, grid, inputs.theme, inputs.metrics);
        #[expect(
            clippy::indexing_slicing,
            reason = "the resize branch above sizes `instances` to cells + CURSOR_INSTANCES + layer + cols, so `cursor_start..layer_end` (end of cells to start of the above row) is in bounds"
        )]
        let cursor_layer = &mut self.instances[cursor_start..layer_end];
        let cursor_layer_changed = update.resized || *cursor_layer != *self.cursor_layer_scratch;
        if cursor_layer_changed {
            cursor_layer.copy_from_slice(&self.cursor_layer_scratch);
            push_range(&mut update.ranges, cursor_start..layer_end);
        }
        update.overlay_glyphs = self.build_overlay_glyphs(grid, inputs) || update.resized;
        if rebuilt && (above_changed || above_len_changed) {
            push_range(&mut update.ranges, self.above_range());
        }
        grid.clear_dirty();
        update
    }

    #[expect(
        clippy::indexing_slicing,
        reason = "`update` sizes `row_glyphs`, `row_glyph_offsets` and `row_glyph_lens` to `rows`, `dirty_rows` only holds `y < rows`, and `glyphs` is the concatenation of the rows at those offsets, so every `offset..offset + len` and `base..` lies inside `glyphs`"
    )]
    fn sync_glyphs(
        &mut self,
        full_rebuild: bool,
        above_changed: bool,
        above_len_changed: bool,
        out_ranges: &mut Vec<Range<usize>>,
    ) {
        if full_rebuild {
            self.glyphs.clear();
            for (y, row) in self.row_glyphs.iter().enumerate() {
                self.row_glyph_offsets[y] = self.glyphs.len();
                self.row_glyph_lens[y] = row.len();
                self.glyphs.extend_from_slice(row);
            }
            self.glyphs.extend_from_slice(&self.above_glyphs);
            if !self.glyphs.is_empty() {
                push_range(out_ranges, 0..self.glyphs.len());
            }
            return;
        }
        let first_shifted = self
            .dirty_rows
            .iter()
            .copied()
            .find(|&y| self.row_glyphs[y].len() != self.row_glyph_lens[y]);
        for &y in &self.dirty_rows {
            if first_shifted.is_some_and(|start| y >= start) {
                break;
            }
            let offset = self.row_glyph_offsets[y];
            let len = self.row_glyphs[y].len();
            if len > 0 {
                self.glyphs[offset..offset + len].copy_from_slice(&self.row_glyphs[y]);
                push_range(out_ranges, offset..offset + len);
            }
        }
        if let Some(start_row) = first_shifted {
            let base = self.row_glyph_offsets[start_row];
            self.glyphs.truncate(base);
            for y in start_row..self.row_glyphs.len() {
                self.row_glyph_offsets[y] = self.glyphs.len();
                self.row_glyph_lens[y] = self.row_glyphs[y].len();
                self.glyphs.extend_from_slice(&self.row_glyphs[y]);
            }
            self.glyphs.extend_from_slice(&self.above_glyphs);
            if base < self.glyphs.len() {
                push_range(out_ranges, base..self.glyphs.len());
            }
            return;
        }
        if above_len_changed {
            let base = self
                .row_glyph_offsets
                .last()
                .copied()
                .zip(self.row_glyph_lens.last().copied())
                .map_or(0, |(offset, len)| offset + len);
            self.glyphs.truncate(base);
            self.glyphs.extend_from_slice(&self.above_glyphs);
            if base < self.glyphs.len() {
                push_range(out_ranges, base..self.glyphs.len());
            }
        } else if above_changed && !self.above_glyphs.is_empty() {
            let base = self.glyphs.len() - self.above_glyphs.len();
            self.glyphs[base..].copy_from_slice(&self.above_glyphs);
            push_range(out_ranges, base..self.glyphs.len());
        }
    }

    fn rebuild_rows(
        &mut self,
        grid: &Grid,
        inputs: &mut Inputs<'_>,
        ranges: &mut Vec<Range<usize>>,
    ) -> Result<(), AtlasFull> {
        let cols = usize::from(self.cols);
        let mut failed = Ok(());
        for y in 0..self.rows {
            if !grid.is_dirty(y) {
                continue;
            }
            let start = usize::from(y) * cols;
            self.build_row(grid, y, inputs, start);
            #[expect(
                clippy::indexing_slicing,
                reason = "`y < self.rows` and `update` sizes `row_glyphs` to `rows`"
            )]
            let row = &mut self.row_glyphs[usize::from(y)];
            if let Err(full) = glyphs::build_row(grid, y, inputs, &mut self.glyph_scratch, row) {
                failed = Err(full);
            }
            self.dirty_rows.push(usize::from(y));
            push_range(ranges, start..start + cols);
        }
        failed
    }

    /// Row above the viewport during sub-row scrolling (SIGO-192): lay out as row 0 then shift up by one row without selection restyling. When absent, clear only when transitioning out of active state.
    fn build_above(&mut self, grid: &Grid, inputs: &mut Inputs<'_>) -> Result<(), AtlasFull> {
        let start = self.above_range().start;
        let cols = usize::from(self.cols);
        let Some(row) = inputs.overlay.above_row(grid) else {
            if self.above_active {
                if let Some(above) = self.instances.get_mut(start..start + cols) {
                    above.fill(Instance::default());
                }
                self.above_glyphs.clear();
                self.above_active = false;
            }
            return Ok(());
        };
        self.above_active = true;
        let height = f32_from_i32(inputs.metrics.row_edge(1) - inputs.metrics.row_edge(0));
        self.fill_row(row, 0, None, inputs, start);
        for slot in self
            .instances
            .get_mut(start..start + cols)
            .unwrap_or_default()
        {
            slot.rect[1] -= height;
        }
        let result = glyphs::build_cells(
            grid,
            row,
            0,
            false,
            inputs,
            &mut self.glyph_scratch,
            &mut self.above_glyphs,
        );
        for glyph in &mut self.above_glyphs {
            glyph.rect[1] -= height;
        }
        result
    }

    fn build_row(&mut self, grid: &Grid, y: u16, inputs: &Inputs<'_>, start: usize) {
        let row = inputs.overlay.row(grid, y);
        self.fill_row(row.unwrap_or(&[]), y, Some(y), inputs, start);
    }

    /// Write a row of cells as instances at row `y`; apply selection/match restyling when `restyle` provides a viewport row index.
    #[expect(
        clippy::indexing_slicing,
        reason = "callers pass `start` = y * cols (or the above row start), and `update` sizes `instances` so `start + col` with `col < cols` is in bounds; `ensure_col_edges` keeps `cols + 3` edges and `cell.width <= 2`, so `col + width <= cols + 1`"
    )]
    fn fill_row(
        &mut self,
        row: &[Cell],
        y: u16,
        restyle: Option<u16>,
        inputs: &Inputs<'_>,
        start: usize,
    ) {
        let top = f32_from_i32(inputs.metrics.row_edge(usize::from(y)));
        let bottom = f32_from_i32(inputs.metrics.row_edge(usize::from(y) + 1));
        let height = bottom - top;
        let restyle_row = restyle.filter(|_| inputs.overlay.has_restyle());
        for x in 0..self.cols {
            let col = usize::from(x);
            let cell = row.get(col).unwrap_or(&Cell::BLANK);
            let slot = &mut self.instances[start + col];
            if cell.width == 0 {
                *slot = Instance::default();
                continue;
            }
            let paint = match restyle_row {
                Some(y) => inputs.overlay.restyle(inputs.theme.paint(cell), x, y),
                None => inputs.theme.paint(cell),
            };
            let mut instance_flags = 0;
            if cell.attrs & attrs::INVISIBLE == 0 {
                if cell.attrs & attrs::UNDERLINE != 0 {
                    instance_flags |= flags::UNDERLINE
                        | match cell.underline {
                            UnderlineStyle::Double => flags::UNDERLINE_DOUBLE,
                            UnderlineStyle::Curly => flags::UNDERLINE_CURLY,
                            UnderlineStyle::Dotted => flags::UNDERLINE_DOTTED,
                            UnderlineStyle::Dashed => flags::UNDERLINE_DASHED,
                            UnderlineStyle::None | UnderlineStyle::Single => 0,
                        };
                }
                if cell.attrs & attrs::STRIKETHROUGH != 0 {
                    instance_flags |= flags::STRIKE;
                }
            }
            // Lay out cells along precomputed rounded grid lines: adjacent cells neither overlap nor leave gaps.
            let left = self.col_edges[col];
            let right = self.col_edges[col + usize::from(cell.width)];
            *slot = Instance {
                rect: [left, top, right - left, height],
                fg: pack(paint.text, paint.coverage),
                bg: pack(paint.background, 255),
                flags: instance_flags,
                pad: 0,
            };
        }
    }

    fn build_cursor(grid: &Grid, inputs: &Inputs<'_>, slots: &mut [Instance]) {
        let visible = grid.cursor().visible;
        // Draw the cursor after the last predicted character when predictive echo is active (SIGO-191).
        let (cursor_x, cursor_y) = inputs.overlay.cursor_position(grid);
        slots.fill(Instance::default());
        if !visible
            || !inputs.overlay.cursor_shown()
            || cursor_x >= grid.cols()
            || cursor_y >= grid.rows()
        {
            return;
        }
        let Metrics {
            cell_width,
            cell_height,
            dpr,
            ..
        } = inputs.metrics;
        let x = f32::from(cursor_x) * cell_width;
        let y = f32::from(cursor_y) * cell_height;
        // Rectangles in CSS pixels; zero-allocation stack array, multiplied by DPR when writing instances.
        let (rects, count): ([[f32; 4]; CURSOR_INSTANCES], usize) = if inputs.cursor.focused {
            let rect = match inputs.cursor.style {
                CursorStyle::Block => [x, y, cell_width, cell_height],
                CursorStyle::Underline => {
                    let thickness = (cell_height * 0.15).floor().max(2.0);
                    [x, y + cell_height - thickness, cell_width, thickness]
                }
                CursorStyle::Bar => [x, y, (cell_width * 0.15).floor().max(2.0), cell_height],
            };
            ([rect, [0.0; 4], [0.0; 4], [0.0; 4]], 1)
        } else {
            (
                [
                    [x, y, cell_width, 1.0],
                    [x, y + cell_height - 1.0, cell_width, 1.0],
                    [x, y + 1.0, 1.0, cell_height - 2.0],
                    [x + cell_width - 1.0, y + 1.0, 1.0, cell_height - 2.0],
                ],
                4,
            )
        };
        let color = pack(inputs.theme.cursor, 255);
        for (slot, rect) in slots.iter_mut().zip(rects.iter().take(count)) {
            *slot = Instance {
                rect: rect.map(|value| value * dpr),
                fg: color,
                bg: color,
                flags: flags::SOLID,
                pad: 0,
            };
        }
    }
}

fn push_range(ranges: &mut Vec<Range<usize>>, range: Range<usize>) {
    if let Some(last) = ranges.last_mut()
        && last.end == range.start
    {
        last.end = range.end;
        return;
    }
    ranges.push(range);
}

#[cfg(test)]
#[path = "scene_tests.rs"]
mod tests;
