//! Character, word, line, and rectangular terminal selection with wrapped-line and CJK wide-cell
//! UTF-8 text extraction (SIGO-1068, NT-02, DP-092, DP-093).

use alloc::string::String;
use alloc::vec::Vec;

use crate::cells::{CELL_WORDS, DecodedCell, PackedRow};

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

/// The pressed cell, word or line that a pointer drag extends from.
#[derive(Debug, Clone, Copy)]
struct PointerDrag {
    start: AbsCellPos,
    end: AbsCellPos,
    mode: SelectionMode,
}

/// Per-pane selection state machine.
#[derive(Debug, Clone, Default)]
pub struct SelectionState {
    range: Option<SelectionRange>,
    /// Set while the button is down.
    drag: Option<PointerDrag>,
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
        self.drag.is_some()
    }

    /// Handles a press at `pos`. It ends the selection before it and selects nothing itself: only a
    /// drag to another cell does.
    pub fn begin(&mut self, pos: AbsCellPos, mode: SelectionMode) {
        self.range = None;
        self.drag = Some(PointerDrag {
            start: pos,
            end: pos,
            mode,
        });
    }

    /// Starts a word or line selection with precomputed `(start, end)` bounds.
    pub fn begin_span(&mut self, start: AbsCellPos, end: AbsCellPos, mode: SelectionMode) {
        self.set_span(start, end, mode);
        self.drag = Some(PointerDrag { start, end, mode });
    }

    /// Updates selection focus during pointer drag.
    pub fn update(&mut self, pos: AbsCellPos) {
        let Some(PointerDrag { start, end, mode }) = self.drag else {
            return;
        };
        let (anchor, focus) = if pos < start {
            (end, pos)
        } else if pos > end {
            (start, pos)
        } else {
            (start, end)
        };
        let on_pressed_cell =
            anchor == focus && matches!(mode, SelectionMode::Char | SelectionMode::Rectangle);
        self.range = (!on_pressed_cell).then_some(SelectionRange {
            anchor,
            focus,
            mode,
        });
    }

    /// Sets an explicit selection span directly (e.g. automation).
    pub fn set_span(&mut self, anchor: AbsCellPos, focus: AbsCellPos, mode: SelectionMode) {
        self.drag = None;
        self.range = Some(SelectionRange {
            anchor,
            focus,
            mode,
        });
    }

    /// Completes an active pointer drag. Returns `false` when it was only a click, which selects
    /// nothing.
    pub fn finish(&mut self) -> bool {
        self.drag = None;
        self.is_active()
    }

    /// Clears the selection. Returns `true` if a selection was active.
    pub fn clear(&mut self) -> bool {
        self.drag = None;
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

/// One row of history or screen.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TextRow {
    pub cells: Vec<DecodedCell>,
    /// The next row continues this one.
    pub wrapped: bool,
}

/// Rows by their absolute position, 0 being the oldest one kept.
pub trait TextRows {
    fn row(&mut self, abs_row: u64) -> Option<TextRow>;
}

impl From<PackedRow<'_>> for TextRow {
    fn from(row: PackedRow<'_>) -> Self {
        Self {
            cells: row.decoded(),
            wrapped: row.wrapped(),
        }
    }
}

/// Consecutive rows held in memory.
#[derive(Clone, Debug, Default)]
pub struct RowBlock {
    /// Absolute position of the first row.
    pub first: u64,
    pub rows: Vec<TextRow>,
}

impl RowBlock {
    /// Rows of `cols` columns packed back to back.
    #[must_use]
    pub fn from_packed(first: u64, cols: u16, cells: &[u32], extras: &[u32]) -> Self {
        let count = cells
            .len()
            .checked_div(usize::from(cols) * CELL_WORDS)
            .unwrap_or(0);
        let rows = (0..u16::try_from(count).unwrap_or(u16::MAX))
            .filter_map(|row| PackedRow::at(cells, extras, cols, row).map(TextRow::from))
            .collect();
        Self { first, rows }
    }

    #[must_use]
    pub fn get(&self, abs_row: u64) -> Option<&TextRow> {
        let index = usize::try_from(abs_row.checked_sub(self.first)?).ok()?;
        self.rows.get(index)
    }

    /// The text of the part of `range` that these rows hold.
    #[must_use]
    pub fn text(&self, range: SelectionRange) -> String {
        let (mut anchor, focus) = range.ordered();
        if anchor.abs_row < self.first {
            // The start was dropped from the history; a rectangle keeps its columns.
            anchor.abs_row = self.first;
            if range.mode != SelectionMode::Rectangle {
                anchor.col = 0;
            }
        }
        let rows: Vec<TextRow> = (anchor.abs_row..=focus.abs_row)
            .map_while(|abs_row| self.get(abs_row).cloned())
            .collect();
        selection_text(
            SelectionRange {
                anchor,
                focus,
                mode: range.mode,
            },
            &rows,
        )
    }
}

impl TextRows for RowBlock {
    fn row(&mut self, abs_row: u64) -> Option<TextRow> {
        self.get(abs_row).cloned()
    }
}

/// The word around `pos`, across soft wraps.
pub fn word_span(rows: &mut impl TextRows, pos: AbsCellPos) -> (AbsCellPos, AbsCellPos) {
    let Some(row) = rows.row(pos.abs_row) else {
        return (pos, pos);
    };
    let (first, last) = word_bounds_in_row(&row.cells, pos.col);
    let mut start = AbsCellPos { col: first, ..pos };
    let mut end = AbsCellPos { col: last, ..pos };
    let Some(class) = row.cells.get(usize::from(first)).map(classify_cell) else {
        return (start, end);
    };
    if class == CharClass::Space {
        return (start, end);
    }
    while start.col == 0
        && let Some(abs_row) = start.abs_row.checked_sub(1)
        && let Some(previous) = rows.row(abs_row)
        && previous.wrapped
        && last_class(&previous.cells) == Some(class)
    {
        let (col, _) = word_bounds_in_row(&previous.cells, last_column(&previous.cells));
        start = AbsCellPos { abs_row, col };
    }
    let mut current = row;
    while current.wrapped
        && end.col == last_column(&current.cells)
        && let Some(next) = rows.row(end.abs_row + 1)
        && next.cells.first().map(classify_cell) == Some(class)
    {
        end = AbsCellPos {
            abs_row: end.abs_row + 1,
            col: word_bounds_in_row(&next.cells, 0).1,
        };
        current = next;
    }
    (start, end)
}

/// The whole line that contains row `abs_row`, across soft wraps.
pub fn line_span(
    rows: &mut impl TextRows,
    abs_row: u64,
    last_col: u16,
) -> (AbsCellPos, AbsCellPos) {
    let mut start = abs_row;
    while let Some(previous) = start.checked_sub(1)
        && rows.row(previous).is_some_and(|row| row.wrapped)
    {
        start = previous;
    }
    let mut end = abs_row;
    while rows.row(end).is_some_and(|row| row.wrapped) && rows.row(end + 1).is_some() {
        end += 1;
    }
    (
        AbsCellPos {
            abs_row: start,
            col: 0,
        },
        AbsCellPos {
            abs_row: end,
            col: last_col,
        },
    )
}

fn last_column(cells: &[DecodedCell]) -> u16 {
    u16::try_from(cells.len().saturating_sub(1)).unwrap_or(u16::MAX)
}

/// The class of the last character of a row. A wide character that did not fit leaves a spacer.
fn last_class(cells: &[DecodedCell]) -> Option<CharClass> {
    cells
        .iter()
        .rfind(|cell| cell.width != 0)
        .map(classify_cell)
}

/// The text of `range`. `rows` holds its rows from the first one on; soft-wrapped rows join without a
/// line break.
#[must_use]
pub fn selection_text(range: SelectionRange, rows: &[TextRow]) -> String {
    let (start, end) = range.ordered();
    let rectangle = range.mode == SelectionMode::Rectangle;
    let mut out = String::new();
    let row_count = rows.len();
    for (idx, TextRow { cells, wrapped }) in rows.iter().enumerate() {
        let last_col = last_column(cells);
        let (c0, c1, trim) = if rectangle {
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
        out.push_str(&extract_row_slice(cells, c0, c1, trim));
        if idx + 1 < row_count && (rectangle || !wrapped) {
            out.push('\n');
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_click_selects_nothing_and_ends_the_selection_before_it() {
        let cell = |col| AbsCellPos { abs_row: 0, col };
        for mode in [SelectionMode::Char, SelectionMode::Rectangle] {
            let mut selection = SelectionState::default();
            selection.set_span(cell(1), cell(8), SelectionMode::Char);
            selection.begin(cell(3), mode);
            assert_eq!(selection.range(), None, "{mode:?} press");
            // The pointer trembles inside the pressed cell.
            selection.update(cell(3));
            assert!(!selection.finish());
            assert_eq!(selection.range(), None, "{mode:?} release");
        }
    }

    #[test]
    fn a_drag_selects_from_the_pressed_cell_until_it_returns_there() {
        let cell = |col| AbsCellPos { abs_row: 0, col };
        let mut selection = SelectionState::default();
        selection.begin(cell(3), SelectionMode::Char);
        for (col, expected) in [
            (5, Some((cell(3), cell(5)))),
            (3, None),
            (1, Some((cell(1), cell(3)))),
        ] {
            selection.update(cell(col));
            let ordered = selection.range().map(|range| range.ordered());
            assert_eq!(ordered, expected, "drag to {col}");
        }
        assert!(selection.finish());

        // The button is up: the pointer no longer moves the end.
        selection.update(cell(7));
        let ordered = selection.range().map(|range| range.ordered());
        assert_eq!(ordered, Some((cell(1), cell(3))));
    }

    #[test]
    fn a_word_of_one_cell_is_selected_without_a_drag() {
        let cell = |col| AbsCellPos { abs_row: 0, col };
        let mut selection = SelectionState::default();
        selection.begin_span(cell(3), cell(3), SelectionMode::Word);
        selection.update(cell(3));
        assert!(selection.finish());
        assert!(selection.is_active());
    }

    #[test]
    fn a_block_gives_the_part_of_the_range_that_is_still_kept() {
        let row = |text: &str, wrapped| TextRow {
            cells: (0u16..)
                .zip(text.chars())
                .map(|(col, ch)| DecodedCell {
                    col,
                    width: 1,
                    text: ch.into(),
                })
                .collect(),
            wrapped,
        };
        let block = RowBlock {
            first: 10,
            rows: [row("abcd", true), row("efgh", false), row("ijkl", false)].into(),
        };
        let text = |from: (u64, u16), to: (u64, u16), mode| {
            let at = |(abs_row, col)| AbsCellPos { abs_row, col };
            block.text(SelectionRange {
                anchor: at(from),
                focus: at(to),
                mode,
            })
        };
        assert_eq!(text((10, 2), (11, 1), SelectionMode::Char), "cdef");
        assert_eq!(text((12, 0), (11, 2), SelectionMode::Char), "gh\ni");
        assert_eq!(text((8, 3), (11, 1), SelectionMode::Char), "abcdef");
        assert_eq!(
            text((8, 1), (12, 2), SelectionMode::Rectangle),
            "bc\nfg\njk"
        );
        assert_eq!(text((3, 0), (4, 1), SelectionMode::Char), "");
    }
}
