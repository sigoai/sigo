//! Packed terminal rows, as `sigo_vt.zig` writes them for both clients: four words per cell, and one
//! block of extras per row with grapheme clusters, OSC 8 links and OSC 7 directories.

use alloc::string::String;
use alloc::vec::Vec;

/// Words per packed cell: codepoint, foreground, background, style.
pub const CELL_WORDS: usize = 4;
/// Words of the extras of one row.
pub const EXTRA_WORDS: usize = 256;

const EXTRA_USED_MASK: u32 = 0x3fff_ffff;
const EXTRA_WRAP_BIT: u32 = 0x4000_0000;
const EXTRA_KIND_GRAPHEME: u32 = 1;
const EXTRA_KIND_HYPERLINK: u32 = 2;
const EXTRA_KIND_OUTPUT_CWD: u32 = 3;

/// Decoded span from a row's extra buffer (OSC 8 hyperlink or OSC 7 output CWD).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RowSpan {
    pub start_col: u16,
    pub end_col: u16,
    pub value: String,
}

/// One decoded terminal cell with column index, display width, and grapheme text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DecodedCell {
    /// 0-based column index.
    pub col: u16,
    /// Display width in cells (`1` narrow, `2` wide head, `0` wide/spacer tail).
    pub width: u8,
    /// Decoded UTF-8 grapheme text (`""` for empty cell or wide tail).
    pub text: String,
}

/// One packed row.
#[derive(Clone, Copy, Debug)]
pub struct PackedRow<'a> {
    cols: u16,
    cells: &'a [u32],
    extras: &'a [u32],
}

impl<'a> PackedRow<'a> {
    /// Row `row` of rows packed back to back, or `None` when the buffers do not hold it.
    #[must_use]
    pub fn at(cells: &'a [u32], extras: &'a [u32], cols: u16, row: u16) -> Option<Self> {
        Some(Self {
            cols,
            cells: row_slice(cells, usize::from(row), usize::from(cols) * CELL_WORDS)?,
            extras: row_slice(extras, usize::from(row), EXTRA_WORDS).unwrap_or(&[]),
        })
    }

    #[must_use]
    pub fn cells(&self) -> &'a [u32] {
        self.cells
    }

    #[must_use]
    pub fn extras(&self) -> &'a [u32] {
        self.extras
    }

    /// Whether the row soft-wrapped into the next row.
    #[must_use]
    pub fn wrapped(&self) -> bool {
        self.extras
            .first()
            .is_some_and(|header| (header & EXTRA_WRAP_BIT) != 0)
    }

    /// Plain text with trailing empty cells trimmed and multi-codepoint graphemes expanded.
    #[must_use]
    pub fn text(&self) -> String {
        decode_row_text(self.cells, self.extras, self.cols)
    }

    /// Column-indexed cells (preserving wide-cell heads, tails, and graphemes).
    #[must_use]
    pub fn decoded(&self) -> Vec<DecodedCell> {
        decode_row_cells(self.cells, self.extras, self.cols)
    }

    /// OSC 8 hyperlink spans.
    #[must_use]
    pub fn hyperlinks(&self) -> Vec<RowSpan> {
        decode_row_spans(self.extras, EXTRA_KIND_HYPERLINK)
    }

    /// OSC 7 output directory spans.
    #[must_use]
    pub fn output_cwds(&self) -> Vec<RowSpan> {
        decode_row_spans(self.extras, EXTRA_KIND_OUTPUT_CWD)
    }

    /// Output working directory attached to `col`, if any.
    #[must_use]
    pub fn output_cwd_at(&self, col: u16) -> Option<String> {
        self.output_cwds()
            .into_iter()
            .find(|span| col >= span.start_col && col <= span.end_col)
            .map(|span| span.value)
    }
}

fn row_slice(buf: &[u32], row: usize, stride: usize) -> Option<&[u32]> {
    let start = row.checked_mul(stride)?;
    let end = start.checked_add(stride)?;
    buf.get(start..end)
}

fn decode_row_graphemes(extras: &[u32]) -> Vec<(u16, Vec<char>)> {
    let mut graphemes: Vec<(u16, Vec<char>)> = Vec::new();
    if let Some(&header) = extras.first() {
        let used = usize::try_from(header & EXTRA_USED_MASK).unwrap_or(0);
        let limit = (1 + used).min(extras.len());
        let mut cursor = 1usize;
        while cursor + 2 <= limit {
            let Some(&[tag, span]) = extras.get(cursor..cursor + 2) else {
                break;
            };
            let kind = tag >> 24;
            let len = usize::try_from(tag & 0x00ff_ffff).unwrap_or(0);
            let x = (span & 0xffff) as u16;
            let payload_words = if kind == EXTRA_KIND_GRAPHEME {
                len
            } else {
                len.div_ceil(4)
            };
            let payload_start = cursor + 2;
            let payload_end = payload_start.saturating_add(payload_words);
            if payload_end > limit {
                break;
            }
            if kind == EXTRA_KIND_GRAPHEME {
                let extra_chars = extras
                    .get(payload_start..payload_end)
                    .unwrap_or_default()
                    .iter()
                    .filter_map(|&cp| char::from_u32(cp))
                    .collect();
                graphemes.push((x, extra_chars));
            }
            cursor = payload_end;
        }
    }
    graphemes
}

fn decode_row_cells(cells: &[u32], extras: &[u32], cols: u16) -> Vec<DecodedCell> {
    let col_count = usize::from(cols);
    let graphemes = decode_row_graphemes(extras);
    let mut out = Vec::with_capacity(col_count);
    for x in 0..col_count {
        let base = x * CELL_WORDS;
        let Some(&cp) = cells.get(base) else {
            break;
        };
        let style = cells.get(base + 3).copied().unwrap_or(0);
        let width_bits = (style >> 8) & 3;
        let col = u16::try_from(x).unwrap_or(u16::MAX);
        if width_bits == 2 || width_bits == 3 {
            out.push(DecodedCell {
                col,
                width: 0,
                text: String::new(),
            });
            continue;
        }
        let width = if width_bits == 1 { 2 } else { 1 };
        let mut text = String::new();
        if cp != 0
            && let Some(ch) = char::from_u32(cp)
        {
            text.push(ch);
            if (style & (1 << 11)) != 0
                && let Some((_, extra)) = graphemes.iter().find(|(gx, _)| *gx == col)
            {
                for &extra_ch in extra {
                    text.push(extra_ch);
                }
            }
        }
        out.push(DecodedCell { col, width, text });
    }
    out
}

fn decode_row_text(cells: &[u32], extras: &[u32], cols: u16) -> String {
    let col_count = usize::from(cols);
    let graphemes = decode_row_graphemes(extras);

    let mut out = String::new();
    for x in 0..col_count {
        let base = x * CELL_WORDS;
        let Some(&cp) = cells.get(base) else {
            break;
        };
        let style = cells.get(base + 3).copied().unwrap_or(0);
        let width_bits = (style >> 8) & 3;
        if width_bits == 2 || width_bits == 3 {
            continue;
        }
        if cp == 0 {
            out.push(' ');
        } else if let Some(ch) = char::from_u32(cp) {
            out.push(ch);
            if (style & (1 << 11)) != 0
                && let Ok(col_u16) = u16::try_from(x)
                && let Some((_, extra)) = graphemes.iter().find(|(gx, _)| *gx == col_u16)
            {
                for &extra_ch in extra {
                    out.push(extra_ch);
                }
            }
        }
    }
    while out.ends_with(' ') {
        out.pop();
    }
    out
}

fn decode_row_spans(extras: &[u32], wanted_kind: u32) -> Vec<RowSpan> {
    let mut out = Vec::new();
    let Some(&header) = extras.first() else {
        return out;
    };
    let used = usize::try_from(header & EXTRA_USED_MASK).unwrap_or(0);
    let limit = (1 + used).min(extras.len());
    let mut cursor = 1usize;
    while cursor + 2 <= limit {
        let Some(&[tag, span]) = extras.get(cursor..cursor + 2) else {
            break;
        };
        let kind = tag >> 24;
        let len = usize::try_from(tag & 0x00ff_ffff).unwrap_or(0);
        let start_col = (span & 0xffff) as u16;
        let end_col = ((span >> 16) & 0xffff) as u16;
        let payload_words = if kind == EXTRA_KIND_GRAPHEME {
            len
        } else {
            len.div_ceil(4)
        };
        let payload_start = cursor + 2;
        let payload_end = payload_start.saturating_add(payload_words);
        if payload_end > limit {
            break;
        }
        if kind == wanted_kind {
            let mut bytes = Vec::with_capacity(len);
            for &word in extras.get(payload_start..payload_end).unwrap_or_default() {
                bytes.extend_from_slice(&word.to_le_bytes());
            }
            bytes.truncate(len);
            if let Ok(value) = String::from_utf8(bytes) {
                out.push(RowSpan {
                    start_col,
                    end_col,
                    value,
                });
            }
        }
        cursor = payload_end;
    }
    out
}
