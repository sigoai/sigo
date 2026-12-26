//! What becomes of the Worktrees Sigo made for a Task once its result is accepted (ADR-0103).
//!
//! A Worktree goes when it holds nothing new, or exactly the accepted result as a commit on a branch,
//! so that nothing is lost except ignored files. A copy under `refs/sigo/` does not count: no screen
//! shows it. A Worktree with exactly the accepted result on no branch stays as the place of that
//! result. Any other stays too, and the owner is told once: they go on with it in a new Task or
//! discard it. A directory the owner named and the Worktree of a Lent terminal are
//! never touched, and neither is anything of a Task that was not accepted.

use std::fmt::Write;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use rusqlite::Connection;
use sigo_host_core::git_support::{
    GitReadScope, GitRunOutcome, run_readonly_git_full, run_scoped_readonly_git, run_worktree_git,
};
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
const MAX_LINE_BYTES: usize = 64 * 1024;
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
        let reason = match fate(&worktree, &seen).await {
            Fate::Goes => match delete(&worktree.directory, &seen).await {
                Ok(()) => continue,
                Err(why) => why.to_string(),
            },
            Fate::HoldsResult => {
                store_result(attempts, worktree).await?;
                continue;
            }
            Fate::Stays(reason) => reason,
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

/// What becomes of a Worktree after its Task was accepted.
#[derive(Debug, PartialEq, Eq)]
enum Fate {
    Goes,
    /// It holds exactly the accepted result, which is on no branch: the owner finds it only here.
    HoldsResult,
    /// The owner decides. Says why, in one sentence.
    Stays(String),
}

async fn fate(worktree: &Worktree, seen: &Seen) -> Fate {
    let stays = |reason: &str| Fate::Stays(reason.to_owned());
    let now = match &seen.now {
        Baseline::Taken(now) => now,
        Baseline::NoRepository => return stays("Its repository is not there any more."),
        Baseline::NotTaken { why } => {
            return Fate::Stays(format!("Sigo could not check what is in it. {why}"));
        }
    };
    if seen.token.is_none() {
        return stays("It has a repository inside, and Sigo does not look into those.");
    }
    if !now.left_out.is_empty() {
        return stays("It has files that are too large for Sigo to keep.");
    }
    let is_same = |saved: &Snapshot| saved.tree == now.tree && saved.head == now.head;
    if worktree.start.as_ref().is_some_and(is_same) {
        Fate::Goes
    } else if !worktree.accepted.as_ref().is_some_and(is_same) {
        stays("It has changes that are not in the accepted result.")
    } else if is_on_a_branch(now).await {
        Fate::Goes
    } else {
        Fate::HoldsResult
    }
}

/// Whether a local or a remote-tracking branch has the commit of `now`, and that commit has
/// everything `now` has. Also `false` when that cannot be told.
async fn is_on_a_branch(now: &Snapshot) -> bool {
    let Some(head) = &now.head else {
        return false;
    };
    let tree = format!("{head}^{{tree}}");
    let committed = read(&now.repository, &["rev-parse", "--verify", &tree]).await;
    if committed.as_deref() != Some(now.tree.as_str()) {
        return false;
    }
    // Prints the commit unless a branch has it.
    let args = [
        "rev-list",
        "--max-count=1",
        head,
        "--not",
        "--branches",
        "--remotes",
    ];
    let on_none = read(&now.repository, &args).await;
    on_none.is_some_and(|commit| commit.is_empty())
}

/// The line that a Git command prints about commits, or an empty one. `None` when it fails.
async fn read(repository: &Path, args: &[&str]) -> Option<String> {
    let (_keep_open, mut cancel) = watch::channel(false);
    let outcome = run_scoped_readonly_git(
        GitReadScope::CommittedData,
        args,
        repository,
        None,
        MAX_LINE_BYTES,
        SNAPSHOT_TIMEOUT,
        &mut cancel,
    )
    .await;
    match outcome {
        GitRunOutcome::Success { stdout, .. } => {
            Some(String::from_utf8(stdout).ok()?.trim().to_owned())
        }
        other => {
            tracing::warn!(outcome = ?other, "Sigo could not tell whether a branch has the result");
            None
        }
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

async fn store_result(attempts: &Attempts, worktree: Worktree) -> Result<(), AttemptsError> {
    let this = attempts.clone();
    tokio::task::spawn_blocking(move || {
        this.store(move |_, tx, now_ms| {
            Attempts::name_result(tx, &worktree.attempt, &worktree.directory, now_ms)
        })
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

#[cfg(test)]
mod tests {
    use std::process::Command;

    use uuid::Uuid;

    use super::*;

    struct Place {
        root: PathBuf,
        state: PathBuf,
        repo: PathBuf,
        worktree: PathBuf,
        start: Snapshot,
    }

    impl Drop for Place {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn git(directory: &Path, args: &[&str]) {
        let done = Command::new("git")
            .args(["-c", "user.name=a", "-c", "user.email=a@b.c"])
            .args(["-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(directory)
            .output()
            .unwrap();
        assert!(done.status.success(), "{done:?}");
    }

    impl Place {
        /// A repository and a Worktree of it at a detached `HEAD`, as Sigo makes one.
        async fn new() -> Self {
            let root = std::env::temp_dir().join(format!("sigo-cleanup-{}", Uuid::new_v4()));
            let (state, repo) = (root.join("state"), root.join("app"));
            let worktree = root.join("work");
            fs::create_dir_all(&state).unwrap();
            fs::create_dir_all(&repo).unwrap();
            git(&repo, &["init", "-q", "-b", "main"]);
            fs::write(repo.join("login.txt"), "broken\n").unwrap();
            git(&repo, &["add", "."]);
            git(&repo, &["commit", "-qm", "start"]);
            let path = worktree.to_str().unwrap();
            git(&repo, &["worktree", "add", "-q", "--detach", path]);
            let start = take(&state, &worktree).await;
            Self {
                root,
                state,
                repo,
                worktree,
                start,
            }
        }

        fn fix(&self) {
            fs::write(self.worktree.join("login.txt"), "fixed\n").unwrap();
        }

        fn commit(&self) {
            git(&self.worktree, &["commit", "-qam", "Fix it"]);
        }

        /// The owner accepts what is there now, and `after` happens before Sigo cleans up.
        async fn accepted(&self, after: impl FnOnce(&Self)) -> Fate {
            let accepted = take(&self.state, &self.worktree).await;
            after(self);
            let worktree = Worktree {
                attempt: AttemptId::new("a1"),
                directory: self.worktree.clone(),
                accepted: Some(accepted),
                start: Some(self.start.clone()),
            };
            let seen = look(&self.state, &worktree.attempt, &self.worktree).await;
            fate(&worktree, &seen).await
        }
    }

    async fn take(state: &Path, directory: &Path) -> Snapshot {
        let name = format!("test/{}", Uuid::new_v4().simple());
        match snapshot(state, directory, &name, SNAPSHOT_TIMEOUT).await {
            Baseline::Taken(taken) => taken,
            other => panic!("{other:?}"),
        }
    }

    #[tokio::test]
    async fn a_worktree_with_nothing_new_goes() {
        let place = Place::new().await;
        assert_eq!(place.accepted(|_| ()).await, Fate::Goes);
    }

    #[tokio::test]
    async fn an_uncommitted_result_stays_where_it_is() {
        let place = Place::new().await;
        place.fix();
        assert_eq!(place.accepted(|_| ()).await, Fate::HoldsResult);
        // The commit under it is on a branch, and still that is not the result.
        git(&place.worktree, &["switch", "-qc", "fix"]);
        assert_eq!(place.accepted(|_| ()).await, Fate::HoldsResult);
    }

    #[tokio::test]
    async fn a_result_committed_on_the_detached_head_stays_where_it_is() {
        let place = Place::new().await;
        place.fix();
        place.commit();
        // A tag is no branch, and neither is another branch without the commit.
        git(&place.worktree, &["tag", "fixed"]);
        assert_eq!(place.accepted(|_| ()).await, Fate::HoldsResult);
    }

    #[tokio::test]
    async fn a_worktree_goes_when_its_result_is_on_a_branch() {
        let place = Place::new().await;
        git(&place.worktree, &["switch", "-qc", "fix"]);
        place.fix();
        place.commit();
        assert_eq!(place.accepted(|_| ()).await, Fate::Goes);

        // Also below the tip of one, and only on one that was pushed.
        let place = Place::new().await;
        place.fix();
        place.commit();
        git(&place.worktree, &["branch", "later"]);
        git(&place.repo, &["switch", "-q", "later"]);
        git(
            &place.repo,
            &["commit", "-q", "--allow-empty", "-m", "more"],
        );
        assert_eq!(place.accepted(|_| ()).await, Fate::Goes);
        let push = ["update-ref", "refs/remotes/origin/fix", "later"];
        git(&place.repo, &push);
        git(&place.repo, &["switch", "-q", "main"]);
        git(&place.repo, &["branch", "-qD", "later"]);
        assert_eq!(place.accepted(|_| ()).await, Fate::Goes);
    }

    #[tokio::test]
    async fn work_beyond_a_result_on_a_branch_is_a_leftover() {
        let place = Place::new().await;
        git(&place.worktree, &["switch", "-qc", "fix"]);
        place.fix();
        place.commit();
        let fate = place
            .accepted(|place| fs::write(place.worktree.join("later.txt"), "more\n").unwrap())
            .await;
        assert!(matches!(fate, Fate::Stays(_)), "{fate:?}");

        // Accepted with it: only the Worktree has all of the result.
        assert_eq!(place.accepted(|_| ()).await, Fate::HoldsResult);
    }

    #[tokio::test]
    async fn a_result_stays_when_the_branches_cannot_be_read() {
        let place = Place::new().await;
        git(&place.worktree, &["switch", "-qc", "fix"]);
        place.fix();
        place.commit();
        let mut now = take(&place.state, &place.worktree).await;
        assert!(is_on_a_branch(&now).await);
        now.repository = place.root.join("gone");
        assert!(!is_on_a_branch(&now).await);
    }
}
