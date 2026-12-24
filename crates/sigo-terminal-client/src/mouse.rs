//! Terminal mouse reporting controller wrapping `sigo-vt::MouseEncoder` (SIGO-1068, NT-06).
//!
//! Respects Shift bypass so holding Shift always keeps local text selection and scrollback active
//! even while a TUI enables xterm/SGR/URXVT/pixel mouse tracking.

use sigo_terminal_input::mouse::MouseReporting;
use sigo_vt::{MouseEncoder, MouseInput, MouseModes, VtError};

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

/// Per-pane mouse encoder behind the shared routing rules.
pub struct MouseController {
    encoder: MouseEncoder,
    reporting: MouseReporting,
}

impl MouseController {
    /// Initializes a new native `MouseEncoder`.
    pub fn new() -> Result<Self, VtError> {
        Ok(Self {
            encoder: MouseEncoder::new()?,
            reporting: MouseReporting::default(),
        })
    }

    /// Resets button and motion deduplication state (e.g. on focus loss or mode reset).
    pub fn reset(&mut self) {
        self.reporting.reset();
        self.encoder.reset();
    }

    /// Routes one pointer event against the terminal's live [`MouseModes`].
    pub fn handle_event(&mut self, input: &MouseInput, modes: &MouseModes) -> MouseRouteOutcome {
        let Some(routed) = self.reporting.route(input, modes) else {
            return MouseRouteOutcome::HandleLocally;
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
    use sigo_vt::{KeyMods, MouseAction, MouseButton, MouseFormat, MouseTracking};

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
