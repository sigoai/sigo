//! Puts an accepted result on a local branch (ADR-0104), so that it is not only in a Worktree that
//! nobody but Sigo knows.
//!
//! Only a result in a Worktree that Sigo made gets one. The branch has what the owner accepted, also
//! when the Worktree changed since, and a result that some branch has already gets no other one.

use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension, params};
use sigo_git::{SnapshotError, TreeState, is_on_a_branch, put_on_a_branch};
use sigo_tasks::TaskTitle;
use sigo_types::id::TaskId;

use super::cleanup::is_sigos;
use super::requirements::named;
use super::{Attempts, AttemptsError};
use crate::attempt_machine::{AttemptId, AttemptTerminal, TaskOutcome, WorkDirectory};
use crate::evidence::{Baseline, Changes, Snapshot};

const TIMEOUT: Duration = Duration::from_secs(60);
const MAX_NAME_CHARS: usize = 48;

/// Migration 12 of the `bots` namespace.
///
/// `branch` is the name of the branch that Sigo made. `problem` tells the owner why there is none
/// and where the result is. There is no row when Sigo had nothing to do.
///
/// `conversation_id` is the conversation of the agent whose terminal was lent. A loan from before
/// has none, and nothing is typed into its terminal.
pub(crate) const KEEP_RESULTS: &str = "
CREATE TABLE bot_result_branches (
    attempt_id TEXT PRIMARY KEY REFERENCES bot_attempts(id) ON DELETE CASCADE,
    branch TEXT,
    problem TEXT,
    CHECK ((branch IS NULL) != (problem IS NULL))
);

ALTER TABLE bot_terminal_loans ADD COLUMN conversation_id TEXT;
";

/// What came of putting an accepted result on a branch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ResultBranch {
    Made(String),
    /// Says why, and where the result is.
    Missing(String),
}

/// Why there is no snapshot of an accepted result, as a sentence for the owner.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub(super) struct NotCaptured(String);

/// What the owner accepted, and where its agent worked in a Bot terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct AcceptedResult {
    pub attempt: AttemptId,
    pub directory: PathBuf,
    pub snapshot: Result<Snapshot, NotCaptured>,
    /// The agent changed nothing in a Worktree that was made for this Task.
    pub is_unchanged: bool,
}

pub(super) trait SnapshotState {
    fn state(&self) -> TreeState<'_>;
    fn holds_the_same_as(&self, other: &Self) -> bool;
    fn is_whole(&self) -> bool;
    fn not_copied(&self) -> String;
}

impl SnapshotState for Snapshot {
    fn state(&self) -> TreeState<'_> {
        TreeState {
            tree: &self.tree,
            head: self.head.as_deref(),
        }
    }

    /// Also `false` when that cannot be told, because a file was left out.
    fn holds_the_same_as(&self, other: &Self) -> bool {
        self.is_whole() && other.is_whole() && self.state() == other.state()
    }

    fn is_whole(&self) -> bool {
        self.left_out.is_empty()
    }

    /// What Sigo did not copy, as a sentence. It is only in the Worktree.
    fn not_copied(&self) -> String {
        format!(
            "Sigo did not copy {}: too large, too many, or a repository of its own.",
            named(&self.left_out)
        )
    }
}

/// Whether some branch has all of `saved`.
pub(super) async fn has_a_branch(saved: &Snapshot) -> Result<bool, SnapshotError> {
    is_on_a_branch(&saved.repository, saved.state(), TIMEOUT).await
}

/// The accepted result of `task` and the title that names its branch.
async fn accepted_and_title(
    attempts: &Attempts,
    task: &TaskId,
) -> Result<(Option<AcceptedResult>, TaskTitle), AttemptsError> {
    let id = task.clone();
    attempts
        .snapshot(move |this, conn| {
            Ok((
                accepted_result(this, conn, &id)?,
                this.requirements_in(conn, &id)?.title,
            ))
        })
        .await
}

/// Puts the accepted result of `task` on a branch when it needs one. It may be called again after a
/// crash. A problem with Git is written down for the owner.
pub(super) async fn keep_result(
    attempts: &Attempts,
    state_dir: &Path,
    task: &TaskId,
) -> Result<(), AttemptsError> {
    let (accepted, title) = accepted_and_title(attempts, task).await?;
    let Some(accepted) = accepted else {
        return Ok(());
    };
    if accepted.is_unchanged || !is_sigos(state_dir, &accepted.directory).await {
        return Ok(());
    }
    let name = branch_name(title.as_str(), task);
    let branch = match &accepted.snapshot {
        Ok(saved) if !saved.is_whole() => ResultBranch::Missing(format!(
            "Sigo did not put the result on a branch, because it would not be all of it. {} The \
             whole result is in {}. Commit it there to have it on a branch.",
            saved.not_copied(),
            accepted.directory.display()
        )),
        Ok(saved) => {
            let put = put_on_a_branch(
                &saved.repository,
                saved.state(),
                &name,
                title.as_str(),
                TIMEOUT,
            );
            match put.await {
                Ok(None) => return Ok(()),
                Ok(Some(branch)) => ResultBranch::Made(branch),
                Err(error) => ResultBranch::Missing(format!(
                    "Sigo could not put the result on a branch. {error} {}",
                    by_hand(saved, &name)
                )),
            }
        }
        Err(why) => ResultBranch::Missing(format!(
            "Sigo could not put the result on a branch, because it could not capture the result. \
             {why} Look for it in {}.",
            accepted.directory.display()
        )),
    };
    if let ResultBranch::Missing(problem) = &branch {
        tracing::warn!(%task, problem, "An accepted result is on no branch");
    }
    let attempt = accepted.attempt;
    attempts
        .store(move |_, tx, _| Attempts::note_result_branch(tx, &attempt, &branch))
        .await
}

/// How the owner puts `saved` on a branch.
fn by_hand(saved: &Snapshot, name: &str) -> String {
    format!(
        "To do it yourself, run `git branch {name} {}` in {}.",
        saved.commit,
        saved.repository.display()
    )
}

/// Why nothing may be deleted in `directory`: it is where the accepted result of `task` was made,
/// and that result is on no branch now, or a part of it was never copied.
pub(super) async fn needs_a_branch(
    attempts: &Attempts,
    task: &TaskId,
    directory: &Path,
) -> Result<Option<String>, AttemptsError> {
    let (accepted, title) = accepted_and_title(attempts, task).await?;
    let Some(accepted) = accepted.filter(|it| it.directory == directory && !it.is_unchanged) else {
        return Ok(None);
    };
    let saved = match accepted.snapshot {
        Ok(saved) => saved,
        Err(why) => {
            return Ok(Some(format!(
                "Sigo could not capture the accepted result, so it may be only here. {why} Look at \
                 {} and remove it yourself.",
                directory.display()
            )));
        }
    };
    if !saved.is_whole() {
        return Ok(Some(format!(
            "Sigo does not delete this Worktree, because a part of the accepted result may be only \
             here. {} Look at {} and remove it yourself when you have what you need.",
            saved.not_copied(),
            directory.display()
        )));
    }
    let help = by_hand(&saved, &branch_name(title.as_str(), task));
    Ok(match has_a_branch(&saved).await {
        Ok(true) => None,
        Ok(false) => Some(format!(
            "The accepted result is on no branch, so nothing was deleted. {help} Then discard the \
             changes again."
        )),
        Err(error) => Some(format!(
            "Sigo could not check whether a branch has the accepted result, so nothing was \
             deleted. {error}"
        )),
    })
}

/// The accepted result of `task`. `None` when nothing is accepted, and for a Lent terminal.
pub(super) fn accepted_result(
    attempts: &Attempts,
    conn: &Connection,
    task: &TaskId,
) -> Result<Option<AcceptedResult>, AttemptsError> {
    let (work, records) = attempts.read_in(conn, task)?;
    let TaskOutcome::Accepted(accepted) = work.outcome else {
        return Ok(None);
    };
    let Some(attempt) = work
        .revisions
        .iter()
        .find(|revision| revision.number == accepted)
        .and_then(|revision| work.attempt(&revision.attempt))
    else {
        return Ok(None);
    };
    let AttemptTerminal::Bot(terminal) = &attempt.terminal else {
        return Ok(None);
    };
    let Some(directory) = Attempts::launch_directory(conn, terminal.label())? else {
        return Ok(None);
    };
    let snapshot = match sigo_tasks::LocalTasks::evidence(conn, &attempt.id)?.map(|it| it.changes) {
        Some(Changes::Captured(changes)) => Ok(changes.end),
        Some(Changes::NotCaptured { why }) => Err(NotCaptured(why)),
        Some(Changes::NoRepository) => Err(NotCaptured("Its repository was not there.".to_owned())),
        None => Err(NotCaptured("There is no evidence for it.".to_owned())),
    };
    // In a Worktree that this Task took over, there was work already.
    let was_new = records.iter().any(|record| {
        record.id == *terminal.label()
            && matches!(record.directory, Some(WorkDirectory::NewWorktree { .. }))
    });
    let start = match Attempts::baseline_in(conn, terminal.label())? {
        Some(Baseline::Taken(start)) if was_new => Some(start),
        _ => None,
    };
    let is_unchanged = match (&snapshot, start) {
        (Ok(end), Some(start)) => end.holds_the_same_as(&start),
        _ => false,
    };
    Ok(Some(AcceptedResult {
        attempt: attempt.id.clone(),
        directory,
        snapshot,
        is_unchanged,
    }))
}

/// A name that a person recognizes, from the letters and digits of the title in any script. The
/// title of a closed Task never changes, so the name does not either.
fn branch_name(title: &str, task: &TaskId) -> String {
    let words: Vec<String> = title
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
        .collect();
    let name: String = words.join("-").chars().take(MAX_NAME_CHARS).collect();
    let name = name.trim_end_matches('-');
    if name.is_empty() {
        let id: String = task
            .as_str()
            .chars()
            .filter(char::is_ascii_alphanumeric)
            .take(8)
            .collect();
        return format!("task-{id}");
    }
    name.to_owned()
}

impl Attempts {
    fn note_result_branch(
        conn: &Connection,
        attempt: &AttemptId,
        branch: &ResultBranch,
    ) -> Result<(), AttemptsError> {
        let (made, problem) = match branch {
            ResultBranch::Made(name) => (Some(name), None),
            ResultBranch::Missing(why) => (None, Some(why)),
        };
        conn.execute(
            "INSERT INTO bot_result_branches (attempt_id, branch, problem) VALUES (?1, ?2, ?3)
             ON CONFLICT (attempt_id) DO UPDATE SET branch = excluded.branch,
                problem = excluded.problem",
            params![attempt.as_str(), made, problem],
        )?;
        Ok(())
    }

    /// What Sigo did for the accepted result of `task`. `None` when it had nothing to do.
    pub(crate) fn result_branch_in(
        conn: &Connection,
        task: &TaskId,
    ) -> Result<Option<ResultBranch>, AttemptsError> {
        let found: Option<(Option<String>, Option<String>)> = conn
            .query_row(
                "SELECT it.branch, it.problem FROM bot_result_branches it
                 JOIN bot_attempts attempt ON attempt.id = it.attempt_id
                 WHERE attempt.task_id = ?1",
                [task.as_str()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        Ok(found.and_then(|(branch, problem)| {
            branch
                .map(ResultBranch::Made)
                .or_else(|| problem.map(ResultBranch::Missing))
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_branch_is_named_after_the_task() {
        let task = TaskId::try_from("0f3c-9a1b-77").unwrap();
        for (title, name) in [
            ("Fix the login page", "fix-the-login-page"),
            ("  \"Fix\": a..b/c@{1}.lock ~^ ", "fix-a-b-c-1-lock"),
            (
                "\u{4fee}\u{590d}\u{767b}\u{5f55} Safari",
                "\u{4fee}\u{590d}\u{767b}\u{5f55}-safari",
            ),
            ("...", "task-0f3c9a1b"),
        ] {
            assert_eq!(branch_name(title, &task), name, "{title}");
        }
        assert_eq!(
            branch_name(
                "Let the sign-up page keep what was typed when it fails",
                &task
            ),
            "let-the-sign-up-page-keep-what-was-typed-when-it"
        );
    }
}
