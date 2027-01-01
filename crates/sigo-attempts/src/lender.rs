//! Gives a lent agent its Task when it waits for a message, and ends loans (ADR-0104).

use std::path::PathBuf;
use std::sync::Arc;

use rusqlite::Connection;
use sigo_tasks::TaskRequirements;
use sigo_types::BoxFuture;
use sigo_types::id::{ChatSendId, TaskId};
use sigo_types::report_command::ReportCommand;
use uuid::Uuid;

use super::agent_status::{AgentPhase, AgentStatus, RefusalCode};
use super::intake::may_have_arrived;
use super::messenger::{NotSent, utf8};
use super::terminals::{AttemptTerminalsPort, BotsTerminal, TerminalCallError};
use crate::SupervisorProfile;
use crate::attempt_machine::{AttemptEffect, AttemptId};
use crate::attempts::{
    AgentIs, AttemptExecutor, AttemptFiles, Attempts, AttemptsError, EffectOutcome, Giving,
    MessageWait, PendingEffect, ReportToken, lent_opening, lent_text,
};

/// Carries out [`AttemptEffect::GiveRequirements`] and [`AttemptEffect::ReturnTerminal`], and hands
/// every other effect to `next`.
pub struct Lender {
    pub attempts: Attempts,
    pub profiles: Arc<dyn SupervisorProfile>,
    pub terminals: Option<Arc<dyn AttemptTerminalsPort>>,
    pub state_dir: PathBuf,
    /// The `sigo` that agents report with.
    pub sigo_program: PathBuf,
    pub files: AttemptFiles,
    pub next: Arc<dyn AttemptExecutor>,
}

/// What the agent of a loan has to be told.
struct Terms {
    terminal: BotsTerminal,
    since_ms: i64,
    task: TaskRequirements,
    earlier_feedback: Vec<String>,
    giving: Giving,
}

impl AttemptExecutor for Lender {
    fn carry_out<'a>(&'a self, effect: &'a PendingEffect) -> BoxFuture<'a, EffectOutcome> {
        match (&effect.effect, &self.terminals) {
            // The loan ended with the transition. Its terminal and its agent are left alone.
            (AttemptEffect::ReturnTerminal(_), _) => {
                Box::pin(std::future::ready(EffectOutcome::Done))
            }
            (AttemptEffect::GiveRequirements { attempt }, Some(terminals)) => {
                Box::pin(async move {
                    let given = self.give(effect, attempt, &**terminals).await;
                    outcome(&self.attempts, effect, given).await
                })
            }
            _ => self.next.carry_out(effect),
        }
    }

    fn takes<'a>(&'a self, effect: &'a PendingEffect) -> BoxFuture<'a, bool> {
        match &effect.effect {
            AttemptEffect::ReturnTerminal(_) => Box::pin(async { true }),
            // Until the agent waits for a message nothing has to look: the watcher stores when it
            // does, which has this asked again.
            AttemptEffect::GiveRequirements { attempt } => Box::pin(async move {
                self.terminals.is_some()
                    && !self.files.is_waiting(&effect.task).await
                    && terms(&self.attempts, &*self.profiles, effect, attempt)
                        .await
                        .is_ok_and(|(terms, agent)| match terms.giving {
                            Giving::Drafting => false,
                            Giving::Given => true,
                            Giving::WaitsForAgent | Giving::WaitsForField => {
                                agent == AgentIs::Waits
                            }
                        })
            }),
            _ => self.next.takes(effect),
        }
    }
}

/// What `attempt` has to be told, and what was last seen of its agent.
async fn terms(
    attempts: &Attempts,
    profiles: &dyn SupervisorProfile,
    effect: &PendingEffect,
    attempt: &AttemptId,
) -> Result<(Terms, AgentIs), AttemptsError> {
    let bot_name = profiles
        .profile(effect.bot()?)
        .await?
        .map_or_else(String::new, |bot| bot.name);
    let (task_id, bot, attempt) = (effect.task.clone(), effect.bot()?.clone(), attempt.clone());
    let read = move |attempts: &Attempts, conn: &Connection| {
        let (work, records) = attempts.read_in(conn, &task_id)?;
        let (state, record) = work
            .attempts
            .iter()
            .zip(&records)
            .find(|(state, _)| state.id == attempt)
            .filter(|(state, _)| state.is_unfinished())
            .ok_or(AttemptsError::NotFound)?;
        let terminal = state
            .terminal()
            .filter(|terminal| work.holds(terminal))
            .ok_or(AttemptsError::NotFound)?;
        let loan = Attempts::loan_for(conn, &task_id)?.ok_or(AttemptsError::NotFound)?;
        let task = attempts.requirements_in(conn, &task_id)?;
        Ok((
            Terms {
                terminal: BotsTerminal::new(&bot, &bot_name, terminal, loan.conversation.clone()),
                since_ms: record.created_at_ms,
                giving: loan.giving(task.version),
                earlier_feedback: Attempts::feedback_before_loan(conn, &work, &attempt)?,
                task,
            },
            loan.agent,
        ))
    };
    attempts.snapshot(read).await
}

impl Lender {
    /// Types the Task once. The report command in it tells whether the agent has it, so a crash or a
    /// lost answer leads to a look and not to a second message. Says whether nothing is left to give.
    async fn give(
        &self,
        effect: &PendingEffect,
        attempt: &AttemptId,
        terminals: &dyn AttemptTerminalsPort,
    ) -> Result<bool, NotSent> {
        let (terms, _) = terms(&self.attempts, &*self.profiles, effect, attempt).await?;
        if terms.giving == Giving::Given {
            return Ok(true);
        }
        // What was stored may be old by now, and a message must not interrupt the agent.
        let agent = look(&self.attempts, terminals, &effect.task, &terms.terminal).await?;
        if !agent.lets_type(false) {
            return Ok(false);
        }
        let version = terms.task.version;
        let record = terminals
            .record(terms.terminal.clone(), terms.since_ms)
            .await?;
        let opening = lent_opening(version);
        let told = self
            .attempts
            .has_been_told(attempt, &opening, &record.messages);
        if !told.await? {
            let files = self.files.hand(&effect.task, attempt).await?;
            let mut report = ReportCommand {
                program: utf8(&self.sigo_program)?,
                state_dir: utf8(&self.state_dir)?,
                token: String::new(),
            };
            let write = |token: &ReportToken| {
                token.as_str().clone_into(&mut report.token);
                lent_text(&terms.task, &files, &terms.earlier_feedback, &report)
            };
            send_with_token(
                &self.attempts,
                terminals,
                (&effect.task, attempt),
                terms.terminal,
                write,
            )
            .await?;
        }
        // The Task may have changed meanwhile. Then the agent gets it again.
        let given = self.attempts.note_given(effect, attempt, version);
        Ok(given.await?)
    }
}

/// Looks at a lent agent and stores what it does.
pub(super) async fn look(
    attempts: &Attempts,
    terminals: &dyn AttemptTerminalsPort,
    task: &TaskId,
    terminal: &BotsTerminal,
) -> Result<AgentIs, NotSent> {
    let agent = agent_is(&terminals.look(terminal.clone()).await?);
    attempts.note_agent(task, agent).await?;
    Ok(agent)
}

/// What came of a message. When only a person can make room for it, the owner is told.
pub(super) async fn outcome(
    attempts: &Attempts,
    effect: &PendingEffect,
    told: Result<bool, NotSent>,
) -> EffectOutcome {
    let wait = match told {
        Ok(true) => return EffectOutcome::Done,
        Ok(false) => None,
        Err(why) => {
            tracing::info!(task = %effect.task, effect = effect.id, %why, "An agent has to be told later");
            match why {
                NotSent::Terminal(TerminalCallError::Refused(refusal)) => match refusal.code {
                    RefusalCode::Draft => Some(MessageWait::UnsentText),
                    RefusalCode::FieldNotReadable => Some(MessageWait::FieldNotReadable),
                    _ => None,
                },
                // Its field cannot be read either.
                NotSent::Terminal(TerminalCallError::Unreadable(_)) => {
                    Some(MessageWait::FieldNotReadable)
                }
                // Nothing was seen of the terminal, so what was known stays.
                _ => return EffectOutcome::NotYet,
            }
        }
    };
    if let Err(error) = attempts.note_message_wait(effect, wait).await {
        tracing::error!(%error, "Why a message waits could not be noted");
    }
    EffectOutcome::NotYet
}

/// Types `text` in the terminal of an Attempt. The owner may have begun to write there, and those
/// words stay.
pub(super) async fn send(
    attempts: &Attempts,
    terminals: &dyn AttemptTerminalsPort,
    task: &TaskId,
    terminal: BotsTerminal,
    text: String,
) -> Result<(), NotSent> {
    let lent = terminal.is_lent();
    let send_id = ChatSendId::try_from(Uuid::new_v4().to_string())
        .map_err(|error| AttemptsError::Task(error.into()))?;
    let sent = terminals.send(terminal, send_id, text).await;
    if lent
        && matches!(&sent, Err(TerminalCallError::Refused(refusal)) if refusal.code == RefusalCode::Draft)
    {
        attempts.note_agent(task, AgentIs::HasUnsentText).await?;
    }
    Ok(sent?)
}

/// Types a message that gives the agent of `attempt` a new report command. The command it has works
/// until the new one is there, also when that is never.
pub(super) async fn send_with_token(
    attempts: &Attempts,
    terminals: &dyn AttemptTerminalsPort,
    (task, attempt): (&TaskId, &AttemptId),
    terminal: BotsTerminal,
    write: impl FnOnce(&ReportToken) -> String,
) -> Result<(), NotSent> {
    let token = attempts.offer_token(attempt).await?;
    match send(attempts, terminals, task, terminal, write(&token)).await {
        Ok(()) => {
            let hash = token.hash();
            attempts.token_arrived(attempt.clone(), hash).await?;
            Ok(())
        }
        // The next look at the conversation tells.
        Err(NotSent::Terminal(why)) if may_have_arrived(&why) => Err(why.into()),
        Err(why) => {
            attempts.withdraw_token(&token).await?;
            Err(why)
        }
    }
}

/// Whether an agent with this status can be told something.
pub(super) const fn agent_is(status: &AgentStatus) -> AgentIs {
    match &status.phase {
        AgentPhase::Idle { unsent_text: true } => AgentIs::HasUnsentText,
        // Nobody can see whether an unreadable agent works. Trying to type tells the owner why nothing
        // is typed.
        AgentPhase::Idle { .. }
        | AgentPhase::NotStarted
        | AgentPhase::Unavailable {
            no_agent: false, ..
        } => AgentIs::Waits,
        _ => AgentIs::Busy,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_status::AgentPanel;

    #[test]
    fn an_agent_is_told_something_only_at_an_empty_message_field() {
        let panel = AgentPhase::Panel(AgentPanel {
            panel: "panel".parse().unwrap(),
            lines: Vec::new(),
        });
        let working = AgentPhase::Working {
            line: String::new(),
        };
        let unavailable = |no_agent| AgentPhase::Unavailable {
            no_agent,
            text: String::new(),
        };
        for (phase, agent) in [
            (AgentPhase::Idle { unsent_text: false }, AgentIs::Waits),
            (
                AgentPhase::Idle { unsent_text: true },
                AgentIs::HasUnsentText,
            ),
            (working, AgentIs::Busy),
            (panel, AgentIs::Busy),
            (AgentPhase::Unknown, AgentIs::Busy),
            (unavailable(true), AgentIs::Busy),
            (unavailable(false), AgentIs::Waits),
        ] {
            let status = AgentStatus {
                phase,
                ..AgentStatus::default()
            };
            assert_eq!(agent_is(&status), agent);
        }
    }
}
