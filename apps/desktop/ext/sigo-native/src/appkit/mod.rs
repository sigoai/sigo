//! Designated macOS AppKit unsafe quarantine module for `sigo-native` (ADR-0079, ADR-0087).
//!
//! Native macOS views (`sigo.pane`, `sigo.input`, `sigo.webview`) register here. Only modules
//! under `src/appkit/` (and designated AppKit surface modules) may contain `unsafe` code.

pub mod divider;
pub mod pane;

use nsh_platform_macos::Components;

/// Registers Sigo-owned native AppKit components with the NSH macOS backend.
pub fn register(components: &Components) {
    pane::register(components);
    divider::register(components);
}

/// Gracefully joins background GPU submitter threads owned by AppKit pane surfaces.
pub fn shutdown() {
    pane::GpuContext::shutdown_global();
}
