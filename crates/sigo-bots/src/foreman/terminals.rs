//! What the agents of a Bot do right now. The Host daemon reads and types in their terminals.

use std::fmt::Write;
use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use sigo_protocol::chat::v1::chat_status::Phase;
use sigo_protocol::chat::v1::{ChatQuestionAnswer, ChatRefusal, ChatStatus};
use sigo_protocol::runtime::v1::{AttemptRecord, AttemptTerminal};
use sigo_types::id::BotId;
use thiserror::Error;
use tokio::sync::mpsc;

use super::state::fence;
use crate::attempt_machine::{AttemptTerminal as WorksIn, TaskOutcome};
use crate::attempts::Attempts;
use crate::local_tasks::LocalTaskWork;

/// The Bot answers without the terminals when they take longer than this together.
const LOOK_TIMEOUT: Duration = Duration::from_secs(5);

pub type TerminalCallFuture<'a, T> =
    Pin<Box<dyn Future<Output = Result<T, TerminalCallError>> + Send + 'a>>;

/// Why a call about the terminal of an Attempt did not work.
#[derive(Debug, Error)]
pub enum TerminalCallError {
    /// No live terminal of the Attempt can be reached. Not a proof that it ended: its core may be
    /// away for a moment.
    #[error("The terminal of the Attempt cannot be reached.")]
    Gone,
    /// Nothing was done.
    #[error("The Host daemon does not answer: {0}")]
    Unavailable(String),
    #[error("{}", .0.text)]
    Refused(ChatRefusal),
    /// The conversation of the agent cannot be read. Says why.
    #[error("{0}")]
    Unreadable(String),
    /// What was sent may have arrived. Look before sending it again.
    #[error("It is unknown whether the agent has it.")]
    Unknown,
}

/// The terminals of Attempts, as the Host daemon reads them and types into them for a Bot.
pub trait AttemptTerminalsPort: Send + Sync + 'static {
    /// The status now and after every change. It ends when the terminal or the connection is gone;
    /// `look` then tells which.
    fn watch(
        &self,
        terminal: AttemptTerminal,
    ) -> TerminalCallFuture<'_, mpsc::Receiver<ChatStatus>>;
    fn look(&self, terminal: AttemptTerminal) -> TerminalCallFuture<'_, ChatStatus>;
    /// What the agent did since `since`, in Unix milliseconds.
    fn record(
        &self,
        terminal: AttemptTerminal,
        since: i64,
    ) -> TerminalCallFuture<'_, AttemptRecord>;
    /// `send_id` is made up once per message.
    fn send(
        &self,
        terminal: AttemptTerminal,
        send_id: String,
        text: String,
    ) -> TerminalCallFuture<'_, ()>;
    /// Answers the request `request_id`, which a `ChatStatus` named.
    fn answer(
        &self,
        terminal: AttemptTerminal,
        request_id: String,
        answers: Vec<ChatQuestionAnswer>,
    ) -> TerminalCallFuture<'_, ()>;
}

/// One line for every agent that works for `bot` now, as untrusted text. `None` without any.
pub(crate) async fn describe_agents(
    terminals: &dyn AttemptTerminalsPort,
    work: &LocalTaskWork,
    bot: &BotId,
    bot_name: &str,
) -> Option<String> {
    let (work, id) = (work.clone(), bot.clone());
    let running = tokio::task::spawn_blocking(move || running_attempts(&work, &id)).await;
    let mut text = String::new();
    let look = async {
        for (attempt, label) in running.ok()?.unwrap_or_default() {
            let terminal = AttemptTerminal {
                bot_id: bot.to_string(),
                bot_name: bot_name.to_owned(),
                attempt_id: label,
            };
            let doing = match terminals.look(terminal).await {
                Ok(status) => describe(&status),
                Err(error) => error.to_string(),
            };
            let _ = writeln!(text, "Attempt {attempt}: {doing}");
        }
        Some(())
    };
    let _ = tokio::time::timeout(LOOK_TIMEOUT, look).await;
    (!text.is_empty()).then(|| {
        let text = format!("What the agents do right now:\n{text}");
        fence(&text, "sigo:attempts")
    })
}

/// The running Attempts in terminals of the Bot, each with the Attempt its terminal is labeled with.
fn running_attempts(
    work: &LocalTaskWork,
    bot: &BotId,
) -> Result<Vec<(String, String)>, crate::attempts::AttemptsError> {
    work.attempts.snapshot(|conn| {
        let mut running = Vec::new();
        for task in Attempts::tasks_of(conn, bot)? {
            let (state, _) = work.attempts.read_in(conn, &task)?;
            if state.outcome != TaskOutcome::Open {
                continue;
            }
            if let Some(attempt) = state.unfinished_attempt()
                && attempt.has_agent()
                && let WorksIn::Bot(terminal) = &attempt.terminal
            {
                running.push((
                    attempt.id.as_str().to_owned(),
                    terminal.label().as_str().to_owned(),
                ));
            }
        }
        Ok(running)
    })
}

fn describe(status: &ChatStatus) -> String {
    let doing = doing(status);
    match &status.limits {
        // The numbers may come from another agent of this computer, so this is a hint for the Bot.
        Some(limits) if limits.used_up => {
            format!("{doing}. Its usage limit seems used up: {}", limits.line)
        }
        _ => doing,
    }
}

fn doing(status: &ChatStatus) -> String {
    match &status.phase {
        Some(Phase::NotStarted(_)) => "has not started".to_owned(),
        Some(Phase::Idle(_)) => "idle, with nothing reported".to_owned(),
        Some(Phase::Working(working)) if working.line.is_empty() => "working".to_owned(),
        Some(Phase::Working(working)) => format!("working: {}", working.line),
        Some(Phase::Asking(asking)) => {
            let request = asking.request.as_ref();
            let asked = request.map_or("", |request| match request.questions.first() {
                Some(question) if request.command.is_empty() => question.text.as_str(),
                _ => request.command.as_str(),
            });
            format!("waits for an answer: {asked}")
        }
        Some(Phase::Panel(_)) => "waits on a screen of its own".to_owned(),
        Some(Phase::Unavailable(why)) => why.text.clone(),
        None => "unknown".to_owned(),
    }
}
