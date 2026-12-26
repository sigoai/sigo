//! Types what an agent has to know after its Attempt began: what must change in its work, the owner's
//! correction of an answer, that its limit has reset, and the question where its report is.

use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;

use sigo_protocol::runtime::v1::AttemptTerminal;
use sigo_tasks::TaskRequirements;
use sigo_types::report_command::ReportCommand;
use thiserror::Error;

use super::lender::{look, send};
use super::requests::{Records, may_have_arrived};
use super::terminals::{AttemptTerminalsPort, TerminalCallError, reach};
use crate::attempt_machine::{AttemptEffect, AttemptId};
use crate::attempts::{
    AttemptExecutor, Attempts, AttemptsError, CONTINUE_OPENING, EffectOutcome, FEEDBACK_OPENING,
    NUDGE_OPENING, PendingEffect, continue_text, correction_text, feedback_text, nudge_text,
};
use crate::store::BotStore;

/// Carries out [`AttemptEffect::SendFeedback`], [`AttemptEffect::SendCorrection`],
/// [`AttemptEffect::Continue`] and [`AttemptEffect::Nudge`], and hands every other effect to `next`.
///
/// A Lent terminal is the owner's: nothing is typed over unsent words, and only a correction is typed
/// while its agent works.
pub(crate) struct Messenger {
    pub(crate) attempts: Attempts,
    pub(crate) bots: BotStore,
    pub(crate) terminals: Option<Arc<dyn AttemptTerminalsPort>>,
    pub(crate) state_dir: PathBuf,
    /// The `sigo` that agents report with.
    pub(crate) sigo_program: PathBuf,
    pub(crate) next: Arc<dyn AttemptExecutor>,
}

/// Why the agent does not have the message yet.
#[derive(Debug, Error)]
pub(super) enum NotSent {
    #[error(transparent)]
    Terminal(#[from] TerminalCallError),
    #[error(transparent)]
    Store(#[from] AttemptsError),
    #[error("{} is not valid UTF-8", .0.display())]
    NotUtf8(PathBuf),
    #[error("the owner took this terminal back")]
    TakenBack,
}

/// Where the agent is, and what it has to be told.
struct Letter {
    terminal: AttemptTerminal,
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
    fn with(&self, report: &ReportCommand) -> String {
        match self {
            Self::Feedback { feedback, changed } => {
                feedback_text(feedback, changed.as_ref(), report)
            }
            Self::Nudge => nudge_text(report),
            Self::Continue => continue_text(report),
            Self::Correction(text) => text.clone(),
        }
    }
}

impl AttemptExecutor for Messenger {
    fn carry_out<'a>(
        &'a self,
        effect: &'a PendingEffect,
    ) -> Pin<Box<dyn Future<Output = EffectOutcome> + Send + 'a>> {
        let (Some(terminals), Some(attempt)) = (&self.terminals, told(&effect.effect)) else {
            return self.next.carry_out(effect);
        };
        Box::pin(async move {
            match self.tell(effect, attempt, &**terminals).await {
                Ok(true) => EffectOutcome::Done,
                Ok(false) => EffectOutcome::NotYet,
                Err(why) => {
                    tracing::info!(task = %effect.task, effect = effect.id, %why, "An agent has to be told later");
                    EffectOutcome::NotYet
                }
            }
        })
    }

    fn takes(&self, effect: &PendingEffect) -> bool {
        match told(&effect.effect) {
            // The watcher stores what a lent agent does, which has this asked again.
            Some(attempt) => {
                self.terminals.is_some()
                    && self
                        .attempts
                        .lent_agent(&effect.task, attempt)
                        .is_ok_and(|agent| {
                            agent.is_none_or(|agent| agent.lets_type(while_working(effect)))
                        })
            }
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
        if letter.terminal.lent.is_some()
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
        let (attempts, id) = (self.attempts.clone(), attempt.clone());
        let token = tokio::task::spawn_blocking(move || {
            if attempts.has_been_told(&id, opening, &record.messages)? {
                return Ok(None);
            }
            attempts.replace_token(&id).map(Some)
        })
        .await
        .map_err(AttemptsError::from)??;
        let Some(token) = token else {
            return Ok(true);
        };
        let report = ReportCommand {
            program: utf8(&self.sigo_program)?,
            state_dir: utf8(&self.state_dir)?,
            token: token.as_str().to_owned(),
        };
        let text = letter.words.with(&report);
        send(
            &self.attempts,
            terminals,
            &effect.task,
            letter.terminal,
            text,
        )
        .await
    }

    /// Sends a correction once. The agent works meanwhile, so its conversation may show the message
    /// late: one that may have arrived is not sent again, and the owner sees the terminal.
    async fn correct(
        &self,
        effect: &PendingEffect,
        terminals: &dyn AttemptTerminalsPort,
        terminal: AttemptTerminal,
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
            sent => sent,
        }
    }

    async fn letter(&self, effect: &PendingEffect, attempt: &AttemptId) -> Result<Letter, NotSent> {
        let (attempts, bots) = (self.attempts.clone(), self.bots.clone());
        let (task, bot, attempt) = (effect.task.clone(), effect.bot.clone(), attempt.clone());
        let what = effect.effect.clone();
        tokio::task::spawn_blocking(move || {
            let (work, records) = attempts.read(&task)?;
            let mut known = work.attempts.iter().zip(&records);
            let (state, record) = known
                .find(|(state, _)| state.id == attempt)
                .ok_or(AttemptsError::NotFound)?;
            if !work.holds(&state.terminal) {
                return Err(NotSent::TakenBack);
            }
            let mut since_ms = record.created_at_ms;
            let words = match what {
                AttemptEffect::SendCorrection { request, text, .. } => {
                    let asked = attempts
                        .snapshot(|conn| Records { conn, task: &task }.find(&request))?
                        .ok_or(AttemptsError::NotFound)?;
                    // What was typed before says nothing about this message.
                    since_ms = asked.corrected_at.unwrap_or(since_ms);
                    Words::Correction(correction_text(
                        asked.asked.title(),
                        asked.answer.as_deref().unwrap_or_default(),
                        &text,
                    ))
                }
                AttemptEffect::SendFeedback { feedback, .. } => {
                    let earlier = work
                        .attempts
                        .iter()
                        .zip(&records)
                        .take_while(|(state, _)| state.id != attempt)
                        .filter(|(earlier, _)| earlier.terminal == state.terminal)
                        .last();
                    let known = earlier.map(|(_, earlier)| earlier.requirements);
                    Words::Feedback {
                        feedback: feedback.into(),
                        changed: if known == Some(record.requirements) {
                            None
                        } else {
                            Some(attempts.requirements_of(&task, &attempt)?)
                        },
                    }
                }
                AttemptEffect::Continue {
                    since_ms: reset_at, ..
                } => {
                    since_ms = reset_at;
                    Words::Continue
                }
                _ => Words::Nudge,
            };
            let name = bots
                .get_bot(bot.as_str())
                .map_err(AttemptsError::from)?
                .map_or_else(String::new, |bot| bot.name);
            Ok(Letter {
                terminal: reach(&bot, &name, &state.terminal),
                since_ms,
                words,
            })
        })
        .await
        .map_err(AttemptsError::from)?
    }
}

pub(super) fn utf8(path: &Path) -> Result<String, NotSent> {
    path.to_str()
        .map(ToOwned::to_owned)
        .ok_or_else(|| NotSent::NotUtf8(path.to_owned()))
}
