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

/// Sends a test keystroke through AppKit to the window's current responder.
pub(crate) async fn send_window_key(
    window_pane_id: String,
    text: String,
    key_code: u16,
    expected_pane: String,
    modifiers: NSEventModifierFlags,
) -> Option<String> {
    let command = modifiers.contains(NSEventModifierFlags::Command);
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let result = (|| {
            let window = LIVE_PANE_RESPONDERS.with(|cell| cell.borrow().get(&window_pane_id)?.window())?;
            let first_responder = window.firstResponder()?;
            let focused = LIVE_PANE_RESPONDERS.with(|cell| {
                cell.borrow().iter().find_map(|(pane_id, view)| {
                    let responder: &NSResponder = view;
                    std::ptr::eq(responder, &raw const *first_responder).then(|| pane_id.clone())
                })
            }).or_else(|| {
                crate::appkit::webview::contains_responder(first_responder).then(|| String::from("webview"))
            })?;
            if focused != expected_pane {
                return None;
            }
            let text = NSString::from_str(&text);
            let event = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
                NSEventType::KeyDown,
                NSPoint::new(0.0, 0.0),
                modifiers,
                NSProcessInfo::processInfo().systemUptime(),
                window.windowNumber(),
                None,
                &text,
                &text,
                false,
                key_code,
            )?;
            if command {
                NSApplication::sharedApplication(crate::appkit::require_main_thread()).sendEvent(&event);
            } else {
                window.sendEvent(&event);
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

/// Reports whether an app window shows an element with this accessibility label.
pub(crate) async fn shows_element(label: String) -> bool {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let _ = tx.send(labeled_view(&label).is_some());
    });
    rx.await.unwrap_or(false)
}

/// Clicks the middle of the element with this accessibility label through the window's own event
/// dispatch, so hit testing decides what receives the press. Returns false when it is absent.
pub(crate) async fn click_element(label: String) -> bool {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let clicked = (|| {
            let view = labeled_view(&label)?;
            let window = view.window()?;
            // NSH reports where the element is on screen, scrolling and transforms included.
            let frame = view.accessibilityFrame();
            let point = window.convertPointFromScreen(NSPoint::new(
                frame.origin.x + frame.size.width / 2.0,
                frame.origin.y + frame.size.height / 2.0,
            ));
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
                window.sendEvent(&event);
            }
            Some(())
        })()
        .is_some();
        let _ = tx.send(clicked);
    });
    rx.await.unwrap_or(false)
}

fn labeled_view(label: &str) -> Option<Retained<NSView>> {
    NSApplication::sharedApplication(crate::appkit::require_main_thread())
        .windows()
        .iter()
        .filter(|window| window.isVisible())
        .find_map(|window| {
            let content = window.contentView()?;
            find_labeled(&content, label)
        })
}

fn find_labeled(view: &NSView, label: &str) -> Option<Retained<NSView>> {
    if view.isHidden() {
        return None;
    }
    view.subviews().iter().find_map(|child| {
        if !child.isHidden()
            && child
                .accessibilityLabel()
                .is_some_and(|text| text.to_string() == label)
        {
            return Some(child);
        }
        find_labeled(&child, label)
    })
}
