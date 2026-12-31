//! What an adapter reads out of an agent's transcript, before it becomes a Chat state (ADR-0102).
//! It never leaves the Host daemon.

use sigo_types::id::{ProviderTaskId, ProviderToolId};
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Entry {
    Message(MessageEntry),
    Thinking(ThinkingEntry),
    ToolCall(ToolCallEntry),
    ToolResult(ToolResultEntry),
    Command(CommandEntry),
    CommandOutput(CommandOutputEntry),
    Notice(NoticeEntry),
    Plan(PlanEntry),
    Queue(QueueEntry),
}

impl Entry {
    /// What the person asked the agent here. A command without words after it, such as `/model`, asks for nothing.
    pub(crate) fn asked(&self) -> Option<&str> {
        match self {
            Self::Message(message) if message.kind == MessageKind::User => Some(&message.text),
            Self::Command(command) => {
                let (name, words) = command.text.split_once(char::is_whitespace)?;
                (name.starts_with('/') && !words.trim().is_empty()).then_some(&command.text)
            }
            _ => None,
        }
    }

    /// The stable id that tells a repeated record.
    pub(crate) fn id(&self) -> &str {
        match self {
            Self::Message(e) => &e.id,
            Self::Thinking(e) => &e.id,
            Self::ToolCall(e) => &e.id,
            Self::ToolResult(e) => &e.id,
            Self::Command(e) => &e.id,
            Self::CommandOutput(e) => &e.id,
            Self::Notice(e) => &e.id,
            Self::Plan(e) => &e.id,
            Self::Queue(e) => &e.id,
        }
    }

    /// When it was written, in Unix milliseconds; 0 when the record does not say.
    pub(crate) fn at_ms(&self) -> i64 {
        let at = match self {
            Self::Message(e) => &e.at,
            Self::Thinking(e) => &e.at,
            Self::ToolCall(e) => &e.at,
            Self::ToolResult(e) => &e.at,
            Self::Command(e) => &e.at,
            Self::CommandOutput(e) => &e.at,
            Self::Notice(e) => &e.at,
            Self::Plan(e) => &e.at,
            Self::Queue(e) => &e.at,
        };
        crate::words::at_ms(at.as_deref())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum MessageKind {
    #[default]
    User,
    Assistant,
    Compaction,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct MessageEntry {
    pub id: String,
    pub kind: MessageKind,
    pub text: String,
    pub at: Option<String>,
    /// Questions the agent asked in this message without stopping for them (Codex).
    pub ask: Vec<AskQuestion>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct ThinkingEntry {
    pub id: String,
    pub text: String,
    pub at: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum ToolKind {
    Command,
    File,
    Edit,
    Search,
    Agent,
    #[default]
    Other,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct ToolInputPair {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct AskOption {
    pub label: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct AskQuestion {
    pub question: String,
    pub options: Vec<AskOption>,
    /// Several options fit.
    pub multiple: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ToolCallEntry {
    pub id: String,
    pub tool_use_id: ProviderToolId,
    pub tool: ToolKind,
    pub name: String,
    pub text: String,
    /// Where a search looked.
    pub scope: Option<String>,
    /// The whole path of the file it is about.
    pub file: Option<String>,
    pub input: Vec<ToolInputPair>,
    pub description: Option<String>,
    pub agent_type: Option<String>,
    /// The questions this call waits on.
    pub ask: Vec<AskQuestion>,
    /// The call of the subagent that made this one.
    pub parent: Option<String>,
    pub at: Option<String>,
}

impl ToolCallEntry {
    pub(crate) fn new(tool_use_id: ProviderToolId) -> Self {
        Self {
            tool_use_id,
            id: String::new(),
            tool: ToolKind::default(),
            name: String::new(),
            text: String::new(),
            scope: None,
            file: None,
            input: Vec::new(),
            description: None,
            agent_type: None,
            ask: Vec::new(),
            parent: None,
            at: None,
        }
    }
}

#[cfg(test)]
impl Default for ToolCallEntry {
    fn default() -> Self {
        Self::new("test-tool".parse().unwrap())
    }
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct ToolHunk {
    pub old_start: u32,
    pub new_start: u32,
    pub lines: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum ToolResultStatus {
    #[default]
    Done,
    Failed,
    Interrupted,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ToolResultEntry {
    pub id: String,
    pub tool_use_id: ProviderToolId,
    pub status: ToolResultStatus,
    pub text: String,
    /// How many lines it had before it was cut.
    pub line_count: u32,
    pub exit_code: Option<i32>,
    pub first_line: Option<u32>,
    pub total_lines: Option<u32>,
    pub hunks: Vec<ToolHunk>,
    pub added: u32,
    pub removed: u32,
    /// The call only started something that goes on by itself.
    pub background: bool,
    pub task_id: Option<ProviderTaskId>,
    pub tool_count: Option<u32>,
    pub duration_ms: Option<u64>,
    pub parent: Option<String>,
    pub at: Option<String>,
}

impl ToolResultEntry {
    pub(crate) fn new(tool_use_id: ProviderToolId) -> Self {
        Self {
            tool_use_id,
            id: String::new(),
            status: ToolResultStatus::default(),
            text: String::new(),
            line_count: Default::default(),
            exit_code: None,
            first_line: None,
            total_lines: None,
            hunks: Vec::new(),
            added: Default::default(),
            removed: Default::default(),
            background: Default::default(),
            task_id: None,
            tool_count: None,
            duration_ms: None,
            parent: None,
            at: None,
        }
    }
}

#[cfg(test)]
impl Default for ToolResultEntry {
    fn default() -> Self {
        Self::new("test-tool".parse().unwrap())
    }
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct CommandEntry {
    pub id: String,
    pub text: String,
    pub at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct CommandOutputEntry {
    pub id: String,
    pub text: String,
    pub at: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum NoticeTone {
    #[default]
    Done,
    Failed,
    Stopped,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct NoticeEntry {
    pub id: String,
    pub text: String,
    pub tone: NoticeTone,
    /// It arrived while the agent worked, so it starts no turn.
    pub mid_turn: bool,
    /// The background call that ended with it.
    pub tool_use_id: Option<ProviderToolId>,
    pub result: Option<String>,
    pub tool_count: Option<u32>,
    pub duration_ms: Option<u64>,
    pub at: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum PermissionFileChange {
    Add,
    #[default]
    Update,
    Delete,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct PermissionFile {
    pub path: String,
    pub change: PermissionFileChange,
    pub move_to: Option<String>,
    pub lines: Vec<String>,
}

/// What a permission hook says the agent wants to do. The options come from the screen.
#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct PermissionEntry {
    pub id: String,
    pub question: String,
    pub command: Option<String>,
    pub files: Vec<PermissionFile>,
    /// `files` is not all that would change.
    pub cut: bool,
    pub at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum PlanTaskStatus {
    #[default]
    Pending,
    InProgress,
    Completed,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct PlanTask {
    pub key: String,
    pub text: Option<String>,
    /// How it reads while the agent works on it.
    pub active: Option<String>,
    pub status: PlanTaskStatus,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct PlanEntry {
    pub id: String,
    /// These are all tasks; otherwise only the ones that changed.
    pub replace: bool,
    pub tasks: Vec<PlanTask>,
    pub at: Option<String>,
}

/// A message that waits for the turn to end.
#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct QueueEntry {
    pub id: String,
    /// It starts to wait; otherwise one stops waiting, the oldest when no text says which.
    pub waits: bool,
    pub text: String,
    pub at: Option<String>,
}
