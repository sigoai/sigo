//! Pointer events for programs that track the mouse. Ghostty's encoder writes the bytes, in both
//! clients; the rules here say which events it gets.

use crate::KeyMods;

/// Mouse tracking mode mirroring `GhosttyMouseTrackingMode`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(i32)]
pub enum MouseTracking {
    #[default]
    None = 0,
    X10 = 1,
    Normal = 2,
    Button = 3,
    Any = 4,
}

/// Mouse coordinate encoding format mirroring `GhosttyMouseFormat`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(i32)]
pub enum MouseFormat {
    #[default]
    X10 = 0,
    Utf8 = 1,
    Sgr = 2,
    Urxvt = 3,
    SgrPixels = 4,
}

/// Mouse action mirroring `GhosttyMouseAction`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub enum MouseAction {
    Press = 0,
    Release = 1,
    Motion = 2,
}

/// Mouse button mirroring `GhosttyMouseButton`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub enum MouseButton {
    Left = 1,
    Right = 2,
    Middle = 3,
    WheelUp = 4,
    WheelDown = 5,
    Six = 6,
    Seven = 7,
    Eight = 8,
    Nine = 9,
    Ten = 10,
    Eleven = 11,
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

/// Decides which pointer events a program that tracks the mouse gets, and remembers the pressed
/// button for the moves and the release that follow.
#[derive(Clone, Copy, Debug, Default)]
pub struct MouseReporting {
    pressed_button: Option<MouseButton>,
}

impl MouseReporting {
    /// Whether the program gets pointer events. Shift always keeps them for local text selection.
    #[must_use]
    pub fn applies(modes: &MouseModes, mods: KeyMods) -> bool {
        modes.tracking != MouseTracking::None && !mods.contains(KeyMods::SHIFT)
    }

    /// Forgets the pressed button (focus loss or mode reset).
    pub fn reset(&mut self) {
        self.pressed_button = None;
    }

    /// The event to encode for the program, or `None` when it belongs to local selection, scrolling
    /// and links.
    pub fn route(&mut self, input: &MouseInput, modes: &MouseModes) -> Option<MouseInput> {
        if !Self::applies(modes, input.mods) {
            if input.action == MouseAction::Release {
                self.pressed_button = None;
            }
            return None;
        }
        let button = match input.action {
            MouseAction::Press => {
                if !matches!(
                    input.button,
                    Some(MouseButton::WheelUp | MouseButton::WheelDown)
                ) {
                    self.pressed_button = input.button;
                }
                input.button
            }
            MouseAction::Release | MouseAction::Motion => input.button.or(self.pressed_button),
        };
        if input.action == MouseAction::Release {
            self.pressed_button = None;
        }
        Some(MouseInput { button, ..*input })
    }
}
