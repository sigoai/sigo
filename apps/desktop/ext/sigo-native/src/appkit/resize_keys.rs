//! Takes the keyboard while a pane is in Resize mode (decision 0183).
//!
//! The keys are read before any view gets them, so none can reach the terminal, and the terminal
//! keeps the keyboard focus the whole time. A click elsewhere saves, as releasing a divider does.

use std::cell::RefCell;
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};

use super::ports::{LayoutPort, Registration};
use block2::RcBlock;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::AnyObject;
use nsh_platform_macos::objc2_app_kit::{
    NSEvent, NSEventMask, NSEventModifierFlags, NSEventType, NSView,
};
use sigo_layout_client::{
    DIVIDER_HIT_SLOP, SolvedLayoutGeometry, SplitDirection, StageSize, hit_test_divider,
    hit_test_pane,
};
use sigo_types::id::PaneId;

// `PaneResizeActions.test.tsx` holds the views to these numbers.
/// Height of a pane's title row (`PaneTitleRow`, `h-9`), where Cancel and Save are.
const TITLE_ROW_HEIGHT: f64 = 36.0;

/// Lets every key press outside the mode through without looking at the layout.
static ACTIVE: AtomicBool = AtomicBool::new(false);

pub(crate) fn set_active(active: bool) {
    ACTIVE.store(active, Ordering::Release);
}

thread_local! {
    /// The monitor lives as long as the app.
    static MONITOR: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
    /// Keys pressed in the mode and not released yet. Their release may come after the mode ended,
    /// and a program that asks for key releases must not see it either.
    static HELD: RefCell<Vec<u16>> = const { RefCell::new(Vec::new()) };
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ResizeKey {
    Step(SplitDirection),
    Save,
    Cancel,
    /// Does nothing, and does not reach the terminal.
    Ignore,
    /// An app shortcut: save, then let it run.
    Shortcut,
}

fn resize_key(key_code: u16, modifiers: NSEventModifierFlags, repeat: bool) -> ResizeKey {
    if modifiers.contains(NSEventModifierFlags::Command) {
        return ResizeKey::Shortcut;
    }
    if modifiers.intersects(NSEventModifierFlags::Control | NSEventModifierFlags::Option) {
        return ResizeKey::Ignore;
    }
    match key_code {
        123 => ResizeKey::Step(SplitDirection::Left),
        124 => ResizeKey::Step(SplitDirection::Right),
        125 => ResizeKey::Step(SplitDirection::Down),
        126 => ResizeKey::Step(SplitDirection::Up),
        // The Enter that chose the Command in the palette may still be held down.
        36 | 76 if !repeat => ResizeKey::Save,
        53 if !repeat => ResizeKey::Cancel,
        _ => ResizeKey::Ignore,
    }
}

/// Installs the monitor once, on the main thread.
pub(crate) fn install(ports: Registration) {
    MONITOR.with(|slot| {
        if slot.borrow().is_some() {
            return;
        }
        let handler = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
            // SAFETY: AppKit passes a valid event for the duration of the call.
            if take_event(unsafe { event.as_ref() }, &ports) {
                std::ptr::null_mut()
            } else {
                event.as_ptr()
            }
        });
        let mask = NSEventMask::KeyDown
            | NSEventMask::KeyUp
            | NSEventMask::LeftMouseDown
            | NSEventMask::RightMouseDown;
        // SAFETY: The block returns the event it got, or null for one it handled.
        *slot.borrow_mut() =
            unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &handler) };
    });
}

/// Handles `event` in Resize mode. Returns whether nothing else may see it.
fn take_event(event: &NSEvent, ports: &Registration) -> bool {
    let kind = event.r#type();
    if kind == NSEventType::KeyUp {
        let key_code = event.keyCode();
        let released = HELD.with(|held| {
            let mut held = held.borrow_mut();
            let before = held.len();
            held.retain(|held| *held != key_code);
            held.len() != before
        });
        return released || (ACTIVE.load(Ordering::Acquire) && in_stage_window(event));
    }
    if !ACTIVE.load(Ordering::Acquire) || !in_stage_window(event) {
        return false;
    }
    let Some(layout) = ports.layout() else {
        return false;
    };
    if !layout.resizing() {
        return false;
    }
    if kind != NSEventType::KeyDown {
        return match click_target(event, layout.as_ref()) {
            ClickTarget::TitleRow => false,
            ClickTarget::Divider => {
                // A drag would start from the sizes before this save.
                layout.finish_resize();
                true
            }
            ClickTarget::Elsewhere => {
                layout.finish_resize();
                false
            }
        };
    }
    let key = resize_key(event.keyCode(), event.modifierFlags(), event.isARepeat());
    match key {
        ResizeKey::Step(direction) => {
            layout.step_resize(direction);
        }
        ResizeKey::Save => layout.finish_resize(),
        ResizeKey::Cancel => {
            layout.cancel_resize();
        }
        ResizeKey::Ignore => {}
        ResizeKey::Shortcut => {
            layout.finish_resize();
            return false;
        }
    }
    HELD.with(|held| {
        let mut held = held.borrow_mut();
        if !held.contains(&event.keyCode()) {
            held.push(event.keyCode());
        }
    });
    true
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ClickTarget {
    TitleRow,
    Divider,
    Elsewhere,
}

fn click_target(event: &NSEvent, layout: &dyn LayoutPort) -> ClickTarget {
    let Some(stage) = super::divider::live_stage_view() else {
        return ClickTarget::Elsewhere;
    };
    let point = stage.convertPoint_fromView(event.locationInWindow(), None);
    let size = stage.bounds().size;
    let Some((pane_id, geometry)) = layout.resize_geometry(StageSize::new(size.width, size.height))
    else {
        return ClickTarget::Elsewhere;
    };
    target_at(&geometry, &pane_id, point.x, point.y)
}

fn target_at(geometry: &SolvedLayoutGeometry, pane_id: &PaneId, x: f64, y: f64) -> ClickTarget {
    if hit_test_divider(geometry, x, y, DIVIDER_HIT_SLOP).is_some() {
        return ClickTarget::Divider;
    }
    match hit_test_pane(geometry, x, y) {
        Some(pane) if &pane.pane_id == pane_id => {
            if y - pane.rect.y <= TITLE_ROW_HEIGHT {
                ClickTarget::TitleRow
            } else {
                ClickTarget::Elsewhere
            }
        }
        _ => ClickTarget::Elsewhere,
    }
}

/// Settings and other windows keep their keys.
fn in_stage_window(event: &NSEvent) -> bool {
    super::divider::live_stage_view()
        .and_then(|stage: Retained<NSView>| stage.window())
        .is_some_and(|window| window.windowNumber() == event.windowNumber())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_title_row_of_the_resized_pane_keeps_the_mode_on_a_click() {
        let document = sigo_layout_client::VersionedLayoutDocument::from_value(
            1,
            Some(
                serde_json::json!({ "spaces": [{ "id": "sp", "folder": "/tmp", "tabs": [{
                    "id": "tb",
                    "root": { "id": "row", "type": "row", "children": [
                        { "id": "left", "type": "block", "content": { "terminal": "t1" } },
                        { "id": "right", "type": "block", "content": { "terminal": "t2" } },
                    ]},
                }]}]}),
            ),
        )
        .unwrap();
        let tab = document
            .model
            .tab(&"sp".parse().unwrap(), &"tb".parse().unwrap())
            .unwrap();
        let geometry = sigo_layout_client::solve_layout_geometry(
            &tab.root,
            StageSize::new(808.0, 600.0),
            None,
        );
        let at = |x, y| target_at(&geometry, &PaneId::from_static("left"), x, y);
        // Cancel and Save are centered 18pt down in the 36pt row, and reach 31pt.
        assert_eq!(at(380.0, 18.0), ClickTarget::TitleRow);
        assert_eq!(at(380.0, 31.0), ClickTarget::TitleRow);
        assert_eq!(at(380.0, 40.0), ClickTarget::Elsewhere);
        assert_eq!(at(404.0, 18.0), ClickTarget::Divider);
        assert_eq!(at(407.0, 18.0), ClickTarget::Divider);
        assert_eq!(at(500.0, 18.0), ClickTarget::Elsewhere);
    }

    #[test]
    fn keys_map_to_the_mode_and_shortcuts_pass() {
        let none = NSEventModifierFlags::empty();
        assert_eq!(
            resize_key(124, none, true),
            ResizeKey::Step(SplitDirection::Right)
        );
        assert_eq!(
            resize_key(126, none, false),
            ResizeKey::Step(SplitDirection::Up)
        );
        assert_eq!(resize_key(36, none, false), ResizeKey::Save);
        assert_eq!(resize_key(53, none, false), ResizeKey::Cancel);
        // A held Enter is the one that opened the mode.
        assert_eq!(resize_key(36, none, true), ResizeKey::Ignore);
        assert_eq!(resize_key(6, none, false), ResizeKey::Ignore);
        assert_eq!(
            resize_key(8, NSEventModifierFlags::Control, false),
            ResizeKey::Ignore
        );
        assert_eq!(
            resize_key(124, NSEventModifierFlags::Command, false),
            ResizeKey::Shortcut
        );
    }
}
