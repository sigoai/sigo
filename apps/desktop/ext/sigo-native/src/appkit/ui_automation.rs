//! Test-only pointer, text and context-menu input for NSH views (`sigo.automation.v1`, SIGO-1205).
//!
//! NSH puts each `testID` on its `NSView` as the accessibility identifier. A click is a real
//! `NSEvent` sent through the window, so hit testing, overlays and disabled state all apply. A
//! context menu choice goes through the open `NSMenu`, not through the recorded menu model.

use std::cell::{Cell, RefCell};
use std::ptr::NonNull;
use std::time::Duration;

use block2::RcBlock;
use dispatch2::DispatchQueue;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::AnyObject;
use nsh_platform_macos::objc2::{msg_send, sel};
use nsh_platform_macos::objc2_app_kit::{
    NSAccessibility, NSApplication, NSEvent, NSEventModifierFlags, NSEventType, NSMenu,
    NSMenuDidBeginTrackingNotification, NSMenuDidEndTrackingNotification, NSView, NSWindow,
};
use nsh_platform_macos::objc2_foundation::{
    NSNotification, NSNotificationCenter, NSNotificationName, NSPoint, NSProcessInfo, NSRange,
    NSString,
};
use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

/// A nonempty NSH accessibility identifier, preserved exactly for native lookups.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String")]
pub(crate) struct TestSelector(String);

impl TryFrom<String> for TestSelector {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if value.is_empty() {
            return Err("Choose a visible element and try again.");
        }
        Ok(Self(value))
    }
}

impl std::str::FromStr for TestSelector {
    type Err = &'static str;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::try_from(value.to_owned())
    }
}

const SETTLE_INTERVAL: Duration = Duration::from_millis(100);
const SETTLE_SAMPLES: usize = 20;

thread_local! {
    static OPEN_MENU: RefCell<Option<Retained<NSMenu>>> = const { RefCell::new(None) };
    static OBSERVING: Cell<bool> = const { Cell::new(false) };
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum MouseButton {
    #[default]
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

fn observe_menus() {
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

fn find_view(view: &NSView, test_id: &TestSelector) -> Option<Retained<NSView>> {
    if view.isHidden() {
        return None;
    }
    view.subviews().iter().find_map(|child| {
        let matches = child
            .accessibilityIdentifier()
            .is_some_and(|id| id.to_string() == test_id.0);
        if matches && !child.isHidden() {
            return Some(child);
        }
        find_view(&child, test_id)
    })
}

pub(super) fn view_with_test_id(test_id: &TestSelector) -> Option<Retained<NSView>> {
    NSApplication::sharedApplication(super::require_main_thread())
        .windows()
        .iter()
        .filter(|window| window.isVisible())
        .find_map(|window| find_view(&*window.contentView()?, test_id))
}

fn collect_ids(view: &NSView, ids: &mut Vec<TestSelector>) {
    for child in view.subviews().iter().filter(|child| !child.isHidden()) {
        ids.extend(
            child
                .accessibilityIdentifier()
                .and_then(|id| TestSelector::try_from(id.to_string()).ok()),
        );
        collect_ids(&child, ids);
    }
}

/// The `testID` of every view that visible windows show.
pub(crate) async fn visible_ids() -> Vec<TestSelector> {
    on_main(|| {
        let mut ids = Vec::new();
        for window in &NSApplication::sharedApplication(super::require_main_thread()).windows() {
            if let Some(content) = window.contentView().filter(|_| window.isVisible()) {
                collect_ids(&content, &mut ids);
            }
        }
        ids
    })
    .await
    .unwrap_or_default()
}

/// The accessibility label of the view with `test_id`, or `None` when no window shows it.
pub(crate) async fn label(test_id: TestSelector) -> Option<String> {
    on_main(move || {
        Some(
            view_with_test_id(&test_id)?
                .accessibilityLabel()?
                .to_string(),
        )
    })
    .await
    .flatten()
}

/// The center of the view with `test_id`, in window coordinates.
fn center(view: &NSView) -> NSPoint {
    view.convertPoint_toView(center_of(view), None)
}

/// The center of `view`, in its own coordinates.
pub(in crate::appkit) fn center_of(view: &NSView) -> NSPoint {
    let bounds = view.bounds();
    NSPoint::new(
        bounds.origin.x + bounds.size.width / 2.0,
        bounds.origin.y + bounds.size.height / 2.0,
    )
}

/// One press or release of a mouse button at `point`, in the coordinates of `window`.
pub(in crate::appkit) fn mouse_event(
    kind: NSEventType,
    window: &NSWindow,
    point: NSPoint,
    modifiers: NSEventModifierFlags,
) -> Option<Retained<NSEvent>> {
    NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        kind,
        point,
        modifiers,
        NSProcessInfo::processInfo().systemUptime(),
        window.windowNumber(),
        None,
        0,
        1,
        1.0,
    )
}

/// Waits until the view with `test_id` stops moving: a click on a dialog that is still opening
/// lands on its backdrop and dismisses it. Returns `false` when no window shows the view.
async fn settled(test_id: &TestSelector) -> bool {
    let mut last = None;
    for _ in 0..SETTLE_SAMPLES {
        let id = test_id.clone();
        let at = on_main(move || Some(center(&*view_with_test_id(&id)?)))
            .await
            .flatten();
        if at.is_none() || at == last {
            return at.is_some();
        }
        last = at;
        tokio::time::sleep(SETTLE_INTERVAL).await;
    }
    true
}

/// The point `from_top_left` of the top left corner of `view`, in window coordinates.
fn point_in(view: &NSView, (x, y): (f64, f64)) -> NSPoint {
    let bounds = view.bounds();
    let y = if view.isFlipped() {
        bounds.origin.y + y
    } else {
        bounds.origin.y + bounds.size.height - y
    };
    view.convertPoint_toView(NSPoint::new(bounds.origin.x + x, y), None)
}

/// The parameters of `test.window.clickElement`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClickParams {
    test_id: TestSelector,
    #[serde(default)]
    button: MouseButton,
    /// `[x, y]` from the top left corner of the view; its center without it.
    #[serde(default)]
    at: Option<(f64, f64)>,
}

/// Clicks the view with `test_id`: its center, or `at` from its top left corner. Returns `false` when no window shows it. NSH picks
/// the pressed view itself, so a view under a dialog does not get the click.
pub(crate) async fn click(params: ClickParams, modifiers: NSEventModifierFlags) -> bool {
    let ClickParams {
        test_id,
        button,
        at,
    } = params;
    if !settled(&test_id).await {
        return false;
    }
    on_main(move || {
        observe_menus();
        let view = view_with_test_id(&test_id)?;
        let window = view.window()?;
        let kinds = match button {
            MouseButton::Left => [NSEventType::LeftMouseDown, NSEventType::LeftMouseUp],
            MouseButton::Right => [NSEventType::RightMouseDown, NSEventType::RightMouseUp],
        };
        for kind in kinds {
            let point = at.map_or_else(|| center(&view), |at| point_in(&view, at));
            let event = mouse_event(kind, &window, point, modifiers)?;
            // Posted, not sent: a text field tracks the mouse until it reads the release from the
            // application's queue. `NSApplication` then dispatches the event, so event monitors see
            // it as they see a user's.
            NSApplication::sharedApplication(super::require_main_thread())
                .postEvent_atStart(&event, false);
        }
        Some(())
    })
    .await
    .flatten()
    .is_some()
}

/// Presses a key in the window that shows the view with `test_id`, the way a person does. Returns
/// `false` when no window shows it.
pub(crate) async fn press_key(
    test_id: TestSelector,
    text: String,
    key_code: u16,
    modifiers: NSEventModifierFlags,
) -> bool {
    send_key(test_id, NSEventType::KeyDown, text, key_code, modifiers).await
}

/// Changes the modifier keys held in that window to `modifiers`.
pub(crate) async fn change_modifiers(
    test_id: TestSelector,
    modifiers: NSEventModifierFlags,
) -> bool {
    /// The left Command key.
    const KEY_CODE: u16 = 55;
    let kind = NSEventType::FlagsChanged;
    send_key(test_id, kind, String::new(), KEY_CODE, modifiers).await
}

async fn send_key(
    test_id: TestSelector,
    kind: NSEventType,
    text: String,
    key_code: u16,
    modifiers: NSEventModifierFlags,
) -> bool {
    on_main(move || {
        let window = view_with_test_id(&test_id)?.window()?;
        let event = super::pane::automation::key_event(
            kind,
            &text,
            modifiers,
            window.windowNumber(),
            key_code,
            false,
        )?;
        // NSH's key monitor sees what the application sends.
        NSApplication::sharedApplication(super::require_main_thread()).sendEvent(&event);
        Some(())
    })
    .await
    .flatten()
    .is_some()
}

/// Commits `text` to the input with `test_id`. Returns `false` when it does not have the focus:
/// terminal panes accept text too.
pub(crate) async fn insert_text(test_id: TestSelector, text: String) -> bool {
    on_main(move || {
        let input = view_with_test_id(&test_id)?;
        let responder = input.window()?.firstResponder()?;
        if !responder.downcast_ref::<NSView>()?.isDescendantOf(&input) {
            return None;
        }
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

#[cfg(test)]
mod tests {
    use super::TestSelector;

    #[test]
    fn preserves_nsh_selectors_in_automation_json() {
        let raw = r#""pane:中文/42""#;
        let selector: TestSelector = serde_json::from_str(raw).unwrap();
        assert_eq!(serde_json::to_string(&selector).unwrap(), raw);
        assert!(serde_json::from_str::<TestSelector>(r#""""#).is_err());
    }
}
