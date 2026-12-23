//! Takes the keyboard while a pane is in Resize mode (decision 0183).
//!
//! The keys are read before any view gets them, so none can reach the terminal, and the terminal
//! keeps the keyboard focus the whole time. A click elsewhere saves, as releasing a divider does.

use std::cell::RefCell;
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};

use block2::RcBlock;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::AnyObject;
use nsh_platform_macos::objc2_app_kit::{
    NSEvent, NSEventMask, NSEventModifierFlags, NSEventType, NSView,
};
use sigo_layout_client::{
    SolvedLayoutGeometry, SplitDirection, StageSize, hit_test_divider, hit_test_pane,
};

// `PaneResizeActions.test.tsx` holds the views to these numbers.
/// Height of a pane's title row (`PaneTitleRow`, `h-11`), where Cancel and Save are.
const TITLE_ROW_HEIGHT: f64 = 44.0;
/// A first card narrower than this may have no room for them beside the window controls. They are
/// then under its title row, at the right (`PaneResize.fit` in `pane-resize.ts`).
const ACTIONS_BELOW_MAX_WIDTH: f64 = 186.0;
const ACTIONS_BELOW: (f64, f64) = (76.0, 30.0);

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
pub(crate) fn install() {
    MONITOR.with(|slot| {
        if slot.borrow().is_some() {
            return;
        }
        let handler = RcBlock::new(|event: NonNull<NSEvent>| -> *mut NSEvent {
            // SAFETY: AppKit passes a valid event for the duration of the call.
            if take_event(unsafe { event.as_ref() }) {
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
fn take_event(event: &NSEvent) -> bool {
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
    let Ok((spawner, layout)) = crate::layout_handles() else {
        return false;
    };
    if !layout.is_resizing_pane() {
        return false;
    }
    if kind != NSEventType::KeyDown {
        return match click_target(event, &layout) {
            ClickTarget::TitleRow => false,
            ClickTarget::Divider => {
                // A drag would start from the sizes before this save.
                layout.finish_pane_resize(&spawner);
                true
            }
            ClickTarget::Elsewhere => {
                layout.finish_pane_resize(&spawner);
                false
            }
        };
    }
    let key = resize_key(event.keyCode(), event.modifierFlags(), event.isARepeat());
    match key {
        ResizeKey::Step(direction) => {
            layout.step_pane_resize(direction);
        }
        ResizeKey::Save => layout.finish_pane_resize(&spawner),
        ResizeKey::Cancel => {
            layout.cancel_pane_resize();
        }
        ResizeKey::Ignore => {}
        ResizeKey::Shortcut => {
            layout.finish_pane_resize(&spawner);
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

fn click_target(event: &NSEvent, layout: &crate::layout::LayoutController) -> ClickTarget {
    let Some(stage) = super::divider::live_stage_view() else {
        return ClickTarget::Elsewhere;
    };
    let point = stage.convertPoint_fromView(event.locationInWindow(), None);
    let size = stage.bounds().size;
    let Some((pane_id, geometry)) =
        layout.pane_resize_geometry(StageSize::new(size.width, size.height))
    else {
        return ClickTarget::Elsewhere;
    };
    target_at(&geometry, &pane_id, point.x, point.y)
}

fn target_at(geometry: &SolvedLayoutGeometry, pane_id: &str, x: f64, y: f64) -> ClickTarget {
    if hit_test_divider(geometry, x, y, 0.0).is_some() {
        return ClickTarget::Divider;
    }
    match hit_test_pane(geometry, x, y) {
        Some(pane) if pane.pane_id == pane_id => {
            let rect = pane.rect;
            let (width, height) = ACTIONS_BELOW;
            let below = rect.x <= 0.0
                && rect.y <= 0.0
                && rect.width < ACTIONS_BELOW_MAX_WIDTH
                && x >= rect.x + rect.width - width
                && y <= TITLE_ROW_HEIGHT + height;
            if y - rect.y <= TITLE_ROW_HEIGHT || below {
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
        let tab = document.model.tab("sp", "tb").unwrap();
        let geometry = sigo_layout_client::solve_layout_geometry(
            &tab.root,
            StageSize::new(808.0, 600.0),
            None,
        );
        let at = |x, y| target_at(&geometry, "left", x, y);
        // Cancel and Save are centered 22pt down in the 44pt row, and reach 35pt.
        assert_eq!(at(380.0, 22.0), ClickTarget::TitleRow);
        assert_eq!(at(380.0, 35.0), ClickTarget::TitleRow);
        assert_eq!(at(380.0, 60.0), ClickTarget::Elsewhere);
        assert_eq!(at(404.0, 22.0), ClickTarget::Divider);
        assert_eq!(at(500.0, 22.0), ClickTarget::Elsewhere);

        // The window controls fill the title row of a narrow first card, so Cancel and Save are
        // under it at the right.
        let narrow = sigo_layout_client::solve_layout_geometry(
            &tab.root,
            StageSize::new(208.0, 600.0),
            None,
        );
        assert_eq!(
            target_at(&narrow, "left", 60.0, 60.0),
            ClickTarget::TitleRow
        );
        assert_eq!(
            target_at(&narrow, "left", 10.0, 60.0),
            ClickTarget::Elsewhere
        );
        assert_eq!(
            target_at(&narrow, "left", 60.0, 90.0),
            ClickTarget::Elsewhere
        );
        assert_eq!(
            target_at(&narrow, "right", 180.0, 60.0),
            ClickTarget::Elsewhere
        );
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
