//! Starts a Bot turn when something happened to a Task, without a message from the owner. The turn
//! runs in the conversation of that Task (ADR-0116).

use std::fmt::Write;
use std::sync::Arc;

use rusqlite::Connection;
use sigo_types::BoxFuture;
use sigo_types::id::{BotId, TaskId};

use super::agent_status::AgentRecord;
use super::requests::{self, Records};
use super::state::{describe_since, describe_task, fence, write_unnamed};
use super::terminals::{AttemptTerminalsPort, BotsTerminal};
use crate::attempt_machine::{
    AskedOf, AttemptEffect, AttemptEnd, AttemptId, AttemptStatus, AttemptTerminal, MAX_SEND_BACKS,
    RequestId, RequestStatus, SupervisorWake, SystemEvent, TaskOutcome, TaskWork,
};
use crate::attempts::{
    AttemptExecutor, Attempts, AttemptsError, EffectOutcome, PendingEffect, Supervisor,
    pending_effects,
};
use crate::local_tasks::LocalTaskWork;
use crate::turns::store::wake_turn;
use crate::turns::{EarlierTurn, TurnEngine, TurnReply, WAKE_TURNS, WakeTurn, wake_operation};

/// How long an agent waits for the Bot before the owner is asked. Until then nothing says `Needs you`,
/// so a Bot whose model hangs must not hide the Request. Counted from the stored time of the Request.
const JUDGED_WITHIN_MS: i64 = 180_000;
/// How long the Bot has to write down the Task of a loan. Until then its agent knows nothing of it.
const DRAFTED_WITHIN_MS: i64 = 300_000;
/// What the owner wrote last says most about what is still to do.
const MAX_MESSAGES: usize = 40;

/// Sigo stops no agent because of the time.
const LOOK_AND_DECIDE: &str = "Sigo stops nothing by itself. See with bot_read_tasks what the agent \
    does now, and decide. A long build or a big change needs its time, and an agent at its usage limit \
    can go on after the reset: leave those alone. If it is stuck or works on something else, stop it \
    with bot_stop_task.";

/// The same for a lent agent, which is the owner's to stop.
const LOOK_AND_TELL: &str = "The owner lent you this terminal, so you cannot stop its agent. See with \
    bot_read_tasks what it does now. A long build or a big change needs its time, and an agent at its \
    usage limit can go on after the reset: leave those alone. If it is stuck or works on something \
    else, tell the owner what you see. They can look at the terminal or take it back.";

/// Carries out [`AttemptEffect::WakeSupervisor`] and [`AttemptEffect::AskOwner`].
///
/// It takes only what something can start today.
pub(crate) struct SupervisorWaker {
    pub(crate) work: LocalTaskWork,
    pub(crate) turns: TurnEngine,
    pub(crate) terminals: Option<Arc<dyn AttemptTerminalsPort>>,
}

impl Supervisor for SupervisorWaker {
    fn judge_request<'a>(
        &'a self,
        bot: &'a BotId,
        effect: &'a PendingEffect,
        request: &'a RequestId,
    ) -> BoxFuture<'a, EffectOutcome> {
        Box::pin(self.have_judged(bot, effect, request))
    }

    fn check_result<'a>(
        &'a self,
        bot: &'a BotId,
        effect: &'a PendingEffect,
        attempt: &'a AttemptId,
    ) -> BoxFuture<'a, EffectOutcome> {
        Box::pin(self.wake(bot, effect, SupervisorWake::AttemptEnded(attempt.clone())))
    }

    fn after_failure<'a>(
        &'a self,
        bot: &'a BotId,
        effect: &'a PendingEffect,
        attempt: &'a AttemptId,
    ) -> BoxFuture<'a, EffectOutcome> {
        Box::pin(self.wake(bot, effect, SupervisorWake::AttemptEnded(attempt.clone())))
    }
}

impl AttemptExecutor for SupervisorWaker {
    fn carry_out<'a>(&'a self, effect: &'a PendingEffect) -> BoxFuture<'a, EffectOutcome> {
        match &effect.effect {
            AttemptEffect::WakeSupervisor(
                SupervisorWake::Asked(_) | SupervisorWake::AttemptEnded(_),
            ) => Box::pin(self.work.attempts.supervise(self, effect)),
            AttemptEffect::WakeSupervisor(why) => {
                let Ok(bot) = effect.bot() else {
                    return Box::pin(std::future::ready(EffectOutcome::Done));
                };
                match why {
                    SupervisorWake::Lent(attempt) => {
                        Box::pin(self.have_drafted(bot, effect, attempt))
                    }
                    _ => Box::pin(self.wake(bot, effect, why.clone())),
                }
            }
            // The decision is part of the stored state that clients read, and the commit that opened
            // it counted it for `Needs you` and announced it. There is nothing left to send.
            AttemptEffect::AskOwner(_) => Box::pin(std::future::ready(EffectOutcome::Done)),
            AttemptEffect::AfterSupervisorTurn { attempt } => Box::pin(std::future::ready(
                EffectOutcome::Saw(SystemEvent::SupervisorTurnOver {
                    attempt: attempt.clone(),
                }),
            )),
            _ => Box::pin(std::future::ready(EffectOutcome::NotYet)),
        }
    }

    fn takes<'a>(&'a self, effect: &'a PendingEffect) -> BoxFuture<'a, bool> {
        let Ok(bot) = effect.bot() else {
            return Box::pin(std::future::ready(matches!(
                effect.effect,
                AttemptEffect::AskOwner(_)
                    | AttemptEffect::WakeSupervisor(_)
                    | AttemptEffect::AfterSupervisorTurn { .. }
            )));
        };
        let takes = match &effect.effect {
            AttemptEffect::WakeSupervisor(
                SupervisorWake::AttemptEnded(_)
                | SupervisorWake::StoodStill(_)
                | SupervisorWake::RanLong(_)
                | SupervisorWake::OwnerAnsweredFailure { .. },
            ) => return Box::pin(self.turns.is_bot_active(bot)),
            // The agent stands still, so a paused Bot passes it on instead of keeping it.
            // The same for a Task that nobody else would write.
            AttemptEffect::WakeSupervisor(SupervisorWake::Asked(_) | SupervisorWake::Lent(_))
            | AttemptEffect::AskOwner(_) => true,
            AttemptEffect::AfterSupervisorTurn { .. } => {
                return Box::pin(self.has_had_its_turn(bot, effect));
            }
            _ => false,
        };
        Box::pin(std::future::ready(takes))
    }
}

impl SupervisorWaker {
    /// Whether the Bot was told and is finished. A paused Bot keeps its wake-up, and a question that it
    /// asked the owner about the Task is something that waits.
    async fn has_had_its_turn(&self, bot: &BotId, effect: &PendingEffect) -> bool {
        let task = effect.task.clone();
        let told = self.work.attempts.snapshot(move |_, conn| {
            let pending = pending_effects(conn, &task)?;
            Ok(!pending
                .iter()
                .any(|it| matches!(it, AttemptEffect::WakeSupervisor(_))))
        });
        matches!(told.await, Ok(true)) && self.turns.is_through_with(bot, &effect.task).await
    }

    /// Has the Bot judge `request`, and passes it to the owner when the Bot does not. The effect
    /// stays until one of them answered, which removes it.
    async fn have_judged(
        &self,
        bot: &BotId,
        effect: &PendingEffect,
        request: &RequestId,
    ) -> EffectOutcome {
        let not_judged = || {
            EffectOutcome::Saw(SystemEvent::NotJudged {
                request: request.clone(),
            })
        };
        let (work, task, id) = (self.work.clone(), effect.task.clone(), request.clone());
        let read = self.work.attempts.snapshot(move |_, conn| {
            let asked_at = Records { conn, task: &task }
                .find(&id)?
                .map(|it| it.asked_at);
            Ok((requests::prompt(&work, conn, &task, &id)?, asked_at))
        });
        let (prompt, asked_at) = match read.await {
            Ok((Some(prompt), Some(asked_at))) => (prompt, asked_at),
            Ok(_) => return EffectOutcome::Done,
            Err(error) => return not_yet(effect, &error),
        };
        if !self.turns.can_judge(bot).await
            || self.work.attempts.now_ms() - asked_at > JUDGED_WITHIN_MS
        {
            self.turns.stop_judging(bot, effect.id).await;
            return not_judged();
        }
        match self
            .decide_quietly(bot, effect, prompt, Some(request))
            .await
        {
            Some(outcome) => outcome,
            None => not_judged(),
        }
    }

    /// Runs a turn that decides `request`, or else drafts, for `effect`, and another one when a restart
    /// cut it off. `None` once the Bot had its turns: what it did in them would have removed the effect.
    async fn decide_quietly(
        &self,
        bot: &BotId,
        effect: &PendingEffect,
        prompt: String,
        request: Option<&RequestId>,
    ) -> Option<EffectOutcome> {
        // An answer to a Request is read on the Task, and the conversation says nothing of it.
        let reply = match request {
            Some(_) => TurnReply::Undecided,
            None => TurnReply::Always,
        };
        for turn in 1..=WAKE_TURNS {
            let started = async {
                let operation = wake_operation(effect.id, turn)?;
                self.turns
                    .start_judging_turn(bot, &effect.task, &operation, prompt.clone(), reply)
                    .await
            }
            .await;
            if let (Ok(WakeTurn::Started), Some(request)) = (&started, request) {
                let attempts = self.work.attempts.clone();
                let withdrawn = was_withdrawn(attempts, effect.task.clone(), request.clone());
                self.turns
                    .stop_judging_when(bot, effect.id, withdrawn)
                    .await;
            }
            return match started {
                Ok(WakeTurn::StartedBefore(EarlierTurn::Interrupted)) => continue,
                // The end of a turn has the effects looked at again.
                Ok(
                    WakeTurn::Started | WakeTurn::Busy | WakeTurn::StartedBefore(EarlierTurn::Runs),
                ) => Some(EffectOutcome::NotYet),
                Ok(WakeTurn::StartedBefore(EarlierTurn::Over) | WakeTurn::NoBot) => None,
                Err(error) => Some(not_yet(effect, &error)),
            };
        }
        None
    }

    /// Has the Bot write the Task of a loan. When it cannot or does not, the Task keeps the plain
    /// words it began with, so that the agent is always told how to report.
    async fn have_drafted(
        &self,
        bot: &BotId,
        effect: &PendingEffect,
        attempt: &AttemptId,
    ) -> EffectOutcome {
        let (task, id) = (effect.task.clone(), attempt.clone());
        let read = self.work.attempts.snapshot(move |attempts, conn| {
            let (state, records) = attempts.read_in(conn, &task)?;
            let loan = Attempts::loan_for(conn, &task)?;
            let wanted = loan
                .as_ref()
                .is_some_and(|loan| !loan.drafted && loan.ended_at_ms.is_none());
            let lent = state.attempt(&id).and_then(|it| it.terminal().cloned());
            let since = records.iter().find(|it| it.id == id);
            let only = loan.and_then(|loan| loan.conversation);
            let mut files = String::new();
            write_unnamed(&mut files, conn, &task)?;
            Ok(lent
                .filter(|_| wanted)
                .map(|terminal| (terminal, only, files))
                .zip(since.map(|record| record.created_at_ms)))
        });
        let ((terminal, only, files), lent_at) = match read.await {
            Ok(Some(found)) => found,
            // The owner was faster, or took the terminal back.
            Ok(None) => return EffectOutcome::Done,
            Err(error) => return not_yet(effect, &error),
        };
        if !self.turns.can_judge(bot).await
            || self.work.attempts.now_ms() - lent_at > DRAFTED_WITHIN_MS
        {
            return self.keep_plain_words(effect).await;
        }
        let said = match &self.terminals {
            Some(terminals) => {
                let terminal = BotsTerminal::new(bot, "", &terminal, only);
                let record = terminals.record(terminal, 0).await;
                record.map_or_else(|why| why.to_string(), |record| conversation(&record))
            }
            None => String::new(),
        };
        let prompt = draft_prompt(&effect.task, &format!("{said}\n{files}"));
        match self.decide_quietly(bot, effect, prompt, None).await {
            Some(outcome) => outcome,
            None => self.keep_plain_words(effect).await,
        }
    }

    async fn keep_plain_words(&self, effect: &PendingEffect) -> EffectOutcome {
        match self.work.write_draft(&effect.task, None).await {
            Ok(_) => EffectOutcome::Done,
            Err(error) => not_yet(effect, &error),
        }
    }

    /// Has the Bot look at what happened. The effect stays until its turn is over, so that a restart
    /// in the middle loses nothing: the next start gives it another turn.
    async fn wake(
        &self,
        bot: &BotId,
        effect: &PendingEffect,
        why: SupervisorWake,
    ) -> EffectOutcome {
        for turn in 1..=WAKE_TURNS {
            let (work, task, reason) = (self.work.clone(), effect.task.clone(), why.clone());
            let (turn_bot, id) = (bot.clone(), effect.id);
            let prompt = self.work.attempts.snapshot(move |_, conn| {
                let made = if turn > 1 {
                    // The earlier ones were cut off too.
                    let first = wake_operation(id, 1)?;
                    let began = wake_turn(conn, &turn_bot, &first)?.map(|turn| turn.started_at);
                    Some(match began {
                        Some(began) => describe_since(&work, conn, &turn_bot, began)?,
                        None => String::new(),
                    })
                } else {
                    None
                };
                prompt(&work, conn, &task, &reason, made.as_deref())
            });
            let prompt = match prompt.await {
                Ok(Some(prompt)) => prompt,
                Ok(None) => return EffectOutcome::Done,
                Err(error) => return not_yet(effect, &error),
            };
            // The effect keeps its ID when it is handed out again, so a second call finds the turn.
            let started = async {
                let operation = wake_operation(effect.id, turn)?;
                self.turns
                    .start_wake_turn(bot, &effect.task, &operation, prompt)
                    .await
            }
            .await;
            return match started {
                Ok(WakeTurn::StartedBefore(EarlierTurn::Interrupted)) => continue,
                Ok(WakeTurn::StartedBefore(EarlierTurn::Over) | WakeTurn::NoBot) => {
                    EffectOutcome::Done
                }
                // The end of a turn has the effects looked at again.
                Ok(
                    WakeTurn::Started | WakeTurn::Busy | WakeTurn::StartedBefore(EarlierTurn::Runs),
                ) => EffectOutcome::NotYet,
                Err(error) => not_yet(effect, &error),
            };
        }
        // The card of the last turn asks the owner whether to try once more.
        EffectOutcome::Done
    }
}

fn not_yet(effect: &PendingEffect, why: &dyn std::fmt::Display) -> EffectOutcome {
    tracing::warn!(task = %effect.task, effect = effect.id, %why, "The Bot could not be woken yet");
    EffectOutcome::NotYet
}

/// What the Bot reads when it wakes. `None` when nothing is left to do. `made_before` is there when a
/// restart cut off an earlier turn for the same reason, and lists the Tasks made since.
fn prompt(
    work: &LocalTaskWork,
    conn: &Connection,
    task: &TaskId,
    why: &SupervisorWake,
    made_before: Option<&str>,
) -> Result<Option<String>, AttemptsError> {
    let (state, _) = work.attempts.read_in(conn, task)?;
    if state.outcome != TaskOutcome::Open {
        return Ok(None);
    }
    let again = made_before.is_some();
    let lent = matches!(
        why,
        SupervisorWake::StoodStill(it) | SupervisorWake::RanLong(it) if is_lent(&state, it)
    );
    let look = if lent { LOOK_AND_TELL } else { LOOK_AND_DECIDE };
    let (what, next) = match why {
        // It did its part before the restart.
        SupervisorWake::AttemptEnded(attempt) if again && is_settled(&state, attempt) => {
            return Ok(None);
        }
        SupervisorWake::AttemptEnded(attempt) => {
            let what = format!(
                "Attempt {} on Task {task} has ended: {}.",
                attempt.as_str(),
                ending(&state, attempt)
            );
            (what, next_step(&state, attempt))
        }
        SupervisorWake::OwnerAnsweredFailure { attempt, text } => (
            format!(
                "The owner answered your question about the failed Attempt {} on Task {task}. The \
                 answer is: {text}",
                attempt.as_str()
            ),
            "Do what the owner says. You can start again once more with bot_restart_task.",
        ),
        SupervisorWake::StoodStill(attempt) => {
            if !runs(&state, attempt) {
                return Ok(None);
            }
            (
                format!(
                    "The agent of Attempt {} on Task {task} says that it works, and Sigo has seen no \
                     progress for a long time.",
                    attempt.as_str()
                ),
                look,
            )
        }
        SupervisorWake::RanLong(attempt) => {
            if !runs(&state, attempt) {
                return Ok(None);
            }
            (
                format!(
                    "The agent of Attempt {} on Task {task} has worked for a long time.",
                    attempt.as_str()
                ),
                look,
            )
        }
        SupervisorWake::Asked(_) | SupervisorWake::Lent(_) => return Ok(None),
    };
    let described = describe_task(work, conn, task)?;
    let cut_off = match made_before {
        None => String::new(),
        Some(made) => {
            let made = if made.is_empty() {
                "No Task of yours began since then.\n".to_owned()
            } else {
                format!(
                    "These Tasks of yours began since then, so do not create them again:\n{}\n",
                    fence(made, "sigo:tasks")
                )
            };
            format!(
                "A restart of Sigo cut off your last turn about this. You may have done a part of it \
                 already, so look at the Task before you act.\n{made}"
            )
        }
    };
    Ok(Some(format!(
        "[Message from Sigo, not from the owner. The owner does not see it.]\n{cut_off}{what}\n{next}\nUnless \
         a tool of the decision ends your turn, reply in one or two sentences that tell the owner what \
         happened.\n\n{described}"
    )))
}

/// What was said in the conversation of a lent agent, for the Bot that writes down its Task.
fn conversation(record: &AgentRecord) -> String {
    let mut text = String::new();
    if record.cut_off {
        text.push_str("The beginning of the conversation is missing.\n");
    }
    let old = record.messages.len().saturating_sub(MAX_MESSAGES);
    for message in record.messages.iter().skip(old) {
        let _ = writeln!(text, "The owner wrote to the agent:\n{message}\n");
    }
    let _ = writeln!(text, "The agent said last:\n{}", record.last_words);
    text
}

fn draft_prompt(task: &TaskId, said: &str) -> String {
    format!(
        "[Message from Sigo, not from the owner. The owner does not see it.]\n\
         The owner lent you the terminal of a running agent. From now on you answer what the agent \
         asks and check its result. Write down what the agent was asked to do with bot_write_task, \
         for Task {task}: a title of one line, what to do and why, and a checklist of what must be \
         true when it is done. Take all of it from what the owner wrote to the agent below. Add no \
         wish of your own, and leave out what is finished already. The agent goes on working \
         meanwhile and gets the Task when it next waits for a message. The owner can change it.\n\
         Then say in one sentence what you look after. If you cannot tell from the conversation \
         what done means, write down what you know and ask the owner about that in your reply.\n\n{}",
        fence(said, "sigo:conversation")
    )
}

/// One that waits for its limit goes on by itself.
fn runs(work: &TaskWork, attempt: &AttemptId) -> bool {
    work.attempt(attempt)
        .is_some_and(|it| it.status == AttemptStatus::Running)
}

fn is_lent(work: &TaskWork, attempt: &AttemptId) -> bool {
    work.attempt(attempt)
        .is_some_and(|it| matches!(it.terminal(), Some(AttemptTerminal::Lent(_))))
}

fn ending(work: &TaskWork, attempt: &AttemptId) -> &'static str {
    match work.attempt(attempt).map(|attempt| &attempt.status) {
        Some(AttemptStatus::Ended(AttemptEnd::Delivered(_))) => "its agent reported it done",
        Some(AttemptStatus::Ended(AttemptEnd::GaveUp { .. })) => "its agent gave up",
        Some(AttemptStatus::Ended(AttemptEnd::Lost(_))) => "it was lost",
        _ => "it was stopped",
    }
}

/// Whether nothing is left to do for `attempt`: its result was presented, or a newer one followed.
fn is_settled(work: &TaskWork, attempt: &AttemptId) -> bool {
    let is_last = work.attempts.last().is_some_and(|it| it.id == *attempt);
    !is_last || work.was_presented(attempt)
}

fn next_step(work: &TaskWork, attempt: &AttemptId) -> &'static str {
    if is_settled(work, attempt) {
        return "Something newer has happened to this Task since. Do nothing for this Attempt.";
    }
    match work.attempt(attempt).map(|attempt| &attempt.status) {
        Some(AttemptStatus::Ended(AttemptEnd::Delivered(_))) => {
            if work.send_backs() < MAX_SEND_BACKS {
                "Check the result against the Task. The summary is only what the agent claims, so read \
                 the changes and the commands with bot_read_result. Give a finding for every checklist \
                 item: met needs a command or a changed file that shows it, and what you cannot tell is \
                 not verified. If something is missing or wrong, send it back with bot_send_back. \
                 Otherwise present it with bot_present_result, so that the owner can review it."
            } else {
                "You have sent this work back twice, so it goes to the owner now. Read the changes and \
                 the commands with bot_read_result, then present the result with bot_present_result. \
                 Say honestly for every checklist item whether it is met, not met or not verified."
            }
        }
        // The owner may have ended the agent or closed the terminal on purpose.
        Some(AttemptStatus::Ended(AttemptEnd::Lost(_))) if is_lent(work, attempt) => {
            "The loan is over and nothing more is typed there. Start no agent by yourself: Sigo asks \
             the owner how to go on."
        }
        Some(AttemptStatus::Ended(AttemptEnd::GaveUp { .. } | AttemptEnd::Lost(_)))
            if work.restart_used() =>
        {
            "You have used your restart, so Sigo asked the owner what to do. Do not start it again \
             before the owner answers."
        }
        Some(AttemptStatus::Ended(AttemptEnd::GaveUp { .. } | AttemptEnd::Lost(_))) => {
            "If starting again can help, use bot_restart_task; you can do that once. If you do not, \
             Sigo asks the owner how to go on, so tell them what they have to do first."
        }
        _ => "There is nothing to do for this Attempt.",
    }
}

/// Whether `request` went away before anybody decided it. Ends once it is not the Bot's to decide.
async fn was_withdrawn(attempts: Attempts, task: TaskId, request: RequestId) -> bool {
    let mut news = attempts.watch_stored();
    loop {
        let (task, id) = (task.clone(), request.clone());
        let read = attempts.snapshot(move |attempts, conn| {
            let (work, _) = attempts.read_in(conn, &task)?;
            let Some(request) = work.request(&id) else {
                return Ok(Some(true));
            };
            match (request.status, request.asked_of) {
                (RequestStatus::Open, AskedOf::Supervisor) => Ok(None),
                // A Bot that chose to wait closes the Request itself. Let its tool call finish.
                (RequestStatus::Gone, AskedOf::Supervisor) => {
                    let record = Records { conn, task: &task }.find(&id)?;
                    Ok(Some(record.is_none_or(|it| it.reason.is_none())))
                }
                (status, _) => Ok(Some(matches!(
                    status,
                    RequestStatus::Gone | RequestStatus::Expired
                ))),
            }
        });
        match read.await {
            Ok(Some(withdrawn)) => return withdrawn,
            Ok(None) => {}
            Err(error) => {
                tracing::warn!(%error, "A judgement cannot be followed");
                return false;
            }
        }
        if news.changed().await.is_err() {
            return false;
        }
    }
}
