//! Starts a Bot turn when something happened to a Task, without a message from the owner.

use std::pin::Pin;

use rusqlite::Connection;
use sigo_types::id::TaskId;

use super::requests::{self, Records};
use super::state::describe_task;
use crate::attempt_machine::{
    AttemptEffect, AttemptEnd, AttemptId, AttemptStatus, BotWake, MAX_SEND_BACKS, RequestId,
    SystemEvent, TaskOutcome, TaskWork,
};
use crate::attempts::{AttemptExecutor, AttemptsError, EffectOutcome, PendingEffect};
use crate::local_tasks::LocalTaskWork;
use crate::turns::{EarlierTurn, TurnEngine, WAKE_TURNS, WakeTurn, wake_operation};

/// How long an agent waits for the Bot before the owner is asked. Until then nothing says `Needs you`,
/// so a Bot whose model hangs must not hide the Request. Counted from the stored time of the Request.
const JUDGED_WITHIN_MS: i64 = 180_000;

/// Sigo stops no agent because of the time.
const LOOK_AND_DECIDE: &str = "Sigo stops nothing by itself. See with bot_read_tasks what the agent \
    does now, and decide. A long build or a big change needs its time, and an agent at its usage limit \
    can go on after the reset: leave those alone. If it is stuck or works on something else, stop it \
    with bot_stop_task.";

/// Carries out [`AttemptEffect::WakeBot`] and [`AttemptEffect::AskOwner`].
///
/// It takes only what something can start today.
pub(crate) struct BotWaker {
    pub(crate) work: LocalTaskWork,
    pub(crate) turns: TurnEngine,
}

impl AttemptExecutor for BotWaker {
    fn carry_out<'a>(
        &'a self,
        effect: &'a PendingEffect,
    ) -> Pin<Box<dyn Future<Output = EffectOutcome> + Send + 'a>> {
        match &effect.effect {
            AttemptEffect::WakeBot(BotWake::Asked(request)) => {
                Box::pin(self.have_judged(effect, request))
            }
            AttemptEffect::WakeBot(why) => Box::pin(self.wake(effect, why)),
            // The decision is part of the stored state that clients read, and the commit that opened
            // it counted it for `Needs you` and announced it. There is nothing left to send.
            AttemptEffect::AskOwner(_) => Box::pin(std::future::ready(EffectOutcome::Done)),
            _ => Box::pin(std::future::ready(EffectOutcome::NotYet)),
        }
    }

    fn takes(&self, effect: &PendingEffect) -> bool {
        match &effect.effect {
            AttemptEffect::WakeBot(
                BotWake::AttemptEnded(_)
                | BotWake::WentQuiet(_)
                | BotWake::StoodStill(_)
                | BotWake::RanLong(_)
                | BotWake::OwnerAnsweredFailure { .. },
            ) => self.turns.is_bot_active(effect.bot.as_str()),
            // The agent stands still, so a paused Bot passes it on instead of keeping it.
            AttemptEffect::WakeBot(BotWake::Asked(_)) | AttemptEffect::AskOwner(_) => true,
            _ => false,
        }
    }
}

impl BotWaker {
    /// Has the Bot judge `request`, and passes it to the owner when the Bot does not. The effect
    /// stays until one of them answered, which removes it.
    async fn have_judged(&self, effect: &PendingEffect, request: &RequestId) -> EffectOutcome {
        let not_judged = || {
            EffectOutcome::Saw(SystemEvent::NotJudged {
                request: request.clone(),
            })
        };
        let (work, task, id) = (self.work.clone(), effect.task.clone(), request.clone());
        let read = tokio::task::spawn_blocking(move || {
            work.attempts.snapshot(|conn| {
                let asked_at = Records { conn, task: &task }
                    .find(&id)?
                    .map(|it| it.asked_at);
                Ok((requests::prompt(&work, conn, &task, &id)?, asked_at))
            })
        })
        .await;
        let (prompt, asked_at) = match read {
            Ok(Ok((Some(prompt), Some(asked_at)))) => (prompt, asked_at),
            Ok(Ok(_)) => return EffectOutcome::Done,
            Ok(Err(error)) => return not_yet(effect, &error),
            Err(error) => return not_yet(effect, &error),
        };
        if !self.turns.can_judge(&effect.bot)
            || self.work.attempts.now_ms() - asked_at > JUDGED_WITHIN_MS
        {
            return not_judged();
        }
        for turn in 1..=WAKE_TURNS {
            let operation = wake_operation(effect.id, turn);
            let started = self
                .turns
                .start_judging_turn(effect.bot.as_str(), &operation, prompt.clone())
                .await;
            return match started {
                // It gave no answer before the restart: an answer removes this effect.
                Ok(WakeTurn::StartedBefore(EarlierTurn::Interrupted)) => continue,
                // The end of a turn has the effects looked at again.
                Ok(
                    WakeTurn::Started | WakeTurn::Busy | WakeTurn::StartedBefore(EarlierTurn::Runs),
                ) => EffectOutcome::NotYet,
                Ok(WakeTurn::StartedBefore(EarlierTurn::Over) | WakeTurn::NoBot) => not_judged(),
                Err(error) => not_yet(effect, &error),
            };
        }
        not_judged()
    }

    /// Has the Bot look at what happened. The effect stays until its turn is over, so that a restart
    /// in the middle loses nothing: the next start gives it another turn.
    async fn wake(&self, effect: &PendingEffect, why: &BotWake) -> EffectOutcome {
        for turn in 1..=WAKE_TURNS {
            let (work, task, reason) = (self.work.clone(), effect.task.clone(), why.clone());
            let prompt = tokio::task::spawn_blocking(move || {
                work.attempts
                    .snapshot(|conn| prompt(&work, conn, &task, &reason, turn > 1))
            })
            .await;
            let prompt = match prompt {
                Ok(Ok(Some(prompt))) => prompt,
                Ok(Ok(None)) => return EffectOutcome::Done,
                Ok(Err(error)) => return not_yet(effect, &error),
                Err(error) => return not_yet(effect, &error),
            };
            // The effect keeps its ID when it is handed out again, so a second call finds the turn.
            let operation = wake_operation(effect.id, turn);
            let started = self
                .turns
                .start_wake_turn(effect.bot.as_str(), &operation, prompt)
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

/// What the Bot reads when it wakes. `None` when nothing is left to do. `again` says that a restart cut
/// off an earlier turn for the same reason.
fn prompt(
    work: &LocalTaskWork,
    conn: &Connection,
    task: &TaskId,
    why: &BotWake,
    again: bool,
) -> Result<Option<String>, AttemptsError> {
    let (state, _) = work.attempts.read_in(conn, task)?;
    if state.outcome != TaskOutcome::Open {
        return Ok(None);
    }
    let (what, next) = match why {
        // It did its part before the restart.
        BotWake::AttemptEnded(attempt) if again && is_settled(&state, attempt) => return Ok(None),
        BotWake::AttemptEnded(attempt) => {
            let what = format!(
                "Attempt {} on Task {task} has ended: {}.",
                attempt.as_str(),
                ending(&state, attempt)
            );
            (what, next_step(&state, attempt))
        }
        BotWake::OwnerAnsweredFailure { attempt, text } => (
            format!(
                "The owner answered your question about the failed Attempt {} on Task {task}. The \
                 answer is: {text}",
                attempt.as_str()
            ),
            "Do what the owner says. You can start again once more with bot_restart_task.",
        ),
        BotWake::WentQuiet(attempt) => {
            if !runs(&state, attempt) {
                return Ok(None);
            }
            (
                format!(
                    "The agent of Attempt {} on Task {task} stopped again without a report. Sigo has \
                     asked it for one already.",
                    attempt.as_str()
                ),
                "There is no result, so there is nothing to present. See with bot_read_tasks what the \
                 agent does now. Tell the owner that the work is not finished and what it seems to \
                 wait for. An agent at its usage limit can go on after the reset, so leave it. If it \
                 cannot go on, stop it with bot_stop_task.",
            )
        }
        BotWake::StoodStill(attempt) => {
            if !runs(&state, attempt) {
                return Ok(None);
            }
            (
                format!(
                    "The agent of Attempt {} on Task {task} says that it works, and Sigo has seen no \
                     progress for a long time.",
                    attempt.as_str()
                ),
                LOOK_AND_DECIDE,
            )
        }
        BotWake::RanLong(attempt) => {
            if !runs(&state, attempt) {
                return Ok(None);
            }
            (
                format!(
                    "The agent of Attempt {} on Task {task} has worked for a long time.",
                    attempt.as_str()
                ),
                LOOK_AND_DECIDE,
            )
        }
        BotWake::Asked(_) => return Ok(None),
    };
    let described = describe_task(work, conn, task)?;
    let cut_off = if again {
        "A restart of Sigo cut off your last turn about this. You may have done a part of it already, \
         so look at the Task before you act.\n"
    } else {
        ""
    };
    Ok(Some(format!(
        "[Message from Sigo, not from the owner. The owner does not see it.]\n{cut_off}{what}\n{next}\nReply \
         in one or two sentences that tell the owner what happened.\n\n{described}"
    )))
}

/// One that waits for its limit goes on by itself.
fn runs(work: &TaskWork, attempt: &AttemptId) -> bool {
    work.attempt(attempt)
        .is_some_and(|it| it.status == AttemptStatus::Running)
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
        Some(AttemptStatus::Ended(AttemptEnd::GaveUp { .. } | AttemptEnd::Lost(_)))
            if work.restart_used() =>
        {
            "You have used your restart, so Sigo asked the owner what to do. Do not start it again \
             before the owner answers."
        }
        Some(AttemptStatus::Ended(AttemptEnd::GaveUp { .. } | AttemptEnd::Lost(_))) => {
            "If starting again can help, use bot_restart_task; you can do that once. If the owner has \
             to do something first, tell them what."
        }
        _ => "There is nothing to do for this Attempt.",
    }
}
