//! Chat state and actions, shared by the agent adapters and terminal sessions.

use sigo_types::id::{
    ChatOptionId, ChatPanelId, ChatQuestionId, ChatRequestId, ChatRowId, ChatSendId, CliSessionId,
};

pub(crate) enum Input {
    Key(String),
    Text(String),
}

pub(crate) struct ChatQuestionAnswer {
    pub question_id: ChatQuestionId,
    pub option_ids: Vec<ChatOptionId>,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Kind {
    You(ChatYou),
    Reply(ChatReply),
    Steps(ChatSteps),
    Agent(ChatAgent),
    Notice(ChatNotice),
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum StatusPhase {
    NotStarted(ChatNotStarted),
    Idle(ChatIdle),
    Working(ChatWorking),
    Asking(ChatRequest),
    Panel(ChatPanel),
    Unavailable(ChatUnavailable),
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatRow {
    pub id: ChatRowId,
    pub at: i64,
    pub end: Option<ChatTurnEnd>,
    pub opens: bool,
    pub kind: Kind,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct ChatYou {
    pub text: String,
    pub images: Vec<String>,
    pub command: bool,
    pub send_id: Option<ChatSendId>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatReply {
    pub text: String,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatSteps {
    pub line: String,
    pub problem: String,
    pub running: bool,
    pub step: Option<ChatStep>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ChatStepKind {
    Command,
    File,
    Edit,
    Search,
    Thinking,
    Question,
    Agent,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ChatWorkState {
    Unspecified,
    Running,
    Done,
    Failed,
    Stopped,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatStep {
    pub id: ChatRowId,
    pub kind: ChatStepKind,
    pub verb: String,
    pub subject: String,
    pub note: String,
    pub problem: String,
    pub added: u32,
    pub removed: u32,
    pub state: ChatWorkState,
    pub duration_ms: i64,
    pub opens: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatAgent {
    pub name: String,
    pub task: String,
    pub line: String,
    pub state: ChatWorkState,
    pub background: bool,
    pub tools: u32,
    pub duration_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ChatNoticeTone {
    Plain,
    Failed,
    Divider,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatNotice {
    pub text: String,
    pub code: String,
    pub tone: ChatNoticeTone,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatTurnEnd {
    pub at: i64,
    pub duration_ms: i64,
    pub files: Vec<ChatFileChange>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatFileChange {
    pub path: String,
    pub file: String,
    pub added: u32,
    pub removed: u32,
    pub lines: Vec<ChatLine>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ChatLineKind {
    Plain,
    Added,
    Removed,
    Head,
    Quiet,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatLine {
    pub text: String,
    pub number: u32,
    pub kind: ChatLineKind,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct ChatDetail {
    pub steps: Vec<ChatStep>,
    pub lines: Vec<ChatLine>,
    pub text: String,
    pub foot: String,
    pub file: String,
    pub line: u32,
    pub diff: bool,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct ChatStatus {
    pub tasks: Option<ChatTasks>,
    pub background: Option<ChatBackground>,
    pub queued: Vec<ChatQueued>,
    pub settings: Vec<ChatSetting>,
    pub limits: Option<ChatLimits>,
    pub answered: Option<ChatAnswered>,
    pub phase: StatusPhase,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatNotStarted {
    pub example: String,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatIdle {
    pub suggestion: String,
    /// The message field of the terminal holds text that somebody did not send yet.
    pub unsent_text: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatWorking {
    pub since: i64,
    pub line: String,
    pub agents: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ChatRequestKind {
    Question,
    Permission,
    List,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatRequest {
    pub id: ChatRequestId,
    pub kind: ChatRequestKind,
    pub about: String,
    pub command: String,
    pub files: Vec<ChatFileChange>,
    pub questions: Vec<ChatQuestion>,
    pub since: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatQuestion {
    pub id: ChatQuestionId,
    pub text: String,
    pub several: bool,
    pub options: Vec<ChatOption>,
    pub own_words: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatOption {
    pub id: ChatOptionId,
    pub label: String,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatPanel {
    pub id: ChatPanelId,
    pub screen: std::sync::Arc<crate::paint::Screen>,
    pub keys: Vec<ChatPanelKey>,
    pub link: String,
    pub title: String,
    pub text: String,
    pub secret: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatPanelKey {
    pub key: String,
    pub label: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ChatUnavailableReason {
    Unspecified,
    NoAgent,
    NotReadable,
    NoTerminal,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatUnavailable {
    pub reason: ChatUnavailableReason,
    pub text: String,
    pub panel: Option<ChatPanel>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatTasks {
    pub line: String,
    pub now: String,
    pub tasks: Vec<ChatTask>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatTask {
    pub id: String,
    pub text: String,
    pub state: ChatWorkState,
    pub since: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatBackground {
    pub line: String,
    pub items: Vec<ChatBackgroundItem>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatBackgroundItem {
    pub id: ChatRowId,
    pub text: String,
    pub state: ChatWorkState,
    pub since: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatQueued {
    pub id: ChatRowId,
    pub text: String,
    pub send_id: Option<ChatSendId>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatSetting {
    pub id: String,
    pub name: String,
    pub value: String,
    pub waiting: String,
    pub problem: String,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatChoice {
    pub id: String,
    pub label: String,
    pub description: String,
    pub current: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatLimits {
    pub groups: Vec<ChatLimitGroup>,
    pub reported_at: i64,
    pub from_another: bool,
    pub line: String,
    pub used_percent: Option<u32>,
    pub used_up: bool,
    /// This very session reported the numbers.
    pub own: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatLimitGroup {
    pub name: String,
    pub windows: Vec<ChatLimitWindow>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatLimitWindow {
    pub name: String,
    pub used_percent: Option<u32>,
    pub resets_at: i64,
    pub paid_credits: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatAnswered {
    pub request_id: ChatRequestId,
    pub question: String,
    pub answer: String,
    pub device: String,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatFull {
    pub agent: String,
    pub agent_name: String,
    pub conversation: Option<CliSessionId>,
    pub rows: Vec<ChatRow>,
    pub older: bool,
    pub status: ChatStatus,
    pub may_type: bool,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct ChatChanged {
    pub added: Vec<ChatRow>,
    pub replaced: Vec<ChatRow>,
    pub status: Option<ChatStatus>,
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum ChatCommandsProblem {
    #[error("This terminal is gone.")]
    TerminalGone,
    #[error("Commands and skills are not listed on a remote machine yet.")]
    RemoteMachine,
    #[error("Sigo knows no agent in this terminal.")]
    UnknownAgent,
    #[error("{text}")]
    Query {
        text: String,
        #[source]
        source: std::sync::Arc<crate::query::QueryFailed>,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatCommand {
    pub name: String,
    pub description: String,
    pub hint: String,
    pub kind: ChatCommandKind,
    pub source: ChatCommandSource,
    pub aliases: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ChatCommandKind {
    Command,
    Skill,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ChatCommandSource {
    Project,
    Builtin,
    Personal,
    Plugin,
    System,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ChatRefusalCode {
    Stale,
    Draft,
    Forbidden,
    Busy,
    NotSent,
    NotConfirmed,
    /// Only for a Bot, which cannot see whether somebody types.
    FieldNotReadable,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChatRefusal {
    pub code: ChatRefusalCode,
    pub text: String,
    pub draft: String,
}

impl Default for StatusPhase {
    fn default() -> Self {
        Self::Unavailable(ChatUnavailable {
            reason: ChatUnavailableReason::Unspecified,
            text: String::new(),
            panel: None,
        })
    }
}

impl ChatStep {
    pub(crate) fn new(
        id: ChatRowId,
        kind: ChatStepKind,
        verb: String,
        state: ChatWorkState,
    ) -> Self {
        Self {
            id,
            kind,
            verb,
            state,
            subject: String::new(),
            note: String::new(),
            problem: String::new(),
            added: 0,
            removed: 0,
            duration_ms: 0,
            opens: false,
        }
    }
}
