use super::labels::{
    ChatCommandKind, ChatCommandSource, ChatCommandsProblemReason, ChatLineKind, ChatNoticeTone,
    ChatRefusalCode, ChatStepKind, ChatWorkState,
};
use crate::binding_id::{JsId, OptionalJsId};
use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_types::id::{ChatOptionId, ChatQuestionId, ChatRequestId, ChatSendId};
use std::collections::BTreeMap;

/// Acyclic snapshot of per-pane Terminal <-> Chat view modes (`"terminal" | "chat"`).
///
/// Only updates when a user explicitly toggles a pane between Terminal and Chat — never during
/// Chat message streaming.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ChatViewModesSnapshot {
    /// Map `{ "<paneId>": "terminal" | "chat", ... }` for active panes.
    pub pane_modes: BTreeMap<String, PaneViewMode>,
    /// Map `{ "<terminalId>": "terminal" | "chat", ... }` of persisted per-device preferences.
    pub terminal_prefs: BTreeMap<String, PaneViewMode>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum PaneViewMode {
    #[default]
    Terminal,
    Chat,
}

impl From<sigo_chat_client::ViewMode> for PaneViewMode {
    fn from(mode: sigo_chat_client::ViewMode) -> Self {
        match mode {
            sigo_chat_client::ViewMode::Terminal => Self::Terminal,
            sigo_chat_client::ViewMode::Chat => Self::Chat,
        }
    }
}

impl From<sigo_chat_client::ViewModes> for ChatViewModesSnapshot {
    fn from(modes: sigo_chat_client::ViewModes) -> Self {
        Self {
            pane_modes: modes
                .pane_modes
                .into_iter()
                .map(|(id, mode)| (id.to_string(), mode.into()))
                .collect(),
            terminal_prefs: modes
                .terminal_prefs
                .into_iter()
                .map(|(id, mode)| (id.to_string(), mode.into()))
                .collect(),
        }
    }
}

impl From<&sigo_chat_client::ChatRow> for ChatRowVm {
    fn from(row: &sigo_chat_client::ChatRow) -> Self {
        serde_json::from_str(&row.json).unwrap_or_else(|err| {
            tracing::warn!(%err, "cannot display a chat row");
            Self {
                id: row.id.to_string(),
                ..Self::default()
            }
        })
    }
}

#[derive(Debug, JsObject)]
#[prop(exact)]
pub struct ChatAnswerInput {
    pub question_id: JsId<ChatQuestionId>,
    pub option_ids: Vec<JsId<ChatOptionId>>,
    pub text: String,
}

impl From<ChatAnswerInput> for sigo_chat_client::ChatAnswer {
    fn from(answer: ChatAnswerInput) -> Self {
        Self::new(
            answer.question_id.into_inner(),
            answer
                .option_ids
                .into_iter()
                .map(JsId::into_inner)
                .collect(),
            answer.text,
        )
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum ChatConnection {
    Idle,
    #[default]
    Waiting,
    Live,
    Failed,
    Ended,
    Unsupported,
}

#[derive(Debug, Clone, PartialEq, Deserialize, JsObject)]
#[serde(tag = "case", rename_all = "camelCase")]
#[prop(tag = "case")]
pub enum ChatRowKind {
    You { value: ChatYouVm },
    Reply { value: ChatReplyVm },
    Steps { value: ChatStepsVm },
    Agent { value: ChatAgentVm },
    Notice { value: ChatNoticeVm },
}

#[derive(Debug, Clone, PartialEq, Deserialize, JsObject)]
#[serde(tag = "case", rename_all = "camelCase")]
#[prop(tag = "case")]
pub enum ChatPhaseVm {
    NotStarted { value: ChatNotStartedVm },
    Idle { value: ChatIdleVm },
    Working { value: ChatWorkingVm },
    Asking { value: ChatAskingVm },
    Panel { value: ChatPanelVm },
    Unavailable { value: ChatUnavailableVm },
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatLineVm {
    pub text: String,
    pub number: i64,
    pub kind: ChatLineKind,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatFileChangeVm {
    pub path: String,
    pub file: String,
    pub added: i64,
    pub removed: i64,
    pub lines: Vec<ChatLineVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatTurnEndVm {
    pub at: i64,
    pub duration_ms: i64,
    pub files: Vec<ChatFileChangeVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatStepVm {
    pub id: String,
    pub kind: ChatStepKind,
    pub verb: String,
    pub subject: String,
    pub note: String,
    pub problem: String,
    pub added: i64,
    pub removed: i64,
    pub state: ChatWorkState,
    pub duration_ms: i64,
    pub opens: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatYouVm {
    pub text: String,
    pub images: Vec<String>,
    pub command: bool,
    pub send_id: OptionalJsId<ChatSendId>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatStepsVm {
    pub line: String,
    pub problem: String,
    pub running: bool,
    pub step: Option<ChatStepVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatAgentVm {
    pub name: String,
    pub task: String,
    pub line: String,
    pub state: ChatWorkState,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatNoticeVm {
    pub text: String,
    pub code: String,
    pub tone: ChatNoticeTone,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatReplyVm {
    pub text: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatRowVm {
    pub id: String,
    pub at: i64,
    pub kind: Option<ChatRowKind>,
    pub end: Option<ChatTurnEndVm>,
    pub opens: bool,
}

/// The rows of a view for a reader that has those up to some revision.
#[derive(Debug, JsObject)]
pub struct ChatRowsVm {
    /// The revision of each row, oldest row first.
    pub revisions: Vec<i64>,
    /// The rows with a later revision, in the same order.
    pub changed: Vec<ChatRowVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatDetailVm {
    pub steps: Vec<ChatStepVm>,
    pub lines: Vec<ChatLineVm>,
    pub text: String,
    pub foot: String,
    pub file: String,
    pub line: i64,
    pub diff: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatOptionVm {
    pub id: String,
    pub label: String,
    pub description: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatQuestionVm {
    pub id: String,
    pub text: String,
    pub several: bool,
    pub options: Vec<ChatOptionVm>,
    pub own_words: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatRequestVm {
    pub id: String,
    pub about: String,
    pub command: String,
    pub files: Vec<ChatFileChangeVm>,
    pub questions: Vec<ChatQuestionVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatSpanStyleVm {
    pub bold: bool,
    pub dim: bool,
    pub underline: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatSpanVm {
    pub text: String,
    pub color: Option<u32>,
    pub background: Option<u32>,
    #[serde(flatten)]
    pub style: ChatSpanStyleVm,
    pub inverse: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatScreenLineVm {
    pub spans: Vec<ChatSpanVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatScreenVm {
    pub lines: Vec<ChatScreenLineVm>,
    pub cursor_line: i32,
    pub cursor_column: i32,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatPanelKeyVm {
    pub key: String,
    pub label: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatPanelVm {
    pub id: String,
    pub screen: Option<ChatScreenVm>,
    pub keys: Vec<ChatPanelKeyVm>,
    pub link: String,
    pub title: String,
    pub text: String,
    pub secret: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatWorkItemVm {
    pub id: String,
    pub text: String,
    pub state: ChatWorkState,
    pub since: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatSettingVm {
    pub id: String,
    pub name: String,
    pub value: String,
    pub waiting: String,
    pub problem: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatLimitWindowVm {
    pub name: String,
    pub used_percent: Option<f64>,
    pub resets_at: i64,
    pub paid_credits: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatLimitGroupVm {
    pub name: String,
    pub windows: Vec<ChatLimitWindowVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatLimitsVm {
    pub groups: Vec<ChatLimitGroupVm>,
    pub reported_at: i64,
    pub from_another: bool,
    pub line: String,
    pub used_percent: Option<f64>,
    pub used_up: bool,
    /// This very session reported the numbers.
    pub own: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatAnsweredVm {
    pub request_id: OptionalJsId<ChatRequestId>,
    pub question: String,
    pub answer: String,
    pub device: String,
    pub at: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatWorkingVm {
    pub since: i64,
    pub line: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatNotStartedVm {
    pub example: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatIdleVm {
    pub suggestion: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatAskingVm {
    pub request: Option<ChatRequestVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatUnavailableVm {
    pub text: String,
    pub panel: Option<ChatPanelVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatTasksVm {
    pub line: String,
    pub now: String,
    pub tasks: Vec<ChatWorkItemVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatBackgroundVm {
    pub line: String,
    pub items: Vec<ChatWorkItemVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatQueuedVm {
    pub id: String,
    pub text: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatStatusVm {
    pub phase: Option<ChatPhaseVm>,
    pub tasks: Option<ChatTasksVm>,
    pub background: Option<ChatBackgroundVm>,
    pub queued: Vec<ChatQueuedVm>,
    pub settings: Vec<ChatSettingVm>,
    pub limits: Option<ChatLimitsVm>,
    pub answered: Option<ChatAnsweredVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatSentVm {
    pub id: String,
    pub text: String,
    pub images: Vec<String>,
    pub at: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatStateVm {
    pub agent: String,
    pub agent_name: String,
    pub conversation: String,
    pub older: bool,
    pub status: ChatStatusVm,
    pub may_type: bool,
    pub clock: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatViewVm {
    pub connection: ChatConnection,
    pub state: Option<ChatStateVm>,
    pub sent: Vec<ChatSentVm>,
    pub answered_here: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatRefusalVm {
    pub code: ChatRefusalCode,
    pub text: String,
    pub draft: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatCommandVm {
    pub name: String,
    pub description: String,
    pub hint: String,
    pub aliases: Vec<String>,
    pub kind: ChatCommandKind,
    pub source: ChatCommandSource,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatCommandProblemVm {
    pub reason: ChatCommandsProblemReason,
    pub text: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatCommandsVm {
    pub commands: Vec<ChatCommandVm>,
    pub problem: Option<ChatCommandProblemVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatChoiceVm {
    pub id: String,
    pub label: String,
    pub description: String,
    pub current: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatChoicesVm {
    pub choices: Vec<ChatChoiceVm>,
    pub more_command: String,
    pub refusal: Option<ChatRefusalVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatImageResultVm {
    pub path: String,
    pub refusal: Option<ChatRefusalVm>,
}
