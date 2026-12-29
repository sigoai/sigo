use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};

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

/// The updater as the UI sees it. It changes only when something shown does.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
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

impl Default for UpdateState {
    fn default() -> Self {
        Self::UpToDate { confirmed: false }
    }
}

impl From<sigo_desktop_updater::UpdateState> for UpdateState {
    fn from(value: sigo_desktop_updater::UpdateState) -> Self {
        use sigo_desktop_updater::UpdateState as State;
        match value {
            State::UpToDate { confirmed } => Self::UpToDate { confirmed },
            State::Checking => Self::Checking,
            State::Available {
                version,
                self_install,
            } => Self::Available {
                version,
                self_install,
            },
            State::Downloading { version, percent } => Self::Downloading { version, percent },
            State::Preparing { version } => Self::Preparing { version },
            State::Ready { version } => Self::Ready { version },
            State::Restarting { version } => Self::Restarting { version },
            State::Failed { step } => Self::Failed { step: step.into() },
        }
    }
}

impl From<sigo_desktop_updater::UpdateStep> for UpdateStep {
    fn from(value: sigo_desktop_updater::UpdateStep) -> Self {
        use sigo_desktop_updater::UpdateStep as Step;
        match value {
            Step::Check => Self::Check,
            Step::Download => Self::Download,
            Step::Install => Self::Install,
        }
    }
}

impl From<sigo_desktop_updater::UpdaterSnapshot> for UpdaterSnapshot {
    fn from(value: sigo_desktop_updater::UpdaterSnapshot) -> Self {
        Self {
            state: value.state.into(),
            current_version: value.current_version,
            required_version: value.required_version,
            just_updated: value.just_updated,
            announce: value.announce,
            auto_check: value.auto_check,
            disabled: value.disabled,
            unsynced_changes: value.unsynced_changes,
            sync_stopped: value.sync_stopped,
            restart_waits: value.restart_waits,
            menu_label: value.menu_label,
            menu_enabled: value.menu_enabled,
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
