//! macOS side of "Start at login" (SIGO-1213): the app's own login item (`SMAppService.mainApp`),
//! whether macOS opened this process as one, and when the app becomes active again.

use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, OnceLock, PoisonError};
use std::time::Duration;

use block2::RcBlock;
use nsh_platform_macos::objc2::rc::{Retained, autoreleasepool};
use nsh_platform_macos::objc2::runtime::{AnyClass, AnyObject};
use nsh_platform_macos::objc2::{MainThreadMarker, msg_send};
use nsh_platform_macos::objc2_app_kit::{
    NSApplicationDidBecomeActiveNotification, NSApplicationDidFinishLaunchingNotification,
};
use nsh_platform_macos::objc2_foundation::{NSError, NSNotification, NSNotificationCenter};

use sigo_desktop_supervisor::login_item::{LoginItemError, LoginItemPort, LoginItemStatus};

/// The login item of the installed app.
pub(crate) struct SystemLoginItem;

impl LoginItemPort for SystemLoginItem {
    fn status(&self) -> LoginItemStatus {
        status()
    }

    fn set(&self, enabled: bool) -> Result<(), LoginItemError> {
        set(enabled)
    }

    fn open_system_settings(&self) {
        open_system_settings();
    }

    fn remove_legacy_item(&self) -> Result<u32, LoginItemError> {
        if !in_app_bundle() {
            return Err(LoginItemError::NotInAppBundle);
        }
        crate::appkit::login_item_legacy::remove_system_events_item()
    }
}

// `SMAppServiceStatus` (`SMAppService.h`).
const SM_NOT_REGISTERED: isize = 0;
const SM_ENABLED: isize = 1;
const SM_REQUIRES_APPROVAL: isize = 2;

// Apple event codes (`AppleEvents.h`, `AERegistry.h`).
const CORE_EVENT_CLASS: u32 = u32::from_be_bytes(*b"aevt");
const OPEN_APPLICATION: u32 = u32::from_be_bytes(*b"oapp");
const PROP_DATA: u32 = u32::from_be_bytes(*b"prdt");
const LAUNCHED_AS_LOGIN_ITEM: u32 = u32::from_be_bytes(*b"lgit");

/// How long startup waits for the launch event. AppKit handles it right as the engine starts, so
/// this only bounds a launch that never finishes; that one opens its window.
const LAUNCH_EVENT_TIMEOUT: Duration = Duration::from_secs(2);

fn status_of(status: isize) -> LoginItemStatus {
    match status {
        SM_NOT_REGISTERED => LoginItemStatus::NotRegistered,
        SM_ENABLED => LoginItemStatus::Enabled,
        SM_REQUIRES_APPROVAL => LoginItemStatus::RequiresApproval,
        _ => LoginItemStatus::NotFound,
    }
}

pub(crate) fn status() -> LoginItemStatus {
    autoreleasepool(|_| {
        main_app_service().map_or(LoginItemStatus::NotFound, |service| {
            // SAFETY: `SMAppService.status` is a documented `NSInteger` property.
            status_of(unsafe { msg_send![&*service, status] })
        })
    })
}

pub(crate) fn set(enabled: bool) -> Result<(), LoginItemError> {
    autoreleasepool(|_| {
        let service = main_app_service()?;
        let done: Result<(), Retained<NSError>> = if enabled {
            // SAFETY: documented method that returns `NO` and sets the error on failure.
            unsafe { msg_send![&*service, registerAndReturnError: _] }
        } else {
            // SAFETY: as above.
            unsafe { msg_send![&*service, unregisterAndReturnError: _] }
        };
        done.map_err(|error| {
            LoginItemError::Refused(format!(
                "{} ({} {})",
                error.localizedDescription(),
                error.domain(),
                error.code()
            ))
        })
    })
}

pub(crate) fn open_system_settings() {
    if !in_app_bundle() {
        return;
    }
    match service_class() {
        // SAFETY: documented `SMAppService` class method without arguments or result.
        Ok(class) => unsafe { msg_send![class, openSystemSettingsLoginItems] },
        Err(error) => tracing::warn!(%error, "could not open Login Items"),
    }
}

/// Whether this process may change login items: `cargo test` and bare binaries must not.
pub(crate) fn in_app_bundle() -> bool {
    std::env::current_exe().is_ok_and(|exe| {
        exe.ancestors()
            .any(|dir| dir.extension().is_some_and(|extension| extension == "app"))
    })
}

/// `SMAppService.mainApp`. Only a process in an app bundle has one.
fn main_app_service() -> Result<Retained<AnyObject>, LoginItemError> {
    if !in_app_bundle() {
        return Err(LoginItemError::NotInAppBundle);
    }
    let class = service_class()?;
    // SAFETY: the documented class property, which returns an autoreleased object.
    let service: Option<Retained<AnyObject>> = unsafe { msg_send![class, mainAppService] };
    service.ok_or(LoginItemError::NoMainApp)
}

/// The class, with ServiceManagement loaded on first use as NSH does for its own login item.
fn service_class() -> Result<&'static AnyClass, LoginItemError> {
    static LOADED: OnceLock<bool> = OnceLock::new();
    let loaded = *LOADED.get_or_init(|| {
        let path = c"/System/Library/Frameworks/ServiceManagement.framework/ServiceManagement";
        // SAFETY: loads a system framework by a constant path; the handle is never closed.
        !unsafe { libc::dlopen(path.as_ptr(), libc::RTLD_LAZY) }.is_null()
    });
    AnyClass::get(c"SMAppService")
        .filter(|_| loaded)
        .ok_or(LoginItemError::ServiceManagementUnavailable)
}

/// What is known about the Apple event that opened this process.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LaunchState {
    /// Nobody listens for it: there is no AppKit launch to wait for.
    Unobserved,
    Pending,
    Known {
        login_item: bool,
    },
}

/// Hands the launch event from the main thread to the engine thread, which starts at about the
/// same time and decides whether to open a window.
struct LaunchEvent {
    state: Mutex<LaunchState>,
    known: Condvar,
}

static LAUNCH_EVENT: LaunchEvent = LaunchEvent::new();

impl LaunchEvent {
    const fn new() -> Self {
        Self {
            state: Mutex::new(LaunchState::Unobserved),
            known: Condvar::new(),
        }
    }

    /// Returns whether this is the first observer.
    fn expect(&self) -> bool {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let first = *state == LaunchState::Unobserved;
        if first {
            *state = LaunchState::Pending;
        }
        first
    }

    fn resolve(&self, login_item: bool) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if *state == LaunchState::Pending {
            *state = LaunchState::Known { login_item };
            self.known.notify_all();
        }
    }

    /// The answer stays the same for the whole process, also after a timeout.
    fn wait(&self, timeout: Duration) -> bool {
        let state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let (mut state, _) = self
            .known
            .wait_timeout_while(state, timeout, |state| *state == LaunchState::Pending)
            .unwrap_or_else(PoisonError::into_inner);
        if *state == LaunchState::Pending {
            tracing::warn!("no launch event; opening the window");
            *state = LaunchState::Known { login_item: false };
        }
        *state == LaunchState::Known { login_item: true }
    }
}

/// Whether macOS opened this process as a login item. `SMAppService` passes no argument; the launch
/// Apple event is the only sign.
pub(crate) fn launched_as_login_item() -> bool {
    // The main thread delivers the event, so it must not wait for it.
    let timeout = if MainThreadMarker::new().is_some() {
        Duration::ZERO
    } else {
        LAUNCH_EVENT_TIMEOUT
    };
    LAUNCH_EVENT.wait(timeout)
}

/// Listens for the end of the launch, when the launch Apple event is the current one. Call it on the
/// main thread before the app runs.
pub(crate) fn observe_launch() {
    if !LAUNCH_EVENT.expect() {
        return;
    }
    let block = RcBlock::new(|_notification: NonNull<NSNotification>| {
        LAUNCH_EVENT
            .resolve(current_apple_event().is_some_and(|event| opened_as_login_item(&event)));
    });
    // SAFETY: the name is an immutable framework constant; the center copies the block, which runs
    // on the posting (main) thread because there is no queue.
    let _ = unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSApplicationDidFinishLaunchingNotification),
            None,
            None,
            &block,
        )
    };
}

/// Sends on `tx` each time the app becomes active, for as long as the process runs.
pub(crate) fn observe_activation(tx: tokio::sync::mpsc::UnboundedSender<()>) {
    static INSTALLED: AtomicBool = AtomicBool::new(false);
    if INSTALLED.swap(true, Ordering::AcqRel) {
        return;
    }
    let block = RcBlock::new(move |_notification: NonNull<NSNotification>| {
        let _ = tx.send(());
    });
    // SAFETY: as in `observe_launch`; the block only sends on a Tokio channel.
    let _ = unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSApplicationDidBecomeActiveNotification),
            None,
            None,
            &block,
        )
    };
}

fn current_apple_event() -> Option<Retained<AnyObject>> {
    let class = AnyClass::get(c"NSAppleEventManager")?;
    // SAFETY: Foundation's documented shared manager.
    let manager: Option<Retained<AnyObject>> = unsafe { msg_send![class, sharedAppleEventManager] };
    // SAFETY: the event the manager handles now, nil outside one; called on the main thread.
    unsafe { msg_send![&*manager?, currentAppleEvent] }
}

/// Whether `event`, an `NSAppleEventDescriptor`, opened the app as a login item.
fn opened_as_login_item(event: &AnyObject) -> bool {
    // SAFETY: documented `NSAppleEventDescriptor` property.
    let class: u32 = unsafe { msg_send![event, eventClass] };
    // SAFETY: as above.
    let id: u32 = unsafe { msg_send![event, eventID] };
    if class != CORE_EVENT_CLASS || id != OPEN_APPLICATION {
        return false;
    }
    // SAFETY: documented accessor; the parameter is nil when absent.
    let data: Option<Retained<AnyObject>> =
        unsafe { msg_send![event, paramDescriptorForKeyword: PROP_DATA] };
    data.is_some_and(|data| {
        // SAFETY: documented property, zero when the value is no enumerator.
        let code: u32 = unsafe { msg_send![&*data, enumCodeValue] };
        code == LAUNCHED_AS_LOGIN_ITEM
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn launch_event(id: u32, data: Option<u32>) -> Retained<AnyObject> {
        let class = AnyClass::get(c"NSAppleEventDescriptor").unwrap();
        // SAFETY: documented constructor; the event is not sent to any process.
        let event: Retained<AnyObject> = unsafe {
            msg_send![
                class,
                appleEventWithEventClass: CORE_EVENT_CLASS,
                eventID: id,
                targetDescriptor: None::<&AnyObject>,
                returnID: -1_i16,
                transactionID: 0_i32,
            ]
        };
        if let Some(code) = data {
            // SAFETY: documented constructor.
            let value: Retained<AnyObject> =
                unsafe { msg_send![class, descriptorWithEnumCode: code] };
            // SAFETY: documented setter, which copies the value.
            let () =
                unsafe { msg_send![&*event, setParamDescriptor: &*value, forKeyword: PROP_DATA] };
        }
        event
    }

    /// The window decision for a process that `event` opened, read the way startup reads it.
    fn opens_window(event: &AnyObject) -> bool {
        let launch = LaunchEvent::new();
        assert!(launch.expect());
        std::thread::scope(|scope| {
            let engine = scope.spawn(|| launch.wait(Duration::from_secs(5)));
            launch.resolve(opened_as_login_item(event));
            !engine.join().unwrap()
        })
    }

    #[test]
    fn only_a_login_item_launch_opens_no_window() {
        let service_item = u32::from_be_bytes(*b"svit");
        let reopen = u32::from_be_bytes(*b"rapp");
        assert!(!opens_window(&launch_event(
            OPEN_APPLICATION,
            Some(LAUNCHED_AS_LOGIN_ITEM)
        )));
        assert!(opens_window(&launch_event(OPEN_APPLICATION, None)));
        assert!(opens_window(&launch_event(
            OPEN_APPLICATION,
            Some(service_item)
        )));
        assert!(opens_window(&launch_event(
            reopen,
            Some(LAUNCHED_AS_LOGIN_ITEM)
        )));
    }

    #[test]
    fn startup_does_not_wait_without_an_appkit_launch_and_keeps_its_answer_after_a_timeout() {
        assert!(!LaunchEvent::new().wait(Duration::from_secs(60)));

        let launch = LaunchEvent::new();
        assert!(launch.expect());
        assert!(!launch.expect());
        assert!(!launch.wait(Duration::ZERO));
        launch.resolve(true);
        assert!(!launch.wait(Duration::ZERO));
    }

    #[test]
    fn service_statuses_map_and_unknown_ones_are_not_found() {
        assert_eq!(status_of(0), LoginItemStatus::NotRegistered);
        assert_eq!(status_of(1), LoginItemStatus::Enabled);
        assert_eq!(status_of(2), LoginItemStatus::RequiresApproval);
        assert_eq!(status_of(3), LoginItemStatus::NotFound);
        assert_eq!(status_of(9), LoginItemStatus::NotFound);
    }
}
