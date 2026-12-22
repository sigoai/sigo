//! Wheel and trackpad gesture model: one parsed input, one routing decision, one accumulator.
//!
//! A native `scrollWheel:` event is parsed once at the platform boundary into [`WheelInput`].
//! [`WheelContext::route`] decides who owns the gesture (local scrollback, the program through
//! mouse reports or cursor keys, or nobody), and [`WheelAccumulator::push`] turns pixel or line
//! deltas into motion proportional to how far the fingers travelled, never one report per event.

use sigo_vt::{
    KeyMods, MouseAction, MouseButton, MouseEncoder, MouseInput, MouseModes, MouseTracking,
    RenderState, TerminalModes, VtError,
};

use crate::numeric::saturating_i32;

/// Kitty keyboard flag 1 (disambiguate escape codes): plain arrows stay CSI sequences.
const KITTY_DISAMBIGUATE: u8 = 1;

/// Rows one notch of a discrete (non-precise) mouse wheel moves, as in Ghostty and xterm.js.
pub const LINES_PER_WHEEL_NOTCH: f64 = 3.0;

/// Scroll delta in the platform's units. Positive `y` moves toward older history (wheel up);
/// positive `x` scrolls left (AppKit `scrollingDeltaX` sign).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum WheelDelta {
    /// Precise trackpad or Magic Mouse deltas in points.
    Pixels { x: f64, y: f64 },
    /// Discrete wheel notches (possibly fractional or accelerated by the system).
    Lines { x: f64, y: f64 },
}

/// Gesture phase of one wheel event.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WheelPhase {
    /// Fingers touched the trackpad: a new gesture starts from nothing.
    Began,
    /// Fingers moved.
    Changed,
    /// Fingers lifted or the gesture was cancelled.
    Ended,
    /// System inertia after the fingers lifted.
    Momentum,
    /// A discrete mouse wheel notch with no gesture.
    Discrete,
}

/// One wheel event parsed at the platform boundary.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WheelInput {
    pub delta: WheelDelta,
    pub phase: WheelPhase,
    pub mods: KeyMods,
}

/// Who handles a wheel gesture.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WheelRoute {
    /// Move this view's local scrollback viewport.
    Scrollback,
    /// Report wheel buttons to a program that enabled mouse tracking.
    MouseReport,
    /// Send cursor keys to an alternate-screen program (DEC 1007 alternate scroll).
    CursorKeys,
    /// Nothing to scroll: an alternate screen that takes neither mouse reports nor cursor keys.
    Ignore,
}

/// Input-relevant VT modes from the latest screen capture. Modes change only when output is fed,
/// so input reads these instead of capturing the screen again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct InputModes {
    pub modes: TerminalModes,
    pub alt_screen: bool,
    pub kitty_flags: u8,
}

impl InputModes {
    #[must_use]
    pub fn from_state(state: &RenderState<'_>) -> Self {
        Self {
            modes: state.modes,
            alt_screen: state.screen.is_alternate(),
            kitty_flags: state.kitty_keyboard_flags,
        }
    }
}

/// Terminal state a wheel gesture is routed against, refreshed whenever modes or control change.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WheelContext {
    pub input: InputModes,
    pub cols: u16,
    pub rows: u16,
    /// This view holds input ownership or is taking it, so program-bound pointer input is sent or
    /// queued behind the take. Pointer input itself never takes control (GLOSSARY "Take control").
    pub controlled: bool,
}

impl WheelContext {
    /// Routes a gesture. Shift, or not holding control, keeps the wheel on the local view.
    #[must_use]
    pub fn route(&self, mods: KeyMods) -> WheelRoute {
        let InputModes {
            modes, alt_screen, ..
        } = self.input;
        let local = || {
            if alt_screen {
                WheelRoute::Ignore
            } else {
                WheelRoute::Scrollback
            }
        };
        if mods.contains(KeyMods::SHIFT) || !self.controlled {
            return local();
        }
        if modes.mouse_tracking() != MouseTracking::None {
            WheelRoute::MouseReport
        } else if alt_screen && modes.alternate_scroll() {
            WheelRoute::CursorKeys
        } else {
            local()
        }
    }
}

/// Cell size in the same points as pixel deltas.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CellPoints {
    pub width: f32,
    pub height: f32,
}

/// What one wheel event does once routed and accumulated.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum WheelMotion {
    None,
    /// Move local scrollback by fractional rows (positive: toward older history).
    Scroll {
        rows: f64,
    },
    /// Report whole wheel steps: positive `rows` is wheel up, positive `cols` is wheel left.
    Report {
        cols: i32,
        rows: i32,
    },
    /// Send whole cursor-key rows (positive: up).
    CursorKeys {
        rows: i32,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Axis {
    Horizontal,
    Vertical,
}

/// Per-view wheel accumulator. A trackpad sends many small moves: they add up to whole rows
/// before the program sees a step, each gesture starts from nothing, and turning back is
/// immediate.
#[derive(Debug, Clone, Default)]
pub(crate) struct WheelAccumulator {
    remainder_cols: f64,
    remainder_rows: f64,
    axis: Option<Axis>,
    route: Option<WheelRoute>,
}

impl WheelAccumulator {
    /// Adds one event. `limit_rows` bounds the steps a single event emits (one screen).
    pub(crate) fn push(
        &mut self,
        input: &WheelInput,
        route: WheelRoute,
        cell: CellPoints,
        limit_rows: u16,
    ) -> WheelMotion {
        if input.phase == WheelPhase::Began || self.route != Some(route) {
            self.reset();
            self.route = Some(route);
        }
        let Some((cols, rows)) = self.lock_axis(input, cell) else {
            return WheelMotion::None;
        };
        let limit = i32::from(limit_rows.max(1));
        match route {
            WheelRoute::Ignore => WheelMotion::None,
            WheelRoute::Scrollback => {
                if rows == 0.0 {
                    WheelMotion::None
                } else {
                    let limit = f64::from(limit);
                    WheelMotion::Scroll {
                        rows: rows.clamp(-limit, limit),
                    }
                }
            }
            WheelRoute::CursorKeys => match take_whole(&mut self.remainder_rows, rows, limit) {
                0 => WheelMotion::None,
                rows => WheelMotion::CursorKeys { rows },
            },
            WheelRoute::MouseReport => {
                let cols = take_whole(&mut self.remainder_cols, cols, limit);
                let rows = take_whole(&mut self.remainder_rows, rows, limit);
                if cols == 0 && rows == 0 {
                    WheelMotion::None
                } else {
                    WheelMotion::Report { cols, rows }
                }
            }
        }
    }

    fn reset(&mut self) {
        *self = Self::default();
    }

    /// Converts the delta to (cols, rows) and keeps only the gesture's dominant axis.
    fn lock_axis(&mut self, input: &WheelInput, cell: CellPoints) -> Option<(f64, f64)> {
        let (cols, rows) = match input.delta {
            WheelDelta::Pixels { x, y } => (
                x / f64::from(cell.width.max(1.0)),
                y / f64::from(cell.height.max(1.0)),
            ),
            WheelDelta::Lines { x, y } => (notch(x, 1.0), notch(y, LINES_PER_WHEEL_NOTCH)),
        };
        if !cols.is_finite() || !rows.is_finite() || (cols == 0.0 && rows == 0.0) {
            return None;
        }
        let dominant = if cols.abs() > rows.abs() {
            Axis::Horizontal
        } else {
            Axis::Vertical
        };
        let axis = if input.phase == WheelPhase::Discrete {
            dominant
        } else {
            *self.axis.get_or_insert(dominant)
        };
        match axis {
            Axis::Horizontal => Some((cols, 0.0)),
            Axis::Vertical => Some((0.0, rows)),
        }
    }
}

/// A discrete notch moves at least `per_notch` units even when the system shrinks it.
fn notch(value: f64, per_notch: f64) -> f64 {
    if value == 0.0 {
        0.0
    } else {
        value.signum() * value.abs().max(1.0) * per_notch
    }
}

/// Adds `delta` to `remainder` and takes the whole units reached, clamped to `limit`.
/// A reversal drops the opposite-direction remainder first.
fn take_whole(remainder: &mut f64, delta: f64, limit: i32) -> i32 {
    if delta == 0.0 {
        return 0;
    }
    if remainder.signum() != delta.signum() {
        *remainder = 0.0;
    }
    *remainder += delta;
    let whole = remainder.trunc();
    *remainder -= whole;
    let limit = f64::from(limit);
    saturating_i32(whole.clamp(-limit, limit))
}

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
        let mut out = Vec::new();
        for (steps, positive, negative) in [
            (rows, MouseButton::WheelUp, MouseButton::WheelDown),
            (cols, MouseButton::Six, MouseButton::Seven),
        ] {
            let button = if steps > 0 { positive } else { negative };
            for _ in 0..steps.unsigned_abs() {
                out.extend(self.encoder.encode(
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
                ));
            }
        }
        out
    }
}

/// Encodes cursor-key rows for alternate scroll (positive: up), honouring DECCKM and Kitty
/// disambiguation the way the program negotiated.
fn cursor_key_bytes(rows: i32, application_cursor: bool, kitty_flags: u8) -> Vec<u8> {
    let up = rows > 0;
    let seq: &[u8] = if (kitty_flags & KITTY_DISAMBIGUATE) == 0 && application_cursor {
        if up { b"\x1bOA" } else { b"\x1bOB" }
    } else if up {
        b"\x1b[A"
    } else {
        b"\x1b[B"
    };
    seq.repeat(rows.unsigned_abs() as usize)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Routing context of a real terminal after the program sent `setup`.
    fn context(setup: &str, controlled: bool) -> WheelContext {
        let mut vt = sigo_vt::Terminal::new(80, 24, sigo_vt::ScrollbackConfig::default())
            .expect("terminal init");
        vt.feed(setup.as_bytes());
        let input = InputModes::from_state(&vt.capture(true).expect("capture"));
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

    const CELL: CellPoints = CellPoints {
        width: 8.0,
        height: 16.0,
    };

    fn pixels(phase: WheelPhase, x: f64, y: f64) -> WheelInput {
        WheelInput {
            delta: WheelDelta::Pixels { x, y },
            phase,
            mods: KeyMods::NONE,
        }
    }

    fn lines(y: f64) -> WheelInput {
        WheelInput {
            delta: WheelDelta::Lines { x: 0.0, y },
            phase: WheelPhase::Discrete,
            mods: KeyMods::NONE,
        }
    }

    fn report(acc: &mut WheelAccumulator, input: WheelInput) -> (i32, i32) {
        match acc.push(&input, WheelRoute::MouseReport, CELL, 24) {
            WheelMotion::Report { cols, rows } => (cols, rows),
            WheelMotion::None => (0, 0),
            other => panic!("expected a report, got {other:?}"),
        }
    }

    #[test]
    fn trackpad_reports_one_wheel_step_per_row_of_finger_travel() {
        let mut acc = WheelAccumulator::default();
        assert_eq!(
            report(&mut acc, pixels(WheelPhase::Began, 0.0, 0.0)),
            (0, 0)
        );
        // Twenty 4 pt moves travel 80 pt: five 16 pt rows, not twenty reports.
        let total: i32 = (0..20)
            .map(|_| report(&mut acc, pixels(WheelPhase::Changed, 0.0, 4.0)).1)
            .sum();
        assert_eq!(total, 5);
        // Inertia keeps accumulating the same way.
        let momentum: i32 = (0..8)
            .map(|_| report(&mut acc, pixels(WheelPhase::Momentum, 0.0, 2.0)).1)
            .sum();
        assert_eq!(momentum, 1);
    }

    #[test]
    fn zero_deltas_and_gesture_edges_never_report() {
        let mut acc = WheelAccumulator::default();
        for phase in [
            WheelPhase::Began,
            WheelPhase::Changed,
            WheelPhase::Ended,
            WheelPhase::Momentum,
            WheelPhase::Discrete,
        ] {
            assert_eq!(
                report(&mut acc, pixels(phase, 0.0, 0.0)),
                (0, 0),
                "{phase:?}"
            );
        }
        assert_eq!(
            acc.push(
                &pixels(WheelPhase::Changed, 0.0, f64::NAN),
                WheelRoute::MouseReport,
                CELL,
                24
            ),
            WheelMotion::None
        );
    }

    #[test]
    fn a_new_gesture_and_a_reversal_start_from_nothing() {
        let mut acc = WheelAccumulator::default();
        assert_eq!(
            report(&mut acc, pixels(WheelPhase::Changed, 0.0, 12.0)),
            (0, 0)
        );
        // A new touch drops the 12 pt left over from the previous gesture.
        let _ = report(&mut acc, pixels(WheelPhase::Began, 0.0, 0.0));
        assert_eq!(
            report(&mut acc, pixels(WheelPhase::Changed, 0.0, 12.0)),
            (0, 0)
        );
        // Turning back drops the upward remainder, so one row downward reports at once.
        assert_eq!(
            report(&mut acc, pixels(WheelPhase::Changed, 0.0, -16.0)),
            (0, -1)
        );
    }

    #[test]
    fn a_gesture_locks_to_its_dominant_axis() {
        let mut acc = WheelAccumulator::default();
        let _ = report(&mut acc, pixels(WheelPhase::Began, 0.0, 0.0));
        // Mostly vertical first move locks vertical: sideways drift never reports buttons 6/7.
        assert_eq!(
            report(&mut acc, pixels(WheelPhase::Changed, 3.0, 16.0)),
            (0, 1)
        );
        assert_eq!(
            report(&mut acc, pixels(WheelPhase::Changed, 40.0, 0.0)),
            (0, 0)
        );

        let _ = report(&mut acc, pixels(WheelPhase::Began, 0.0, 0.0));
        assert_eq!(
            report(&mut acc, pixels(WheelPhase::Changed, 16.0, 4.0)),
            (2, 0)
        );
        assert_eq!(
            report(&mut acc, pixels(WheelPhase::Changed, 0.0, 64.0)),
            (0, 0)
        );
    }

    #[test]
    fn a_discrete_notch_is_three_lines_even_when_the_system_shrinks_it() {
        let mut acc = WheelAccumulator::default();
        assert_eq!(report(&mut acc, lines(1.0)), (0, 3));
        assert_eq!(report(&mut acc, lines(0.1)), (0, 3));
        assert_eq!(report(&mut acc, lines(-2.0)), (0, -6));
    }

    #[test]
    fn one_event_moves_at_most_one_screen() {
        let mut acc = WheelAccumulator::default();
        assert_eq!(
            acc.push(
                &pixels(WheelPhase::Changed, 0.0, 10_000.0),
                WheelRoute::CursorKeys,
                CELL,
                24
            ),
            WheelMotion::CursorKeys { rows: 24 }
        );
        // The clamped excess is dropped rather than replayed by later events.
        assert_eq!(
            acc.push(
                &pixels(WheelPhase::Changed, 0.0, 8.0),
                WheelRoute::CursorKeys,
                CELL,
                24
            ),
            WheelMotion::None
        );
    }

    #[test]
    fn scrollback_moves_by_fractional_rows_and_ignores_sideways_motion() {
        let mut acc = WheelAccumulator::default();
        assert_eq!(
            acc.push(
                &pixels(WheelPhase::Changed, 0.0, 4.0),
                WheelRoute::Scrollback,
                CELL,
                24
            ),
            WheelMotion::Scroll { rows: 0.25 }
        );
        assert_eq!(
            acc.push(
                &pixels(WheelPhase::Began, 0.0, 0.0),
                WheelRoute::Scrollback,
                CELL,
                24
            ),
            WheelMotion::None
        );
        assert_eq!(
            acc.push(
                &pixels(WheelPhase::Changed, 24.0, 0.0),
                WheelRoute::Scrollback,
                CELL,
                24
            ),
            WheelMotion::None
        );
        assert_eq!(
            acc.push(&lines(1.0), WheelRoute::Ignore, CELL, 24),
            WheelMotion::None
        );
    }

    #[test]
    fn cursor_keys_follow_negotiated_cursor_mode() {
        assert_eq!(cursor_key_bytes(2, false, 0), b"\x1b[A\x1b[A");
        assert_eq!(cursor_key_bytes(-1, true, 0), b"\x1bOB");
        // Kitty disambiguation keeps CSI arrows even with DECCKM.
        assert_eq!(cursor_key_bytes(1, true, 1), b"\x1b[A");
    }
}
