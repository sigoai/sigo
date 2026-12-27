//! Records what a working tree holds now as a commit under a private ref (ADR-0008, ADR-0104).
//!
//! The commit is built with an index file of its own. So the branch, `HEAD`, the reflog, the index
//! and the files stay as they are, also while somebody else runs Git in the same place. Git only
//! gains objects and one ref below `refs/sigo/`.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use thiserror::Error;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::sync::watch;

use super::{
    GIT_HARDENING, GitReadScope, GitRunOutcome, base_command, local_command_overrides, run_git,
    run_readonly_git_full,
};

const REF_PREFIX: &str = "refs/sigo/";
/// A repository with a million paths needs less than this for its list.
pub(super) const MAX_LIST_BYTES: usize = 256 * 1024 * 1024;
const MAX_WORDS_CHARS: usize = 300;
pub(super) const AUTHOR: &str = "Sigo";
pub(super) const AUTHOR_EMAIL: &str = "sigo@localhost";

/// How much changed content a snapshot copies into the repository. What is beyond stays out of the
/// snapshot and is named in [`WorktreeSnapshot::left_out`].
#[derive(Debug, Clone, Copy)]
pub struct SnapshotLimits {
    pub file_bytes: u64,
    pub total_bytes: u64,
    pub files: usize,
}

impl Default for SnapshotLimits {
    fn default() -> Self {
        Self {
            file_bytes: 10 * 1024 * 1024,
            total_bytes: 100 * 1024 * 1024,
            files: 10_000,
        }
    }
}

/// Committed, uncommitted and untracked work of one working tree at one moment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeSnapshot {
    /// The top folder of the working tree.
    pub root: PathBuf,
    /// Where the repository keeps its objects. It is still there when a linked worktree is gone.
    pub repository: PathBuf,
    /// The commit under the private ref. Its parent is `head`.
    pub commit: String,
    pub tree: String,
    /// The commit that was checked out. `None` before the first one.
    pub head: Option<String>,
    /// Changed paths that are not in the snapshot: too large, too many, or a repository of its own.
    /// Ignored files are not listed.
    pub left_out: Vec<String>,
}

#[derive(Debug, Error)]
pub enum SnapshotError {
    /// There is no working tree of a repository here.
    #[error("There is no Git repository.")]
    NoRepository,
    #[error("Git took too long.")]
    Timeout,
    #[error("{0}")]
    Git(String),
    #[error("The index could not be copied: {0}")]
    Index(#[from] io::Error),
}

impl From<GitRunOutcome> for SnapshotError {
    fn from(outcome: GitRunOutcome) -> Self {
        match outcome {
            GitRunOutcome::Timeout => Self::Timeout,
            GitRunOutcome::Failed { stderr, .. } => Self::Git(words(&stderr)),
            GitRunOutcome::MaxBufferExceeded => {
                Self::Git("The list of changed files is too long.".to_owned())
            }
            GitRunOutcome::SpawnFailed => Self::Git("Git could not be started.".to_owned()),
            GitRunOutcome::Cancelled | GitRunOutcome::Success { .. } => {
                Self::Git("Git was stopped.".to_owned())
            }
        }
    }
}

/// Stores the working tree around `cwd` as a commit under `refs/sigo/<name>`.
///
/// `scratch` is an existing folder outside the repository for the temporary index. Hooks and the
/// commands that the repository's own config names do not run; the user's own filters do, as in
/// [`super::run_worktree_git`], so that a `git-lfs` file is stored as its pointer.
pub async fn snapshot_worktree(
    cwd: &Path,
    name: &str,
    scratch: &Path,
    limits: SnapshotLimits,
    timeout: Duration,
) -> Result<WorktreeSnapshot, SnapshotError> {
    let known = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '/');
    if name.is_empty() || !name.chars().all(known) {
        return Err(SnapshotError::Git(
            "This is no name for a snapshot.".to_owned(),
        ));
    }
    let deadline = Instant::now() + timeout;
    let root = top_folder(cwd, deadline).await?;
    let repository = rev_parse(
        &root,
        &["--path-format=absolute", "--git-common-dir"],
        deadline,
    )
    .await?;
    let index = TemporaryIndex::copy_of(&root, scratch, deadline).await?;
    let (_keep_open, mut cancel) = watch::channel(false);
    let mut options =
        local_command_overrides(GitReadScope::UserConfig, &root, left(deadline), &mut cancel)
            .await?;
    options.extend(GIT_HARDENING.iter().map(|&arg| arg.to_owned()));
    for setting in [
        "core.splitIndex=false",
        "core.untrackedCache=false",
        "core.safecrlf=false",
        "core.logAllRefUpdates=false",
        "submodule.recurse=false",
        "gc.auto=0",
    ] {
        options.extend(["-c".to_owned(), setting.to_owned()]);
    }
    let git = SnapshotGit {
        root: &root,
        index: &index.path,
        options,
        deadline,
    };

    let head = git.head().await?;
    // Changes of tracked files first, so that a flood of new files does not push them out.
    let tracked = git.run(&["ls-files", "-z", "--modified"], None).await?;
    let new = git
        .run(&["ls-files", "-z", "--others", "--exclude-standard"], None)
        .await?;
    let (taken, left_out) = choose(&root, &tracked, &new, limits).await;
    git.run(
        &[
            "update-index",
            "-z",
            "--add",
            "--remove",
            "--replace",
            "--stdin",
        ],
        Some(&taken),
    )
    .await?;
    // A partial clone does not have every object, and nothing here needs the missing ones.
    let tree = git.line(&["write-tree", "--missing-ok"]).await?;
    let mut commit = vec!["commit-tree", "-m", "Sigo snapshot", &tree];
    if let Some(head) = &head {
        commit.extend(["-p", head]);
    }
    let commit = git.line(&commit).await?;
    let target = format!("{REF_PREFIX}{name}");
    git.run(&["update-ref", "--no-deref", &target, &commit], None)
        .await?;
    Ok(WorktreeSnapshot {
        commit,
        tree,
        head,
        left_out,
        repository: repository.into(),
        root,
    })
}

struct SnapshotGit<'a> {
    root: &'a Path,
    index: &'a Path,
    options: Vec<String>,
    deadline: Instant,
}

impl SnapshotGit<'_> {
    async fn outcome(&self, args: &[&str], stdin: Option<&[u8]>) -> GitRunOutcome {
        let mut argv = self.options.clone();
        argv.extend(args.iter().map(|&arg| arg.to_owned()));
        let mut command = base_command(self.root, &argv);
        command
            .env("GIT_INDEX_FILE", self.index)
            .env("GIT_AUTHOR_NAME", AUTHOR)
            .env("GIT_AUTHOR_EMAIL", AUTHOR_EMAIL)
            .env("GIT_COMMITTER_NAME", AUTHOR)
            .env("GIT_COMMITTER_EMAIL", AUTHOR_EMAIL);
        let (_keep_open, mut cancel) = watch::channel(false);
        run_git(
            command,
            stdin,
            MAX_LIST_BYTES,
            left(self.deadline),
            &mut cancel,
        )
        .await
    }

    async fn run(&self, args: &[&str], stdin: Option<&[u8]>) -> Result<Vec<u8>, SnapshotError> {
        match self.outcome(args, stdin).await {
            GitRunOutcome::Success { stdout, .. } => Ok(stdout),
            other => Err(other.into()),
        }
    }

    async fn line(&self, args: &[&str]) -> Result<String, SnapshotError> {
        let out = self.run(args, None).await?;
        Ok(String::from_utf8_lossy(&out).trim().to_owned())
    }

    /// `None` on a branch without a commit.
    async fn head(&self) -> Result<Option<String>, SnapshotError> {
        let args = ["rev-parse", "--verify", "--quiet", "HEAD"];
        match self.outcome(&args, None).await {
            GitRunOutcome::Success { stdout, .. } => {
                Ok(Some(String::from_utf8_lossy(&stdout).trim().to_owned()))
            }
            GitRunOutcome::Failed { code: Some(1), .. } => Ok(None),
            other => Err(other.into()),
        }
    }
}

/// Splits the changed paths into the ones to store, each with a NUL behind it, and the others.
async fn choose(
    root: &Path,
    tracked: &[u8],
    new: &[u8],
    limits: SnapshotLimits,
) -> (Vec<u8>, Vec<String>) {
    let (mut taken, mut left_out) = (Vec::new(), Vec::new());
    let (mut files, mut bytes) = (0, 0);
    let paths = tracked
        .split(|&byte| byte == 0)
        .chain(new.split(|&byte| byte == 0));
    for path in paths.filter(|path| !path.is_empty()) {
        // Git ends the name of a repository inside this one with a slash. A flood of files is not
        // looked at beyond the limit.
        let size = if files >= limits.files || path.ends_with(b"/") {
            None
        } else {
            // One that is gone needs no room: the snapshot shows it as deleted.
            let found = tokio::fs::symlink_metadata(root.join(os_path(path))).await;
            let size = found.map_or(0, |meta| if meta.is_file() { meta.len() } else { 0 });
            (size <= limits.file_bytes && bytes + size <= limits.total_bytes).then_some(size)
        };
        let Some(size) = size else {
            left_out.push(String::from_utf8_lossy(path).into_owned());
            continue;
        };
        files += 1;
        bytes += size;
        taken.extend_from_slice(path);
        taken.push(0);
    }
    (taken, left_out)
}

#[cfg(unix)]
fn os_path(path: &[u8]) -> PathBuf {
    let path: &std::ffi::OsStr = std::os::unix::ffi::OsStrExt::from_bytes(path);
    path.into()
}

#[cfg(not(unix))]
fn os_path(path: &[u8]) -> PathBuf {
    PathBuf::from(String::from_utf8_lossy(path).into_owned())
}

/// A copy of the index of a working tree. Its record of file times saves Git from reading every
/// file again, and it keeps what the owner of the tree told Git about single files.
struct TemporaryIndex {
    path: PathBuf,
}

impl TemporaryIndex {
    async fn copy_of(
        root: &Path,
        scratch: &Path,
        deadline: Instant,
    ) -> Result<Self, SnapshotError> {
        let real = root.join(rev_parse(root, &["--git-path", "index"], deadline).await?);
        let copy = Self {
            path: scratch.join(format!("index-{}", uuid::Uuid::new_v4().simple())),
        };
        copy_index(&real, &copy.path).await?;
        Ok(copy)
    }
}

impl Drop for TemporaryIndex {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
        let mut lock = self.path.clone().into_os_string();
        lock.push(".lock");
        let _ = fs::remove_file(lock);
    }
}

/// Git takes a file for changed when it was written after the index, so the copy keeps the time.
async fn copy_index(from: &Path, to: &Path) -> io::Result<()> {
    let mut source = match tokio::fs::File::open(from).await {
        Ok(source) => source,
        // Nothing was ever added.
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    let written = source.metadata().await?.modified()?;
    let mut bytes = Vec::new();
    source.read_to_end(&mut bytes).await?;
    let mut copy = tokio::fs::File::create_new(to).await?;
    copy.write_all(&bytes).await?;
    copy.flush().await?;
    copy.into_std().await.set_modified(written)
}

async fn top_folder(cwd: &Path, deadline: Instant) -> Result<PathBuf, SnapshotError> {
    let found = rev_parse(cwd, &["--show-toplevel"], deadline).await;
    match found {
        Ok(root) => Ok(PathBuf::from(root)),
        Err(SnapshotError::Git(said))
            if [
                "not a git repository",
                "cannot use bare repository",
                "must be run in a work tree",
            ]
            .iter()
            .any(|known| said.contains(known)) =>
        {
            Err(SnapshotError::NoRepository)
        }
        Err(error) => Err(error),
    }
}

async fn rev_parse(cwd: &Path, what: &[&str], deadline: Instant) -> Result<String, SnapshotError> {
    let (_keep_open, mut cancel) = watch::channel(false);
    let args = [&["rev-parse"], what].concat();
    let outcome =
        run_readonly_git_full(&args, cwd, None, 64 * 1024, left(deadline), &mut cancel).await;
    match outcome {
        GitRunOutcome::Success { stdout, .. } => String::from_utf8(stdout)
            .map(|out| out.trim_end_matches('\n').to_owned())
            .map_err(|_| SnapshotError::Git("The path is not valid UTF-8.".to_owned())),
        other => Err(other.into()),
    }
}

pub(super) fn left(deadline: Instant) -> Duration {
    deadline.saturating_duration_since(Instant::now())
}

fn words(stderr: &[u8]) -> String {
    let said = String::from_utf8_lossy(stderr);
    let reason = said
        .lines()
        .find(|line| line.starts_with("fatal:") || line.starts_with("error:"))
        .or_else(|| said.lines().find(|line| !line.trim().is_empty()))
        .unwrap_or("Git gave no reason.");
    reason.chars().take(MAX_WORDS_CHARS).collect()
}

#[cfg(test)]
pub(super) mod tests;
