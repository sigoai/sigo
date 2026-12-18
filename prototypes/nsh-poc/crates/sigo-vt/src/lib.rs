//! PROTOTYPE (SIGO-1041): safe wrapper over native libghostty-vt + `sigo_vt.zig`.
//! `Terminal` feeds PTY bytes and captures dirty rows in the renderer's packed format;
//! `KeyEncoder` is libghostty's own encoder (legacy, modifyOtherKeys, kitty keyboard protocol).
pub mod keys;

use std::ffi::c_void;
use std::ptr;

use sigo_vt_sys as sys;

/// Owned libghostty-vt terminal. Not thread-safe by itself; callers guard it with a lock.
pub struct Terminal {
    raw: *mut sys::SigoTerm,
}

// SAFETY: the terminal is only touched through `&mut self` or `&self` under the caller's lock;
// libghostty-vt keeps no thread-local state for a terminal.
unsafe impl Send for Terminal {}

/// One capture of the visible screen.
pub struct Capture<'a> {
    pub cols: u16,
    pub rows: u16,
    pub full: bool,
    pub cursor_x: u16,
    pub cursor_y: u16,
    pub cursor_flags: u32,
    pub cursor_style: u32,
    pub modes: u32,
    pub kitty_flags: u32,
    pub key_flags: u32,
    pub alt_screen: bool,
    /// Indices of packed rows.
    pub dirty_rows: Vec<u16>,
    /// `rows * cols * 4` words, all rows (only dirty ones were refreshed).
    pub cells: &'a [u32],
    /// `rows * 256` words.
    pub extras: &'a [u32],
}

impl Terminal {
    pub fn new(cols: u16, rows: u16, scrollback_lines: u32) -> Option<Self> {
        // SAFETY: plain constructor; returns null on failure.
        let raw = unsafe { sys::sigo_vt_new(cols, rows, scrollback_lines, 64 << 20, true) };
        (!raw.is_null()).then_some(Self { raw })
    }

    pub fn write(&mut self, bytes: &[u8]) {
        // SAFETY: valid terminal and slice.
        unsafe { sys::sigo_vt_write(self.raw, bytes.as_ptr(), bytes.len()) }
    }

    pub fn resize(&mut self, cols: u16, rows: u16, cell_w: u32, cell_h: u32) -> bool {
        // SAFETY: valid terminal.
        unsafe { sys::sigo_vt_resize(self.raw, cols, rows, cell_w, cell_h) }
    }

    /// Bytes the terminal wants to send back to the PTY (kitty graphics answers only).
    pub fn take_answers(&mut self) -> Vec<u8> {
        // SAFETY: buffer pointer/len are valid until the next write or clear.
        unsafe {
            let len = sys::sigo_vt_answers_len(self.raw);
            if len == 0 {
                return Vec::new();
            }
            let out = std::slice::from_raw_parts(sys::sigo_vt_answers(self.raw), len).to_vec();
            sys::sigo_vt_answers_clear(self.raw);
            out
        }
    }

    /// Pack dirty rows (all rows when `force_full`). Returned slices stay valid until the next call.
    pub fn capture(&mut self, force_full: bool) -> Option<Capture<'_>> {
        // SAFETY: valid terminal; buffers are sized by the adapter for `rows` x `cols` after capture.
        unsafe {
            if sys::sigo_vt_capture(self.raw, force_full) < 0 {
                return None;
            }
            let info = std::slice::from_raw_parts(sys::sigo_vt_info(self.raw), 32);
            let cols = info[sys::INFO_COLS] as u16;
            let rows = info[sys::INFO_ROWS] as u16;
            let n = usize::from(rows);
            let dirty = std::slice::from_raw_parts(sys::sigo_vt_buffer(self.raw, 2, false) as *const u8, n);
            let cells = std::slice::from_raw_parts(
                sys::sigo_vt_buffer(self.raw, 0, false) as *const u32,
                n * usize::from(cols) * sys::CELL_WORDS,
            );
            let extras = std::slice::from_raw_parts(sys::sigo_vt_buffer(self.raw, 1, false) as *const u32, n * sys::EXTRA_WORDS);
            Some(Capture {
                cols,
                rows,
                full: info[sys::INFO_FULL] != 0,
                cursor_x: info[sys::INFO_CURSOR_X] as u16,
                cursor_y: info[sys::INFO_CURSOR_Y] as u16,
                cursor_flags: info[sys::INFO_CURSOR_FLAGS],
                cursor_style: info[sys::INFO_CURSOR_STYLE],
                modes: info[sys::INFO_MODES],
                kitty_flags: info[sys::INFO_KITTY],
                key_flags: info[sys::INFO_KEY_FLAGS],
                alt_screen: info[sys::INFO_ALT_SCREEN] != 0,
                dirty_rows: (0..rows).filter(|&y| dirty[usize::from(y)] != 0).collect(),
                cells,
                extras,
            })
        }
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        // SAFETY: owned pointer, freed once.
        unsafe { sys::sigo_vt_free(self.raw) }
    }
}

/// Terminal modes that change key encoding.
#[derive(Clone, Copy, Debug, Default)]
pub struct KeyModes {
    pub cursor_keys: bool,
    pub keypad: bool,
    pub kitty_flags: u8,
    pub modify_other_keys_2: bool,
    /// DEC 1036; Ghostty default on.
    pub alt_esc_prefix: bool,
    pub backarrow: bool,
    pub ignore_keypad_with_numlock: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Release = 0,
    Press = 1,
    Repeat = 2,
}

/// One key event for the encoder. `key` is libghostty's `GhosttyKey` value.
pub struct KeyInput<'a> {
    pub action: Action,
    pub key: i32,
    pub mods: u16,
    pub text: &'a str,
    pub unshifted: u32,
}

pub struct KeyEncoder {
    enc: sys::GhosttyKeyEncoder,
    ev: sys::GhosttyKeyEvent,
}

// SAFETY: owned handles used from one thread at a time.
unsafe impl Send for KeyEncoder {}

impl KeyEncoder {
    pub fn new() -> Option<Self> {
        let mut enc = ptr::null_mut();
        let mut ev = ptr::null_mut();
        // SAFETY: out-pointers are valid; null allocator = default.
        unsafe {
            if sys::ghostty_key_encoder_new(ptr::null(), &mut enc) != 0 {
                return None;
            }
            if sys::ghostty_key_event_new(ptr::null(), &mut ev) != 0 {
                sys::ghostty_key_encoder_free(enc);
                return None;
            }
        }
        Some(Self { enc, ev })
    }

    fn set_u8(&mut self, opt: i32, v: u8) {
        // SAFETY: options read one byte (bool / u8 flags).
        unsafe { sys::ghostty_key_encoder_setopt(self.enc, opt, (&raw const v).cast::<c_void>()) }
    }

    /// Encode exactly as `packages/terminal-vt/src/wasm-input.ts` does (the parity oracle).
    pub fn encode(&mut self, input: &KeyInput<'_>, modes: &KeyModes) -> Vec<u8> {
        self.set_u8(sys::OPT_CURSOR_KEY_APPLICATION, modes.cursor_keys as u8);
        self.set_u8(sys::OPT_KEYPAD_KEY_APPLICATION, modes.keypad as u8);
        self.set_u8(sys::OPT_IGNORE_KEYPAD_WITH_NUMLOCK, modes.ignore_keypad_with_numlock as u8);
        self.set_u8(sys::OPT_ALT_ESC_PREFIX, modes.alt_esc_prefix as u8);
        self.set_u8(sys::OPT_MODIFY_OTHER_KEYS_2, modes.modify_other_keys_2 as u8);
        self.set_u8(sys::OPT_BACKARROW, modes.backarrow as u8);
        self.set_u8(sys::OPT_KITTY_FLAGS, modes.kitty_flags);
        let option_as_alt: i32 = 1;
        let mut out = [0u8; 256];
        let mut written = 0usize;
        // SAFETY: handles valid; text outlives the encode call and is cleared after.
        let result = unsafe {
            sys::ghostty_key_encoder_setopt(self.enc, sys::OPT_MACOS_OPTION_AS_ALT, (&raw const option_as_alt).cast());
            sys::ghostty_key_event_set_action(self.ev, input.action as i32);
            sys::ghostty_key_event_set_key(self.ev, input.key);
            sys::ghostty_key_event_set_mods(self.ev, input.mods & 0x3f);
            sys::ghostty_key_event_set_consumed_mods(self.ev, 0);
            sys::ghostty_key_event_set_composing(self.ev, false);
            sys::ghostty_key_event_set_utf8(self.ev, input.text.as_ptr(), input.text.len());
            sys::ghostty_key_event_set_unshifted_codepoint(self.ev, input.unshifted);
            let r = sys::ghostty_key_encoder_encode(self.enc, self.ev, out.as_mut_ptr(), out.len(), &mut written);
            sys::ghostty_key_event_set_utf8(self.ev, ptr::null(), 0);
            r
        };
        if result != 0 {
            return Vec::new();
        }
        out[..written].to_vec()
    }
}

impl Drop for KeyEncoder {
    fn drop(&mut self) {
        // SAFETY: owned handles freed once.
        unsafe {
            sys::ghostty_key_event_free(self.ev);
            sys::ghostty_key_encoder_free(self.enc);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn feeds_and_captures() {
        let mut t = Terminal::new(20, 4, 100).unwrap();
        t.write("hi 你好\r\n\x1b[31mred\x1b[0m".as_bytes());
        let cap = t.capture(true).unwrap();
        assert_eq!((cap.cols, cap.rows), (20, 4));
        assert_eq!(cap.cells[0], 'h' as u32);
        assert_eq!(cap.cells[3 * 4], '你' as u32);
        assert_eq!(cap.cursor_y, 1);
    }
}
