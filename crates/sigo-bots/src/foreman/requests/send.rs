//! Carries answers to agents: look first, press once, look again.
//!
//! An answer counts only when the agent has it. Nothing is pressed a second time without somebody
//! deciding it again, and what a person types is never replaced.

use std::pin::Pin;
use std::sync::Arc;

use sigo_protocol::chat::v1::{
    ChatQuestionAnswer, ChatRefusal, ChatRefusalCode, ChatRequest, ChatStatus, chat_status::Phase,
};
use sigo_protocol::runtime::v1::AttemptTerminal;

use super::intake::is_same_request;
use super::record::{Asked, Record, Records};
use crate::attempt_machine::{
    AgentReply, AttemptEffect, AttemptId, AttemptTerminal as WorksIn, GuardrailDecision, Judge,
    RequestClass, RequestId, SystemEvent,
};
use crate::attempts::{AttemptExecutor, AttemptsError, EffectOutcome, PendingEffect};
use crate::foreman::{AttemptTerminalsPort, TerminalCallError};
use crate::local_tasks::LocalTaskWork;
use crate::store::BotStore;

/// How long an answer waits for a terminal that takes none, as while somebody types there. Then the
/// Request is the owner's again, who would not hear of it otherwise.
const SENT_WITHIN_MS: i64 = 180_000;

/// Carries out what is typed for a Request, and hands every other effect to `next`.
pub(crate) struct AnswerSender {
    pub(crate) work: LocalTaskWork,
    pub(crate) bots: BotStore,
    pub(crate) terminals: Option<Arc<dyn AttemptTerminalsPort>>,
    pub(crate) next: Arc<dyn AttemptExecutor>,
}

impl AttemptExecutor for AnswerSender {
    fn carry_out<'a>(
        &'a self,
        effect: &'a PendingEffect,
    ) -> Pin<Box<dyn Future<Output = EffectOutcome> + Send + 'a>> {
        match (&effect.effect, &self.terminals) {
            (
                AttemptEffect::AllowReport { .. }
                | AttemptEffect::SendReply { .. }
                | AttemptEffect::SendGuardrailDecision { .. }
                | AttemptEffect::SendCorrection { .. },
                Some(terminals),
            ) => Box::pin(async move {
                match self.send(effect, &**terminals).await {
                    Ok(outcome) => outcome,
                    Err(why) => {
                        tracing::warn!(task = %effect.task, effect = effect.id, %why, "An answer has to wait");
                        EffectOutcome::NotYet
                    }
                }
            }),
            _ => self.next.carry_out(effect),
        }
    }

    fn takes(&self, effect: &PendingEffect) -> bool {
        match &effect.effect {
            AttemptEffect::AllowReport { .. }
            | AttemptEffect::SendReply { .. }
            | AttemptEffect::SendGuardrailDecision { .. }
            | AttemptEffect::SendCorrection { .. } => self.terminals.is_some(),
            _ => self.next.takes(effect),
        }
    }
}

/// How an attempt to answer ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pressed {
    /// The agent has the answer.
    Sent,
    /// The agent still asks, and pressing again needs a new decision.
    Failed,
    /// It does not ask any more, and the answer did not come from here.
    Gone,
    /// Nothing was pressed, and it can work later.
    NotYet,
}

/// What a decision presses.
enum Press<'a> {
    Reply(&'a AgentReply),
    Once,
    Decline,
}

impl AnswerSender {
    async fn send(
        &self,
        effect: &PendingEffect,
        terminals: &dyn AttemptTerminalsPort,
    ) -> Result<EffectOutcome, AttemptsError> {
        let (attempt, request, press) = match &effect.effect {
            AttemptEffect::AllowReport { attempt, request } => (attempt, request, Press::Once),
            AttemptEffect::SendReply {
                attempt,
                request,
                reply,
            } => (attempt, request, Press::Reply(reply)),
            AttemptEffect::SendGuardrailDecision {
                attempt,
                request,
                decision,
            } => {
                let press = match decision {
                    GuardrailDecision::Approve => Press::Once,
                    GuardrailDecision::Decline => Press::Decline,
                    GuardrailDecision::Reply(reply) => Press::Reply(reply),
                };
                (attempt, request, press)
            }
            AttemptEffect::SendCorrection {
                attempt,
                request,
                text,
            } => {
                return self
                    .correct(effect, terminals, attempt, request, text)
                    .await;
            }
            _ => return Ok(EffectOutcome::NotYet),
        };
        // Lending is SIGO-1326: until then no Request comes from a Lent terminal.
        let Some((terminal, Some(record))) = self.find(effect, attempt, request).await? else {
            return Ok(EffectOutcome::NotYet);
        };
        let pressed = match answer(terminals, terminal, &record, &press).await {
            Pressed::NotYet => {
                let since = record.answered_at.unwrap_or(record.asked_at);
                if self.work.attempts.now_ms() - since > SENT_WITHIN_MS {
                    Pressed::Failed
                } else {
                    Pressed::NotYet
                }
            }
            pressed => pressed,
        };
        let request = request.clone();
        let event = match (&effect.effect, pressed) {
            (_, Pressed::NotYet) => return Ok(EffectOutcome::NotYet),
            // The report command is no Request of the machine until it needs the owner.
            (AttemptEffect::AllowReport { .. }, Pressed::Sent | Pressed::Gone) => {
                return Ok(EffectOutcome::Done);
            }
            (AttemptEffect::AllowReport { .. }, Pressed::Failed) => SystemEvent::Asked {
                attempt: attempt.clone(),
                request,
                class: RequestClass::Judgeable,
                judge: Judge::Owner,
            },
            (_, Pressed::Sent) => SystemEvent::ReplySent { request },
            (_, Pressed::Failed) => SystemEvent::ReplyFailed { request },
            (_, Pressed::Gone) => SystemEvent::RequestGone { request },
        };
        Ok(EffectOutcome::Saw(event))
    }

    /// The Bot terminal of `attempt` and what is stored about `request`.
    async fn find(
        &self,
        effect: &PendingEffect,
        attempt: &AttemptId,
        request: &RequestId,
    ) -> Result<Option<(AttemptTerminal, Option<Record>)>, AttemptsError> {
        let (work, bots) = (self.work.clone(), self.bots.clone());
        let (task, bot) = (effect.task.clone(), effect.bot.clone());
        let (attempt, request) = (attempt.clone(), request.clone());
        tokio::task::spawn_blocking(move || {
            let bot_name = bots
                .get_bot(bot.as_str())?
                .map_or_else(String::new, |it| it.name);
            work.attempts.snapshot(|conn| {
                let (state, _) = work.attempts.read_in(conn, &task)?;
                let Some(WorksIn::Bot(terminal)) = state.attempt(&attempt).map(|it| &it.terminal)
                else {
                    return Ok(None);
                };
                let terminal = AttemptTerminal {
                    bot_id: bot.to_string(),
                    bot_name,
                    attempt_id: terminal.label().as_str().to_owned(),
                };
                let record = Records { conn, task: &task }.find(&request)?;
                Ok(Some((terminal, record)))
            })
        })
        .await?
    }

    async fn correct(
        &self,
        effect: &PendingEffect,
        terminals: &dyn AttemptTerminalsPort,
        attempt: &AttemptId,
        request: &RequestId,
        text: &str,
    ) -> Result<EffectOutcome, AttemptsError> {
        let Some((terminal, Some(record))) = self.find(effect, attempt, request).await? else {
            return Ok(EffectOutcome::NotYet);
        };
        let message = format!(
            "A correction from the owner. You asked: {}\nThe answer you got was: {}\nThe owner says: \
             {text}\nGo on with that, and change what you already did if it does not fit.",
            record.asked.title(),
            record.answer.as_deref().unwrap_or_default(),
        );
        let id = format!("correction:{}", effect.id);
        Ok(match terminals.send(terminal, id, message).await {
            Ok(()) => EffectOutcome::Done,
            Err(why) if may_have_arrived(&why) => {
                // Sent again it could arrive twice, and the owner sees the terminal.
                tracing::warn!(task = %effect.task, %why, "A correction was sent and not confirmed");
                EffectOutcome::Done
            }
            Err(_) => EffectOutcome::NotYet,
        })
    }
}

fn may_have_arrived(why: &TerminalCallError) -> bool {
    match why {
        TerminalCallError::Unknown => true,
        TerminalCallError::Refused(refusal) => refusal.code() == ChatRefusalCode::NotConfirmed,
        TerminalCallError::Gone | TerminalCallError::Unavailable(_) => false,
    }
}

/// What the terminal says about one Request.
enum Look<'a> {
    Asks(&'a ChatRequest),
    /// The last answer from Sigo was to this Request, and this device gave it.
    Answered(&'a str),
    AsksNothingOfThis,
    Unknown,
}

fn look<'a>(status: &'a ChatStatus, chat_id: &str) -> Look<'a> {
    let asks = match &status.phase {
        Some(Phase::Unavailable(_)) | None => return Look::Unknown,
        Some(Phase::Asking(asking)) => asking.request.as_ref(),
        Some(_) => None,
    };
    if let Some(request) = asks.filter(|request| request.id == chat_id) {
        return Look::Asks(request);
    }
    match &status.answered {
        Some(answered) if answered.request_id == chat_id => Look::Answered(&answered.device),
        _ => Look::AsksNothingOfThis,
    }
}

async fn answer(
    terminals: &dyn AttemptTerminalsPort,
    terminal: AttemptTerminal,
    record: &Record,
    press: &Press<'_>,
) -> Pressed {
    let by_bot = |device: &str| {
        if device == terminal.bot_name {
            Pressed::Sent
        } else {
            Pressed::Gone
        }
    };
    let Ok(status) = terminals.look(terminal.clone()).await else {
        return Pressed::NotYet;
    };
    let request = match look(&status, &record.chat_id) {
        Look::Asks(request) => request,
        // A crash came between the key press and the note of it.
        Look::Answered(device) => return by_bot(device),
        Look::AsksNothingOfThis => return Pressed::Gone,
        Look::Unknown => return Pressed::NotYet,
    };
    // What was decided was this Request in these words.
    if !is_same_request(&record.asked, &Asked::of_request(request)) {
        return Pressed::Failed;
    }
    let Some(answers) = answers(&record.asked, press) else {
        return Pressed::Failed;
    };
    let refused = match terminals
        .answer(terminal.clone(), record.chat_id.clone(), answers)
        .await
    {
        Ok(()) => return Pressed::Sent,
        Err(refused) => refused,
    };
    match &refused {
        TerminalCallError::Gone | TerminalCallError::Unavailable(_) => return Pressed::NotYet,
        TerminalCallError::Refused(refusal) => {
            if let Some(pressed) = waits(refusal) {
                return pressed;
            }
        }
        TerminalCallError::Unknown => {}
    }
    let Ok(status) = terminals.look(terminal.clone()).await else {
        // Another look tells later whether it arrived.
        return Pressed::NotYet;
    };
    match look(&status, &record.chat_id) {
        Look::Asks(_) => Pressed::Failed,
        Look::Answered(device) => by_bot(device),
        Look::Unknown => Pressed::NotYet,
        // The dialog closed after the key press, so the agent took it.
        Look::AsksNothingOfThis if may_have_arrived(&refused) => Pressed::Sent,
        Look::AsksNothingOfThis => Pressed::Gone,
    }
}

/// A refusal before any key was pressed.
fn waits(refusal: &ChatRefusal) -> Option<Pressed> {
    match refusal.code() {
        ChatRefusalCode::Stale => Some(Pressed::Gone),
        // A person is typing, or something else types for one.
        ChatRefusalCode::Draft | ChatRefusalCode::Busy => Some(Pressed::NotYet),
        ChatRefusalCode::Forbidden => Some(Pressed::Failed),
        ChatRefusalCode::NotSent | ChatRefusalCode::NotConfirmed | ChatRefusalCode::Unspecified => {
            None
        }
    }
}

/// The answer in the words of the Host daemon. `None` when there is no option for it.
fn answers(asked: &Asked, press: &Press<'_>) -> Option<Vec<ChatQuestionAnswer>> {
    let one = |options: &[usize], text: &str, at: usize| {
        let question = asked.questions.get(at)?;
        Some(ChatQuestionAnswer {
            question_id: question.id.clone(),
            // Their IDs are places, counted from 1.
            option_ids: options
                .iter()
                .map(|place| (place + 1).to_string())
                .collect(),
            text: text.to_owned(),
        })
    };
    match press {
        Press::Once => Some(vec![one(&[asked.once()?], "", 0)?]),
        Press::Decline => Some(vec![one(&[asked.decline()?], "", 0)?]),
        Press::Reply(AgentReply::Option(place)) => Some(vec![one(&[*place], "", 0)?]),
        Press::Reply(AgentReply::Text(text)) => Some(vec![one(&[], text, 0)?]),
        Press::Reply(AgentReply::Each(each)) => each
            .iter()
            .enumerate()
            .map(|(at, reply)| one(&reply.options, &reply.text, at))
            .collect(),
    }
}
