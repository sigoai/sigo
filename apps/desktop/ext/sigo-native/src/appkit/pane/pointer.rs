//! Native AppKit pointer, wheel/trackpad scroll, selection drag, hyperlink hover/`Cmd+click`,
//! and mouse reporting dispatcher for `SigoPaneInputView` (SIGO-1068, NT-01, NT-02, NT-05, NT-06,
//! DP-081, DP-083, DP-084).
//!
//! All pointer and scroll events execute directly in Rust on AppKit and never cross QuickJS.

use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::AnyObject;
use nsh_platform_macos::objc2::{class, msg_send};
use nsh_platform_macos::objc2_app_kit::{
    NSEvent, NSEventModifierFlags, NSEventPhase, NSEventType, NSView,
};
use nsh_platform_macos::objc2_foundation::NSPoint;
use sigo_terminal_client::{
    CellPoints, GridPoint, KeyMods, LinkTarget, MouseAction, MouseButton, MouseInput,
    MouseRouteOutcome, SelectionMode, TerminalPane, WheelDelta, WheelInput, WheelMotion,
    WheelPhase, WheelPointer,
};

use crate::appkit::pane::render_thread::GridPadding;
use crate::numeric::narrow_f32;

/// Live CSS-pixel cell dimensions read from `PaneRenderShared`.
#[derive(Debug, Clone, Copy)]
pub(crate) struct CellMetricsCss {
    pub(crate) width: f32,
    pub(crate) height: f32,
    pub(crate) padding: GridPadding,
}

impl CellMetricsCss {
    fn points(self) -> CellPoints {
        CellPoints {
            width: self.width,
            height: self.height,
        }
    }
}

impl Default for CellMetricsCss {
    fn default() -> Self {
        Self {
            width: 8.4,
            height: 18.0,
            padding: GridPadding::default(),
        }
    }
}

/// Converts AppKit `NSEventModifierFlags` into canonical `sigo_vt::KeyMods`.
pub(crate) fn mods_from_flags(flags: NSEventModifierFlags) -> KeyMods {
    let mut mods = KeyMods::NONE;
    if flags.contains(NSEventModifierFlags::Shift) {
        mods = mods.union(KeyMods::SHIFT);
    }
    if flags.contains(NSEventModifierFlags::Control) {
        mods = mods.union(KeyMods::CTRL);
    }
    if flags.contains(NSEventModifierFlags::Option) {
        mods = mods.union(KeyMods::ALT);
    }
    if flags.contains(NSEventModifierFlags::Command) {
        mods = mods.union(KeyMods::SUPER);
    }
    mods
}

/// An AppKit event location in points from the grid's top left corner.
fn event_offset(view: &NSView, event: &NSEvent, cell: CellMetricsCss) -> (f32, f32) {
    let local: NSPoint = view.convertPoint_fromView(event.locationInWindow(), None);
    (
        (narrow_f32(local.x) - f32::from(cell.padding.x)).max(0.0),
        (narrow_f32(local.y) - f32::from(cell.padding.top)).max(0.0),
    )
}

/// What the pane draws at an AppKit event location.
fn event_point(
    view: &NSView,
    pane: &TerminalPane,
    event: &NSEvent,
    cell: CellMetricsCss,
) -> GridPoint {
    let (x, y) = event_offset(view, event, cell);
    pane.grid_point(x, y, cell.points())
}

/// Handles `scrollWheel:` directly in Rust (`NT-01`, `DP-081`, `NT-06`): the event is parsed once
/// into a [`WheelInput`] and handed to the pane without taking the VT lock. Returns whether the
/// event moved anything, so the caller paces frames to the display only while it does.
pub(crate) fn handle_scroll_wheel(
    view: &NSView,
    pane: &TerminalPane,
    event: &NSEvent,
    cell: CellMetricsCss,
) -> bool {
    let (x, y) = event_offset(view, event, cell);
    let input = wheel_input(event);
    let pointer = WheelPointer {
        x,
        y,
        cell: cell.points(),
    };
    pane.handle_wheel(&input, pointer) != WheelMotion::None
}

fn wheel_input(event: &NSEvent) -> WheelInput {
    let x = event.scrollingDeltaX();
    let y = event.scrollingDeltaY();
    WheelInput {
        delta: if event.hasPreciseScrollingDeltas() {
            WheelDelta::Pixels { x, y }
        } else {
            WheelDelta::Lines { x, y }
        },
        phase: wheel_phase(event.phase(), event.momentumPhase()),
        mods: mods_from_flags(event.modifierFlags()),
    }
}

/// Maps AppKit's gesture and momentum phases onto one [`WheelPhase`].
fn wheel_phase(phase: NSEventPhase, momentum: NSEventPhase) -> WheelPhase {
    let ended = NSEventPhase::Ended | NSEventPhase::Cancelled;
    let moving = NSEventPhase::Changed | NSEventPhase::Stationary;
    if phase.intersects(NSEventPhase::Began | NSEventPhase::MayBegin) {
        WheelPhase::Began
    } else if phase.intersects(ended) {
        WheelPhase::Ended
    } else if phase.intersects(moving) {
        WheelPhase::Changed
    } else if momentum.intersects(ended) {
        WheelPhase::Ended
    } else if momentum.intersects(NSEventPhase::Began | moving) {
        WheelPhase::Momentum
    } else {
        WheelPhase::Discrete
    }
}

/// What a press leaves for the pane's view to do.
pub(crate) enum PressOutcome {
    Done,
    /// `Cmd+click` on a link: open it in the browser or File Peek.
    OpenLink(LinkTarget),
    /// A secondary click that the terminal program does not take: the shell opens the pane menu.
    ShowMenu,
}

/// Handles `mouseDown:` / `rightMouseDown:` / `otherMouseDown:` directly in Rust.
pub(crate) fn handle_mouse_down(
    view: &NSView,
    pane: &TerminalPane,
    event: &NSEvent,
    button: MouseButton,
    cell: CellMetricsCss,
) -> PressOutcome {
    let mods = mods_from_flags(event.modifierFlags());
    let GridPoint { x, y, col, row } = event_point(view, pane, event, cell);

    // 1. Mouse reporting takes precedence unless Shift is held (`NT-06`).
    let mouse_in = MouseInput {
        action: MouseAction::Press,
        button: Some(button),
        mods,
        x,
        y,
        cell_width: cell.width,
        cell_height: cell.height,
        track_last_cell: true,
    };
    match pane.handle_mouse_event(&mouse_in) {
        MouseRouteOutcome::ReportToPty(_) | MouseRouteOutcome::ConsumedSilent => {
            return PressOutcome::Done;
        }
        MouseRouteOutcome::HandleLocally => {}
    }

    match button {
        MouseButton::Left => {}
        MouseButton::Right => return PressOutcome::ShowMenu,
        _ => return PressOutcome::Done,
    }

    // 2. macOS `Cmd+click` opens hyperlinks or output file paths without starting selection (`NT-05`, `DP-083..084`).
    if mods.contains(KeyMods::SUPER)
        && let Some(link) = pane.link_at(col, row)
    {
        return PressOutcome::OpenLink(link.target);
    }

    // 3. macOS `Ctrl+click` opens context menu rather than starting selection.
    if mods.contains(KeyMods::CTRL) {
        return PressOutcome::ShowMenu;
    }

    // 4. Click-count selection granularity: 1=Char (or Option+drag=Rectangle), 2=Word, 3+=Line (`NT-02`).
    let clicks = event.clickCount();
    let mode = if clicks >= 3 {
        SelectionMode::Line
    } else if clicks == 2 {
        SelectionMode::Word
    } else if mods.contains(KeyMods::ALT) {
        SelectionMode::Rectangle
    } else {
        SelectionMode::Char
    };
    pane.begin_selection(col, row, mode);
    PressOutcome::Done
}

/// The right click that a `Ctrl+click` stands for. NSH sees a left press before the terminal does and
/// skips the same event when it gets it again.
pub(crate) fn right_press_for(event: &NSEvent) -> Option<Retained<NSEvent>> {
    NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        NSEventType::RightMouseDown,
        event.locationInWindow(),
        event.modifierFlags() & !NSEventModifierFlags::Control,
        event.timestamp(),
        event.windowNumber(),
        None,
        event.eventNumber(),
        1,
        1.0,
    )
}

/// Handles `mouseDragged:` / `rightMouseDragged:` / `otherMouseDragged:`.
pub(crate) fn handle_mouse_dragged(
    view: &NSView,
    pane: &TerminalPane,
    event: &NSEvent,
    button: MouseButton,
    cell: CellMetricsCss,
) {
    let mods = mods_from_flags(event.modifierFlags());
    let GridPoint { x, y, col, row } = event_point(view, pane, event, cell);

    let mouse_in = MouseInput {
        action: MouseAction::Motion,
        button: Some(button),
        mods,
        x,
        y,
        cell_width: cell.width,
        cell_height: cell.height,
        track_last_cell: true,
    };
    if !matches!(
        pane.handle_mouse_event(&mouse_in),
        MouseRouteOutcome::HandleLocally
    ) {
        return;
    }
    if button == MouseButton::Left {
        pane.update_selection(col, row);
    }
}

/// Handles `mouseUp:` / `rightMouseUp:` / `otherMouseUp:`.
///
/// Returns whether the user chose text here, rather than clicked or used the terminal program.
pub(crate) fn handle_mouse_up(
    view: &NSView,
    pane: &TerminalPane,
    event: &NSEvent,
    button: MouseButton,
    cell: CellMetricsCss,
) -> bool {
    let mods = mods_from_flags(event.modifierFlags());
    let GridPoint { x, y, .. } = event_point(view, pane, event, cell);

    let mouse_in = MouseInput {
        action: MouseAction::Release,
        button: Some(button),
        mods,
        x,
        y,
        cell_width: cell.width,
        cell_height: cell.height,
        track_last_cell: false,
    };
    let outcome = pane.handle_mouse_event(&mouse_in);
    if button != MouseButton::Left {
        return false;
    }
    pane.finish_selection() && matches!(outcome, MouseRouteOutcome::HandleLocally)
}

/// Handles `mouseMoved:` for any-event mouse tracking (`DEC 1003`) and hyperlink hover underline (`NT-05`).
pub(crate) fn handle_mouse_moved(
    view: &NSView,
    pane: &TerminalPane,
    event: &NSEvent,
    cell: CellMetricsCss,
) {
    // The layout can still be settling after the primary mouse button is up.
    if crate::appkit::divider::is_drag_active() && NSEvent::pressedMouseButtons() & 1 != 0 {
        return;
    }
    let mods = mods_from_flags(event.modifierFlags());
    let GridPoint { x, y, col, row } = event_point(view, pane, event, cell);

    let mouse_in = MouseInput {
        action: MouseAction::Motion,
        button: None,
        mods,
        x,
        y,
        cell_width: cell.width,
        cell_height: cell.height,
        track_last_cell: true,
    };
    if !matches!(
        pane.handle_mouse_event(&mouse_in),
        MouseRouteOutcome::HandleLocally
    ) {
        return;
    }

    let hovered = pane.hover_at(col, row);
    set_pointing_hand_cursor(hovered.is_some());
}

fn set_pointing_hand_cursor(pointing: bool) {
    let cursor_class = class!(NSCursor);
    let cursor: Option<Retained<AnyObject>> = if pointing {
        // SAFETY: `+[NSCursor pointingHandCursor]` returns the shared cursor.
        unsafe { msg_send![cursor_class, pointingHandCursor] }
    } else {
        // SAFETY: `+[NSCursor IBeamCursor]` returns the shared cursor.
        unsafe { msg_send![cursor_class, IBeamCursor] }
    };
    if let Some(c) = cursor {
        // SAFETY: `-[NSCursor set]` takes no arguments and returns void.
        let _: () = unsafe { msg_send![&*c, set] };
    }
}

#[cfg(test)]
mod wheel_phase_tests {
    use super::*;

    #[test]
    fn maps_gesture_momentum_and_discrete_phases() {
        let none = NSEventPhase::None;
        let cases = [
            (NSEventPhase::MayBegin, none, WheelPhase::Began),
            (NSEventPhase::Began, none, WheelPhase::Began),
            (NSEventPhase::Changed, none, WheelPhase::Changed),
            (NSEventPhase::Stationary, none, WheelPhase::Changed),
            (NSEventPhase::Ended, none, WheelPhase::Ended),
            (NSEventPhase::Cancelled, none, WheelPhase::Ended),
            (none, NSEventPhase::Began, WheelPhase::Momentum),
            (none, NSEventPhase::Changed, WheelPhase::Momentum),
            (none, NSEventPhase::Ended, WheelPhase::Ended),
            (none, none, WheelPhase::Discrete),
        ];
        for (phase, momentum, expected) in cases {
            assert_eq!(
                wheel_phase(phase, momentum),
                expected,
                "{phase:?} {momentum:?}"
            );
        }
    }
}
