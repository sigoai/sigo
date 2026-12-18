//! Designated macOS AppKit unsafe quarantine module for `sigo-native` (ADR-0079, ADR-0087).
//!
//! Native macOS views (`sigo.pane`, `sigo.input`, `sigo.webview`) register here. Only modules
//! under `src/appkit/` (and designated AppKit surface modules) may contain `unsafe` code.

use nsh_platform_macos::Components;

/// Registers Sigo-owned native AppKit components with the NSH macOS backend.
pub fn register(_components: &Components) {
    // Skeleton stage (SIGO-1046): native pane surface, NSTextInputClient, and WKWebView
    // components register here in SIGO-1049 and SIGO-1053.
}
