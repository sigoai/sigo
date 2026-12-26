//! Types what an agent has to know after its Attempt began: what must change in its work, and the
//! question where its report is.

use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;

use sigo_protocol::runtime::v1::AttemptTerminal;
use sigo_tasks::TaskRequirements;
use sigo_types::report_command::ReportCommand;
use thiserror::Error;
use uuid::Uuid;

use super::terminals::{AttemptTerminalsPort, TerminalCallError};
use crate::attempt_machine::{AttemptEffect, AttemptId, AttemptTerminal as WorksIn};
use crate::attempts::{
    AttemptExecutor, Attempts, AttemptsError, EffectOutcome, FEEDBACK_OPENING, NUDGE_OPENING,
    PendingEffect, feedback_text, nudge_text,
};
use crate::store::BotStore;

/// Carries out [`AttemptEffect::SendFeedback`] and [`AttemptEffect::Nudge`] in Bot terminals, and
/// hands every other effect to `next`.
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
enum NotSent {
    #[error(transparent)]
    Terminal(#[from] TerminalCallError),
    #[error(transparent)]
    Store(#[from] AttemptsError),
    #[error("{} is not valid UTF-8", .0.display())]
    NotUtf8(PathBuf),
    #[error("the owner lent this terminal")]
    Lent,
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
}

impl Words {
    const fn opening(&self) -> &'static str {
        match self {
            Self::Feedback { .. } => FEEDBACK_OPENING,
            Self::Nudge => NUDGE_OPENING,
        }
    }

    fn with(&self, report: &ReportCommand) -> String {
        match self {
            Self::Feedback { feedback, changed } => {
                feedback_text(feedback, changed.as_ref(), report)
            }
            Self::Nudge => nudge_text(report),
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
                Ok(()) => EffectOutcome::Done,
                Err(why) => {
                    tracing::info!(task = %effect.task, effect = effect.id, %why, "An agent has to be told later");
                    EffectOutcome::NotYet
                }
            }
        })
    }

    fn takes(&self, effect: &PendingEffect) -> bool {
        match told(&effect.effect) {
            Some(_) => self.terminals.is_some(),
            None => self.next.takes(effect),
        }
    }
}

const fn told(effect: &AttemptEffect) -> Option<&AttemptId> {
    match effect {
        AttemptEffect::SendFeedback { attempt, .. } | AttemptEffect::Nudge { attempt } => {
            Some(attempt)
        }
        _ => None,
    }
}

impl Messenger {
    /// Sends the message once. The new report command in it tells whether the agent has it, so a
    /// crash or a lost answer leads to a look and not to a second message.
    async fn tell(
        &self,
        effect: &PendingEffect,
        attempt: &AttemptId,
        terminals: &dyn AttemptTerminalsPort,
    ) -> Result<(), NotSent> {
        let letter = self.letter(effect, attempt).await?;
        let record = terminals
            .record(letter.terminal.clone(), letter.since_ms)
            .await?;
        let (attempts, id, opening) = (
            self.attempts.clone(),
            attempt.clone(),
            letter.words.opening(),
        );
        let token = tokio::task::spawn_blocking(move || {
            if attempts.has_been_told(&id, opening, &record.messages)? {
                return Ok(None);
            }
            attempts.replace_token(&id).map(Some)
        })
        .await
        .map_err(AttemptsError::from)??;
        let Some(token) = token else {
            return Ok(());
        };
        let report = ReportCommand {
            program: utf8(&self.sigo_program)?,
            state_dir: utf8(&self.state_dir)?,
            token: token.as_str().to_owned(),
        };
        let text = letter.words.with(&report);
        let send_id = Uuid::new_v4().to_string();
        Ok(terminals.send(letter.terminal, send_id, text).await?)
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
            let WorksIn::Bot(terminal) = &state.terminal else {
                return Err(NotSent::Lent);
            };
            let words = match what {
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
                _ => Words::Nudge,
            };
            let name = bots
                .get_bot(bot.as_str())
                .map_err(AttemptsError::from)?
                .map_or_else(String::new, |bot| bot.name);
            Ok(Letter {
                terminal: AttemptTerminal {
                    bot_id: bot.to_string(),
                    bot_name: name,
                    attempt_id: terminal.label().as_str().to_owned(),
                },
                since_ms: record.created_at_ms,
                words,
            })
        })
        .await
        .map_err(AttemptsError::from)?
    }
}

fn utf8(path: &Path) -> Result<String, NotSent> {
    path.to_str()
        .map(ToOwned::to_owned)
        .ok_or_else(|| NotSent::NotUtf8(path.to_owned()))
}
