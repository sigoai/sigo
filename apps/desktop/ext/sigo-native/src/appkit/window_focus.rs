//! macOS source of [`WindowForeground`]: whether the workbench window is in front of the user
//! (SIGO-1202).

use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};

use block2::RcBlock;
use dispatch2::DispatchQueue;
use nsh_platform_macos::objc2::MainThreadMarker;
use nsh_platform_macos::objc2_app_kit::{
    NSApplication, NSApplicationDidBecomeActiveNotification,
    NSApplicationDidResignActiveNotification, NSWindowDidBecomeKeyNotification,
    NSWindowDidChangeOcclusionStateNotification, NSWindowDidResignKeyNotification,
    NSWindowOcclusionState, NSWindowStyleMask,
};
use nsh_platform_macos::objc2_foundation::{NSNotification, NSNotificationCenter};

use sigo_environment_client::WindowForeground;

static OBSERVER_INSTALLED: AtomicBool = AtomicBool::new(false);

/// Publishes the focus and occlusion of the workbench window to `foreground` for the process
/// lifetime. Later calls do nothing.
pub(crate) fn observe_window_foreground(foreground: WindowForeground) {
    if OBSERVER_INSTALLED.swap(true, Ordering::AcqRel) {
        return;
    }
    DispatchQueue::main().exec_async(move || {
        publish(&foreground);
        // SAFETY: the names are immutable framework constants.
        let names = unsafe {
            [
                NSWindowDidBecomeKeyNotification,
                NSWindowDidResignKeyNotification,
                NSApplicationDidBecomeActiveNotification,
                NSApplicationDidResignActiveNotification,
                NSWindowDidChangeOcclusionStateNotification,
            ]
        };
        let block =
            RcBlock::new(move |_notification: NonNull<NSNotification>| publish(&foreground));
        for name in names {
            // The center retains each observer until it is removed, which never happens.
            // SAFETY: the center copies the block, which runs on the posting (main) thread because
            // there is no queue, and reads AppKit only behind a `MainThreadMarker`.
            let _ =
                unsafe {
                    NSNotificationCenter::defaultCenter()
                        .addObserverForName_object_queue_usingBlock(Some(name), None, None, &block)
                };
        }
    });
}

fn publish(foreground: &WindowForeground) {
    if let Some(mtm) = MainThreadMarker::new() {
        foreground.set(workbench_is_in_front(mtm));
    }
}

fn workbench_is_in_front(mtm: MainThreadMarker) -> bool {
    let app = NSApplication::sharedApplication(mtm);
    app.isActive()
        && app.keyWindow().is_some_and(|window| {
            is_workbench_style(window.styleMask())
                && window
                    .occlusionState()
                    .contains(NSWindowOcclusionState::Visible)
        })
}

/// Only the workbench window can be minimized: Settings, alerts and popups cannot. The mask keeps
/// the flag in full screen, where the button itself is disabled.
fn is_workbench_style(style: NSWindowStyleMask) -> bool {
    style.contains(NSWindowStyleMask::Titled | NSWindowStyleMask::Miniaturizable)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_titled_window_that_can_be_minimized_is_the_workbench() {
        let settings = NSWindowStyleMask::Titled | NSWindowStyleMask::Closable;
        assert!(!is_workbench_style(settings));
        assert!(!is_workbench_style(NSWindowStyleMask::Borderless));
        let workbench = settings | NSWindowStyleMask::Miniaturizable;
        assert!(is_workbench_style(workbench));
        assert!(is_workbench_style(
            workbench | NSWindowStyleMask::FullScreen
        ));
    }
}
