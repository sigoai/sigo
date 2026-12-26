use crate::binding_id::{JsId, OptionalJsId};
use crate::projection::InboxTargetVm;
use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_types::id::{CoreId, DeviceId, EnvironmentId, PaneId, TerminalId};

/// Acyclic view-model snapshot of the Desktop Handoff controller state.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct HandoffStateVm {
    /// Current machine phase (`"idle"`, `"focusing"`, `"away_no_handoff"`, `"surfaced"`).
    pub phase: HandoffStatus,
    /// True when the computer is currently locked/away.
    pub away: bool,
    /// Currently focused terminal's core ID (empty when unfocused).
    pub focused_core_id: OptionalJsId<CoreId>,
    /// Currently focused terminal ID (empty when unfocused).
    pub focused_terminal_id: OptionalJsId<TerminalId>,
    /// Focus start timestamp in Unix milliseconds (`0` when unfocused).
    pub focused_since_ms: u64,
    /// True when a dwelt handoff entry is currently surfaced.
    pub handoff_active: bool,
    /// Surfaced handoff terminal ID (empty when inactive).
    pub handoff_terminal_id: OptionalJsId<TerminalId>,
    /// Surfaced handoff terminal title (empty when inactive).
    pub handoff_title: String,
    /// Timestamp when the user left the computer (`0` when inactive).
    pub handoff_left_at: u64,
    /// Expiration timestamp (`left_at + HANDOFF_TTL_MS`, `0` when inactive).
    pub handoff_expires_at: u64,
    /// Total `ReportHandoffFocus` RPCs dispatched to the local Host daemon.
    pub focus_reports_sent: u64,
    /// Total `ReportHandoffPresence` RPCs dispatched to the local Host daemon.
    pub presence_reports_sent: u64,
    /// Monotonic view-model revision.
    pub revision: u64,
}

/// Outcome returned when jumping to an Inbox entry or clicking `Next`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxJumpResultVm {
    /// What opened, or `None` when nothing was waiting.
    pub target: Option<InboxTargetVm>,
    /// Pane that took focus. Empty for a Bot task.
    pub pane_id: OptionalJsId<PaneId>,
    pub is_peek: bool,
}

#[derive(Clone, JsObject)]
pub struct InboxDeviceApproval {
    pub environment_id: JsId<EnvironmentId>,
    pub device_id: JsId<DeviceId>,
    pub name: String,
    pub code: String,
    pub expires_at_ms: i64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum HandoffStatus {
    #[default]
    Idle,
    Focusing,
    #[serde(rename = "away_no_handoff")]
    #[prop(rename = "away_no_handoff")]
    AwayNoHandoff,
    Surfaced,
}
