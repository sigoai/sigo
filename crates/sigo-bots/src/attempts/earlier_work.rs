//! Where the next agent on a Task works, so that it goes on with what the one before it did.
//!
//! It gets the same Worktree when Sigo made that and it is free. When the Worktree is gone, a new one
//! holds the last result that Sigo captured. Otherwise the agent starts without the earlier work, and
//! both the agent and the Bot are told.

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sigo_types::id::TaskId;

use super::cleanup::{is_sigos, others_work_in};
use super::evidence_rows::parsed;
use super::worktree::{self, DirectoryError};
use super::{Attempts, AttemptsError};
use crate::attempt_machine::{AttemptId, AttemptTerminal, WorkDirectory};
use crate::evidence::{Baseline, Changes, Snapshot};

/// Migration 13 of the `bots` namespace.
///
/// `earlier_work` holds JSON of [`EarlierWork`]. `NULL` when no agent worked on the Task before, and
/// for a terminal from before this migration.
pub(crate) const NOTE_EARLIER_WORK: &str =
    "ALTER TABLE bot_attempt_launches ADD COLUMN earlier_work TEXT;";

/// What an agent finds of the work that agents before it did on the Task. Stored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum EarlierWork {
    /// It works in the same directory.
    Here,
    /// It has the last result that Sigo captured, without the files that were too large for that.
    Restored {
        left_out: Vec<String>,
    },
    NotHere,
}

/// A directory for an agent.
pub(super) struct Place {
    pub directory: PathBuf,
    pub earlier: Option<EarlierWork>,
    /// The start of the work that is in `directory`, when Sigo cannot find it by the directory.
    pub baseline: Option<Baseline>,
}

/// What Sigo knows of the agents that were on the Task before.
#[derive(Default)]
struct Before {
    /// One of them worked. Otherwise there is nothing to go on with.
    worked: bool,
    /// Where the last terminal was started.
    directory: Option<PathBuf>,
    /// Nobody else works or decides there.
    is_free: bool,
    /// The last result, with the start it is counted from.
    saved: Option<(Snapshot, Baseline)>,
}

/// Prepares the place where `attempt` on `task` works.
pub(super) async fn prepare(
    attempts: &Attempts,
    state_dir: &Path,
    task: &TaskId,
    attempt: &AttemptId,
    wanted: &WorkDirectory,
) -> Result<Result<Place, DirectoryError>, AttemptsError> {
    let (of_task, this) = (task.clone(), attempt.clone());
    let before = attempts
        .snapshot(move |attempts, conn| before(attempts, conn, &of_task, &this))
        .await?;
    Ok(choose(state_dir, attempt, wanted, before).await)
}

async fn choose(
    state_dir: &Path,
    attempt: &AttemptId,
    wanted: &WorkDirectory,
    before: Before,
) -> Result<Place, DirectoryError> {
    let place = |directory, earlier: EarlierWork, baseline| Place {
        directory,
        earlier: before.worked.then_some(earlier),
        baseline,
    };
    if let WorkDirectory::NewWorktree { repository } = wanted {
        let common = worktree::common_dir(repository).await;
        if let Some(last) = &before.directory
            && before.is_free
            && is_sigos(state_dir, last).await
            && tokio::fs::metadata(last)
                .await
                .is_ok_and(|last| last.is_dir())
            && common.is_some()
            && worktree::common_dir(last).await == common
        {
            return Ok(place(last.clone(), EarlierWork::Here, None));
        }
        if let Some((saved, start)) = &before.saved
            && common.as_ref() == Some(&saved.repository)
            && let Some(head) = &saved.head
        {
            match worktree::restore(state_dir, attempt, repository, &saved.commit, head).await {
                Ok(directory) => {
                    let left_out = saved.left_out.clone();
                    let restored = EarlierWork::Restored { left_out };
                    return Ok(place(directory, restored, Some(start.clone())));
                }
                Err(error) => tracing::warn!(%error, "An earlier result was not restored"),
            }
        }
    }
    let directory = worktree::prepare(state_dir, attempt, wanted).await?;
    let earlier = if before.directory.as_ref() == Some(&directory) {
        EarlierWork::Here
    } else {
        EarlierWork::NotHere
    };
    Ok(place(directory, earlier, None))
}

fn before(
    attempts: &Attempts,
    conn: &Connection,
    task: &TaskId,
    this: &AttemptId,
) -> Result<Before, AttemptsError> {
    let (work, records) = attempts.read_in(conn, task)?;
    let mut before = Before::default();
    let earlier = work.attempts.iter().zip(&records).rev();
    for (attempt, record) in earlier.filter(|(attempt, _)| attempt.id != *this) {
        before.worked |= record.started_at_ms.is_some();
        // The work of a lent agent is in the owner's own place, with the owner's own changes.
        let AttemptTerminal::Bot(terminal) = &attempt.terminal else {
            continue;
        };
        if before.directory.is_none() {
            before.directory = Attempts::launch_directory(conn, terminal.label())?;
        }
        if before.saved.is_none()
            && let Some(evidence) = sigo_tasks::LocalTasks::evidence(conn, &attempt.id)?
            && let Changes::Captured(changes) = evidence.changes
            // A result from before Local Tasks names no commit.
            && !changes.end.commit.is_empty()
            && let Some(start) = Attempts::baseline_in(conn, terminal.label())?
        {
            before.saved = Some((changes.end, start));
        }
    }
    if let Some(directory) = &before.directory {
        before.is_free = !others_work_in(attempts, conn, task, directory)?
            && !Attempts::is_kept_for_another(conn, task, directory)?;
    }
    Ok(before)
}

impl Attempts {
    /// What the agent in the terminal that was started for `attempt` found of earlier work.
    pub(crate) fn earlier_work_in(
        conn: &Connection,
        attempt: &AttemptId,
    ) -> Result<Option<EarlierWork>, AttemptsError> {
        let found = conn
            .query_row(
                "SELECT earlier_work FROM bot_attempt_launches
                 WHERE attempt_id = ?1 AND earlier_work IS NOT NULL",
                [attempt.as_str()],
                |row| parsed(row, 0),
            )
            .optional()?;
        Ok(found)
    }
}
