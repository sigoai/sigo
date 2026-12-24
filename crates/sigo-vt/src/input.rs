//! Canonical native `libghostty-vt` key and mouse input encoders (ADR-0087 §4).

pub use sigo_terminal_input::KeyMods;
pub use sigo_terminal_input::mouse::{
    MouseAction, MouseButton, MouseFormat, MouseInput, MouseModes, MouseTracking,
};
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

// The shared rules name modifiers without knowing Ghostty; the bits must stay the same.
const _: () = assert!(
    KeyMods::SHIFT.bits() == ffi::MODS_SHIFT
        && KeyMods::CTRL.bits() == ffi::MODS_CTRL
        && KeyMods::ALT.bits() == ffi::MODS_ALT
        && KeyMods::SUPER.bits() == ffi::MODS_SUPER
        && KeyMods::CAPS_LOCK.bits() == ffi::MODS_CAPS_LOCK
        && KeyMods::NUM_LOCK.bits() == ffi::MODS_NUM_LOCK
);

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

/// The shared crate cannot see the header, so its values are checked here.
const _: () = {
    assert!(MouseTracking::None as i32 == ffi::MOUSE_TRACKING_NONE);
    assert!(MouseTracking::X10 as i32 == ffi::MOUSE_TRACKING_X10);
    assert!(MouseTracking::Normal as i32 == ffi::MOUSE_TRACKING_NORMAL);
    assert!(MouseTracking::Button as i32 == ffi::MOUSE_TRACKING_BUTTON);
    assert!(MouseTracking::Any as i32 == ffi::MOUSE_TRACKING_ANY);
    assert!(MouseFormat::X10 as i32 == ffi::MOUSE_FORMAT_X10);
    assert!(MouseFormat::Utf8 as i32 == ffi::MOUSE_FORMAT_UTF8);
    assert!(MouseFormat::Sgr as i32 == ffi::MOUSE_FORMAT_SGR);
    assert!(MouseFormat::Urxvt as i32 == ffi::MOUSE_FORMAT_URXVT);
    assert!(MouseFormat::SgrPixels as i32 == ffi::MOUSE_FORMAT_SGR_PIXELS);
    assert!(MouseAction::Press as i32 == ffi::MOUSE_ACTION_PRESS);
    assert!(MouseAction::Release as i32 == ffi::MOUSE_ACTION_RELEASE);
    assert!(MouseAction::Motion as i32 == ffi::MOUSE_ACTION_MOTION);
    assert!(MouseButton::Left as i32 == ffi::MOUSE_BUTTON_LEFT);
    assert!(MouseButton::Right as i32 == ffi::MOUSE_BUTTON_RIGHT);
    assert!(MouseButton::Middle as i32 == ffi::MOUSE_BUTTON_MIDDLE);
    assert!(MouseButton::WheelUp as i32 == ffi::MOUSE_BUTTON_FOUR);
    assert!(MouseButton::WheelDown as i32 == ffi::MOUSE_BUTTON_FIVE);
    assert!(MouseButton::Six as i32 == ffi::MOUSE_BUTTON_SIX);
    assert!(MouseButton::Seven as i32 == ffi::MOUSE_BUTTON_SEVEN);
    assert!(MouseButton::Eight as i32 == ffi::MOUSE_BUTTON_EIGHT);
    assert!(MouseButton::Nine as i32 == ffi::MOUSE_BUTTON_NINE);
    assert!(MouseButton::Ten as i32 == ffi::MOUSE_BUTTON_TEN);
    assert!(MouseButton::Eleven as i32 == ffi::MOUSE_BUTTON_ELEVEN);
};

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
