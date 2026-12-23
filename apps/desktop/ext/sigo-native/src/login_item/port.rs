//! The operating-system boundary of the login item.

use std::sync::{Mutex, PoisonError};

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

    /// Registers or unregisters the item. The error is the system's message, for the log.
    fn set(&self, enabled: bool) -> Result<(), String>;

    fn open_system_settings(&self);

    /// Removes the item an older version added and returns how many there were.
    fn remove_legacy_item(&self) -> Result<u32, String>;
}

/// The login item of the installed app.
pub(super) struct SystemLoginItem;

#[cfg(target_os = "macos")]
impl LoginItemPort for SystemLoginItem {
    fn status(&self) -> LoginItemStatus {
        crate::appkit::login_item::status()
    }

    fn set(&self, enabled: bool) -> Result<(), String> {
        crate::appkit::login_item::set(enabled)
    }

    fn open_system_settings(&self) {
        crate::appkit::login_item::open_system_settings();
    }

    fn remove_legacy_item(&self) -> Result<u32, String> {
        if !crate::appkit::login_item::in_app_bundle() {
            return Err(String::from("not running from an app bundle"));
        }
        super::legacy::remove_system_events_item()
    }
}

#[cfg(not(target_os = "macos"))]
impl LoginItemPort for SystemLoginItem {
    fn status(&self) -> LoginItemStatus {
        LoginItemStatus::NotFound
    }

    fn set(&self, _enabled: bool) -> Result<(), String> {
        Err(String::from("login items need macOS"))
    }

    fn open_system_settings(&self) {}

    fn remove_legacy_item(&self) -> Result<u32, String> {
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

    fn set(&self, enabled: bool) -> Result<(), String> {
        *self.status.lock().unwrap_or_else(PoisonError::into_inner) = Self::status_for(enabled);
        Ok(())
    }

    fn open_system_settings(&self) {}

    fn remove_legacy_item(&self) -> Result<u32, String> {
        Ok(0)
    }
}
