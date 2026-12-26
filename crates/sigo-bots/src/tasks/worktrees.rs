//! Hardened per-run Git worktree isolation and cleanup for Bot Run supervision
//! (parity with `apps/host-daemon/src/bot-run-worktrees.ts`).
//!
//! Uses the shared hardened Git runner with a 15 s timeout, so no hook or filter of the repository
//! runs (ADR-0008).
use sigo_types::id::{BotId, CoreId, RunId};

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use sigo_host_core::git_support::{GitRunOutcome, run_readonly_git_full, run_worktree_git};
use sigo_types::sync::MutexExt;
use thiserror::Error;
use tokio::sync::watch;

const GIT_WORKTREE_TIMEOUT: Duration = Duration::from_secs(15);
const REV_PARSE_MAX_BYTES: usize = 64 * 1024;

/// Active isolated Git worktree entry tracked for a Bot run.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct ActiveWorktreeEntry {
    pub bot_id: BotId,
    pub run_id: RunId,
    pub repo_root: PathBuf,
    pub worktree_path: PathBuf,
}

/// Outcome of preparing a working directory for a Bot run.
#[derive(Debug, Clone)]
pub(crate) struct PreparedWorktree {
    pub run_cwd: PathBuf,
    pub entry: Option<ActiveWorktreeEntry>,
}

/// Sanitizes an identifier into a safe single path segment (no traversal, max 80 chars).
pub(crate) fn sanitize_path_segment(value: &str) -> String {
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
        "run".to_owned()
    } else {
        cleaned
    }
}

/// Canonical terminal map key shared by the run supervisor and worktree registry.
pub(crate) fn run_terminal_key(core_id: &CoreId, address: &str) -> String {
    format!("{core_id}\0{address}")
}

/// Reason a worktree path is refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
enum WorktreePathError {
    #[error("Worktree path must not contain parent traversal.")]
    ParentTraversal,
    #[error("Worktree path escapes bot-worktrees root.")]
    OutsideRoot,
}

/// Trimmed output of `git rev-parse` with `args`, or `None` when it fails.
async fn rev_parse(cwd: &Path, args: &[&str]) -> Option<String> {
    let (_keep_open, mut cancel) = watch::channel(false);
    let args = [&["rev-parse"], args].concat();
    match run_readonly_git_full(
        &args,
        cwd,
        None,
        REV_PARSE_MAX_BYTES,
        GIT_WORKTREE_TIMEOUT,
        &mut cancel,
    )
    .await
    {
        GitRunOutcome::Success { stdout, .. } => {
            Some(String::from_utf8_lossy(&stdout).trim().to_owned())
        }
        _ => None,
    }
}

/// Validates that `candidate` stays strictly beneath `<state_dir>/bot-worktrees`.
fn ensure_inside_worktrees_root(
    state_dir: &Path,
    candidate: &Path,
) -> Result<PathBuf, WorktreePathError> {
    let root = state_dir.join("bot-worktrees");
    for comp in candidate.components() {
        if matches!(comp, Component::ParentDir) {
            return Err(WorktreePathError::ParentTraversal);
        }
    }
    if !candidate.starts_with(&root) {
        return Err(WorktreePathError::OutsideRoot);
    }
    Ok(candidate.to_path_buf())
}

/// Prepares a detached Git worktree under `<state_dir>/bot-worktrees/<bot_id>/<run_id>` when `cwd`
/// is inside a committed Git repository; falls back cleanly to `cwd` otherwise.
pub(crate) async fn prepare_isolated_worktree(
    state_dir: &Path,
    bot_id: &BotId,
    run_id: &RunId,
    cwd: &Path,
    branch: Option<&str>,
) -> PreparedWorktree {
    let repo_root_raw = match rev_parse(cwd, &["--show-toplevel"]).await {
        Some(root) if !root.is_empty() => root,
        _ => {
            return PreparedWorktree {
                run_cwd: cwd.to_path_buf(),
                entry: None,
            };
        }
    };
    let repo_root = PathBuf::from(&repo_root_raw);
    if rev_parse(&repo_root, &["--verify", "HEAD"]).await.is_none() {
        return PreparedWorktree {
            run_cwd: cwd.to_path_buf(),
            entry: None,
        };
    }

    let raw_wt_path = state_dir
        .join("bot-worktrees")
        .join(sanitize_path_segment(bot_id.as_str()))
        .join(sanitize_path_segment(run_id.as_str()));
    let Ok(worktree_path) = ensure_inside_worktrees_root(state_dir, &raw_wt_path) else {
        return PreparedWorktree {
            run_cwd: cwd.to_path_buf(),
            entry: None,
        };
    };

    if let Some(parent) = worktree_path.parent()
        && sigo_store::ensure_private_dir(parent).is_err()
    {
        return PreparedWorktree {
            run_cwd: cwd.to_path_buf(),
            entry: None,
        };
    }

    let mut git_ref = "HEAD".to_owned();
    if let Some(requested_branch) = branch.map(str::trim).filter(|s| !s.is_empty())
        && !requested_branch.starts_with('-')
        && rev_parse(&repo_root, &["--verify", requested_branch])
            .await
            .is_some()
    {
        git_ref = requested_branch.to_owned();
    }

    let wt_str = worktree_path.to_string_lossy().into_owned();
    let added = run_worktree_git(
        &["add", "--detach", &wt_str, &git_ref],
        &repo_root,
        None,
        GIT_WORKTREE_TIMEOUT,
    )
    .await;
    if !matches!(added, GitRunOutcome::Success { .. }) {
        if let GitRunOutcome::Failed { stderr, .. } = &added {
            let said = String::from_utf8_lossy(stderr);
            let said = said.lines().next().unwrap_or_default();
            tracing::warn!(
                run_id = run_id.as_str(),
                said,
                "Task Run works in the repository itself"
            );
        }
        let _ = fs::remove_dir_all(&worktree_path);
        return PreparedWorktree {
            run_cwd: cwd.to_path_buf(),
            entry: None,
        };
    }

    let canon_root = fs::canonicalize(&repo_root).unwrap_or_else(|_| repo_root.clone());
    let canon_cwd = fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
    let run_cwd = match canon_cwd.strip_prefix(&canon_root) {
        Ok(rel) if !rel.as_os_str().is_empty() => worktree_path.join(rel),
        _ => worktree_path.clone(),
    };

    PreparedWorktree {
        run_cwd,
        entry: Some(ActiveWorktreeEntry {
            bot_id: bot_id.to_owned(),
            run_id: run_id.to_owned(),
            repo_root,
            worktree_path,
        }),
    }
}

/// Force-removes an isolated Git worktree and its directory (best-effort, never panics).
pub(crate) async fn remove_isolated_worktree(entry: &ActiveWorktreeEntry) {
    let wt_str = entry.worktree_path.to_string_lossy().into_owned();
    let _ = run_worktree_git(
        &["remove", "--force", &wt_str],
        &entry.repo_root,
        None,
        GIT_WORKTREE_TIMEOUT,
    )
    .await;
    let _ = fs::remove_dir_all(&entry.worktree_path);
}

/// Per-Bot isolated Git worktree registry tracked by terminal key and by Bot for deletion cleanup.
pub(crate) struct BotWorktreeRegistry {
    state_dir: PathBuf,
    by_terminal: Mutex<HashMap<String, ActiveWorktreeEntry>>,
    by_bot: Mutex<HashMap<BotId, HashSet<ActiveWorktreeEntry>>>,
}

impl BotWorktreeRegistry {
    pub(crate) fn new(state_dir: PathBuf) -> Self {
        Self {
            state_dir,
            by_terminal: Mutex::new(HashMap::new()),
            by_bot: Mutex::new(HashMap::new()),
        }
    }

    pub(crate) async fn prepare(
        &self,
        bot_id: &BotId,
        run_id: &RunId,
        cwd: &Path,
        branch: Option<&str>,
    ) -> PreparedWorktree {
        prepare_isolated_worktree(&self.state_dir, bot_id, run_id, cwd, branch).await
    }

    pub(crate) fn track(&self, terminal_key: String, entry: ActiveWorktreeEntry) {
        self.by_bot
            .lock_unpoisoned()
            .entry(entry.bot_id.clone())
            .or_default()
            .insert(entry.clone());
        self.by_terminal
            .lock_unpoisoned()
            .insert(terminal_key, entry);
    }

    pub(crate) async fn release(&self, terminal_key: &str) {
        let entry = self.by_terminal.lock_unpoisoned().remove(terminal_key);
        if let Some(entry) = entry {
            if let Some(set) = self.by_bot.lock_unpoisoned().get_mut(&entry.bot_id) {
                set.remove(&entry);
            }
            remove_isolated_worktree(&entry).await;
        }
    }

    pub(crate) async fn cleanup_bot(&self, bot_id: &BotId) {
        let entries: Vec<ActiveWorktreeEntry> = self
            .by_bot
            .lock_unpoisoned()
            .remove(bot_id)
            .map(|set| set.into_iter().collect())
            .unwrap_or_default();
        if !entries.is_empty() {
            let mut by_term = self.by_terminal.lock_unpoisoned();
            by_term.retain(|_, v| &v.bot_id != bot_id);
        }
        for entry in entries {
            remove_isolated_worktree(&entry).await;
        }
        let bot_dir = self
            .state_dir
            .join("bot-worktrees")
            .join(sanitize_path_segment(bot_id.as_str()));
        let _ = fs::remove_dir_all(bot_dir);
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt as _;

    use super::*;
    use uuid::Uuid;

    fn git(dir: &Path, args: &[&str]) {
        let out = std::process::Command::new("git")
            .args(["-c", "user.name=Sigo Test", "-c", "user.email=test@sigo.sh"])
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[test]
    fn sanitize_path_segment_prevents_traversal() {
        assert_eq!(sanitize_path_segment(".."), "run");
        assert_eq!(sanitize_path_segment("."), "run");
        assert_eq!(sanitize_path_segment(""), "run");
        assert_eq!(
            sanitize_path_segment("../../etc/passwd"),
            ".._.._etc_passwd"
        );
        assert_eq!(sanitize_path_segment("bot_123abc"), "bot_123abc");
    }

    #[tokio::test]
    async fn prepares_and_cleans_up_isolated_git_worktree_including_subdir() {
        let root = std::env::temp_dir().join(format!("sigo-wt-test-{}", Uuid::new_v4()));
        let repo = root.join("repo");
        let sub = repo.join("packages").join("app");
        let state = root.join("state");
        fs::create_dir_all(&sub).unwrap();
        fs::create_dir_all(&state).unwrap();

        // Initialize a real git repository with one commit.
        git(&repo, &["init", "-q"]);
        fs::write(sub.join("hello.txt"), "hello\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "initial"]);

        let registry = BotWorktreeRegistry::new(state.clone());
        let prepared = registry
            .prepare(
                &"bot_abc".parse().unwrap(),
                &"run_001".parse().unwrap(),
                &sub,
                None,
            )
            .await;
        let entry = prepared.entry.expect("isolated worktree created");
        assert!(entry.worktree_path.exists());
        assert_eq!(prepared.run_cwd, entry.worktree_path.join("packages/app"));
        assert!(prepared.run_cwd.join("hello.txt").exists());

        registry.track(
            run_terminal_key(&"core-1".parse().unwrap(), "t1"),
            entry.clone(),
        );
        registry
            .release(&run_terminal_key(&"core-1".parse().unwrap(), "t1"))
            .await;
        assert!(!entry.worktree_path.exists());

        // Non-git directory falls back cleanly without error.
        let non_git = root.join("plain");
        fs::create_dir_all(&non_git).unwrap();
        let plain = registry
            .prepare(
                &"bot_abc".parse().unwrap(),
                &"run_002".parse().unwrap(),
                &non_git,
                None,
            )
            .await;
        assert!(plain.entry.is_none());
        assert_eq!(plain.run_cwd, non_git);

        let _ = fs::remove_dir_all(&root);
    }

    /// Preparing and removing a Bot worktree runs no hook or filter of the repository, and the
    /// checked out files keep their committed content (ADR-0008, SIGO-1260).
    #[tokio::test]
    async fn worktree_checkout_does_not_run_repository_hooks_or_filters() {
        let base = std::env::temp_dir().join(format!("sigo-wt-hostile-{}", Uuid::new_v4()));
        let repo = base.join("repo");
        let state = base.join("state");
        fs::create_dir_all(&repo).unwrap();
        fs::create_dir_all(&state).unwrap();
        git(&repo, &["init", "-q"]);
        fs::write(repo.join("app.txt"), "one\n").unwrap();
        fs::write(repo.join(".gitattributes"), "*.txt filter=trap\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "init"]);
        let marker = |name: &str| base.join(format!("ran-{name}"));
        for (key, name) in [
            ("filter.trap.smudge", "smudge"),
            ("filter.trap.clean", "clean"),
        ] {
            let command = format!("touch '{}'; cat", marker(name).display());
            git(&repo, &["config", key, &command]);
        }
        git(&repo, &["config", "filter.trap.required", "true"]);
        let hook = repo.join(".git/hooks/post-checkout");
        fs::create_dir_all(hook.parent().unwrap()).unwrap();
        fs::write(
            &hook,
            format!("#!/bin/sh\ntouch '{}'\n", marker("hook").display()),
        )
        .unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();

        let prepared = prepare_isolated_worktree(
            &state,
            &"bot_abc".parse().unwrap(),
            &"run_001".parse().unwrap(),
            &repo,
            None,
        )
        .await;
        let entry = prepared.entry.expect("isolated worktree created");
        assert_eq!(
            fs::read_to_string(entry.worktree_path.join("app.txt")).unwrap(),
            "one\n"
        );
        remove_isolated_worktree(&entry).await;
        assert!(!entry.worktree_path.exists());
        let mut ran = ["smudge", "clean", "hook"].to_vec();
        ran.retain(|name| marker(name).exists());
        assert!(ran.is_empty(), "commands ran: {ran:?}");
        fs::remove_dir_all(&base).unwrap();
    }
}
