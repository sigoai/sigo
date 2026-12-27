//! The directory a dispatched agent works in. There is no fallback: a directory that cannot be used
//! is a failed start that says what to do, and nothing in the owner's checkout changes.

use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use sigo_git::{GitRunOutcome, restore_worktree, run_readonly_git_full, run_worktree_git};
use thiserror::Error;
use tokio::sync::watch;

use crate::attempt_machine::{AttemptId, WorkDirectory};

/// Apart from `bot-worktrees`, which is deleted together with its Bot.
pub(super) const WORKTREES_FOLDER: &str = "attempt-worktrees";
const GIT_READ_TIMEOUT: Duration = Duration::from_secs(15);
/// A large repository takes minutes to check out.
const GIT_ADD_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_GIT_OUTPUT_BYTES: usize = 64 * 1024;
const MAX_GIT_WORDS_CHARS: usize = 300;

/// Why an agent cannot work there. The text tells the owner the reason and the next step.
#[derive(Debug, Error)]
pub(crate) enum DirectoryError {
    #[error(
        "{} is not a full path. Name the directory from the root, then start the Task again.",
        .0.display()
    )]
    NotAbsolute(PathBuf),
    #[error(
        "There is no directory at {}. Name one that exists, then start the Task again.",
        .0.display()
    )]
    Missing(PathBuf),
    #[error(
        "Sigo does not start an agent in your home directory. Name the repository or the folder of \
         the project, then start the Task again."
    )]
    Home,
    #[error(
        "{} is not in a Git repository, so Sigo cannot make a Worktree for the agent. Choose a \
         repository, or name this directory as the place to work in.",
        .0.display()
    )]
    NotARepository(PathBuf),
    #[error(
        "{} has no commits yet, so Sigo cannot make a Worktree of it. Make a first commit, then \
         start the Task again.",
        .0.display()
    )]
    NoCommits(PathBuf),
    #[error(
        "Sigo could not make a folder for the Worktree: {source}. Free some disk space or fix the \
         permissions of {}, then start the Task again.",
        .state_dir.display()
    )]
    NoFolder {
        state_dir: PathBuf,
        source: io::Error,
    },
    #[error(
        "The path {} is not valid UTF-8, so it cannot be given to an agent. Rename it, then start \
         the Task again.",
        .0.display()
    )]
    NotUtf8(PathBuf),
    #[error(
        "Sigo could not make a Worktree of {}: {said}. Nothing in your checkout changed. Run `git \
         worktree add --detach <new folder>` there to see the problem, fix it, then start the Task \
         again.",
        .repository.display()
    )]
    Git { repository: PathBuf, said: String },
}

/// Prepares `directory` for `attempt`, as it is without the work of an earlier agent.
pub(super) async fn prepare(
    state_dir: &Path,
    attempt: &AttemptId,
    directory: &WorkDirectory,
) -> Result<PathBuf, DirectoryError> {
    match directory {
        WorkDirectory::Named(path) => usable(path).await,
        WorkDirectory::NewWorktree { repository } => {
            add_worktree(state_dir, attempt, &usable(repository).await?, None).await
        }
    }
}

/// Makes a Worktree of `repository` for `attempt` that holds the snapshot `commit`, taken when
/// `head` was checked out.
pub(super) async fn restore(
    state_dir: &Path,
    attempt: &AttemptId,
    repository: &Path,
    commit: &str,
    head: &str,
) -> Result<PathBuf, DirectoryError> {
    let saved = Some((commit, head));
    add_worktree(state_dir, attempt, &usable(repository).await?, saved).await
}

/// Where the repository of `directory` keeps its objects. All of its Worktrees share it.
pub(super) async fn common_dir(directory: &Path) -> Option<PathBuf> {
    let args = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
    read_line(directory, &args).await.map(Into::into)
}

/// Says what is wrong with a directory before an Attempt is spent on it. [`prepare`] checks again.
pub(crate) async fn check_directory(directory: &WorkDirectory) -> Result<(), DirectoryError> {
    let (WorkDirectory::Named(path) | WorkDirectory::NewWorktree { repository: path }) = directory;
    usable(path).await.map(|_| ())
}

/// The real path of a directory the owner chose.
async fn usable(path: &Path) -> Result<PathBuf, DirectoryError> {
    if !path.is_absolute() {
        return Err(DirectoryError::NotAbsolute(path.to_owned()));
    }
    let missing = |_| DirectoryError::Missing(path.to_owned());
    let real = tokio::fs::canonicalize(path).await.map_err(missing)?;
    if !tokio::fs::metadata(&real).await.map_err(missing)?.is_dir() {
        return Err(DirectoryError::Missing(path.to_owned()));
    }
    not_home(real).await
}

async fn not_home(directory: PathBuf) -> Result<PathBuf, DirectoryError> {
    if let Some(home) = std::env::var_os("HOME")
        && tokio::fs::canonicalize(home).await.ok().as_ref() == Some(&directory)
    {
        return Err(DirectoryError::Home);
    }
    Ok(directory)
}

async fn add_worktree(
    state_dir: &Path,
    attempt: &AttemptId,
    repository: &Path,
    saved: Option<(&str, &str)>,
) -> Result<PathBuf, DirectoryError> {
    let root = rev_parse(repository, "--show-toplevel")
        .await
        .ok_or_else(|| DirectoryError::NotARepository(repository.to_owned()))?;
    let root = not_home(PathBuf::from(root)).await?;
    if rev_parse(&root, "HEAD").await.is_none() {
        return Err(DirectoryError::NoCommits(root));
    }
    let folder =
        new_folder(state_dir, attempt)
            .await
            .map_err(|source| DirectoryError::NoFolder {
                state_dir: state_dir.to_owned(),
                source,
            })?;
    // The last part names the project wherever the terminal is shown.
    let worktree = folder.join(root.file_name().unwrap_or("worktree".as_ref()));
    let Some(path) = worktree.to_str() else {
        return Err(DirectoryError::NotUtf8(worktree));
    };
    let outcome = if let Some((commit, head)) = saved {
        restore_worktree(&root, path, commit, head, GIT_ADD_TIMEOUT).await
    } else {
        let args = ["add", "--detach", path, "HEAD"];
        run_worktree_git(&args, &root, None, GIT_ADD_TIMEOUT).await
    };
    let said = match outcome {
        GitRunOutcome::Success { .. } => return Ok(worktree),
        GitRunOutcome::Failed { stderr, .. } => git_words(&stderr),
        GitRunOutcome::Timeout => "it took longer than five minutes".to_owned(),
        GitRunOutcome::MaxBufferExceeded | GitRunOutcome::Cancelled => "it was stopped".to_owned(),
        GitRunOutcome::SpawnFailed => "Git could not be started".to_owned(),
    };
    // What a stopped `git worktree add` leaves is in this new folder and in Git's own list.
    run_worktree_git(&["remove", "--force", path], &root, None, GIT_READ_TIMEOUT).await;
    if let Err(error) = tokio::fs::remove_dir_all(&folder).await {
        tracing::warn!(%error, folder = %folder.display(), "A failed Worktree is left");
    }
    Err(DirectoryError::Git {
        repository: root,
        said,
    })
}

/// A folder that did not exist before. An earlier one of the same Attempt is left alone.
async fn new_folder(state_dir: &Path, attempt: &AttemptId) -> io::Result<PathBuf> {
    let parent = state_dir.join(WORKTREES_FOLDER);
    sigo_store::ensure_private_dir_async(&parent)
        .await
        .map_err(io::Error::other)?;
    // One path for one place, however the state directory was named.
    let parent = tokio::fs::canonicalize(parent).await?;
    let name = sanitize_path_segment(attempt.as_str());
    let mut number = 1;
    loop {
        let folder = if number == 1 {
            parent.join(&name)
        } else {
            parent.join(format!("{name}-{number}"))
        };
        match tokio::fs::create_dir(&folder).await {
            Ok(()) => return Ok(folder),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => number += 1,
            Err(error) => return Err(error),
        }
    }
}

async fn rev_parse(cwd: &Path, what: &str) -> Option<String> {
    if what.starts_with('-') {
        read_line(cwd, &["rev-parse", what]).await
    } else {
        read_line(cwd, &["rev-parse", "--verify", what]).await
    }
}

async fn read_line(cwd: &Path, args: &[&str]) -> Option<String> {
    let (_keep_open, mut cancel) = watch::channel(false);
    match run_readonly_git_full(
        args,
        cwd,
        None,
        MAX_GIT_OUTPUT_BYTES,
        GIT_READ_TIMEOUT,
        &mut cancel,
    )
    .await
    {
        GitRunOutcome::Success { stdout, .. } => String::from_utf8(stdout)
            .ok()
            .map(|out| out.trim_end_matches('\n').to_owned())
            .filter(|out| !out.is_empty()),
        _ => None,
    }
}

/// What Git gave as the reason, without its progress lines.
pub(super) fn git_words(stderr: &[u8]) -> String {
    let said = String::from_utf8_lossy(stderr);
    let reason = said
        .lines()
        .find(|line| line.starts_with("fatal:") || line.starts_with("error:"))
        .or_else(|| said.lines().find(|line| !line.trim().is_empty()))
        .unwrap_or("Git gave no reason");
    reason
        .trim_end_matches('.')
        .chars()
        .take(MAX_GIT_WORDS_CHARS)
        .collect()
}

/// Sanitizes an identifier into a safe single path segment (no traversal, max 80 chars).
fn sanitize_path_segment(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .take(80)
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "attempt".to_owned()
    } else {
        cleaned
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_path_segment_prevents_traversal() {
        assert_eq!(sanitize_path_segment(".."), "attempt");
        assert_eq!(sanitize_path_segment("."), "attempt");
        assert_eq!(sanitize_path_segment(""), "attempt");
        assert_eq!(
            sanitize_path_segment("../../etc/passwd"),
            ".._.._etc_passwd"
        );
        assert_eq!(sanitize_path_segment("bot_123abc"), "bot_123abc");
    }
}
