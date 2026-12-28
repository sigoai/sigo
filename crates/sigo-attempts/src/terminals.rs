//! What the agents of a Bot do right now. The Host daemon reads and types in their terminals.

use sigo_types::BoxFuture;
use sigo_types::id::{BotId, ChatRequestId, ChatSendId, CliSessionId, TerminalRef};
use thiserror::Error;
use tokio::sync::mpsc;

use super::agent_status::{
    AgentRecord, AgentRefusal, AgentStatus, AgentTerminal, RequestAnswer, TerminalFacts,
};
use crate::attempt_machine::AttemptTerminal;

/// Why a call about the terminal of an Attempt did not work.
#[derive(Debug, Error)]
pub enum TerminalCallError {
    /// No live terminal of the Attempt can be reached. For a Bot terminal that is no proof that it
    /// ended, since its core may be away for a moment. A Lent terminal is known by its address, so
    /// it has ended.
    #[error("The terminal of the Attempt cannot be reached.")]
    Gone,
    /// Nothing was done.
    #[error("The Host daemon does not answer: {0}")]
    Unavailable(String),
    #[error("{}", .0.text)]
    Refused(AgentRefusal),
    /// The conversation of the agent cannot be read. Says why.
    #[error("{0}")]
    Unreadable(String),
    /// What was sent may have arrived. Look before sending it again.
    #[error("It is unknown whether the agent has it.")]
    Unknown,
}

/// The terminal of an Attempt, for the Bot that reads and types there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotsTerminal {
    pub bot_id: Option<BotId>,
    /// Shown as the one who answered.
    pub bot_name: String,
    pub terminal: AttemptTerminal,
    /// The conversation that was lent with a Lent terminal. The Host daemon reads and types in no
    /// other, and calls a Lent terminal without one gone.
    pub conversation: Option<CliSessionId>,
}

impl BotsTerminal {
    pub fn new(
        bot: &BotId,
        bot_name: &str,
        terminal: &AttemptTerminal,
        conversation: Option<CliSessionId>,
    ) -> Self {
        Self {
            bot_id: Some(bot.clone()),
            bot_name: bot_name.to_owned(),
            terminal: terminal.clone(),
            conversation,
        }
    }

    pub fn for_assignee(
        assignee: &sigo_tasks::LocalAssignee,
        bot_name: &str,
        terminal: &AttemptTerminal,
        conversation: Option<CliSessionId>,
    ) -> Self {
        match assignee {
            sigo_tasks::LocalAssignee::Bot(bot) => Self::new(bot, bot_name, terminal, conversation),
            sigo_tasks::LocalAssignee::Person => Self {
                bot_id: None,
                bot_name: String::new(),
                terminal: terminal.clone(),
                conversation,
            },
        }
    }

    pub const fn is_lent(&self) -> bool {
        matches!(self.terminal, AttemptTerminal::Lent(_))
    }
}

/// The terminals of Attempts, as the Host daemon reads them and types into them for a Bot.
pub trait AttemptTerminalsPort: Send + Sync + 'static {
    /// The status now and after every change. It ends when the terminal or the connection is gone;
    /// `look` then tells which.
    fn watch(
        &self,
        terminal: BotsTerminal,
    ) -> BoxFuture<'_, Result<mpsc::Receiver<AgentStatus>, TerminalCallError>>;
    fn look(&self, terminal: BotsTerminal)
    -> BoxFuture<'_, Result<AgentStatus, TerminalCallError>>;
    /// What the agent did since `since`, in Unix milliseconds.
    fn record(
        &self,
        terminal: BotsTerminal,
        since: i64,
    ) -> BoxFuture<'_, Result<AgentRecord, TerminalCallError>>;
    /// `send` is made up once per message.
    fn send(
        &self,
        terminal: BotsTerminal,
        send: ChatSendId,
        text: String,
    ) -> BoxFuture<'_, Result<(), TerminalCallError>>;
    /// Answers `request`, which an `AgentStatus` named.
    fn answer(
        &self,
        terminal: BotsTerminal,
        request: ChatRequestId,
        answers: Vec<RequestAnswer>,
    ) -> BoxFuture<'_, Result<(), TerminalCallError>>;
    /// What is known of a terminal that a person may want to lend.
    fn examine(
        &self,
        terminal: TerminalRef,
    ) -> BoxFuture<'_, Result<TerminalFacts, TerminalCallError>>;
    /// The terminals with an agent that no Bot started, also those on Remote machines.
    fn agents(&self) -> BoxFuture<'_, Result<Vec<AgentTerminal>, TerminalCallError>>;
}
