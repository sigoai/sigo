//! Carries answers to agents: look first, press once, look again.
//!
//! An answer counts only when the agent has it. Nothing is pressed a second time without somebody
//! deciding it again, and what a person types is never replaced.

use std::sync::Arc;

use sigo_types::BoxFuture;
use sigo_types::id::ChatRequestId;

use super::observe::{SETTLED, is_same_request};
use super::record::{Asked, AskedKind, Record, Records};
use crate::SupervisorProfile;
use crate::agent_status::{
    AgentPhase, AgentRefusal, AgentStatus, RefusalCode, RequestAnswer, ShownRequest,
};
use crate::attempt_machine::{
    AgentReply, AttemptEffect, AttemptId, GuardrailDecision, Judge, RequestClass, RequestId,
    SystemEvent,
};
use crate::attempts::{AttemptExecutor, Attempts, AttemptsError, EffectOutcome, PendingEffect};
use crate::lender::send;
use crate::messenger::NotSent;
use crate::terminals::{AttemptTerminalsPort, BotsTerminal, TerminalCallError};

/// How long an answer waits for a terminal that takes none, as while somebody types there. Then the
/// Request is the owner's again, who would not hear of it otherwise.
const SENT_WITHIN_MS: i64 = 180_000;

/// Carries out what is typed for a Request, and hands every other effect to `next`.
pub struct AnswerSender {
    pub attempts: Attempts,
    pub profiles: Arc<dyn SupervisorProfile>,
    pub terminals: Option<Arc<dyn AttemptTerminalsPort>>,
    pub next: Arc<dyn AttemptExecutor>,
}

impl AttemptExecutor for AnswerSender {
    fn carry_out<'a>(&'a self, effect: &'a PendingEffect) -> BoxFuture<'a, EffectOutcome> {
        match (&effect.effect, &self.terminals) {
            (
                AttemptEffect::AllowReport { .. }
                | AttemptEffect::SendReply { .. }
                | AttemptEffect::SendGuardrailDecision { .. },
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

    fn takes<'a>(&'a self, effect: &'a PendingEffect) -> BoxFuture<'a, bool> {
        match &effect.effect {
            AttemptEffect::AllowReport { .. }
            | AttemptEffect::SendReply { .. }
            | AttemptEffect::SendGuardrailDecision { .. } => {
                Box::pin(async { self.terminals.is_some() })
            }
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
            _ => return Ok(EffectOutcome::NotYet),
        };
        let Some((terminal, Some(record))) = self.find(effect, attempt, request).await? else {
            return Ok(EffectOutcome::NotYet);
        };
        let pressed = if record.asked.kind == AskedKind::Stopped {
            self.write(effect, terminals, terminal, &record, &press)
                .await?
        } else {
            answer(terminals, terminal, &record, &press).await
        };
        let pressed = match pressed {
            Pressed::NotYet => {
                let since = record.answered_at.unwrap_or(record.asked_at);
                if self.attempts.now_ms() - since > SENT_WITHIN_MS {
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

    /// Answers an agent that stopped: no dialog waits, so the answer is its next message.
    async fn write(
        &self,
        effect: &PendingEffect,
        terminals: &dyn AttemptTerminalsPort,
        terminal: BotsTerminal,
        record: &Record,
        press: &Press<'_>,
    ) -> Result<Pressed, AttemptsError> {
        let Press::Reply(AgentReply::Text(text)) = press else {
            return Ok(Pressed::Failed);
        };
        // Nobody could decide it earlier, so an earlier message is not this one.
        let since_ms = record.answered_at.unwrap_or(record.asked_at);
        let Ok(said) = terminals.record(terminal.clone(), since_ms).await else {
            return Ok(Pressed::NotYet);
        };
        if said
            .messages
            .iter()
            .any(|it| it.split_whitespace().eq(text.split_whitespace()))
        {
            return Ok(Pressed::Sent);
        }
        match terminals.look(terminal.clone()).await.map(|it| it.phase) {
            // It went on by itself, or a person told it something.
            Ok(AgentPhase::Working { .. } | AgentPhase::Asking(_) | AgentPhase::Panel(_)) => {
                return Ok(Pressed::Gone);
            }
            Ok(AgentPhase::Idle { .. } | AgentPhase::NotStarted) => {}
            Ok(AgentPhase::Unavailable { .. } | AgentPhase::Unknown) | Err(_) => {
                return Ok(Pressed::NotYet);
            }
        }
        let attempts = &self.attempts;
        match send(attempts, terminals, &effect.task, terminal, text.clone()).await {
            Ok(()) => Ok(Pressed::Sent),
            Err(NotSent::Terminal(why)) => {
                tracing::warn!(task = %effect.task, %why, "An agent did not take an answer");
                Ok(match &why {
                    // If it is not there after all, the agent still rests, and that is noticed.
                    why if may_have_arrived(why) => Pressed::Sent,
                    TerminalCallError::Refused(refusal)
                        if refusal.code == RefusalCode::Forbidden =>
                    {
                        Pressed::Failed
                    }
                    _ => Pressed::NotYet,
                })
            }
            Err(NotSent::Store(error)) => Err(error),
            Err(NotSent::Files(_) | NotSent::NotUtf8(_) | NotSent::TakenBack) => {
                Ok(Pressed::NotYet)
            }
        }
    }

    /// The terminal of `attempt` and what is stored about `request`.
    async fn find(
        &self,
        effect: &PendingEffect,
        attempt: &AttemptId,
        request: &RequestId,
    ) -> Result<Option<(BotsTerminal, Option<Record>)>, AttemptsError> {
        let bot_name = match &effect.assignee {
            sigo_tasks::LocalAssignee::Person => String::new(),
            sigo_tasks::LocalAssignee::Bot(bot) => self
                .profiles
                .profile(bot)
                .await?
                .map_or_else(String::new, |it| it.name),
        };
        let (task, assignee) = (effect.task.clone(), effect.assignee.clone());
        let (attempt, request) = (attempt.clone(), request.clone());
        self.attempts
            .snapshot(move |attempts, conn| {
                let (state, _) = attempts.read_in(conn, &task)?;
                // One that was taken back is not the Bot's to type in any more.
                let Some(terminal) = state
                    .attempt(&attempt)
                    .and_then(|it| it.terminal())
                    .filter(|it| state.holds(it))
                else {
                    return Ok(None);
                };
                let terminal = BotsTerminal::for_assignee(
                    &assignee,
                    &bot_name,
                    terminal,
                    Attempts::lent_conversation(conn, &task, terminal)?,
                );
                let record = Records { conn, task: &task }.find(&request)?;
                Ok(Some((terminal, record)))
            })
            .await
    }
}

pub(crate) fn may_have_arrived(why: &TerminalCallError) -> bool {
    match why {
        TerminalCallError::Unknown => true,
        TerminalCallError::Refused(refusal) => refusal.code == RefusalCode::NotConfirmed,
        TerminalCallError::Gone
        | TerminalCallError::Unavailable(_)
        | TerminalCallError::Unreadable(_) => false,
    }
}

/// What the terminal says about one Request.
enum Look<'a> {
    Asks(&'a ShownRequest),
    /// The last answer from Sigo was to this Request, and this device gave it.
    Answered(&'a str),
    AsksNothingOfThis,
    Unknown,
}

fn look<'a>(status: &'a AgentStatus, chat_id: &ChatRequestId) -> Look<'a> {
    let asks = match &status.phase {
        AgentPhase::Unavailable { .. } | AgentPhase::Unknown => return Look::Unknown,
        AgentPhase::Asking(request) => Some(request),
        _ => None,
    };
    if let Some(request) = asks.filter(|request| request.request == *chat_id) {
        return Look::Asks(request);
    }
    match &status.answered {
        Some(answered) if answered.request == *chat_id => Look::Answered(&answered.device),
        _ => Look::AsksNothingOfThis,
    }
}

/// Looks at the terminal. That it asks nothing counts only when it stays so: an agent that draws its
/// screen again has no dialog for a moment.
async fn look_well(
    terminals: &dyn AttemptTerminalsPort,
    terminal: &BotsTerminal,
    chat_id: &ChatRequestId,
) -> Result<AgentStatus, TerminalCallError> {
    let status = terminals.look(terminal.clone()).await?;
    if !matches!(look(&status, chat_id), Look::AsksNothingOfThis) {
        return Ok(status);
    }
    tokio::time::sleep(SETTLED).await;
    terminals.look(terminal.clone()).await
}

async fn answer(
    terminals: &dyn AttemptTerminalsPort,
    terminal: BotsTerminal,
    record: &Record,
    press: &Press<'_>,
) -> Pressed {
    let by_bot = |device: &str| {
        if Some(device) == terminal.bot_name() {
            Pressed::Sent
        } else {
            Pressed::Gone
        }
    };
    let Some(chat_id) = &record.chat_id else {
        return Pressed::Gone;
    };
    let Ok(status) = look_well(terminals, &terminal, chat_id).await else {
        return Pressed::NotYet;
    };
    let request = match look(&status, chat_id) {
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
        .answer(terminal.clone(), chat_id.clone(), answers)
        .await
    {
        Ok(()) => return Pressed::Sent,
        Err(refused) => refused,
    };
    tracing::warn!(attempt = ?terminal.terminal, %refused, "An agent did not take an answer");
    match &refused {
        TerminalCallError::Gone
        | TerminalCallError::Unavailable(_)
        | TerminalCallError::Unreadable(_) => return Pressed::NotYet,
        TerminalCallError::Refused(refusal) => {
            if let Some(pressed) = waits(refusal) {
                return pressed;
            }
        }
        TerminalCallError::Unknown => {}
    }
    let status = match look_well(terminals, &terminal, chat_id).await {
        Ok(status) => status,
        // An answer such as `No, exit` ends the agent and its terminal.
        Err(TerminalCallError::Gone) if may_have_arrived(&refused) => return Pressed::Sent,
        // Another look tells later whether it arrived.
        Err(_) => return Pressed::NotYet,
    };
    match look(&status, chat_id) {
        Look::Asks(_) => Pressed::Failed,
        Look::Answered(device) => by_bot(device),
        Look::Unknown => Pressed::NotYet,
        // The dialog closed after the key press, so the agent took it.
        Look::AsksNothingOfThis if may_have_arrived(&refused) => Pressed::Sent,
        Look::AsksNothingOfThis => Pressed::Gone,
    }
}

/// A refusal before any key was pressed.
const fn waits(refusal: &AgentRefusal) -> Option<Pressed> {
    match refusal.code {
        // A person is typing, or something else types for one.
        RefusalCode::Draft | RefusalCode::Busy | RefusalCode::FieldNotReadable => {
            Some(Pressed::NotYet)
        }
        RefusalCode::Forbidden => Some(Pressed::Failed),
        // Another look tells whether the dialog is really gone.
        RefusalCode::Stale
        | RefusalCode::NotSent
        | RefusalCode::NotConfirmed
        | RefusalCode::Unspecified => None,
    }
}

/// The answer as the dialog takes it. `None` when there is no option for it.
fn answers(asked: &Asked, press: &Press<'_>) -> Option<Vec<RequestAnswer>> {
    let one = |options: &[usize], text: &str, at: usize| {
        let question = asked.questions.get(at)?;
        Some(RequestAnswer {
            question: question.id.clone()?,
            options: options.to_vec(),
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
