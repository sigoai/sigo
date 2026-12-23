//! AppKit input injection for packaged automation tests.

use std::cell::RefCell;
use std::ptr::NonNull;

use block2::RcBlock;
use dispatch2::DispatchQueue;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{NSObjectProtocol, ProtocolObject};
use nsh_platform_macos::objc2_app_kit::{
    NSAccessibility, NSApplication, NSEvent, NSEventModifierFlags, NSEventType, NSMenu,
    NSMenuDidBeginTrackingNotification, NSResponder, NSView,
};
use nsh_platform_macos::objc2_foundation::{
    NSNotification, NSNotificationCenter, NSPoint, NSProcessInfo, NSString,
};
use serde_json::Value;
use tokio::sync::oneshot;

use super::{LIVE_PANE_RESPONDERS, input::SigoPaneInputView};

/// Reads the held modifiers of a `test.window.keyDown` request.
pub(crate) fn modifiers(params: &Value) -> NSEventModifierFlags {
    [
        ("command", NSEventModifierFlags::Command),
        ("shift", NSEventModifierFlags::Shift),
        ("option", NSEventModifierFlags::Option),
        ("control", NSEventModifierFlags::Control),
    ]
    .into_iter()
    .filter(|(name, _)| params.get(name).and_then(Value::as_bool) == Some(true))
    .fold(NSEventModifierFlags::empty(), |held, (_, flag)| held | flag)
}

fn key_event(
    kind: NSEventType,
    text: &str,
    modifiers: NSEventModifierFlags,
    window_number: isize,
    key_code: u16,
) -> Option<Retained<NSEvent>> {
    let text = NSString::from_str(text);
    NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
        kind,
        NSPoint::new(0.0, 0.0),
        modifiers,
        NSProcessInfo::processInfo().systemUptime(),
        window_number,
        None,
        &text,
        &text,
        false,
        key_code,
    )
}

thread_local! {
    /// The native menu that is open now, and the observer that finds it.
    static OPEN_MENU: RefCell<Option<Retained<NSMenu>>> = const { RefCell::new(None) };
    static MENU_OBSERVER: RefCell<Option<Retained<ProtocolObject<dyn NSObjectProtocol>>>> =
        const { RefCell::new(None) };
}

/// Remembers each native menu as it opens, for [`choose_menu_item`].
fn observe_menus() {
    MENU_OBSERVER.with(|slot| {
        if slot.borrow().is_some() {
            return;
        }
        let opened = RcBlock::new(|notification: NonNull<NSNotification>| {
            // SAFETY: AppKit passes a valid notification for the duration of the call.
            let menu = unsafe { notification.as_ref() }
                .object()
                .and_then(|object| object.downcast::<NSMenu>().ok());
            OPEN_MENU.with(|open| *open.borrow_mut() = menu);
        });
        // SAFETY: AppKit posts the notification on the main thread, where the block's state lives.
        let observer = unsafe {
            NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
                Some(NSMenuDidBeginTrackingNotification),
                None,
                None,
                &opened,
            )
        };
        *slot.borrow_mut() = Some(observer);
    });
}

/// Chooses the item at the end of `path` (the labels of the submenus on the way, then its own) in
/// the native menu that is open, as a click on it does, and closes the menu.
pub(crate) async fn choose_menu_item(path: Vec<String>) -> Result<(), String> {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let result = (|| {
            let root = OPEN_MENU
                .with(|open| open.borrow_mut().take())
                .ok_or("no native menu is open")?;
            let mut menu = root.clone();
            for (depth, label) in path.iter().enumerate() {
                let index = menu.indexOfItemWithTitle(&NSString::from_str(label));
                let item = (index >= 0)
                    .then(|| menu.itemAtIndex(index))
                    .flatten()
                    .ok_or_else(|| format!("the menu has no item {label:?}"))?;
                if !item.isEnabled() {
                    return Err(format!("the menu item {label:?} is disabled"));
                }
                if depth + 1 == path.len() {
                    menu.performActionForItemAtIndex(index);
                } else {
                    menu = item
                        .submenu()
                        .ok_or_else(|| format!("{label:?} opens no submenu"))?;
                }
            }
            root.cancelTracking();
            Ok(())
        })();
        let _ = tx.send(result);
    });
    rx.await
        .unwrap_or_else(|_| Err(String::from("the app closed")))
}

/// Sends a test keystroke through AppKit to the window's current responder.
pub(crate) async fn send_window_key(
    window_pane_id: String,
    text: String,
    key_code: u16,
    expected_pane: String,
    modifiers: NSEventModifierFlags,
    through_application: bool,
) -> Option<String> {
    let command = modifiers.contains(NSEventModifierFlags::Command);
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let result = (|| {
            let window =
                LIVE_PANE_RESPONDERS.with(|cell| cell.borrow().get(&window_pane_id)?.window())?;
            let first_responder = window.firstResponder()?;
            let focused = LIVE_PANE_RESPONDERS
                .with(|cell| {
                    cell.borrow().iter().find_map(|(pane_id, view)| {
                        let responder: &NSResponder = view;
                        std::ptr::eq(responder, &raw const *first_responder)
                            .then(|| pane_id.clone())
                    })
                })
                .or_else(|| {
                    crate::appkit::webview::contains_responder(first_responder)
                        .then(|| String::from("webview"))
                })
                // A text field or another part of the shell; `expected_pane` is empty for it.
                .unwrap_or_default();
            if focused != expected_pane {
                return None;
            }
            let window_number = window.windowNumber();
            let event = key_event(
                NSEventType::KeyDown,
                &text,
                modifiers,
                window_number,
                key_code,
            )?;
            let app = NSApplication::sharedApplication(crate::appkit::require_main_thread());
            if command || through_application {
                app.sendEvent(&event);
            } else {
                window.sendEvent(&event);
            }
            if through_application {
                let release = key_event(
                    NSEventType::KeyUp,
                    &text,
                    modifiers,
                    window_number,
                    key_code,
                )?;
                app.sendEvent(&release);
            }
            Some(focused)
        })();
        let _ = tx.send(result);
    });
    rx.await.ok().flatten()
}

/// Exercises the native terminal pointer responder with a click in its content.
pub(crate) async fn click_terminal(pane_id: String) -> bool {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let view = LIVE_PANE_RESPONDERS.with(|cell| cell.borrow().get(&pane_id).cloned());
        let clicked = (|| {
            let ime = view?;
            // SAFETY: The native terminal container and its children belong to this main thread.
            let container = unsafe { ime.superview() }?;
            let view = container.subviews().iter().find_map(|child| child.downcast::<SigoPaneInputView>().ok())?;
            let window = view.window()?;
            let bounds = view.bounds();
            let center = NSPoint::new(
                bounds.origin.x + bounds.size.width / 2.0,
                bounds.origin.y + bounds.size.height / 2.0,
            );
            let point = view.convertPoint_toView(center, None);
            for kind in [NSEventType::LeftMouseDown, NSEventType::LeftMouseUp] {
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
                if kind == NSEventType::LeftMouseDown {
                    view.mouseDown(&event);
                } else {
                    view.mouseUp(&event);
                }
            }
            Some(())
        })().is_some();
        let _ = tx.send(clicked);
    });
    rx.await.unwrap_or(false)
}

/// Finds the visible view whose `testID` is `test_id`, searching `view` and its descendants.
pub(in crate::appkit) fn find_element(
    view: Retained<NSView>,
    test_id: &str,
) -> Option<Retained<NSView>> {
    if view.isHidden() {
        return None;
    }
    if view
        .accessibilityIdentifier()
        .is_some_and(|id| id.to_string() == test_id)
    {
        return Some(view);
    }
    view.subviews()
        .iter()
        .find_map(|child| find_element(child, test_id))
}

/// The accessibility label of the shell element with this `testID`, or `None` when it is absent.
pub(crate) async fn element_label(test_id: String) -> Option<String> {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let app = NSApplication::sharedApplication(crate::appkit::require_main_thread());
        let label = app
            .windows()
            .iter()
            .find_map(|window| find_element(window.contentView()?, &test_id))
            .and_then(|view| view.accessibilityLabel())
            .map(|label| label.to_string());
        let _ = tx.send(label);
    });
    rx.await.ok().flatten()
}

/// Clicks the center of the shell element with this `testID`. The events go through the window, so
/// AppKit hit-tests them as it does a user's click.
pub(crate) async fn click_element(test_id: String, through_application: bool) -> bool {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        observe_menus();
        let clicked = (|| {
            let app = NSApplication::sharedApplication(crate::appkit::require_main_thread());
            let view = app
                .windows()
                .iter()
                .find_map(|window| find_element(window.contentView()?, &test_id))?;
            let window = view.window()?;
            let bounds = view.bounds();
            let center = NSPoint::new(
                bounds.origin.x + bounds.size.width / 2.0,
                bounds.origin.y + bounds.size.height / 2.0,
            );
            let point = view.convertPoint_toView(center, None);
            for kind in [NSEventType::LeftMouseDown, NSEventType::LeftMouseUp] {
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
                if through_application {
                    app.sendEvent(&event);
                } else {
                    window.sendEvent(&event);
                }
            }
            Some(())
        })()
        .is_some();
        let _ = tx.send(clicked);
    });
    rx.await.unwrap_or(false)
}
