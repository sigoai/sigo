//! IME marked-text (preedit) layout and overlay application (SIGO-1052, ADR-0087 section 4).
//!
//! Converts an active IME composition (text plus UTF-16 or char selection/caret range) into
//! grid-aligned overlay cells anchored at the VT cursor, wrapping wide CJK/emoji cells cleanly
//! at the right margin, and answers candidate-window cell coordinates for any UTF-16 offset.

use unicode_width::UnicodeWidthChar;

use crate::grid::Grid;
use crate::overlay::{Overlay, PreeditCell};

/// Active IME marked-text composition anchored at the VT cursor.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PreeditComposition {
    /// Marked text currently composed by the input method.
    pub text: String,
    /// Selection range in UTF-16 code units `(location, length)`, matching macOS `NSRange`.
    /// When `length > 0`, covered cells render with inverted clause highlighting.
    /// When `length == 0`, `location` indicates the collapsed edit caret within the marked text.
    pub selection_utf16: Option<(usize, usize)>,
}

impl PreeditComposition {
    /// Creates a new preedit composition from marked text and an optional UTF-16 `(location, length)` selection.
    #[must_use]
    pub fn new(text: impl Into<String>, selection_utf16: Option<(usize, usize)>) -> Self {
        Self {
            text: text.into(),
            selection_utf16,
        }
    }

    /// Returns `true` when there is no marked text to render.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.text.is_empty()
    }

    /// Length of [`Self::text`] in UTF-16 code units.
    #[must_use]
    pub fn utf16_len(&self) -> usize {
        self.text.encode_utf16().count()
    }
}

/// One placed cell in a laid-out preedit string.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlacedPreeditCell {
    /// Viewport column of the cell's leading edge.
    pub col: u16,
    /// Viewport row.
    pub row: u16,
    /// Terminal column span (`1` for narrow, `2` for wide CJK/emoji).
    pub width: u8,
    /// `true` when covered by a non-empty IME clause selection.
    pub selected: bool,
    /// Grapheme/character slice placed in this cell.
    pub text: String,
    /// Start offset in UTF-16 code units within [`PreeditComposition::text`].
    pub utf16_start: usize,
    /// End offset (exclusive) in UTF-16 code units within [`PreeditComposition::text`].
    pub utf16_end: usize,
}

/// Result of laying out a [`PreeditComposition`] across a terminal grid.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PreeditLayout {
    /// Placed cells in display order.
    pub cells: Vec<PlacedPreeditCell>,
    /// Optional collapsed caret cell `(col, row)` inside the preedit.
    pub caret_cell: Option<(u16, u16)>,
    /// Cell `(col, row)` immediately following the last placed cell (clamped to grid).
    pub end_cell: (u16, u16),
}

/// Terminal column width of a single Unicode scalar value (`1` or `2`; control/zero-width returns `0`).
#[must_use]
pub fn terminal_char_width(ch: char) -> u8 {
    let code = ch as u32;
    // Variation selectors and ZWJ attach to the preceding grapheme cluster without adding columns.
    if matches!(code, 0x200D | 0xFE0E | 0xFE0F | 0xE0100..=0xE01EF) {
        return 0;
    }
    // Regional indicators and emoji blocks are 2 columns in modern terminal emulators (Ghostty/libghostty-vt).
    if (0x1F1E6..=0x1F1FF).contains(&code) || (0x1F300..=0x1FAFF).contains(&code) {
        return 2;
    }
    match UnicodeWidthChar::width(ch) {
        Some(w) => u8::try_from(w.min(2)).unwrap_or(2),
        None => 0,
    }
}

/// Lays out `preedit` starting at the VT `cursor` `(col, row)` within a `cols x rows` viewport.
#[must_use]
pub fn layout_preedit(
    preedit: &PreeditComposition,
    cursor: (u16, u16),
    cols: u16,
    rows: u16,
) -> PreeditLayout {
    if preedit.is_empty() || cols == 0 || rows == 0 {
        return PreeditLayout {
            cells: Vec::new(),
            caret_cell: None,
            end_cell: cursor,
        };
    }

    let sel_range = preedit
        .selection_utf16
        .filter(|&(_, len)| len > 0)
        .map(|(start, len)| (start, start.saturating_add(len)));
    let collapsed_caret = preedit
        .selection_utf16
        .filter(|&(_, len)| len == 0)
        .map(|(loc, _)| loc);

    let mut col = cursor.0.min(cols.saturating_sub(1));
    let mut row = cursor.1;
    let mut cells: Vec<PlacedPreeditCell> = Vec::new();
    let mut utf16_pos = 0_usize;
    let mut after_zwj = false;

    for ch in preedit.text.chars() {
        let ch_utf16 = ch.len_utf16();
        let ch_start = utf16_pos;
        let ch_end = utf16_pos.saturating_add(ch_utf16);
        utf16_pos = ch_end;

        let raw_width = terminal_char_width(ch);
        if raw_width == 0 || after_zwj {
            after_zwj = ch == '\u{200D}';
            if let Some(prev) = cells.last_mut() {
                prev.text.push(ch);
                prev.utf16_end = ch_end;
                if ch == '\u{FE0F}' && prev.width == 1 && cols >= 2 {
                    prev.width = 2;
                    if prev.col.saturating_add(2) > cols {
                        prev.col = 0;
                        prev.row = prev.row.saturating_add(1);
                    }
                    col = prev.col.saturating_add(u16::from(prev.width));
                    row = prev.row;
                }
                if let Some((sel_start, sel_end)) = sel_range
                    && prev.utf16_start < sel_end
                    && prev.utf16_end > sel_start
                {
                    prev.selected = true;
                }
            }
            continue;
        }
        after_zwj = false;

        let width = raw_width.min(u8::try_from(cols.min(2)).unwrap_or(2)).max(1);
        if col.saturating_add(u16::from(width)) > cols {
            col = 0;
            row = row.saturating_add(1);
        }
        if row >= rows {
            break;
        }

        let selected = sel_range.is_some_and(|(start, end)| ch_start < end && ch_end > start);
        cells.push(PlacedPreeditCell {
            col,
            row,
            width,
            selected,
            text: ch.to_string(),
            utf16_start: ch_start,
            utf16_end: ch_end,
        });
        col = col.saturating_add(u16::from(width));
        if col >= cols && row.saturating_add(1) < rows {
            col = 0;
            row = row.saturating_add(1);
        }
    }

    let end_cell = if row < rows {
        (col.min(cols.saturating_sub(1)), row)
    } else {
        (cols.saturating_sub(1), rows.saturating_sub(1))
    };

    let caret_cell = collapsed_caret.and_then(|offset| {
        if let Some(cell) = cells
            .iter()
            .find(|c| offset >= c.utf16_start && offset < c.utf16_end)
        {
            return Some((cell.col, cell.row));
        }
        if offset >= utf16_pos && row < rows && col < cols {
            return Some((col, row));
        }
        cells.last().map(|last| {
            let next_col = last.col.saturating_add(u16::from(last.width));
            if next_col < cols {
                (next_col, last.row)
            } else {
                (last.col, last.row)
            }
        })
    });

    PreeditLayout {
        cells,
        caret_cell,
        end_cell,
    }
}

/// Resolves the cell `(col, row, span_cols)` for a UTF-16 character offset within `preedit`
/// (used by `NSTextInputClient::firstRectForCharacterRange:actualRange:`).
#[must_use]
pub fn cell_at_utf16_offset(
    preedit: Option<&PreeditComposition>,
    cursor: (u16, u16),
    cols: u16,
    rows: u16,
    utf16_offset: usize,
) -> (u16, u16, u8) {
    let Some(comp) = preedit.filter(|p| !p.is_empty()) else {
        return (cursor.0, cursor.1, 1);
    };
    let layout = layout_preedit(comp, cursor, cols, rows);
    if let Some(cell) = layout
        .cells
        .iter()
        .find(|c| utf16_offset >= c.utf16_start && utf16_offset < c.utf16_end)
    {
        return (cell.col, cell.row, cell.width);
    }
    if utf16_offset == 0 {
        return layout
            .cells
            .first()
            .map_or((cursor.0, cursor.1, 1), |c| (c.col, c.row, c.width));
    }
    (layout.end_cell.0, layout.end_cell.1, 1)
}

/// Applies `preedit` (or clears preedit when `None` or empty) to `overlay`, interning glyphs in `grid`.
pub fn apply_preedit(
    overlay: &mut Overlay,
    grid: &mut Grid,
    preedit: Option<&PreeditComposition>,
    cursor: (u16, u16),
) {
    let Some(comp) = preedit.filter(|p| !p.is_empty()) else {
        overlay.set_preedit_cells(Vec::new(), None);
        return;
    };
    let layout = layout_preedit(comp, cursor, grid.cols(), grid.rows());
    let cells = layout
        .cells
        .into_iter()
        .map(|placed| PreeditCell {
            col: placed.col,
            row: placed.row,
            width: placed.width,
            selected: placed.selected,
            text: grid.intern_text(&placed.text),
        })
        .collect();
    overlay.set_preedit_cells(cells, layout.caret_cell);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::atlas::{Atlas, Bitmap, GlyphStyle, Rasterizer};
    use crate::color::{Rgb, Theme};
    use crate::font::FontStack;
    use crate::scene::{CURSOR_INSTANCES, CursorLook, Inputs, Metrics, Scene, pack};
    use crate::test_screen::Screen;

    struct ToggleAsyncRasterizer {
        ready: bool,
        last_placeholder: bool,
        calls: usize,
    }

    impl ToggleAsyncRasterizer {
        fn new(ready: bool) -> Self {
            Self {
                ready,
                last_placeholder: false,
                calls: 0,
            }
        }
    }

    impl Rasterizer for ToggleAsyncRasterizer {
        fn rasterize(
            &mut self,
            _text: &str,
            _style: GlyphStyle,
            width: u16,
            height: u16,
        ) -> Option<Bitmap> {
            self.calls += 1;
            if !self.ready {
                self.last_placeholder = true;
                return None;
            }
            self.last_placeholder = false;
            Some(Bitmap {
                width,
                height,
                left: 0,
                top: 0,
                color: false,
                foreground: None,
                data: vec![255; usize::from(width) * usize::from(height)],
            })
        }

        fn last_was_placeholder(&mut self) -> bool {
            self.last_placeholder
        }
    }

    fn sample_theme() -> Theme {
        Theme {
            foreground: Rgb(0xf0, 0xf0, 0xf0),
            background: Rgb(0x10, 0x10, 0x10),
            cursor: Rgb(0xaa, 0xbb, 0xcc),
            ..Theme::default()
        }
    }

    const METRICS: Metrics = Metrics {
        cell_width: 10.0,
        cell_height: 20.0,
        baseline: 15.0,
        dpr: 1.0,
    };

    fn blank_grid(cols: u16, rows: u16, cursor: (u16, u16)) -> Grid {
        let mut grid = Grid::new(1, 1);
        let screen = Screen::new(cols, rows).cursor((cursor.0, cursor.1, 0b011), 0);
        screen.apply(&mut grid);
        grid
    }

    #[test]
    fn layout_wraps_wide_cjk_and_tracks_utf16_selected_clauses() {
        // 5-col grid, cursor at col 2 row 0: "a" -> (2,0,w1), "你" -> (3,0,w2), "好" wraps to (0,1,w2).
        let comp = PreeditComposition::new("a你好", Some((1, 1)));
        let layout = layout_preedit(&comp, (2, 0), 5, 3);
        assert_eq!(layout.cells.len(), 3);
        assert_eq!(
            (
                layout.cells[0].col,
                layout.cells[0].row,
                layout.cells[0].width,
                layout.cells[0].selected
            ),
            (2, 0, 1, false)
        );
        assert_eq!(
            (
                layout.cells[1].col,
                layout.cells[1].row,
                layout.cells[1].width,
                layout.cells[1].selected
            ),
            (3, 0, 2, true)
        );
        assert_eq!(
            (
                layout.cells[2].col,
                layout.cells[2].row,
                layout.cells[2].width,
                layout.cells[2].selected
            ),
            (0, 1, 2, false)
        );
        assert_eq!(layout.caret_cell, None);
        assert_eq!(layout.end_cell, (2, 1));
    }

    #[test]
    fn layout_wraps_wide_char_when_only_one_column_remains() {
        // 4-col grid, cursor at col 3 row 0: "中" (width 2) cannot fit at col 3 -> wraps to (0, 1).
        let comp = PreeditComposition::new("中", Some((0, 0)));
        let layout = layout_preedit(&comp, (3, 0), 4, 3);
        assert_eq!(layout.cells.len(), 1);
        assert_eq!(
            (
                layout.cells[0].col,
                layout.cells[0].row,
                layout.cells[0].width
            ),
            (0, 1, 2)
        );
        assert_eq!(layout.caret_cell, Some((0, 1)));
    }

    #[test]
    fn cell_at_utf16_offset_handles_surrogate_pair_emoji_and_end_position() {
        // "😀中": '😀' is 2 UTF-16 code units (width 2 at col 1), '中' starts at UTF-16 offset 2 (width 2 at col 3).
        let comp = PreeditComposition::new("😀中", Some((2, 0)));
        assert_eq!(
            cell_at_utf16_offset(Some(&comp), (1, 0), 10, 4, 0),
            (1, 0, 2)
        );
        assert_eq!(
            cell_at_utf16_offset(Some(&comp), (1, 0), 10, 4, 1),
            (1, 0, 2)
        );
        assert_eq!(
            cell_at_utf16_offset(Some(&comp), (1, 0), 10, 4, 2),
            (3, 0, 2)
        );
        assert_eq!(
            cell_at_utf16_offset(Some(&comp), (1, 0), 10, 4, 3),
            (5, 0, 1)
        );
        // Without preedit, anchors directly at VT cursor.
        assert_eq!(cell_at_utf16_offset(None, (4, 2), 10, 4, 0), (4, 2, 1));
    }

    #[test]
    fn scene_renders_preedit_with_inverted_selection_caret_and_clears_cleanly() {
        let mut grid = blank_grid(6, 2, (1, 0));
        let mut overlay = Overlay::default();
        let mut scene = Scene::default();
        let mut atlas = Atlas::new(256, 1024);
        let mut fonts = FontStack::new();
        let theme = sample_theme();
        let mut rasterizer = ToggleAsyncRasterizer::new(true);

        // Apply preedit with collapsed caret at offset 1 ("ni"): cell (1,0)='n', (2,0)='i', caret at (2,0).
        let comp = PreeditComposition::new("ni", Some((1, 0)));
        apply_preedit(&mut overlay, &mut grid, Some(&comp), (1, 0));
        assert_eq!(overlay.preedit().len(), 2);
        assert_eq!(overlay.preedit_caret(), Some((2, 0)));

        let update = scene.update(
            &mut grid,
            &mut Inputs {
                theme: &theme,
                metrics: METRICS,
                cursor: CursorLook::default(),
                atlas: &mut atlas,
                fonts: &mut fonts,
                rasterizer: &mut rasterizer,
                overlay: &overlay,
            },
        );
        assert!(update.overlay_glyphs);
        assert_eq!(scene.overlay_glyphs().len(), 2);

        let layer_start = 6 * 2 + CURSOR_INSTANCES;
        let overlay_instances: Vec<_> = scene.instances()[layer_start..]
            .iter()
            .filter(|inst| inst.flags != 0)
            .collect();
        // 2 cells * (bg + underline) + 1 collapsed caret bar = 5 instances.
        assert_eq!(overlay_instances.len(), 5);
        assert_eq!(overlay_instances[4].fg, pack(theme.cursor, 255));
        assert_eq!(overlay_instances[4].rect[0], 20.0);

        // Selected clause renders inverted colors.
        let selected = PreeditComposition::new("ni", Some((0, 1)));
        apply_preedit(&mut overlay, &mut grid, Some(&selected), (1, 0));
        scene.update(
            &mut grid,
            &mut Inputs {
                theme: &theme,
                metrics: METRICS,
                cursor: CursorLook::default(),
                atlas: &mut atlas,
                fonts: &mut fonts,
                rasterizer: &mut rasterizer,
                overlay: &overlay,
            },
        );
        let selected_instances: Vec<_> = scene.instances()[layer_start..]
            .iter()
            .filter(|inst| inst.flags != 0)
            .collect();
        // First cell background uses foreground color (inverted).
        assert_eq!(selected_instances[0].bg, pack(theme.foreground, 255));
        assert_eq!(selected_instances[1].fg, pack(theme.background, 255));

        // Clearing preedit removes overlay glyphs and instances.
        apply_preedit(&mut overlay, &mut grid, None, (1, 0));
        let cleared = scene.update(
            &mut grid,
            &mut Inputs {
                theme: &theme,
                metrics: METRICS,
                cursor: CursorLook::default(),
                atlas: &mut atlas,
                fonts: &mut fonts,
                rasterizer: &mut rasterizer,
                overlay: &overlay,
            },
        );
        assert!(cleared.overlay_glyphs);
        assert!(scene.overlay_glyphs().is_empty());
    }

    #[test]
    fn placeholder_cjk_preedit_is_never_cached_in_atlas_and_resolves_on_next_frame() {
        let mut grid = blank_grid(6, 2, (0, 0));
        let mut overlay = Overlay::default();
        let mut scene = Scene::default();
        let mut atlas = Atlas::new(256, 1024);
        let mut fonts = FontStack::new();
        let theme = sample_theme();
        let comp = PreeditComposition::new("中", Some((1, 0)));
        apply_preedit(&mut overlay, &mut grid, Some(&comp), (0, 0));

        // Frame 1: async rasterizer misses -> returns placeholder -> NOT cached in atlas.
        let mut rasterizer = ToggleAsyncRasterizer::new(false);
        scene.update(
            &mut grid,
            &mut Inputs {
                theme: &theme,
                metrics: METRICS,
                cursor: CursorLook::default(),
                atlas: &mut atlas,
                fonts: &mut fonts,
                rasterizer: &mut rasterizer,
                overlay: &overlay,
            },
        );
        assert_eq!(rasterizer.calls, 1);
        assert!(scene.overlay_glyphs().is_empty());
        assert!(atlas.take_uploads().is_empty());

        // Frame 2: rasterizer finishes -> next rebuild fetches real bitmap and caches it in atlas.
        rasterizer.ready = true;
        let update = scene.update(
            &mut grid,
            &mut Inputs {
                theme: &theme,
                metrics: METRICS,
                cursor: CursorLook::default(),
                atlas: &mut atlas,
                fonts: &mut fonts,
                rasterizer: &mut rasterizer,
                overlay: &overlay,
            },
        );
        assert_eq!(rasterizer.calls, 2);
        assert!(update.overlay_glyphs);
        assert_eq!(scene.overlay_glyphs().len(), 1);
        assert_eq!(atlas.take_uploads().len(), 1);

        // Frame 3: atlas cache hit -> rasterizer is NOT called again.
        scene.update(
            &mut grid,
            &mut Inputs {
                theme: &theme,
                metrics: METRICS,
                cursor: CursorLook::default(),
                atlas: &mut atlas,
                fonts: &mut fonts,
                rasterizer: &mut rasterizer,
                overlay: &overlay,
            },
        );
        assert_eq!(rasterizer.calls, 2);
    }
}
