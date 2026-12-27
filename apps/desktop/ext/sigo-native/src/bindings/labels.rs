//! Closed display labels shared by the shell, layout and sidebar projections.

use nsh_core::prelude::PropEnum;
use serde::{Deserialize, Serialize};
use sigo_layout_client::{AgentState, PeekControlMode, PeekFitMode};
use sigo_terminal_client::ControlPhase;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum AgentLabel {
    #[serde(rename = "Needs you")]
    #[prop(rename = "Needs you")]
    NeedsYou,
    #[serde(rename = "In progress")]
    #[prop(rename = "In progress")]
    InProgress,
    #[serde(rename = "Done")]
    #[prop(rename = "Done")]
    Done,
    #[default]
    #[serde(rename = "Idle")]
    #[prop(rename = "Idle")]
    Idle,
    #[serde(rename = "Error")]
    #[prop(rename = "Error")]
    Error,
}

impl From<AgentState> for AgentLabel {
    fn from(value: AgentState) -> Self {
        match value {
            AgentState::NeedsYou => Self::NeedsYou,
            AgentState::InProgress => Self::InProgress,
            AgentState::Done => Self::Done,
            AgentState::Idle => Self::Idle,
            AgentState::Error => Self::Error,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum ControlLabel {
    #[default]
    #[serde(rename = "Unmounted")]
    #[prop(rename = "Unmounted")]
    Unmounted,
    #[serde(rename = "Mounting")]
    #[prop(rename = "Mounting")]
    Mounting,
    #[serde(rename = "Observing")]
    #[prop(rename = "Observing")]
    Observing,
    #[serde(rename = "Taking")]
    #[prop(rename = "Taking")]
    Taking,
    #[serde(rename = "Controlled")]
    #[prop(rename = "Controlled")]
    Controlled,
}

impl From<ControlPhase> for ControlLabel {
    fn from(value: ControlPhase) -> Self {
        match value {
            ControlPhase::Unmounted => Self::Unmounted,
            ControlPhase::Mounting => Self::Mounting,
            ControlPhase::Observing => Self::Observing,
            ControlPhase::Taking => Self::Taking,
            ControlPhase::Controlled => Self::Controlled,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum PeekControl {
    #[default]
    #[serde(rename = "Observing")]
    #[prop(rename = "Observing")]
    Observing,
    #[serde(rename = "Controlled")]
    #[prop(rename = "Controlled")]
    Controlled,
}

impl From<PeekControlMode> for PeekControl {
    fn from(value: PeekControlMode) -> Self {
        match value {
            PeekControlMode::Observing => Self::Observing,
            PeekControlMode::Controlled => Self::Controlled,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum PeekFit {
    #[default]
    #[serde(rename = "fitted")]
    #[prop(rename = "fitted")]
    Fitted,
    #[serde(rename = "actual")]
    #[prop(rename = "actual")]
    Actual,
}

impl From<PeekFitMode> for PeekFit {
    fn from(value: PeekFitMode) -> Self {
        match value {
            PeekFitMode::Fitted => Self::Fitted,
            PeekFitMode::ActualSize => Self::Actual,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum PeekBoard {
    #[serde(rename = "menu")]
    #[prop(rename = "menu")]
    Menu,
    #[serde(rename = "loading")]
    #[prop(rename = "loading")]
    Loading,
    #[serde(rename = "exited")]
    #[prop(rename = "exited")]
    Exited,
    #[serde(rename = "nested")]
    #[prop(rename = "nested")]
    Nested,
    #[serde(rename = "control")]
    #[prop(rename = "control")]
    Control,
    #[default]
    #[serde(rename = "fitted")]
    #[prop(rename = "fitted")]
    Fitted,
    #[serde(rename = "observing")]
    #[prop(rename = "observing")]
    Observing,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum CloseTarget {
    #[default]
    #[serde(rename = "pane")]
    #[prop(rename = "pane")]
    Pane,
    #[serde(rename = "space")]
    #[prop(rename = "space")]
    Space,
    #[serde(rename = "tab")]
    #[prop(rename = "tab")]
    Tab,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum ConnectionLabel {
    #[default]
    #[serde(rename = "disconnected")]
    #[prop(rename = "disconnected")]
    Disconnected,
    #[serde(rename = "connecting")]
    #[prop(rename = "connecting")]
    Connecting,
    #[serde(rename = "handshaking")]
    #[prop(rename = "handshaking")]
    Handshaking,
    #[serde(rename = "connected")]
    #[prop(rename = "connected")]
    Connected,
    #[serde(rename = "reconnecting")]
    #[prop(rename = "reconnecting")]
    Reconnecting,
    #[serde(rename = "failed")]
    #[prop(rename = "failed")]
    Failed,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum ApprovalState {
    #[default]
    #[serde(rename = "unspecified")]
    #[prop(rename = "unspecified")]
    Unspecified,
    #[serde(rename = "pending")]
    #[prop(rename = "pending")]
    Pending,
    #[serde(rename = "executing")]
    #[prop(rename = "executing")]
    Executing,
    #[serde(rename = "approved")]
    #[prop(rename = "approved")]
    Approved,
    #[serde(rename = "declined")]
    #[prop(rename = "declined")]
    Declined,
    #[serde(rename = "expired")]
    #[prop(rename = "expired")]
    Expired,
    #[serde(rename = "unavailable")]
    #[prop(rename = "unavailable")]
    Unavailable,
    #[serde(rename = "outcome_unknown")]
    #[prop(rename = "outcome_unknown")]
    OutcomeUnknown,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum WorkspaceKind {
    #[default]
    #[serde(rename = "task")]
    #[prop(rename = "task")]
    Task,
    #[serde(rename = "project")]
    #[prop(rename = "project")]
    Project,
    #[serde(rename = "document")]
    #[prop(rename = "document")]
    Document,
    #[serde(rename = "explainer")]
    #[prop(rename = "explainer")]
    Explainer,
    #[serde(rename = "label")]
    #[prop(rename = "label")]
    Label,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum MachineStatus {
    #[serde(rename = "disconnected")]
    #[prop(rename = "disconnected")]
    Disconnected,
    #[serde(rename = "online")]
    #[prop(rename = "online")]
    Online,
    #[serde(rename = "ready")]
    #[prop(rename = "ready")]
    Ready,
    #[serde(rename = "live")]
    #[prop(rename = "live")]
    Live,
    #[serde(rename = "connected")]
    #[prop(rename = "connected")]
    Connected,
    #[serde(rename = "connecting")]
    #[prop(rename = "connecting")]
    Connecting,
    #[serde(rename = "reconnecting")]
    #[prop(rename = "reconnecting")]
    Reconnecting,
    #[serde(rename = "unreachable")]
    #[prop(rename = "unreachable")]
    Unreachable,
    #[serde(rename = "offline")]
    #[prop(rename = "offline")]
    Offline,
    #[default]
    #[serde(rename = "unknown")]
    #[prop(rename = "unknown")]
    Unknown,
    #[serde(rename = "identity_mismatch")]
    #[prop(rename = "identity_mismatch")]
    IdentityMismatch,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum CorePhase {
    #[default]
    #[serde(rename = "connected")]
    #[prop(rename = "connected")]
    Connected,
    #[serde(rename = "not_found")]
    #[prop(rename = "not_found")]
    NotFound,
    #[serde(rename = "grace")]
    #[prop(rename = "grace")]
    Grace,
    #[serde(rename = "reconnecting")]
    #[prop(rename = "reconnecting")]
    Reconnecting,
    #[serde(rename = "warning")]
    #[prop(rename = "warning")]
    Warning,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum PowerStatus {
    #[default]
    #[serde(rename = "idle")]
    #[prop(rename = "idle")]
    Idle,
    #[serde(rename = "suspended")]
    #[prop(rename = "suspended")]
    Suspended,
    #[serde(rename = "probing")]
    #[prop(rename = "probing")]
    Probing,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum DirectoryStatus {
    #[default]
    #[serde(rename = "fresh")]
    #[prop(rename = "fresh")]
    Fresh,
    #[serde(rename = "syncing")]
    #[prop(rename = "syncing")]
    Syncing,
    #[serde(rename = "stale")]
    #[prop(rename = "stale")]
    Stale,
}

impl From<&str> for AgentLabel {
    fn from(value: &str) -> Self {
        match value {
            "Needs you" => Self::NeedsYou,
            "In progress" => Self::InProgress,
            "Done" => Self::Done,
            "Error" => Self::Error,
            _ => Self::Idle,
        }
    }
}

impl From<&str> for ControlLabel {
    fn from(value: &str) -> Self {
        match value {
            "Mounting" => Self::Mounting,
            "Observing" => Self::Observing,
            "Taking" => Self::Taking,
            "Controlled" => Self::Controlled,
            _ => Self::Unmounted,
        }
    }
}

impl From<&str> for PeekBoard {
    fn from(value: &str) -> Self {
        match value {
            "menu" => Self::Menu,
            "loading" => Self::Loading,
            "exited" => Self::Exited,
            "nested" => Self::Nested,
            "control" => Self::Control,
            "observing" => Self::Observing,
            _ => Self::Fitted,
        }
    }
}

impl From<&str> for ConnectionLabel {
    fn from(value: &str) -> Self {
        match value {
            "connecting" => Self::Connecting,
            "handshaking" => Self::Handshaking,
            "connected" => Self::Connected,
            "reconnecting" => Self::Reconnecting,
            "failed" => Self::Failed,
            _ => Self::Disconnected,
        }
    }
}

impl From<&str> for ApprovalState {
    fn from(value: &str) -> Self {
        match value {
            "pending" => Self::Pending,
            "executing" => Self::Executing,
            "approved" => Self::Approved,
            "declined" => Self::Declined,
            "expired" => Self::Expired,
            "unavailable" => Self::Unavailable,
            "outcome_unknown" => Self::OutcomeUnknown,
            _ => Self::Unspecified,
        }
    }
}

impl From<&str> for WorkspaceKind {
    fn from(value: &str) -> Self {
        match value {
            "project" => Self::Project,
            "document" => Self::Document,
            "explainer" => Self::Explainer,
            "label" => Self::Label,
            _ => Self::Task,
        }
    }
}

impl From<&str> for MachineStatus {
    fn from(value: &str) -> Self {
        match value {
            "disconnected" => Self::Disconnected,
            "online" => Self::Online,
            "ready" => Self::Ready,
            "live" => Self::Live,
            "connected" => Self::Connected,
            "connecting" => Self::Connecting,
            "reconnecting" => Self::Reconnecting,
            "unreachable" => Self::Unreachable,
            "offline" => Self::Offline,
            "identity_mismatch" => Self::IdentityMismatch,
            _ => Self::Unknown,
        }
    }
}

impl From<&str> for CorePhase {
    fn from(value: &str) -> Self {
        match value {
            "not_found" => Self::NotFound,
            "grace" => Self::Grace,
            "reconnecting" => Self::Reconnecting,
            "warning" => Self::Warning,
            _ => Self::Connected,
        }
    }
}

impl From<&str> for PowerStatus {
    fn from(value: &str) -> Self {
        match value {
            "suspended" => Self::Suspended,
            "probing" => Self::Probing,
            _ => Self::Idle,
        }
    }
}

impl From<&str> for DirectoryStatus {
    fn from(value: &str) -> Self {
        match value {
            "syncing" => Self::Syncing,
            "stale" => Self::Stale,
            _ => Self::Fresh,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "lowercase")]
pub enum PreferredScheme {
    #[default]
    System,
    Dark,
    Light,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "lowercase")]
pub enum ResolvedScheme {
    #[default]
    Dark,
    Light,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "lowercase")]
pub enum DisplayDensity {
    #[default]
    Comfortable,
    Compact,
}

impl From<sigo_account_client::BridgeThemePreference> for PreferredScheme {
    fn from(value: sigo_account_client::BridgeThemePreference) -> Self {
        match value {
            sigo_account_client::BridgeThemePreference::Light => Self::Light,
            sigo_account_client::BridgeThemePreference::Dark => Self::Dark,
            _ => Self::System,
        }
    }
}

impl From<sigo_account_client::BridgeDensityPreference> for DisplayDensity {
    fn from(value: sigo_account_client::BridgeDensityPreference) -> Self {
        match value {
            sigo_account_client::BridgeDensityPreference::Compact => Self::Compact,
            _ => Self::Comfortable,
        }
    }
}

impl From<PreferredScheme> for ResolvedScheme {
    fn from(value: PreferredScheme) -> Self {
        match value {
            PreferredScheme::Light => Self::Light,
            PreferredScheme::Dark | PreferredScheme::System => Self::Dark,
        }
    }
}

impl From<ResolvedScheme> for sigo_layout_machine::ThemeMode {
    fn from(value: ResolvedScheme) -> Self {
        match value {
            ResolvedScheme::Light => Self::Light,
            ResolvedScheme::Dark => Self::Dark,
        }
    }
}

impl From<sigo_layout_machine::ThemeMode> for ResolvedScheme {
    fn from(value: sigo_layout_machine::ThemeMode) -> Self {
        match value {
            sigo_layout_machine::ThemeMode::Light => Self::Light,
            sigo_layout_machine::ThemeMode::Dark => Self::Dark,
        }
    }
}
