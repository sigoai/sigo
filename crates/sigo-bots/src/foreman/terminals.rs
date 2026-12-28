//! What the agents of a Bot do right now. The Host daemon reads and types in their terminals.

use std::fmt::Write;
use std::time::Duration;

use sigo_types::BoxFuture;
use sigo_types::id::{BotId, ChatRequestId, ChatSendId, CliSessionId, TerminalRef};
use thiserror::Error;
use tokio::sync::mpsc;

use super::agent_status::{
    AgentPhase, AgentRecord, AgentRefusal, AgentStatus, AgentTerminal, RequestAnswer, TerminalFacts,
};
use super::state::fence;
use crate::attempt_machine::{AttemptTerminal, TaskOutcome};
use crate::attempts::{Attempts, AttemptsError};
use crate::local_tasks::LocalTaskWork;

/// The Bot answers without the terminals when they take longer than this together.
const LOOK_TIMEOUT: Duration = Duration::from_secs(5);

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
    pub(crate) fn new(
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

    pub(crate) fn for_assignee(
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

    pub(crate) const fn is_lent(&self) -> bool {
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

/// One line for every agent that works for `bot` now, as untrusted text. `None` without any.
pub(crate) async fn describe_agents(
    terminals: &dyn AttemptTerminalsPort,
    work: &LocalTaskWork,
    bot: &BotId,
    bot_name: &str,
) -> Option<String> {
    let running = running_attempts(work, bot).await.unwrap_or_default();
    let mut text = String::new();
    let look = async {
        for (attempt, terminal, conversation) in running {
            let terminal = BotsTerminal::new(bot, bot_name, &terminal, conversation);
            let doing = match terminals.look(terminal).await {
                Ok(status) => describe(&status),
                Err(error) => error.to_string(),
            };
            let _ = writeln!(text, "Attempt {attempt}: {doing}");
        }
    };
    let _ = tokio::time::timeout(LOOK_TIMEOUT, look).await;
    (!text.is_empty()).then(|| {
        let text = format!("What the agents do right now:\n{text}");
        fence(&text, "sigo:attempts")
    })
}

/// The running Attempts of the Bot, each with its terminal.
async fn running_attempts(
    work: &LocalTaskWork,
    bot: &BotId,
) -> Result<Vec<(String, AttemptTerminal, Option<CliSessionId>)>, AttemptsError> {
    let bot = bot.clone();
    work.attempts
        .snapshot(move |attempts, conn| {
            let mut running = Vec::new();
            for task in Attempts::tasks_of(conn, &bot)? {
                let (state, _) = attempts.read_in(conn, &task)?;
                if state.outcome != TaskOutcome::Open {
                    continue;
                }
                if let Some(attempt) = state.unfinished_attempt()
                    && attempt.has_agent()
                {
                    let conversation = Attempts::lent_conversation(conn, &task, &attempt.terminal)?;
                    running.push((
                        attempt.id.as_str().to_owned(),
                        attempt.terminal.clone(),
                        conversation,
                    ));
                }
            }
            Ok(running)
        })
        .await
}

fn describe(status: &AgentStatus) -> String {
    let doing = doing(&status.phase);
    match &status.limits {
        // The numbers may come from another agent of this computer, so this is a hint for the Bot.
        Some(limits) if limits.used_up => {
            format!("{doing}. Its usage limit seems used up: {}", limits.line)
        }
        _ => doing,
    }
}

fn doing(phase: &AgentPhase) -> String {
    match phase {
        AgentPhase::NotStarted => "has not started".to_owned(),
        AgentPhase::Idle { .. } => "idle, with nothing reported".to_owned(),
        AgentPhase::Working { line } if line.is_empty() => "working".to_owned(),
        AgentPhase::Working { line } => format!("working: {line}"),
        AgentPhase::Asking(request) => {
            let asked = match request.questions.first() {
                Some(question) if request.command.is_empty() => question.text.as_str(),
                _ => request.command.as_str(),
            };
            format!("waits for an answer: {asked}")
        }
        AgentPhase::Panel(_) => "waits on a screen of its own".to_owned(),
        AgentPhase::Unavailable { text, .. } => text.clone(),
        AgentPhase::Unknown => "unknown".to_owned(),
    }
}
