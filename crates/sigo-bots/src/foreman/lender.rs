//! Gives a lent agent its Task when it waits for a message, and ends loans (ADR-0104).

use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;

use sigo_protocol::chat::v1::chat_status::Phase;
use sigo_protocol::chat::v1::{ChatRefusalCode, ChatStatus};
use sigo_protocol::runtime::v1::AttemptTerminal;
use sigo_tasks::TaskRequirements;
use sigo_types::id::TaskId;
use sigo_types::report_command::ReportCommand;
use uuid::Uuid;

use super::messenger::{NotSent, utf8};
use super::terminals::{AttemptTerminalsPort, TerminalCallError, reach};
use crate::attempt_machine::{AttemptEffect, AttemptId};
use crate::attempts::{
    AgentIs, AttemptExecutor, Attempts, AttemptsError, EffectOutcome, Giving, PendingEffect,
    lent_opening, lent_text,
};
use crate::store::BotStore;

/// Carries out [`AttemptEffect::GiveRequirements`] and [`AttemptEffect::ReturnTerminal`], and hands
/// every other effect to `next`.
pub(crate) struct Lender {
    pub(crate) attempts: Attempts,
    pub(crate) bots: BotStore,
    pub(crate) terminals: Option<Arc<dyn AttemptTerminalsPort>>,
    pub(crate) state_dir: PathBuf,
    /// The `sigo` that agents report with.
    pub(crate) sigo_program: PathBuf,
    pub(crate) next: Arc<dyn AttemptExecutor>,
}

/// What the agent of a loan has to be told.
struct Terms {
    terminal: AttemptTerminal,
    since_ms: i64,
    task: TaskRequirements,
    giving: Giving,
}

impl AttemptExecutor for Lender {
    fn carry_out<'a>(
        &'a self,
        effect: &'a PendingEffect,
    ) -> Pin<Box<dyn Future<Output = EffectOutcome> + Send + 'a>> {
        match (&effect.effect, &self.terminals) {
            // The loan ended with the transition. Its terminal and its agent are left alone.
            (AttemptEffect::ReturnTerminal(_), _) => {
                Box::pin(std::future::ready(EffectOutcome::Done))
            }
            (AttemptEffect::GiveRequirements { attempt }, Some(terminals)) => {
                Box::pin(async move {
                    match self.give(effect, attempt, &**terminals).await {
                        Ok(true) => EffectOutcome::Done,
                        Ok(false) => EffectOutcome::NotYet,
                        Err(why) => {
                            tracing::info!(task = %effect.task, effect = effect.id, %why, "A lent agent gets its Task later");
                            EffectOutcome::NotYet
                        }
                    }
                })
            }
            _ => self.next.carry_out(effect),
        }
    }

    fn takes(&self, effect: &PendingEffect) -> bool {
        match &effect.effect {
            AttemptEffect::ReturnTerminal(_) => true,
            // Until the agent waits for a message nothing has to look: the watcher stores when it
            // does, which has this asked again.
            AttemptEffect::GiveRequirements { attempt } => {
                self.terminals.is_some()
                    && terms(&self.attempts, &self.bots, effect, attempt).is_ok_and(
                        |(terms, agent)| match terms.giving {
                            Giving::Drafting => false,
                            Giving::Given => true,
                            Giving::WaitsForAgent | Giving::WaitsForField => {
                                agent == AgentIs::Waits
                            }
                        },
                    )
            }
            _ => self.next.takes(effect),
        }
    }
}

/// What `attempt` has to be told, and what was last seen of its agent.
fn terms(
    attempts: &Attempts,
    bots: &BotStore,
    effect: &PendingEffect,
    attempt: &AttemptId,
) -> Result<(Terms, AgentIs), AttemptsError> {
    let bot_name = bots
        .get_bot(effect.bot.as_str())?
        .map_or_else(String::new, |bot| bot.name);
    attempts.snapshot(|conn| {
        let (work, records) = attempts.read_in(conn, &effect.task)?;
        let (state, record) = work
            .attempts
            .iter()
            .zip(&records)
            .find(|(state, _)| state.id == *attempt)
            .filter(|(state, _)| state.is_unfinished() && work.holds(&state.terminal))
            .ok_or(AttemptsError::NotFound)?;
        let loan = Attempts::loan_for(conn, &effect.task)?.ok_or(AttemptsError::NotFound)?;
        let task = attempts.requirements_in(conn, &effect.task)?;
        Ok((
            Terms {
                terminal: reach(&effect.bot, &bot_name, &state.terminal),
                since_ms: record.created_at_ms,
                giving: loan.giving(task.version),
                task,
            },
            loan.agent,
        ))
    })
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
        let (attempts, bots) = (self.attempts.clone(), self.bots.clone());
        let (pending, id) = (effect.clone(), attempt.clone());
        let (terms, _) =
            tokio::task::spawn_blocking(move || terms(&attempts, &bots, &pending, &id))
                .await
                .map_err(AttemptsError::from)??;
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
        let (attempts, id) = (self.attempts.clone(), attempt.clone());
        let token = tokio::task::spawn_blocking(move || {
            if attempts.has_been_told(&id, &lent_opening(version), &record.messages)? {
                return Ok(None);
            }
            attempts.replace_token(&id).map(Some)
        })
        .await
        .map_err(AttemptsError::from)??;
        if let Some(token) = token {
            let report = ReportCommand {
                program: utf8(&self.sigo_program)?,
                state_dir: utf8(&self.state_dir)?,
                token: token.as_str().to_owned(),
            };
            let text = lent_text(&terms.task, &report);
            if !send(
                &self.attempts,
                terminals,
                &effect.task,
                terms.terminal,
                text,
            )
            .await?
            {
                return Ok(false);
            }
        }
        let (attempts, task, id) = (self.attempts.clone(), effect.task.clone(), attempt.clone());
        // The Task may have changed meanwhile. Then the agent gets it again.
        Ok(
            tokio::task::spawn_blocking(move || attempts.note_given(&task, &id, version))
                .await
                .map_err(AttemptsError::from)??,
        )
    }
}

/// Looks at a lent agent and stores what it does.
pub(super) async fn look(
    attempts: &Attempts,
    terminals: &dyn AttemptTerminalsPort,
    task: &TaskId,
    terminal: &AttemptTerminal,
) -> Result<AgentIs, NotSent> {
    let agent = agent_is(&terminals.look(terminal.clone()).await?);
    note(attempts, task, agent).await?;
    Ok(agent)
}

/// Types `text` in the terminal of an Attempt. Says whether the agent got it: the owner may have
/// begun to write in a Lent terminal, and those words stay.
pub(super) async fn send(
    attempts: &Attempts,
    terminals: &dyn AttemptTerminalsPort,
    task: &TaskId,
    terminal: AttemptTerminal,
    text: String,
) -> Result<bool, NotSent> {
    let lent = terminal.lent.is_some();
    let send_id = Uuid::new_v4().to_string();
    match terminals.send(terminal, send_id, text).await {
        Err(TerminalCallError::Refused(refusal))
            if lent && refusal.code() == ChatRefusalCode::Draft =>
        {
            note(attempts, task, AgentIs::HasUnsentText).await?;
            Ok(false)
        }
        sent => Ok(sent.map(|()| true)?),
    }
}

async fn note(attempts: &Attempts, task: &TaskId, agent: AgentIs) -> Result<(), AttemptsError> {
    let (attempts, task) = (attempts.clone(), task.clone());
    tokio::task::spawn_blocking(move || attempts.note_agent(&task, agent)).await?
}

/// Whether an agent with this status can be told something.
pub(super) fn agent_is(status: &ChatStatus) -> AgentIs {
    match &status.phase {
        Some(Phase::Idle(idle)) if idle.unsent_text => AgentIs::HasUnsentText,
        Some(Phase::Idle(_) | Phase::NotStarted(_)) => AgentIs::Waits,
        _ => AgentIs::Busy,
    }
}

#[cfg(test)]
mod tests {
    use sigo_protocol::chat::v1::{ChatAsking, ChatIdle, ChatWorking};

    use super::*;

    #[test]
    fn an_agent_is_told_something_only_at_an_empty_message_field() {
        let status = |phase| ChatStatus {
            phase: Some(phase),
            ..ChatStatus::default()
        };
        let idle = |unsent_text| {
            Phase::Idle(ChatIdle {
                unsent_text,
                ..ChatIdle::default()
            })
        };
        for (phase, agent) in [
            (idle(false), AgentIs::Waits),
            (idle(true), AgentIs::HasUnsentText),
            (Phase::Working(ChatWorking::default()), AgentIs::Busy),
            (Phase::Asking(ChatAsking::default()), AgentIs::Busy),
        ] {
            assert_eq!(agent_is(&status(phase)), agent);
        }
        assert_eq!(agent_is(&ChatStatus::default()), AgentIs::Busy);
    }
}
