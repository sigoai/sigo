//! Safe `Terminal` wrapper, dirty-row `RenderState`, scrollback, search, and Kitty graphics.

use sigo_vt_sys::ffi;
use sigo_vt_sys::{RawCapture, RawHistory, RawTerminal};

use crate::VtError;
use crate::input::{KeyModes, MouseFormat, MouseModes, MouseTracking};

/// Packed layout constants matching `sigo_vt.zig` and `sigo-terminal-renderer::packed`.
pub const CELL_WORDS: usize = ffi::CELL_WORDS;
pub const EXTRA_WORDS: usize = ffi::EXTRA_WORDS;
pub const PLACEMENT_WORDS: usize = ffi::PLACEMENT_WORDS;

const EXTRA_USED_MASK: u32 = 0x3fff_ffff;
const EXTRA_WRAP_BIT: u32 = 0x4000_0000;
const EXTRA_KIND_GRAPHEME: u32 = 1;
const EXTRA_KIND_HYPERLINK: u32 = 2;
const EXTRA_KIND_OUTPUT_CWD: u32 = 3;

const DEFAULT_SCROLLBACK_LINES: u32 = 10_000;
const DEFAULT_SCROLLBACK_BYTES: u32 = 64 << 20;
const DEFAULT_SEARCH_CAP: u32 = 4_096;

/// Scrollback and output-CWD tracking configuration for [`Terminal::new`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ScrollbackConfig {
    /// Minimum scrollback lines retained (0 disables scrollback).
    pub lines: u32,
    /// Maximum scrollback page memory in bytes (0 disables scrollback).
    pub max_bytes: u32,
    /// Attach OSC 7 output working directory metadata to printed cells for local file links.
    pub track_output_cwd: bool,
}

impl Default for ScrollbackConfig {
    fn default() -> Self {
        Self {
            lines: DEFAULT_SCROLLBACK_LINES,
            max_bytes: DEFAULT_SCROLLBACK_BYTES,
            track_output_cwd: true,
        }
    }
}

/// Viewport scroll action.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScrollViewport {
    /// Jump to the oldest scrollback row.
    Top,
    /// Snap back to the bottom (live active area).
    Bottom,
    /// Scroll by signed row delta (negative = up into scrollback, positive = down).
    Delta(isize),
    /// Scroll to an absolute row offset (0 = oldest scrollback row).
    Row(usize),
}

/// Scrollbar geometry for the active screen.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ScrollbarMetrics {
    /// Total rows in scrollback plus active area.
    pub total: u64,
    /// Current top row offset of the viewport (0 = oldest scrollback row).
    pub offset: u64,
    /// Number of visible rows in the viewport.
    pub len: u64,
}

impl ScrollbarMetrics {
    /// True when the viewport is pinned to the live active area at the bottom.
    pub fn is_at_bottom(self) -> bool {
        self.offset.saturating_add(self.len) >= self.total
    }
}

/// Visual cursor style matching `GhosttyTerminalCursorStyle`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CursorStyle {
    Bar,
    #[default]
    Block,
    Underline,
    BlockHollow,
}

impl CursorStyle {
    fn from_raw(value: u32) -> Self {
        match value {
            0 => Self::Bar,
            2 => Self::Underline,
            3 => Self::BlockHollow,
            // 1 and unknown values.
            _ => Self::Block,
        }
    }
}

/// Where the cursor is drawn relative to the viewport (`GhosttyRenderStateCursor` flags).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CursorVisibility {
    /// The cursor row is scrolled out of the viewport, so nothing is drawn.
    #[default]
    OutsideViewport,
    /// The cursor is in the viewport but hidden (DECTCEM off).
    Hidden,
    /// The cursor is in the viewport and drawn.
    Visible,
}

impl CursorVisibility {
    const fn from_flags(in_viewport: bool, visible: bool) -> Self {
        match (in_viewport, visible) {
            (false, _) => Self::OutsideViewport,
            (true, false) => Self::Hidden,
            (true, true) => Self::Visible,
        }
    }

    /// True when the cursor position lies inside the viewport, whether drawn or not.
    pub const fn in_viewport(self) -> bool {
        !matches!(self, Self::OutsideViewport)
    }

    /// True when the cursor is drawn.
    pub const fn is_visible(self) -> bool {
        matches!(self, Self::Visible)
    }
}

/// Which screen buffer is active.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ActiveScreen {
    #[default]
    Primary,
    /// DEC 1049 / 47 alternate screen (full-screen programs, no scrollback).
    Alternate,
}

impl ActiveScreen {
    pub const fn is_alternate(self) -> bool {
        matches!(self, Self::Alternate)
    }
}

/// Cursor geometry and visibility captured with a [`RenderState`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CursorState {
    pub x: u16,
    pub y: u16,
    pub visibility: CursorVisibility,
    pub blinking: bool,
    pub wide_tail: bool,
    pub password_input: bool,
    pub style: CursorStyle,
}

/// Packed DEC private mode bitfield matching `TRACKED_MODES` in `sigo_vt.zig`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TerminalModes(u32);

impl TerminalModes {
    /// Create from the raw bitmask reported in `info[INFO_MODES]`.
    pub const fn from_bits(bits: u32) -> Self {
        Self(bits)
    }

    /// Raw packed DEC mode bitmask.
    pub const fn bits(self) -> u32 {
        self.0
    }

    /// DEC 1 (DECCKM) alone.
    pub const CURSOR_KEYS: Self = Self(1 << 0);
    /// DEC 66 (DECNKM) alone.
    pub const KEYPAD: Self = Self(1 << 1);
    /// DEC 67 (DECBKM) alone.
    pub const BACKARROW: Self = Self(1 << 18);
    /// DEC 1035 alone.
    pub const IGNORE_KEYPAD_WITH_NUMLOCK: Self = Self(1 << 19);
    /// DEC 1036 alone.
    pub const ALT_ESC_PREFIX: Self = Self(1 << 20);

    /// Modes set in either `self` or `other`.
    #[must_use]
    pub const fn union(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }

    const fn has_bit(self, index: u32) -> bool {
        (self.0 & (1u32 << index)) != 0
    }

    /// DEC 1: application cursor keys (DECCKM).
    pub const fn cursor_keys(self) -> bool {
        self.has_bit(0)
    }
    /// DEC 66: application keypad (DECNKM).
    pub const fn keypad(self) -> bool {
        self.has_bit(1)
    }
    /// DEC 2004: bracketed paste.
    pub const fn bracketed_paste(self) -> bool {
        self.has_bit(2)
    }
    /// DEC 1004: focus in/out events.
    pub const fn focus_events(self) -> bool {
        self.has_bit(10)
    }
    /// DEC 25: cursor visible (DECTCEM).
    pub const fn cursor_visible(self) -> bool {
        self.has_bit(11)
    }
    /// DEC 2026: synchronized output.
    pub const fn synchronized_output(self) -> bool {
        self.has_bit(13)
    }
    /// DEC 7: auto-wrap (DECAWM).
    pub const fn auto_wrap(self) -> bool {
        self.has_bit(14)
    }
    /// DEC 6: origin mode (DECOM).
    pub const fn origin(self) -> bool {
        self.has_bit(15)
    }
    /// DEC 67: backarrow key mode (DECBKM).
    pub const fn backarrow(self) -> bool {
        self.has_bit(18)
    }
    /// DEC 1035: ignore keypad with numlock.
    pub const fn ignore_keypad_with_numlock(self) -> bool {
        self.has_bit(19)
    }
    /// DEC 1036: Alt sends ESC prefix.
    pub const fn alt_esc_prefix(self) -> bool {
        self.has_bit(20)
    }
    /// DEC 1007: alternate scroll. On the alternate screen without mouse reporting, the wheel
    /// sends cursor keys. Ghostty enables it by default.
    pub const fn alternate_scroll(self) -> bool {
        self.has_bit(21)
    }

    /// Active mouse tracking mode decoded from DEC modes 9/1000/1002/1003.
    pub const fn mouse_tracking(self) -> MouseTracking {
        if self.has_bit(6) {
            MouseTracking::Any
        } else if self.has_bit(5) {
            MouseTracking::Button
        } else if self.has_bit(4) {
            MouseTracking::Normal
        } else if self.has_bit(3) {
            MouseTracking::X10
        } else {
            MouseTracking::None
        }
    }

    /// Active mouse coordinate encoding format decoded from DEC modes 1005/1006/1015/1016.
    pub const fn mouse_format(self) -> MouseFormat {
        if self.has_bit(12) {
            MouseFormat::SgrPixels
        } else if self.has_bit(8) {
            MouseFormat::Sgr
        } else if self.has_bit(9) {
            MouseFormat::Urxvt
        } else if self.has_bit(7) {
            MouseFormat::Utf8
        } else {
            MouseFormat::X10
        }
    }
}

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

/// One Kitty graphics placement packed during [`Terminal::capture`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KittyPlacement {
    pub image_id: u32,
    pub generation: u32,
    pub col: i32,
    pub row: i32,
    pub x_offset: u32,
    pub y_offset: u32,
    pub width: u32,
    pub height: u32,
    pub source_x: u32,
    pub source_y: u32,
    pub source_width: u32,
    pub source_height: u32,
    pub z: i32,
    pub grid_rows: u32,
    pub image_width: u32,
    pub image_height: u32,
}

impl KittyPlacement {
    fn from_words(words: &[u32; PLACEMENT_WORDS]) -> Self {
        Self {
            image_id: words[0],
            generation: words[1],
            col: words[2].cast_signed(),
            row: words[3].cast_signed(),
            x_offset: words[4],
            y_offset: words[5],
            width: words[6],
            height: words[7],
            source_x: words[8],
            source_y: words[9],
            source_width: words[10],
            source_height: words[11],
            z: words[12].cast_signed(),
            grid_rows: words[13],
            image_width: words[14],
            image_height: words[15],
        }
    }
}

/// Straight-alpha 8-bit RGBA image readback for a Kitty image.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KittyImageData {
    pub width: u32,
    pub height: u32,
    pub image_width: u32,
    pub image_height: u32,
    pub generation: u32,
    pub rgba: Vec<u8>,
}

/// A search match in screen coordinates (0-based inclusive row/col endpoints).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SearchMatch {
    pub start_row: u32,
    pub start_col: u32,
    pub end_row: u32,
    pub end_col: u32,
}

/// Results of a terminal search across scrollback and active screen.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SearchResult {
    /// Total matches found (may exceed `matches.len()` when capped).
    pub total: usize,
    pub matches: Vec<SearchMatch>,
}

/// Terminal side-effect events emitted during [`Terminal::feed`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TerminalEvent {
    Bell,
    Title(String),
    ClipboardWrite { location: u8, data: Vec<u8> },
}

/// Borrowed visible screen snapshot with dirty-row indices and renderer-compatible packed buffers.
pub struct RenderState<'a> {
    pub cols: u16,
    pub rows: u16,
    pub full: bool,
    pub cursor: CursorState,
    pub modes: TerminalModes,
    pub kitty_keyboard_flags: u8,
    pub modify_other_keys_2: bool,
    pub screen: ActiveScreen,
    pub scrollback_rows: u32,
    pub scrollback_trimmed: bool,
    /// Indices of rows repacked during this capture.
    pub dirty_rows: Vec<u16>,
    /// Packed cells (`rows * cols * 4` words, directly consumable by `sigo-terminal-renderer`).
    pub cells: &'a [u32],
    /// Packed row extras (`rows * 256` words, directly consumable by `sigo-terminal-renderer`).
    pub extras: &'a [u32],
    /// Raw packed Kitty placement words (`placements.len() * 16` words) for GPU upload.
    pub raw_placements: &'a [u32],
    /// Decoded Kitty image placements visible or in scrollback.
    pub placements: Vec<KittyPlacement>,
}

impl<'a> RenderState<'a> {
    fn from_raw(raw: &RawCapture<'a>) -> Self {
        let info = raw.info;
        let cols = u16::try_from(info[ffi::INFO_COLS]).unwrap_or(0);
        let rows = u16::try_from(info[ffi::INFO_ROWS]).unwrap_or(0);
        let cursor_flags = info[ffi::INFO_CURSOR_FLAGS];
        let cursor = CursorState {
            x: u16::try_from(info[ffi::INFO_CURSOR_X]).unwrap_or(0),
            y: u16::try_from(info[ffi::INFO_CURSOR_Y]).unwrap_or(0),
            visibility: CursorVisibility::from_flags(
                (cursor_flags & 1) != 0,
                (cursor_flags & 2) != 0,
            ),
            blinking: (cursor_flags & 4) != 0,
            wide_tail: (cursor_flags & 8) != 0,
            password_input: (cursor_flags & 16) != 0,
            style: CursorStyle::from_raw(info[ffi::INFO_CURSOR_STYLE]),
        };
        let dirty_rows = raw
            .dirty
            .iter()
            .enumerate()
            .filter_map(|(idx, &flag)| (flag != 0).then(|| u16::try_from(idx).ok()).flatten())
            .collect();
        let placements = raw
            .placements
            .as_chunks::<PLACEMENT_WORDS>()
            .0
            .iter()
            .map(KittyPlacement::from_words)
            .collect();

        Self {
            cols,
            rows,
            full: info[ffi::INFO_FULL] != 0,
            cursor,
            modes: TerminalModes::from_bits(info[ffi::INFO_MODES]),
            kitty_keyboard_flags: u8::try_from(info[ffi::INFO_KITTY]).unwrap_or(0),
            modify_other_keys_2: (info[ffi::INFO_KEY_FLAGS] & ffi::KEY_FLAG_MODIFY_OTHER_KEYS_2)
                != 0,
            screen: if info[ffi::INFO_ALT_SCREEN] != 0 {
                ActiveScreen::Alternate
            } else {
                ActiveScreen::Primary
            },
            scrollback_rows: info[ffi::INFO_SCROLLBACK],
            scrollback_trimmed: info[ffi::INFO_SCROLLBACK_TRIMMED] != 0,
            dirty_rows,
            cells: raw.cells,
            extras: raw.extras,
            raw_placements: raw.placements,
            placements,
        }
    }

    /// Key encoding modes corresponding to this snapshot.
    pub fn key_modes(&self) -> KeyModes {
        KeyModes {
            dec: self.modes,
            kitty_flags: self.kitty_keyboard_flags,
            modify_other_keys_2: self.modify_other_keys_2,
        }
    }

    /// Mouse encoding modes corresponding to this snapshot.
    pub fn mouse_modes(&self) -> MouseModes {
        MouseModes {
            tracking: self.modes.mouse_tracking(),
            format: self.modes.mouse_format(),
            cols: self.cols,
            rows: self.rows,
        }
    }

    /// Packed cell slice for one visible row (`cols * 4` words).
    pub fn row_cells(&self, row: u16) -> Option<&'a [u32]> {
        row_slice(
            self.cells,
            usize::from(row),
            usize::from(self.cols) * CELL_WORDS,
        )
    }

    /// Packed extra slice for one visible row (`256` words).
    pub fn row_extras(&self, row: u16) -> Option<&'a [u32]> {
        row_slice(self.extras, usize::from(row), EXTRA_WORDS)
    }

    /// Whether `row` soft-wrapped into the next row.
    pub fn row_wrapped(&self, row: u16) -> bool {
        self.row_extras(row)
            .and_then(|extra| extra.first().copied())
            .is_some_and(|header| (header & EXTRA_WRAP_BIT) != 0)
    }

    /// Plain text of `row` with trailing empty cells trimmed and multi-codepoint graphemes expanded.
    pub fn row_text(&self, row: u16) -> String {
        let Some(cells) = self.row_cells(row) else {
            return String::new();
        };
        let extras = self.row_extras(row).unwrap_or(&[]);
        decode_row_text(cells, extras, self.cols)
    }

    /// Column-indexed decoded cells of `row` (preserving wide-cell heads, tails, and graphemes).
    pub fn row_cells_decoded(&self, row: u16) -> Vec<DecodedCell> {
        let Some(cells) = self.row_cells(row) else {
            return Vec::new();
        };
        let extras = self.row_extras(row).unwrap_or(&[]);
        decode_row_cells(cells, extras, self.cols)
    }

    /// OSC 8 hyperlink spans recorded on `row`.
    pub fn row_hyperlinks(&self, row: u16) -> Vec<RowSpan> {
        let Some(extras) = self.row_extras(row) else {
            return Vec::new();
        };
        decode_row_spans(extras, EXTRA_KIND_HYPERLINK)
    }

    /// OSC 7 output directory spans recorded on `row`.
    pub fn row_output_cwds(&self, row: u16) -> Vec<RowSpan> {
        let Some(extras) = self.row_extras(row) else {
            return Vec::new();
        };
        decode_row_spans(extras, EXTRA_KIND_OUTPUT_CWD)
    }

    /// Output working directory attached to `(col, row)`, if any.
    pub fn output_cwd_at(&self, col: u16, row: u16) -> Option<String> {
        self.row_output_cwds(row)
            .into_iter()
            .find(|span| col >= span.start_col && col <= span.end_col)
            .map(|span| span.value)
    }
}

/// Borrowed chunk of scrollback history rows packed in renderer format.
pub struct HistoryChunk<'a> {
    pub cols: u16,
    pub rows: u16,
    pub cells: &'a [u32],
    pub extras: &'a [u32],
}

impl<'a> HistoryChunk<'a> {
    fn from_raw(raw: &RawHistory<'a>) -> Self {
        Self {
            cols: raw.cols,
            rows: raw.rows,
            cells: raw.cells,
            extras: raw.extras,
        }
    }

    /// Plain text of row `row` within this history chunk.
    pub fn row_text(&self, row: u16) -> String {
        let Some(cells) = row_slice(
            self.cells,
            usize::from(row),
            usize::from(self.cols) * CELL_WORDS,
        ) else {
            return String::new();
        };
        let extras = row_slice(self.extras, usize::from(row), EXTRA_WORDS).unwrap_or(&[]);
        decode_row_text(cells, extras, self.cols)
    }

    /// Column-indexed decoded cells of `row` within this history chunk.
    pub fn row_cells_decoded(&self, row: u16) -> Vec<DecodedCell> {
        let Some(cells) = row_slice(
            self.cells,
            usize::from(row),
            usize::from(self.cols) * CELL_WORDS,
        ) else {
            return Vec::new();
        };
        let extras = row_slice(self.extras, usize::from(row), EXTRA_WORDS).unwrap_or(&[]);
        decode_row_cells(cells, extras, self.cols)
    }

    /// Whether `row` soft-wrapped into the next row.
    pub fn row_wrapped(&self, row: u16) -> bool {
        row_slice(self.extras, usize::from(row), EXTRA_WORDS)
            .and_then(|extra| extra.first().copied())
            .is_some_and(|header| (header & EXTRA_WRAP_BIT) != 0)
    }

    /// OSC 8 hyperlink spans recorded on history `row`.
    pub fn row_hyperlinks(&self, row: u16) -> Vec<RowSpan> {
        let Some(extras) = row_slice(self.extras, usize::from(row), EXTRA_WORDS) else {
            return Vec::new();
        };
        decode_row_spans(extras, EXTRA_KIND_HYPERLINK)
    }

    /// OSC 7 output directory spans recorded on history `row`.
    pub fn row_output_cwds(&self, row: u16) -> Vec<RowSpan> {
        let Some(extras) = row_slice(self.extras, usize::from(row), EXTRA_WORDS) else {
            return Vec::new();
        };
        decode_row_spans(extras, EXTRA_KIND_OUTPUT_CWD)
    }

    /// Output working directory attached to `(col, row)` in this history chunk, if any.
    pub fn output_cwd_at(&self, col: u16, row: u16) -> Option<String> {
        self.row_output_cwds(row)
            .into_iter()
            .find(|span| col >= span.start_col && col <= span.end_col)
            .map(|span| span.value)
    }
}

/// Safe owned native `libghostty-vt` terminal.
pub struct Terminal {
    raw: RawTerminal,
}

impl Terminal {
    /// Create a new terminal with dimensions `(cols, rows)` and scrollback settings.
    pub fn new(cols: u16, rows: u16, config: ScrollbackConfig) -> Result<Self, VtError> {
        let raw = RawTerminal::new(
            cols,
            rows,
            config.lines,
            config.max_bytes,
            config.track_output_cwd,
        )
        .ok_or(VtError::TerminalInitFailed)?;
        Ok(Self { raw })
    }

    /// Feed raw PTY bytes into the VT parser.
    pub fn feed(&mut self, bytes: &[u8]) {
        self.raw.write(bytes);
    }

    /// Resize grid dimensions and cell device-pixel dimensions (used for Kitty graphics sizing).
    pub fn resize(
        &mut self,
        cols: u16,
        rows: u16,
        cell_width_px: u32,
        cell_height_px: u32,
    ) -> bool {
        self.raw.resize(cols, rows, cell_width_px, cell_height_px)
    }

    /// Full terminal reset (RIS).
    pub fn reset(&mut self) {
        self.raw.reset();
    }

    /// Update dual scrollback limits (lines and bytes).
    pub fn set_scrollback(&mut self, lines: u32, max_bytes: u32) {
        self.raw.set_scrollback(lines, max_bytes);
    }

    /// Current scrollbar metrics for the active screen.
    pub fn scrollbar(&self) -> ScrollbarMetrics {
        let sb = self.raw.scrollbar();
        ScrollbarMetrics {
            total: sb.total,
            offset: sb.offset,
            len: sb.len,
        }
    }

    /// Scroll the viewport through scrollback or snap back to the active area.
    pub fn scroll_viewport(&mut self, action: ScrollViewport) {
        let behavior = match action {
            ScrollViewport::Top => ffi::GhosttyTerminalScrollViewport {
                tag: ffi::SCROLL_VIEWPORT_TOP,
                value: ffi::GhosttyTerminalScrollViewportValue { _padding: [0; 2] },
            },
            ScrollViewport::Bottom => ffi::GhosttyTerminalScrollViewport {
                tag: ffi::SCROLL_VIEWPORT_BOTTOM,
                value: ffi::GhosttyTerminalScrollViewportValue { _padding: [0; 2] },
            },
            ScrollViewport::Delta(delta) => ffi::GhosttyTerminalScrollViewport {
                tag: ffi::SCROLL_VIEWPORT_DELTA,
                value: ffi::GhosttyTerminalScrollViewportValue { delta },
            },
            ScrollViewport::Row(row) => ffi::GhosttyTerminalScrollViewport {
                tag: ffi::SCROLL_VIEWPORT_ROW,
                value: ffi::GhosttyTerminalScrollViewportValue { row },
            },
        };
        self.raw.scroll_viewport(behavior);
    }

    /// Capture dirty rows (or all rows when `force_full`) into the renderer-packed snapshot.
    pub fn capture(&mut self, force_full: bool) -> Result<RenderState<'_>, VtError> {
        let raw = self.raw.capture(force_full).ok_or(VtError::CaptureFailed)?;
        Ok(RenderState::from_raw(&raw))
    }

    /// True once scrollback history capture state has been lazily allocated.
    pub fn has_history_state(&self) -> bool {
        self.raw.has_history_state()
    }

    /// Read up to `count` scrollback rows starting at `start` (0 = oldest scrollback row).
    pub fn read_history(&mut self, start: u32, count: u32) -> Result<HistoryChunk<'_>, VtError> {
        let raw = self
            .raw
            .read_history(start, count)
            .ok_or(VtError::HistoryReadFailed)?;
        Ok(HistoryChunk::from_raw(&raw))
    }

    /// Search active screen and scrollback for `needle`. Empty `needle` clears active search.
    pub fn search(&mut self, needle: &str, case_sensitive: bool) -> Result<SearchResult, VtError> {
        self.search_with_limit(needle, case_sensitive, DEFAULT_SEARCH_CAP)
    }

    /// Search active screen and scrollback for `needle`, capping returned match coordinates.
    pub fn search_with_limit(
        &mut self,
        needle: &str,
        case_sensitive: bool,
        max_matches: u32,
    ) -> Result<SearchResult, VtError> {
        let (total, quads) = self
            .raw
            .search(needle.as_bytes(), case_sensitive, max_matches)
            .ok_or(VtError::SearchFailed)?;
        let matches = quads
            .as_chunks::<4>()
            .0
            .iter()
            .map(|q| SearchMatch {
                start_row: q[0],
                start_col: q[1],
                end_row: q[2],
                end_col: q[3],
            })
            .collect();
        Ok(SearchResult { total, matches })
    }

    /// Clear any active search state.
    pub fn clear_search(&mut self) -> Result<(), VtError> {
        let _ = self.search_with_limit("", false, 0)?;
        Ok(())
    }

    /// Read Kitty image `id` as straight-alpha 8-bit RGBA, downsampled to fit `max_side` and `max_bytes`.
    pub fn kitty_image(
        &mut self,
        id: u32,
        max_side: u32,
        max_bytes: u32,
    ) -> Option<KittyImageData> {
        let raw = self.raw.image(id, max_side, max_bytes)?;
        Some(KittyImageData {
            width: raw.width,
            height: raw.height,
            image_width: raw.image_width,
            image_height: raw.image_height,
            generation: raw.generation,
            rgba: raw.rgba.to_vec(),
        })
    }

    /// Drain terminal side-effect events (bell, title changes, OSC 52 clipboard writes).
    pub fn take_events(&mut self) -> Vec<TerminalEvent> {
        let raw = self.raw.take_raw_events();
        decode_events(&raw)
    }

    /// Drain pending Kitty graphics answers (`ESC _ G ... ESC \`) to send back to the PTY.
    pub fn take_answers(&mut self) -> Vec<Vec<u8>> {
        let raw = self.raw.take_raw_answers();
        decode_answers(&raw)
    }

    pub(crate) fn raw(&self) -> &RawTerminal {
        &self.raw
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

fn decode_events(raw: &[u8]) -> Vec<TerminalEvent> {
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while cursor + 6 <= raw.len() {
        let Some(&[kind, sub, l0, l1, l2, l3]) = raw.get(cursor..cursor + 6) else {
            break;
        };
        let len = u32::from_le_bytes([l0, l1, l2, l3]) as usize;
        let start = cursor + 6;
        let Some(end) = start.checked_add(len) else {
            break;
        };
        let Some(payload) = raw.get(start..end) else {
            break;
        };
        match kind {
            1 => out.push(TerminalEvent::Bell),
            2 => out.push(TerminalEvent::Title(
                String::from_utf8_lossy(payload).into_owned(),
            )),
            3 => out.push(TerminalEvent::ClipboardWrite {
                location: sub,
                data: payload.to_vec(),
            }),
            _ => {}
        }
        cursor = end;
    }
    out
}

fn decode_answers(raw: &[u8]) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while cursor + 4 <= raw.len() {
        let Some(&[l0, l1, l2, l3]) = raw.get(cursor..cursor + 4) else {
            break;
        };
        let len = u32::from_le_bytes([l0, l1, l2, l3]) as usize;
        let start = cursor + 4;
        let Some(end) = start.checked_add(len) else {
            break;
        };
        let Some(payload) = raw.get(start..end) else {
            break;
        };
        out.push(payload.to_vec());
        cursor = end;
    }
    out
}
