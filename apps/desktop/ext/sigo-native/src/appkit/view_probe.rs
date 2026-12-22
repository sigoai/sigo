//! Reads and presses NSH views by `testID` for packaged automation tests, through the same
//! `NSAccessibility` attributes and press action that `VoiceOver` uses.

use dispatch2::DispatchQueue;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2_app_kit::{NSAccessibility, NSApplication, NSView};
use nsh_platform_macos::objc2_foundation::NSString;
use serde_json::{Value, json};
use tokio::sync::oneshot;

/// Returns `{ label, text }` of the view named `test_id`, or null when no window shows it.
/// `text` joins the static texts inside the view in tree order.
pub(crate) async fn read(test_id: String) -> Value {
    on_view(test_id, |view| {
        let mut text = Vec::new();
        collect_text(view, &mut text);
        json!({
            "label": view.accessibilityLabel().map(|label| label.to_string()),
            "text": text.join("\n"),
        })
    })
    .await
    .unwrap_or(Value::Null)
}

/// Presses the view named `test_id`. Returns false when it is not shown or takes no press.
pub(crate) async fn press(test_id: String) -> bool {
    on_view(test_id, NSAccessibility::accessibilityPerformPress)
        .await
        .unwrap_or(false)
}

async fn on_view<T: Send + 'static>(
    test_id: String,
    act: impl FnOnce(&NSView) -> T + Send + 'static,
) -> Option<T> {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let app = NSApplication::sharedApplication(super::require_main_thread());
        let view = app
            .windows()
            .iter()
            .filter_map(|window| window.contentView())
            .find_map(|root| find(&root, &test_id));
        let _ = tx.send(view.map(|view| act(&view)));
    });
    rx.await.ok().flatten()
}

fn find(view: &NSView, test_id: &str) -> Option<Retained<NSView>> {
    if view.isHiddenOrHasHiddenAncestor() {
        return None;
    }
    for child in &view.subviews() {
        let named = child
            .accessibilityIdentifier()
            .is_some_and(|id| id.to_string() == test_id);
        if named {
            return Some(child);
        }
        if let Some(found) = find(&child, test_id) {
            return Some(found);
        }
    }
    None
}

/// NSH lists static texts only as accessibility children: they are in no `NSView` hierarchy. A
/// view that folds its content into its name lists none, so its subviews are read instead.
fn collect_text(view: &NSView, out: &mut Vec<String>) {
    if let Some(value) = view
        .accessibilityValue()
        .and_then(|value| value.downcast::<NSString>().ok())
    {
        out.push(value.to_string());
    }
    let children: Vec<_> = view
        .accessibilityChildren()
        .iter()
        .flat_map(|children| children.iter())
        .filter_map(|child| child.downcast::<NSView>().ok())
        .collect();
    if children.is_empty() {
        for child in &view.subviews() {
            collect_text(&child, out);
        }
    } else {
        for child in &children {
            collect_text(child, out);
        }
    }
}
