//! Puts work that was recorded with [`super::snapshot_worktree`] on a new local branch (ADR-0104).
//!
//! It writes at most one commit and one branch. Nothing is checked out, so every working tree and
//! index stays as it is, and a branch that exists is never moved.

use std::path::Path;
use std::time::{Duration, Instant};

use tokio::sync::watch;

use super::snapshot::{AUTHOR, AUTHOR_EMAIL, MAX_LIST_BYTES, left};
use super::{
    GIT_HARDENING, GitRunOutcome, SnapshotError, UNSCOPED_CONFIG_LISTING_ARGS, base_command,
    refused, repository_command_overrides, run_git,
};

const BRANCHES: &str = "refs/heads/";
/// Below it, the owner sees at once which branches Sigo made.
const FOLDER: &str = "sigo";
/// As often another Git may take the name that was free a moment ago.
const TRIES: usize = 3;

/// What a working tree held: all of its files, and the commit under them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TreeState<'a> {
    pub tree: &'a str,
    /// `None` before the first commit.
    pub head: Option<&'a str>,
}

/// Whether a local or a remote-tracking branch has `state`: its commit when nothing was uncommitted,
/// otherwise a commit right after it with exactly these files.
///
/// `repository` is [`super::WorktreeSnapshot::repository`].
pub async fn is_on_a_branch(
    repository: &Path,
    state: TreeState<'_>,
    timeout: Duration,
) -> Result<bool, SnapshotError> {
    let git = BranchGit::open(repository, timeout).await?;
    git.have(&["--branches", "--remotes"], state).await
}

/// Makes sure that a branch has `state`, and returns the one that Sigo made for it. `None` means
/// that some other branch has it already.
///
/// The new branch is `sigo/<name>`, with a number behind it when that is taken, and a commit it
/// needs has `message` and the owner's identity. A repeated call finds the branch of the first one,
/// so it does no harm after a crash. No hook runs, and nothing is signed.
pub async fn put_on_a_branch(
    repository: &Path,
    state: TreeState<'_>,
    name: &str,
    message: &str,
    timeout: Duration,
) -> Result<Option<String>, SnapshotError> {
    let mut git = BranchGit::open(repository, timeout).await?;
    let mut branches = git.branches().await?;
    let folder = if branches.iter().any(|it| it.eq_ignore_ascii_case(FOLDER)) {
        // Git cannot have a branch and a folder of branches with one name.
        format!("{FOLDER}-")
    } else {
        format!("{FOLDER}/")
    };
    let wanted = format!("{folder}{name}");
    git.run(&["check-ref-format", "--branch", &wanted]).await?;
    for branch in branches.iter().filter(|it| is_numbered(it, &wanted)) {
        let branch_ref = format!("{BRANCHES}{branch}");
        if git.have(&[&branch_ref], state).await? {
            return Ok(Some(branch.clone()));
        }
    }
    if git.have(&["--branches", "--remotes"], state).await? {
        return Ok(None);
    }
    let commit = git.commit_of(state, message).await?;
    let mut tries = 1;
    loop {
        let free = first_free(&wanted, &branches);
        let target = format!("{BRANCHES}{free}");
        let reason = "branch: Created by Sigo";
        // The empty old value makes Git refuse when the branch exists by now.
        let args = [
            "update-ref",
            "--no-deref",
            "-m",
            reason,
            &target,
            &commit,
            "",
        ];
        let Err(error) = git.run(&args).await else {
            return Ok(Some(free));
        };
        branches = git.branches().await?;
        if tries == TRIES || first_free(&wanted, &branches) == free {
            return Err(error);
        }
        tries += 1;
    }
}

/// Whether `branch` is `wanted`, or `wanted` with a number behind it.
fn is_numbered(branch: &str, wanted: &str) -> bool {
    branch.strip_prefix(wanted).is_some_and(|rest| {
        rest.is_empty()
            || rest
                .strip_prefix('-')
                .is_some_and(|number| number.parse::<u32>().is_ok())
    })
}

/// Two names that differ only in case are one file on most Macs.
fn first_free(wanted: &str, branches: &[String]) -> String {
    let taken: Vec<String> = branches.iter().map(|it| it.to_lowercase()).collect();
    let is_free = |name: &String| {
        let name = name.to_lowercase();
        !taken.iter().any(|it| {
            it.strip_prefix(&name)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
        })
    };
    let mut free = wanted.to_owned();
    let mut number = 1;
    while !is_free(&free) {
        number += 1;
        free = format!("{wanted}-{number}");
    }
    free
}

struct BranchGit<'a> {
    repository: &'a Path,
    options: Vec<String>,
    /// Whose commits these are when the owner's own Git has no identity.
    is_anonymous: bool,
    deadline: Instant,
}

impl<'a> BranchGit<'a> {
    async fn open(repository: &'a Path, timeout: Duration) -> Result<Self, SnapshotError> {
        let mut options: Vec<String> = GIT_HARDENING.iter().map(|&arg| arg.to_owned()).collect();
        for setting in [
            // Git must not make up a name from the account and the computer.
            "user.useConfigOnly=true",
            "i18n.commitEncoding=UTF-8",
            "gc.auto=0",
        ] {
            options.extend(["-c".to_owned(), setting.to_owned()]);
        }
        // A bare repository with linked worktrees must be named.
        options.push(format!("--git-dir={}", repository.display()));
        let mut git = Self {
            repository,
            options,
            is_anonymous: false,
            deadline: Instant::now() + timeout,
        };
        // Without scopes every hook counts, also the ones of the user's own config.
        let listing = git.run(UNSCOPED_CONFIG_LISTING_ARGS).await?;
        let hooks = repository_command_overrides(&listing, false).map_err(|err| refused(&err))?;
        git.options.splice(0..0, hooks);
        Ok(git)
    }

    async fn outcome(&self, args: &[&str]) -> GitRunOutcome {
        let mut argv = self.options.clone();
        argv.extend(args.iter().map(|&arg| arg.to_owned()));
        let mut command = base_command(self.repository, &argv);
        command.env("GIT_NO_REPLACE_OBJECTS", "1");
        if self.is_anonymous {
            command
                .env("GIT_AUTHOR_NAME", AUTHOR)
                .env("GIT_AUTHOR_EMAIL", AUTHOR_EMAIL)
                .env("GIT_COMMITTER_NAME", AUTHOR)
                .env("GIT_COMMITTER_EMAIL", AUTHOR_EMAIL);
        }
        let (_keep_open, mut cancel) = watch::channel(false);
        run_git(
            command,
            None,
            MAX_LIST_BYTES,
            left(self.deadline),
            &mut cancel,
        )
        .await
    }

    async fn run(&self, args: &[&str]) -> Result<Vec<u8>, SnapshotError> {
        match self.outcome(args).await {
            GitRunOutcome::Success { stdout, .. } => Ok(stdout),
            other => Err(other.into()),
        }
    }

    async fn text(&self, args: &[&str]) -> Result<String, SnapshotError> {
        let out = self.run(args).await?;
        Ok(String::from_utf8_lossy(&out).trim().to_owned())
    }

    async fn branches(&self) -> Result<Vec<String>, SnapshotError> {
        let args = ["for-each-ref", "--format=%(refname)", BRANCHES];
        let listed = self.text(&args).await?;
        let names = listed.lines().filter_map(|it| it.strip_prefix(BRANCHES));
        Ok(names.map(str::to_owned).collect())
    }

    /// Whether nothing was uncommitted in `state`.
    async fn is_committed(&self, tree: &str, head: &str) -> Result<bool, SnapshotError> {
        let args = ["rev-parse", "--verify", &format!("{head}^{{tree}}")];
        Ok(self.text(&args).await? == tree)
    }

    async fn have(&self, refs: &[&str], state: TreeState<'_>) -> Result<bool, SnapshotError> {
        let TreeState { tree, head } = state;
        let Some(head) = head else {
            let args = [&["rev-list", "--max-parents=0", "--format=%T"], refs].concat();
            return Ok(self.text(&args).await?.lines().any(|line| line == tree));
        };
        if self.is_committed(tree, head).await? {
            let args = [&["rev-list", "--max-count=1", head, "--not"], refs].concat();
            return Ok(self.text(&args).await?.is_empty());
        }
        let above = format!("^{head}");
        let args = [
            &["rev-list", "--ancestry-path", "--format=%T %P"],
            refs,
            &[&above],
        ]
        .concat();
        let is_it = format!("{tree} {head}");
        Ok(self.text(&args).await?.lines().any(|line| line == is_it))
    }

    /// The commit to put a branch on.
    async fn commit_of(
        &mut self,
        state: TreeState<'_>,
        message: &str,
    ) -> Result<String, SnapshotError> {
        let TreeState { tree, head } = state;
        for ident in ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"] {
            match self.outcome(&["var", ident]).await {
                GitRunOutcome::Success { .. } => {}
                GitRunOutcome::Failed { .. } => self.is_anonymous = true,
                other => return Err(other.into()),
            }
        }
        let mut args = vec!["commit-tree", "-m", message];
        if let Some(head) = head {
            if self.is_committed(tree, head).await? {
                return Ok(head.to_owned());
            }
            args.extend(["-p", head]);
        }
        args.push(tree);
        self.text(&args).await
    }
}

#[cfg(test)]
mod tests;
