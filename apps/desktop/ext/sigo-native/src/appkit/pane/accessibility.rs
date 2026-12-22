//! Native macOS `NSAccessibility` helpers exposing `sigo-vt` terminal text, cursor, and selection
//! directly to VoiceOver and Accessibility Inspector without crossing QuickJS (SIGO-1068, NT-11).

use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2_foundation::{NSRange, NSString};
use sigo_terminal_client::TerminalPane;

/// Accessibility role for the native terminal pane view (`AXTextArea`).
pub(crate) fn ax_role() -> Retained<NSString> {
    NSString::from_str("AXTextArea")
}

/// Accessibility role description (`"Terminal screen"`).
pub(crate) fn ax_role_description() -> Retained<NSString> {
    NSString::from_str("Terminal screen")
}

/// Accessibility label derived from the pane title (or `"Terminal screen"` when untitled).
pub(crate) fn ax_label(pane: Option<&TerminalPane>) -> Retained<NSString> {
    let text = pane
        .and_then(|p| p.accessibility_snapshot().ok())
        .map_or_else(|| String::from("Terminal screen"), |snap| snap.label);
    NSString::from_str(&text)
}

/// Full visible viewport text read directly from `sigo-vt` in Rust (`NT-11`).
pub(crate) fn ax_value(pane: Option<&TerminalPane>) -> Retained<NSString> {
    let text = pane
        .and_then(|p| p.accessibility_snapshot().ok())
        .map_or_else(String::new, |snap| snap.value);
    NSString::from_str(&text)
}

/// Currently selected UTF-8 terminal text.
pub(crate) fn ax_selected_text(pane: Option<&TerminalPane>) -> Retained<NSString> {
    let text = pane
        .and_then(|p| p.accessibility_snapshot().ok())
        .map_or_else(String::new, |snap| snap.selected_text);
    NSString::from_str(&text)
}

/// UTF-16 selected text range (or zero-length caret at the VT cursor).
pub(crate) fn ax_selected_text_range(pane: Option<&TerminalPane>) -> NSRange {
    let (location, length) = pane
        .and_then(|p| p.accessibility_snapshot().ok())
        .map_or((0, 0), |snap| snap.selected_range_utf16);
    NSRange::new(location, length)
}

/// Total UTF-16 character count of the visible terminal text.
pub(crate) fn ax_number_of_characters(pane: Option<&TerminalPane>) -> isize {
    let count = pane
        .and_then(|p| p.accessibility_snapshot().ok())
        .map_or(0, |snap| snap.value.encode_utf16().count());
    isize::try_from(count).unwrap_or(isize::MAX)
}

/// 0-based visible row index of the VT cursor.
pub(crate) fn ax_insertion_point_line_number(pane: Option<&TerminalPane>) -> isize {
    pane.and_then(|p| p.accessibility_snapshot().ok())
        .map_or(0, |snap| {
            isize::try_from(snap.cursor_row).unwrap_or(isize::MAX)
        })
}
