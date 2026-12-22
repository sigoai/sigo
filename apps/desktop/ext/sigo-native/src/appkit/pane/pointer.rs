//! Native AppKit pointer, wheel/trackpad scroll, selection drag, hyperlink hover/`Cmd+click`,
//! and mouse reporting dispatcher for `SigoPaneInputView` (SIGO-1068, NT-01, NT-02, NT-05, NT-06,
//! DP-081, DP-083, DP-084).
//!
//! All pointer and scroll events execute directly in Rust on AppKit and never cross QuickJS.

use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::AnyObject;
use nsh_platform_macos::objc2::{class, msg_send};
use nsh_platform_macos::objc2_app_kit::{NSEvent, NSEventModifierFlags, NSView};
use nsh_platform_macos::objc2_foundation::NSPoint;
use sigo_terminal_client::{
    KeyMods, LinkTarget, MouseAction, MouseButton, MouseInput, MouseRouteOutcome, SelectionMode,
    TerminalPane,
};

/// Live CSS-pixel cell dimensions read from `PaneRenderShared`.
#[derive(Debug, Clone, Copy)]
pub(crate) struct CellMetricsCss {
    pub(crate) width: f32,
    pub(crate) height: f32,
    pub(crate) padding: f32,
}

impl Default for CellMetricsCss {
    fn default() -> Self {
        Self {
            width: 8.4,
            height: 18.0,
            padding: 0.0,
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

/// Converts an AppKit event location into grid-relative coordinates `(x, y)` and cell `(col, row)`.
pub(crate) fn event_cell(
    view: &NSView,
    event: &NSEvent,
    cell: CellMetricsCss,
) -> (f32, f32, u16, u16) {
    let win_point: NSPoint = event.locationInWindow();
    let local: NSPoint = view.convertPoint_fromView(win_point, None);
    let x = (local.x as f32 - cell.padding).max(0.0);
    let y = (local.y as f32 - cell.padding).max(0.0);
    let col = (x / cell.width.max(1.0))
        .floor()
        .clamp(0.0, f32::from(u16::MAX)) as u16;
    let row = (y / cell.height.max(1.0))
        .floor()
        .clamp(0.0, f32::from(u16::MAX)) as u16;
    (x, y, col, row)
}

/// Handles `scrollWheel:` directly in Rust with inertial pixel-precise deltas (`NT-01`, `DP-081`, `NT-06`).
pub(crate) fn handle_scroll_wheel(
    view: &NSView,
    pane: &TerminalPane,
    event: &NSEvent,
    cell: CellMetricsCss,
) {
    let mods = mods_from_flags(event.modifierFlags());
    let (x, y, _, _) = event_cell(view, event, cell);
    let has_precise = event.hasPreciseScrollingDeltas();
    let raw_dy = event.scrollingDeltaY() as f32;
    let delta_y_px = if has_precise {
        raw_dy
    } else {
        // Discrete wheel notch: 3 rows per notch.
        raw_dy * cell.height * 3.0
    };
    let _ = pane.handle_wheel(delta_y_px, cell.height, x, y, cell.width, mods);
}

/// Handles `mouseDown:` / `rightMouseDown:` / `otherMouseDown:` directly in Rust.
///
/// Returns `Some(LinkTarget)` when `Cmd+click` activated a link so the caller can dispatch
/// `ExternalUrlPort` or File Peek.
pub(crate) fn handle_mouse_down(
    view: &NSView,
    pane: &TerminalPane,
    event: &NSEvent,
    button: MouseButton,
    cell: CellMetricsCss,
) -> Option<LinkTarget> {
    let mods = mods_from_flags(event.modifierFlags());
    let (x, y, col, row) = event_cell(view, event, cell);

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
        MouseRouteOutcome::ReportToPty(_) | MouseRouteOutcome::ConsumedSilent => return None,
        MouseRouteOutcome::HandleLocally => {}
    }

    if button != MouseButton::Left {
        return None;
    }

    // 2. macOS `Cmd+click` opens hyperlinks or output file paths without starting selection (`NT-05`, `DP-083..084`).
    if mods.contains(KeyMods::SUPER)
        && let Some(link) = pane.link_at(col, row)
    {
        return Some(link.target);
    }

    // 3. macOS `Ctrl+click` opens context menu rather than starting selection.
    if mods.contains(KeyMods::CTRL) {
        return None;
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
    None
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
    let (x, y, col, row) = event_cell(view, event, cell);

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
    let (x, y, _, _) = event_cell(view, event, cell);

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
    let (x, y, col, row) = event_cell(view, event, cell);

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
    // SAFETY: Standard AppKit `NSCursor` class methods (`pointingHandCursor`, `IBeamCursor`, `set`).
    unsafe {
        let cursor: Option<Retained<AnyObject>> = if pointing {
            msg_send![cursor_class, pointingHandCursor]
        } else {
            msg_send![cursor_class, IBeamCursor]
        };
        if let Some(c) = cursor {
            let _: () = msg_send![&*c, set];
        }
    }
}
