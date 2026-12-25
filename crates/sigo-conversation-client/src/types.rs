//! Pure domain types and view-model snapshots for `sigo-conversation-client` (ADR-0086, ADR-0087).
//!
//! Zero generated `sigo-protocol` types appear anywhere in this module.

use serde::{Deserialize, Serialize};
use sigo_environment_client::EnvironmentClientError;
use thiserror::Error;

use crate::agent_limits::LimitsAgent;

/// Typed errors returned by `sigo-conversation-client`.
#[derive(Debug, Error)]
pub enum ConversationClientError {
    /// Underlying Environment transport or RPC failure.
    #[error("conversation transport error: {0}")]
    Transport(String),

    /// Session was closed before the request could complete.
    #[error("conversation session closed")]
    Closed,

    /// Invalid input supplied by caller.
    #[error("invalid conversation request: {0}")]
    InvalidInput(String),
}

impl From<EnvironmentClientError> for ConversationClientError {
    fn from(value: EnvironmentClientError) -> Self {
        match value {
            EnvironmentClientError::Closed => Self::Closed,
            EnvironmentClientError::Channel(channel) => Self::Transport(channel.to_string()),
            EnvironmentClientError::Call(call) => Self::Transport(call.to_string()),
        }
    }
}

/// Identifies a terminal running an agent conversation.
#[derive(Debug, Clone, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationTarget {
    pub environment_id: String,
    pub core_id: String,
    pub terminal_id: String,
}

/// High-level lifecycle state of an opened Chat conversation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConversationStatus {
    #[default]
    Connecting,
    Connected,
    NotStarted,
    Unavailable,
    Error,
    Ended,
}

impl ConversationStatus {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Connecting => "connecting",
            Self::Connected => "connected",
            Self::NotStarted => "not_started",
            Self::Unavailable => "unavailable",
            Self::Error => "error",
            Self::Ended => "ended",
        }
    }
}

/// Typed reason explaining why Chat view is unavailable for a terminal (ADR-0086).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UnavailableReason {
    NotAgentTerminal,
    UnsupportedAgent,
    NoForegroundProcess,
    NoConversationForPid,
    InvalidTranscriptFile,
    TranscriptNotFound,
    MachineTarget,
    UnsupportedAgentVersion,
    UnreadableTranscript,
    CodexDaemonMode,
    Unknown,
}

impl UnavailableReason {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NotAgentTerminal => "not_agent_terminal",
            Self::UnsupportedAgent => "unsupported_agent",
            Self::NoForegroundProcess => "no_foreground_process",
            Self::NoConversationForPid => "no_conversation_for_pid",
            Self::InvalidTranscriptFile => "invalid_transcript_file",
            Self::TranscriptNotFound => "transcript_not_found",
            Self::MachineTarget => "machine_target",
            Self::UnsupportedAgentVersion => "unsupported_agent_version",
            Self::UnreadableTranscript => "unreadable_transcript",
            Self::CodexDaemonMode => "codex_daemon_mode",
            Self::Unknown => "unknown",
        }
    }

    /// Canonical user-facing explanation matching `ChatThread.dc.html` and ADR-0086.
    #[must_use]
    pub const fn user_message(self) -> &'static str {
        match self {
            Self::NotAgentTerminal => {
                "This terminal is not running a supported coding agent. The terminal still works."
            }
            Self::UnsupportedAgent => {
                "Chat is not supported for this agent yet. The terminal still works."
            }
            Self::NoForegroundProcess => {
                "No active agent process was detected in this terminal. The terminal still works."
            }
            Self::NoConversationForPid => {
                "Waiting for the agent process to start a conversation. The terminal still works."
            }
            Self::InvalidTranscriptFile => {
                "The agent transcript file could not be validated. The terminal still works."
            }
            Self::TranscriptNotFound => {
                "No transcript file was found for this conversation yet. The terminal still works."
            }
            Self::MachineTarget => {
                "Chat is not available for Remote machine terminals yet. The terminal still works."
            }
            Self::UnsupportedAgentVersion => {
                "This agent version is outside the verified Chat range. The terminal still works."
            }
            Self::UnreadableTranscript => {
                "Reading the agent transcript failed. The terminal still works."
            }
            Self::CodexDaemonMode => {
                "Codex is running in shared daemon mode; start Codex with --no-daemon for Chat. The terminal still works."
            }
            Self::Unknown => "Chat is not available for this terminal. The terminal still works.",
        }
    }

    /// True when the daemon may transition to `Opened` automatically after startup settles.
    #[must_use]
    pub const fn is_retryable_on_startup(self) -> bool {
        matches!(
            self,
            Self::NoForegroundProcess | Self::NoConversationForPid | Self::TranscriptNotFound
        )
    }
}

/// Typed reason why the agent terminal currently requires direct terminal interaction (ADR-0086).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NeedsTerminalReason {
    UnrecognizedPrompt,
    UpdatePrompt,
    TrustDialog,
    Picker,
    SignIn,
}

impl NeedsTerminalReason {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::UnrecognizedPrompt => "unrecognized_prompt",
            Self::UpdatePrompt => "update_prompt",
            Self::TrustDialog => "trust_dialog",
            Self::Picker => "picker",
            Self::SignIn => "sign_in",
        }
    }

    #[must_use]
    pub const fn user_message(self) -> &'static str {
        match self {
            Self::UnrecognizedPrompt => {
                "The agent is showing a prompt Chat does not recognize. Open in terminal to continue."
            }
            Self::UpdatePrompt => {
                "The agent is showing an update prompt. Open in terminal to handle it."
            }
            Self::TrustDialog => {
                "The agent is asking to trust this folder. Open in terminal to confirm."
            }
            Self::Picker => {
                "An interactive picker is open in the terminal. Open in terminal to choose."
            }
            Self::SignIn => "The agent needs you to sign in. Open in terminal to complete sign-in.",
        }
    }
}

/// Interactive composer readiness state.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ComposerState {
    #[default]
    Connecting,
    Ready,
    Streaming,
    NeedsPermission,
    NeedsTerminal,
    Unavailable,
    Error,
}

impl ComposerState {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Connecting => "connecting",
            Self::Ready => "ready",
            Self::Streaming => "streaming",
            Self::NeedsPermission => "needs_permission",
            Self::NeedsTerminal => "needs_terminal",
            Self::Unavailable => "unavailable",
            Self::Error => "error",
        }
    }
}

/// Row discriminant rendered in the virtualized `<List>` transcript.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatEntryKind {
    Message,
    Thinking,
    ToolCall,
    ToolGroup,
    Notice,
    Command,
    CommandOutput,
    Plan,
    Divider,
}

impl ChatEntryKind {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Message => "message",
            Self::Thinking => "thinking",
            Self::ToolCall => "tool",
            Self::ToolGroup => "tool_group",
            Self::Notice => "notice",
            Self::Command => "command",
            Self::CommandOutput => "command_output",
            Self::Plan => "plan",
            Self::Divider => "divider",
        }
    }
}

/// Tool call semantic category matching `ChatToolRow.dc.html`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolKind {
    Command,
    File,
    Edit,
    Search,
    Agent,
    Other,
}

impl ToolKind {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Command => "command",
            Self::File => "file",
            Self::Edit => "edit",
            Self::Search => "search",
            Self::Agent => "agent",
            Self::Other => "other",
        }
    }

    #[must_use]
    pub const fn active_verb(self) -> &'static str {
        match self {
            Self::File => "Reading",
            Self::Edit => "Editing",
            Self::Search => "Searching",
            Self::Agent => "Running agent",
            Self::Command | Self::Other => "Running",
        }
    }

    #[must_use]
    pub const fn past_verb(self) -> &'static str {
        match self {
            Self::File => "Read",
            Self::Edit => "Edited",
            Self::Search => "Searched",
            Self::Agent => "Ran agent",
            Self::Command | Self::Other => "Ran",
        }
    }
}

/// Lifecycle status of a tool call row matching `ChatToolRow.dc.html`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolStatus {
    Running,
    Done,
    Failed,
    Interrupted,
}

impl ToolStatus {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Interrupted => "interrupted",
        }
    }
}

/// Notice tone for system/turn notices.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NoticeTone {
    Done,
    Failed,
    Stopped,
    Info,
}

impl NoticeTone {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Stopped => "stopped",
            Self::Info => "info",
        }
    }
}

/// Task status inside an agent plan (`ChatThread.dc.html`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanTaskStatus {
    Pending,
    InProgress,
    Completed,
}

impl PlanTaskStatus {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::InProgress => "in_progress",
            Self::Completed => "completed",
        }
    }
}

/// Single task inside a `PlanEntry`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanTask {
    pub key: String,
    pub text: String,
    pub active_label: Option<String>,
    pub status: PlanTaskStatus,
}

/// Structured key/value input parameter for a tool call.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInputPair {
    pub key: String,
    pub value: String,
}

/// Individual tool call detail (rendered standalone or inside an expanded `ChatToolGroup`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatToolCallRow {
    pub id: String,
    pub tool_use_id: String,
    pub tool_kind: ToolKind,
    pub name: String,
    pub title: String,
    pub what: String,
    pub text: String,
    pub output: String,
    pub file: Option<String>,
    pub diff_patch: Option<String>,
    pub diff_added: u32,
    pub diff_removed: u32,
    pub status: ToolStatus,
    pub exit_code: Option<i32>,
    pub line_count: u32,
    pub duration_ms: Option<u64>,
}

/// Flat acyclic row rendered by NSH's virtualized `<List>` in `ChatView`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRow {
    pub id: String,
    pub kind: ChatEntryKind,
    pub role: String,
    pub title: String,
    pub what: String,
    pub text: String,
    pub output: String,
    pub file: Option<String>,
    pub diff_patch: Option<String>,
    pub diff_added: u32,
    pub diff_removed: u32,
    pub tool_kind: Option<ToolKind>,
    pub status: String,
    pub streaming: bool,
    pub exit_code: Option<i32>,
    pub duration_ms: Option<u64>,
    pub failed_count: u32,
    pub grouped_tools: Vec<ChatToolCallRow>,
    pub plan_tasks: Vec<PlanTask>,
}

/// One selectable answer option on a permission or question prompt.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionOption {
    pub label: String,
    pub description: Option<String>,
    pub keys: Vec<String>,
}

/// Origin of a permission prompt (determines hybrid answer routing).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionSource {
    Inbox,
    Conversation,
}

impl PermissionSource {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Inbox => "inbox",
            Self::Conversation => "conversation",
        }
    }
}

/// Active or recently settled permission/question card (`RequestCard.dc.html`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionPrompt {
    pub entry_id: String,
    pub source: PermissionSource,
    pub header: Option<String>,
    pub question: String,
    pub command: Option<String>,
    pub diff_patch: Option<String>,
    pub options: Vec<PermissionOption>,
    pub escape_key: Option<String>,
    pub multiple: bool,
    pub settled: bool,
    pub settled_label: Option<String>,
}

/// One selectable choice inside an agent setting menu (`ChatAgentSettings.dc.html`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentConfigChoice {
    pub value: String,
    pub name: String,
    pub description: Option<String>,
    pub danger: bool,
}

/// Optional terminal-fallback menu footer (e.g. "More models in terminal").
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentConfigMore {
    pub name: String,
    pub command: String,
}

/// One agent-supplied setting selector (Model, Effort, Permissions; decision 0114).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentConfigOption {
    pub id: String,
    pub name: String,
    pub category: Option<String>,
    pub value: String,
    pub label: Option<String>,
    pub note: Option<String>,
    pub more: Option<AgentConfigMore>,
    pub choices: Vec<AgentConfigChoice>,
}

/// One slash command reported by the agent for `/` completion (`ChatComposer.dc.html`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlashCommand {
    pub name: String,
    pub description: String,
    pub terminal: bool,
    pub hint: Option<String>,
}

/// Telemetry counters attached to each `ConversationSnapshot`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationStats {
    pub total_events: u64,
    pub snapshots_published: u64,
    pub row_count: usize,
    pub has_code_block: bool,
    pub has_diff: bool,
    pub has_permission: bool,
}

/// Complete, acyclic, pure-data view-model snapshot for one native Chat pane.
#[expect(
    clippy::struct_excessive_bools,
    reason = "independent facts that the snapshot serializes for the Chat view"
)]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationSnapshot {
    pub version: u64,
    pub status: ConversationStatus,
    pub conversation_id: String,
    pub terminal_label: String,
    pub agent_name: String,
    /// The agent whose limits can be read; `None` until the Inbox names one that reports them.
    pub limits_agent: Option<LimitsAgent>,
    /// Whether the agent drafts the user's next message (decision 0127); `false` until the Inbox
    /// names the agent.
    pub suggests_next_message: bool,
    pub rows: Vec<ChatRow>,
    pub active_permission: Option<PermissionPrompt>,
    pub active_plan: Vec<PlanTask>,
    pub config_options: Vec<AgentConfigOption>,
    pub commands: Vec<SlashCommand>,
    pub composer_state: ComposerState,
    pub draft_conflict: Option<String>,
    pub unavailable_reason: Option<UnavailableReason>,
    pub unavailable_message: Option<String>,
    pub needs_terminal_reason: Option<NeedsTerminalReason>,
    pub needs_terminal_message: Option<String>,
    pub last_error: Option<String>,
    pub streaming: bool,
    pub has_older: bool,
    pub loading_older: bool,
    pub reopen_count: u32,
    pub stats: ConversationStats,
}

const VIEW_ONLY_INPUT: &str = "This device can view this terminal but not type into it.";
const NO_INPUT: &str = "This terminal can no longer take input.";
const NOT_CONNECTED: &str = "Chat is not connected yet. Try again in a moment.";

/// Why a Chat action did not happen: the typed reason and the copy Chat shows for it, a sentence
/// that says what did not happen and a line that says why or what to do (`ChatThread.dc.html`).
///
/// Built only from a reason, so they never disagree.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ActionFailure<R> {
    reason: R,
    title: &'static str,
    message: &'static str,
}

impl<R: Copy> ActionFailure<R> {
    /// The typed reason reported by the Host daemon or this client.
    #[must_use]
    pub const fn reason(&self) -> R {
        self.reason
    }
}

macro_rules! action_failure_from {
    ($($reason:ty),+ $(,)?) => {
        $(impl From<$reason> for ActionFailure<$reason> {
            fn from(reason: $reason) -> Self {
                Self { reason, title: reason.title(), message: reason.user_message() }
            }
        })+
    };
}

action_failure_from!(
    SendFailureKind,
    AnswerFailureKind,
    StopFailureKind,
    ConfigFailureKind,
    ImageFailureKind,
);

/// Typed reason why `SendMessage` failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SendFailureKind {
    Blocked,
    Forbidden,
    Unavailable,
    NotOpen,
    HasDraft,
    Unknown,
}

impl SendFailureKind {
    /// What did not happen, in one sentence.
    #[must_use]
    pub const fn title(self) -> &'static str {
        match self {
            Self::Unknown => "Your message may not have arrived",
            _ => "Your message was not sent",
        }
    }

    /// Why, or the next step: `CHAT_SEND_FAILURE_COPY` without what [`Self::title`] says already.
    #[must_use]
    pub const fn user_message(self) -> &'static str {
        match self {
            Self::Blocked => "The agent is waiting on a request. Answer it first.",
            Self::Forbidden => VIEW_ONLY_INPUT,
            Self::Unavailable => NO_INPUT,
            Self::NotOpen => NOT_CONNECTED,
            Self::HasDraft => {
                "The terminal has unsent text. Replace it or open the terminal to keep it."
            }
            Self::Unknown => "Check the terminal before you send it again.",
        }
    }
}

/// Outcome of `ConversationSession::send_message`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum SendMessageOutcome {
    Sent,
    HasDraft { draft: Option<String> },
    Failed(ActionFailure<SendFailureKind>),
}

/// Typed reason why `AnswerQuestion` failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AnswerFailureKind {
    Stale,
    Forbidden,
    Unavailable,
    NotOpen,
    Unknown,
}

impl AnswerFailureKind {
    /// What did not happen, in one sentence.
    #[must_use]
    pub const fn title(self) -> &'static str {
        match self {
            Self::Unknown => "Your answer may not have arrived",
            _ => "Your answer was not sent",
        }
    }

    /// Why, or the next step: `CHAT_ANSWER_FAILURE_COPY` without what [`Self::title`] says already.
    #[must_use]
    pub const fn user_message(self) -> &'static str {
        match self {
            Self::Stale => "The question is no longer open. Check the terminal.",
            Self::Forbidden => VIEW_ONLY_INPUT,
            Self::Unavailable => NO_INPUT,
            Self::NotOpen => NOT_CONNECTED,
            Self::Unknown => "Check the terminal before you answer again.",
        }
    }
}

/// Outcome of `ConversationSession::answer_permission`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum AnswerPermissionOutcome {
    Answered { via: PermissionSource },
    Failed(ActionFailure<AnswerFailureKind>),
}

/// Typed reason why `StopTurn` did not end the agent's turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StopFailureKind {
    NotStopped,
    Forbidden,
    Unavailable,
    NotOpen,
    Unknown,
}

impl StopFailureKind {
    /// What did not happen, in one sentence.
    #[must_use]
    pub const fn title(self) -> &'static str {
        match self {
            Self::Unknown => "The agent may still be working",
            _ => "Stop did not take effect",
        }
    }

    /// Why, or the next step: `CHAT_STOP_FAILURE_COPY` without what [`Self::title`] says already.
    #[must_use]
    pub const fn user_message(self) -> &'static str {
        match self {
            Self::NotStopped => "The agent is still working.",
            Self::Forbidden => "This device can view this terminal but not stop it.",
            Self::Unavailable => "This agent can't be stopped from Chat yet.",
            Self::NotOpen => NOT_CONNECTED,
            Self::Unknown => "Check the terminal.",
        }
    }
}

/// Outcome of `ConversationSession::stop_turn`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum StopTurnOutcome {
    Stopped {
        /// The user's message, when the agent put it back into its input because Stop came before
        /// the answer (decision 0119 section 8). The composer takes it back.
        #[serde(rename = "handedBack")]
        handed_back: Option<String>,
    },
    Failed(ActionFailure<StopFailureKind>),
}

/// Typed reason why `SetConfig` failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConfigFailureKind {
    Forbidden,
    Unavailable,
    NotOpen,
    Failed,
    Unknown,
}

impl ConfigFailureKind {
    /// What did not happen, in one sentence.
    #[must_use]
    pub const fn title(self) -> &'static str {
        match self {
            Self::Failed => "The agent did not take that setting",
            Self::Unknown => "The setting may not have changed",
            _ => "The setting did not change",
        }
    }

    /// Why, or the next step: `CHAT_CONFIG_FAILURE_COPY` without what [`Self::title`] says already.
    #[must_use]
    pub const fn user_message(self) -> &'static str {
        match self {
            Self::Forbidden => {
                "This device can view this terminal but not change the agent's settings."
            }
            Self::Unavailable => "This agent's settings can't be changed from Chat.",
            Self::NotOpen => NOT_CONNECTED,
            Self::Failed => "You can change it in the terminal.",
            Self::Unknown => "Check the terminal.",
        }
    }
}

/// Outcome of `ConversationSession::set_config`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum SetConfigOutcome {
    Set,
    Failed(ActionFailure<ConfigFailureKind>),
}

/// Typed reason why an image did not upload.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImageFailureKind {
    Forbidden,
    Invalid,
    Unavailable,
    NotOpen,
    Failed,
}

impl ImageFailureKind {
    /// What did not happen, in one sentence.
    #[must_use]
    pub const fn title(self) -> &'static str {
        "The image was not attached"
    }

    /// User-facing explanation and next step, worded as `CHAT_IMAGE_FAILURE_COPY`.
    #[must_use]
    pub const fn user_message(self) -> &'static str {
        match self {
            Self::Forbidden => VIEW_ONLY_INPUT,
            Self::Invalid => "Only PNG, JPEG, GIF or WebP images up to 8 MiB can be attached.",
            Self::Unavailable => "This terminal cannot take images right now.",
            Self::NotOpen => NOT_CONNECTED,
            Self::Failed => "The image did not upload. Try again.",
        }
    }
}

/// Outcome of `ConversationSession::upload_image`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum UploadImageOutcome {
    /// The image is on the terminal's computer. `path` is already quoted for the terminal's
    /// shell, so a message takes it as it is.
    Uploaded {
        path: String,
    },
    Cancelled,
    Failed(ActionFailure<ImageFailureKind>),
}

/// Outcome of `ConversationSession::load_older`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadOlderOutcome {
    pub ok: bool,
    pub added_entries: usize,
    pub has_more: bool,
}

// ---------------------------------------------------------------------------
// Domain wire-abstraction types for `ConversationTransportPort` (proto-free).

/// Domain hunk used by `ToolResult` and `Permission` entries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolHunkDomain {
    pub old_start: u32,
    pub new_start: u32,
    pub lines: Vec<String>,
}

/// Domain message kind inside a conversation transcript.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MessageKindDomain {
    User,
    Assistant,
    Compaction,
    NewConversation,
}

/// Domain option inside `ConversationAskDomain`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConversationAskOptionDomain {
    pub label: String,
    pub description: Option<String>,
    pub keys: Vec<String>,
}

/// Domain question inside a multi-question `ConversationAskDomain`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConversationAskQuestionDomain {
    pub header: Option<String>,
    pub question: String,
    pub options: Vec<ConversationAskOptionDomain>,
    pub multiple: bool,
}

/// Domain ask payload extracted from a `Message` or `ToolCall` (`AskUserQuestion`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConversationAskDomain {
    pub header: Option<String>,
    pub question: String,
    pub options: Vec<ConversationAskOptionDomain>,
    pub several: bool,
    pub questions: Vec<ConversationAskQuestionDomain>,
}

/// Domain transcript entry mapped from `ConversationsService/Channel`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConversationEntryDomain {
    Message {
        id: String,
        kind: MessageKindDomain,
        text: String,
        continues: bool,
        ask: Option<ConversationAskDomain>,
    },
    Thinking {
        id: String,
        text: String,
    },
    ToolCall {
        id: String,
        tool_use_id: String,
        tool_kind: ToolKind,
        name: String,
        text: String,
        file: Option<String>,
        input: Vec<ToolInputPair>,
        description: Option<String>,
        ask: Option<ConversationAskDomain>,
    },
    ToolResult {
        id: String,
        tool_use_id: String,
        status: ToolStatus,
        text: String,
        line_count: u32,
        exit_code: Option<i32>,
        hunks: Vec<ToolHunkDomain>,
        added: Option<u32>,
        removed: Option<u32>,
        duration_ms: Option<u64>,
    },
    Permission {
        id: String,
        tool_use_id: String,
        question: String,
        command: Option<String>,
        options: Vec<PermissionOption>,
        escape: Option<String>,
        diff_patch: Option<String>,
    },
    Notice {
        id: String,
        text: String,
        tone: NoticeTone,
        duration_ms: Option<u64>,
    },
    Command {
        id: String,
        text: String,
    },
    CommandOutput {
        id: String,
        text: String,
    },
    Plan {
        id: String,
        replace: bool,
        tasks: Vec<PlanTask>,
    },
}

/// Outbound command written to `ConversationsService/Channel`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConversationChannelCommand {
    Open {
        sub_id: u64,
        target: ConversationTarget,
    },
    Close {
        sub_id: u64,
    },
    Send {
        sub_id: u64,
        seq: u64,
        text: String,
        replace_draft: bool,
    },
    Answer {
        sub_id: u64,
        seq: u64,
        entry_id: String,
        keys: Vec<String>,
    },
    Stop {
        sub_id: u64,
        seq: u64,
    },
    LoadOlder {
        sub_id: u64,
        seq: u64,
    },
    ListCommands {
        sub_id: u64,
        seq: u64,
    },
    ReadSuggestion {
        sub_id: u64,
        seq: u64,
    },
    SetConfig {
        sub_id: u64,
        seq: u64,
        config_id: String,
        value: String,
    },
    Image {
        sub_id: u64,
        slice: ImageSlice,
    },
    CancelImage {
        sub_id: u64,
        seq: u64,
    },
}

/// One part of an image, written in order until `last`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageSlice {
    pub seq: u64,
    pub media_type: String,
    pub total: u32,
    pub offset: u32,
    pub data: Vec<u8>,
    pub last: bool,
}

/// Inbound event read from `ConversationsService/Channel`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConversationChannelEvent {
    Opened {
        conversation_id: String,
        entries: Vec<ConversationEntryDomain>,
        more: bool,
    },
    Entries {
        entries: Vec<ConversationEntryDomain>,
    },
    Older {
        seq: u64,
        entries: Vec<ConversationEntryDomain>,
        more: bool,
    },
    NotStarted {
        config: Vec<AgentConfigOption>,
    },
    Unavailable {
        reason: UnavailableReason,
    },
    NeedsTerminal {
        active: bool,
        reason: Option<NeedsTerminalReason>,
    },
    Config {
        options: Vec<AgentConfigOption>,
    },
    Commands {
        seq: u64,
        commands: Vec<SlashCommand>,
    },
    Sent {
        seq: u64,
    },
    SendFailed {
        seq: u64,
        reason: SendFailureKind,
        draft: Option<String>,
    },
    Answered {
        seq: u64,
    },
    AnswerFailed {
        seq: u64,
        reason: AnswerFailureKind,
    },
    Stopped {
        seq: u64,
    },
    StopFailed {
        seq: u64,
        reason: StopFailureKind,
    },
    ConfigSet {
        seq: u64,
    },
    ConfigFailed {
        seq: u64,
        reason: ConfigFailureKind,
    },
    Suggestion {
        seq: u64,
        text: Option<String>,
    },
    ImageSaved {
        seq: u64,
        path: String,
    },
    ImageFailed {
        seq: u64,
        reason: ImageFailureKind,
    },
    Error {
        code: String,
    },
    End {
        reason: String,
    },
}

/// Opaque domain token identifying an active `InboxService` `AgentRequest` for hybrid reply routing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxRequestToken {
    pub target: ConversationTarget,
    pub created_at: u64,
    pub turn: u64,
    pub blocked_at: u64,
}

/// Canonical agent state reported by `InboxService`.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum InboxAgentState {
    NeedsYou,
    InProgress,
    Done,
    Idle,
    Error,
    #[default]
    Unknown,
}

/// Single option in an `InboxPermissionDetail`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxPermissionOptionDetail {
    pub key: String,
    pub text: String,
}

/// Structured permission prompt from `InboxEntry` or `PreviewInbox`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxPermissionDetail {
    pub question: String,
    pub command: Option<String>,
    pub options: Vec<InboxPermissionOptionDetail>,
    pub escape: Option<String>,
}

/// Payload for an active inbox entry update on the target terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxStreamEntry {
    pub state: InboxAgentState,
    pub agent: String,
    pub message: Option<String>,
    pub request: Option<InboxRequestToken>,
    pub permission: Option<InboxPermissionDetail>,
}

/// Domain update delivered by `InboxStreamPort` for the target terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InboxStreamEvent {
    Entry(Box<InboxStreamEntry>),
    Removed,
}

/// Status returned by `InboxService/ReplyInbox`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InboxReplyStatus {
    Sent,
    Handled,
    Superseded,
    Unverifiable,
    TerminalUnavailable,
    Unknown,
}

impl InboxReplyStatus {
    /// Name that Home reads.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Sent => "Sent",
            Self::Handled => "Handled",
            Self::Superseded => "Superseded",
            Self::Unverifiable => "Unverifiable",
            Self::TerminalUnavailable => "TerminalUnavailable",
            Self::Unknown => "Unknown",
        }
    }

    /// Why an answer did not go in, or `None` when it did.
    #[must_use]
    pub const fn failure(self) -> Option<AnswerFailureKind> {
        match self {
            Self::Sent => None,
            Self::Handled | Self::Superseded => Some(AnswerFailureKind::Stale),
            Self::TerminalUnavailable => Some(AnswerFailureKind::Unavailable),
            Self::Unverifiable | Self::Unknown => Some(AnswerFailureKind::Unknown),
        }
    }
}

/// Outcome returned by `ConversationTransportPort::reply_inbox`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxReplyOutcome {
    pub status: InboxReplyStatus,
}
