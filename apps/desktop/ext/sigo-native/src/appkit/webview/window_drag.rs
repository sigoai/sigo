//! Moves the window by the empty part of a page's title rows (decision 0168).
//!
//! NSH moves a window by what it draws itself, and a page covers that. So the page says when a
//! press on its top strip is not on a control, and `AppKit` moves the window as its title bar does.

use nsh_platform_macos::objc2::MainThreadMarker;
use nsh_platform_macos::objc2_app_kit::{NSApplication, NSEvent, NSEventType, NSWindow};
use nsh_platform_macos::objc2_foundation::{NSUserDefaults, ns_string};

/// `WKScriptMessageHandler` name registered on `WKUserContentController`.
pub(super) const WINDOW_DRAG_HANDLER_NAME: &str = "sigoWindowDrag";

/// Attribute of the page's root while its title rows are at the top of the window.
pub(super) const TITLE_ROW_ATTRIBUTE: &str = "data-sigo-title-row";

/// Document-start script. The strip is the 8px gap and the 44px title row of a card.
///
/// The press starts a drag only once it has moved, so a click still reaches the page.
pub(super) fn window_drag_script() -> String {
    format!(
        r#";(() => {{
  if (window !== window.top) return;
  const STRIP = 52;
  const SLOP = 3;
  const CONTROL = 'a, button, input, textarea, select, label, summary, iframe, [contenteditable], [draggable="true"], [tabindex]:not([tabindex="-1"]), [role="button"], [role="tab"], [role="menu"], [role="listbox"], [role="separator"], [role="slider"], [role="dialog"], [role="alertdialog"]';
  const say = (what) => window.webkit?.messageHandlers?.{WINDOW_DRAG_HANDLER_NAME}?.postMessage(what);
  const onTitleRow = (event) =>
    event.button === 0 &&
    !event.ctrlKey &&
    event.clientY < STRIP &&
    document.documentElement.hasAttribute('{TITLE_ROW_ATTRIBUTE}') &&
    event.target instanceof Element &&
    !event.target.closest(CONTROL);
  let press = null;
  const listen = (type, run) => window.addEventListener(type, run, true);
  listen('mousedown', (event) => {{
    press = onTitleRow(event) ? {{ x: event.clientX, y: event.clientY }} : null;
  }});
  listen('mousemove', (event) => {{
    if (!press) return;
    if (!(event.buttons & 1)) {{ press = null; return; }}
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < SLOP) return;
    press = null;
    say('drag');
  }});
  listen('mouseup', () => {{ press = null; }});
  listen('selectstart', (event) => {{ if (press) event.preventDefault(); }});
  listen('dblclick', (event) => {{ if (onTitleRow(event)) say('doubleClick'); }});
}})();"#
    )
}

/// Does what a title bar does with the press the page reported. Any other message is ignored.
pub(super) fn act(what: &str, window: &NSWindow, mtm: MainThreadMarker) {
    match what {
        "drag" => {
            // The mouse may be up by the time the page's message is here.
            if NSEvent::pressedMouseButtons() & 1 == 0 {
                return;
            }
            let Some(event) = NSApplication::sharedApplication(mtm).currentEvent() else {
                return;
            };
            if matches!(
                event.r#type(),
                NSEventType::LeftMouseDown | NSEventType::LeftMouseDragged
            ) {
                window.performWindowDragWithEvent(&event);
            }
        }
        "doubleClick" => {
            let action = NSUserDefaults::standardUserDefaults()
                .stringForKey(ns_string!("AppleActionOnDoubleClick"))
                .map(|action| action.to_string());
            match action.as_deref() {
                Some("Minimize") => window.miniaturize(None),
                Some("None") => {}
                _ => window.zoom(None),
            }
        }
        _ => {}
    }
}
