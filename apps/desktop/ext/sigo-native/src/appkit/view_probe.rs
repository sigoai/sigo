//! Reads what NSH views show, through the `NSAccessibility` attributes `VoiceOver` uses, for
//! packaged automation tests.

use dispatch2::DispatchQueue;
use nsh_platform_macos::objc2_app_kit::{NSAccessibility, NSApplication, NSView};
use nsh_platform_macos::objc2_foundation::NSString;
use tokio::sync::oneshot;

use super::pane::automation::find_element;

/// Joins the static texts inside the shell element with this `testID`, in reading order. `None`
/// when no window shows it.
pub(crate) async fn element_text(test_id: String) -> Option<String> {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let app = NSApplication::sharedApplication(super::require_main_thread());
        let text = app
            .windows()
            .iter()
            .find_map(|window| find_element(window.contentView()?, &test_id))
            .map(|view| {
                let mut out = Vec::new();
                collect_text(&view, &mut out);
                out.join("\n")
            });
        let _ = tx.send(text);
    });
    rx.await.ok().flatten()
}

/// NSH lists static texts only as accessibility children: they are in no `NSView` hierarchy. A
/// view that takes presses folds its content into its label and lists none.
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
    if !children.is_empty() {
        for child in &children {
            collect_text(child, out);
        }
    } else if let Some(label) = view.accessibilityLabel() {
        out.push(label.to_string());
    } else {
        for child in &view.subviews() {
            collect_text(&child, out);
        }
    }
}
