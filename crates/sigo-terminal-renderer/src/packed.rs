//! Screen SAB input (ADR-0028, SIGO-285): parses row-packed cells from the worker
//! (`@sigo/terminal-vt/screen`, format in `layout.ts`) directly into [`Grid`]. Each cell is 4
//! u32s: codepoint, fg, bg, style; color bits 24-25 indicate the source (0 default, 1 palette,
//! 2 truecolor); style low 8 bits match [`crate::grid::attrs`], bits 8-9 are width (0 narrow,
//! 1 wide, 2 wide spacer tail, 3 end-of-line spacer), and bit 11 indicates extra codepoints for
//! this cell in the row's extras section.
//!
//! Rows are external input (shared memory written by another thread): lengths and row indices are
//! validated individually, returning [`RowError`] on invalid input.

use std::fmt;

use crate::grid::{Cell, Color, Cursor, CursorShape, Grid, TextKey, UnderlineStyle};

/// Invalid packed row.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RowError(String);

impl fmt::Display for RowError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "屏幕行不合规：{}", self.0)
    }
}

impl std::error::Error for RowError {}

const CELL_WORDS: usize = 4;
const EXTRA_WORDS: usize = 256;
const STYLE_GRAPHEME: u32 = 1 << 11;
const CURSOR_VISIBLE: u32 = 2;

/// Header for a screen read (the part of the info slot used for rendering).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Screen {
    pub cols: u16,
    pub rows: u16,
    pub cursor_x: u16,
    pub cursor_y: u16,
    /// `CURSOR` flags: 1 in viewport, 2 visible.
    pub cursor_flags: u32,
    /// 0 bar, 1 solid block, 2 underline, 3 hollow block.
    pub cursor_style: u32,
    pub modes: u32,
}

/// Updates grid dimensions from header (clears for full screen on change), cursor, and mode bits.
pub fn set_screen(grid: &mut Grid, screen: &Screen) {
    let (cols, rows) = (screen.cols.max(1), screen.rows.max(1));
    if cols != grid.cols() || rows != grid.rows() {
        grid.reshape(cols, rows);
    }
    let shape = match screen.cursor_style {
        0 => CursorShape::Bar,
        1 => CursorShape::Block,
        2 => CursorShape::Underline,
        _ => CursorShape::BlockHollow,
    };
    grid.place_cursor(
        Cursor {
            x: screen.cursor_x,
            y: screen.cursor_y,
            visible: screen.cursor_flags & CURSOR_VISIBLE != 0,
            shape,
        },
        screen.modes,
    );
}

fn color(word: u32) -> Color {
    match (word >> 24) & 3 {
        1 => Color::Palette((word & 0xff) as u8),
        2 => {
            let [_, red, green, blue] = word.to_be_bytes();
            Color::Rgb(red, green, blue)
        }
        _ => Color::Default,
    }
}

/// Extra codepoints for cell `x` in the row's extras section (kind 1 record).
fn extra_codepoints(extras: &[u32], x: usize) -> &[u32] {
    let used = (extras.first().copied().unwrap_or(0) & 0x3fff_ffff) as usize;
    let end = (1 + used).min(extras.len()).min(EXTRA_WORDS);
    let mut at = 1;
    while at + 2 <= end {
        let Some(&[tag, span]) = extras.get(at..at + 2) else {
            break;
        };
        let kind = tag >> 24;
        let len = (tag & 0xff_ffff) as usize;
        let span = span & 0xffff;
        let payload = at + 2;
        let words = match kind {
            1 => len,
            // Byte strings: links (kind 2) and output directories (kind 3).
            2 | 3 => len.div_ceil(4),
            _ => break,
        };
        if kind == 1 && span as usize == x {
            return extras.get(payload..(payload + len).min(end)).unwrap_or(&[]);
        }
        at = payload + words;
    }
    &[]
}

/// Writes a packed row into row `y` of `grid` in place (zero-allocation for single codepoints; only multi-codepoint grapheme clusters borrow `scratch`).
fn write_packed_row(grid: &mut Grid, y: u16, cells: &[u32], extras: &[u32], scratch: &mut String) {
    for (x, &[codepoint, fg, bg, style]) in cells.as_chunks::<CELL_WORDS>().0.iter().enumerate() {
        let width = match (style >> 8) & 3 {
            1 => 2,
            2 => 0,
            _ => 1,
        };
        let text = if codepoint == 0 {
            TextKey::BLANK
        } else if let Some(first) = char::from_u32(codepoint) {
            if style & STYLE_GRAPHEME == 0 {
                TextKey(u32::from(first))
            } else {
                let extra = extra_codepoints(extras, x);
                if extra.is_empty() {
                    TextKey(u32::from(first))
                } else {
                    scratch.clear();
                    scratch.push(first);
                    scratch.extend(extra.iter().filter_map(|&cp| char::from_u32(cp)));
                    grid.intern_text(scratch)
                }
            }
        } else {
            TextKey::BLANK
        };
        grid.set_cell(
            y,
            x,
            Cell {
                text,
                width,
                attrs: (style & 0xff) as u8,
                underline: UnderlineStyle::from_code((style >> 13) & 7),
                fg: color(fg),
                bg: color(bg),
            },
        );
    }
    grid.mark_row_dirty(y);
}

/// Decodes a packed row (`cols * 4` words) into standalone [`Cell`] entries (used for native
/// sub-row scrollback above-viewport rows without overwriting the active grid).
pub fn decode_packed_cells(
    grid: &mut Grid,
    cols: u16,
    cells: &[u32],
    extras: &[u32],
) -> Result<Vec<Cell>, RowError> {
    let expected = usize::from(cols) * CELL_WORDS;
    if cells.len() != expected {
        return Err(RowError(format!(
            "packed row has {} words, expected {expected}",
            cells.len()
        )));
    }
    let mut scratch = String::new();
    let mut out = Vec::with_capacity(usize::from(cols));
    for (x, &[codepoint, fg, bg, style]) in cells.as_chunks::<CELL_WORDS>().0.iter().enumerate() {
        let width = match (style >> 8) & 3 {
            1 => 2,
            2 => 0,
            _ => 1,
        };
        let text = if codepoint == 0 {
            TextKey::BLANK
        } else if let Some(first) = char::from_u32(codepoint) {
            if style & STYLE_GRAPHEME == 0 {
                TextKey(u32::from(first))
            } else {
                let extra = extra_codepoints(extras, x);
                if extra.is_empty() {
                    TextKey(u32::from(first))
                } else {
                    scratch.clear();
                    scratch.push(first);
                    scratch.extend(extra.iter().filter_map(|&cp| char::from_u32(cp)));
                    grid.intern_text(&scratch)
                }
            }
        } else {
            TextKey::BLANK
        };
        out.push(Cell {
            text,
            width,
            attrs: (style & 0xff) as u8,
            underline: UnderlineStyle::from_code((style >> 13) & 7),
            fg: color(fg),
            bg: color(bg),
        });
    }
    Ok(out)
}

/// Writes a packed row (`cells` is exactly `cols * 4` u32s; `extras` is this row's extras section).
pub fn apply_packed_row(
    grid: &mut Grid,
    y: u16,
    cells: &[u32],
    extras: &[u32],
) -> Result<(), RowError> {
    let cols = usize::from(grid.cols());
    if y >= grid.rows() {
        return Err(RowError(format!("行号 {y} 超出 {} 行", grid.rows())));
    }
    if cells.len() != cols * CELL_WORDS {
        return Err(RowError(format!(
            "第 {y} 行有 {} 个字，应为 {}",
            cells.len(),
            cols * CELL_WORDS
        )));
    }
    let mut scratch = String::new();
    write_packed_row(grid, y, cells, extras, &mut scratch);
    Ok(())
}

/// Batch-writes multiple packed rows:
/// - `rows`: list of row indices (length N);
/// - `cells`: N rows of tightly packed cells (`N * cols * 4` u32s total);
/// - `extras`: compact concatenation of extras sections for all rows that have them;
/// - `extra_spans`: empty slice if no rows have extras; otherwise length `N * 2` with one
///   `[offset, len]` pair per row.
///
/// Validates all lengths and bounds up front before writing in place; leaves the grid unchanged and
/// returns an error if invalid.
pub fn apply_packed_rows(
    grid: &mut Grid,
    rows: &[u16],
    cells: &[u32],
    extras: &[u32],
    extra_spans: &[u32],
) -> Result<(), RowError> {
    let cols = usize::from(grid.cols());
    let row_words = cols * CELL_WORDS;
    let expected_cells = rows.len().saturating_mul(row_words);
    if cells.len() != expected_cells {
        return Err(RowError(format!(
            "批量 {} 行有 {} 个字，应为 {expected_cells}",
            rows.len(),
            cells.len()
        )));
    }
    if !extra_spans.is_empty() && extra_spans.len() != rows.len() * 2 {
        return Err(RowError(format!(
            "附加区索引长度 {} 与 {} 行不符",
            extra_spans.len(),
            rows.len()
        )));
    }
    let total_rows = grid.rows();
    for (index, &y) in rows.iter().enumerate() {
        if y >= total_rows {
            return Err(RowError(format!("行号 {y} 超出 {total_rows} 行")));
        }
        if let Some(&[offset, len]) = extra_spans.get(index * 2..index * 2 + 2) {
            let offset = offset as usize;
            let len = len as usize;
            let end = offset
                .checked_add(len)
                .ok_or_else(|| RowError(format!("第 {y} 行附加区索引溢出")))?;
            if end > extras.len() {
                return Err(RowError(format!(
                    "第 {y} 行附加区区间 {offset}..{end} 超出 {}",
                    extras.len()
                )));
            }
        }
    }
    let mut scratch = String::new();
    for (index, &y) in rows.iter().enumerate() {
        let cell_slice = cells
            .get(index * row_words..(index + 1) * row_words)
            .unwrap_or_default();
        let extra_slice = match extra_spans.get(index * 2..index * 2 + 2) {
            Some(&[offset, len]) => {
                let offset = offset as usize;
                extras
                    .get(offset..offset + len as usize)
                    .unwrap_or_default()
            }
            _ => &[],
        };
        write_packed_row(grid, y, cell_slice, extra_slice, &mut scratch);
    }
    Ok(())
}

#[cfg(test)]
#[path = "packed_tests.rs"]
mod tests;
