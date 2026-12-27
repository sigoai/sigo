//! What the updater shows: one state, and the words that follow from it.

use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};

use crate::state::{TrayItemProjection, tray_action};

/// Where this copy of Sigo stands with its next version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[prop(tag = "kind")]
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
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum UpdateStep {
    Check,
    Download,
    Install,
}

/// The updater as TSX and the automation seam see it. It changes only when something shown does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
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
    /// The item in the Sigo menu.
    pub menu_label: String,
    pub menu_enabled: bool,
}

/// The update item of a menu.
pub(super) struct UpdateItem {
    label: String,
    enabled: bool,
    /// Empty for a check, which only the Sigo menu offers.
    action: &'static str,
}

impl UpdateItem {
    pub(super) fn new(state: &UpdateState, required: Option<&str>) -> Self {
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
                    tray_action::UPDATE_DOWNLOAD
                } else {
                    tray_action::UPDATE_OPEN_DOWNLOAD
                },
            ),
            UpdateState::Downloading { percent, .. } => item(
                format!("Downloading Update ({percent}%)"),
                false,
                tray_action::UPDATE_DOWNLOAD,
            ),
            UpdateState::Preparing { .. } => item(
                String::from("Preparing Update"),
                false,
                tray_action::UPDATE_DOWNLOAD,
            ),
            UpdateState::Ready { version } => item(
                format!("Restart to Update (v{version})"),
                true,
                tray_action::UPDATE_INSTALL,
            ),
            UpdateState::Restarting { .. } => item(
                String::from("Restarting to Update"),
                false,
                tray_action::UPDATE_INSTALL,
            ),
            UpdateState::Checking => item(String::from("Checking for Updates"), false, ""),
            UpdateState::UpToDate { .. } | UpdateState::Failed { .. } => match required {
                Some(version) => item(
                    format!("Update Required (v{version})"),
                    true,
                    tray_action::UPDATE_OPEN_DOWNLOAD,
                ),
                None => item(String::from("Check for Updates"), true, ""),
            },
        }
    }

    pub(super) fn menu_label(&self) -> String {
        format!("{}...", self.label)
    }

    pub(super) const fn enabled(&self) -> bool {
        self.enabled
    }

    pub(super) fn into_tray_item(self) -> Option<TrayItemProjection> {
        (!self.action.is_empty()).then(|| TrayItemProjection {
            id: String::from("desktop-update-action"),
            label: if self.enabled {
                self.label
            } else {
                self.menu_label()
            },
            enabled: self.enabled,
            action: self.action.to_owned(),
        })
    }
}
