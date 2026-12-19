//! Terminal mouse reporting controller wrapping `sigo-vt::MouseEncoder` (SIGO-1068, NT-06).
//!
//! Respects Shift bypass so holding Shift always keeps local text selection and scrollback active
//! even while a TUI enables xterm/SGR/URXVT/pixel mouse tracking.

use sigo_vt::{
    KeyMods, MouseAction, MouseButton, MouseEncoder, MouseInput, MouseModes, MouseTracking, VtError,
};

/// Result of routing a native pointer event through the mouse reporting controller.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MouseRouteOutcome {
    /// Mouse tracking is active and Shift was not held: send these encoded bytes to the PTY.
    ReportToPty(Vec<u8>),
    /// Event belongs to local selection/scroll/link handling (mouse tracking disabled or Shift held).
    HandleLocally,
    /// Mouse tracking consumed the event with zero bytes emitted (e.g. deduplicated motion).
    ConsumedSilent,
}

/// Stateful per-pane mouse encoder tracking pressed button and cell motion deduplication.
pub struct MouseController {
    encoder: MouseEncoder,
    pressed_button: Option<MouseButton>,
}

impl MouseController {
    /// Initializes a new native `MouseEncoder`.
    pub fn new() -> Result<Self, VtError> {
        Ok(Self {
            encoder: MouseEncoder::new()?,
            pressed_button: None,
        })
    }

    /// Resets button and motion deduplication state (e.g. on focus loss or mode reset).
    pub fn reset(&mut self) {
        self.pressed_button = None;
        self.encoder.reset();
    }

    /// Returns whether mouse reporting should intercept pointer events given active `modes` and
    /// whether `Shift` is currently held (`Shift` always bypasses mouse reporting per NT-06).
    #[must_use]
    pub fn should_report(modes: &MouseModes, mods: KeyMods) -> bool {
        modes.tracking != MouseTracking::None && !mods.contains(KeyMods::SHIFT)
    }

    /// Routes one pointer event against the terminal's live [`MouseModes`].
    pub fn handle_event(&mut self, input: &MouseInput, modes: &MouseModes) -> MouseRouteOutcome {
        if !Self::should_report(modes, input.mods) {
            if input.action == MouseAction::Release {
                self.pressed_button = None;
            }
            return MouseRouteOutcome::HandleLocally;
        }

        let effective_button = match input.action {
            MouseAction::Press => {
                if !matches!(
                    input.button,
                    Some(MouseButton::WheelUp | MouseButton::WheelDown)
                ) {
                    self.pressed_button = input.button;
                }
                input.button
            }
            MouseAction::Release => {
                let btn = input.button.or(self.pressed_button);
                self.pressed_button = None;
                btn
            }
            MouseAction::Motion => input.button.or(self.pressed_button),
        };

        let routed = MouseInput {
            button: effective_button,
            ..*input
        };
        let bytes = self.encoder.encode(&routed, modes);
        if bytes.is_empty() {
            MouseRouteOutcome::ConsumedSilent
        } else {
            MouseRouteOutcome::ReportToPty(bytes)
        }
    }
}

#[cfg(test)]
mod tests {
    use sigo_vt::MouseFormat;

    use super::*;

    #[test]
    fn shift_bypasses_mouse_reporting_and_button_drag_reports_sgr() {
        let mut ctrl = MouseController::new().expect("mouse ctrl init");
        let modes = MouseModes {
            tracking: MouseTracking::Button,
            format: MouseFormat::Sgr,
            cols: 80,
            rows: 24,
        };

        // Shift+click bypasses reporting for local selection.
        let shift_click = MouseInput {
            action: MouseAction::Press,
            button: Some(MouseButton::Left),
            mods: KeyMods::SHIFT,
            x: 10.0,
            y: 20.0,
            cell_width: 8.0,
            cell_height: 16.0,
            track_last_cell: true,
        };
        assert_eq!(
            ctrl.handle_event(&shift_click, &modes),
            MouseRouteOutcome::HandleLocally
        );

        // Regular press -> drag -> release emits SGR sequences with deduplication.
        let press = MouseInput {
            mods: KeyMods::NONE,
            ..shift_click
        };
        assert_eq!(
            ctrl.handle_event(&press, &modes),
            MouseRouteOutcome::ReportToPty(b"\x1b[<0;2;2M".to_vec())
        );

        let drag_next = MouseInput {
            action: MouseAction::Motion,
            button: None, // Uses remembered pressed_button.
            x: 26.0,
            y: 20.0,
            ..press
        };
        assert_eq!(
            ctrl.handle_event(&drag_next, &modes),
            MouseRouteOutcome::ReportToPty(b"\x1b[<32;4;2M".to_vec())
        );

        let release = MouseInput {
            action: MouseAction::Release,
            button: None,
            ..drag_next
        };
        assert_eq!(
            ctrl.handle_event(&release, &modes),
            MouseRouteOutcome::ReportToPty(b"\x1b[<0;4;2m".to_vec())
        );
    }
}
