//! Canonical native `libghostty-vt` key and mouse input encoders (ADR-0087 §4).

use sigo_vt_sys::ffi;
use sigo_vt_sys::{
    RawKeyEncoder, RawKeyEvent, RawKeyOption, RawMouseEncoder, RawMouseEvent, RawMouseOptions,
};

use crate::VtError;
use crate::terminal::{Terminal, TerminalModes};

/// Key event action mirroring `GhosttyKeyAction`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub enum KeyAction {
    Release = ffi::KEY_ACTION_RELEASE,
    Press = ffi::KEY_ACTION_PRESS,
    Repeat = ffi::KEY_ACTION_REPEAT,
}

/// macOS Option-as-Alt mode mirroring `GhosttyOptionAsAlt`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(i32)]
pub enum OptionAsAlt {
    False = ffi::OPTION_AS_ALT_FALSE,
    #[default]
    True = ffi::OPTION_AS_ALT_TRUE,
    Left = ffi::OPTION_AS_ALT_LEFT,
    Right = ffi::OPTION_AS_ALT_RIGHT,
}

/// Modifier bitmask matching `GhosttyMods`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct KeyMods(u16);

impl KeyMods {
    pub const NONE: Self = Self(0);
    pub const SHIFT: Self = Self(ffi::MODS_SHIFT);
    pub const CTRL: Self = Self(ffi::MODS_CTRL);
    pub const ALT: Self = Self(ffi::MODS_ALT);
    pub const SUPER: Self = Self(ffi::MODS_SUPER);
    pub const CAPS_LOCK: Self = Self(ffi::MODS_CAPS_LOCK);
    pub const NUM_LOCK: Self = Self(ffi::MODS_NUM_LOCK);

    pub const fn from_bits(bits: u16) -> Self {
        Self(bits & 0x3f)
    }

    pub const fn bits(self) -> u16 {
        self.0
    }

    pub const fn union(self, other: Self) -> Self {
        Self((self.0 | other.0) & 0x3f)
    }

    pub const fn contains(self, other: Self) -> bool {
        (self.0 & other.0) == other.0
    }
}

/// Terminal modes that control key sequence encoding.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KeyModes {
    /// DEC private modes; the encoder reads DECCKM, DECNKM, DECBKM, 1035 and 1036.
    pub dec: TerminalModes,
    pub kitty_flags: u8,
    pub modify_other_keys_2: bool,
}

impl Default for KeyModes {
    /// Ghostty defaults: DEC 1035 and DEC 1036 are on, every other key mode is off.
    fn default() -> Self {
        Self {
            dec: TerminalModes::IGNORE_KEYPAD_WITH_NUMLOCK.union(TerminalModes::ALT_ESC_PREFIX),
            kitty_flags: 0,
            modify_other_keys_2: false,
        }
    }
}

/// One normalized keyboard input event for [`KeyEncoder`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KeyInput<'a> {
    pub action: KeyAction,
    /// Ghostty `GhosttyKey` enum value (`0` = unidentified).
    pub key: i32,
    pub mods: KeyMods,
    pub consumed_mods: KeyMods,
    pub composing: bool,
    pub text: &'a str,
    pub unshifted_codepoint: u32,
}

/// Safe native `libghostty-vt` key encoder (legacy, modifyOtherKeys 2, Kitty keyboard protocol).
pub struct KeyEncoder {
    raw: RawKeyEncoder,
}

impl KeyEncoder {
    pub fn new() -> Result<Self, VtError> {
        let raw = RawKeyEncoder::new().ok_or(VtError::KeyEncoderInitFailed)?;
        Ok(Self { raw })
    }

    /// Encode a key event using explicit [`KeyModes`] and [`OptionAsAlt::True`].
    pub fn encode(&mut self, input: &KeyInput<'_>, modes: &KeyModes) -> Vec<u8> {
        self.encode_with_option_as_alt(input, modes, OptionAsAlt::True)
    }

    /// Encode a key event using explicit [`KeyModes`] and an explicit macOS [`OptionAsAlt`] policy.
    pub fn encode_with_option_as_alt(
        &mut self,
        input: &KeyInput<'_>,
        modes: &KeyModes,
        option_as_alt: OptionAsAlt,
    ) -> Vec<u8> {
        let dec = modes.dec;
        self.raw.set_options(&[
            RawKeyOption::CursorKeyApplication(dec.cursor_keys()),
            RawKeyOption::KeypadKeyApplication(dec.keypad()),
            RawKeyOption::IgnoreKeypadWithNumlock(dec.ignore_keypad_with_numlock()),
            RawKeyOption::AltEscPrefix(dec.alt_esc_prefix()),
            RawKeyOption::ModifyOtherKeys2(modes.modify_other_keys_2),
            RawKeyOption::KittyFlags(modes.kitty_flags),
            RawKeyOption::MacosOptionAsAlt(option_as_alt as i32),
            RawKeyOption::Backarrow(dec.backarrow()),
        ]);
        self.raw.encode(&RawKeyEvent {
            action: input.action as i32,
            key: input.key,
            mods: input.mods.bits(),
            consumed_mods: input.consumed_mods.bits(),
            composing: input.composing,
            text: input.text,
            unshifted_codepoint: input.unshifted_codepoint,
        })
    }

    /// Encode a key event reading active modes directly from `terminal`.
    pub fn encode_for_terminal(
        &mut self,
        input: &KeyInput<'_>,
        terminal: &Terminal,
        option_as_alt: OptionAsAlt,
    ) -> Vec<u8> {
        self.raw
            .set_options_from_terminal(terminal.raw(), option_as_alt as i32);
        self.raw.encode(&RawKeyEvent {
            action: input.action as i32,
            key: input.key,
            mods: input.mods.bits(),
            consumed_mods: input.consumed_mods.bits(),
            composing: input.composing,
            text: input.text,
            unshifted_codepoint: input.unshifted_codepoint,
        })
    }
}

/// Mouse tracking mode mirroring `GhosttyMouseTrackingMode`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(i32)]
pub enum MouseTracking {
    #[default]
    None = ffi::MOUSE_TRACKING_NONE,
    X10 = ffi::MOUSE_TRACKING_X10,
    Normal = ffi::MOUSE_TRACKING_NORMAL,
    Button = ffi::MOUSE_TRACKING_BUTTON,
    Any = ffi::MOUSE_TRACKING_ANY,
}

/// Mouse coordinate encoding format mirroring `GhosttyMouseFormat`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(i32)]
pub enum MouseFormat {
    #[default]
    X10 = ffi::MOUSE_FORMAT_X10,
    Utf8 = ffi::MOUSE_FORMAT_UTF8,
    Sgr = ffi::MOUSE_FORMAT_SGR,
    Urxvt = ffi::MOUSE_FORMAT_URXVT,
    SgrPixels = ffi::MOUSE_FORMAT_SGR_PIXELS,
}

/// Mouse action mirroring `GhosttyMouseAction`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub enum MouseAction {
    Press = ffi::MOUSE_ACTION_PRESS,
    Release = ffi::MOUSE_ACTION_RELEASE,
    Motion = ffi::MOUSE_ACTION_MOTION,
}

/// Mouse button mirroring `GhosttyMouseButton`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub enum MouseButton {
    Left = ffi::MOUSE_BUTTON_LEFT,
    Right = ffi::MOUSE_BUTTON_RIGHT,
    Middle = ffi::MOUSE_BUTTON_MIDDLE,
    WheelUp = ffi::MOUSE_BUTTON_FOUR,
    WheelDown = ffi::MOUSE_BUTTON_FIVE,
    Six = ffi::MOUSE_BUTTON_SIX,
    Seven = ffi::MOUSE_BUTTON_SEVEN,
    Eight = ffi::MOUSE_BUTTON_EIGHT,
    Nine = ffi::MOUSE_BUTTON_NINE,
    Ten = ffi::MOUSE_BUTTON_TEN,
    Eleven = ffi::MOUSE_BUTTON_ELEVEN,
}

/// Terminal mouse reporting configuration.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MouseModes {
    pub tracking: MouseTracking,
    pub format: MouseFormat,
    pub cols: u16,
    pub rows: u16,
}

/// One pointer event in surface pixels for [`MouseEncoder`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MouseInput {
    pub action: MouseAction,
    pub button: Option<MouseButton>,
    pub mods: KeyMods,
    pub x: f32,
    pub y: f32,
    pub cell_width: f32,
    pub cell_height: f32,
    pub track_last_cell: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct CachedMouseOptions {
    tracking: MouseTracking,
    format: MouseFormat,
    screen_width: u32,
    screen_height: u32,
    cell_width: u32,
    cell_height: u32,
    any_button_pressed: bool,
    track_last_cell: bool,
}

/// Safe native `libghostty-vt` mouse encoder.
pub struct MouseEncoder {
    raw: RawMouseEncoder,
    last_options: Option<CachedMouseOptions>,
}

impl MouseEncoder {
    pub fn new() -> Result<Self, VtError> {
        let raw = RawMouseEncoder::new().ok_or(VtError::MouseEncoderInitFailed)?;
        Ok(Self {
            raw,
            last_options: None,
        })
    }

    /// Clear motion deduplication state (last tracked cell).
    pub fn reset(&mut self) {
        self.raw.reset();
        self.last_options = None;
    }

    /// Encode a mouse event into a terminal escape sequence.
    pub fn encode(&mut self, input: &MouseInput, modes: &MouseModes) -> Vec<u8> {
        if modes.tracking == MouseTracking::None {
            return Vec::new();
        }
        let cell_w = round_cell(input.cell_width);
        let cell_h = round_cell(input.cell_height);
        let cols = u32::from(modes.cols.max(1));
        let rows = u32::from(modes.rows.max(1));
        let screen_width = cell_w.saturating_mul(cols);
        let screen_height = cell_h.saturating_mul(rows);
        let any_button_pressed = input.button.is_some() && input.action != MouseAction::Release;
        let opts_key = CachedMouseOptions {
            tracking: modes.tracking,
            format: modes.format,
            screen_width,
            screen_height,
            cell_width: cell_w,
            cell_height: cell_h,
            any_button_pressed,
            track_last_cell: input.track_last_cell,
        };
        if self.last_options != Some(opts_key) {
            self.raw.set_options(&RawMouseOptions {
                tracking: modes.tracking as i32,
                format: modes.format as i32,
                size: ffi::GhosttyMouseEncoderSize {
                    size: 0,
                    screen_width,
                    screen_height,
                    cell_width: cell_w,
                    cell_height: cell_h,
                    padding_top: 0,
                    padding_bottom: 0,
                    padding_right: 0,
                    padding_left: 0,
                },
                any_button_pressed,
                track_last_cell: input.track_last_cell,
            });
            self.last_options = Some(opts_key);
        }
        self.raw.encode(&RawMouseEvent {
            action: input.action as i32,
            button: input.button.map(|b| b as i32),
            mods: input.mods.bits() & 0x0f,
            position: ffi::GhosttyMousePosition {
                x: scale_coord(input.x, input.cell_width, cell_w),
                y: scale_coord(input.y, input.cell_height, cell_h),
            },
        })
    }
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "size is finite and at least 1, and float-to-int `as` saturates before the clamp"
)]
fn round_cell(size: f32) -> u32 {
    if size.is_finite() && size >= 1.0 {
        (size.round() as u32).clamp(1, u32::from(u16::MAX))
    } else {
        1
    }
}

fn scale_coord(position: f32, cell: f32, rounded: u32) -> f32 {
    if !position.is_finite() || !cell.is_finite() || cell <= 0.0 {
        return 0.0;
    }
    #[expect(
        clippy::cast_precision_loss,
        reason = "rounded comes from round_cell, which caps it at u16::MAX, where f32 is exact"
    )]
    let rounded = rounded as f32;
    (position / cell) * rounded
}
