//! The Bot as a foreman (ADR-0103): what it may do with its **Local Tasks**, and how it is woken
//! when one of them needs it.
//!
//! What an agent or a Task says reaches the model only as untrusted text. The limits are in the
//! Attempt state machine, so a command from a tainted turn needs no approval and can do no more
//! than one from a clean turn.

mod lender;
mod messenger;
mod offer;
mod requests;
mod result;
mod state;
mod terminals;
mod tools;
mod wake;
mod watcher;

pub(crate) use self::lender::Lender;
pub(crate) use self::messenger::Messenger;
pub(crate) use self::offer::{propose_terminals, read_terminals};
pub(crate) use self::requests::{AnswerSender, Asked, AskedKind, Record, Records, RequestIntake};
pub(crate) use self::result::read_result;
pub use self::terminals::{AttemptTerminalsPort, TerminalCallError, TerminalCallFuture};
pub(crate) use self::terminals::{describe_agents, lent_ref, reach};
pub(crate) use self::tools::{PLACE_QUESTION, run_tool, tool_specs};
pub(crate) use self::wake::BotWaker;
pub use self::watcher::Patience;
pub(crate) use self::watcher::TerminalWatcher;
