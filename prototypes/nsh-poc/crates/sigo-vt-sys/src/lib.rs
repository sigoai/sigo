//! PROTOTYPE (SIGO-1041): raw FFI to native libghostty-vt built from the ghostty commit pinned for
//! herdr-core, plus Sigo's `sigo_vt.zig` adapter (`packages/terminal-vt/zig/sigo_vt.zig`).
#![allow(non_camel_case_types)]
use std::ffi::c_void;

pub type SigoTerm = c_void;
pub type GhosttyKeyEncoder = *mut c_void;
pub type GhosttyKeyEvent = *mut c_void;
pub type GhosttyTerminal = *mut c_void;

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
pub const INFO_KEY_FLAGS: usize = 14;
pub const CELL_WORDS: usize = 4;
pub const EXTRA_WORDS: usize = 256;

pub const OPT_CURSOR_KEY_APPLICATION: i32 = 0;
pub const OPT_KEYPAD_KEY_APPLICATION: i32 = 1;
pub const OPT_IGNORE_KEYPAD_WITH_NUMLOCK: i32 = 2;
pub const OPT_ALT_ESC_PREFIX: i32 = 3;
pub const OPT_MODIFY_OTHER_KEYS_2: i32 = 4;
pub const OPT_KITTY_FLAGS: i32 = 5;
pub const OPT_MACOS_OPTION_AS_ALT: i32 = 6;
pub const OPT_BACKARROW: i32 = 7;

pub const MODS_SHIFT: u16 = 1;
pub const MODS_CTRL: u16 = 2;
pub const MODS_ALT: u16 = 4;
pub const MODS_SUPER: u16 = 8;

pub const ACTION_RELEASE: i32 = 0;
pub const ACTION_PRESS: i32 = 1;
pub const ACTION_REPEAT: i32 = 2;

unsafe extern "C" {
    pub fn sigo_vt_new(cols: u16, rows: u16, scrollback: u32, scrollback_bytes: u32, track_output_cwd: bool) -> *mut SigoTerm;
    pub fn sigo_vt_free(t: *mut SigoTerm);
    pub fn sigo_vt_raw(t: *mut SigoTerm) -> GhosttyTerminal;
    pub fn sigo_vt_write(t: *mut SigoTerm, ptr: *const u8, len: usize);
    pub fn sigo_vt_resize(t: *mut SigoTerm, cols: u16, rows: u16, cell_w: u32, cell_h: u32) -> bool;
    pub fn sigo_vt_info(t: *mut SigoTerm) -> *const u32;
    pub fn sigo_vt_buffer(t: *mut SigoTerm, which: u32, history: bool) -> usize;
    pub fn sigo_vt_capture(t: *mut SigoTerm, force_full: bool) -> i32;
    pub fn sigo_vt_answers(t: *mut SigoTerm) -> *const u8;
    pub fn sigo_vt_answers_len(t: *mut SigoTerm) -> usize;
    pub fn sigo_vt_answers_clear(t: *mut SigoTerm);

    pub fn ghostty_key_encoder_new(allocator: *const c_void, out: *mut GhosttyKeyEncoder) -> i32;
    pub fn ghostty_key_encoder_free(encoder: GhosttyKeyEncoder);
    pub fn ghostty_key_encoder_setopt(encoder: GhosttyKeyEncoder, option: i32, value: *const c_void);
    pub fn ghostty_key_encoder_encode(encoder: GhosttyKeyEncoder, event: GhosttyKeyEvent, out: *mut u8, out_len: usize, written: *mut usize) -> i32;
    pub fn ghostty_key_event_new(allocator: *const c_void, out: *mut GhosttyKeyEvent) -> i32;
    pub fn ghostty_key_event_free(event: GhosttyKeyEvent);
    pub fn ghostty_key_event_set_action(event: GhosttyKeyEvent, action: i32);
    pub fn ghostty_key_event_set_key(event: GhosttyKeyEvent, key: i32);
    pub fn ghostty_key_event_set_mods(event: GhosttyKeyEvent, mods: u16);
    pub fn ghostty_key_event_set_consumed_mods(event: GhosttyKeyEvent, mods: u16);
    pub fn ghostty_key_event_set_composing(event: GhosttyKeyEvent, composing: bool);
    pub fn ghostty_key_event_set_utf8(event: GhosttyKeyEvent, utf8: *const u8, len: usize);
    pub fn ghostty_key_event_set_unshifted_codepoint(event: GhosttyKeyEvent, codepoint: u32);
}
