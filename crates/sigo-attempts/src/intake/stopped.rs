//! An agent that ended its turn without a report and was asked for one already. What it says then may
//! be a question in plain text, which no dialog shows, so its last words become a **Request**: the
//! Bot answers it from the Task, passes it on, or leaves the agent alone for now.

use std::time::Duration;

use rusqlite::{Connection, Transaction};

use super::observe::{RequestIntake, directory_of};
use super::record::{Asked, AskedKind, Record, Records};
use super::sort;
use crate::attempt_machine::{
    AskedOf, AttemptInput, AttemptStatus, EventId, Judge, RequestId, RequestStatus, SystemEvent,
    TaskWork,
};
use crate::attempts::{Attempts, AttemptsError, RunningAttempt};

/// When a stop of an agent counts again.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NextStop {
    /// Somebody has to answer first. That is a change of the Task.
    AfterAnswer,
    InMs(i64),
}

/// When the agent of `attempt` is looked after once more. The pauses grow while nobody but the Bot
/// answered, so that the two do not keep each other busy.
pub(crate) fn next_stop(
    conn: &Connection,
    it: &RunningAttempt,
    work: &TaskWork,
    pauses: &[Duration],
    now_ms: i64,
) -> Result<NextStop, AttemptsError> {
    let mut stops: usize = 0;
    let mut since = now_ms;
    let records = Records {
        conn,
        task: &it.task,
    };
    for record in records.all()? {
        let Some(request) = work.request(&record.request) else {
            continue;
        };
        if request.attempt != it.attempt {
            continue;
        }
        if matches!(request.status, RequestStatus::Open | RequestStatus::Sending) {
            return Ok(NextStop::AfterAnswer);
        }
        if record.asked.kind == AskedKind::Stopped {
            let by_owner = request.asked_of != AskedOf::Supervisor
                && request.status == RequestStatus::Answered;
            stops = if by_owner { 0 } else { stops + 1 };
            since = record.answered_at.unwrap_or(record.asked_at);
        }
    }
    let Some(before) = stops.checked_sub(1) else {
        return Ok(NextStop::InMs(0));
    };
    let pause = pauses.get(before).or(pauses.last()).copied();
    let pause = i64::try_from(pause.unwrap_or_default().as_millis()).unwrap_or(i64::MAX);
    Ok(NextStop::InMs((since + pause - now_ms).max(0)))
}

impl RequestIntake {
    /// Stores that the agent stopped and what it `said` last, if that could be read. The status of the
    /// terminal tells when it goes on by itself, and then nobody has to answer.
    pub(crate) async fn stopped(
        &self,
        it: &RunningAttempt,
        said: Option<&str>,
    ) -> Result<(), AttemptsError> {
        let Some((supervisor, judge, rules)) = self.judge_of(it).await? else {
            return Ok(());
        };
        let asked = Asked::of_stop(said);
        let (place, words) = (it.clone(), asked.clone());
        let policy = std::sync::Arc::clone(&self.policy);
        let read = move |_: &Attempts, conn: &Connection| {
            Ok(sort(
                &words,
                &rules,
                directory_of(conn, &place)?.as_deref(),
                |asked| policy.fits(asked),
            ))
        };
        let sorted = self.attempts.snapshot(read).await?;
        let judge = if sorted.for_bot { judge } else { Judge::Owner };
        let it = it.clone();
        let store = move |attempts: &Attempts, tx: &Transaction<'_>, now_ms: i64| {
            if attempts.supervisor(tx, &it.task)? != sigo_tasks::LocalAssignee::Bot(supervisor) {
                return Ok(());
            }
            let (work, _) = attempts.read_in(tx, &it.task)?;
            let runs = work
                .attempt(&it.attempt)
                .is_some_and(|it| it.status == AttemptStatus::Running);
            // Something changed since the look.
            if !runs || next_stop(tx, &it, &work, &[], now_ms)? == NextStop::AfterAnswer {
                return Ok(());
            }
            let request = RequestId::of_stop(&it.attempt, now_ms);
            let records = Records {
                conn: tx,
                task: &it.task,
            };
            records.add(
                &it.attempt,
                &Record {
                    request: request.clone(),
                    chat_id: None,
                    asked,
                    guardrail: sorted.guardrail,
                    answer: None,
                    answered_at: None,
                    correction: None,
                    corrected_at: None,
                    asked_at: now_ms,
                    reason: None,
                },
            )?;
            let id = EventId::new(format!("asked:{}", request.as_str()));
            let event = SystemEvent::Asked {
                attempt: it.attempt.clone(),
                request,
                class: sorted.class,
                judge,
            };
            attempts.apply_in(tx, &it.task, id, AttemptInput::System(event), now_ms)?;
            Ok(())
        };
        self.attempts.transaction(store).await
    }
}
