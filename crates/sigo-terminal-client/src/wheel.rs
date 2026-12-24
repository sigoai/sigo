//! The wheel of one Desktop pane: the shared gesture model of `sigo-terminal-input` with Ghostty's
//! native mouse encoder.

pub use sigo_terminal_input::wheel::{
    CellPoints, LINES_PER_WHEEL_NOTCH, WheelContext, WheelDelta, WheelInput, WheelMotion,
    WheelPhase, WheelRoute,
};
use sigo_terminal_input::wheel::{WheelAccumulator, cursor_key_bytes, wheel_buttons};
use sigo_vt::{KeyMods, MouseAction, MouseEncoder, MouseInput, MouseModes, VtError};

/// Where the pointer is, in the same points as pixel deltas, for wheel reports.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WheelPointer {
    pub x: f32,
    pub y: f32,
    pub cell: CellPoints,
}

/// One pane's wheel driver: routing context, accumulator, and wheel report encoder. Owned
/// separately from the VT so the main thread handles a wheel event without the VT lock.
pub(crate) struct WheelState {
    context: WheelContext,
    accumulator: WheelAccumulator,
    encoder: MouseEncoder,
}

impl WheelState {
    pub(crate) fn new() -> Result<Self, VtError> {
        Ok(Self {
            context: WheelContext::default(),
            accumulator: WheelAccumulator::default(),
            encoder: MouseEncoder::new()?,
        })
    }

    pub(crate) fn set_context(&mut self, context: WheelContext) {
        self.context = context;
    }

    /// Routes and accumulates one event, returning its motion and the bytes for the program.
    pub(crate) fn handle(
        &mut self,
        input: &WheelInput,
        pointer: WheelPointer,
    ) -> (WheelMotion, Vec<u8>) {
        let route = self.context.route(input.mods);
        let motion = self
            .accumulator
            .push(input, route, pointer.cell, self.context.rows);
        let bytes = match motion {
            WheelMotion::Report { cols, rows } => {
                self.report_bytes(cols, rows, input.mods, pointer)
            }
            WheelMotion::CursorKeys { rows } => cursor_key_bytes(
                rows,
                self.context.input.modes.cursor_keys(),
                self.context.input.kitty_flags,
            ),
            WheelMotion::None | WheelMotion::Scroll { .. } => Vec::new(),
        };
        (motion, bytes)
    }

    fn report_bytes(
        &mut self,
        cols: i32,
        rows: i32,
        mods: KeyMods,
        pointer: WheelPointer,
    ) -> Vec<u8> {
        let modes = MouseModes {
            tracking: self.context.input.modes.mouse_tracking(),
            format: self.context.input.modes.mouse_format(),
            cols: self.context.cols,
            rows: self.context.rows,
        };
        wheel_buttons(cols, rows)
            .flat_map(|button| {
                self.encoder.encode(
                    &MouseInput {
                        action: MouseAction::Press,
                        button: Some(button),
                        mods,
                        x: pointer.x,
                        y: pointer.y,
                        cell_width: pointer.cell.width.max(1.0),
                        cell_height: pointer.cell.height.max(1.0),
                        track_last_cell: false,
                    },
                    &modes,
                )
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Routing context of a real terminal after the program sent `setup`.
    fn context(setup: &str, controlled: bool) -> WheelContext {
        let mut vt = sigo_vt::Terminal::new(80, 24, sigo_vt::ScrollbackConfig::default())
            .expect("terminal init");
        vt.feed(setup.as_bytes());
        let input = vt.capture(true).expect("capture").input_modes();
        WheelContext {
            input,
            cols: 80,
            rows: 24,
            controlled,
        }
    }

    #[test]
    fn routes_by_screen_program_modes_shift_and_control() {
        let none = KeyMods::NONE;
        let shift = KeyMods::SHIFT;
        let tracking = "\x1b[?1000h";
        let alt = "\x1b[?1049h";
        let alt_tracking = "\x1b[?1049h\x1b[?1000h";
        let cases = [
            // (program setup, controlled, mods, route)
            ("", true, none, WheelRoute::Scrollback),
            (tracking, true, none, WheelRoute::MouseReport),
            (alt_tracking, true, none, WheelRoute::MouseReport),
            (tracking, true, shift, WheelRoute::Scrollback),
            (alt_tracking, true, shift, WheelRoute::Ignore),
            // DEC 1007 alternate scroll is on by default.
            (alt, true, none, WheelRoute::CursorKeys),
            ("\x1b[?1049h\x1b[?1007l", true, none, WheelRoute::Ignore),
            // Observing: the program never receives pointer input, history still scrolls.
            (tracking, false, none, WheelRoute::Scrollback),
            (alt_tracking, false, none, WheelRoute::Ignore),
        ];
        for (setup, controlled, mods, expected) in cases {
            assert_eq!(
                context(setup, controlled).route(mods),
                expected,
                "setup={setup:?} controlled={controlled} mods={mods:?}"
            );
        }
    }
}
