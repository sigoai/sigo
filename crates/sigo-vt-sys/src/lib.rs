//! Raw FFI and minimal safe handle quarantine for native `libghostty-vt` (ADR-0079, ADR-0087).
//!
//! All `unsafe` interaction with `libghostty-vt` is quarantined inside this crate so `sigo-vt`
//! and all higher-layer crates stay under the workspace `unsafe_code = "deny"` lint.

#![expect(
    unsafe_code,
    reason = "unsafe quarantine for raw libghostty-vt FFI (ADR-0079, ADR-0087 section 3)"
)]

use std::ffi::{CStr, c_char, c_void};
use std::ptr::{self, NonNull};

/// Raw C ABI declarations, constants, and `#[repr(C)]` types matching the pinned Ghostty commit
/// and `tooling/ghostty/patches/macos-sigo-vt.patch`.
pub mod ffi {
    use std::ffi::{c_char, c_void};

    pub type SigoTerm = c_void;
    pub type GhosttyTerminal = *mut c_void;
    pub type GhosttyKeyEncoder = *mut c_void;
    pub type GhosttyKeyEvent = *mut c_void;
    pub type GhosttyMouseEncoder = *mut c_void;
    pub type GhosttyMouseEvent = *mut c_void;

    pub const GHOSTTY_SUCCESS: i32 = 0;

    pub const CELL_WORDS: usize = 4;
    pub const EXTRA_WORDS: usize = 256;
    pub const INFO_LEN: usize = 32;
    pub const PLACEMENT_WORDS: usize = 16;
    pub const MAX_PLACEMENTS: usize = 64;
    pub const IMAGE_INFO_LEN: usize = 5;
    pub const TRACKED_MODES_LEN: usize = 22;

    /// DEC private modes packed into `info[INFO_MODES]` in bit order.
    pub const TRACKED_MODES: [u16; TRACKED_MODES_LEN] = [
        1, 66, 2004, 9, 1000, 1002, 1003, 1005, 1006, 1015, 1004, 25, 1016, 2026, 7, 6, 12, 45, 67,
        1035, 1036, 1007,
    ];

    pub const INFO_COLS: usize = 0;
    pub const INFO_ROWS: usize = 1;
    pub const INFO_DIRTY_ROWS: usize = 2;
    pub const INFO_FULL: usize = 3;
    pub const INFO_CURSOR_X: usize = 4;
    pub const INFO_CURSOR_Y: usize = 5;
    pub const INFO_CURSOR_FLAGS: usize = 6;
    pub const INFO_CURSOR_STYLE: usize = 7;
    pub const INFO_MODES: usize = 8;
    pub const INFO_KITTY: usize = 9;
    pub const INFO_ALT_SCREEN: usize = 10;
    pub const INFO_SCROLLBACK: usize = 11;
    pub const INFO_HISTORY_COLS: usize = 13;
    pub const INFO_KEY_FLAGS: usize = 14;
    pub const INFO_PLACEMENTS: usize = 15;
    pub const INFO_SCROLLBACK_TRIMMED: usize = 16;

    pub const KEY_FLAG_MODIFY_OTHER_KEYS_2: u32 = 1;

    pub const TERMINAL_DATA_SCROLLBAR: i32 = 9;

    pub const SCROLL_VIEWPORT_TOP: i32 = 0;
    pub const SCROLL_VIEWPORT_BOTTOM: i32 = 1;
    pub const SCROLL_VIEWPORT_DELTA: i32 = 2;
    pub const SCROLL_VIEWPORT_ROW: i32 = 3;

    pub const KEY_OPT_CURSOR_KEY_APPLICATION: i32 = 0;
    pub const KEY_OPT_KEYPAD_KEY_APPLICATION: i32 = 1;
    pub const KEY_OPT_IGNORE_KEYPAD_WITH_NUMLOCK: i32 = 2;
    pub const KEY_OPT_ALT_ESC_PREFIX: i32 = 3;
    pub const KEY_OPT_MODIFY_OTHER_KEYS_2: i32 = 4;
    pub const KEY_OPT_KITTY_FLAGS: i32 = 5;
    pub const KEY_OPT_MACOS_OPTION_AS_ALT: i32 = 6;
    pub const KEY_OPT_BACKARROW: i32 = 7;

    pub const OPTION_AS_ALT_FALSE: i32 = 0;
    pub const OPTION_AS_ALT_TRUE: i32 = 1;
    pub const OPTION_AS_ALT_LEFT: i32 = 2;
    pub const OPTION_AS_ALT_RIGHT: i32 = 3;

    pub const MODS_SHIFT: u16 = 1 << 0;
    pub const MODS_CTRL: u16 = 1 << 1;
    pub const MODS_ALT: u16 = 1 << 2;
    pub const MODS_SUPER: u16 = 1 << 3;
    pub const MODS_CAPS_LOCK: u16 = 1 << 4;
    pub const MODS_NUM_LOCK: u16 = 1 << 5;

    pub const KEY_ACTION_RELEASE: i32 = 0;
    pub const KEY_ACTION_PRESS: i32 = 1;
    pub const KEY_ACTION_REPEAT: i32 = 2;

    pub const MOUSE_OPT_EVENT: i32 = 0;
    pub const MOUSE_OPT_FORMAT: i32 = 1;
    pub const MOUSE_OPT_SIZE: i32 = 2;
    pub const MOUSE_OPT_ANY_BUTTON_PRESSED: i32 = 3;
    pub const MOUSE_OPT_TRACK_LAST_CELL: i32 = 4;

    pub const MOUSE_TRACKING_NONE: i32 = 0;
    pub const MOUSE_TRACKING_X10: i32 = 1;
    pub const MOUSE_TRACKING_NORMAL: i32 = 2;
    pub const MOUSE_TRACKING_BUTTON: i32 = 3;
    pub const MOUSE_TRACKING_ANY: i32 = 4;

    pub const MOUSE_FORMAT_X10: i32 = 0;
    pub const MOUSE_FORMAT_UTF8: i32 = 1;
    pub const MOUSE_FORMAT_SGR: i32 = 2;
    pub const MOUSE_FORMAT_URXVT: i32 = 3;
    pub const MOUSE_FORMAT_SGR_PIXELS: i32 = 4;

    pub const MOUSE_ACTION_PRESS: i32 = 0;
    pub const MOUSE_ACTION_RELEASE: i32 = 1;
    pub const MOUSE_ACTION_MOTION: i32 = 2;

    pub const MOUSE_BUTTON_UNKNOWN: i32 = 0;
    pub const MOUSE_BUTTON_LEFT: i32 = 1;
    pub const MOUSE_BUTTON_RIGHT: i32 = 2;
    pub const MOUSE_BUTTON_MIDDLE: i32 = 3;
    pub const MOUSE_BUTTON_FOUR: i32 = 4;
    pub const MOUSE_BUTTON_FIVE: i32 = 5;
    pub const MOUSE_BUTTON_SIX: i32 = 6;
    pub const MOUSE_BUTTON_SEVEN: i32 = 7;
    pub const MOUSE_BUTTON_EIGHT: i32 = 8;
    pub const MOUSE_BUTTON_NINE: i32 = 9;
    pub const MOUSE_BUTTON_TEN: i32 = 10;
    pub const MOUSE_BUTTON_ELEVEN: i32 = 11;

    /// Adapter ABI metadata returned by `sigo_vt_abi_info`.
    #[repr(C)]
    #[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
    pub struct SigoVtAbiInfo {
        pub struct_size: u32,
        pub cell_words: u32,
        pub extra_words: u32,
        pub info_len: u32,
        pub placement_words: u32,
        pub max_placements: u32,
        pub image_info_len: u32,
        pub tracked_modes_len: u32,
        pub scrollbar_size: u32,
        pub scrollbar_align: u32,
        pub scroll_viewport_size: u32,
        pub scroll_viewport_align: u32,
        pub mouse_encoder_size_size: u32,
        pub mouse_encoder_size_align: u32,
        pub mouse_position_size: u32,
        pub mouse_position_align: u32,
    }

    /// Mirrors `GhosttyTerminalScrollViewportValue` in `include/ghostty/vt/terminal.h`.
    #[repr(C)]
    #[derive(Clone, Copy)]
    pub union GhosttyTerminalScrollViewportValue {
        pub delta: isize,
        pub row: usize,
        pub delta_prompt: isize,
        pub _padding: [u64; 2],
    }

    /// Mirrors `GhosttyTerminalScrollViewport` in `include/ghostty/vt/terminal.h`.
    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct GhosttyTerminalScrollViewport {
        pub tag: i32,
        pub value: GhosttyTerminalScrollViewportValue,
    }

    /// Mirrors `GhosttyTerminalScrollbar` in `include/ghostty/vt/terminal.h`.
    #[repr(C)]
    #[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
    pub struct GhosttyTerminalScrollbar {
        pub total: u64,
        pub offset: u64,
        pub len: u64,
    }

    /// Mirrors `GhosttyMouseEncoderSize` in `include/ghostty/vt/mouse/encoder.h`.
    #[repr(C)]
    #[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
    pub struct GhosttyMouseEncoderSize {
        pub size: usize,
        pub screen_width: u32,
        pub screen_height: u32,
        pub cell_width: u32,
        pub cell_height: u32,
        pub padding_top: u32,
        pub padding_bottom: u32,
        pub padding_right: u32,
        pub padding_left: u32,
    }

    /// Mirrors `GhosttyMousePosition` in `include/ghostty/vt/mouse/event.h`.
    #[repr(C)]
    #[derive(Clone, Copy, Debug, Default, PartialEq)]
    pub struct GhosttyMousePosition {
        pub x: f32,
        pub y: f32,
    }

    unsafe extern "C" {
        pub fn sigo_vt_abi_info(out: *mut SigoVtAbiInfo);
        pub fn sigo_vt_new(
            cols: u16,
            rows: u16,
            scrollback: u32,
            scrollback_bytes: u32,
            track_output_cwd: bool,
        ) -> *mut SigoTerm;
        pub fn sigo_vt_free(t: *mut SigoTerm);
        pub fn sigo_vt_set_scrollback(t: *mut SigoTerm, lines: u32, max_bytes: u32);
        pub fn sigo_vt_raw(t: *mut SigoTerm) -> GhosttyTerminal;
        pub fn sigo_vt_write(t: *mut SigoTerm, ptr: *const u8, len: usize);
        pub fn sigo_vt_resize(
            t: *mut SigoTerm,
            cols: u16,
            rows: u16,
            cell_width: u32,
            cell_height: u32,
        ) -> bool;
        pub fn sigo_vt_info(t: *mut SigoTerm) -> *const u32;
        pub fn sigo_vt_events(t: *mut SigoTerm) -> *const u8;
        pub fn sigo_vt_events_len(t: *mut SigoTerm) -> usize;
        pub fn sigo_vt_events_clear(t: *mut SigoTerm);
        pub fn sigo_vt_answers(t: *mut SigoTerm) -> *const u8;
        pub fn sigo_vt_answers_len(t: *mut SigoTerm) -> usize;
        pub fn sigo_vt_answers_clear(t: *mut SigoTerm);
        pub fn sigo_vt_buffer(t: *mut SigoTerm, which: u32, history: bool) -> usize;
        pub fn sigo_vt_capture(t: *mut SigoTerm, force_full: bool) -> i32;
        pub fn sigo_vt_has_history_state(t: *mut SigoTerm) -> bool;
        pub fn sigo_vt_history(t: *mut SigoTerm, start: u32, count: u32) -> i32;
        pub fn sigo_vt_search(
            t: *mut SigoTerm,
            needle: *const u8,
            len: usize,
            case_sensitive: bool,
            out: *mut u32,
            cap: u32,
        ) -> i32;
        pub fn sigo_vt_placements(t: *mut SigoTerm) -> *const u32;
        pub fn sigo_vt_image_info(t: *mut SigoTerm) -> *const u32;
        pub fn sigo_vt_image(t: *mut SigoTerm, id: u32, max_side: u32, max_bytes: u32) -> usize;

        pub fn ghostty_type_json() -> *const c_char;
        pub fn ghostty_terminal_reset(terminal: GhosttyTerminal);
        pub fn ghostty_terminal_get(terminal: GhosttyTerminal, data: i32, out: *mut c_void) -> i32;
        pub fn ghostty_terminal_scroll_viewport(
            terminal: GhosttyTerminal,
            behavior: GhosttyTerminalScrollViewport,
        );

        pub fn ghostty_key_encoder_new(
            allocator: *const c_void,
            out: *mut GhosttyKeyEncoder,
        ) -> i32;
        pub fn ghostty_key_encoder_free(encoder: GhosttyKeyEncoder);
        pub fn ghostty_key_encoder_setopt(
            encoder: GhosttyKeyEncoder,
            option: i32,
            value: *const c_void,
        );
        pub fn ghostty_key_encoder_setopt_from_terminal(
            encoder: GhosttyKeyEncoder,
            terminal: GhosttyTerminal,
        );
        pub fn ghostty_key_encoder_encode(
            encoder: GhosttyKeyEncoder,
            event: GhosttyKeyEvent,
            out: *mut u8,
            out_len: usize,
            written: *mut usize,
        ) -> i32;
        pub fn ghostty_key_event_new(allocator: *const c_void, out: *mut GhosttyKeyEvent) -> i32;
        pub fn ghostty_key_event_free(event: GhosttyKeyEvent);
        pub fn ghostty_key_event_set_action(event: GhosttyKeyEvent, action: i32);
        pub fn ghostty_key_event_set_key(event: GhosttyKeyEvent, key: i32);
        pub fn ghostty_key_event_set_mods(event: GhosttyKeyEvent, mods: u16);
        pub fn ghostty_key_event_set_consumed_mods(event: GhosttyKeyEvent, mods: u16);
        pub fn ghostty_key_event_set_composing(event: GhosttyKeyEvent, composing: bool);
        pub fn ghostty_key_event_set_utf8(event: GhosttyKeyEvent, utf8: *const u8, len: usize);
        pub fn ghostty_key_event_set_unshifted_codepoint(event: GhosttyKeyEvent, codepoint: u32);

        pub fn ghostty_mouse_encoder_new(
            allocator: *const c_void,
            out: *mut GhosttyMouseEncoder,
        ) -> i32;
        pub fn ghostty_mouse_encoder_free(encoder: GhosttyMouseEncoder);
        pub fn ghostty_mouse_encoder_setopt(
            encoder: GhosttyMouseEncoder,
            option: i32,
            value: *const c_void,
        );
        pub fn ghostty_mouse_encoder_setopt_from_terminal(
            encoder: GhosttyMouseEncoder,
            terminal: GhosttyTerminal,
        );
        pub fn ghostty_mouse_encoder_reset(encoder: GhosttyMouseEncoder);
        pub fn ghostty_mouse_encoder_encode(
            encoder: GhosttyMouseEncoder,
            event: GhosttyMouseEvent,
            out: *mut u8,
            out_len: usize,
            written: *mut usize,
        ) -> i32;
        pub fn ghostty_mouse_event_new(
            allocator: *const c_void,
            out: *mut GhosttyMouseEvent,
        ) -> i32;
        pub fn ghostty_mouse_event_free(event: GhosttyMouseEvent);
        pub fn ghostty_mouse_event_set_action(event: GhosttyMouseEvent, action: i32);
        pub fn ghostty_mouse_event_set_button(event: GhosttyMouseEvent, button: i32);
        pub fn ghostty_mouse_event_clear_button(event: GhosttyMouseEvent);
        pub fn ghostty_mouse_event_set_mods(event: GhosttyMouseEvent, mods: u16);
        pub fn ghostty_mouse_event_set_position(
            event: GhosttyMouseEvent,
            position: GhosttyMousePosition,
        );
    }
}

/// Query ABI layout information compiled into the linked `libghostty-vt` archive.
pub fn abi_info() -> ffi::SigoVtAbiInfo {
    let mut info = ffi::SigoVtAbiInfo::default();
    // SAFETY: `info` is a valid aligned out-pointer matching `SigoVtAbiInfo`.
    unsafe { ffi::sigo_vt_abi_info(&raw mut info) };
    info
}

/// Return Ghostty's static NUL-terminated JSON describing C ABI types and struct layouts.
pub fn ghostty_type_json() -> Option<&'static str> {
    // SAFETY: `ghostty_type_json` returns a static NUL-terminated UTF-8 string or null.
    let ptr: *const c_char = unsafe { ffi::ghostty_type_json() };
    if ptr.is_null() {
        return None;
    }
    // SAFETY: non-null pointer returned by `ghostty_type_json` is a valid static C string.
    unsafe { CStr::from_ptr(ptr) }.to_str().ok()
}

/// Borrowed raw capture buffers valid until the next mutating call on [`RawTerminal`].
pub struct RawCapture<'a> {
    pub info: &'a [u32; ffi::INFO_LEN],
    pub dirty: &'a [u8],
    pub cells: &'a [u32],
    pub extras: &'a [u32],
    pub placements: &'a [u32],
}

/// Borrowed raw history buffers valid until the next history or mutating call on [`RawTerminal`].
pub struct RawHistory<'a> {
    pub cols: u16,
    pub rows: u16,
    pub cells: &'a [u32],
    pub extras: &'a [u32],
}

/// Borrowed RGBA image readback valid until the next image or mutating call on [`RawTerminal`].
pub struct RawImage<'a> {
    pub width: u32,
    pub height: u32,
    pub image_width: u32,
    pub image_height: u32,
    pub generation: u32,
    pub rgba: &'a [u8],
}

/// Owned handle to a native `sigo_vt` terminal instance.
pub struct RawTerminal {
    raw: NonNull<ffi::SigoTerm>,
}

// SAFETY: A `RawTerminal` owns its C handle exclusively; all mutation requires `&mut self` and
// `libghostty-vt` stores no thread-local state per terminal.
unsafe impl Send for RawTerminal {}

impl RawTerminal {
    pub fn new(
        cols: u16,
        rows: u16,
        scrollback_lines: u32,
        scrollback_bytes: u32,
        track_output_cwd: bool,
    ) -> Option<Self> {
        // SAFETY: `sigo_vt_new` allocates a new terminal or returns null on OOM.
        let ptr = unsafe {
            ffi::sigo_vt_new(
                cols,
                rows,
                scrollback_lines,
                scrollback_bytes,
                track_output_cwd,
            )
        };
        NonNull::new(ptr).map(|raw| Self { raw })
    }

    pub fn write(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        // SAFETY: `self.raw` is a live owned handle and `bytes` is a valid readable slice.
        unsafe { ffi::sigo_vt_write(self.raw.as_ptr(), bytes.as_ptr(), bytes.len()) };
    }

    pub fn resize(&mut self, cols: u16, rows: u16, cell_width: u32, cell_height: u32) -> bool {
        // SAFETY: `self.raw` is a live owned handle.
        unsafe { ffi::sigo_vt_resize(self.raw.as_ptr(), cols, rows, cell_width, cell_height) }
    }

    pub fn reset(&mut self) {
        // SAFETY: `self.raw` is a live owned handle.
        let inner = unsafe { ffi::sigo_vt_raw(self.raw.as_ptr()) };
        if !inner.is_null() {
            // SAFETY: `inner` is the non-null terminal owned by the live `self.raw`.
            unsafe { ffi::ghostty_terminal_reset(inner) };
        }
    }

    pub fn set_scrollback(&mut self, lines: u32, max_bytes: u32) {
        // SAFETY: `self.raw` is a live owned handle.
        unsafe { ffi::sigo_vt_set_scrollback(self.raw.as_ptr(), lines, max_bytes) };
    }

    pub fn scrollbar(&self) -> ffi::GhosttyTerminalScrollbar {
        let mut out = ffi::GhosttyTerminalScrollbar::default();
        // SAFETY: `self.raw` is a live owned handle.
        let inner = unsafe { ffi::sigo_vt_raw(self.raw.as_ptr()) };
        // SAFETY: `inner` belongs to the live `self.raw`; `out` matches `GhosttyTerminalScrollbar`
        // verified by ABI tests.
        let _ = unsafe {
            ffi::ghostty_terminal_get(
                inner,
                ffi::TERMINAL_DATA_SCROLLBAR,
                (&raw mut out).cast::<c_void>(),
            )
        };
        out
    }

    pub fn scroll_viewport(&mut self, behavior: ffi::GhosttyTerminalScrollViewport) {
        // SAFETY: `self.raw` is a live owned handle.
        let inner = unsafe { ffi::sigo_vt_raw(self.raw.as_ptr()) };
        // SAFETY: `inner` belongs to the live `self.raw` and `behavior` is a valid tagged union.
        unsafe { ffi::ghostty_terminal_scroll_viewport(inner, behavior) };
    }

    pub fn capture(&mut self, force_full: bool) -> Option<RawCapture<'_>> {
        // The `&mut self` borrow keeps `self.raw` live and exclusive, so every slice below aliases an
        // internal buffer that stays valid and unmodified until the next `&mut self` call.
        // SAFETY: `self.raw` is a live owned handle.
        if unsafe { ffi::sigo_vt_capture(self.raw.as_ptr(), force_full) } < 0 {
            return None;
        }
        // SAFETY: `self.raw` is a live owned handle.
        let info_ptr = unsafe { ffi::sigo_vt_info(self.raw.as_ptr()) };
        // SAFETY: `sigo_vt_info` returns a pointer to `INFO_LEN` u32 words (ABI test), valid for
        // the borrow of `self`.
        let info: &[u32; ffi::INFO_LEN] = unsafe { &*info_ptr.cast::<[u32; ffi::INFO_LEN]>() };
        let cols = info[ffi::INFO_COLS] as usize;
        let rows = info[ffi::INFO_ROWS] as usize;
        let placements_count = (info[ffi::INFO_PLACEMENTS] as usize).min(ffi::MAX_PLACEMENTS);

        // SAFETY: `self.raw` is a live owned handle.
        let cells_ptr = unsafe { ffi::sigo_vt_buffer(self.raw.as_ptr(), 0, false) } as *const u32;
        // SAFETY: `self.raw` is a live owned handle.
        let extras_ptr = unsafe { ffi::sigo_vt_buffer(self.raw.as_ptr(), 1, false) } as *const u32;
        // SAFETY: `self.raw` is a live owned handle.
        let dirty_ptr = unsafe { ffi::sigo_vt_buffer(self.raw.as_ptr(), 2, false) } as *const u8;
        // SAFETY: `self.raw` is a live owned handle.
        let placements_ptr = unsafe { ffi::sigo_vt_placements(self.raw.as_ptr()) };

        let cells_len = rows.saturating_mul(cols).saturating_mul(ffi::CELL_WORDS);
        let extras_len = rows.saturating_mul(ffi::EXTRA_WORDS);
        let placements_len = placements_count.saturating_mul(ffi::PLACEMENT_WORDS);

        let cells = if cells_len == 0 {
            &[]
        } else {
            // SAFETY: the cell buffer holds `rows * cols * CELL_WORDS` words after a capture.
            unsafe { std::slice::from_raw_parts(cells_ptr, cells_len) }
        };
        let extras = if extras_len == 0 {
            &[]
        } else {
            // SAFETY: the extras buffer holds `rows * EXTRA_WORDS` words after a capture.
            unsafe { std::slice::from_raw_parts(extras_ptr, extras_len) }
        };
        let dirty = if rows == 0 {
            &[]
        } else {
            // SAFETY: the dirty buffer holds one byte per row after a capture.
            unsafe { std::slice::from_raw_parts(dirty_ptr, rows) }
        };
        let placements = if placements_len == 0 {
            &[]
        } else {
            // SAFETY: the placement buffer holds `MAX_PLACEMENTS * PLACEMENT_WORDS` words and
            // `placements_count` is clamped to `MAX_PLACEMENTS`.
            unsafe { std::slice::from_raw_parts(placements_ptr, placements_len) }
        };

        Some(RawCapture {
            info,
            dirty,
            cells,
            extras,
            placements,
        })
    }

    pub fn has_history_state(&self) -> bool {
        // SAFETY: `self.raw` is a live handle.
        unsafe { ffi::sigo_vt_has_history_state(self.raw.as_ptr()) }
    }

    pub fn read_history(&mut self, start: u32, count: u32) -> Option<RawHistory<'_>> {
        // The `&mut self` borrow keeps `self.raw` live and exclusive; returned slices stay valid
        // until the next mutating call on `self`.
        // SAFETY: `self.raw` is a live owned handle.
        let got = unsafe { ffi::sigo_vt_history(self.raw.as_ptr(), start, count) };
        if got < 0 {
            return None;
        }
        let rows = u16::try_from(got).ok()?;
        // SAFETY: `self.raw` is a live owned handle.
        let info_ptr = unsafe { ffi::sigo_vt_info(self.raw.as_ptr()) };
        // SAFETY: `sigo_vt_info` returns a pointer to `INFO_LEN` u32 words (ABI test).
        let info = unsafe { std::slice::from_raw_parts(info_ptr, ffi::INFO_LEN) };
        let cols = info
            .get(ffi::INFO_HISTORY_COLS)
            .and_then(|&cols| u16::try_from(cols).ok())
            .unwrap_or(0);
        let row_count = usize::from(rows);
        let col_count = usize::from(cols);
        let cells_len = row_count
            .saturating_mul(col_count)
            .saturating_mul(ffi::CELL_WORDS);
        let extras_len = row_count.saturating_mul(ffi::EXTRA_WORDS);
        let cells = if cells_len == 0 {
            &[]
        } else {
            // SAFETY: `self.raw` is a live owned handle.
            let ptr = unsafe { ffi::sigo_vt_buffer(self.raw.as_ptr(), 0, true) } as *const u32;
            // SAFETY: the history cell buffer holds `rows * cols * CELL_WORDS` words.
            unsafe { std::slice::from_raw_parts(ptr, cells_len) }
        };
        let extras = if extras_len == 0 {
            &[]
        } else {
            // SAFETY: `self.raw` is a live owned handle.
            let ptr = unsafe { ffi::sigo_vt_buffer(self.raw.as_ptr(), 1, true) } as *const u32;
            // SAFETY: the history extras buffer holds `rows * EXTRA_WORDS` words.
            unsafe { std::slice::from_raw_parts(ptr, extras_len) }
        };
        Some(RawHistory {
            cols,
            rows,
            cells,
            extras,
        })
    }

    /// Search for `needle` and return `(total_matches, packed_quads)` where each quad is
    /// `[start_row, start_col, end_row, end_col]` in screen coordinates.
    pub fn search(
        &mut self,
        needle: &[u8],
        case_sensitive: bool,
        max_matches: u32,
    ) -> Option<(usize, Vec<u32>)> {
        let mut out = vec![0u32; usize::try_from(max_matches).unwrap_or(0).saturating_mul(4)];
        let needle_ptr = if needle.is_empty() {
            NonNull::<u8>::dangling().as_ptr()
        } else {
            needle.as_ptr()
        };
        let out_ptr = if out.is_empty() {
            NonNull::<u32>::dangling().as_ptr()
        } else {
            out.as_mut_ptr()
        };
        // SAFETY: `self.raw` is live; `needle_ptr` is valid for `needle.len()` bytes (or unused
        // when len == 0), and `out_ptr` has capacity for `max_matches * 4` u32s.
        let total = unsafe {
            ffi::sigo_vt_search(
                self.raw.as_ptr(),
                needle_ptr,
                needle.len(),
                case_sensitive,
                out_ptr,
                max_matches,
            )
        };
        if total < 0 {
            return None;
        }
        let total_usize = usize::try_from(total).ok()?;
        let written = total_usize.min(usize::try_from(max_matches).unwrap_or(0));
        out.truncate(written.saturating_mul(4));
        Some((total_usize, out))
    }

    pub fn image(&mut self, id: u32, max_side: u32, max_bytes: u32) -> Option<RawImage<'_>> {
        // The `&mut self` borrow keeps `self.raw` live and exclusive; the pixel pointer and metadata
        // remain valid until the next call on `self`.
        // SAFETY: `self.raw` is a live owned handle.
        let ptr =
            unsafe { ffi::sigo_vt_image(self.raw.as_ptr(), id, max_side, max_bytes) } as *const u8;
        if ptr.is_null() {
            return None;
        }
        // SAFETY: `self.raw` is a live owned handle.
        let meta_ptr = unsafe { ffi::sigo_vt_image_info(self.raw.as_ptr()) };
        // SAFETY: `sigo_vt_image_info` returns `IMAGE_INFO_LEN` u32 words (ABI test).
        let meta = unsafe { std::slice::from_raw_parts(meta_ptr, ffi::IMAGE_INFO_LEN) };
        let &[width, height, image_width, image_height, generation] = meta else {
            return None;
        };
        let len = usize::try_from(width)
            .ok()?
            .checked_mul(usize::try_from(height).ok()?)?
            .checked_mul(4)?;
        // SAFETY: a non-null image pointer holds `width * height` RGBA pixels.
        let rgba = unsafe { std::slice::from_raw_parts(ptr, len) };
        Some(RawImage {
            width,
            height,
            image_width,
            image_height,
            generation,
            rgba,
        })
    }

    pub fn take_raw_events(&mut self) -> Vec<u8> {
        // SAFETY: `self.raw` is a live owned handle.
        let len = unsafe { ffi::sigo_vt_events_len(self.raw.as_ptr()) };
        if len == 0 {
            return Vec::new();
        }
        // SAFETY: `self.raw` is a live owned handle.
        let ptr = unsafe { ffi::sigo_vt_events(self.raw.as_ptr()) };
        // SAFETY: the event buffer holds `len` bytes; it is copied out before clearing.
        let bytes = unsafe { std::slice::from_raw_parts(ptr, len) }.to_vec();
        // SAFETY: `self.raw` is a live owned handle.
        unsafe { ffi::sigo_vt_events_clear(self.raw.as_ptr()) };
        bytes
    }

    pub fn take_raw_answers(&mut self) -> Vec<u8> {
        // SAFETY: `self.raw` is a live owned handle.
        let len = unsafe { ffi::sigo_vt_answers_len(self.raw.as_ptr()) };
        if len == 0 {
            return Vec::new();
        }
        // SAFETY: `self.raw` is a live owned handle.
        let ptr = unsafe { ffi::sigo_vt_answers(self.raw.as_ptr()) };
        // SAFETY: the answer buffer holds `len` bytes; it is copied out before clearing.
        let bytes = unsafe { std::slice::from_raw_parts(ptr, len) }.to_vec();
        // SAFETY: `self.raw` is a live owned handle.
        unsafe { ffi::sigo_vt_answers_clear(self.raw.as_ptr()) };
        bytes
    }

    pub(crate) fn inner_ghostty_terminal(&self) -> ffi::GhosttyTerminal {
        // SAFETY: `self.raw` is a live handle.
        unsafe { ffi::sigo_vt_raw(self.raw.as_ptr()) }
    }
}

impl Drop for RawTerminal {
    fn drop(&mut self) {
        // SAFETY: `self.raw` was created by `sigo_vt_new` and is freed exactly once here.
        unsafe { ffi::sigo_vt_free(self.raw.as_ptr()) };
    }
}

/// Owned handle to a Ghostty key encoder and reusable key event.
pub struct RawKeyEncoder {
    encoder: ffi::GhosttyKeyEncoder,
    event: ffi::GhosttyKeyEvent,
}

// SAFETY: Exclusive ownership of opaque Ghostty C handles; no thread-local state.
unsafe impl Send for RawKeyEncoder {}

/// One key encoder option and its value, mirroring `GhosttyKeyEncoderOption`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RawKeyOption {
    CursorKeyApplication(bool),
    KeypadKeyApplication(bool),
    IgnoreKeypadWithNumlock(bool),
    AltEscPrefix(bool),
    ModifyOtherKeys2(bool),
    KittyFlags(u8),
    MacosOptionAsAlt(i32),
    Backarrow(bool),
}

/// Low-level key event fields passed to `ghostty_key_encoder_encode`.
#[derive(Clone, Copy, Debug)]
pub struct RawKeyEvent<'a> {
    pub action: i32,
    pub key: i32,
    pub mods: u16,
    pub consumed_mods: u16,
    pub composing: bool,
    pub text: &'a str,
    pub unshifted_codepoint: u32,
}

impl RawKeyEncoder {
    pub fn new() -> Option<Self> {
        let mut encoder = ptr::null_mut();
        let mut event = ptr::null_mut();
        // SAFETY: The out-pointer is valid; a null allocator selects Ghostty's default allocator.
        if unsafe { ffi::ghostty_key_encoder_new(ptr::null(), &raw mut encoder) }
            != ffi::GHOSTTY_SUCCESS
        {
            return None;
        }
        // SAFETY: The out-pointer is valid; a null allocator selects Ghostty's default allocator.
        if unsafe { ffi::ghostty_key_event_new(ptr::null(), &raw mut event) }
            != ffi::GHOSTTY_SUCCESS
        {
            // SAFETY: `encoder` was allocated above and is freed once here.
            unsafe { ffi::ghostty_key_encoder_free(encoder) };
            return None;
        }
        Some(Self { encoder, event })
    }

    pub fn set_options(&mut self, options: &[RawKeyOption]) {
        for &option in options {
            self.set_option(option);
        }
    }

    pub fn set_option(&mut self, option: RawKeyOption) {
        let (opt, flag) = match option {
            RawKeyOption::CursorKeyApplication(value) => {
                (ffi::KEY_OPT_CURSOR_KEY_APPLICATION, value)
            }
            RawKeyOption::KeypadKeyApplication(value) => {
                (ffi::KEY_OPT_KEYPAD_KEY_APPLICATION, value)
            }
            RawKeyOption::IgnoreKeypadWithNumlock(value) => {
                (ffi::KEY_OPT_IGNORE_KEYPAD_WITH_NUMLOCK, value)
            }
            RawKeyOption::AltEscPrefix(value) => (ffi::KEY_OPT_ALT_ESC_PREFIX, value),
            RawKeyOption::ModifyOtherKeys2(value) => (ffi::KEY_OPT_MODIFY_OTHER_KEYS_2, value),
            RawKeyOption::Backarrow(value) => (ffi::KEY_OPT_BACKARROW, value),
            RawKeyOption::KittyFlags(kitty) => {
                // SAFETY: `kitty` is `u8` (`GhosttyKittyKeyFlags`).
                unsafe {
                    ffi::ghostty_key_encoder_setopt(
                        self.encoder,
                        ffi::KEY_OPT_KITTY_FLAGS,
                        (&raw const kitty).cast(),
                    );
                }
                return;
            }
            RawKeyOption::MacosOptionAsAlt(opt_alt) => {
                // SAFETY: `opt_alt` is `i32` (`GhosttyOptionAsAlt`).
                unsafe {
                    ffi::ghostty_key_encoder_setopt(
                        self.encoder,
                        ffi::KEY_OPT_MACOS_OPTION_AS_ALT,
                        (&raw const opt_alt).cast(),
                    );
                }
                return;
            }
        };
        let byte = u8::from(flag);
        // SAFETY: Boolean key encoder options read a single byte (`bool`).
        unsafe { ffi::ghostty_key_encoder_setopt(self.encoder, opt, (&raw const byte).cast()) };
    }

    pub fn set_options_from_terminal(&mut self, terminal: &RawTerminal, macos_option_as_alt: i32) {
        let inner = terminal.inner_ghostty_terminal();
        // SAFETY: Both `self.encoder` and `inner` are valid handles.
        unsafe { ffi::ghostty_key_encoder_setopt_from_terminal(self.encoder, inner) };
        // SAFETY: `self.encoder` is live; `macos_option_as_alt` is `i32` (`GhosttyOptionAsAlt`).
        unsafe {
            ffi::ghostty_key_encoder_setopt(
                self.encoder,
                ffi::KEY_OPT_MACOS_OPTION_AS_ALT,
                (&raw const macos_option_as_alt).cast(),
            );
        }
    }

    pub fn encode(&mut self, input: &RawKeyEvent<'_>) -> Vec<u8> {
        let mut stack_buf = [0u8; 256];
        let mut written = 0usize;
        // `self.encoder` and `self.event` are live handles owned by `self` for every call below;
        // `input.text` outlives the encode call and the UTF-8 pointer is cleared before returning.
        // SAFETY: `self.event` is a live handle.
        unsafe { ffi::ghostty_key_event_set_action(self.event, input.action) };
        // SAFETY: `self.event` is a live handle.
        unsafe { ffi::ghostty_key_event_set_key(self.event, input.key) };
        // SAFETY: `self.event` is a live handle.
        unsafe { ffi::ghostty_key_event_set_mods(self.event, input.mods) };
        // SAFETY: `self.event` is a live handle.
        unsafe { ffi::ghostty_key_event_set_consumed_mods(self.event, input.consumed_mods) };
        // SAFETY: `self.event` is a live handle.
        unsafe { ffi::ghostty_key_event_set_composing(self.event, input.composing) };
        if input.text.is_empty() {
            // SAFETY: `self.event` is live; a null pointer with length 0 clears the text.
            unsafe { ffi::ghostty_key_event_set_utf8(self.event, ptr::null(), 0) };
        } else {
            // SAFETY: `self.event` is live; `input.text` stays valid until the pointer is cleared
            // at the end of this function.
            unsafe {
                ffi::ghostty_key_event_set_utf8(self.event, input.text.as_ptr(), input.text.len());
            };
        }
        // SAFETY: `self.event` is a live handle.
        unsafe {
            ffi::ghostty_key_event_set_unshifted_codepoint(self.event, input.unshifted_codepoint);
        };

        // SAFETY: Both handles are live; `stack_buf` has capacity `stack_buf.len()` and `written` is
        // a valid out-pointer.
        let res = unsafe {
            ffi::ghostty_key_encoder_encode(
                self.encoder,
                self.event,
                stack_buf.as_mut_ptr(),
                stack_buf.len(),
                &raw mut written,
            )
        };
        let out = if res == ffi::GHOSTTY_SUCCESS {
            stack_buf.get(..written).unwrap_or_default().to_vec()
        } else if written > stack_buf.len() {
            let mut dynamic = vec![0u8; written];
            let mut dynamic_written = 0usize;
            // SAFETY: Both handles are live; `dynamic` has capacity `dynamic.len()` and
            // `dynamic_written` is a valid out-pointer.
            let retry = unsafe {
                ffi::ghostty_key_encoder_encode(
                    self.encoder,
                    self.event,
                    dynamic.as_mut_ptr(),
                    dynamic.len(),
                    &raw mut dynamic_written,
                )
            };
            if retry == ffi::GHOSTTY_SUCCESS {
                dynamic.truncate(dynamic_written);
                dynamic
            } else {
                Vec::new()
            }
        } else {
            Vec::new()
        };
        // SAFETY: `self.event` is live; clearing drops the pointer into `input.text`.
        unsafe { ffi::ghostty_key_event_set_utf8(self.event, ptr::null(), 0) };
        out
    }
}

impl Drop for RawKeyEncoder {
    fn drop(&mut self) {
        // SAFETY: `self.event` was allocated by `ghostty_key_event_new` and is freed once here.
        unsafe { ffi::ghostty_key_event_free(self.event) };
        // SAFETY: `self.encoder` was allocated by `ghostty_key_encoder_new` and is freed once here.
        unsafe { ffi::ghostty_key_encoder_free(self.encoder) };
    }
}

/// Owned handle to a Ghostty mouse encoder and reusable mouse event.
pub struct RawMouseEncoder {
    encoder: ffi::GhosttyMouseEncoder,
    event: ffi::GhosttyMouseEvent,
}

// SAFETY: Exclusive ownership of opaque Ghostty C handles; no thread-local state.
unsafe impl Send for RawMouseEncoder {}

/// Low-level options mirroring `GhosttyMouseEncoderOption`.
#[derive(Clone, Copy, Debug)]
pub struct RawMouseOptions {
    pub tracking: i32,
    pub format: i32,
    pub size: ffi::GhosttyMouseEncoderSize,
    pub any_button_pressed: bool,
    pub track_last_cell: bool,
}

/// Low-level mouse event fields passed to `ghostty_mouse_encoder_encode`.
#[derive(Clone, Copy, Debug)]
pub struct RawMouseEvent {
    pub action: i32,
    pub button: Option<i32>,
    pub mods: u16,
    pub position: ffi::GhosttyMousePosition,
}

impl RawMouseEncoder {
    pub fn new() -> Option<Self> {
        let mut encoder = ptr::null_mut();
        let mut event = ptr::null_mut();
        // SAFETY: The out-pointer is valid; a null allocator selects Ghostty's default allocator.
        if unsafe { ffi::ghostty_mouse_encoder_new(ptr::null(), &raw mut encoder) }
            != ffi::GHOSTTY_SUCCESS
        {
            return None;
        }
        // SAFETY: The out-pointer is valid; a null allocator selects Ghostty's default allocator.
        if unsafe { ffi::ghostty_mouse_event_new(ptr::null(), &raw mut event) }
            != ffi::GHOSTTY_SUCCESS
        {
            // SAFETY: `encoder` was allocated above and is freed once here.
            unsafe { ffi::ghostty_mouse_encoder_free(encoder) };
            return None;
        }
        Some(Self { encoder, event })
    }

    pub fn reset(&mut self) {
        // SAFETY: `self.encoder` is a live handle.
        unsafe { ffi::ghostty_mouse_encoder_reset(self.encoder) };
    }

    pub fn set_options(&mut self, options: &RawMouseOptions) {
        let tracking = options.tracking;
        let format = options.format;
        let mut size = options.size;
        size.size = size_of::<ffi::GhosttyMouseEncoderSize>();
        let any_button = u8::from(options.any_button_pressed);
        let track_last = u8::from(options.track_last_cell);
        // SAFETY: `self.encoder` is live; `tracking` is `i32` (`GhosttyMouseTracking`), as `mouse/encoder.h` documents.
        unsafe {
            ffi::ghostty_mouse_encoder_setopt(
                self.encoder,
                ffi::MOUSE_OPT_EVENT,
                (&raw const tracking).cast(),
            );
        }
        // SAFETY: `self.encoder` is live; `format` is `i32` (`GhosttyMouseFormat`), as `mouse/encoder.h` documents.
        unsafe {
            ffi::ghostty_mouse_encoder_setopt(
                self.encoder,
                ffi::MOUSE_OPT_FORMAT,
                (&raw const format).cast(),
            );
        }
        // SAFETY: `self.encoder` is live; `size` is a `GhosttyMouseEncoderSize` with its `size` field set, as `mouse/encoder.h` documents.
        unsafe {
            ffi::ghostty_mouse_encoder_setopt(
                self.encoder,
                ffi::MOUSE_OPT_SIZE,
                (&raw const size).cast(),
            );
        }
        // SAFETY: `self.encoder` is live; `any_button` is a one-byte `bool`, as `mouse/encoder.h` documents.
        unsafe {
            ffi::ghostty_mouse_encoder_setopt(
                self.encoder,
                ffi::MOUSE_OPT_ANY_BUTTON_PRESSED,
                (&raw const any_button).cast(),
            );
        }
        // SAFETY: `self.encoder` is live; `track_last` is a one-byte `bool`, as `mouse/encoder.h` documents.
        unsafe {
            ffi::ghostty_mouse_encoder_setopt(
                self.encoder,
                ffi::MOUSE_OPT_TRACK_LAST_CELL,
                (&raw const track_last).cast(),
            );
        }
    }

    pub fn set_options_from_terminal(&mut self, terminal: &RawTerminal) {
        let inner = terminal.inner_ghostty_terminal();
        // SAFETY: Both handles are live.
        unsafe { ffi::ghostty_mouse_encoder_setopt_from_terminal(self.encoder, inner) };
    }

    pub fn encode(&mut self, input: &RawMouseEvent) -> Vec<u8> {
        let mut out = [0u8; 128];
        let mut written = 0usize;
        // SAFETY: `self.event` is a live handle.
        unsafe { ffi::ghostty_mouse_event_set_action(self.event, input.action) };
        match input.button {
            // SAFETY: `self.event` is a live handle.
            Some(button) => unsafe { ffi::ghostty_mouse_event_set_button(self.event, button) },
            // SAFETY: `self.event` is a live handle.
            None => unsafe { ffi::ghostty_mouse_event_clear_button(self.event) },
        }
        // SAFETY: `self.event` is a live handle.
        unsafe { ffi::ghostty_mouse_event_set_mods(self.event, input.mods) };
        // SAFETY: `self.event` is a live handle.
        unsafe { ffi::ghostty_mouse_event_set_position(self.event, input.position) };
        // SAFETY: Both handles are live; `out` has capacity `out.len()` and `written` is a valid
        // out-pointer.
        let result = unsafe {
            ffi::ghostty_mouse_encoder_encode(
                self.encoder,
                self.event,
                out.as_mut_ptr(),
                out.len(),
                &raw mut written,
            )
        };
        if result != ffi::GHOSTTY_SUCCESS {
            return Vec::new();
        }
        out.get(..written).unwrap_or_default().to_vec()
    }
}

impl Drop for RawMouseEncoder {
    fn drop(&mut self) {
        // SAFETY: `self.event` was allocated by `ghostty_mouse_event_new` and is freed once here.
        unsafe { ffi::ghostty_mouse_event_free(self.event) };
        // SAFETY: `self.encoder` was allocated by `ghostty_mouse_encoder_new` and is freed once here.
        unsafe { ffi::ghostty_mouse_encoder_free(self.encoder) };
    }
}

#[cfg(test)]
mod tests {
    use std::mem::{align_of, offset_of, size_of};

    use super::*;

    #[test]
    fn adapter_abi_constants_and_struct_layouts_match_compiled_libghostty() {
        let info = abi_info();
        assert_eq!(info.struct_size as usize, size_of::<ffi::SigoVtAbiInfo>());
        assert_eq!(info.cell_words as usize, ffi::CELL_WORDS);
        assert_eq!(info.extra_words as usize, ffi::EXTRA_WORDS);
        assert_eq!(info.info_len as usize, ffi::INFO_LEN);
        assert_eq!(info.placement_words as usize, ffi::PLACEMENT_WORDS);
        assert_eq!(info.max_placements as usize, ffi::MAX_PLACEMENTS);
        assert_eq!(info.image_info_len as usize, ffi::IMAGE_INFO_LEN);
        assert_eq!(info.tracked_modes_len as usize, ffi::TRACKED_MODES_LEN);

        assert_eq!(
            info.scrollbar_size as usize,
            size_of::<ffi::GhosttyTerminalScrollbar>()
        );
        assert_eq!(
            info.scrollbar_align as usize,
            align_of::<ffi::GhosttyTerminalScrollbar>()
        );
        assert_eq!(
            info.scroll_viewport_size as usize,
            size_of::<ffi::GhosttyTerminalScrollViewport>()
        );
        assert_eq!(
            info.scroll_viewport_align as usize,
            align_of::<ffi::GhosttyTerminalScrollViewport>()
        );
        assert_eq!(
            info.mouse_encoder_size_size as usize,
            size_of::<ffi::GhosttyMouseEncoderSize>()
        );
        assert_eq!(
            info.mouse_encoder_size_align as usize,
            align_of::<ffi::GhosttyMouseEncoderSize>()
        );
        assert_eq!(
            info.mouse_position_size as usize,
            size_of::<ffi::GhosttyMousePosition>()
        );
        assert_eq!(
            info.mouse_position_align as usize,
            align_of::<ffi::GhosttyMousePosition>()
        );
    }

    #[test]
    fn ghostty_type_json_matches_handwritten_c_struct_layouts() {
        let raw_json = ghostty_type_json().expect("ghostty_type_json must return valid UTF-8");
        let parsed: serde_json::Value =
            serde_json::from_str(raw_json).expect("ghostty_type_json must be valid JSON");
        assert_eq!(parsed["schema"].as_u64(), Some(1));
        assert_eq!(
            parsed["abi"]["pointer_size"].as_u64(),
            Some(size_of::<*const c_void>() as u64)
        );
        assert_eq!(
            parsed["abi"]["usize_size"].as_u64(),
            Some(size_of::<usize>() as u64)
        );
        let types = &parsed["types"];

        let check_struct = |name: &str, expected_size: usize, expected_align: usize| {
            let entry = &types[name];
            assert!(
                entry.is_object(),
                "expected {name} in ghostty_type_json.types (sample: {:?})",
                types
                    .as_object()
                    .map(|m| m.keys().take(10).collect::<Vec<_>>())
            );
            assert_eq!(
                entry["size"].as_u64(),
                Some(expected_size as u64),
                "{name} size mismatch"
            );
            assert_eq!(
                entry["align"].as_u64(),
                Some(expected_align as u64),
                "{name} align mismatch"
            );
            entry
        };

        let scrollbar = check_struct(
            "GhosttyTerminalScrollbar",
            size_of::<ffi::GhosttyTerminalScrollbar>(),
            align_of::<ffi::GhosttyTerminalScrollbar>(),
        );
        assert_eq!(
            scrollbar["fields"]["total"]["offset"].as_u64(),
            Some(offset_of!(ffi::GhosttyTerminalScrollbar, total) as u64)
        );
        assert_eq!(
            scrollbar["fields"]["offset"]["offset"].as_u64(),
            Some(offset_of!(ffi::GhosttyTerminalScrollbar, offset) as u64)
        );
        assert_eq!(
            scrollbar["fields"]["len"]["offset"].as_u64(),
            Some(offset_of!(ffi::GhosttyTerminalScrollbar, len) as u64)
        );

        let viewport = check_struct(
            "GhosttyTerminalScrollViewport",
            size_of::<ffi::GhosttyTerminalScrollViewport>(),
            align_of::<ffi::GhosttyTerminalScrollViewport>(),
        );
        assert_eq!(
            viewport["fields"]["tag"]["offset"].as_u64(),
            Some(offset_of!(ffi::GhosttyTerminalScrollViewport, tag) as u64)
        );
        assert_eq!(
            viewport["fields"]["value"]["offset"].as_u64(),
            Some(offset_of!(ffi::GhosttyTerminalScrollViewport, value) as u64)
        );

        let mouse_size = check_struct(
            "GhosttyMouseEncoderSize",
            size_of::<ffi::GhosttyMouseEncoderSize>(),
            align_of::<ffi::GhosttyMouseEncoderSize>(),
        );
        assert_eq!(
            mouse_size["fields"]["size"]["offset"].as_u64(),
            Some(offset_of!(ffi::GhosttyMouseEncoderSize, size) as u64)
        );
        assert_eq!(
            mouse_size["fields"]["screen_width"]["offset"].as_u64(),
            Some(offset_of!(ffi::GhosttyMouseEncoderSize, screen_width) as u64)
        );
        assert_eq!(
            mouse_size["fields"]["cell_width"]["offset"].as_u64(),
            Some(offset_of!(ffi::GhosttyMouseEncoderSize, cell_width) as u64)
        );
        assert_eq!(
            mouse_size["fields"]["padding_left"]["offset"].as_u64(),
            Some(offset_of!(ffi::GhosttyMouseEncoderSize, padding_left) as u64)
        );

        let mouse_pos = check_struct(
            "GhosttyMousePosition",
            size_of::<ffi::GhosttyMousePosition>(),
            align_of::<ffi::GhosttyMousePosition>(),
        );
        assert_eq!(
            mouse_pos["fields"]["x"]["offset"].as_u64(),
            Some(offset_of!(ffi::GhosttyMousePosition, x) as u64)
        );
        assert_eq!(
            mouse_pos["fields"]["y"]["offset"].as_u64(),
            Some(offset_of!(ffi::GhosttyMousePosition, y) as u64)
        );
    }

    #[test]
    fn all_declared_ffi_symbols_link_and_resolve() {
        let symbols: [*const (); 45] = [
            ffi::sigo_vt_abi_info as *const (),
            ffi::sigo_vt_new as *const (),
            ffi::sigo_vt_free as *const (),
            ffi::sigo_vt_set_scrollback as *const (),
            ffi::sigo_vt_raw as *const (),
            ffi::sigo_vt_write as *const (),
            ffi::sigo_vt_resize as *const (),
            ffi::sigo_vt_info as *const (),
            ffi::sigo_vt_events as *const (),
            ffi::sigo_vt_events_len as *const (),
            ffi::sigo_vt_events_clear as *const (),
            ffi::sigo_vt_answers as *const (),
            ffi::sigo_vt_answers_len as *const (),
            ffi::sigo_vt_answers_clear as *const (),
            ffi::sigo_vt_buffer as *const (),
            ffi::sigo_vt_capture as *const (),
            ffi::sigo_vt_has_history_state as *const (),
            ffi::sigo_vt_history as *const (),
            ffi::sigo_vt_search as *const (),
            ffi::sigo_vt_placements as *const (),
            ffi::sigo_vt_image_info as *const (),
            ffi::sigo_vt_image as *const (),
            ffi::ghostty_type_json as *const (),
            ffi::ghostty_terminal_reset as *const (),
            ffi::ghostty_terminal_get as *const (),
            ffi::ghostty_terminal_scroll_viewport as *const (),
            ffi::ghostty_key_encoder_new as *const (),
            ffi::ghostty_key_encoder_free as *const (),
            ffi::ghostty_key_encoder_setopt as *const (),
            ffi::ghostty_key_encoder_setopt_from_terminal as *const (),
            ffi::ghostty_key_encoder_encode as *const (),
            ffi::ghostty_key_event_new as *const (),
            ffi::ghostty_key_event_free as *const (),
            ffi::ghostty_key_event_set_action as *const (),
            ffi::ghostty_key_event_set_key as *const (),
            ffi::ghostty_key_event_set_mods as *const (),
            ffi::ghostty_key_event_set_consumed_mods as *const (),
            ffi::ghostty_key_event_set_composing as *const (),
            ffi::ghostty_key_event_set_utf8 as *const (),
            ffi::ghostty_key_event_set_unshifted_codepoint as *const (),
            ffi::ghostty_mouse_encoder_new as *const (),
            ffi::ghostty_mouse_encoder_free as *const (),
            ffi::ghostty_mouse_encoder_setopt as *const (),
            ffi::ghostty_mouse_encoder_encode as *const (),
            ffi::ghostty_mouse_event_set_position as *const (),
        ];
        assert!(symbols.iter().all(|ptr| !ptr.is_null()));
    }
}
