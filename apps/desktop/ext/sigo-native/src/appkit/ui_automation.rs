//! Test-only pointer, text and context-menu input for NSH views (`sigo.automation.v1`, SIGO-1205).
//!
//! NSH puts each `testID` on its `NSView` as the accessibility identifier. A click is a real
//! `NSEvent` sent through the window, so hit testing, overlays and disabled state all apply. A
//! context menu choice goes through the open `NSMenu`, not through the recorded menu model.

use std::cell::{Cell, RefCell};
use std::ptr::NonNull;

use block2::RcBlock;
use dispatch2::DispatchQueue;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::AnyObject;
use nsh_platform_macos::objc2::{msg_send, sel};
use nsh_platform_macos::objc2_app_kit::{
    NSAccessibility, NSApplication, NSEvent, NSEventModifierFlags, NSEventType, NSMenu,
    NSMenuDidBeginTrackingNotification, NSMenuDidEndTrackingNotification, NSView,
};
use nsh_platform_macos::objc2_foundation::{
    NSNotification, NSNotificationCenter, NSNotificationName, NSPoint, NSProcessInfo, NSRange,
    NSString,
};
use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

thread_local! {
    static OPEN_MENU: RefCell<Option<Retained<NSMenu>>> = const { RefCell::new(None) };
    static LAST_TARGET: Cell<Option<(String, NSPoint)>> = const { Cell::new(None) };
    static OBSERVING: Cell<bool> = const { Cell::new(false) };
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum MouseButton {
    Left,
    Right,
}

/// One item of the open context menu, as `AppKit` shows it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpenMenuItem {
    title: String,
    enabled: bool,
    separator: bool,
}

async fn on_main<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let _ = tx.send(work());
    });
    rx.await.ok()
}

fn observe(name: &NSNotificationName, on_menu: impl Fn(Retained<NSMenu>) + 'static) {
    let block = RcBlock::new(move |notification: NonNull<NSNotification>| {
        // SAFETY: the center passes a live notification for the duration of the block.
        let object = unsafe { notification.as_ref() }.object();
        if let Some(menu) = object.and_then(|object| object.downcast::<NSMenu>().ok()) {
            on_menu(menu);
        }
    });
    // SAFETY: without a queue the block runs on the posting thread, which is the main thread for
    // menu tracking. The center retains the block, so the returned token can be dropped.
    let _ = unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(name),
            None,
            None,
            &block,
        )
    };
}

pub(crate) fn observe_menus() {
    if OBSERVING.replace(true) {
        return;
    }
    // SAFETY: both names are immutable framework constants.
    let (began, ended) = unsafe {
        (
            NSMenuDidBeginTrackingNotification,
            NSMenuDidEndTrackingNotification,
        )
    };
    observe(began, |menu| {
        OPEN_MENU.with(|open| {
            // A submenu does not replace its root menu.
            open.borrow_mut().get_or_insert(menu);
        });
    });
    observe(ended, |menu| {
        OPEN_MENU.with(|open| {
            open.borrow_mut().take_if(|current| **current == *menu);
        });
    });
}

fn find_view(view: &NSView, test_id: &str) -> Option<Retained<NSView>> {
    if view.isHidden() {
        return None;
    }
    view.subviews().iter().find_map(|child| {
        let matches = child
            .accessibilityIdentifier()
            .is_some_and(|id| id.to_string() == test_id);
        if matches && !child.isHidden() {
            return Some(child);
        }
        find_view(&child, test_id)
    })
}

fn view_with_test_id(test_id: &str) -> Option<Retained<NSView>> {
    NSApplication::sharedApplication(super::require_main_thread())
        .windows()
        .iter()
        .filter(|window| window.isVisible())
        .find_map(|window| find_view(&*window.contentView()?, test_id))
}

fn collect_ids(view: &NSView, ids: &mut Vec<String>) {
    for child in view.subviews().iter().filter(|child| !child.isHidden()) {
        ids.extend(child.accessibilityIdentifier().map(|id| id.to_string()));
        collect_ids(&child, ids);
    }
}

/// The `testID` of every view that visible windows show.
pub(crate) async fn visible_ids() -> Vec<String> {
    on_main(|| {
        let mut ids = Vec::new();
        for window in &NSApplication::sharedApplication(super::require_main_thread()).windows() {
            if let Some(content) = window.contentView().filter(|_| window.isVisible()) {
                collect_ids(&content, &mut ids);
            }
        }
        ids.retain(|id| !id.is_empty());
        ids
    })
    .await
    .unwrap_or_default()
}

/// Clicks the center of the view with `test_id`. Returns `false` when no window shows
/// it, or when it moved since the last request, as a view that is still opening does. NSH picks the
/// pressed view itself, so a view under a dialog does not get the click.
pub(crate) async fn click(test_id: String, button: MouseButton) -> bool {
    on_main(move || {
        observe_menus();
        let view = view_with_test_id(&test_id)?;
        let window = view.window()?;
        let bounds = view.bounds();
        let center = NSPoint::new(
            bounds.origin.x + bounds.size.width / 2.0,
            bounds.origin.y + bounds.size.height / 2.0,
        );
        let point = view.convertPoint_toView(center, None);
        let target = Some((test_id, point));
        if LAST_TARGET.replace(target.clone()) != target {
            return None;
        }
        LAST_TARGET.set(None);
        let kinds = match button {
            MouseButton::Left => [NSEventType::LeftMouseDown, NSEventType::LeftMouseUp],
            MouseButton::Right => [NSEventType::RightMouseDown, NSEventType::RightMouseUp],
        };
        for kind in kinds {
            let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
                kind,
                point,
                NSEventModifierFlags::empty(),
                NSProcessInfo::processInfo().systemUptime(),
                window.windowNumber(),
                None,
                0,
                1,
                1.0,
            )?;
            window.sendEvent(&event);
        }
        Some(())
    })
    .await
    .flatten()
    .is_some()
}

/// Commits `text` to the focused text input of the window that shows `test_id`.
pub(crate) async fn insert_text(test_id: String, text: String) -> bool {
    on_main(move || {
        let responder = view_with_test_id(&test_id)?.window()?.firstResponder()?;
        let responder: &AnyObject = &responder;
        let selector = sel!(insertText:replacementRange:);
        // SAFETY: `respondsToSelector:` takes a selector and returns `BOOL` on every `NSObject`.
        let accepts: bool = unsafe { msg_send![responder, respondsToSelector: selector] };
        if !accepts {
            return None;
        }
        let text = NSString::from_str(&text);
        // `NSNotFound` inserts at the current selection.
        let range = NSRange::new(usize::MAX >> 1, 0);
        // SAFETY: the responder implements this `NSTextInputClient` method, which takes an
        // `NSString` and an `NSRange` and returns nothing.
        let () = unsafe { msg_send![responder, insertText: &*text, replacementRange: range] };
        Some(())
    })
    .await
    .flatten()
    .is_some()
}

/// The items of the context menu that is open now, or `None` when none is.
pub(crate) async fn open_menu() -> Option<Vec<OpenMenuItem>> {
    on_main(|| {
        let menu = OPEN_MENU.with(|open| open.borrow().clone())?;
        Some(
            menu.itemArray()
                .iter()
                .map(|item| OpenMenuItem {
                    title: item.title().to_string(),
                    enabled: item.isEnabled(),
                    separator: item.isSeparatorItem(),
                })
                .collect(),
        )
    })
    .await
    .flatten()
}

/// Chooses the enabled item at the end of `path` (the titles of the submenus on the way, then its
/// own) in the open menu, which also closes the menu.
pub(crate) async fn choose_menu_item(path: Vec<String>) -> bool {
    on_main(move || {
        let root = OPEN_MENU.with(|open| open.borrow().clone())?;
        let (title, submenus) = path.split_last()?;
        let mut menu = root.clone();
        for submenu in submenus {
            menu = menu
                .itemWithTitle(&NSString::from_str(submenu))
                .filter(|item| item.isEnabled())?
                .submenu()?;
        }
        let item = menu
            .itemWithTitle(&NSString::from_str(title))
            .filter(|item| item.isEnabled())?;
        menu.performActionForItemAtIndex(menu.indexOfItem(&item));
        root.cancelTracking();
        Some(())
    })
    .await
    .flatten()
    .is_some()
}
