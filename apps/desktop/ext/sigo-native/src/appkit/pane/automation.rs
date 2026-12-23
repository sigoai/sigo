//! AppKit input injection for packaged automation tests.

use dispatch2::DispatchQueue;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::ProtocolObject;
use nsh_platform_macos::objc2::sel;
use nsh_platform_macos::objc2_app_kit::{
    NSAccessibility, NSApplication, NSEvent, NSEventModifierFlags, NSEventType, NSPasteboard,
    NSPasteboardItem, NSPasteboardWriting, NSResponder, NSTextView, NSView,
};
use nsh_platform_macos::objc2_foundation::{
    NSArray, NSData, NSPoint, NSProcessInfo, NSString, NSURL,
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
    repeat: bool,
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
        repeat,
        key_code,
    )
}

/// Sends a test keystroke through AppKit to the window's current responder, which must be
/// `expected_pane`: a pane ID, `"webview"`, or `"textInput"` for a field of the shell.
pub(crate) async fn send_window_key(
    window_pane_id: String,
    text: String,
    key_code: u16,
    expected_pane: String,
    modifiers: NSEventModifierFlags,
    repeat: bool,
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
                    crate::appkit::webview::contains_responder(first_responder.clone())
                        .then(|| String::from("webview"))
                })
                .or_else(|| {
                    first_responder
                        .downcast_ref::<NSTextView>()
                        .map(|_| String::from("textInput"))
                })
                .unwrap_or_else(|| String::from("shell"));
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
                repeat,
            )?;
            let app = NSApplication::sharedApplication(crate::appkit::require_main_thread());
            // The application runs NSH's key monitor, which owns the shell's key bindings, before the
            // window sees a key.
            if command || through_application || window.isKeyWindow() {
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
                    false,
                )?;
                app.sendEvent(&release);
            }
            Some(focused)
        })();
        let _ = tx.send(result);
    });
    rx.await.ok().flatten()
}

/// Whether the application menu item at `path` is enabled, or `None` when there is none. A chosen
/// item runs its action as a click on it does.
pub(crate) async fn application_menu_item(path: Vec<String>, choose: bool) -> Option<bool> {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let enabled = (|| {
            let app = NSApplication::sharedApplication(crate::appkit::require_main_thread());
            let mut menu = app.mainMenu()?;
            let (title, parents) = path.split_last()?;
            for parent in parents {
                menu = menu.itemWithTitle(&NSString::from_str(parent))?.submenu()?;
            }
            menu.update();
            let item = menu.itemWithTitle(&NSString::from_str(title))?;
            let enabled = item.isEnabled();
            if choose && enabled {
                menu.performActionForItemAtIndex(menu.indexOfItem(&item));
            }
            Some(enabled)
        })();
        let _ = tx.send(enabled);
    });
    rx.await.ok().flatten()
}

/// Sends a left click through the window at a point in `view`, so AppKit hit-tests it as it does a
/// user's click.
pub(crate) fn send_click(
    view: &NSView,
    at: NSPoint,
    modifiers: NSEventModifierFlags,
) -> Option<()> {
    deliver_click(view, at, modifiers, false)
}

/// Like [`send_click`]. `through_application` sends the events through `NSApplication`, where event
/// monitors see them as they see a user's.
fn deliver_click(
    view: &NSView,
    at: NSPoint,
    modifiers: NSEventModifierFlags,
    through_application: bool,
) -> Option<()> {
    let window = view.window()?;
    let point = view.convertPoint_toView(at, None);
    for kind in [NSEventType::LeftMouseDown, NSEventType::LeftMouseUp] {
        let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            kind,
            point,
            modifiers,
            NSProcessInfo::processInfo().systemUptime(),
            window.windowNumber(),
            None,
            0,
            1,
            1.0,
        )?;
        if through_application {
            NSApplication::sharedApplication(crate::appkit::require_main_thread())
                .sendEvent(&event);
        } else {
            window.sendEvent(&event);
        }
    }
    Some(())
}

fn center(view: &NSView) -> NSPoint {
    let bounds = view.bounds();
    NSPoint::new(
        bounds.origin.x + bounds.size.width / 2.0,
        bounds.origin.y + bounds.size.height / 2.0,
    )
}

/// Clicks the terminal's content, at the middle of `cell` (column, row) or of the whole pane.
pub(crate) async fn click_terminal(
    pane_id: String,
    cell: Option<(u16, u16)>,
    modifiers: NSEventModifierFlags,
) -> bool {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let view = LIVE_PANE_RESPONDERS.with(|cell| cell.borrow().get(&pane_id).cloned());
        let clicked = (|| {
            let ime = view?;
            // SAFETY: The native terminal container and its children belong to this main thread.
            let container = unsafe { ime.superview() }?;
            let view = container
                .subviews()
                .iter()
                .find_map(|child| child.downcast::<SigoPaneInputView>().ok())?;
            let at = cell.map_or_else(|| center(&view), |(col, row)| view.cell_center(col, row));
            send_click(&view, at, modifiers)
        })()
        .is_some();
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
        crate::appkit::ui_automation::observe_menus();
        let clicked = (|| {
            let app = NSApplication::sharedApplication(crate::appkit::require_main_thread());
            let view = app
                .windows()
                .iter()
                .find_map(|window| find_element(window.contentView()?, &test_id))?;
            deliver_click(
                &view,
                center(&view),
                NSEventModifierFlags::empty(),
                through_application,
            )
        })()
        .is_some();
        let _ = tx.send(clicked);
    });
    rx.await.unwrap_or(false)
}

/// What a test puts on the pasteboard for one paste.
pub(crate) enum PasteContent {
    Text(String),
    /// A bitmap, as a screenshot leaves it.
    Png(Vec<u8>),
    /// The path of a file copied in Finder.
    File(String),
}

/// Pastes `content` into the text input with this `testID`, focused as the user's paste finds it.
/// A click would not do: a text view's `mouseDown:` keeps the main thread until the mouse is up.
/// The general pasteboard is the only one an input reads, so its items are put back before this
/// main-thread turn ends.
pub(crate) async fn paste(test_id: String, content: PasteContent) -> bool {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let pasted = (|| {
            let app = NSApplication::sharedApplication(crate::appkit::require_main_thread());
            let input = app
                .windows()
                .iter()
                .find_map(|window| find_element(window.contentView()?, &test_id))
                .and_then(find_text_view)?;
            if !input.window()?.makeFirstResponder(Some(&input)) {
                return None;
            }
            let item = NSPasteboardItem::new();
            match content {
                PasteContent::Text(text) => item.setString_forType(
                    &NSString::from_str(&text),
                    &NSString::from_str("public.utf8-plain-text"),
                ),
                PasteContent::Png(bytes) => item.setData_forType(
                    &NSData::with_bytes(&bytes),
                    &NSString::from_str("public.png"),
                ),
                PasteContent::File(path) => item.setString_forType(
                    &*NSURL::fileURLWithPath(&NSString::from_str(&path)).absoluteString()?,
                    &NSString::from_str("public.file-url"),
                ),
            };
            let board = NSPasteboard::generalPasteboard();
            let saved = copy_items(&board);
            write_items(&board, &[item]);
            // SAFETY: `paste:` takes an optional sender, and `input` is a live view on the main
            // thread.
            let handled = unsafe { app.sendAction_to_from(sel!(paste:), Some(&input), None) };
            write_items(&board, &saved);
            handled.then_some(())
        })()
        .is_some();
        let _ = tx.send(pasted);
    });
    rx.await.unwrap_or(false)
}

/// The text view that edits `view`, an input or one of the views around it.
fn find_text_view(view: Retained<NSView>) -> Option<Retained<NSTextView>> {
    match view.downcast::<NSTextView>() {
        Ok(text_view) => Some(text_view),
        Err(view) => view.subviews().iter().find_map(find_text_view),
    }
}

/// Copies of the items on `board`: AppKit does not take an item back once it was written.
fn copy_items(board: &NSPasteboard) -> Vec<Retained<NSPasteboardItem>> {
    let Some(items) = board.pasteboardItems() else {
        return Vec::new();
    };
    items
        .iter()
        .map(|item| {
            let copy = NSPasteboardItem::new();
            for kind in &item.types() {
                if let Some(data) = item.dataForType(&kind) {
                    copy.setData_forType(&data, &kind);
                }
            }
            copy
        })
        .collect()
}

fn write_items(board: &NSPasteboard, items: &[Retained<NSPasteboardItem>]) {
    board.clearContents();
    let writers: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> = items
        .iter()
        .map(|item| ProtocolObject::from_retained(item.clone()))
        .collect();
    board.writeObjects(&NSArray::from_retained_slice(&writers));
}
