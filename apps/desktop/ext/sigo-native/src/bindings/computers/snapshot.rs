use crate::binding_id::{JsId, OptionalJsId};
use crate::bindings::labels::AgentLabel;
use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_types::id::{CoreId, EnvironmentId, PaneId, SpaceId, TerminalId};

/// Acyclic view-model summary of one Space on a Computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ComputerSpaceSnapshot {
    pub id: JsId<SpaceId>,
    pub name: String,
    pub core_id: JsId<CoreId>,
    pub checkout_directory: String,
    pub first_terminal_id: OptionalJsId<TerminalId>,
}

/// Acyclic view-model summary of one aggregated Inbox row across Computers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ComputerInboxEntrySnapshot {
    pub environment_id: JsId<EnvironmentId>,
    pub computer_name: String,
    pub core_id: JsId<CoreId>,
    pub terminal_id: JsId<TerminalId>,
    pub title: String,
    pub agent: String,
    pub state: AgentLabel,
    pub group: String,
    pub space_name: String,
}

/// Acyclic view-model summary of one Computer in `My computers` and the sidebar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ComputerEntrySnapshot {
    pub environment_id: JsId<EnvironmentId>,
    pub name: String,
    pub is_self: bool,
    /// It is a development instance, listed under `Development` in Settings > Devices.
    pub development: bool,
    /// `"online"` | `"offline"` | `"pending_approval"` | `"refused"` | `"connecting"`
    /// | `"update_computer"` (it is too old for this app) | `"update_app"` (this app is too old).
    pub status: ComputerStatus,
    /// Whether Service reports the computer connected to the Relay.
    pub service_online: bool,
    pub last_seen_at_ms: Option<i64>,
    pub latency_ms: Option<u64>,
    pub generation: String,
    pub verification_code: String,
    pub pending_expires_at_ms: i64,
    pub status_message: String,
    #[serde(flatten)]
    pub actions: ComputerActionsSnapshot,
    pub spaces: Vec<ComputerSpaceSnapshot>,
    pub terminal_count: u32,
    /// The day (`2027-01-24`) by which Sigo on it must be updated. The Service sets it.
    pub update_by: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ComputerActionsSnapshot {
    pub can_create: bool,
    pub can_remove: bool,
}

/// Acyclic view-model snapshot for `SigoComputers` (zero secrets, zero terminal bytes).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ComputersSnapshot {
    pub signed_in: bool,
    /// `computers` is what the Account's Service answered, and not the state before its answer.
    pub listed: bool,
    pub quota: u64,
    pub active_environment_id: OptionalJsId<EnvironmentId>,
    pub active_space_id: OptionalJsId<SpaceId>,
    pub active_pane_id: OptionalJsId<PaneId>,
    pub active_terminal_id: OptionalJsId<TerminalId>,
    #[serde(flatten)]
    pub navigation: ComputerNavigationSnapshot,
    pub remove_confirm_environment_id: OptionalJsId<EnvironmentId>,
    pub remove_confirm_name: String,
    pub computers: Vec<ComputerEntrySnapshot>,
    /// Development instances that a release build lists in Settings > Devices and nowhere else.
    /// This app does not connect to them.
    pub settings_only: Vec<ComputerEntrySnapshot>,
    pub inbox: Vec<ComputerInboxEntrySnapshot>,
    /// Another Sigo on this computer has, or shares, its place in the Account.
    pub conflict: Option<ComputerConflictSnapshot>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ComputerNavigationSnapshot {
    pub opening: bool,
    pub opening_environment_id: OptionalJsId<EnvironmentId>,
    pub can_go_back: bool,
    pub can_go_forward: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum ComputerConflictKind {
    ListedTwice,
    NotInAccount,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum TakePlaceOutcome {
    Done,
    Changed,
    Full,
    #[default]
    Failed,
}

/// The question that Settings > Devices asks on this Computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ComputerConflictSnapshot {
    /// `"listedTwice"` | `"notInAccount"`
    pub kind: ComputerConflictKind,
    /// Name and link generation of the other Sigo. Empty when it left the Account in the meantime.
    pub other_name: String,
    pub other_generation: String,
    pub other_online: bool,
    /// This Computer was in the Account until the other one took its place.
    pub replaced: bool,
    /// Signing in on this Computer found it.
    pub at_sign_in: bool,
}

/// How an attempt to give this Computer its place ended.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TakePlaceResult {
    /// `"done"` | `"changed"` (another link has the place now, and it is named here) | `"full"` (the
    /// Account has no room) | `"failed"`
    pub outcome: TakePlaceOutcome,
    pub other_name: String,
    pub other_generation: String,
}

/// How this app and a Computer are connected.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "snake_case")]
pub enum ComputerStatus {
    Online,
    Offline,
    Connecting,
    #[prop(rename = "pending_approval")]
    PendingApproval,
    Refused,
    /// The Computer is too old for this app.
    #[prop(rename = "update_computer")]
    UpdateComputer,
    /// This app is too old for the Computer.
    #[prop(rename = "update_app")]
    UpdateApp,
}

impl From<&str> for ComputerStatus {
    fn from(value: &str) -> Self {
        match value {
            "online" => Self::Online,
            "connecting" => Self::Connecting,
            "pending_approval" => Self::PendingApproval,
            "refused" => Self::Refused,
            "update_computer" => Self::UpdateComputer,
            "update_app" => Self::UpdateApp,
            // A newly observed Computer starts disconnected before its first stream event.
            _ => Self::Offline,
        }
    }
}
