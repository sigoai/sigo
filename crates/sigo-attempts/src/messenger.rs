//! Types what an agent has to know after its Attempt began: what must change in its work, the owner's
//! correction of an answer, that its limit has reset, and the question where its report is.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use rusqlite::Connection;
use sigo_tasks::TaskRequirements;
use sigo_types::BoxFuture;
use sigo_types::report_command::ReportCommand;
use thiserror::Error;

use super::intake::may_have_arrived;
use super::lender::{look, outcome, send, send_with_token};
use super::terminals::{AttemptTerminalsPort, BotsTerminal, TerminalCallError};
use crate::SupervisorProfile;
use crate::attempt_machine::{AttemptEffect, AttemptId};
use crate::attempts::{
    AttemptExecutor, AttemptFiles, Attempts, AttemptsError, CONTINUE_OPENING, EffectOutcome,
    FEEDBACK_OPENING, Handed, NUDGE_OPENING, NotHanded, PendingEffect, ReportToken, continue_text,
    correction_text, feedback_text, nudge_text,
};
use crate::record::Records;

/// Carries out [`AttemptEffect::SendFeedback`], [`AttemptEffect::SendCorrection`],
/// [`AttemptEffect::Continue`] and [`AttemptEffect::Nudge`], and hands every other effect to `next`.
///
/// A Lent terminal is the owner's: nothing is typed over unsent words, and only a correction is typed
/// while its agent works.
pub struct Messenger {
    pub attempts: Attempts,
    pub profiles: Arc<dyn SupervisorProfile>,
    pub terminals: Option<Arc<dyn AttemptTerminalsPort>>,
    pub state_dir: PathBuf,
    /// The `sigo` that agents report with.
    pub sigo_program: PathBuf,
    pub files: AttemptFiles,
    pub next: Arc<dyn AttemptExecutor>,
}

/// Why the agent does not have the message yet.
#[derive(Debug, Error)]
pub(super) enum NotSent {
    #[error(transparent)]
    Terminal(#[from] TerminalCallError),
    #[error(transparent)]
    Store(#[from] AttemptsError),
    #[error(transparent)]
    Files(#[from] NotHanded),
    #[error("{} is not valid UTF-8", .0.display())]
    NotUtf8(PathBuf),
    #[error("the owner took this terminal back")]
    TakenBack,
}

/// Where the agent is, and what it has to be told.
struct Letter {
    terminal: BotsTerminal,
    since_ms: i64,
    words: Words,
}

enum Words {
    Feedback {
        feedback: String,
        /// The Task, when it changed since the agent was given it.
        changed: Option<TaskRequirements>,
    },
    Nudge,
    Continue,
    /// The whole message. It has no report command: the one that the agent knows still works.
    Correction(String),
}

impl Words {
    fn with(&self, files: &Handed, report: &ReportCommand) -> String {
        match self {
            Self::Feedback { feedback, changed } => {
                feedback_text(feedback, changed.as_ref(), files, report)
            }
            Self::Nudge => nudge_text(report),
            Self::Continue => continue_text(report),
            Self::Correction(text) => text.clone(),
        }
    }
}

impl AttemptExecutor for Messenger {
    fn carry_out<'a>(&'a self, effect: &'a PendingEffect) -> BoxFuture<'a, EffectOutcome> {
        let (Some(terminals), Some(attempt)) = (&self.terminals, told(&effect.effect)) else {
            return self.next.carry_out(effect);
        };
        Box::pin(async move {
            let told = self.tell(effect, attempt, &**terminals).await;
            outcome(&self.attempts, effect, told).await
        })
    }

    fn takes<'a>(&'a self, effect: &'a PendingEffect) -> BoxFuture<'a, bool> {
        match told(&effect.effect) {
            // The watcher stores what a lent agent does, which has this asked again.
            Some(attempt) => Box::pin(async move {
                let is_waiting = matches!(effect.effect, AttemptEffect::SendFeedback { .. })
                    && self.files.is_waiting(&effect.task).await;
                self.terminals.is_some()
                    && !is_waiting
                    && self
                        .attempts
                        .lent_agent(&effect.task, attempt)
                        .await
                        .is_ok_and(|agent| {
                            agent.is_none_or(|agent| agent.lets_type(while_working(effect)))
                        })
            }),
            None => self.next.takes(effect),
        }
    }
}

const fn told(effect: &AttemptEffect) -> Option<&AttemptId> {
    match effect {
        AttemptEffect::SendFeedback { attempt, .. }
        | AttemptEffect::SendCorrection { attempt, .. }
        | AttemptEffect::Continue { attempt, .. }
        | AttemptEffect::Nudge { attempt } => Some(attempt),
        _ => None,
    }
}

/// The agent goes the wrong way meanwhile. Everything else is for an agent that has nothing to do.
const fn while_working(effect: &PendingEffect) -> bool {
    matches!(effect.effect, AttemptEffect::SendCorrection { .. })
}

impl Messenger {
    /// Sends the message once. The new report command in it tells whether the agent has it, so a
    /// crash or a lost answer leads to a look and not to a second message. Says whether it is done.
    async fn tell(
        &self,
        effect: &PendingEffect,
        attempt: &AttemptId,
        terminals: &dyn AttemptTerminalsPort,
    ) -> Result<bool, NotSent> {
        let letter = self.letter(effect, attempt).await?;
        // What was stored may be old by now.
        if letter.terminal.is_lent()
            && !look(&self.attempts, terminals, &effect.task, &letter.terminal)
                .await?
                .lets_type(while_working(effect))
        {
            return Ok(false);
        }
        let record = terminals
            .record(letter.terminal.clone(), letter.since_ms)
            .await?;
        let opening = match &letter.words {
            Words::Feedback { .. } => FEEDBACK_OPENING,
            Words::Nudge => NUDGE_OPENING,
            Words::Continue => CONTINUE_OPENING,
            Words::Correction(text) => {
                return self
                    .correct(effect, terminals, letter.terminal, text, &record.messages)
                    .await;
            }
        };
        let told = self
            .attempts
            .has_been_told(attempt, opening, &record.messages);
        if told.await? {
            return Ok(true);
        }
        // This Attempt is new in a terminal whose agent had the copies of the one before. The others
        // go on with an Attempt that has its own.
        let files = match &letter.words {
            Words::Feedback { .. } => self.files.hand(&effect.task, attempt).await?,
            _ => Handed::default(),
        };
        let mut report = ReportCommand {
            program: utf8(&self.sigo_program)?,
            state_dir: utf8(&self.state_dir)?,
            token: String::new(),
        };
        let write = |token: &ReportToken| {
            token.as_str().clone_into(&mut report.token);
            letter.words.with(&files, &report)
        };
        send_with_token(
            &self.attempts,
            terminals,
            (&effect.task, attempt),
            letter.terminal,
            write,
        )
        .await?;
        Ok(true)
    }

    /// Sends a correction once. The agent works meanwhile, so its conversation may show the message
    /// late: one that may have arrived is not sent again, and the owner sees the terminal.
    async fn correct(
        &self,
        effect: &PendingEffect,
        terminals: &dyn AttemptTerminalsPort,
        terminal: BotsTerminal,
        text: &str,
        messages: &[String],
    ) -> Result<bool, NotSent> {
        if messages
            .iter()
            .any(|said| said.split_whitespace().eq(text.split_whitespace()))
        {
            return Ok(true);
        }
        match send(
            &self.attempts,
            terminals,
            &effect.task,
            terminal,
            text.to_owned(),
        )
        .await
        {
            Err(NotSent::Terminal(why)) if may_have_arrived(&why) => {
                tracing::warn!(%why, "A correction was sent and not confirmed");
                Ok(true)
            }
            sent => sent.map(|()| true),
        }
    }

    async fn letter(&self, effect: &PendingEffect, attempt: &AttemptId) -> Result<Letter, NotSent> {
        let name = match &effect.assignee {
            sigo_tasks::LocalAssignee::Person => String::new(),
            sigo_tasks::LocalAssignee::Bot(bot) => self
                .profiles
                .profile(bot)
                .await
                .map_err(AttemptsError::from)?
                .map_or_else(String::new, |bot| bot.name),
        };
        let (pending, attempt) = (effect.clone(), attempt.clone());
        self.attempts
            .snapshot(move |attempts, conn| Ok(letter(attempts, conn, &pending, &attempt, &name)))
            .await?
    }
}

fn letter(
    attempts: &Attempts,
    conn: &Connection,
    pending: &PendingEffect,
    attempt: &AttemptId,
    bot_name: &str,
) -> Result<Letter, NotSent> {
    let task = &pending.task;
    let (work, records) = attempts.read_in(conn, task)?;
    let mut known = work.attempts.iter().zip(&records);
    let (state, record) = known
        .find(|(state, _)| state.id == *attempt)
        .ok_or(AttemptsError::NotFound)?;
    let terminal = state
        .terminal()
        .filter(|terminal| work.holds(terminal))
        .ok_or(NotSent::TakenBack)?;
    let mut since_ms = record.created_at_ms;
    let words = match &pending.effect {
        AttemptEffect::SendCorrection { request, text, .. } => {
            let asked = Records { conn, task }
                .find(request)?
                .ok_or(AttemptsError::NotFound)?;
            // What was typed before says nothing about this message.
            since_ms = asked.corrected_at.unwrap_or(since_ms);
            Words::Correction(correction_text(
                asked.asked.title(),
                asked.answer.as_deref().unwrap_or_default(),
                text,
            ))
        }
        AttemptEffect::SendFeedback { feedback, .. } => {
            let earlier = work
                .attempts
                .iter()
                .zip(&records)
                .take_while(|(state, _)| state.id != *attempt)
                .filter(|(earlier, _)| earlier.terminal() == Some(terminal))
                .last();
            let known = earlier.map(|(_, earlier)| earlier.requirements);
            Words::Feedback {
                feedback: feedback.clone().into(),
                changed: if known == Some(record.requirements) {
                    None
                } else {
                    Some(attempts.requirements_at(conn, task, record.requirements)?)
                },
            }
        }
        AttemptEffect::Continue {
            since_ms: reset_at, ..
        } => {
            since_ms = *reset_at;
            Words::Continue
        }
        _ => Words::Nudge,
    };
    Ok(Letter {
        terminal: BotsTerminal::for_assignee(
            &pending.assignee,
            bot_name,
            terminal,
            Attempts::lent_conversation(conn, task, terminal)?,
        ),
        since_ms,
        words,
    })
}

pub(super) fn utf8(path: &Path) -> Result<String, NotSent> {
    path.to_str()
        .map(ToOwned::to_owned)
        .ok_or_else(|| NotSent::NotUtf8(path.to_owned()))
}
