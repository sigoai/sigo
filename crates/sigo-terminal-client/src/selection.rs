//! Character, word, line, and rectangular terminal selection with wrapped-line and CJK wide-cell
//! UTF-8 text extraction (SIGO-1068, NT-02, DP-092, DP-093).

use sigo_vt::{DecodedCell, Terminal};

/// Absolute terminal coordinate (0-based row from oldest scrollback row, 0-based column).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct AbsCellPos {
    pub abs_row: u64,
    pub col: u16,
}

/// Selection granularity.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SelectionMode {
    /// Character-by-character stream selection (single drag).
    Char,
    /// Word selection (double-click).
    Word,
    /// Full-line selection (triple-click).
    Line,
    /// Block / rectangular selection (Option+drag).
    Rectangle,
}

/// Viewport-relative inclusive highlight span passed to `sigo-terminal-renderer::overlay::Span`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ViewportSelectionSpan {
    pub start_row: u16,
    pub start_col: u16,
    pub end_row: u16,
    pub end_col: u16,
    pub rectangle: bool,
}

/// Active selection endpoints in absolute coordinates (stable while scrolling through history).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SelectionRange {
    pub anchor: AbsCellPos,
    pub focus: AbsCellPos,
    pub mode: SelectionMode,
}

impl SelectionRange {
    /// Returns ordered `(start, end)` inclusive endpoints.
    #[must_use]
    pub fn ordered(&self) -> (AbsCellPos, AbsCellPos) {
        if self.mode == SelectionMode::Rectangle {
            let top = self.anchor.abs_row.min(self.focus.abs_row);
            let bottom = self.anchor.abs_row.max(self.focus.abs_row);
            let left = self.anchor.col.min(self.focus.col);
            let right = self.anchor.col.max(self.focus.col);
            (
                AbsCellPos {
                    abs_row: top,
                    col: left,
                },
                AbsCellPos {
                    abs_row: bottom,
                    col: right,
                },
            )
        } else if self.anchor <= self.focus {
            (self.anchor, self.focus)
        } else {
            (self.focus, self.anchor)
        }
    }

    /// Projects this selection into viewport-relative coordinates `[0, viewport_rows)`.
    #[must_use]
    pub fn to_viewport(
        &self,
        viewport_top_abs_row: u64,
        viewport_rows: u16,
        cols: u16,
    ) -> Option<ViewportSelectionSpan> {
        if viewport_rows == 0 || cols == 0 {
            return None;
        }
        let (start, end) = self.ordered();
        let vp_end = viewport_top_abs_row.saturating_add(u64::from(viewport_rows));
        if end.abs_row < viewport_top_abs_row || start.abs_row >= vp_end {
            return None;
        }
        let max_col = cols.saturating_sub(1);
        // Both rows are below `vp_end`, so their viewport-relative values fit `viewport_rows`.
        let vis_start_row =
            u16::try_from(start.abs_row.saturating_sub(viewport_top_abs_row)).unwrap_or(u16::MAX);
        let vis_end_row = u16::try_from(
            end.abs_row
                .min(vp_end.saturating_sub(1))
                .saturating_sub(viewport_top_abs_row),
        )
        .unwrap_or(u16::MAX);

        if self.mode == SelectionMode::Rectangle {
            return Some(ViewportSelectionSpan {
                start_row: vis_start_row,
                start_col: start.col.min(max_col),
                end_row: vis_end_row,
                end_col: end.col.min(max_col),
                rectangle: true,
            });
        }

        let vis_start_col = if start.abs_row < viewport_top_abs_row {
            0
        } else {
            start.col.min(max_col)
        };
        let vis_end_col = if end.abs_row >= vp_end {
            max_col
        } else {
            end.col.min(max_col)
        };
        Some(ViewportSelectionSpan {
            start_row: vis_start_row,
            start_col: vis_start_col,
            end_row: vis_end_row,
            end_col: vis_end_col,
            rectangle: false,
        })
    }
}

/// Per-pane selection state machine.
#[derive(Debug, Clone, Default)]
pub struct SelectionState {
    range: Option<SelectionRange>,
    dragging: bool,
    /// Anchor bounds for word/line drag expansion.
    anchor_span: Option<(AbsCellPos, AbsCellPos)>,
}

impl SelectionState {
    /// Returns the current selection range, if any.
    #[must_use]
    pub fn range(&self) -> Option<SelectionRange> {
        self.range
    }

    /// True if a non-empty selection is active.
    #[must_use]
    pub fn is_active(&self) -> bool {
        self.range.is_some()
    }

    /// True while a mouse drag is in progress.
    #[must_use]
    pub fn is_dragging(&self) -> bool {
        self.dragging
    }

    /// Starts a new selection at `(pos, mode)`.
    pub fn begin(&mut self, pos: AbsCellPos, mode: SelectionMode) {
        self.dragging = true;
        self.anchor_span = Some((pos, pos));
        self.range = Some(SelectionRange {
            anchor: pos,
            focus: pos,
            mode,
        });
    }

    /// Starts a word or line selection with precomputed `(start, end)` bounds.
    pub fn begin_span(&mut self, start: AbsCellPos, end: AbsCellPos, mode: SelectionMode) {
        self.dragging = true;
        self.anchor_span = Some((start, end));
        self.range = Some(SelectionRange {
            anchor: start,
            focus: end,
            mode,
        });
    }

    /// Updates selection focus during pointer drag.
    pub fn update(&mut self, pos: AbsCellPos) {
        let Some(range) = &mut self.range else {
            return;
        };
        if let Some((a_start, a_end)) = self.anchor_span {
            if pos < a_start {
                range.anchor = a_end;
                range.focus = pos;
            } else if pos > a_end {
                range.anchor = a_start;
                range.focus = pos;
            } else {
                range.anchor = a_start;
                range.focus = a_end;
            }
        } else {
            range.focus = pos;
        }
    }

    /// Sets an explicit selection span directly (e.g. double-click word, triple-click line, or automation).
    pub fn set_span(&mut self, anchor: AbsCellPos, focus: AbsCellPos, mode: SelectionMode) {
        self.dragging = false;
        self.anchor_span = Some((anchor, focus));
        self.range = Some(SelectionRange {
            anchor,
            focus,
            mode,
        });
    }

    /// Completes an active pointer drag. Returns `false` when it was only a click, which leaves one
    /// cell selected without the user having chosen any text.
    pub fn finish(&mut self) -> bool {
        self.dragging = false;
        self.range.is_some_and(|range| {
            matches!(range.mode, SelectionMode::Word | SelectionMode::Line)
                || range.anchor != range.focus
        })
    }

    /// Clears the selection. Returns `true` if a selection was active.
    pub fn clear(&mut self) -> bool {
        self.dragging = false;
        self.anchor_span = None;
        self.range.take().is_some()
    }

    /// Projects the selection into viewport coordinates.
    #[must_use]
    pub fn viewport_span(
        &self,
        viewport_top_abs_row: u64,
        viewport_rows: u16,
        cols: u16,
    ) -> Option<ViewportSelectionSpan> {
        self.range
            .and_then(|r| r.to_viewport(viewport_top_abs_row, viewport_rows, cols))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CharClass {
    Space,
    Word,
    Cjk,
    Punct,
}

fn classify_cell(cell: &DecodedCell) -> CharClass {
    let Some(ch) = cell.text.chars().next() else {
        return CharClass::Space;
    };
    if ch.is_whitespace() {
        CharClass::Space
    } else if cell.width == 2 || is_cjk_ideograph(ch) {
        CharClass::Cjk
    } else if ch.is_alphanumeric() || matches!(ch, '_' | '-' | '.' | '/' | ':' | '~') {
        CharClass::Word
    } else {
        CharClass::Punct
    }
}

fn is_cjk_ideograph(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xF900..=0xFAFF
            | 0x3040..=0x30FF
            | 0xAC00..=0xD7AF
    )
}

/// Computes inclusive `(start_col, end_col)` word bounds around `col` on a decoded row.
///
/// Follows Sigo's double-click word rules (`foo bar-baz qux` -> `bar-baz`, wide CJK spans cleanly
/// include their trailing spacer cell).
#[must_use]
pub fn word_bounds_in_row(cells: &[DecodedCell], col: u16) -> (u16, u16) {
    if cells.is_empty() {
        return (col, col);
    }
    let width = |index: usize| cells.get(index).map(|cell| cell.width);
    let class = |index: usize| cells.get(index).map(classify_cell);
    let mut idx = usize::from(col).min(cells.len().saturating_sub(1));
    // If the user clicked the trailing spacer of a wide character, step back to its head cell.
    if width(idx) == Some(0) && idx > 0 {
        idx -= 1;
    }
    let target = class(idx);
    let mut start = idx;
    while start > 0 {
        let mut prev = start - 1;
        if width(prev) == Some(0) && prev > 0 {
            prev -= 1;
        }
        if class(prev) == target {
            start = prev;
        } else {
            break;
        }
    }
    let mut end = idx;
    if width(end) == Some(2) && width(end + 1) == Some(0) {
        end += 1;
    }
    while end + 1 < cells.len() {
        let next = end + 1;
        if width(next) == Some(0) {
            end = next;
            continue;
        }
        if class(next) == target {
            end = next;
            if width(end) == Some(2) && width(end + 1) == Some(0) {
                end += 1;
            }
        } else {
            break;
        }
    }
    (
        u16::try_from(start).unwrap_or(0),
        u16::try_from(end).unwrap_or(0),
    )
}

/// Extracts a single row's UTF-8 text between inclusive `[start_col, end_col]`, respecting CJK wide
/// characters and trimming trailing blank cells when `trim_trailing` is set.
#[must_use]
pub fn extract_row_slice(
    cells: &[DecodedCell],
    start_col: u16,
    end_col: u16,
    trim_trailing: bool,
) -> String {
    if cells.is_empty() || start_col > end_col {
        return String::new();
    }
    let mut lo = usize::from(start_col).min(cells.len().saturating_sub(1));
    let hi = usize::from(end_col).min(cells.len().saturating_sub(1));
    // Include the full wide character if selection starts on its trailing spacer.
    let width = |index: usize| cells.get(index).map(|cell| cell.width);
    if width(lo) == Some(0) && lo > 0 && width(lo - 1) == Some(2) {
        lo -= 1;
    }
    let mut out = String::new();
    for cell in cells.get(lo..=hi).unwrap_or_default() {
        if cell.width == 0 {
            continue;
        }
        if cell.text.is_empty() {
            out.push(' ');
        } else {
            out.push_str(&cell.text);
        }
    }
    if trim_trailing {
        while out.ends_with(' ') {
            out.pop();
        }
    }
    out
}

/// Extracts UTF-8 text for `range` directly from `vt` (covering both scrollback history and live
/// viewport rows, joining soft-wrapped lines without artificial newlines).
pub fn extract_selection_text(vt: &mut Terminal, range: SelectionRange) -> String {
    let sb = vt.scrollbar();
    let total = sb.total;
    if total == 0 {
        return String::new();
    }
    let (start, end) = range.ordered();
    if start.abs_row >= total {
        return String::new();
    }
    let end_row = end.abs_row.min(total.saturating_sub(1));
    let count = end_row.saturating_sub(start.abs_row).saturating_add(1);
    let max_rows = u32::try_from(count).unwrap_or(u32::MAX);

    // Read all spanned rows cleanly via `read_history` for rows above live active area, and via
    // live viewport capture when within viewport.
    let mut rows_data: Vec<(Vec<DecodedCell>, bool)> = Vec::with_capacity(max_rows as usize);
    let scrollback_len = sb.total.saturating_sub(sb.len);

    // Collect rows from scrollback if range begins in scrollback.
    if start.abs_row < scrollback_len {
        let hist_end = end_row.min(scrollback_len.saturating_sub(1));
        let hist_count = u32::try_from(hist_end - start.abs_row + 1).unwrap_or(0);
        let hist_start = u32::try_from(start.abs_row).unwrap_or(0);
        if hist_count > 0
            && let Ok(chunk) = vt.read_history(hist_start, hist_count)
        {
            for r in 0..chunk.rows {
                rows_data.push((chunk.row_cells_decoded(r), chunk.row_wrapped(r)));
            }
        }
    }

    // Collect rows from the live active screen if range extends into it.
    if end_row >= scrollback_len {
        let saved_offset = sb.offset;
        let need_restore = !sb.is_at_bottom();
        if need_restore {
            vt.scroll_viewport(sigo_vt::ScrollViewport::Bottom);
        }
        if let Ok(state) = vt.capture(true) {
            let active_start = start.abs_row.saturating_sub(scrollback_len);
            let active_end = end_row.saturating_sub(scrollback_len);
            for r in active_start..=active_end {
                if let Ok(row_u16) = u16::try_from(r)
                    && row_u16 < state.rows
                {
                    rows_data.push((state.row_cells_decoded(row_u16), state.row_wrapped(row_u16)));
                }
            }
        }
        if need_restore {
            vt.scroll_viewport(sigo_vt::ScrollViewport::Row(
                usize::try_from(saved_offset).unwrap_or(usize::MAX),
            ));
        }
    }

    let mut out = String::new();
    let row_count = rows_data.len();
    for (idx, (cells, wrapped)) in rows_data.into_iter().enumerate() {
        let last_col = u16::try_from(cells.len().saturating_sub(1)).unwrap_or(0);
        let (c0, c1, trim) = if range.mode == SelectionMode::Rectangle {
            (start.col, end.col.min(last_col), true)
        } else if row_count == 1 {
            (start.col, end.col.min(last_col), end.col >= last_col)
        } else if idx == 0 {
            (start.col, last_col, !wrapped)
        } else if idx + 1 == row_count {
            (0, end.col.min(last_col), end.col >= last_col)
        } else {
            (0, last_col, !wrapped)
        };
        out.push_str(&extract_row_slice(&cells, c0, c1, trim));
        if idx + 1 < row_count && (range.mode == SelectionMode::Rectangle || !wrapped) {
            out.push('\n');
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use sigo_vt::{ScrollViewport, ScrollbackConfig};

    use super::*;

    #[test]
    fn finish_tells_a_click_from_a_chosen_selection() {
        let cell = |col| AbsCellPos { abs_row: 0, col };
        let mut selection = SelectionState::default();
        selection.begin(cell(3), SelectionMode::Char);
        assert!(!selection.finish());

        selection.begin(cell(3), SelectionMode::Char);
        selection.update(cell(5));
        assert!(selection.finish());

        selection.begin_span(cell(3), cell(3), SelectionMode::Word);
        assert!(selection.finish());
    }

    #[test]
    fn extracts_multiline_reverse_cjk_wrapped_and_rectangular_selections() {
        let mut vt = Terminal::new(20, 4, ScrollbackConfig::default()).expect("terminal init");
        vt.feed("hello world\r\nsecond line\r\n中文ab\r\n".as_bytes());

        // Forward multiline drag: "world\nsecond".
        let multi = SelectionRange {
            anchor: AbsCellPos { abs_row: 0, col: 6 },
            focus: AbsCellPos { abs_row: 1, col: 5 },
            mode: SelectionMode::Char,
        };
        assert_eq!(extract_selection_text(&mut vt, multi), "world\nsecond");

        // Reverse drag produces identical text.
        let reverse = SelectionRange {
            anchor: AbsCellPos {
                abs_row: 0,
                col: 10,
            },
            focus: AbsCellPos { abs_row: 0, col: 6 },
            mode: SelectionMode::Char,
        };
        assert_eq!(extract_selection_text(&mut vt, reverse), "world");

        // CJK wide chars have no extra spaces between characters.
        let cjk = SelectionRange {
            anchor: AbsCellPos { abs_row: 2, col: 0 },
            focus: AbsCellPos { abs_row: 2, col: 5 },
            mode: SelectionMode::Char,
        };
        assert_eq!(extract_selection_text(&mut vt, cjk), "中文ab");

        // Rectangular selection extracts columns 0..=4 on rows 0..=1.
        let rect = SelectionRange {
            anchor: AbsCellPos { abs_row: 0, col: 0 },
            focus: AbsCellPos { abs_row: 1, col: 4 },
            mode: SelectionMode::Rectangle,
        };
        assert_eq!(extract_selection_text(&mut vt, rect), "hello\nsecon");
    }

    #[test]
    fn double_click_word_bounds_and_scrollback_selection_work() {
        let mut vt = Terminal::new(24, 4, ScrollbackConfig::default()).expect("terminal init");
        vt.feed(b"foo bar-baz qux\r\n");
        for i in 0..8 {
            vt.feed(format!("hist-{i}\r\n").as_bytes());
        }

        // Scroll to top (row 0 = "foo bar-baz qux") and verify word bounds + extraction.
        vt.scroll_viewport(ScrollViewport::Top);
        let cap = vt.capture(true).expect("capture top");
        let row0 = cap.row_cells_decoded(0);
        drop(cap);
        assert_eq!(word_bounds_in_row(&row0, 6), (4, 10));

        let word = SelectionRange {
            anchor: AbsCellPos { abs_row: 0, col: 4 },
            focus: AbsCellPos {
                abs_row: 0,
                col: 10,
            },
            mode: SelectionMode::Word,
        };
        assert_eq!(extract_selection_text(&mut vt, word), "bar-baz");
    }
}
