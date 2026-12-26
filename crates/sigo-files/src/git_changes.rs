//! Demand-driven, shared per-root Git working-tree changes tracker and pure porcelain v2 / numstat
//! parsers (ADR-0038, Decision 0081, SIGO-422, SIGO-858).
//!
//! - Computes `git status --porcelain=v2 -z --untracked-files=all --no-renames` and
//!   `git diff --numstat -z HEAD` ONLY while >= 1 client observes a Git root.
//! - Shares one computation and cached snapshot across all clients observing the same canonical root.
//! - Enforces single-flight per root, 300 ms trailing debounce on watcher events, and <= 1 run/sec.
//! - Preserves the last known change set with `unavailable = true` on timeout or failure.
//! - Releases watcher subscriptions, timers, and in-flight git runs immediately when the last client leaves.

use crate::RootHandle;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use sigo_host_core::git_support::{GitRunOutcome, run_readonly_git_full};
use sigo_protocol::files::v1::{
    FilesChangeEntry, FilesChangeStatus, FilesChangesSnapshot, FilesChangesSummary,
    FilesChangesUnavailableReason, FilesRootKind,
};
use sigo_types::sync::MutexExt;
use tokio::sync::{mpsc, oneshot, watch};
use tokio_util::task::TaskTracker;

use crate::local_source::ResolvedLocalRoot;
use crate::paths::{is_inside_root, validate_relative_path};
use crate::watch::LocalFilesWatcher;

/// Server-side deadline for computing working-tree status + numstat (ADR-0038).
pub(crate) const FILES_CHANGES_DEADLINE: Duration = Duration::from_secs(10);
/// Trailing debounce on filesystem watch events before recomputing status (ADR-0038).
pub(crate) const FILES_CHANGES_DEBOUNCE: Duration = Duration::from_millis(300);
/// Minimum interval between status runs for the same Files root (ADR-0038).
pub(crate) const FILES_CHANGES_MIN_INTERVAL: Duration = Duration::from_secs(1);
/// Maximum changed file entries transmitted in one working-tree snapshot.
pub(crate) const FILES_CHANGES_MAX_ENTRIES: usize = 20_000;
/// Maximum concurrent active working-tree change subscriptions per session.
pub(crate) const FILES_MAX_ACTIVE_CHANGES: usize = 16;

const GIT_MAX_BUFFER_BYTES: usize = 8 * 1024 * 1024;
const UNTRACKED_LINE_COUNT_MAX_FILES: usize = 200;
const UNTRACKED_LINE_COUNT_MAX_BYTES: u64 = 512 * 1024;
/// Git's canonical empty tree object hash, used as fallback when a repository has an unborn HEAD.
pub(crate) const GIT_EMPTY_TREE_HASH: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedStatusEntry {
    pub path: String,
    pub status: FilesChangeStatus,
    pub untracked: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ParsedNumstatEntry {
    pub added: Option<u64>,
    pub removed: Option<u64>,
    pub binary: bool,
}

pub(crate) fn is_unborn_head_stderr(stderr: &[u8]) -> bool {
    let lower = String::from_utf8_lossy(stderr).to_ascii_lowercase();
    lower.contains("ambiguous argument 'head'")
        || lower.contains("unknown revision")
        || lower.contains("bad revision 'head'")
}

fn index_of_nth_space(text: &str, count: usize) -> Option<usize> {
    let mut found = 0usize;
    for (idx, b) in text.bytes().enumerate() {
        if b == b' ' {
            found = found.saturating_add(1);
            if found == count {
                return Some(idx);
            }
        }
    }
    None
}

fn classify_ordinary_xy(xy: &str) -> FilesChangeStatus {
    let bytes = xy.as_bytes();
    let staged = bytes.first().copied().unwrap_or(b'.');
    let unstaged = bytes.get(1).copied().unwrap_or(b'.');
    if staged == b'A' && unstaged != b'D' {
        return FilesChangeStatus::Added;
    }
    if staged == b'D' || unstaged == b'D' {
        return FilesChangeStatus::Deleted;
    }
    FilesChangeStatus::Modified
}

fn classify_unmerged_xy(xy: &str) -> FilesChangeStatus {
    if xy == "AA" {
        FilesChangeStatus::Added
    } else if xy == "DD" {
        FilesChangeStatus::Deleted
    } else {
        FilesChangeStatus::Modified
    }
}

/// Parses NUL-terminated `git status --porcelain=v2 -z --untracked-files=all --no-renames` output.
pub(crate) fn parse_porcelain_v2_status(stdout: &[u8]) -> Vec<ParsedStatusEntry> {
    if stdout.is_empty() {
        return Vec::new();
    }
    let tokens: Vec<&[u8]> = stdout.split(|&b| b == 0).collect();
    let mut by_path: BTreeMap<String, ParsedStatusEntry> = BTreeMap::new();

    let mut record = |raw_path: &str, status: FilesChangeStatus, untracked: bool| {
        let Ok(checked) = validate_relative_path(raw_path) else {
            return;
        };
        if checked.is_empty() || checked == ".git" || checked.starts_with(".git/") {
            return;
        }
        if let Some(existing) = by_path.get_mut(checked) {
            if (existing.status == FilesChangeStatus::Deleted && untracked)
                || (existing.untracked && status == FilesChangeStatus::Deleted)
            {
                existing.status = FilesChangeStatus::Modified;
                existing.untracked = false;
                return;
            }
            if !untracked {
                existing.status = status;
                existing.untracked = false;
            }
            return;
        }
        by_path.insert(
            checked.to_owned(),
            ParsedStatusEntry {
                path: checked.to_owned(),
                status,
                untracked,
            },
        );
    };

    let mut i = 0usize;
    while let Some(&raw) = tokens.get(i) {
        i = i.saturating_add(1);
        if raw.is_empty() {
            continue;
        }
        let token = String::from_utf8_lossy(raw);
        if token.starts_with("1 ") {
            if let Some(path_start) = index_of_nth_space(&token, 8)
                && token.len() >= 4
            {
                record(
                    &token[path_start.saturating_add(1)..],
                    classify_ordinary_xy(&token[2..4]),
                    false,
                );
            }
        } else if token.starts_with("2 ") {
            if let Some(path_start) = index_of_nth_space(&token, 9)
                && token.len() >= 4
            {
                record(
                    &token[path_start.saturating_add(1)..],
                    classify_ordinary_xy(&token[2..4]),
                    false,
                );
            }
            // Consume paired <origPath> token.
            i = i.saturating_add(1);
        } else if token.starts_with("u ") {
            if let Some(path_start) = index_of_nth_space(&token, 10)
                && token.len() >= 4
            {
                record(
                    &token[path_start.saturating_add(1)..],
                    classify_unmerged_xy(&token[2..4]),
                    false,
                );
            }
        } else if let Some(rest) = token.strip_prefix("? ") {
            record(rest, FilesChangeStatus::Added, true);
        }
    }

    by_path.into_values().collect()
}

/// Parses NUL-terminated `git diff --numstat -z HEAD` output.
pub(crate) fn parse_diff_numstat(stdout: &[u8]) -> HashMap<String, ParsedNumstatEntry> {
    let mut result = HashMap::new();
    if stdout.is_empty() {
        return result;
    }
    let tokens: Vec<&[u8]> = stdout.split(|&b| b == 0).collect();
    let mut i = 0usize;
    while let Some(&raw) = tokens.get(i) {
        i = i.saturating_add(1);
        if raw.is_empty() {
            continue;
        }
        let token = String::from_utf8_lossy(raw);
        let Some(first_tab) = token.find('\t') else {
            continue;
        };
        // Tab positions are byte offsets inside `token`, so adding one cannot overflow.
        let removed_start = first_tab.saturating_add(1);
        let Some(second_rel) = token[removed_start..].find('\t') else {
            continue;
        };
        let second_tab = removed_start.saturating_add(second_rel);
        let added_raw = &token[..first_tab];
        let removed_raw = &token[removed_start..second_tab];
        let mut raw_path = token[second_tab.saturating_add(1)..].to_owned();

        if raw_path.is_empty() {
            // Rename entry under `-z`: followed by <oldPath>\0<newPath>\0.
            let new_path = tokens.get(i.saturating_add(1)).copied();
            i = i.saturating_add(2);
            let Some(new_bytes) = new_path else {
                continue;
            };
            if new_bytes.is_empty() {
                continue;
            }
            raw_path = String::from_utf8_lossy(new_bytes).into_owned();
        }

        let Ok(checked) = validate_relative_path(&raw_path) else {
            continue;
        };
        if checked.is_empty() {
            continue;
        }

        if added_raw == "-" || removed_raw == "-" {
            result.insert(
                checked.to_owned(),
                ParsedNumstatEntry {
                    added: None,
                    removed: None,
                    binary: true,
                },
            );
            continue;
        }

        if let (Ok(added), Ok(removed)) = (added_raw.parse::<u64>(), removed_raw.parse::<u64>()) {
            result.insert(
                checked.to_owned(),
                ParsedNumstatEntry {
                    added: Some(added),
                    removed: Some(removed),
                    binary: false,
                },
            );
        }
    }
    result
}

fn count_untracked_file_lines_sync(root_path: &Path, rel_path: &str) -> ParsedNumstatEntry {
    let candidate = root_path.join(rel_path);
    if !is_inside_root(root_path, &candidate) {
        return ParsedNumstatEntry {
            added: None,
            removed: None,
            binary: false,
        };
    }
    let Ok(meta) = fs::symlink_metadata(&candidate) else {
        return ParsedNumstatEntry {
            added: None,
            removed: None,
            binary: false,
        };
    };
    if !meta.is_file()
        || meta.file_type().is_symlink()
        || meta.len() > UNTRACKED_LINE_COUNT_MAX_BYTES
    {
        return ParsedNumstatEntry {
            added: None,
            removed: None,
            binary: false,
        };
    }
    if meta.len() == 0 {
        return ParsedNumstatEntry {
            added: Some(0),
            removed: Some(0),
            binary: false,
        };
    }
    let Ok(bytes) = fs::read(&candidate) else {
        return ParsedNumstatEntry {
            added: None,
            removed: None,
            binary: false,
        };
    };
    if bytes.contains(&0) {
        return ParsedNumstatEntry {
            added: None,
            removed: None,
            binary: true,
        };
    }
    #[expect(
        clippy::naive_bytecount,
        reason = "one linear scan of an in-memory buffer; the bytecount crate is not a dependency"
    )]
    let mut lines = bytes.iter().filter(|&&b| b == b'\n').count() as u64;
    if bytes.last() != Some(&b'\n') {
        lines = lines.saturating_add(1);
    }
    ParsedNumstatEntry {
        added: Some(lines),
        removed: Some(0),
        binary: false,
    }
}

pub(crate) enum ComputeChangesOutcome {
    Ok(FilesChangesSnapshot),
    Unavailable(FilesChangesUnavailableReason),
    Cancelled,
}

/// Computes working-tree changes relative to `HEAD` using hardened read-only Git subprocesses.
pub(crate) async fn compute_working_tree_changes(
    scans: &crate::scans::Scans,
    root_handle: &RootHandle,
    root_path: &Path,
    deadline: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> ComputeChangesOutcome {
    if *cancel.borrow() {
        return ComputeChangesOutcome::Cancelled;
    }

    let deadline_at = crate::numeric::instant_in(deadline);
    let remaining = || deadline_at.saturating_duration_since(tokio::time::Instant::now());

    let mut cancel_status = cancel.clone();
    let mut cancel_diff = cancel.clone();

    let status_args = [
        "--no-optional-locks",
        "status",
        "--porcelain=v2",
        "-z",
        "--untracked-files=all",
        "--no-renames",
    ];
    let diff_args = ["--no-optional-locks", "diff", "--numstat", "-z", "HEAD"];

    let (status_out, diff_out) = tokio::join!(
        run_readonly_git_full(
            &status_args,
            root_path,
            None,
            GIT_MAX_BUFFER_BYTES,
            remaining(),
            &mut cancel_status,
        ),
        run_readonly_git_full(
            &diff_args,
            root_path,
            None,
            GIT_MAX_BUFFER_BYTES,
            remaining(),
            &mut cancel_diff,
        ),
    );

    if *cancel.borrow() {
        return ComputeChangesOutcome::Cancelled;
    }

    let status_stdout = match status_out {
        GitRunOutcome::Success { stdout, .. } => stdout,
        GitRunOutcome::Timeout => {
            return ComputeChangesOutcome::Unavailable(FilesChangesUnavailableReason::Timeout);
        }
        GitRunOutcome::Cancelled => return ComputeChangesOutcome::Cancelled,
        GitRunOutcome::Failed { .. }
        | GitRunOutcome::MaxBufferExceeded
        | GitRunOutcome::SpawnFailed => {
            return ComputeChangesOutcome::Unavailable(FilesChangesUnavailableReason::Failed);
        }
    };

    let numstat_stdout = match diff_out {
        GitRunOutcome::Success { stdout, .. } => stdout,
        GitRunOutcome::Timeout => {
            return ComputeChangesOutcome::Unavailable(FilesChangesUnavailableReason::Timeout);
        }
        GitRunOutcome::Cancelled => return ComputeChangesOutcome::Cancelled,
        GitRunOutcome::Failed { stderr, .. } if is_unborn_head_stderr(&stderr) => {
            let empty_args = [
                "--no-optional-locks",
                "diff",
                "--numstat",
                "-z",
                GIT_EMPTY_TREE_HASH,
            ];
            match run_readonly_git_full(
                &empty_args,
                root_path,
                None,
                GIT_MAX_BUFFER_BYTES,
                remaining(),
                cancel,
            )
            .await
            {
                GitRunOutcome::Success { stdout, .. } => stdout,
                GitRunOutcome::Timeout => {
                    return ComputeChangesOutcome::Unavailable(
                        FilesChangesUnavailableReason::Timeout,
                    );
                }
                GitRunOutcome::Cancelled => return ComputeChangesOutcome::Cancelled,
                _ => Vec::new(),
            }
        }
        GitRunOutcome::Failed { .. }
        | GitRunOutcome::MaxBufferExceeded
        | GitRunOutcome::SpawnFailed => {
            return ComputeChangesOutcome::Unavailable(FilesChangesUnavailableReason::Failed);
        }
    };

    let parsed_status = parse_porcelain_v2_status(&status_stdout);
    let numstat_by_path = parse_diff_numstat(&numstat_stdout);
    let truncated = parsed_status.len() > FILES_CHANGES_MAX_ENTRIES;
    let mut bounded = parsed_status;
    bounded.truncate(FILES_CHANGES_MAX_ENTRIES);

    let root_owned = root_path.to_path_buf();
    let root_handle_owned = root_handle.as_str().to_owned();
    let cancel_blocking = cancel.clone();

    let snapshot = scans
        .run(move || -> Option<FilesChangesSnapshot> {
            let mut untracked_counted = 0usize;
            let mut entries = Vec::with_capacity(bounded.len());
            let mut total_added = 0u64;
            let mut total_removed = 0u64;

            for item in bounded {
                if *cancel_blocking.borrow() {
                    return None;
                }
                let mut stat = numstat_by_path.get(&item.path).copied();
                if stat.is_none()
                    && item.untracked
                    && untracked_counted < UNTRACKED_LINE_COUNT_MAX_FILES
                {
                    untracked_counted = untracked_counted.saturating_add(1);
                    stat = Some(count_untracked_file_lines_sync(&root_owned, &item.path));
                }

                let added = match stat {
                    Some(s) => s.added,
                    None => (!item.untracked).then_some(0),
                };
                let removed = match stat {
                    Some(s) => s.removed,
                    None => (!item.untracked).then_some(0),
                };
                let binary = stat.is_some_and(|s| s.binary);

                if let Some(a) = added {
                    total_added = total_added.saturating_add(a);
                }
                if let Some(r) = removed {
                    total_removed = total_removed.saturating_add(r);
                }

                entries.push(FilesChangeEntry {
                    path: item.path,
                    status: item.status as i32,
                    untracked: item.untracked,
                    added: added.unwrap_or(0),
                    has_added: added.is_some(),
                    removed: removed.unwrap_or(0),
                    has_removed: removed.is_some(),
                    binary,
                });
            }

            Some(FilesChangesSnapshot {
                root: root_handle_owned,
                is_git_repo: true,
                summary: Some(FilesChangesSummary {
                    file_count: entries.len() as u64,
                    added: total_added,
                    removed: total_removed,
                }),
                entries,
                truncated,
                unavailable: false,
                unavailable_reason: FilesChangesUnavailableReason::Unspecified as i32,
            })
        })
        .await
        .flatten();

    match snapshot {
        Some(snap) => ComputeChangesOutcome::Ok(snap),
        None => ComputeChangesOutcome::Cancelled,
    }
}

fn empty_non_git_snapshot(root_handle: &RootHandle) -> FilesChangesSnapshot {
    FilesChangesSnapshot {
        root: root_handle.as_str().to_owned(),
        is_git_repo: false,
        entries: Vec::new(),
        summary: Some(FilesChangesSummary {
            file_count: 0,
            added: 0,
            removed: 0,
        }),
        truncated: false,
        unavailable: false,
        unavailable_reason: FilesChangesUnavailableReason::Unspecified as i32,
    }
}

fn unavailable_fallback(
    root_handle: &RootHandle,
    previous: Option<&FilesChangesSnapshot>,
    reason: FilesChangesUnavailableReason,
) -> FilesChangesSnapshot {
    if let Some(prev) = previous {
        FilesChangesSnapshot {
            root: root_handle.as_str().to_owned(),
            is_git_repo: prev.is_git_repo,
            entries: prev.entries.clone(),
            summary: prev.summary,
            truncated: prev.truncated,
            unavailable: true,
            unavailable_reason: reason as i32,
        }
    } else {
        FilesChangesSnapshot {
            root: root_handle.as_str().to_owned(),
            is_git_repo: true,
            entries: Vec::new(),
            summary: Some(FilesChangesSummary {
                file_count: 0,
                added: 0,
                removed: 0,
            }),
            truncated: false,
            unavailable: true,
            unavailable_reason: reason as i32,
        }
    }
}

// ============================================================================
// Shared, demand-driven FilesChangesTracker
// ============================================================================

struct ActiveChangesEntry {
    listeners: HashMap<u64, mpsc::UnboundedSender<FilesChangesSnapshot>>,
    latest: Option<FilesChangesSnapshot>,
    stop_tx: Option<oneshot::Sender<()>>,
}

struct ChangesTrackerInner {
    entries: Mutex<HashMap<PathBuf, ActiveChangesEntry>>,
    next_id: AtomicU64,
    tasks: TaskTracker,
}

/// Demand-driven shared working-tree changes tracker (zero idle work when no clients subscribe).
#[derive(Clone)]
pub struct FilesChangesTracker {
    inner: Arc<ChangesTrackerInner>,
    watcher: LocalFilesWatcher,
}

/// RAII subscription; dropping releases watcher, timers, and in-flight git runs when last client leaves.
pub struct ChangesSubscription {
    root_path: PathBuf,
    listener_id: u64,
    rx: mpsc::UnboundedReceiver<FilesChangesSnapshot>,
    inner: Arc<ChangesTrackerInner>,
}

impl ChangesSubscription {
    pub async fn recv(&mut self) -> Option<FilesChangesSnapshot> {
        self.rx.recv().await
    }
}

impl Drop for ChangesSubscription {
    fn drop(&mut self) {
        let mut entries = self.inner.entries.lock_unpoisoned();
        if let Some(entry) = entries.get_mut(&self.root_path) {
            entry.listeners.remove(&self.listener_id);
            if entry.listeners.is_empty()
                && let Some(mut removed) = entries.remove(&self.root_path)
                && let Some(stop_tx) = removed.stop_tx.take()
            {
                let _ = stop_tx.send(());
            }
        }
    }
}

impl FilesChangesTracker {
    pub fn new(watcher: LocalFilesWatcher, tasks: TaskTracker) -> Self {
        Self {
            inner: Arc::new(ChangesTrackerInner {
                entries: Mutex::new(HashMap::new()),
                next_id: AtomicU64::new(1),
                tasks,
            }),
            watcher,
        }
    }

    pub fn active_root_count(&self) -> usize {
        self.inner.entries.lock_unpoisoned().len()
    }

    /// Subscribes to working-tree changes for a local root.
    pub fn observe(
        &self,
        root_handle: RootHandle,
        resolved: ResolvedLocalRoot,
    ) -> ChangesSubscription {
        let listener_id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::unbounded_channel();
        let root_path = resolved.root_path.clone();

        let should_spawn = {
            let mut entries = self.inner.entries.lock_unpoisoned();
            if let Some(existing) = entries.get_mut(&root_path) {
                if let Some(ref cached) = existing.latest {
                    let mut cloned = cached.clone();
                    root_handle.as_str().clone_into(&mut cloned.root);
                    let _ = tx.send(cloned);
                }
                existing.listeners.insert(listener_id, tx);
                None
            } else if resolved.kind != FilesRootKind::Git {
                let snap = empty_non_git_snapshot(&root_handle);
                let _ = tx.send(snap.clone());
                let mut listeners = HashMap::new();
                listeners.insert(listener_id, tx);
                entries.insert(
                    root_path.clone(),
                    ActiveChangesEntry {
                        listeners,
                        latest: Some(snap),
                        stop_tx: None,
                    },
                );
                None
            } else {
                let (stop_tx, stop_rx) = oneshot::channel();
                let mut listeners = HashMap::new();
                listeners.insert(listener_id, tx);
                entries.insert(
                    root_path.clone(),
                    ActiveChangesEntry {
                        listeners,
                        latest: None,
                        stop_tx: Some(stop_tx),
                    },
                );
                Some((root_handle, stop_rx))
            }
        };

        if let Some((handle, stop_rx)) = should_spawn {
            let inner = Arc::clone(&self.inner);
            let watcher = self.watcher.clone();
            let tasks = self.inner.tasks.clone();
            tasks.spawn(async move {
                run_changes_root_loop(inner, watcher, handle, resolved, stop_rx).await;
            });
        }

        ChangesSubscription {
            root_path,
            listener_id,
            rx,
            inner: Arc::clone(&self.inner),
        }
    }
}

async fn run_changes_root_loop(
    inner: Arc<ChangesTrackerInner>,
    watcher: LocalFilesWatcher,
    root_handle: RootHandle,
    resolved: ResolvedLocalRoot,
    mut stop_rx: oneshot::Receiver<()>,
) {
    let (cancel_tx, mut cancel_rx) = watch::channel(false);

    // Subscribe to local filesystem watcher so changes refresh automatically.
    let mut watch_sub = tokio::select! {
        biased;
        _ = &mut stop_rx => {
            let _ = cancel_tx.send(true);
            return;
        }
        res = watcher.watch(root_handle.clone(), &resolved, &mut cancel_rx) => res.ok(),
    };

    let (done_tx, mut done_rx) = mpsc::unbounded_channel::<ComputeChangesOutcome>();
    let mut in_flight = false;
    let mut rerun_after_flight = false;
    let mut debounce_deadline: Option<tokio::time::Instant> = None;
    let mut rate_limit_deadline: Option<tokio::time::Instant> = None;
    let mut last_run_started: Option<Instant> = None;
    let mut latest_snapshot: Option<FilesChangesSnapshot> = None;
    let tasks = inner.tasks.clone();

    let start_run = |in_flight: &mut bool,
                     rerun_after_flight: &mut bool,
                     last_run_started: &mut Option<Instant>| {
        *in_flight = true;
        *rerun_after_flight = false;
        *last_run_started = Some(Instant::now());
        let handle = root_handle.clone();
        let path = resolved.root_path.clone();
        let mut run_cancel = cancel_rx.clone();
        let tx = done_tx.clone();
        let scans = watcher.scans().clone();
        tasks.spawn(async move {
            let outcome = compute_working_tree_changes(
                &scans,
                &handle,
                &path,
                FILES_CHANGES_DEADLINE,
                &mut run_cancel,
            )
            .await;
            let _ = tx.send(outcome);
        });
    };

    // Immediate initial computation.
    start_run(
        &mut in_flight,
        &mut rerun_after_flight,
        &mut last_run_started,
    );

    loop {
        let next_timer = match (debounce_deadline, rate_limit_deadline) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };

        tokio::select! {
            biased;
            _ = &mut stop_rx => {
                let _ = cancel_tx.send(true);
                break;
            }
            maybe_outcome = done_rx.recv() => {
                let Some(outcome) = maybe_outcome else { break };
                in_flight = false;
                let snapshot = match outcome {
                    ComputeChangesOutcome::Ok(snap) => Some(snap),
                    ComputeChangesOutcome::Unavailable(reason) => Some(unavailable_fallback(
                        &root_handle,
                        latest_snapshot.as_ref(),
                        reason,
                    )),
                    ComputeChangesOutcome::Cancelled => None,
                };
                if let Some(snap) = snapshot {
                    latest_snapshot = Some(snap.clone());
                    broadcast_changes_snapshot(&inner, &resolved.root_path, &snap);
                }
                if rerun_after_flight {
                    rerun_after_flight = false;
                    let can_run_now = last_run_started.is_none_or(|t| t.elapsed() >= FILES_CHANGES_MIN_INTERVAL);
                    if can_run_now {
                        rate_limit_deadline = None;
                        start_run(&mut in_flight, &mut rerun_after_flight, &mut last_run_started);
                    } else if let Some(started) = last_run_started
                        && rate_limit_deadline.is_none()
                    {
                        let remaining = FILES_CHANGES_MIN_INTERVAL.saturating_sub(started.elapsed());
                        rate_limit_deadline = Some(crate::numeric::instant_in(remaining.max(Duration::from_millis(1))));
                    }
                }
            }
            () = async {
                if let Some(deadline) = next_timer {
                    tokio::time::sleep_until(deadline).await;
                } else {
                    std::future::pending::<()>().await;
                }
            }, if next_timer.is_some() => {
                let now = tokio::time::Instant::now();
                if debounce_deadline.is_some_and(|d| now >= d) {
                    debounce_deadline = None;
                }
                if rate_limit_deadline.is_some_and(|d| now >= d) {
                    rate_limit_deadline = None;
                }
                if debounce_deadline.is_none() && rate_limit_deadline.is_none() {
                    if in_flight {
                        rerun_after_flight = true;
                    } else if let Some(started) = last_run_started
                        && started.elapsed() < FILES_CHANGES_MIN_INTERVAL
                    {
                        let remaining = FILES_CHANGES_MIN_INTERVAL.saturating_sub(started.elapsed());
                        rate_limit_deadline = Some(crate::numeric::instant_in(remaining.max(Duration::from_millis(1))));
                    } else {
                        start_run(&mut in_flight, &mut rerun_after_flight, &mut last_run_started);
                    }
                }
            }
            maybe_notice = async {
                match watch_sub.as_mut() {
                    Some(sub) => sub.recv().await,
                    None => std::future::pending().await,
                }
            } => {
                match maybe_notice {
                    Some(notice) if notice.changes_changed => {
                        debounce_deadline = Some(crate::numeric::instant_in(FILES_CHANGES_DEBOUNCE));
                    }
                    Some(_) => {}
                    None => {
                        watch_sub = None;
                    }
                }
            }
        }
    }
}

fn broadcast_changes_snapshot(
    inner: &ChangesTrackerInner,
    root_path: &Path,
    snapshot: &FilesChangesSnapshot,
) {
    let senders: Vec<mpsc::UnboundedSender<FilesChangesSnapshot>> = {
        let mut entries = inner.entries.lock_unpoisoned();
        let Some(entry) = entries.get_mut(root_path) else {
            return;
        };
        entry.latest = Some(snapshot.clone());
        entry.listeners.values().cloned().collect()
    };
    for tx in senders {
        let _ = tx.send(snapshot.clone());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Empty output and records cut before their path parse to nothing instead of panicking
    /// (SIGO-1173).
    #[test]
    fn truncated_git_records_parse_to_nothing() {
        assert_eq!(
            parse_porcelain_v2_status(b""),
            Vec::<ParsedStatusEntry>::new()
        );
        assert_eq!(
            parse_porcelain_v2_status(b"\0\0"),
            Vec::<ParsedStatusEntry>::new()
        );
        for record in ["1 ", "1 .M", "2 R. N... 100644", "u UU", "? "] {
            let raw = format!("{record}\0");
            assert!(
                parse_porcelain_v2_status(raw.as_bytes()).is_empty(),
                "{record}"
            );
        }
        // A rename record whose paired original path is missing still yields the new path.
        let parsed = parse_porcelain_v2_status(b"2 R. N... 1 1 1 a b R100 new.txt");
        assert_eq!(
            parsed.iter().map(|e| e.path.as_str()).collect::<Vec<_>>(),
            ["new.txt"]
        );

        assert!(parse_diff_numstat(b"").is_empty());
        for record in ["1", "1\t2", "1\t2\t", "\t\t"] {
            let raw = format!("{record}\0");
            assert!(parse_diff_numstat(raw.as_bytes()).is_empty(), "{record:?}");
        }
    }

    #[test]
    fn parses_porcelain_v2_and_numstat_including_renames_and_binary() {
        let status_raw = concat!(
            "1 .M N... 100644 100644 100644 aaa bbb README.md\0",
            "1 A. N... 000000 100644 100644 000 ccc src/added.ts\0",
            "1 .D N... 100644 100644 000000 aaa aaa src/deleted.ts\0",
            "? src/untracked.ts\0",
            "1 D. N... 100644 000000 000000 aaa 000 replaced.txt\0",
            "? replaced.txt\0",
        );
        let parsed = parse_porcelain_v2_status(status_raw.as_bytes());
        assert_eq!(parsed.len(), 5);
        assert_eq!(parsed[0].path, "README.md");
        assert_eq!(parsed[0].status, FilesChangeStatus::Modified);
        assert!(!parsed[0].untracked);

        let replaced = parsed.iter().find(|e| e.path == "replaced.txt").unwrap();
        assert_eq!(replaced.status, FilesChangeStatus::Modified);
        assert!(!replaced.untracked);

        let untracked = parsed
            .iter()
            .find(|e| e.path == "src/untracked.ts")
            .unwrap();
        assert_eq!(untracked.status, FilesChangeStatus::Added);
        assert!(untracked.untracked);

        let numstat_raw =
            b"3\t1\tREADME.md\x00-\t-\tassets/logo.png\x004\t0\t\x00old.ts\x00new.ts\x00";
        let stats = parse_diff_numstat(numstat_raw);
        assert_eq!(
            stats.get("README.md"),
            Some(&ParsedNumstatEntry {
                added: Some(3),
                removed: Some(1),
                binary: false
            })
        );
        assert_eq!(
            stats.get("assets/logo.png"),
            Some(&ParsedNumstatEntry {
                added: None,
                removed: None,
                binary: true
            })
        );
        assert_eq!(
            stats.get("new.ts"),
            Some(&ParsedNumstatEntry {
                added: Some(4),
                removed: Some(0),
                binary: false
            })
        );
    }

    fn git(dir: &Path, args: &[&str]) {
        let out = std::process::Command::new("git")
            .args(["-c", "user.name=Sigo Test", "-c", "user.email=test@sigo.sh"])
            .args(["-c", "protocol.file.allow=always"])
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

    async fn changed_paths(repo: &Path) -> Vec<String> {
        let (_tx, mut cancel) = watch::channel(false);
        match compute_working_tree_changes(
            &crate::scans::Scans::default(),
            &"h1".parse().unwrap(),
            repo,
            Duration::from_secs(20),
            &mut cancel,
        )
        .await
        {
            ComputeChangesOutcome::Ok(snapshot) => {
                snapshot.entries.into_iter().map(|e| e.path).collect()
            }
            _ => panic!("changes must stay available"),
        }
    }

    /// Reading the changes of a delivered repository never runs a command its config names, also
    /// not inside its submodules (ADR-0009, SIGO-1260).
    #[tokio::test]
    async fn repository_config_commands_do_not_run_when_changes_are_read() {
        let base =
            std::env::temp_dir().join(format!("sigo-files-hostile-{}", uuid::Uuid::new_v4()));
        let library = base.join("library");
        let repo = base.join("repo");
        fs::create_dir_all(&library).unwrap();
        fs::create_dir_all(&repo).unwrap();
        git(&library, &["init", "-q"]);
        fs::write(library.join("lib.txt"), "one\n").unwrap();
        git(&library, &["add", "."]);
        git(&library, &["commit", "-q", "-m", "init"]);

        git(&repo, &["init", "-q"]);
        fs::write(repo.join("app.txt"), "one\n").unwrap();
        fs::write(repo.join(".gitattributes"), "*.txt filter=trap diff=trap\n").unwrap();
        git(
            &repo,
            &["submodule", "add", "-q", library.to_str().unwrap(), "lib"],
        );
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "init"]);

        let marker = |name: &str| base.join(format!("ran-{name}"));
        let trap = |name: &str, then: &str| format!("touch '{}'; {then}", marker(name).display());
        for (key, name, then) in [
            ("core.fsmonitor", "fsmonitor", "false"),
            ("filter.trap.clean", "clean", "cat"),
            ("diff.external", "external", "true"),
            ("diff.trap.textconv", "textconv", "cat"),
        ] {
            git(&repo, &["config", key, &trap(name, then)]);
        }
        git(&repo, &["config", "diff.submodule", "diff"]);
        let submodule = repo.join("lib");
        git(
            &submodule,
            &["config", "core.fsmonitor", &trap("submodule", "false")],
        );
        fs::write(repo.join("app.txt"), "two\n").unwrap();
        fs::write(submodule.join("lib.txt"), "two\n").unwrap();

        let changed = changed_paths(&repo).await;
        let mut ran = ["fsmonitor", "clean", "external", "textconv", "submodule"].to_vec();
        ran.retain(|name| marker(name).exists());
        assert!(ran.is_empty(), "commands ran: {ran:?}");
        assert_eq!(changed, ["app.txt"]);
        fs::remove_dir_all(&base).unwrap();
    }
}
