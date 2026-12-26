//! Hardened read-only Git worktree diff capture for Delivery Proofs (ADR-0009, ADR-0038).
//!
//! Uses the shared hardened Git runner with bounded stdout and strict per-command timeouts. Never panics or mutates repository state; returns `unavailable = true`
//! on timeout or unexpected git failures.

use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

use sigo_host_core::git_support::{GitReadScope, GitRunOutcome, run_scoped_readonly_git};
use tokio::sync::watch;

use super::BotProofFileChange;

pub(crate) const DEFAULT_TIMEOUT_MS: u64 = 5_000;
pub(crate) const DEFAULT_MAX_FILE_DIFF_BYTES: usize = 64 * 1024;
pub(crate) const DEFAULT_MAX_FILES: usize = 100;
const MAX_BUFFER_BYTES: usize = 8 * 1024 * 1024;
const BINARY_SNIFF_BYTES: usize = 8192;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CapturedWorktreeDiffUnavailableReason {
    Timeout,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CapturedWorktreeDiff {
    pub additions: u32,
    pub deletions: u32,
    pub files: Vec<BotProofFileChange>,
    pub total_files: u32,
    pub unavailable: bool,
    pub unavailable_reason: Option<CapturedWorktreeDiffUnavailableReason>,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct CaptureWorktreeDiffOptions {
    pub timeout_ms: u64,
    pub max_file_diff_bytes: usize,
    pub max_files: usize,
}

impl Default for CaptureWorktreeDiffOptions {
    fn default() -> Self {
        Self {
            timeout_ms: DEFAULT_TIMEOUT_MS,
            max_file_diff_bytes: DEFAULT_MAX_FILE_DIFF_BYTES,
            max_files: DEFAULT_MAX_FILES,
        }
    }
}

fn empty_diff() -> CapturedWorktreeDiff {
    CapturedWorktreeDiff {
        additions: 0,
        deletions: 0,
        files: Vec::new(),
        total_files: 0,
        unavailable: false,
        unavailable_reason: None,
    }
}

fn unavailable_diff(reason: CapturedWorktreeDiffUnavailableReason) -> CapturedWorktreeDiff {
    CapturedWorktreeDiff {
        additions: 0,
        deletions: 0,
        files: Vec::new(),
        total_files: 0,
        unavailable: true,
        unavailable_reason: Some(reason),
    }
}

enum GitRun {
    Ok(String),
    Failed(String),
    Timeout,
}

async fn run_readonly_git(cwd: &Path, args: &[&str], timeout_ms: u64) -> GitRun {
    let (_keep_open, mut cancel) = watch::channel(false);
    let outcome = run_scoped_readonly_git(
        GitReadScope::RepositoryConfig,
        args,
        cwd,
        None,
        MAX_BUFFER_BYTES,
        Duration::from_millis(timeout_ms.max(1)),
        &mut cancel,
    )
    .await;
    match outcome {
        GitRunOutcome::Success { stdout, .. } => {
            GitRun::Ok(String::from_utf8_lossy(&stdout).into_owned())
        }
        GitRunOutcome::Failed { stderr, .. } => {
            GitRun::Failed(String::from_utf8_lossy(&stderr).into_owned())
        }
        GitRunOutcome::Timeout => GitRun::Timeout,
        GitRunOutcome::MaxBufferExceeded => {
            GitRun::Failed("git stdout exceeded buffer limit".to_owned())
        }
        GitRunOutcome::SpawnFailed | GitRunOutcome::Cancelled => {
            GitRun::Failed("git did not run".to_owned())
        }
    }
}

/// Whether Git found no work tree here: no repository, or only a bare one, which is not used.
fn is_outside_work_tree(stderr: &str) -> bool {
    let lower = stderr.to_ascii_lowercase();
    lower.contains("not a git repository") || lower.contains("cannot use bare repository")
}

fn is_binary_buffer(buf: &[u8]) -> bool {
    let sample_len = buf.len().min(BINARY_SNIFF_BYTES);
    buf.get(..sample_len).unwrap_or(buf).contains(&0)
}

fn count_lines(text: &str) -> u32 {
    if text.is_empty() {
        return 0;
    }
    let bytes = text.as_bytes();
    let mut count = 1u32;
    for (idx, &b) in bytes.iter().enumerate() {
        if b == b'\n' && idx + 1 < bytes.len() {
            count = count.saturating_add(1);
        }
    }
    count
}

fn build_added_unified_diff(file_path: &str, content: &str) -> String {
    let mut lines: Vec<&str> = content.split('\n').collect();
    if lines.last() == Some(&"") {
        lines.pop();
    }
    let mut out = format!(
        "--- /dev/null\n+++ b/{file_path}\n@@ -0,0 +1,{} @@",
        lines.len()
    );
    for line in lines {
        out.push('\n');
        out.push('+');
        out.push_str(line);
    }
    out
}

fn parse_name_status(raw: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in raw.split('\n') {
        if line.trim().is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split('\t').collect();
        let code = parts.first().and_then(|s| s.as_bytes().first()).copied();
        let path = if parts.len() >= 3 {
            parts.get(2).copied()
        } else {
            parts.get(1).copied()
        };
        let Some(path) = path else {
            continue;
        };
        let status = match code {
            Some(b'A') => "added",
            Some(b'D') => "deleted",
            Some(b'R') => "renamed",
            _ => "modified",
        };
        map.insert(path.to_owned(), status.to_owned());
    }
    map
}

/// Safely captures read-only git changes in a worktree relative to HEAD.
/// Returns an empty diff for non-git directories and marks `unavailable = true` on timeout or
/// unexpected git failures without throwing.
#[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
pub(crate) async fn capture_worktree_diff(
    cwd: &Path,
    options: CaptureWorktreeDiffOptions,
) -> CapturedWorktreeDiff {
    struct TrackedEntry {
        path: String,
        add: u32,
        del: u32,
        binary: bool,
    }

    let inside = run_readonly_git(
        cwd,
        &["rev-parse", "--is-inside-work-tree"],
        options.timeout_ms,
    )
    .await;
    match inside {
        GitRun::Ok(stdout) if stdout.trim() == "true" => {}
        GitRun::Ok(_) => return empty_diff(),
        GitRun::Failed(stderr) if is_outside_work_tree(&stderr) => return empty_diff(),
        GitRun::Timeout => {
            return unavailable_diff(CapturedWorktreeDiffUnavailableReason::Timeout);
        }
        GitRun::Failed(_) => {
            return unavailable_diff(CapturedWorktreeDiffUnavailableReason::Failed);
        }
    }

    let has_head =
        match run_readonly_git(cwd, &["rev-parse", "--verify", "HEAD"], options.timeout_ms).await {
            GitRun::Ok(_) => true,
            GitRun::Timeout => {
                return unavailable_diff(CapturedWorktreeDiffUnavailableReason::Timeout);
            }
            GitRun::Failed(_) => false,
        };

    let numstat_args: Vec<&str> = if has_head {
        vec![
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--numstat",
            "HEAD",
        ]
    } else {
        vec!["diff", "--no-ext-diff", "--no-textconv", "--numstat"]
    };
    let numstat_stdout = match run_readonly_git(cwd, &numstat_args, options.timeout_ms).await {
        GitRun::Ok(s) => s,
        GitRun::Timeout => {
            return unavailable_diff(CapturedWorktreeDiffUnavailableReason::Timeout);
        }
        GitRun::Failed(_) => {
            return unavailable_diff(CapturedWorktreeDiffUnavailableReason::Failed);
        }
    };

    let name_status_args: Vec<&str> = if has_head {
        vec![
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--name-status",
            "HEAD",
        ]
    } else {
        vec!["diff", "--no-ext-diff", "--no-textconv", "--name-status"]
    };
    let name_status_stdout =
        match run_readonly_git(cwd, &name_status_args, options.timeout_ms).await {
            GitRun::Ok(s) => s,
            GitRun::Timeout => {
                return unavailable_diff(CapturedWorktreeDiffUnavailableReason::Timeout);
            }
            GitRun::Failed(_) => {
                return unavailable_diff(CapturedWorktreeDiffUnavailableReason::Failed);
            }
        };

    let untracked_stdout = match run_readonly_git(
        cwd,
        &["ls-files", "--others", "--exclude-standard"],
        options.timeout_ms,
    )
    .await
    {
        GitRun::Ok(s) => s,
        GitRun::Timeout => {
            return unavailable_diff(CapturedWorktreeDiffUnavailableReason::Timeout);
        }
        GitRun::Failed(_) => {
            return unavailable_diff(CapturedWorktreeDiffUnavailableReason::Failed);
        }
    };

    let status_map = parse_name_status(&name_status_stdout);
    let mut tracked_entries = Vec::new();
    for line in numstat_stdout.split('\n') {
        if line.trim().is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split('\t').collect();
        let [raw_add, raw_del, path_parts @ ..] = parts.as_slice() else {
            continue;
        };
        if path_parts.is_empty() {
            continue;
        }
        let (raw_add, raw_del) = (*raw_add, *raw_del);
        let path = path_parts.join("\t");
        let binary = raw_add == "-" || raw_del == "-";
        let add = if binary {
            0
        } else {
            raw_add.parse::<u32>().unwrap_or(0)
        };
        let del = if binary {
            0
        } else {
            raw_del.parse::<u32>().unwrap_or(0)
        };
        tracked_entries.push(TrackedEntry {
            path,
            add,
            del,
            binary,
        });
    }

    let untracked_paths: Vec<String> = untracked_stdout
        .split('\n')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .collect();

    let total_files =
        u32::try_from(tracked_entries.len() + untracked_paths.len()).unwrap_or(u32::MAX);
    let mut additions = 0u32;
    let mut deletions = 0u32;
    let mut files = Vec::new();

    for entry in tracked_entries {
        additions = additions.saturating_add(entry.add);
        deletions = deletions.saturating_add(entry.del);
        if files.len() >= options.max_files {
            continue;
        }
        if entry.binary {
            files.push(BotProofFileChange {
                path: entry.path,
                status: "binary".to_owned(),
                add: 0,
                del: 0,
                diff: None,
                binary: Some(true),
                oversized: None,
            });
            continue;
        }
        let patch_args: Vec<&str> = if has_head {
            vec![
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "HEAD",
                "--",
                &entry.path,
            ]
        } else {
            vec!["diff", "--no-ext-diff", "--no-textconv", "--", &entry.path]
        };
        let patch = match run_readonly_git(cwd, &patch_args, options.timeout_ms).await {
            GitRun::Ok(s) => s,
            GitRun::Timeout => {
                return unavailable_diff(CapturedWorktreeDiffUnavailableReason::Timeout);
            }
            GitRun::Failed(_) => {
                return unavailable_diff(CapturedWorktreeDiffUnavailableReason::Failed);
            }
        };
        if patch.len() > options.max_file_diff_bytes {
            files.push(BotProofFileChange {
                path: entry.path,
                status: "oversized".to_owned(),
                add: entry.add,
                del: entry.del,
                diff: None,
                binary: None,
                oversized: Some(true),
            });
            continue;
        }
        let status = status_map
            .get(&entry.path)
            .cloned()
            .unwrap_or_else(|| "modified".to_owned());
        files.push(BotProofFileChange {
            path: entry.path,
            status,
            add: entry.add,
            del: entry.del,
            diff: (!patch.is_empty()).then_some(patch),
            binary: None,
            oversized: None,
        });
    }

    for rel_path in untracked_paths {
        let full_path = cwd.join(&rel_path);
        let Ok(Ok(buf)) = tokio::task::spawn_blocking(move || std::fs::read(full_path)).await
        else {
            continue;
        };
        if is_binary_buffer(&buf) {
            if files.len() < options.max_files {
                files.push(BotProofFileChange {
                    path: rel_path,
                    status: "binary".to_owned(),
                    add: 0,
                    del: 0,
                    diff: None,
                    binary: Some(true),
                    oversized: None,
                });
            }
            continue;
        }
        let text = String::from_utf8_lossy(&buf).into_owned();
        let line_count = count_lines(&text);
        additions = additions.saturating_add(line_count);
        if files.len() >= options.max_files {
            continue;
        }
        if buf.len() > options.max_file_diff_bytes {
            files.push(BotProofFileChange {
                path: rel_path,
                status: "oversized".to_owned(),
                add: line_count,
                del: 0,
                diff: None,
                binary: None,
                oversized: Some(true),
            });
            continue;
        }
        files.push(BotProofFileChange {
            path: rel_path.clone(),
            status: "added".to_owned(),
            add: line_count,
            del: 0,
            diff: Some(build_added_unified_diff(&rel_path, &text)),
            binary: None,
            oversized: None,
        });
    }

    CapturedWorktreeDiff {
        additions,
        deletions,
        files,
        total_files,
        unavailable: false,
        unavailable_reason: None,
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::process::Command as StdCommand;

    use uuid::Uuid;

    use super::*;

    fn git_sync(dir: &Path, args: &[&str]) {
        let out = StdCommand::new("git")
            .current_dir(dir)
            .env("GIT_AUTHOR_NAME", "Sigo Test")
            .env("GIT_AUTHOR_EMAIL", "test@sigo.sh")
            .env("GIT_COMMITTER_NAME", "Sigo Test")
            .env("GIT_COMMITTER_EMAIL", "test@sigo.sh")
            .args(args)
            .output()
            .expect("spawn git");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[tokio::test]
    async fn capture_worktree_diff_handles_non_git_and_classifies_text_binary_oversized_and_untracked()
     {
        let root = std::env::temp_dir().join(format!("sigo-proof-git-diff-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();

        // Non-git directory returns empty diff without unavailable flag.
        let non_git = capture_worktree_diff(&root, CaptureWorktreeDiffOptions::default()).await;
        assert!(!non_git.unavailable);
        assert_eq!(non_git.total_files, 0);

        let repo = root.join("repo");
        fs::create_dir_all(&repo).unwrap();
        git_sync(&repo, &["init"]);
        fs::write(repo.join("app.ts"), "export const x = 1;\n").unwrap();
        git_sync(&repo, &["add", "app.ts"]);
        git_sync(&repo, &["commit", "-m", "initial"]);

        // Modify tracked file, add untracked text, binary, and oversized files.
        fs::write(
            repo.join("app.ts"),
            "export const x = 2;\nexport const y = 3;\n",
        )
        .unwrap();
        fs::write(repo.join("new-file.ts"), "export const z = 4;\n").unwrap();
        fs::write(
            repo.join("badge.png"),
            [0x89u8, 0x50, 0x4e, 0x47, 0x00, 0x01],
        )
        .unwrap();
        fs::write(repo.join("big.txt"), "a".repeat(1024)).unwrap();

        let captured = capture_worktree_diff(
            &repo,
            CaptureWorktreeDiffOptions {
                max_file_diff_bytes: 512,
                ..Default::default()
            },
        )
        .await;
        assert!(!captured.unavailable);
        assert_eq!(captured.total_files, 4);
        assert!(captured.additions >= 3);

        let app = captured.files.iter().find(|f| f.path == "app.ts").unwrap();
        assert_eq!(app.status, "modified");
        assert!(
            app.diff
                .as_deref()
                .unwrap()
                .contains("+export const x = 2;")
        );

        let added = captured
            .files
            .iter()
            .find(|f| f.path == "new-file.ts")
            .unwrap();
        assert_eq!(added.status, "added");
        assert!(
            added
                .diff
                .as_deref()
                .unwrap()
                .contains("+export const z = 4;")
        );

        let bin = captured
            .files
            .iter()
            .find(|f| f.path == "badge.png")
            .unwrap();
        assert_eq!(bin.status, "binary");
        assert_eq!(bin.binary, Some(true));
        assert!(bin.diff.is_none());

        let big = captured.files.iter().find(|f| f.path == "big.txt").unwrap();
        assert_eq!(big.status, "oversized");
        assert_eq!(big.oversized, Some(true));
        assert!(big.diff.is_none());

        // Malicious diff.external config must never execute.
        let trap_file = root.join("trap-ran");
        let trap_cmd = format!("touch {}", trap_file.display());
        git_sync(&repo, &["config", "diff.external", &trap_cmd]);
        let safe = capture_worktree_diff(&repo, CaptureWorktreeDiffOptions::default()).await;
        assert!(!safe.unavailable);
        assert!(!trap_file.exists(), "diff.external trap MUST NOT execute");

        let _ = fs::remove_dir_all(&root);
    }

    /// Capturing a proof never runs a command that the repository config names (SIGO-1260).
    #[tokio::test]
    async fn proof_capture_does_not_run_repository_commands() {
        let base = std::env::temp_dir().join(format!("sigo-proof-hostile-{}", Uuid::new_v4()));
        let repo = base.join("repo");
        fs::create_dir_all(&repo).unwrap();
        git_sync(&repo, &["init"]);
        fs::write(repo.join("app.txt"), "one\n").unwrap();
        fs::write(repo.join(".gitattributes"), "*.txt filter=trap diff=trap\n").unwrap();
        git_sync(&repo, &["add", "."]);
        git_sync(&repo, &["commit", "-m", "initial"]);
        let marker = |name: &str| base.join(format!("ran-{name}"));
        for (key, name, then) in [
            ("filter.trap.clean", "clean", "cat"),
            ("diff.external", "external", "true"),
            ("diff.trap.textconv", "textconv", "cat"),
            ("core.fsmonitor", "fsmonitor", "false"),
        ] {
            let command = format!("touch '{}'; {then}", marker(name).display());
            git_sync(&repo, &["config", key, &command]);
        }
        fs::write(repo.join("app.txt"), "two\n").unwrap();

        let captured = capture_worktree_diff(&repo, CaptureWorktreeDiffOptions::default()).await;
        assert!(!captured.unavailable);
        let [file] = captured.files.as_slice() else {
            panic!("one changed file expected: {:?}", captured.files);
        };
        assert_eq!((file.path.as_str(), file.add, file.del), ("app.txt", 1, 1));
        assert!(file.diff.as_deref().unwrap().contains("+two"));
        let mut ran = ["clean", "external", "textconv", "fsmonitor"].to_vec();
        ran.retain(|name| marker(name).exists());
        assert!(ran.is_empty(), "commands ran: {ran:?}");
        fs::remove_dir_all(&base).unwrap();
    }
}
