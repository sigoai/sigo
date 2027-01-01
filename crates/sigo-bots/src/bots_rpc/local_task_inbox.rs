//! The **Local Tasks** that wait for their owner, for the Inbox of every client.

use rusqlite::Connection;
use sigo_protocol::bots::v1::{LocalTaskInbox, LocalTaskInboxEntry, LocalTaskWait};
use sigo_types::id::TaskId;

use crate::attempt_machine::{AttemptTerminal, OwnerDecision, RequestId, TaskOutcome, TaskWork};
use crate::attempts::{AttemptRecord, Attempts, AttemptsError};
use crate::foreman::Records;
use crate::local_tasks::{LocalTaskWork, of_task};

impl LocalTaskWork {
    pub(crate) async fn inbox(&self) -> Result<LocalTaskInbox, AttemptsError> {
        let tasks = self.tasks;
        let read = self.attempts.snapshot(move |attempts, conn| {
            let mut entries = Vec::new();
            for id in Self::local_ids(conn)? {
                let (work, records) = attempts.read_in(conn, &id)?;
                let Some((waits_for, since)) = waits_for(conn, &id, &work, &records)? else {
                    continue;
                };
                let task = tasks.read(conn, &id).map_err(of_task)?;
                entries.push(LocalTaskInboxEntry {
                    task_id: id.to_string(),
                    bot_id: match task.assignee {
                        sigo_tasks::LocalAssignee::Bot(bot) => bot.to_string(),
                        sigo_tasks::LocalAssignee::Person => String::new(),
                    },
                    title: task.requirements.title.as_str().to_owned(),
                    waits_for: waits_for.into(),
                    since,
                });
            }
            entries.sort_by_key(|entry| entry.since);
            Ok(LocalTaskInbox { entries })
        });
        read.await
    }
}

/// What the owner is asked, and since when.
fn waits_for(
    conn: &Connection,
    id: &TaskId,
    work: &TaskWork,
    records: &[AttemptRecord],
) -> Result<Option<(LocalTaskWait, i64)>, AttemptsError> {
    let decision = work
        .open_decisions()
        .into_iter()
        .find(|decision| !shown_by_its_terminal(work, decision));
    if let Some(decision) = decision {
        match decision {
            OwnerDecision::Review(revision) => {
                let (presented_at, _) = sigo_tasks::LocalTasks::review_times(conn, id, revision)?;
                return Ok(Some((LocalTaskWait::Review, presented_at)));
            }
            OwnerDecision::Failure(attempt) => {
                let ended_at = records
                    .iter()
                    .find(|record| record.id == attempt)
                    .and_then(|record| record.ended_at_ms);
                return Ok(Some((LocalTaskWait::Failure, ended_at.unwrap_or_default())));
            }
            OwnerDecision::Question(request) => {
                let asked_at = asked_at(conn, id, &request)?;
                return Ok(Some((LocalTaskWait::Question, asked_at)));
            }
            OwnerDecision::Guardrail(request) => {
                let asked_at = asked_at(conn, id, &request)?;
                return Ok(Some((LocalTaskWait::Guardrail, asked_at)));
            }
        }
    }
    if Attempts::kept_worktrees_in(conn, id)?.is_empty() {
        return Ok(None);
    }
    let answered_at = match work.outcome {
        TaskOutcome::Accepted(revision) => {
            sigo_tasks::LocalTasks::review_times(conn, id, revision)?.1
        }
        TaskOutcome::Open | TaskOutcome::Canceled => None,
    };
    let ended_at = records.iter().filter_map(|record| record.ended_at_ms).max();
    Ok(Some((
        LocalTaskWait::KeptWorktree,
        answered_at.or(ended_at).unwrap_or_default(),
    )))
}

/// What an agent asks in a Lent terminal is on the row of that terminal in `Agents`, once.
fn shown_by_its_terminal(work: &TaskWork, decision: &OwnerDecision) -> bool {
    let (OwnerDecision::Question(id) | OwnerDecision::Guardrail(id)) = decision else {
        return false;
    };
    let request = work.requests.iter().find(|request| request.id == *id);
    let attempt = request.and_then(|request| {
        let mut attempts = work.attempts.iter();
        attempts.find(|attempt| attempt.id == request.attempt)
    });
    attempt.is_some_and(|attempt| matches!(attempt.terminal(), Some(AttemptTerminal::Lent(_))))
}

fn asked_at(conn: &Connection, task: &TaskId, request: &RequestId) -> Result<i64, AttemptsError> {
    let record = Records { conn, task }.find(request)?;
    Ok(record.map(|it| it.asked_at).unwrap_or_default())
}
