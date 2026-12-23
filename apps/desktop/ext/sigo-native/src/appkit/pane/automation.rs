//! AppKit input injection for packaged automation tests.

use dispatch2::DispatchQueue;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2_app_kit::{
    NSAccessibility, NSApplication, NSEvent, NSEventModifierFlags, NSEventType, NSResponder, NSView,
};
use nsh_platform_macos::objc2_foundation::{NSPoint, NSProcessInfo, NSString};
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

/// Queues a key press for an open native menu, which reads the application's event queue itself.
pub(crate) async fn post_menu_key(text: String, key_code: u16) {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let app = NSApplication::sharedApplication(crate::appkit::require_main_thread());
        for kind in [NSEventType::KeyDown, NSEventType::KeyUp] {
            if let Some(event) = key_event(kind, &text, NSEventModifierFlags::empty(), 0, key_code)
            {
                app.postEvent_atStart(&event, false);
            }
        }
        let _ = tx.send(());
    });
    let _ = rx.await;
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
