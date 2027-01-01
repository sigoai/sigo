//! The Tasks of a Bot in words, for its model. All of it is untrusted: a Task quotes people and
//! websites, and a summary is what an agent claims.

use std::fmt::Write;
use std::path::Path;

use rusqlite::Connection;
use sigo_types::id::{BotId, TaskId};

use super::requests::Records;
use crate::attachments::{AttachmentBytes, Named, named_by_task, spoken, unnamed_where_asked};
use crate::attempt_machine::{
    AskedOf, Attempt, AttemptEnd, AttemptStatus, AttemptTerminal, LossReason, RequestStatus,
    ReviewStatus, TaskDisplay, TaskOutcome, TaskWork, WorkDirectory,
};
use crate::attempts::{AttemptRecord, Attempts, AttemptsError, EarlierWork};
use crate::evidence::{Changes, Finding};
use crate::local_tasks::{LocalTaskWork, of_task};
use crate::turns::compaction::truncate_tool_output;
use crate::turns::taint::wrap_untrusted_content;

const MAX_BYTES: usize = 32_768;
const MAX_LINES: usize = 800;
/// Closed Tasks the Bot sees in a list, newest first.
const MAX_CLOSED: usize = 10;
const MAX_REQUESTS: usize = 20;
const MAX_TITLE_CHARS: usize = 300;

/// Everything about `task`, fenced as untrusted text.
pub(super) fn describe_task(
    work: &LocalTaskWork,
    conn: &Connection,
    task: &TaskId,
) -> Result<String, AttemptsError> {
    let mut text = String::new();
    write_task(&mut text, work, conn, task)?;
    write_unnamed(&mut text, conn, task)?;
    Ok(fence(&text, &format!("sigo:task/{task}")))
}

/// The files that a turn about `task` can hand to its agents and would not know of otherwise.
pub(super) fn write_unnamed(
    text: &mut String,
    conn: &Connection,
    task: &TaskId,
) -> Result<(), AttemptsError> {
    let later = unnamed_where_asked(conn, task)?;
    if !later.is_empty() {
        text.push_str(
            "Files the owner sent where they asked for this Task, which it does not name. Give an agent only \
             the ones that are for this Task, with their ID in attachments:\n",
        );
        for (id, name) in later {
            let _ = writeln!(text, "- \"{}\", attachment ID {id}", spoken(&name));
        }
    }
    Ok(())
}

/// The Task as it is now, for an answer to its owner.
pub(crate) async fn describe_for_owner(
    work: &LocalTaskWork,
    task: &TaskId,
) -> Result<String, AttemptsError> {
    let (work, task) = (work.clone(), task.clone());
    let attempts = work.attempts.clone();
    attempts
        .snapshot(move |_, conn| describe_task(&work, conn, &task))
        .await
}

/// One line for each Task that `bot` took on at `since_ms` or later, also one that the owner began by
/// lending a terminal.
pub(super) fn describe_since(
    work: &LocalTaskWork,
    conn: &Connection,
    bot: &BotId,
    since_ms: i64,
) -> Result<String, AttemptsError> {
    let mut text = String::new();
    for id in LocalTaskWork::tasks_since(conn, bot, since_ms)? {
        let task = work.tasks.read(conn, &id).map_err(of_task)?;
        let how = match task.outcome {
            TaskOutcome::Open => "open",
            TaskOutcome::Accepted(_) => "accepted",
            TaskOutcome::Canceled => "canceled",
        };
        let title = task.requirements.title;
        let _ = writeln!(text, "- {} ({how}), Task ID {id}", title.as_str());
    }
    Ok(text)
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
    for id in LocalTaskWork::tasks_of(conn, bot)? {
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

/// Whether [`fence`] shows all of `text`.
pub(super) fn fits_fence(text: &str) -> bool {
    !truncate_tool_output(text, MAX_BYTES, MAX_LINES).1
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
    write_files(text, conn, id)?;
    for (attempt, record) in work.attempts.iter().zip(&records) {
        write_attempt(text, conn, &work, attempt, record)?;
    }
    write_requests(text, conn, &work, id)?;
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
        let evidence = sigo_tasks::LocalTasks::evidence(conn, &revision.attempt)?;
        if let Some(evidence) = evidence.filter(|it| !it.conclusion.is_empty()) {
            let _ = writeln!(text, "You told the owner: {}", evidence.conclusion);
        }
    }
    Ok(())
}

/// What the agents are handed. Without the ids: a Task can name only what came to the conversation of
/// the turn, and this may have come to another one.
fn write_files(text: &mut String, conn: &Connection, task: &TaskId) -> Result<(), AttemptsError> {
    for named in named_by_task(conn, task)? {
        const REMOVED: &str = "removed, so its agents go without it";
        let (name, state) = match &named {
            Named::Known { attachment, .. } => {
                let state = match &attachment.bytes {
                    AttachmentBytes::Kept => "its agents get a copy".to_owned(),
                    AttachmentBytes::Awaited { computer_name, .. } => format!(
                        "on its way from {computer_name}, and no agent starts before it is here or \
                         skipped"
                    ),
                    AttachmentBytes::Removed { .. } => REMOVED.to_owned(),
                };
                (&attachment.name, state)
            }
            Named::Forgotten { name } => (name, REMOVED.to_owned()),
        };
        let _ = writeln!(text, "File \"{}\": {state}", spoken(name));
    }
    Ok(())
}

/// What agents asked, the newest [`MAX_REQUESTS`]. The corrections are how the Bot learns what the
/// owner wants.
fn write_requests(
    text: &mut String,
    conn: &Connection,
    work: &TaskWork,
    task: &TaskId,
) -> Result<(), AttemptsError> {
    if work.requests.is_empty() {
        return Ok(());
    }
    let records = Records { conn, task }.all()?;
    let old = records.len().saturating_sub(MAX_REQUESTS);
    for record in records.iter().skip(old) {
        let Some(request) = work.request(&record.request) else {
            continue;
        };
        let by_bot = request.asked_of == AskedOf::Supervisor;
        let answer = record.answer.as_deref().unwrap_or_default();
        let state = match request.status {
            RequestStatus::Open if by_bot => "it waits for you".to_owned(),
            RequestStatus::Open => "it waits for the owner".to_owned(),
            RequestStatus::Sending | RequestStatus::Answered if by_bot => {
                format!("you answered: {answer}")
            }
            RequestStatus::Sending | RequestStatus::Answered => {
                format!("the owner answered: {answer}")
            }
            RequestStatus::Corrected => format!(
                "you answered: {answer}. The owner corrected you: {}",
                record.correction.as_deref().unwrap_or_default()
            ),
            RequestStatus::Gone if by_bot && record.reason.is_some() => {
                "you chose to wait".to_owned()
            }
            RequestStatus::Gone => "it was answered in the terminal".to_owned(),
            RequestStatus::Expired => "nobody answered it before the Attempt ended".to_owned(),
        };
        let state = match record.reason.as_deref() {
            Some(reason) => format!("{state} (your reason: {reason})"),
            None => state,
        };
        let title: String = record.asked.title().chars().take(MAX_TITLE_CHARS).collect();
        let id = request.id.as_str();
        let _ = writeln!(text, "Request {id}, \"{title}\": {state}");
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
    let earlier = match attempt.terminal() {
        Some(AttemptTerminal::Bot(terminal)) => Attempts::earlier_work_in(conn, terminal.label())?,
        Some(AttemptTerminal::Lent(_)) | None => None,
    };
    let place = match (attempt.terminal(), &record.directory) {
        (None, _) => "outside of a terminal that Sigo knows".to_owned(),
        (Some(AttemptTerminal::Lent(_)), _) => "in a terminal the owner lent".to_owned(),
        (Some(AttemptTerminal::Bot(_)), Some(WorkDirectory::NewWorktree { repository })) => {
            let repository = shown(repository);
            match earlier {
                None => format!("in a new Worktree of {repository}"),
                Some(EarlierWork::Here) => {
                    format!("in the Worktree of the agent before it, of {repository}")
                }
                Some(EarlierWork::Restored { .. }) => format!(
                    "in a new Worktree of {repository} with the last result that Sigo kept, because \
                     the Worktree of the agent before it is gone with what was done later"
                ),
                Some(EarlierWork::NotHere) => format!(
                    "in a new Worktree of {repository} without the work of the agents before it, \
                     which is not there"
                ),
            }
        }
        (Some(AttemptTerminal::Bot(_)), Some(WorkDirectory::Named(path))) => {
            let without = match earlier {
                Some(EarlierWork::NotHere) => " without the work of the agents before it",
                _ => "",
            };
            format!("in {}{without}", shown(path))
        }
        (Some(AttemptTerminal::Bot(_)), None) => "in the terminal of an earlier Attempt".to_owned(),
    };
    let evidence = sigo_tasks::LocalTasks::evidence(conn, &attempt.id)?;
    let (state, says) = match &attempt.status {
        AttemptStatus::Queued if Attempts::waits_for_place(conn, &attempt.id)? => {
            ("waits for a free place, and Sigo starts it by itself", None)
        }
        AttemptStatus::Queued if attempt.goes_on() => ("Sigo has its agent go on", None),
        AttemptStatus::Queued => ("Sigo is starting its agent", None),
        AttemptStatus::Running => ("an agent works on it", None),
        AttemptStatus::WaitingForLimit { .. } => (
            "its agent used up its usage limit, and Sigo has it go on when that resets",
            None,
        ),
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
            AttemptEnd::Lost(LossReason::TerminalGone) => (
                match attempt.terminal() {
                    Some(AttemptTerminal::Bot(_)) | None => "its terminal is gone",
                    Some(AttemptTerminal::Lent(_)) => {
                        "its agent left the terminal or the terminal is gone, so the loan is over"
                    }
                },
                None,
            ),
            AttemptEnd::Lost(LossReason::TakenOver) => ("another agent took it over", None),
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
        if matches!(attempt.terminal(), Some(AttemptTerminal::Lent(_))) {
            let _ = writeln!(
                text,
                "They are counted from when the owner lent the terminal, and the owner's own edits \
                 since then may be among them."
            );
        }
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
