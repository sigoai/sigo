//! Designated macOS AppKit unsafe quarantine module for `sigo-native` (ADR-0079, ADR-0087).
//!
//! Native macOS views (`sigo.pane`, `sigo.input`, `sigo.webview`) register here. Only modules
//! under `src/appkit/` (and designated AppKit surface modules) may contain `unsafe` code.

pub(crate) mod alert;
pub(crate) mod command_key;
pub(crate) mod divider;
pub(crate) mod glyph_cache;
#[cfg(feature = "automation")]
pub(crate) mod headless;
pub(crate) mod idle;
pub(crate) mod live_preview;
pub(crate) mod live_preview_host;
#[cfg(feature = "test-support")]
pub(crate) mod live_preview_isolation;
pub(crate) mod login_item;
mod login_item_legacy;
pub(crate) mod open_panel;
pub(crate) mod pane;
pub(crate) mod pane_edit;
pub(crate) mod ports;
pub(crate) mod power;
pub(crate) mod presence;
pub(crate) mod resize_keys;
#[cfg(feature = "automation")]
pub(crate) mod screenshot;
#[cfg(feature = "automation")]
pub(crate) mod ui_automation;
#[cfg(feature = "automation")]
pub(crate) mod view_probe;
pub(crate) mod webkit;
pub(crate) mod webview;
pub(crate) mod window_focus;
#[cfg(any(feature = "automation", test))]
pub(crate) mod window_placement;

use nsh_platform_macos::Components;
use nsh_platform_macos::objc2::{AllocAnyThread, MainThreadMarker};
use nsh_platform_macos::objc2_app_kit::{
    NSTrackingArea, NSTrackingAreaOptions, NSView, NSWorkspace,
};
use nsh_platform_macos::objc2_foundation::{NSRect, NSString};

/// Verifies we are on the macOS AppKit main thread without forging a `MainThreadMarker`.
#[expect(
    clippy::expect_used,
    reason = "AppKit NativeComponent factories require the macOS main thread; panicking prevents UB"
)]
pub(crate) fn require_main_thread() -> MainThreadMarker {
    MainThreadMarker::new().expect("AppKit view must be constructed on the main thread")
}

/// Sends `view` pointer moves, entries and exits over its visible part while its window is key.
fn track_pointer(view: &NSView, also: NSTrackingAreaOptions) {
    let options = NSTrackingAreaOptions::MouseEnteredAndExited
        | NSTrackingAreaOptions::MouseMoved
        | NSTrackingAreaOptions::ActiveInKeyWindow
        | NSTrackingAreaOptions::InVisibleRect
        | also;
    // SAFETY: The view owns the tracking area. `NSResponder` implements every pointer callback.
    let tracking = unsafe {
        NSTrackingArea::initWithRect_options_owner_userInfo(
            NSTrackingArea::alloc(),
            NSRect::ZERO,
            options,
            Some(view),
            None,
        )
    };
    view.addTrackingArea(&tracking);
}

/// Registers Sigo-owned native AppKit components with the NSH macOS backend. NSH calls it on the main
/// thread before the app runs, which is also the last moment to listen for the launch.
pub(crate) fn register(components: &Components) {
    login_item::observe_launch();
    let ports = ports::Registration::register();
    pane::register(components, ports.clone());
    pane_edit::register(components);
    divider::register(components, ports.clone());
    resize_keys::install(ports.clone());
    webview::register(components, ports);
    live_preview_host::register(components);
}

/// The system's Reduce transparency setting, as it is now.
pub(crate) fn reduce_transparency() -> bool {
    NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceTransparency()
}

/// Hands a validated Files command to Launch Services on the local file worker.
pub(crate) fn open_local_file(args: &[String]) -> bool {
    let status = std::process::Command::new("/usr/bin/open")
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
    matches!(status, Ok(status) if status.success())
}

/// Whether Finder shows this folder as one item, such as an app bundle.
pub(crate) fn is_file_package(path: &std::path::Path) -> bool {
    NSWorkspace::sharedWorkspace().isFilePackageAtPath(&NSString::from_str(&path.to_string_lossy()))
}

/// Creates the shared Metal device, pipelines, and glyph pool off the main thread while AppKit
/// launches. On the first launch after an install or update Metal compiles the shaders, which takes
/// hundreds of milliseconds. The first pane reports any failure.
#[expect(
    clippy::disallowed_methods,
    reason = "one-shot launch work that must not block the main thread; it ends once the shared GPU context exists"
)]
pub(crate) fn prepare_gpu(runtime: tokio::runtime::Handle) {
    let spawned = std::thread::Builder::new()
        .name(String::from("sigo-gpu-prepare"))
        .spawn(move || {
            pane::set_current_thread_qos(true);
            let _ = pane::GpuContext::global(&runtime);
        });
    if let Err(error) = spawned {
        tracing::warn!(%error, "could not prepare the GPU ahead of the first pane");
    }
}

/// Gracefully joins background GPU submitter and glyph cache worker threads and disables Secure
/// Keyboard Entry on shutdown.
pub(crate) fn shutdown() {
    pane::secure_input::disable_if_active();
    pane::GpuContext::shutdown_global();
    glyph_cache::AsyncGlyphCache::shutdown_global();
}
