use crate::binding_id::{JsId, OptionalJsId};
use crate::projection::{InboxTargetVm, TerminalTargetVm};
use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_types::id::{ApprovalRequestId, CoreId, DeviceId, EnvironmentId, PaneId, TerminalId};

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
}

/// Outcome returned when jumping to an Inbox entry or clicking `Next`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxJumpResultVm {
    /// What opened, or `None` when nothing was waiting.
    pub target: Option<InboxTargetVm>,
    /// Pane that took focus. Empty for a Local Task.
    pub pane_id: OptionalJsId<PaneId>,
    pub is_peek: bool,
}

/// What the main area shows when `Next that needs you` is asked for.
#[derive(Clone, JsObject)]
pub struct InFrontVm {
    pub terminal: Option<TerminalTargetVm>,
    /// Route of the page in front. Empty while a terminal is.
    pub page: String,
}

/// Who waits next. Without a name it is an agent, known by its program.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct NextNameVm {
    pub name: String,
    pub agent: String,
}

/// What the window still has to show after `openNext`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[prop(tag = "kind")]
pub enum NextStopVm {
    /// Nothing else waits.
    Nothing,
    /// It is in front.
    Opened,
    /// A new device that waits to be let in.
    Device {
        environment_id: JsId<EnvironmentId>,
        device_id: JsId<DeviceId>,
    },
    /// An operation that was asked for from outside a terminal.
    Operation {
        environment_id: JsId<EnvironmentId>,
        request_id: JsId<ApprovalRequestId>,
    },
}

impl From<InFrontVm> for sigo_shell_client::InFront {
    fn from(front: InFrontVm) -> Self {
        Self {
            terminal: front.terminal.map(Into::into),
            page: front.page,
        }
    }
}

impl From<Option<sigo_shell_client::inbox_actions::NextStop>> for NextStopVm {
    fn from(stop: Option<sigo_shell_client::inbox_actions::NextStop>) -> Self {
        use sigo_shell_client::inbox_actions::NextStop;
        match stop {
            None => Self::Nothing,
            Some(NextStop::Opened) => Self::Opened,
            Some(NextStop::Device(environment_id, device_id)) => Self::Device {
                environment_id: environment_id.into(),
                device_id: device_id.into(),
            },
            Some(NextStop::Operation(environment_id, request_id)) => Self::Operation {
                environment_id: environment_id.into(),
                request_id: request_id.into(),
            },
        }
    }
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

impl From<sigo_shell_client::HandoffSnapshot> for HandoffStateVm {
    fn from(state: sigo_shell_client::HandoffSnapshot) -> Self {
        let phase = &state.phase;
        let (focused_core_id, focused_terminal_id, focused_since_ms) = match phase.focus() {
            Some(f) => (
                Some(f.target.core_id.clone()),
                Some(f.target.terminal_id.clone()),
                f.since_ms,
            ),
            None => (None, None, 0),
        };
        let (
            handoff_active,
            handoff_terminal_id,
            handoff_title,
            handoff_left_at,
            handoff_expires_at,
        ) = match phase.entry() {
            Some(e) => (
                true,
                Some(e.terminal_id.clone()),
                e.title.clone(),
                e.left_at_ms,
                e.expires_at_ms,
            ),
            None => (false, None, String::new(), 0, 0),
        };
        HandoffStateVm {
            phase: {
                use sigo_terminal_client::HandoffPhase;
                match phase {
                    HandoffPhase::Idle => HandoffStatus::Idle,
                    HandoffPhase::Focusing { .. } => HandoffStatus::Focusing,
                    HandoffPhase::AwayNoHandoff { .. } => HandoffStatus::AwayNoHandoff,
                    HandoffPhase::Surfaced { .. } => HandoffStatus::Surfaced,
                }
            },
            away: phase.is_away(),
            focused_core_id: focused_core_id.into(),
            focused_terminal_id: focused_terminal_id.into(),
            focused_since_ms,
            handoff_active,
            handoff_terminal_id: handoff_terminal_id.into(),
            handoff_title,
            handoff_left_at,
            handoff_expires_at,
            focus_reports_sent: state.focus_reports_sent,
            presence_reports_sent: state.presence_reports_sent,
        }
    }
}

impl From<sigo_shell_client::inbox_actions::Jump> for InboxJumpResultVm {
    fn from(jump: sigo_shell_client::inbox_actions::Jump) -> Self {
        use sigo_shell_client::{InboxTarget, inbox_actions::Jump};
        match jump {
            Jump::Bot(task) => Self {
                target: Some(InboxTarget::BotConversation(task).into()),
                ..Self::default()
            },
            Jump::LocalTask(task) => Self {
                target: Some(InboxTarget::LocalTask(task).into()),
                ..Self::default()
            },
            Jump::Pane(terminal, pane) => Self {
                target: Some(InboxTarget::Terminal(terminal).into()),
                pane_id: pane.into(),
                is_peek: false,
            },
            Jump::Peek(terminal) => Self {
                target: Some(InboxTarget::Terminal(terminal).into()),
                pane_id: PaneId::from_static(crate::layout::PEEK_PANE_ID).into(),
                is_peek: true,
            },
        }
    }
}
