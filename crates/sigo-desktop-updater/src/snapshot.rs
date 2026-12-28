//! What the updater shows: one state, and the words that follow from it.

use serde::Serialize;

/// Where this copy of Sigo stands with its next version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum UpdateState {
    /// No newer version is known.
    UpToDate {
        /// The feed said so in this run.
        confirmed: bool,
    },
    Checking,
    Available {
        version: String,
        /// Sigo can replace itself. Otherwise the user gets the download page.
        self_install: bool,
    },
    Downloading {
        version: String,
        percent: u32,
    },
    /// The new app is unpacked and its signature checked, so that a restart only renames.
    Preparing {
        version: String,
    },
    Ready {
        version: String,
    },
    Restarting {
        version: String,
    },
    Failed {
        step: UpdateStep,
    },
}

/// The step of an update that did not work.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateStep {
    Check,
    Download,
    Install,
}

/// Changes on this device that the Service does not have yet, as the page counts them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct UnsyncedChanges {
    pub changes: u32,
    /// This version can no longer sync (ADR-0090). Only the update helps, so nothing waits for it.
    pub sync_stopped: bool,
}

impl UnsyncedChanges {
    /// An update can leave them behind: a newer version does not send what an older one wrote.
    pub(crate) fn hold_updates(self) -> bool {
        self.changes > 0 && !self.sync_stopped
    }
}

/// The updater as the UI sees it. It changes only when something shown does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "independent facts that the UI reads one by one"
)]
pub struct UpdaterSnapshot {
    pub state: UpdateState,
    pub current_version: String,
    /// The lowest version that may still run, while this one is older.
    pub required_version: Option<String>,
    /// This launch follows an update that nobody was told about yet.
    pub just_updated: bool,
    /// The user has not been told about the version in `state` yet.
    pub announce: bool,
    /// Whether updates download by themselves.
    pub auto_check: bool,
    /// `SIGO_DISABLE_AUTO_UPDATE=1` turned updates off.
    pub disabled: bool,
    /// How many changes are not synced yet, while an update is ready.
    pub unsynced_changes: u32,
    /// They cannot sync with this version, so the update does not wait for them.
    pub sync_stopped: bool,
    /// The restart was asked for, and comes once the changes are synced.
    pub restart_waits: bool,
    /// The item in the Sigo menu.
    pub menu_label: String,
    pub menu_enabled: bool,
}

/// What the update item of a menu does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateAction {
    /// Only the Sigo menu offers a check.
    Check,
    Download,
    OpenDownloadPage,
    Install,
}

/// The update item of a menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateItem {
    pub label: String,
    pub enabled: bool,
    pub action: UpdateAction,
}

impl UpdateItem {
    pub fn new(state: &UpdateState, required: Option<&str>) -> Self {
        let item = |label: String, enabled, action| Self {
            label,
            enabled,
            action,
        };
        match state {
            UpdateState::Available {
                version,
                self_install,
            } => item(
                format!("Download Update (v{version})"),
                true,
                if *self_install {
                    UpdateAction::Download
                } else {
                    UpdateAction::OpenDownloadPage
                },
            ),
            UpdateState::Downloading { percent, .. } => item(
                format!("Downloading Update ({percent}%)"),
                false,
                UpdateAction::Download,
            ),
            UpdateState::Preparing { .. } => item(
                String::from("Preparing Update"),
                false,
                UpdateAction::Download,
            ),
            UpdateState::Ready { version } => item(
                format!("Restart to Update (v{version})"),
                true,
                UpdateAction::Install,
            ),
            UpdateState::Restarting { .. } => item(
                String::from("Restarting to Update"),
                false,
                UpdateAction::Install,
            ),
            UpdateState::Checking => item(
                String::from("Checking for Updates"),
                false,
                UpdateAction::Check,
            ),
            UpdateState::UpToDate { .. } | UpdateState::Failed { .. } => match required {
                Some(version) => item(
                    format!("Update Required (v{version})"),
                    true,
                    UpdateAction::OpenDownloadPage,
                ),
                None => item(String::from("Check for Updates"), true, UpdateAction::Check),
            },
        }
    }

    /// The label where an ellipsis says that more follows.
    pub fn menu_label(&self) -> String {
        format!("{}...", self.label)
    }

    /// The words of the menu bar item: with the ellipsis while a press would do nothing.
    #[must_use]
    pub fn tray_label(&self) -> String {
        if self.enabled {
            self.label.clone()
        } else {
            self.menu_label()
        }
    }
}
