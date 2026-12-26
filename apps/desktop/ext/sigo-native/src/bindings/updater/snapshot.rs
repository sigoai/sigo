use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};

/// Acyclic, read-only updater view-model snapshot exposed as an NSH reactive signal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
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
    /// Whether the non-blocking update toast should be shown.
    pub toast_visible: bool,
    /// Whether the non-dismissible minimum-version required banner must be shown.
    pub banner_required: bool,
    /// Whether the app is actively restarting to apply an update.
    pub restarting: bool,
    /// Whether transient daemon/core connection notices should be suppressed during update exit.
    pub suppress_connection_notices: bool,
    /// Synchronized label for the Sigo application menu and menu-bar tray update action.
    pub menu_label: String,
    /// Whether the menu/tray update action is currently clickable.
    pub menu_enabled: bool,
    /// Whether automatic updates are disabled by `SIGO_DISABLE_AUTO_UPDATE=1`.
    pub disabled: bool,
    /// Monotonically increasing snapshot revision.
    pub revision: u64,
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
