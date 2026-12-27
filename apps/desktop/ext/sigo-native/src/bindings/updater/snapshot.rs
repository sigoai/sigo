use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};

/// Acyclic, read-only updater view-model snapshot exposed as an NSH reactive signal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterSnapshot {
    /// Lifecycle state: `upToDate` | `checking` | `available` | `downloading` | `readyToRestart`
    /// | `updateComplete` | `minimumVersionRequired` | `paused` | `error`.
    pub state: UpdaterStateKind,
    /// Running Desktop semantic version.
    pub current_version: String,
    /// Available or ready candidate version, or empty when none.
    pub available_version: String,
    /// Enforced minimum version when blocked, or empty when none.
    pub minimum_version: String,
    /// Release notes summary text, or empty.
    pub release_notes: String,
    /// Validated release notes URL, or empty.
    pub release_notes_url: String,
    /// Validated download URL for manual/required updates, or empty.
    pub download_url: String,
    /// Download completion percentage (`0..=100`).
    pub progress_percent: u32,
    /// Redacted user-facing error message, or empty.
    pub error_message: String,
    /// Whether verified updates check and download automatically in the background.
    pub auto_check: bool,
    /// Most recently dismissed candidate version, or empty.
    pub dismissed_version: String,
    #[serde(flatten)]
    pub notices: UpdateNoticesSnapshot,
    #[serde(flatten)]
    pub restart: UpdateRestartSnapshot,
    /// Synchronized label for the Sigo application menu and menu-bar tray update action.
    pub menu_label: String,
    /// Whether the menu/tray update action is currently clickable.
    pub menu_enabled: bool,
    /// Whether automatic updates are disabled by `SIGO_DISABLE_AUTO_UPDATE=1`.
    pub disabled: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct UpdateNoticesSnapshot {
    /// Whether the non-blocking update toast should be shown.
    pub toast_visible: bool,
    /// Whether the non-dismissible minimum-version required banner must be shown.
    pub banner_required: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRestartSnapshot {
    /// Whether the app is actively restarting to apply an update.
    pub restarting: bool,
    /// Whether transient daemon/core connection notices should be suppressed during update exit.
    pub suppress_connection_notices: bool,
}

/// Window bounds persisted across an update relaunch (DP-125).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// `0600` handoff receipt persisted right before update relaunch and consumed once on next startup.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct UpdateHandoffReceipt {
    /// Target version being installed.
    pub target_version: String,
    /// Validated release notes URL for the completion toast.
    pub release_notes_url: String,
    /// Last active route before restart.
    pub route: String,
    /// Last active tab identifier before restart.
    pub active_tab: String,
    /// Optional saved window placement.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_bounds: Option<WindowBounds>,
    /// Whether this restart was triggered silently (idle or window-closed).
    pub silent: bool,
}

/// Discriminated updater lifecycle state name serialized into `UpdaterSnapshot.state`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum UpdaterStateKind {
    UpToDate,
    Checking,
    Available,
    Downloading,
    ReadyToRestart,
    UpdateComplete,
    MinimumVersionRequired,
    Paused,
    Error,
}

impl Default for UpdaterSnapshot {
    fn default() -> Self {
        sigo_desktop_updater::UpdaterSnapshot::default().into()
    }
}

impl From<sigo_desktop_updater::UpdaterSnapshot> for UpdaterSnapshot {
    fn from(value: sigo_desktop_updater::UpdaterSnapshot) -> Self {
        Self {
            state: value.state.into(),
            current_version: value.current_version,
            available_version: value.available_version,
            minimum_version: value.minimum_version,
            release_notes: value.release_notes,
            release_notes_url: value.release_notes_url,
            download_url: value.download_url,
            progress_percent: value.progress_percent,
            error_message: value.error_message,
            auto_check: value.auto_check,
            dismissed_version: value.dismissed_version,
            notices: UpdateNoticesSnapshot {
                toast_visible: value.toast_visible,
                banner_required: value.banner_required,
            },
            restart: UpdateRestartSnapshot {
                restarting: value.restarting,
                suppress_connection_notices: value.suppress_connection_notices,
            },
            menu_label: value.menu_label,
            menu_enabled: value.menu_enabled,
            disabled: value.disabled,
        }
    }
}

impl From<sigo_desktop_updater::UpdateHandoffReceipt> for UpdateHandoffReceipt {
    fn from(value: sigo_desktop_updater::UpdateHandoffReceipt) -> Self {
        Self {
            target_version: value.target_version,
            release_notes_url: value.release_notes_url,
            route: value.route,
            active_tab: value.active_tab,
            window_bounds: value.window_bounds.map(Into::into),
            silent: value.silent,
        }
    }
}

impl From<sigo_desktop_updater::WindowBounds> for WindowBounds {
    fn from(value: sigo_desktop_updater::WindowBounds) -> Self {
        Self {
            x: value.x,
            y: value.y,
            width: value.width,
            height: value.height,
        }
    }
}
impl From<WindowBounds> for sigo_desktop_updater::WindowBounds {
    fn from(bounds: WindowBounds) -> Self {
        Self {
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,
        }
    }
}

impl From<sigo_desktop_updater::UpdaterStateKind> for UpdaterStateKind {
    fn from(value: sigo_desktop_updater::UpdaterStateKind) -> Self {
        use sigo_desktop_updater::UpdaterStateKind as State;
        match value {
            State::UpToDate => Self::UpToDate,
            State::Checking => Self::Checking,
            State::Available => Self::Available,
            State::Downloading => Self::Downloading,
            State::ReadyToRestart => Self::ReadyToRestart,
            State::UpdateComplete => Self::UpdateComplete,
            State::MinimumVersionRequired => Self::MinimumVersionRequired,
            State::Paused => Self::Paused,
            State::Error => Self::Error,
        }
    }
}
