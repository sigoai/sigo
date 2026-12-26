//! macOS sources of Desktop Handoff presence: screen lock notifications and the idle sampler
//! (`DP-051`, SIGO-1195).

use std::time::Duration;

use dispatch2::DispatchQueue;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::NSObject;
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel,
};
use nsh_platform_macos::objc2_foundation::{
    NSDistributedNotificationCenter, NSNotification, NSNotificationSuspensionBehavior,
    NSObjectProtocol, ns_string,
};
use objc2_core_foundation::{CFBoolean, CFDictionary, CFString, CFType};
use objc2_core_graphics::CGSessionCopyCurrentDictionary;
use tokio::sync::mpsc::{self, UnboundedSender};

use crate::appkit::idle::system_idle_seconds;
use sigo_environment_client::PowerEventStream;
use crate::presence::{PresenceSample, PresenceSources, ScreenLockEvent};

/// Connects the presence watch to this Mac. A test that scripts the idle time also gets no lock
/// signal, so the state of the Mac running it cannot change the result.
pub(crate) fn system_sources(power: PowerEventStream) -> PresenceSources {
    let (tx, screen_lock) = mpsc::unbounded_channel();
    #[cfg(feature = "automation")]
    let scripted = crate::appkit::idle::scripted_idle_seconds().is_some();
    #[cfg(not(feature = "automation"))]
    let scripted = false;
    if !scripted {
        observe_screen_lock(tx);
    }
    PresenceSources {
        sample: Box::new(move || {
            let idle = Duration::try_from_secs_f64(system_idle_seconds()).unwrap_or_default();
            PresenceSample::new(idle, !scripted && screen_is_locked())
        }),
        screen_lock,
        power,
    }
}

/// Whether the screen of this login session is locked. The key is absent while it is unlocked.
fn screen_is_locked() -> bool {
    let Some(session) = CGSessionCopyCurrentDictionary() else {
        return false;
    };
    // SAFETY: CoreGraphics documents the session dictionary as CFString keys to CF objects.
    let session: &CFDictionary<CFString, CFType> = unsafe { session.cast_unchecked() };
    session
        .get(&CFString::from_static_str("CGSSessionScreenIsLocked"))
        .and_then(|value| value.downcast::<CFBoolean>().ok())
        .is_some_and(|locked| locked.as_bool())
}

/// Sends every screen lock and unlock of this login session to `tx` for the process lifetime.
fn observe_screen_lock(tx: UnboundedSender<ScreenLockEvent>) {
    DispatchQueue::main().exec_async(move || {
        if let Some(mtm) = MainThreadMarker::new() {
            add_screen_lock_observer(mtm, tx);
        }
    });
}

struct ObserverIvars {
    tx: UnboundedSender<ScreenLockEvent>,
}

define_class!(
    /// Target of the screen lock notifications.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = ObserverIvars]
    #[name = "SigoDesktopScreenLockObserver"]
    struct ScreenLockObserver;

    unsafe impl NSObjectProtocol for ScreenLockObserver {}

    impl ScreenLockObserver {
        #[unsafe(method(screenLocked:))]
        fn screen_locked(&self, _notification: &NSNotification) {
            let _ = self.ivars().tx.send(ScreenLockEvent::Locked);
        }

        #[unsafe(method(screenUnlocked:))]
        fn screen_unlocked(&self, _notification: &NSNotification) {
            let _ = self.ivars().tx.send(ScreenLockEvent::Unlocked);
        }
    }
);

fn add_screen_lock_observer(mtm: MainThreadMarker, tx: UnboundedSender<ScreenLockEvent>) {
    let observer = ScreenLockObserver::alloc(mtm).set_ivars(ObserverIvars { tx });
    // SAFETY: `NSObject`'s designated initializer.
    let observer: Retained<ScreenLockObserver> = unsafe { msg_send![super(observer), init] };
    let center = NSDistributedNotificationCenter::defaultCenter();
    for (selector, name) in [
        (sel!(screenLocked:), ns_string!("com.apple.screenIsLocked")),
        (
            sel!(screenUnlocked:),
            ns_string!("com.apple.screenIsUnlocked"),
        ),
    ] {
        // AppKit suspends distributed notifications while the app is inactive, which is when the
        // screen usually locks, so ask for immediate delivery.
        // SAFETY: both selectors take one `NSNotification`, and the observer is never freed.
        unsafe {
            center.addObserver_selector_name_object_suspensionBehavior(
                &observer,
                selector,
                Some(name),
                None,
                NSNotificationSuspensionBehavior::DeliverImmediately,
            );
        }
    }
    // The center does not retain its observers; this one lives as long as the process.
    let _ = Retained::into_raw(observer);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_lock_state_is_readable() {
        // The value depends on the Mac running the test; reading it must not trap.
        let _ = screen_is_locked();
    }
}
