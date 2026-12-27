//! What changed in the directory of an Attempt: the difference between a snapshot from the start and
//! one from the end. So it has what the agent committed, what it did not, and new files.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sigo_git::{
    GitReadScope, GitRunOutcome, SnapshotError, SnapshotLimits, run_scoped_readonly_git,
    snapshot_worktree,
};
use thiserror::Error;
use tokio::sync::watch;

/// The temporary index files are here for a moment.
const SCRATCH_FOLDER: &str = "attempt-snapshots";
/// Files kept by name. The totals count all of them.
const MAX_FILES: usize = 500;
const MAX_LEFT_OUT: usize = 100;
const MAX_LIST_BYTES: usize = 32 * 1024 * 1024;
const MAX_PATCH_BYTES: usize = 256 * 1024;
const PATCH_TIMEOUT: Duration = Duration::from_secs(10);

/// A directory at the start of an Attempt.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Baseline {
    Taken(Snapshot),
    NoRepository,
    /// Says why, as a sentence.
    NotTaken {
        why: String,
    },
}

/// A commit under a private ref of Sigo.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Snapshot {
    /// Where the objects are, also when the directory is gone.
    pub repository: PathBuf,
    pub commit: String,
    pub tree: String,
    pub head: Option<String>,
    pub left_out: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Changes {
    Captured(CapturedChanges),
    NoRepository,
    /// Says why, as a sentence.
    NotCaptured {
        why: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CapturedChanges {
    /// The commit at the start.
    pub base: String,
    pub end: Snapshot,
    pub files: Vec<ChangedFile>,
    pub total_files: usize,
    pub added: u64,
    pub removed: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ChangedFile {
    pub path: String,
    pub previous_path: Option<String>,
    pub kind: ChangeKind,
    /// Lines added and removed. `None` for a file that is not text.
    pub lines: Option<(u32, u32)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum ChangeKind {
    Added,
    Modified,
    Deleted,
    Renamed,
}

/// Why the change of a file cannot be shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub(crate) enum NoPatch {
    #[error("This file is not among the changes.")]
    NotChanged,
    #[error("This file is not text, or it is too large to show.")]
    NotText,
    #[error("This change is too long to show.")]
    TooLong,
    #[error("Sigo cannot read this change any more. The repository may have moved.")]
    Gone,
}

impl CapturedChanges {
    pub(crate) fn file(&self, path: &str) -> Option<&ChangedFile> {
        self.files.iter().find(|file| file.path == path)
    }

    /// Reads the change of `path` from the repository: a unified diff, and untrusted text.
    pub(crate) async fn patch(&self, path: &str) -> Result<String, NoPatch> {
        let file = self.file(path).ok_or(NoPatch::NotChanged)?;
        if file.lines.is_none() {
            return Err(NoPatch::NotText);
        }
        // A result from before Local Tasks names no commits. Its changes were stored as text.
        if self.base.is_empty() || self.end.commit.is_empty() {
            return Err(NoPatch::Gone);
        }
        // The runner takes a path as it is, also with a `*` in it.
        let mut args = vec!["diff", "-M", &self.base, &self.end.commit, "--", path];
        args.extend(file.previous_path.as_deref());
        match read(&self.end.repository, &args, MAX_PATCH_BYTES, PATCH_TIMEOUT).await {
            Ok(text) => Ok(String::from_utf8_lossy(&text).into_owned()),
            Err(GitRunOutcome::MaxBufferExceeded) => Err(NoPatch::TooLong),
            Err(_) => Err(NoPatch::Gone),
        }
    }
}

/// Records what `directory` holds now under `refs/sigo/<name>`.
pub(crate) async fn snapshot(
    state_dir: &Path,
    directory: &Path,
    name: &str,
    timeout: Duration,
) -> Baseline {
    let scratch = state_dir.join(SCRATCH_FOLDER);
    if let Err(error) = sigo_store::ensure_private_dir(&scratch) {
        return Baseline::NotTaken {
            why: format!("Sigo could not make a folder for it: {error}."),
        };
    }
    let limits = SnapshotLimits::default();
    match snapshot_worktree(directory, name, &scratch, limits, timeout).await {
        Ok(taken) => Baseline::Taken(Snapshot {
            repository: taken.repository,
            commit: taken.commit,
            tree: taken.tree,
            head: taken.head,
            left_out: taken.left_out,
        }),
        Err(SnapshotError::NoRepository) => Baseline::NoRepository,
        Err(error) => {
            tracing::warn!(%error, name, "A snapshot was not taken");
            Baseline::NotTaken {
                why: error.to_string(),
            }
        }
    }
}

impl Changes {
    /// What changed in `directory` since `base`. `name` is a new name for the snapshot of the end.
    pub(super) async fn since(
        base: Option<Baseline>,
        state_dir: &Path,
        directory: &Path,
        name: &str,
        timeout: Duration,
    ) -> Self {
        let deadline = Instant::now() + timeout;
        let not_captured = |why: String| Self::NotCaptured { why };
        let base = match base {
            Some(Baseline::Taken(base)) => base,
            Some(Baseline::NoRepository) => return Self::NoRepository,
            Some(Baseline::NotTaken { why }) => {
                return not_captured(format!("The start was not recorded. {why}"));
            }
            None => return not_captured("The start was not recorded.".to_owned()),
        };
        let end = match snapshot(state_dir, directory, name, timeout).await {
            Baseline::Taken(end) => end,
            Baseline::NoRepository => {
                return not_captured("The repository is not there any more.".to_owned());
            }
            Baseline::NotTaken { why } => return not_captured(why),
        };
        let left = deadline.saturating_duration_since(Instant::now());
        Self::between(&base, end, left).await
    }

    /// What `end` has beyond `base`.
    pub(crate) async fn between(base: &Snapshot, mut end: Snapshot, timeout: Duration) -> Self {
        end.left_out.truncate(MAX_LEFT_OUT);
        match compare(base, end, timeout).await {
            Ok(changes) => Self::Captured(changes),
            Err(why) => Self::NotCaptured {
                why: why.to_string(),
            },
        }
    }
}

#[derive(Debug, Error)]
enum NotCompared {
    #[error("Git could not compare the start and the end.")]
    Failed,
    #[error("Git gave two different lists of files.")]
    Uneven,
}

async fn compare(
    base: &Snapshot,
    end: Snapshot,
    timeout: Duration,
) -> Result<CapturedChanges, NotCompared> {
    let list = async |what: &str| {
        let args = ["diff", what, "-M", "-z", &base.commit, &end.commit];
        read(&end.repository, &args, MAX_LIST_BYTES, timeout)
            .await
            .map_err(|_| NotCompared::Failed)
    };
    let (kinds, lines) = tokio::join!(list("--name-status"), list("--numstat"));
    let mut files = parse_kinds(&kinds?);
    let lines = parse_lines(&lines?);
    if files.len() != lines.len() {
        return Err(NotCompared::Uneven);
    }
    for (file, lines) in files.iter_mut().zip(&lines) {
        file.lines = *lines;
    }
    let sum = |pick: fn(&(u32, u32)) -> u32| {
        lines
            .iter()
            .flatten()
            .map(|counts| u64::from(pick(counts)))
            .sum()
    };
    let total_files = files.len();
    files.truncate(MAX_FILES);
    Ok(CapturedChanges {
        base: base.commit.clone(),
        files,
        total_files,
        added: sum(|counts| counts.0),
        removed: sum(|counts| counts.1),
        end,
    })
}

async fn read(
    repository: &Path,
    args: &[&str],
    max_bytes: usize,
    timeout: Duration,
) -> Result<Vec<u8>, GitRunOutcome> {
    let (_keep_open, mut cancel) = watch::channel(false);
    let outcome = run_scoped_readonly_git(
        GitReadScope::RepositoryFolder,
        args,
        repository,
        None,
        max_bytes,
        timeout,
        &mut cancel,
    )
    .await;
    match outcome {
        GitRunOutcome::Success { stdout, .. } => Ok(stdout),
        other => {
            tracing::warn!(outcome = ?other, "A difference could not be read");
            Err(other)
        }
    }
}

fn fields(raw: &[u8]) -> impl Iterator<Item = String> {
    raw.split(|byte| *byte == 0)
        .map(|field| String::from_utf8_lossy(field).into_owned())
}

/// `M`, path; or `R090`, old path, new path.
fn parse_kinds(raw: &[u8]) -> Vec<ChangedFile> {
    let mut fields = fields(raw);
    let mut files = Vec::new();
    while let (Some(code), Some(path)) = (fields.next(), fields.next()) {
        let (kind, path, previous_path) = match code.as_bytes().first() {
            Some(b'R') => match fields.next() {
                Some(new) => (ChangeKind::Renamed, new, Some(path)),
                None => break,
            },
            Some(b'A') => (ChangeKind::Added, path, None),
            Some(b'D') => (ChangeKind::Deleted, path, None),
            _ => (ChangeKind::Modified, path, None),
        };
        files.push(ChangedFile {
            path,
            previous_path,
            kind,
            lines: None,
        });
    }
    files
}

/// `1 TAB 2 TAB path`; or, for a renamed file, `1 TAB 2 TAB`, old path, new path.
fn parse_lines(raw: &[u8]) -> Vec<Option<(u32, u32)>> {
    let mut fields = fields(raw);
    let mut lines = Vec::new();
    while let Some(entry) = fields.next().filter(|entry| !entry.is_empty()) {
        let mut parts = entry.splitn(3, '\t');
        let (added, removed) = (parts.next(), parts.next());
        if parts.next().is_none_or(str::is_empty) {
            fields.next();
            fields.next();
        }
        // A file that is not text has `-` for both.
        lines.push(
            added
                .and_then(|added| added.parse().ok())
                .zip(removed.and_then(|removed| removed.parse().ok())),
        );
    }
    lines
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::process::Command;

    use uuid::Uuid;

    use super::*;

    fn git(repo: &Path, args: &[&str]) {
        let done = Command::new("git")
            .args(["-c", "user.name=a", "-c", "user.email=a@b.c"])
            .args(["-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(repo)
            .output()
            .unwrap();
        assert!(done.status.success(), "{done:?}");
    }

    #[tokio::test]
    async fn every_kind_of_change_is_listed_and_can_be_read() {
        let dir = std::env::temp_dir().join(format!("sigo-changes-{}", Uuid::new_v4()));
        let (state, repo) = (dir.join("state"), dir.join("app"));
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q"]);
        let long = "one\ntwo\nthree\nfour\nfive\n";
        for (name, text) in [
            ("moved.txt", long),
            ("gone.txt", "x\n"),
            ("kept.txt", "a\n"),
        ] {
            fs::write(repo.join(name), text).unwrap();
        }
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-qm", "start"]);
        // Not committed when the work starts, so it is no change of the agent.
        fs::write(repo.join("own.txt"), "of the owner\n").unwrap();
        let take = async |name: &str| snapshot(&state, &repo, name, Duration::from_secs(20)).await;
        let start = take("start").await;

        // One part is committed by the agent, the other is not.
        fs::rename(repo.join("moved.txt"), repo.join("to here.txt")).unwrap();
        fs::write(repo.join("to here.txt"), format!("{long}six\n")).unwrap();
        fs::remove_file(repo.join("gone.txt")).unwrap();
        git(&repo, &["add", "-A"]);
        git(&repo, &["commit", "-qm", "agent"]);
        fs::write(repo.join("*.txt"), "star\n").unwrap();
        fs::write(repo.join("logo.png"), [0, 1, 2, 0, 255]).unwrap();
        fs::write(repo.join("kept.txt"), "b\n").unwrap();
        let limit = Duration::from_secs(20);
        let since = Changes::since(Some(start), &state, &repo, "end", limit);
        let Changes::Captured(changes) = since.await else {
            panic!("not captured");
        };

        let shown: Vec<_> = changes
            .files
            .iter()
            .map(|file| (file.path.as_str(), file.kind, file.lines))
            .collect();
        assert_eq!(
            shown,
            [
                ("*.txt", ChangeKind::Added, Some((1, 0))),
                ("gone.txt", ChangeKind::Deleted, Some((0, 1))),
                ("kept.txt", ChangeKind::Modified, Some((1, 1))),
                ("logo.png", ChangeKind::Added, None),
                ("to here.txt", ChangeKind::Renamed, Some((1, 0))),
            ]
        );
        assert_eq!(changes.files[4].previous_path.as_deref(), Some("moved.txt"));
        assert_eq!(
            (changes.total_files, changes.added, changes.removed),
            (5, 3, 2)
        );

        // The name is a name, not a pattern for every text file.
        let star = changes.patch("*.txt").await.unwrap();
        assert!(star.contains("+star") && !star.contains("+six"), "{star}");
        let moved = changes.patch("to here.txt").await.unwrap();
        assert!(
            moved.contains("rename from moved.txt") && moved.contains("+six"),
            "{moved}"
        );
        assert!(!moved.contains("+one"), "{moved}");
        assert_eq!(changes.patch("logo.png").await, Err(NoPatch::NotText));
        assert_eq!(changes.patch("own.txt").await, Err(NoPatch::NotChanged));
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(changes.patch("*.txt").await, Err(NoPatch::Gone));
    }
}
