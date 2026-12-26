//! What becomes of the Worktrees Sigo made for a Task once its result is accepted (ADR-0103).
//!
//! A Worktree goes when it holds exactly the accepted result, or nothing new at all, so that nothing
//! is lost except ignored files. Otherwise it stays, and the owner is told once: they go on with it
//! in a new Task or discard it. A directory the owner named and the Worktree of a Lent terminal are
//! never touched, and neither is anything of a Task that was not accepted.

use std::fmt::Write;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use rusqlite::Connection;
use sigo_host_core::git_support::{GitRunOutcome, run_readonly_git_full, run_worktree_git};
use sigo_types::id::TaskId;
use thiserror::Error;
use tokio::sync::watch;

use super::worktree::{WORKTREES_FOLDER, git_words};
use super::{Attempts, AttemptsError, KeptWorktree, Rows};
use crate::attempt_machine::{
    AttemptEffect, AttemptId, AttemptTerminal, BotTerminal, TaskOutcome, WorkDirectory,
};
use crate::evidence::{Baseline, Changes, Snapshot, snapshot};

const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(60);
const REMOVE_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_INDEX_BYTES: usize = 256 * 1024 * 1024;

struct Worktree {
    /// The last Attempt that was started in it.
    attempt: AttemptId,
    directory: PathBuf,
    /// What the owner accepted from it.
    accepted: Option<Snapshot>,
    /// What it held at the start. Only for a Worktree that Sigo made for this very Task: in one that
    /// it took over, there was work already.
    start: Option<Snapshot>,
}

/// Cleans up after `stopped`, the last terminal of `task` to go. Does nothing for a Task that was
/// not accepted. A problem is written down for the owner and never holds up the Task.
pub(super) async fn clean_up(
    attempts: &Attempts,
    state_dir: &Path,
    task: &TaskId,
    stopped: &BotTerminal,
) -> Result<(), AttemptsError> {
    let (this, id, last) = (attempts.clone(), task.clone(), stopped.clone());
    let worktrees = tokio::task::spawn_blocking(move || to_remove(&this, &id, &last)).await??;
    for worktree in worktrees {
        if !was_made_by_sigo(state_dir, &worktree.directory) || !worktree.directory.exists() {
            continue;
        }
        let seen = look(state_dir, &worktree.attempt, &worktree.directory).await;
        let reason = match reason_to_keep(&worktree, &seen) {
            Some(reason) => reason,
            None => match delete(&worktree.directory, &seen).await {
                Ok(()) => continue,
                Err(why) => why.to_string(),
            },
        };
        tracing::info!(%task, reason, "A Worktree of an accepted Task stays");
        let kept = kept(worktree, seen, reason).await;
        store_kept(attempts, kept).await?;
    }
    Ok(())
}

/// What came of [`discard`].
pub(crate) enum Discarded {
    Yes,
    /// Something changed since the notice was made. There is a new one.
    Changed,
    /// It cannot go. Says why.
    No(String),
}

/// Deletes a kept Worktree that still holds what `token` names.
///
/// shortcut: a write in the moment between the look and the deletion is lost. The Task is closed and
/// its agents are stopped, so only the owner could make one.
pub(crate) async fn discard(
    attempts: &Attempts,
    state_dir: &Path,
    kept: KeptWorktree,
    token: &str,
) -> Result<Discarded, AttemptsError> {
    if !was_made_by_sigo(state_dir, &kept.directory) {
        return Ok(Discarded::No(
            "Sigo did not make this directory.".to_owned(),
        ));
    }
    if !kept.directory.exists() {
        forget(attempts, kept.attempt).await?;
        return Ok(Discarded::Yes);
    }
    let seen = look(state_dir, &kept.attempt, &kept.directory).await;
    if seen.token.is_none() {
        return Ok(Discarded::No(format!(
            "Sigo cannot see everything in it. Look at {} and remove it yourself.",
            kept.directory.display()
        )));
    }
    if seen.token.as_deref() != Some(token) {
        let accepted = match &kept.base {
            Some(Baseline::Taken(base)) => Some(base.clone()),
            _ => None,
        };
        let worktree = Worktree {
            attempt: kept.attempt,
            directory: kept.directory,
            accepted,
            start: None,
        };
        let again = self::kept(worktree, seen, kept.reason).await;
        store_kept(attempts, again).await?;
        return Ok(Discarded::Changed);
    }
    match delete(&kept.directory, &seen).await {
        Ok(()) => {
            forget(attempts, kept.attempt).await?;
            Ok(Discarded::Yes)
        }
        Err(why) => Ok(Discarded::No(why.to_string())),
    }
}

/// Whether another open Task has an agent, or had one, in `directory`.
pub(crate) fn others_work_in(
    attempts: &Attempts,
    conn: &Connection,
    task: &TaskId,
    directory: &Path,
) -> Result<bool, AttemptsError> {
    for other in Attempts::tasks_in(conn, directory)? {
        if other != *task && attempts.read_in(conn, &other)?.0.outcome == TaskOutcome::Open {
            return Ok(true);
        }
    }
    Ok(false)
}

fn to_remove(
    attempts: &Attempts,
    task: &TaskId,
    stopped: &BotTerminal,
) -> Result<Vec<Worktree>, AttemptsError> {
    attempts.snapshot(|conn| {
        let (work, records) = attempts.read_in(conn, task)?;
        let TaskOutcome::Accepted(accepted) = work.outcome else {
            return Ok(Vec::new());
        };
        // An agent that may still run writes in its Worktree. Its own stop comes back here.
        let others_run = Rows { conn, task }
            .effects()?
            .iter()
            .any(|(_, effect)| matches!(effect, AttemptEffect::StopTerminal(it) if it != stopped));
        if others_run {
            return Ok(Vec::new());
        }
        let accepted = work
            .revisions
            .iter()
            .find(|revision| revision.number == accepted)
            .and_then(|revision| work.attempt(&revision.attempt));
        let accepted_in = match accepted.map(|attempt| &attempt.terminal) {
            Some(AttemptTerminal::Bot(it)) => Attempts::launch_directory(conn, it.label())?,
            _ => None,
        };
        let accepted_end = match accepted {
            Some(attempt) => match Attempts::evidence_in(conn, &attempt.id)? {
                Some(evidence) => match evidence.changes {
                    Changes::Captured(changes) => Some(changes.end),
                    _ => None,
                },
                None => None,
            },
            None => None,
        };
        let mut worktrees: Vec<Worktree> = Vec::new();
        for record in records {
            let Some(directory) = Attempts::launch_directory(conn, &record.id)? else {
                continue;
            };
            let start = match (&record.directory, Attempts::baseline_in(conn, &record.id)?) {
                (Some(WorkDirectory::NewWorktree { .. }), Some(Baseline::Taken(start))) => {
                    Some(start)
                }
                _ => None,
            };
            if let Some(known) = worktrees.iter_mut().find(|it| it.directory == directory) {
                known.attempt = record.id;
                continue;
            }
            // Another Task made it, and its owner has not decided about it.
            if others_work_in(attempts, conn, task, &directory)?
                || Attempts::is_kept_for_another(conn, task, &directory)?
            {
                continue;
            }
            worktrees.push(Worktree {
                attempt: record.id,
                accepted: accepted_end
                    .clone()
                    .filter(|_| accepted_in.as_ref() == Some(&directory)),
                directory,
                start,
            });
        }
        Ok(worktrees)
    })
}

/// Whether `directory`, by its real path, is one that [`super::worktree`] makes. It may be gone.
pub(crate) fn was_made_by_sigo(state_dir: &Path, directory: &Path) -> bool {
    let real = fs::canonicalize(directory).unwrap_or_else(|_| directory.to_owned());
    fs::canonicalize(state_dir.join(WORKTREES_FOLDER))
        // One folder for the Attempt, and in it the Worktree.
        .is_ok_and(|folder| real.parent().and_then(Path::parent) == Some(&folder))
}

/// What a Worktree holds now.
struct Seen {
    now: Baseline,
    /// Names all of its content. `None` when there is something in it that Sigo cannot compare.
    token: Option<String>,
}

async fn look(state_dir: &Path, attempt: &AttemptId, directory: &Path) -> Seen {
    let name = format!(
        "attempts/{}/last-{}",
        attempt.as_str(),
        uuid::Uuid::new_v4().simple()
    );
    let now = snapshot(state_dir, directory, &name, SNAPSHOT_TIMEOUT).await;
    let token = match &now {
        Baseline::Taken(now) if !has_submodule(directory).await => content_token(directory, now),
        _ => None,
    };
    Seen { now, token }
}

/// A file that was left out counts with its size and the time it was written. A repository in the
/// repository cannot be told apart from one that changed.
fn content_token(directory: &Path, now: &Snapshot) -> Option<String> {
    let mut content = format!(
        "{}\n{}\n",
        now.tree,
        now.head.as_deref().unwrap_or_default()
    );
    for path in &now.left_out {
        let file = fs::symlink_metadata(directory.join(path)).ok()?;
        if file.is_dir() {
            return None;
        }
        let written = file.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
        let _ = writeln!(content, "{path}\0{}\0{}", file.len(), written.as_nanos());
    }
    Some(sigo_host_core::sha256_hex(content.as_bytes()))
}

/// Why the Worktree stays, in one sentence. `None` when it holds nothing that could be lost.
fn reason_to_keep(worktree: &Worktree, seen: &Seen) -> Option<String> {
    let now = match &seen.now {
        Baseline::Taken(now) => now,
        Baseline::NoRepository => return Some("Its repository is not there any more.".to_owned()),
        Baseline::NotTaken { why } => {
            return Some(format!("Sigo could not check what is in it. {why}"));
        }
    };
    if seen.token.is_none() {
        return Some("It has a repository inside, and Sigo does not look into those.".to_owned());
    }
    if !now.left_out.is_empty() {
        return Some("It has files that are too large for Sigo to keep.".to_owned());
    }
    let is_same = |saved: &Snapshot| saved.tree == now.tree && saved.head == now.head;
    let saved = worktree.accepted.iter().chain(&worktree.start);
    if saved.into_iter().any(is_same) {
        None
    } else {
        Some("It has changes that are not in the accepted result.".to_owned())
    }
}

async fn kept(worktree: Worktree, seen: Seen, reason: String) -> KeptWorktree {
    let base = worktree.accepted.or(worktree.start);
    let changes = match (&base, seen.now) {
        (Some(base), Baseline::Taken(now)) => Changes::between(base, now, SNAPSHOT_TIMEOUT).await,
        _ => Changes::NotCaptured {
            why: "Sigo cannot tell what changed.".to_owned(),
        },
    };
    KeptWorktree {
        attempt: worktree.attempt,
        directory: worktree.directory,
        reason,
        base: base.map(Baseline::Taken),
        changes,
        token: seen.token,
    }
}

async fn store_kept(attempts: &Attempts, kept: KeptWorktree) -> Result<(), AttemptsError> {
    let this = attempts.clone();
    tokio::task::spawn_blocking(move || {
        this.store(move |_, tx, now_ms| Attempts::keep_worktree(tx, &kept, now_ms))
    })
    .await?
}

async fn forget(attempts: &Attempts, attempt: AttemptId) -> Result<(), AttemptsError> {
    let this = attempts.clone();
    tokio::task::spawn_blocking(move || {
        this.store(move |_, tx, _| Attempts::forget_worktree(tx, &attempt))
    })
    .await?
}

#[derive(Debug, Error)]
enum NotDeleted {
    #[error("Sigo cannot delete it.")]
    Unseen,
    #[error("Git could not remove it: {0}.")]
    Refused(String),
    #[error("Git could not remove it.")]
    Failed,
}

/// Deletes the Worktree.
async fn delete(directory: &Path, seen: &Seen) -> Result<(), NotDeleted> {
    let (Baseline::Taken(now), Some(path)) = (&seen.now, directory.to_str()) else {
        return Err(NotDeleted::Unseen);
    };
    let outcome = run_worktree_git(
        &["remove", "--force", path],
        &now.repository,
        None,
        REMOVE_TIMEOUT,
    )
    .await;
    match outcome {
        GitRunOutcome::Success { .. } => {
            // Only the empty folder around it. Anything else in there stays.
            if let Some(folder) = directory.parent() {
                let _ = fs::remove_dir(folder);
            }
            Ok(())
        }
        GitRunOutcome::Failed { stderr, .. } => Err(NotDeleted::Refused(git_words(&stderr))),
        _ => Err(NotDeleted::Failed),
    }
}

/// Also when that cannot be told.
async fn has_submodule(directory: &Path) -> bool {
    let (_keep_open, mut cancel) = watch::channel(false);
    let outcome = run_readonly_git_full(
        &["ls-files", "--stage", "-z"],
        directory,
        None,
        MAX_INDEX_BYTES,
        SNAPSHOT_TIMEOUT,
        &mut cancel,
    )
    .await;
    match outcome {
        GitRunOutcome::Success { stdout, .. } => stdout
            .split(|byte| *byte == 0)
            .any(|entry| entry.starts_with(b"160000 ")),
        _ => true,
    }
}
