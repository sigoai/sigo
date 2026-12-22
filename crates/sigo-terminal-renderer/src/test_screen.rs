// Test screen builder: manually constructs a screen snapshot in @sigo/terminal-vt's packed cell format (see packed.rs) and writes it into the grid via [`crate::packed`]
// (same path as the Worker reading the screen SAB). Uses runs: a sequence of cells sharing the same style and colors.

use crate::grid::Grid;
use crate::packed::{Screen as Header, apply_packed_row, set_screen};

const EXTRA_WORDS: usize = 256;
const STYLE_GRAPHEME: u32 = 1 << 11;

/// Default color.
pub(crate) const DEFAULT: &[u8] = &[0];

/// A run: style bits, foreground color, background color (`[0]` default, `[1, n]` palette, `[2, r, g, b]` truecolor), and cells (width 0 trailing /
/// 1 narrow / 2 wide, text).
pub(crate) type Run<'a> = (u8, &'a [u8], &'a [u8], &'a [(u8, &'a str)]);

pub(crate) struct Screen {
    header: Header,
    lines: Vec<(u16, Vec<u32>, Vec<u32>)>,
}

fn color(bytes: &[u8]) -> u32 {
    match *bytes {
        [1, index] => (1 << 24) | u32::from(index),
        [2, r, g, b] => (2 << 24) | (u32::from(r) << 16) | (u32::from(g) << 8) | u32::from(b),
        _ => 0,
    }
}

impl Screen {
    /// A `cols x rows` screen snapshot; when dimensions match the grid, only the given rows are written (incremental).
    pub(crate) fn new(cols: u16, rows: u16) -> Self {
        Self {
            header: Header {
                cols,
                rows,
                cursor_x: 0,
                cursor_y: 0,
                cursor_flags: 0,
                cursor_style: 1,
                modes: 0,
            },
            lines: Vec::new(),
        }
    }

    /// Cursor `(x, y, bits)`: bit 0 visible, bits 1-2 shape (0 bar, 1 solid block, 2 underline, 3 hollow block); mode bits.
    pub(crate) fn cursor(mut self, cursor: (u16, u16, u8), modes: u32) -> Self {
        self.header.cursor_x = cursor.0;
        self.header.cursor_y = cursor.1;
        self.header.cursor_flags = if cursor.2 & 1 == 1 { 3 } else { 1 };
        self.header.cursor_style = u32::from((cursor.2 >> 1) & 3);
        self.header.modes = modes;
        self
    }

    pub(crate) fn line(mut self, y: u16, runs: &[Run<'_>]) -> Self {
        let mut cells = Vec::new();
        let mut extras = vec![0u32; EXTRA_WORDS];
        let mut used = 0usize;
        let mut x = 0u32;
        for (attrs, fg, bg, run) in runs {
            for (width, text) in *run {
                let mut chars = text.chars().map(u32::from);
                let first = chars.next().unwrap_or(0);
                let rest: Vec<u32> = chars.collect();
                let width_bits = match width {
                    2 => 1,
                    0 => 2,
                    _ => 0,
                };
                let mut style = u32::from(*attrs) | (width_bits << 8);
                if !rest.is_empty() {
                    style |= STYLE_GRAPHEME;
                    extras[1 + used] = (1 << 24) | u32::try_from(rest.len()).unwrap();
                    extras[2 + used] = x;
                    extras[3 + used..3 + used + rest.len()].copy_from_slice(&rest);
                    used += 2 + rest.len();
                }
                cells.extend_from_slice(&[first, color(fg), color(bg), style]);
                x += 1;
            }
        }
        extras[0] = u32::try_from(used).unwrap();
        self.lines.push((y, cells, extras));
        self
    }

    /// Write into the grid: header first (clears on resize), then row by row.
    pub(crate) fn apply(&self, grid: &mut Grid) {
        set_screen(grid, &self.header);
        for (y, cells, extras) in &self.lines {
            apply_packed_row(grid, *y, cells, extras).expect("测试行合规");
        }
    }
}
