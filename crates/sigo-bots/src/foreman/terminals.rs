//! What the agents of a Bot do right now.

use std::fmt::Write;
use std::time::Duration;

use sigo_types::id::{BotId, CliSessionId};

use super::agent_status::{AgentPhase, AgentStatus};
use super::state::fence;
use crate::attempt_machine::{AttemptTerminal, TaskOutcome};
use crate::attempts::{Attempts, AttemptsError};
use crate::local_tasks::LocalTaskWork;
pub use sigo_attempts::terminals::{
    AttemptTerminalsPort, BotsTerminal, TerminalAssignee, TerminalCallError,
};

const LOOK_TIMEOUT: Duration = Duration::from_secs(5);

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
            for task in LocalTaskWork::tasks_of(conn, &bot)? {
                let (state, _) = attempts.read_in(conn, &task)?;
                if state.outcome != TaskOutcome::Open {
                    continue;
                }
                if let Some(attempt) = state.unfinished_attempt()
                    && attempt.has_agent()
                    && let Some(terminal) = attempt.terminal()
                {
                    let conversation = Attempts::lent_conversation(conn, &task, terminal)?;
                    running.push((
                        attempt.id.as_str().to_owned(),
                        terminal.clone(),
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
