//! The Tasks of a Bot in words, for its model. All of it is untrusted: a Task quotes people and
//! websites, and a summary is what an agent claims.

use std::fmt::Write;
use std::path::Path;

use rusqlite::Connection;
use sigo_types::id::{BotId, TaskId};

use crate::attempt_machine::{
    Attempt, AttemptEnd, AttemptStatus, AttemptTerminal, LossReason, ReviewStatus, TaskDisplay,
    TaskOutcome, TaskWork, WorkDirectory,
};
use crate::attempts::{AttemptRecord, Attempts, AttemptsError};
use crate::evidence::{Changes, Finding};
use crate::local_tasks::{LocalTaskWork, of_task};
use crate::turns::compaction::truncate_tool_output;
use crate::turns::taint::wrap_untrusted_content;

const MAX_BYTES: usize = 32_768;
const MAX_LINES: usize = 800;
/// Closed Tasks the Bot sees in a list, newest first.
const MAX_CLOSED: usize = 10;

/// Everything about `task`, fenced as untrusted text.
pub(super) fn describe_task(
    work: &LocalTaskWork,
    conn: &Connection,
    task: &TaskId,
) -> Result<String, AttemptsError> {
    let mut text = String::new();
    write_task(&mut text, work, conn, task)?;
    Ok(fence(&text, &format!("sigo:task/{task}")))
}

/// The open Tasks of `bot` in full, and its last closed ones by title.
pub(super) fn describe_tasks(
    work: &LocalTaskWork,
    conn: &Connection,
    bot: &BotId,
) -> Result<String, AttemptsError> {
    let mut text = String::new();
    let mut closed = String::new();
    let mut shown = 0;
    for id in Attempts::tasks_of(conn, bot)? {
        let task = work.tasks.read(conn, &id).map_err(of_task)?;
        if task.outcome == TaskOutcome::Open {
            write_task(&mut text, work, conn, &id)?;
            text.push('\n');
        } else if shown < MAX_CLOSED {
            shown += 1;
            let how = match task.outcome {
                TaskOutcome::Accepted(_) => "accepted",
                TaskOutcome::Canceled | TaskOutcome::Open => "canceled",
            };
            let title = task.requirements.title;
            let _ = writeln!(closed, "- {} ({how}), Task ID {id}", title.as_str());
        }
    }
    if text.is_empty() {
        text.push_str("No open Task.\n");
    }
    if !closed.is_empty() {
        let _ = write!(text, "Closed Tasks, newest first:\n{closed}");
    }
    Ok(fence(&text, "sigo:tasks"))
}

pub(super) fn fence(text: &str, source: &str) -> String {
    fence_up_to(text, source, MAX_BYTES, MAX_LINES)
}

pub(super) fn fence_up_to(text: &str, source: &str, max_bytes: usize, max_lines: usize) -> String {
    let (text, _) = truncate_tool_output(text, max_bytes, max_lines);
    wrap_untrusted_content(&text, Some(source)).wrapped
}

fn write_task(
    text: &mut String,
    local: &LocalTaskWork,
    conn: &Connection,
    id: &TaskId,
) -> Result<(), AttemptsError> {
    let task = local.tasks.read(conn, id).map_err(of_task)?;
    let (work, records) = local.attempts.read_in(conn, id)?;
    let state = match work.display() {
        TaskDisplay::NeedsYou => "waits for the owner",
        TaskDisplay::Working => "an agent works on it",
        TaskDisplay::NobodyWorking => "open, and nobody works on it",
        TaskDisplay::Done => "done",
        TaskDisplay::Canceled => "canceled",
    };
    let requirements = task.requirements;
    let _ = writeln!(text, "Task: {}", requirements.title.as_str());
    let _ = writeln!(text, "Task ID: {id}\nState: {state}");
    if !requirements.description.as_str().is_empty() {
        let _ = writeln!(text, "Description:\n{}", requirements.description.as_str());
    }
    for (attempt, record) in work.attempts.iter().zip(&records) {
        write_attempt(text, conn, &work, attempt, record)?;
    }
    for revision in &work.revisions {
        let review = match revision.review {
            ReviewStatus::Open => "the owner has not decided",
            ReviewStatus::Accepted => "accepted",
            ReviewStatus::ChangesRequested => "the owner asked for changes",
            ReviewStatus::Superseded { .. } => "replaced by a newer one",
            ReviewStatus::Expired => "closed with the Task",
        };
        let _ = writeln!(
            text,
            "Result r{} from Attempt {}: {review}",
            revision.number.0,
            revision.attempt.as_str()
        );
    }
    Ok(())
}

fn write_attempt(
    text: &mut String,
    conn: &Connection,
    work: &TaskWork,
    attempt: &Attempt,
    record: &AttemptRecord,
) -> Result<(), AttemptsError> {
    let place = match (&attempt.terminal, &record.directory) {
        (AttemptTerminal::Lent(_), _) => "in a terminal the owner lent".to_owned(),
        (AttemptTerminal::Bot(_), Some(WorkDirectory::NewWorktree { repository })) => {
            format!("in a new Worktree of {}", shown(repository))
        }
        (AttemptTerminal::Bot(_), Some(WorkDirectory::Named(path))) => {
            format!("in {}", shown(path))
        }
        (AttemptTerminal::Bot(_), None) => "in the terminal of an earlier Attempt".to_owned(),
    };
    let evidence = Attempts::evidence_in(conn, &attempt.id)?;
    let (state, says) = match &attempt.status {
        AttemptStatus::Queued => ("waits to start", None),
        AttemptStatus::Running => ("an agent works on it", None),
        AttemptStatus::Ended(end) => match end {
            AttemptEnd::Delivered(_) => (
                if work.was_presented(&attempt.id) {
                    "its agent reported it done, and you presented the result"
                } else if work.was_sent_back(&attempt.id) {
                    "its agent reported it done, and you sent it back"
                } else {
                    "its agent reported it done"
                },
                evidence.as_ref().map(|evidence| evidence.summary.clone()),
            ),
            AttemptEnd::GaveUp { summary } => ("its agent gave up", Some(summary.clone())),
            AttemptEnd::Lost(LossReason::NoDirectory(why) | LossReason::StartFailed(why)) => {
                ("it did not start", Some(why.clone()))
            }
            AttemptEnd::Lost(LossReason::TerminalGone) => ("its terminal is gone", None),
            AttemptEnd::Canceled => ("stopped", None),
        },
    };
    let _ = writeln!(text, "Attempt {}, {place}: {state}", attempt.id.as_str());
    if let Some(says) = says {
        let _ = writeln!(text, "What was said about it:\n{says}");
    }
    if let Some(asked) = Attempts::feedback_in(conn, &attempt.id)? {
        let _ = writeln!(text, "It was asked to change:\n{asked}");
    }
    if let Some(evidence) = evidence {
        let _ = writeln!(text, "Changes: {}", totals(&evidence.changes));
        for (place, check) in evidence.checks.iter().enumerate() {
            let finding = match check.finding {
                Finding::Met { .. } => "met",
                Finding::NotMet { .. } => "not met",
                Finding::NotVerified => "not verified",
            };
            let _ = writeln!(text, "Item {} is {finding}. {}", place + 1, check.note);
        }
    }
    Ok(())
}

/// The changes of a result in one line.
pub(super) fn totals(changes: &Changes) -> String {
    match changes {
        Changes::Captured(changes) => format!(
            "{} files, {} lines added, {} lines removed",
            changes.total_files, changes.added, changes.removed
        ),
        Changes::NoRepository => "not captured, because there is no repository".to_owned(),
        Changes::NotCaptured { why } => format!("not captured. {why}"),
    }
}

fn shown(path: &Path) -> std::path::Display<'_> {
    path.display()
}
