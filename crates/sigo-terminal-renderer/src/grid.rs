//! Renderer-side screen grid: rows from the screen SAB are written here via [`crate::packed`] (ADR-0028), tracking dirty rows.

use std::collections::HashMap;

/// Cell color, preserving its source (resolved against the theme at render time).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Color {
    Default,
    Palette(u8),
    Rgb(u8, u8, u8),
}

/// Cursor shape (shape requested by the program in the screen buffer; currently rendered according to appearance settings, see [`crate::scene::CursorLook`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CursorShape {
    Bar,
    Block,
    Underline,
    BlockHollow,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cursor {
    pub x: u16,
    pub y: u16,
    pub visible: bool,
    pub shape: CursorShape,
}

/// Text for one cell: single code points are stored directly; multi-codepoint grapheme clusters are interned with the high bit set. 0 is a blank cell.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct TextKey(pub u32);

impl TextKey {
    pub const BLANK: TextKey = TextKey(0);
    const CLUSTER: u32 = 0x8000_0000;
}

/// Style bits (same values as the low 8 bits of @sigo/terminal-vt packed cells).
pub mod attrs {
    pub const BOLD: u8 = 1;
    pub const ITALIC: u8 = 2;
    pub const UNDERLINE: u8 = 4;
    pub const STRIKETHROUGH: u8 = 8;
    pub const INVERSE: u8 = 16;
    pub const INVISIBLE: u8 = 32;
    pub const FAINT: u8 = 128;
}

/// Underline style (same values as ghostty's `SgrUnderline`, bits 13-15 of a packed row). When `None` while [`attrs::UNDERLINE`] is set,
/// draws as a single underline.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum UnderlineStyle {
    #[default]
    None,
    Single,
    Double,
    Curly,
    Dotted,
    Dashed,
}

impl UnderlineStyle {
    pub fn from_code(code: u32) -> Self {
        match code {
            1 => Self::Single,
            2 => Self::Double,
            3 => Self::Curly,
            4 => Self::Dotted,
            5 => Self::Dashed,
            _ => Self::None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cell {
    pub text: TextKey,
    /// 0 is a wide-char trailing cell (not drawn), 1 is narrow, 2 is wide.
    pub width: u8,
    pub attrs: u8,
    /// Underline style; when [`UnderlineStyle::None`] with the underline attr bit set, draws as a single underline.
    pub underline: UnderlineStyle,
    pub fg: Color,
    pub bg: Color,
}

impl Cell {
    pub const BLANK: Cell = Cell {
        text: TextKey::BLANK,
        width: 1,
        attrs: 0,
        underline: UnderlineStyle::None,
        fg: Color::Default,
        bg: Color::Default,
    };
}

pub struct Grid {
    cols: u16,
    rows: u16,
    cells: Vec<Cell>,
    dirty: Vec<bool>,
    full: bool,
    cursor: Cursor,
    modes: u32,
    clusters: Vec<Box<str>>,
    cluster_keys: HashMap<Box<str>, u32>,
}

impl Default for Grid {
    fn default() -> Self {
        Self::new(1, 1)
    }
}

impl Grid {
    pub fn new(cols: u16, rows: u16) -> Self {
        let count = usize::from(cols) * usize::from(rows);
        Self {
            cols,
            rows,
            cells: vec![Cell::BLANK; count],
            dirty: vec![true; usize::from(rows)],
            full: true,
            cursor: Cursor {
                x: 0,
                y: 0,
                visible: true,
                shape: CursorShape::Block,
            },
            modes: 0,
            clusters: Vec::new(),
            cluster_keys: HashMap::new(),
        }
    }

    pub fn cols(&self) -> u16 {
        self.cols
    }

    pub fn rows(&self) -> u16 {
        self.rows
    }

    pub fn cursor(&self) -> Cursor {
        self.cursor
    }

    pub fn modes(&self) -> u32 {
        self.modes
    }

    pub fn row(&self, y: u16) -> &[Cell] {
        let cols = usize::from(self.cols);
        let start = usize::from(y) * cols;
        self.cells.get(start..start + cols).unwrap_or_default()
    }

    /// Text of one cell (empty for a blank cell).
    pub fn text(&self, key: TextKey) -> TextRef<'_> {
        if key == TextKey::BLANK {
            TextRef::Blank
        } else if key.0 & TextKey::CLUSTER != 0 {
            let index = (key.0 & !TextKey::CLUSTER) as usize;
            TextRef::Cluster(self.clusters.get(index).map_or("", |text| text))
        } else {
            char::from_u32(key.0).map_or(TextRef::Blank, TextRef::Char)
        }
    }

    /// Screen text (same format as `hc read`: trim trailing spaces per row, skip wide-char trailing cells, drop trailing blank lines).
    /// This is the exact grid the renderer draws: acceptance and dev instrumentation read "what was drawn" from here (SIGO-187).
    pub fn screen_text(&self) -> String {
        self.text_of((0..self.rows).map(|y| self.row(y)))
    }

    /// Format a sequence of cell rows (whose text keys belong to this grid) as text using [`Grid::screen_text`] rules.
    pub fn text_of<'a>(&self, rows: impl IntoIterator<Item = &'a [Cell]>) -> String {
        let mut lines: Vec<String> = rows
            .into_iter()
            .map(|row| {
                let mut line = String::new();
                for cell in row {
                    if cell.width == 0 {
                        continue;
                    }
                    match self.text(cell.text) {
                        TextRef::Blank => line.push(' '),
                        TextRef::Char(c) => line.push(c),
                        TextRef::Cluster(text) => line.push_str(text),
                    }
                }
                line.truncate(line.trim_end().len());
                line
            })
            .collect();
        while lines.last().is_some_and(String::is_empty) {
            lines.pop();
        }
        lines.join("\n")
    }

    pub fn needs_full(&self) -> bool {
        self.full
    }

    pub fn is_dirty(&self, y: u16) -> bool {
        self.full || self.dirty.get(usize::from(y)).copied().unwrap_or(false)
    }

    /// Mark the entire screen for redraw (after changing theme, font, or cursor look).
    pub fn invalidate(&mut self) {
        self.full = true;
    }

    pub fn clear_dirty(&mut self) {
        self.full = false;
        self.dirty.fill(false);
    }

    /// Resize the grid (SAB input, SIGO-285): clear cells and mark the whole screen dirty.
    pub(crate) fn reshape(&mut self, cols: u16, rows: u16) {
        self.cols = cols;
        self.rows = rows;
        self.cells = vec![Cell::BLANK; usize::from(cols) * usize::from(rows)];
        self.dirty = vec![true; usize::from(rows)];
        self.full = true;
    }

    /// Update cursor and mode bits (SAB input): both the previous and new cursor rows need redraw.
    pub(crate) fn place_cursor(&mut self, cursor: Cursor, modes: u32) {
        let previous = self.cursor.y;
        if self.cursor != cursor {
            for y in [previous, cursor.y] {
                if let Some(row) = self.dirty.get_mut(usize::from(y)) {
                    *row = true;
                }
            }
        }
        self.cursor = cursor;
        self.modes = modes;
    }

    /// Write a cell in place at row `y`, column `x` (caller guarantees bounds); used for zero-allocation packed row writes.
    #[inline]
    pub(crate) fn set_cell(&mut self, y: u16, x: usize, cell: Cell) {
        let index = usize::from(y) * usize::from(self.cols) + x;
        #[expect(
            clippy::indexing_slicing,
            reason = "hot path: `apply_packed_rows` rejects `y >= rows` and passes at most `cols` cells per row, and `cells` holds `rows * cols` entries"
        )]
        let slot = &mut self.cells[index];
        *slot = cell;
    }

    /// Mark row `y` as dirty (caller guarantees bounds).
    #[inline]
    pub(crate) fn mark_row_dirty(&mut self, y: u16) {
        #[expect(
            clippy::indexing_slicing,
            reason = "hot path: callers pass `y < rows` (`apply_packed_rows` rejects larger rows) and `dirty` holds one flag per row"
        )]
        let dirty = &mut self.dirty[usize::from(y)];
        *dirty = true;
    }

    /// Intern a grapheme cluster to obtain a key compatible with screen cells (used for interaction overlay history rows and preedit strings, SIGO-185).
    pub fn intern_text(&mut self, text: &str) -> TextKey {
        self.intern(text)
    }

    fn intern(&mut self, text: &str) -> TextKey {
        let mut chars = text.chars();
        match (chars.next(), chars.next()) {
            (None, _) => TextKey::BLANK,
            (Some(only), None) => TextKey(u32::from(only)),
            _ => {
                if let Some(&index) = self.cluster_keys.get(text) {
                    return TextKey(index | TextKey::CLUSTER);
                }
                let index = u32::try_from(self.clusters.len()).unwrap_or(0);
                self.clusters.push(text.into());
                self.cluster_keys.insert(text.into(), index);
                TextKey(index | TextKey::CLUSTER)
            }
        }
    }
}

/// Borrowed view of a cell's text.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextRef<'a> {
    Blank,
    Char(char),
    Cluster(&'a str),
}

#[cfg(test)]
#[path = "grid_tests.rs"]
mod tests;
