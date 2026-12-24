//! The operating-system boundary of the login item.

use std::sync::{Mutex, PoisonError};

/// Why macOS did not change or read a login item. Only the log shows it.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub(crate) enum LoginItemError {
    /// `cargo test` and bare binaries must not change the user's login items.
    #[cfg(target_os = "macos")]
    #[error("not running from an app bundle")]
    NotInAppBundle,
    #[cfg(target_os = "macos")]
    #[error("ServiceManagement is not available")]
    ServiceManagementUnavailable,
    #[cfg(target_os = "macos")]
    #[error("SMAppService has no main app")]
    NoMainApp,
    #[cfg(any(target_os = "macos", test))]
    #[error("macOS refused: {0}")]
    Refused(String),
    #[cfg(target_os = "macos")]
    #[error("could not run osascript: {0}")]
    ScriptNotRun(String),
    #[cfg(target_os = "macos")]
    #[error("unexpected osascript answer: {0}")]
    UnexpectedAnswer(String),
    #[cfg(not(target_os = "macos"))]
    #[error("login items need macOS")]
    NeedsMacos,
}

/// What macOS says about the login item (`SMAppServiceStatus`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LoginItemStatus {
    NotRegistered,
    Enabled,
    /// Registered, but macOS does not open it until the user allows it. Turning it off in System
    /// Settings also leaves this status.
    RequiresApproval,
    /// macOS does not know this app bundle: it was never registered.
    NotFound,
}

impl LoginItemStatus {
    pub(crate) const fn is_registered(self) -> bool {
        matches!(self, Self::Enabled | Self::RequiresApproval)
    }

    /// Whether this is what asking for `enabled` can reach without the user.
    pub(crate) const fn settles(self, enabled: bool) -> bool {
        self.is_registered() == enabled
    }
}

/// Every call may block on macOS.
pub(crate) trait LoginItemPort: Send + Sync {
    fn status(&self) -> LoginItemStatus;

    /// Registers or unregisters the item.
    fn set(&self, enabled: bool) -> Result<(), LoginItemError>;

    fn open_system_settings(&self);

    /// Removes the item an older version added and returns how many there were.
    fn remove_legacy_item(&self) -> Result<u32, LoginItemError>;
}

/// The login item of the installed app.
pub(super) struct SystemLoginItem;

#[cfg(target_os = "macos")]
impl LoginItemPort for SystemLoginItem {
    fn status(&self) -> LoginItemStatus {
        crate::appkit::login_item::status()
    }

    fn set(&self, enabled: bool) -> Result<(), LoginItemError> {
        crate::appkit::login_item::set(enabled)
    }

    fn open_system_settings(&self) {
        crate::appkit::login_item::open_system_settings();
    }

    fn remove_legacy_item(&self) -> Result<u32, LoginItemError> {
        if !crate::appkit::login_item::in_app_bundle() {
            return Err(LoginItemError::NotInAppBundle);
        }
        super::legacy::remove_system_events_item()
    }
}

#[cfg(not(target_os = "macos"))]
impl LoginItemPort for SystemLoginItem {
    fn status(&self) -> LoginItemStatus {
        LoginItemStatus::NotFound
    }

    fn set(&self, _enabled: bool) -> Result<(), LoginItemError> {
        Err(LoginItemError::NeedsMacos)
    }

    fn open_system_settings(&self) {}

    fn remove_legacy_item(&self) -> Result<u32, LoginItemError> {
        Ok(0)
    }
}

/// Keeps the item in memory, so tests and development builds never touch the user's own.
pub(super) struct StubLoginItem {
    status: Mutex<LoginItemStatus>,
}

impl StubLoginItem {
    pub(super) fn new(enabled: bool) -> Self {
        Self {
            status: Mutex::new(Self::status_for(enabled)),
        }
    }

    const fn status_for(enabled: bool) -> LoginItemStatus {
        if enabled {
            LoginItemStatus::Enabled
        } else {
            LoginItemStatus::NotRegistered
        }
    }
}

impl LoginItemPort for StubLoginItem {
    fn status(&self) -> LoginItemStatus {
        *self.status.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn set(&self, enabled: bool) -> Result<(), LoginItemError> {
        *self.status.lock().unwrap_or_else(PoisonError::into_inner) = Self::status_for(enabled);
        Ok(())
    }

    fn open_system_settings(&self) {}

    fn remove_legacy_item(&self) -> Result<u32, LoginItemError> {
        Ok(0)
    }
}
