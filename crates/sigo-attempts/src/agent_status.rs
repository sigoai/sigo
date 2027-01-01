//! What the Host daemon sees and says of an agent in a terminal, in the words of this context.

use sigo_types::id::{ChatQuestionId, ChatRequestId, CliSessionId, TerminalRef};

use crate::attempt_machine::CannotLend;
use crate::evidence::RanCommand;
use serde::{Deserialize, Serialize};

/// How much an agent asks before it acts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionMode {
    Asks,
    MayActWithoutAsking,
    DoesNotAsk,
    Unknown,
}

/// What an agent does now.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AgentStatus {
    pub phase: AgentPhase,
    pub limits: Option<AgentLimits>,
    /// The conversation that is open in the terminal.
    pub conversation: Option<AgentConversation>,
    /// The last request that was answered.
    pub answered: Option<AnsweredRequest>,
    /// Everything the Host daemon said except the limits, encoded. Two statuses that differ in it
    /// show that something went on, also where this context has no name for it.
    pub everything_else: Vec<u8>,
}

/// A conversation that an agent keeps under its own ID.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentConversation {
    /// The app of the agent, as `herdr-core` reports it.
    pub agent: String,
    pub id: CliSessionId,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum AgentPhase {
    NotStarted,
    Idle {
        /// The message field holds text that somebody did not send yet.
        unsent_text: bool,
    },
    Working {
        line: String,
    },
    Asking(ShownRequest),
    Panel(AgentPanel),
    /// The terminal cannot be read as a conversation. Says why, as a sentence.
    Unavailable {
        /// Only a shell or something that Sigo does not know runs there.
        no_agent: bool,
        text: String,
    },
    #[default]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AgentLimits {
    /// One, unless the agent has limits for groups of models.
    pub groups: Vec<Vec<LimitWindow>>,
    pub line: String,
    pub used_up: bool,
    /// This very session reported the numbers.
    pub own: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct LimitWindow {
    pub used_percent: Option<u32>,
    pub resets_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnsweredRequest {
    pub request: ChatRequestId,
    /// Who answered: a device, or the name of a Bot.
    pub device: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShownRequestKind {
    Question,
    Permission,
    /// A plain list of the agent program's own: trust, an update.
    List,
}

/// A request that can be answered. Untrusted text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShownRequest {
    pub request: ChatRequestId,
    pub kind: ShownRequestKind,
    pub about: String,
    pub command: String,
    pub files: Vec<RequestFile>,
    pub questions: Vec<RequestQuestion>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequestFile {
    pub path: String,
    pub added: u32,
    pub removed: u32,
    /// A diff, each line with its mark: `+`, `-` or a space.
    pub lines: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequestQuestion {
    pub question: ChatQuestionId,
    pub text: String,
    pub several: bool,
    pub options: Vec<RequestOption>,
    pub own_words: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequestOption {
    pub label: String,
    pub description: String,
}

/// A screen of the agent's own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentPanel {
    pub panel: ChatRequestId,
    /// The lines on it. Empty when what is typed there is a secret.
    pub lines: Vec<String>,
}

/// One answer to one question, as the agent's dialog takes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequestAnswer {
    pub question: ChatQuestionId,
    /// The places of the options, from 0.
    pub options: Vec<usize>,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RefusalCode {
    /// The request is not there any more.
    Stale,
    /// The terminal has text nobody sent.
    Draft,
    Forbidden,
    /// The agent waits for something else first.
    Busy,
    /// Nothing was pressed.
    NotSent,
    /// It was pressed, but the agent did not react as expected.
    NotConfirmed,
    /// Sigo cannot see whether somebody types there. Nothing was pressed.
    FieldNotReadable,
    Unspecified,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentRefusal {
    pub code: RefusalCode,
    pub text: String,
}

/// What an agent did, from its own conversation. All text was written by an agent or a tool.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AgentRecord {
    /// Those of its subagents too, oldest first.
    pub commands: Vec<RanCommand>,
    /// Older commands that are not listed.
    pub commands_left_out: u32,
    /// What was typed to the agent, oldest first.
    pub messages: Vec<String>,
    pub last_words: String,
    /// The conversation is too long to be read back to the asked moment.
    pub cut_off: bool,
}

/// Why a terminal cannot be lent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LendObstacle {
    RemoteMachine,
    NoBotHere,
    AlreadyLent,
    StartedByBot,
    NoAgent,
    NoConversation,
    ConversationUnknown,
    AgentTooNew,
}

impl LendObstacle {
    /// Why the state machine refuses a loan for it.
    pub const fn refusal(self) -> CannotLend {
        match self {
            Self::RemoteMachine | Self::NoBotHere => CannotLend::NotOnThisComputer,
            Self::AlreadyLent => CannotLend::AlreadyLent,
            Self::StartedByBot => CannotLend::StartedByBot,
            Self::NoAgent => CannotLend::NoAgent,
            Self::NoConversation | Self::ConversationUnknown | Self::AgentTooNew => {
                CannotLend::ConversationUnresolved
            }
        }
    }
}

/// What the Host daemon knows of a terminal that a person may want to lend.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalFacts {
    /// Unset when nothing about the terminal itself speaks against a loan.
    pub obstacle: Option<LendObstacle>,
    pub title: String,
    pub agent_name: String,
    pub directory: String,
    pub machine_name: String,
    pub permission_mode: PermissionMode,
    /// What a person lends. Known when there is no obstacle.
    pub conversation: Option<CliSessionId>,
}

/// A terminal with an agent that no Bot started.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentTerminal {
    pub terminal: TerminalRef,
    pub facts: TerminalFacts,
}
