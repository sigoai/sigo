//! macOS sleep/wake notification observer forwarding `NSWorkspace` transitions into the
//! Desktop power monitor (ADR-0093, SIGO-1142).

use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};

use block2::RcBlock;
use nsh_platform_macos::objc2_app_kit::{
    NSWorkspace, NSWorkspaceDidWakeNotification, NSWorkspaceWillSleepNotification,
};
use nsh_platform_macos::objc2_foundation::{NSNotification, NSOperationQueue};
use sigo_environment_client::CorePowerEvent;

static OBSERVER_INSTALLED: AtomicBool = AtomicBool::new(false);

/// Installs one process-lifetime `NSWorkspace` sleep/wake observer that sends events to `tx`.
///
/// The notification center retains the observer and its blocks until process exit; the opaque
/// observer tokens are intentionally kept alive for the process lifetime.
pub(crate) fn observe_system_power(tx: tokio::sync::mpsc::UnboundedSender<CorePowerEvent>) {
    if OBSERVER_INSTALLED.swap(true, Ordering::AcqRel) {
        return;
    }
    let workspace = NSWorkspace::sharedWorkspace();
    let center = workspace.notificationCenter();
    let queue = NSOperationQueue::mainQueue();
    let sleep_tx = tx.clone();
    let sleep_block = RcBlock::new(move |_notification: NonNull<NSNotification>| {
        let _ = sleep_tx.send(CorePowerEvent::Suspend);
    });
    let wake_block = RcBlock::new(move |_notification: NonNull<NSNotification>| {
        let _ = tx.send(CorePowerEvent::Resume);
    });
    // SAFETY: the strings are immutable framework constants; the blocks are copied by the
    // notification center and only send on a Tokio channel. Observer tokens live for the process.
    unsafe {
        let sleep_observer = center.addObserverForName_object_queue_usingBlock(
            Some(NSWorkspaceWillSleepNotification),
            None,
            Some(&queue),
            &sleep_block,
        );
        let wake_observer = center.addObserverForName_object_queue_usingBlock(
            Some(NSWorkspaceDidWakeNotification),
            None,
            Some(&queue),
            &wake_block,
        );
        std::mem::forget(sleep_observer);
        std::mem::forget(wake_observer);
    }
}
