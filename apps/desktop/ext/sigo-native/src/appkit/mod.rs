//! Designated macOS AppKit unsafe quarantine module for `sigo-native` (ADR-0079, ADR-0087).
//!
//! Native macOS views (`sigo.pane`, `sigo.input`, `sigo.webview`) register here. Only modules
//! under `src/appkit/` (and designated AppKit surface modules) may contain `unsafe` code.

pub(crate) mod divider;
pub(crate) mod glyph_cache;
pub(crate) mod pane;
pub(crate) mod pane_edit;
pub(crate) mod power;
#[cfg(feature = "automation")]
pub(crate) mod screenshot;
#[cfg(feature = "automation")]
pub(crate) mod ui_automation;
pub(crate) mod webview;
#[cfg(any(feature = "automation", test))]
pub(crate) mod window_placement;

use nsh_platform_macos::Components;
use nsh_platform_macos::objc2::MainThreadMarker;
use nsh_platform_macos::objc2_app_kit::NSWorkspace;
use nsh_platform_macos::objc2_foundation::NSString;

/// Verifies we are on the macOS AppKit main thread without forging a `MainThreadMarker`.
#[expect(
    clippy::expect_used,
    reason = "AppKit NativeComponent factories require the macOS main thread; panicking prevents UB"
)]
pub(crate) fn require_main_thread() -> MainThreadMarker {
    MainThreadMarker::new().expect("AppKit view must be constructed on the main thread")
}

/// Registers Sigo-owned native AppKit components with the NSH macOS backend.
pub(crate) fn register(components: &Components) {
    pane::register(components);
    pane_edit::register(components);
    divider::register(components);
    webview::register(components);
}

/// The system's Reduce transparency setting, as it is now.
pub(crate) fn reduce_transparency() -> bool {
    NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceTransparency()
}

/// Whether Finder shows this folder as one item, such as an app bundle.
pub(crate) fn is_file_package(path: &std::path::Path) -> bool {
    NSWorkspace::sharedWorkspace().isFilePackageAtPath(&NSString::from_str(&path.to_string_lossy()))
}

/// Gracefully joins background GPU submitter and glyph cache worker threads and disables Secure
/// Keyboard Entry on shutdown.
pub(crate) fn shutdown() {
    pane::secure_input::disable_if_active();
    pane::GpuContext::shutdown_global();
    glyph_cache::AsyncGlyphCache::shutdown_global();
}
