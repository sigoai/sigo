//! Starts a Bot turn when something happened to a Task, without a message from the owner.

use std::pin::Pin;

use rusqlite::Connection;
use sigo_types::id::TaskId;

use super::state::describe_task;
use crate::attempt_machine::{
    Attempt, AttemptEffect, AttemptEnd, AttemptId, AttemptStatus, BotWake, MAX_SEND_BACKS,
    OwnerDecision, TaskOutcome, TaskWork,
};
use crate::attempts::{AttemptExecutor, AttemptsError, EffectOutcome, PendingEffect};
use crate::local_tasks::LocalTaskWork;
use crate::turns::{TurnEngine, WakeTurn};

/// Carries out [`AttemptEffect::WakeBot`] and [`AttemptEffect::AskOwner`].
///
/// It takes only what something can start today. Judging requests and replies stay stored for the
/// code that will carry them out.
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
                | BotWake::OwnerAnsweredFailure { .. },
            ) => self.turns.is_bot_active(effect.bot.as_str()),
            AttemptEffect::AskOwner(OwnerDecision::Review(_) | OwnerDecision::Failure(_)) => true,
            _ => false,
        }
    }
}

impl BotWaker {
    async fn wake(&self, effect: &PendingEffect, why: &BotWake) -> EffectOutcome {
        let (work, task, reason) = (self.work.clone(), effect.task.clone(), why.clone());
        let prompt = tokio::task::spawn_blocking(move || {
            work.attempts
                .snapshot(|conn| prompt(&work, conn, &task, &reason))
        })
        .await;
        let prompt = match prompt {
            Ok(Ok(Some(prompt))) => prompt,
            Ok(Ok(None)) => return EffectOutcome::Done,
            Ok(Err(error)) => return not_yet(effect, &error),
            Err(error) => return not_yet(effect, &error),
        };
        // The effect keeps its ID when it is handed out again, so a second call finds the turn.
        let operation = format!("wake:{}", effect.id);
        let started = self
            .turns
            .start_wake_turn(effect.bot.as_str(), &operation, prompt)
            .await;
        match started {
            Ok(WakeTurn::Started | WakeTurn::StartedBefore | WakeTurn::NoBot) => {
                EffectOutcome::Done
            }
            // The end of the running turn has the effects looked at again.
            Ok(WakeTurn::Busy) => EffectOutcome::NotYet,
            Err(error) => not_yet(effect, &error),
        }
    }
}

fn not_yet(effect: &PendingEffect, why: &dyn std::fmt::Display) -> EffectOutcome {
    tracing::warn!(task = %effect.task, effect = effect.id, %why, "The Bot could not be woken yet");
    EffectOutcome::NotYet
}

/// What the Bot reads when it wakes. `None` when nothing is left to do.
fn prompt(
    work: &LocalTaskWork,
    conn: &Connection,
    task: &TaskId,
    why: &BotWake,
) -> Result<Option<String>, AttemptsError> {
    let (state, _) = work.attempts.read_in(conn, task)?;
    if state.outcome != TaskOutcome::Open {
        return Ok(None);
    }
    let (what, next) = match why {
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
            let runs = state.attempt(attempt).is_some_and(Attempt::is_unfinished);
            if !runs {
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
                 wait for. If it cannot go on, stop it with bot_stop_task.",
            )
        }
        BotWake::Asked(_) | BotWake::RanLong(_) => return Ok(None),
    };
    let described = describe_task(work, conn, task)?;
    Ok(Some(format!(
        "[Message from Sigo, not from the owner. The owner does not see it.]\n{what}\n{next}\nReply \
         in one or two sentences that tell the owner what happened.\n\n{described}"
    )))
}

fn ending(work: &TaskWork, attempt: &AttemptId) -> &'static str {
    match work.attempt(attempt).map(|attempt| &attempt.status) {
        Some(AttemptStatus::Ended(AttemptEnd::Delivered(_))) => "its agent reported it done",
        Some(AttemptStatus::Ended(AttemptEnd::GaveUp { .. })) => "its agent gave up",
        Some(AttemptStatus::Ended(AttemptEnd::Lost(_))) => "it was lost",
        _ => "it was stopped",
    }
}

fn next_step(work: &TaskWork, attempt: &AttemptId) -> &'static str {
    let is_last = work.attempts.last().is_some_and(|it| it.id == *attempt);
    if !is_last || work.was_presented(attempt) {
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
