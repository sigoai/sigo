//! Safe `Terminal` wrapper, dirty-row `RenderState`, scrollback, search, and Kitty graphics.

pub use sigo_terminal_input::cells::{DecodedCell, PackedRow, RowSpan};
pub use sigo_terminal_input::modes::{InputModes, TerminalModes};
pub use sigo_terminal_input::search::SearchMatch;
use sigo_vt_sys::ffi;
use sigo_vt_sys::{RawCapture, RawHistory, RawTerminal};

use crate::VtError;
use crate::input::{KeyModes, MouseModes};

/// Packed layout constants matching `sigo_vt.zig` and `sigo-terminal-renderer::packed`.
pub const CELL_WORDS: usize = ffi::CELL_WORDS;
pub const EXTRA_WORDS: usize = ffi::EXTRA_WORDS;
pub const PLACEMENT_WORDS: usize = ffi::PLACEMENT_WORDS;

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
    /// Placed by Unicode placeholder cells: the pixel fields stretch with the painted cell.
    pub cell_scaled: bool,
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
            cell_scaled: words[13] != 0,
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

    /// Input-relevant modes corresponding to this snapshot.
    pub fn input_modes(&self) -> InputModes {
        InputModes {
            modes: self.modes,
            alt_screen: self.screen.is_alternate(),
            kitty_flags: self.kitty_keyboard_flags,
        }
    }

    /// One visible row, packed.
    pub fn row(&self, row: u16) -> Option<PackedRow<'a>> {
        PackedRow::at(self.cells, self.extras, self.cols, row)
    }

    /// Packed cell slice for one visible row (`cols * 4` words).
    pub fn row_cells(&self, row: u16) -> Option<&'a [u32]> {
        self.row(row).map(|row| row.cells())
    }

    /// Packed extra slice for one visible row (`256` words).
    pub fn row_extras(&self, row: u16) -> Option<&'a [u32]> {
        self.row(row).map(|row| row.extras())
    }

    /// Whether `row` soft-wrapped into the next row.
    pub fn row_wrapped(&self, row: u16) -> bool {
        self.row(row).is_some_and(|row| row.wrapped())
    }

    /// Plain text of `row` with trailing empty cells trimmed and multi-codepoint graphemes expanded.
    pub fn row_text(&self, row: u16) -> String {
        self.row(row).map(|row| row.text()).unwrap_or_default()
    }

    /// Column-indexed decoded cells of `row` (preserving wide-cell heads, tails, and graphemes).
    pub fn row_cells_decoded(&self, row: u16) -> Vec<DecodedCell> {
        self.row(row).map(|row| row.decoded()).unwrap_or_default()
    }

    /// OSC 8 hyperlink spans recorded on `row`.
    pub fn row_hyperlinks(&self, row: u16) -> Vec<RowSpan> {
        self.row(row)
            .map(|row| row.hyperlinks())
            .unwrap_or_default()
    }

    /// OSC 7 output directory spans recorded on `row`.
    pub fn row_output_cwds(&self, row: u16) -> Vec<RowSpan> {
        self.row(row)
            .map(|row| row.output_cwds())
            .unwrap_or_default()
    }

    /// Output working directory attached to `(col, row)`, if any.
    pub fn output_cwd_at(&self, col: u16, row: u16) -> Option<String> {
        self.row(row).and_then(|row| row.output_cwd_at(col))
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

    /// One row of this chunk, packed.
    pub fn row(&self, row: u16) -> Option<PackedRow<'a>> {
        PackedRow::at(self.cells, self.extras, self.cols, row)
    }

    /// Plain text of row `row` within this history chunk.
    pub fn row_text(&self, row: u16) -> String {
        self.row(row).map(|row| row.text()).unwrap_or_default()
    }

    /// Column-indexed decoded cells of `row` within this history chunk.
    pub fn row_cells_decoded(&self, row: u16) -> Vec<DecodedCell> {
        self.row(row).map(|row| row.decoded()).unwrap_or_default()
    }

    /// Whether `row` soft-wrapped into the next row.
    pub fn row_wrapped(&self, row: u16) -> bool {
        self.row(row).is_some_and(|row| row.wrapped())
    }

    /// OSC 8 hyperlink spans recorded on history `row`.
    pub fn row_hyperlinks(&self, row: u16) -> Vec<RowSpan> {
        self.row(row)
            .map(|row| row.hyperlinks())
            .unwrap_or_default()
    }

    /// OSC 7 output directory spans recorded on history `row`.
    pub fn row_output_cwds(&self, row: u16) -> Vec<RowSpan> {
        self.row(row)
            .map(|row| row.output_cwds())
            .unwrap_or_default()
    }

    /// Output working directory attached to `(col, row)` in this history chunk, if any.
    pub fn output_cwd_at(&self, col: u16, row: u16) -> Option<String> {
        self.row(row).and_then(|row| row.output_cwd_at(col))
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
