//! Designated macOS AppKit unsafe quarantine module for `sigo-native` (ADR-0079, ADR-0087).
//!
//! Native macOS views (`sigo.pane`, `sigo.input`, `sigo.webview`) register here. Only modules
//! under `src/appkit/` (and designated AppKit surface modules) may contain `unsafe` code.

pub mod divider;
pub mod glyph_cache;
pub mod pane;
pub mod webview;
pub(crate) mod window_placement;

use nsh_platform_macos::Components;

/// Registers Sigo-owned native AppKit components with the NSH macOS backend.
pub fn register(components: &Components) {
    pane::register(components);
    divider::register(components);
    webview::register(components);
}

/// Gracefully joins background GPU submitter and glyph cache worker threads and disables Secure
/// Keyboard Entry on shutdown.
pub fn shutdown() {
    pane::secure_input::disable_if_active();
    pane::GpuContext::shutdown_global();
    glyph_cache::AsyncGlyphCache::shutdown_global();
}
