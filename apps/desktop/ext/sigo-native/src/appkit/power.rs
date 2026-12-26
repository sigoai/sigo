//! macOS sleep/wake notification observer feeding `NSWorkspace` transitions into
//! [`PowerEvents`] (ADR-0093, SIGO-1142).

use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};

use block2::RcBlock;
use nsh_platform_macos::objc2_app_kit::{
    NSWorkspace, NSWorkspaceDidWakeNotification, NSWorkspaceWillSleepNotification,
};
use nsh_platform_macos::objc2_foundation::{NSNotification, NSOperationQueue};
use sigo_environment_client::CorePowerEvent;

use sigo_environment_client::PowerEvents;

static OBSERVER_INSTALLED: AtomicBool = AtomicBool::new(false);

/// Installs one process-lifetime `NSWorkspace` sleep/wake observer that publishes to
/// `events`.
///
/// The notification center retains the observers and their blocks until they are removed, which
/// never happens.
pub(crate) fn observe_system_power(events: PowerEvents) {
    if OBSERVER_INSTALLED.swap(true, Ordering::AcqRel) {
        return;
    }
    let workspace = NSWorkspace::sharedWorkspace();
    let center = workspace.notificationCenter();
    let queue = NSOperationQueue::mainQueue();
    let sleep_events = events.clone();
    let sleep_block = RcBlock::new(move |_notification: NonNull<NSNotification>| {
        sleep_events.publish(CorePowerEvent::Suspend);
    });
    let wake_block = RcBlock::new(move |_notification: NonNull<NSNotification>| {
        events.publish(CorePowerEvent::Resume);
    });
    // The center retains each observer until it is removed, so the returned tokens can be dropped.
    // SAFETY: the name is an immutable framework constant; the center copies the block, which only
    // sends on a Tokio channel.
    let _ = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(NSWorkspaceWillSleepNotification),
            None,
            Some(&queue),
            &sleep_block,
        )
    };
    // SAFETY: as above, for the wake notification.
    let _ = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(NSWorkspaceDidWakeNotification),
            None,
            Some(&queue),
            &wake_block,
        )
    };
}
