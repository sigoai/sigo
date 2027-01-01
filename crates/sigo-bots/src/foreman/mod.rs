//! The Bot as a foreman (ADR-0103): what it may do with its **Local Tasks**, and how it is woken
//! when one of them needs it.
//!
//! What an agent or a Task says reaches the model only as untrusted text. The limits are in the
//! Attempt state machine, so a command from a tainted turn needs no approval and can do no more
//! than one from a clean turn.

use sigo_attempts::agent_status;
use sigo_attempts::lender;
use sigo_attempts::messenger;
mod named_places;
mod offer;
mod requests;
mod result;
mod state;
mod terminals;
mod tools;
mod wake;
use sigo_attempts::watcher;

pub use self::agent_status::{
    AgentConversation, AgentLimits, AgentPanel, AgentPhase, AgentRecord, AgentRefusal, AgentStatus,
    AgentTerminal, AnsweredRequest, LendObstacle, LimitWindow, RefusalCode, RequestAnswer,
    RequestFile, RequestOption, RequestQuestion, ShownRequest, ShownRequestKind, TerminalFacts,
};
pub(crate) use self::lender::Lender;
pub(crate) use self::messenger::Messenger;
pub(crate) use self::offer::{propose_terminals, read_terminals};
pub(crate) use self::requests::{Asked, AskedKind, BotPolicy, Record, Records};
pub(crate) use self::result::read_result;
pub(crate) use self::state::describe_for_owner;
pub(crate) use self::terminals::describe_agents;
pub use self::terminals::{
    AttemptTerminalsPort, BotsTerminal, TerminalAssignee, TerminalCallError,
};
pub(crate) use self::tools::{
    ForemanError, attachments, create_task_in, name_attachments_in, new_task, place_question,
    read_outside_tasks, run_tool, tool_specs,
};
pub(crate) use self::wake::SupervisorWaker;
pub use self::watcher::Patience;
pub(crate) use self::watcher::TerminalWatcher;
pub(crate) use sigo_attempts::intake::{AnswerSender, RequestIntake};
