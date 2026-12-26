//! Per-root in-memory path index and chunked streaming path search for Files (ADR-0038, SIGO-425, SIGO-859).
//!
//! - Git repos: indexed via hardened `git --no-optional-locks ls-files -z --cached --others --exclude-standard`.
//! - Non-repo roots: bounded BFS filesystem walk with depth (24) and file (50,000) limits,
//!   skipping `.git` and never recursing into symlinked directories.
//! - Automatically invalidated via `LocalFilesWatcher::on_event` on create/delete/git_meta/overflow/`.gitignore`.
//! - Evicted immediately via `LocalFilesWatcher::on_root_released` when a root has zero watchers.
//! - Pure-Rust matching (zero extra Cargo crates): case-insensitive exact substring & multi-token matching
//!   producing UTF-16 highlight spans, tiered ranking (basename prefix > basename > directory),
//!   2,000-hit cap with exact total match count, and incremental sorted ancestor directories per chunk.

use crate::RootHandle;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_host_core::git_support::{GitRunOutcome, run_readonly_git_full};
use sigo_protocol::files::v1::{
    FilesEntryKind, FilesRootKind, FilesSearchEntry, FilesSearchMatchSpan, FilesWatchEventKind,
    SearchResponse,
};
use sigo_types::sync::MutexExt;
use tokio::sync::{Notify, watch};
use tokio_util::task::TaskTracker;

use crate::error::FilesError;
use crate::local_source::ResolvedLocalRoot;
use crate::paths::{is_inside_root, validate_relative_path};
use crate::watch::{LocalFilesWatcher, WatchNotification};

/// Maximum matching entries streamed per `Search` RPC (ADR-0038).
pub(crate) const FILES_SEARCH_MAX_RESULTS: usize = 2_000;
/// Server-side deadline for indexing and streaming search results.
pub(crate) const FILES_SEARCH_DEADLINE: Duration = Duration::from_secs(15);
/// Maximum accepted search query length in UTF-16 code units.
pub(crate) const FILES_SEARCH_MAX_QUERY_LENGTH: usize = 512;
/// Default number of matching entries batched into a single `SearchResponse` chunk.
pub(crate) const FILES_SEARCH_CHUNK_SIZE: usize = 200;
/// Maximum number of files indexed by the bounded non-repository filesystem walk.
pub(crate) const FILES_SEARCH_NON_REPO_MAX_FILES: usize = 50_000;
/// Maximum directory nesting depth traversed by the bounded non-repository walk.
pub(crate) const FILES_SEARCH_NON_REPO_MAX_DEPTH: usize = 24;
/// Maximum highlight spans attached to a single matched path.
pub(crate) const FILES_SEARCH_MAX_SPANS_PER_ENTRY: usize = 32;
/// 64 MiB stdout buffer so `git ls-files -z` scales smoothly past 100,000+ tracked paths.
const GIT_LS_FILES_MAX_BUFFER_BYTES: usize = 64 * 1024 * 1024;
/// Target byte budget per streamed search chunk (matches TS 40 KiB cap).
const DEFAULT_MAX_CHUNK_BYTES: usize = 40 * 1024;
/// Check cancellation every N scanned entries for fast cancellation without loop overhead.
const SCAN_ABORT_CHECK_STRIDE: usize = 4_096;

#[derive(Debug, Clone)]
pub(crate) struct IndexedPathEntry {
    pub path: String,
    pub lower_path: String,
    pub base_start: usize,
    pub kind: FilesEntryKind,
    pub is_ascii: bool,
}

#[derive(Debug)]
pub(crate) struct RootPathIndex {
    pub entries: Vec<IndexedPathEntry>,
    pub paths: HashSet<String>,
    pub index_truncated: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct ParsedSearchQuery {
    pub raw_lower: String,
    pub tokens: Vec<String>,
    pub is_ascii: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct MatchedCandidate {
    pub tier: u8,
    pub entry: FilesSearchEntry,
}

fn to_indexed_entry(rel_path: String, kind: FilesEntryKind) -> IndexedPathEntry {
    let is_ascii = rel_path.is_ascii();
    let lower_path = if is_ascii {
        rel_path.to_ascii_lowercase()
    } else {
        rel_path.to_lowercase()
    };
    let base_start = lower_path.rfind('/').map_or(0, |idx| idx.saturating_add(1));
    IndexedPathEntry {
        path: rel_path,
        lower_path,
        base_start,
        kind,
        is_ascii,
    }
}

pub(crate) fn parse_search_query(query: &str) -> Option<ParsedSearchQuery> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return None;
    }
    let is_ascii = trimmed.is_ascii();
    let raw_lower = if is_ascii {
        trimmed.to_ascii_lowercase()
    } else {
        trimmed.to_lowercase()
    };
    let tokens: Vec<String> = raw_lower
        .split_whitespace()
        .filter(|t| !t.is_empty())
        .map(str::to_owned)
        .collect();
    if tokens.is_empty() {
        return None;
    }
    Some(ParsedSearchQuery {
        raw_lower,
        tokens,
        is_ascii,
    })
}

/// UTF-16 length of `text`, saturating at `u32::MAX` (match offsets are reported as `u32`).
fn utf16_len(text: &str) -> u32 {
    u32::try_from(text.encode_utf16().count()).unwrap_or(u32::MAX)
}

fn byte_span_to_utf16(
    lower_path: &str,
    path_utf16_len: u32,
    is_ascii: bool,
    start_byte: usize,
    end_byte: usize,
) -> Option<(u32, u32)> {
    if is_ascii {
        let s = u32::try_from(start_byte).ok()?;
        let e = u32::try_from(end_byte).map_or(path_utf16_len, |e| e.min(path_utf16_len));
        return (s < e).then_some((s, e));
    }
    let s = utf16_len(&lower_path[..start_byte]).min(path_utf16_len);
    let e = utf16_len(&lower_path[..end_byte]).min(path_utf16_len);
    (s < e).then_some((s, e))
}

fn collect_token_spans(
    lower_path: &str,
    path_utf16_len: u32,
    is_ascii: bool,
    token: &str,
    out: &mut Vec<(u32, u32)>,
) -> Option<usize> {
    if token.is_empty() {
        return None;
    }
    let mut first: Option<usize> = None;
    let mut from = 0usize;
    while out.len() < FILES_SEARCH_MAX_SPANS_PER_ENTRY && from <= lower_path.len() {
        let Some(rel) = lower_path[from..].find(token) else {
            break;
        };
        let idx = from.saturating_add(rel);
        let end = idx.saturating_add(token.len());
        if first.is_none() {
            first = Some(idx);
        }
        if let Some(span) = byte_span_to_utf16(lower_path, path_utf16_len, is_ascii, idx, end) {
            out.push(span);
        }
        from = end;
    }
    first
}

fn merge_spans(mut raw: Vec<(u32, u32)>) -> Vec<FilesSearchMatchSpan> {
    if raw.len() <= 1 {
        return raw
            .into_iter()
            .map(|(start, end)| FilesSearchMatchSpan { start, end })
            .collect();
    }
    raw.sort_unstable();
    let mut merged: Vec<(u32, u32)> = Vec::with_capacity(raw.len());
    for (start, end) in raw {
        if let Some(prev) = merged.last_mut()
            && start <= prev.1
        {
            if end > prev.1 {
                prev.1 = end;
            }
            continue;
        }
        merged.push((start, end));
        if merged.len() >= FILES_SEARCH_MAX_SPANS_PER_ENTRY {
            break;
        }
    }
    merged
        .into_iter()
        .map(|(start, end)| FilesSearchMatchSpan { start, end })
        .collect()
}

/// Matches a single indexed path against a parsed query.
/// Prefers exact substring matches (including spaces); falls back to multi-token matching.
pub(crate) fn match_indexed_path(
    entry: &IndexedPathEntry,
    query: &ParsedSearchQuery,
) -> Option<MatchedCandidate> {
    let lower = &entry.lower_path;
    let base_start = entry.base_start;
    let both_ascii = entry.is_ascii && query.is_ascii;
    let path_utf16_len = if entry.is_ascii {
        u32::try_from(entry.path.len()).unwrap_or(u32::MAX)
    } else {
        utf16_len(&entry.path)
    };

    if lower.contains(&query.raw_lower) {
        let mut spans = Vec::new();
        collect_token_spans(
            lower,
            path_utf16_len,
            both_ascii,
            &query.raw_lower,
            &mut spans,
        );
        let tier = match lower[base_start..].find(&query.raw_lower) {
            Some(0) => 0,
            Some(_) => 1,
            None => 2,
        };
        return Some(MatchedCandidate {
            tier,
            entry: FilesSearchEntry {
                path: entry.path.clone(),
                kind: entry.kind as i32,
                matches: merge_spans(spans),
            },
        });
    }

    if query.tokens.len() <= 1 {
        return None;
    }

    let mut spans = Vec::new();
    let mut all_in_base = true;
    for token in &query.tokens {
        let first = collect_token_spans(lower, path_utf16_len, both_ascii, token, &mut spans);
        first?;
        if !lower[base_start..].contains(token.as_str()) {
            all_in_base = false;
        }
    }

    Some(MatchedCandidate {
        tier: if all_in_base { 1 } else { 2 },
        entry: FilesSearchEntry {
            path: entry.path.clone(),
            kind: entry.kind as i32,
            matches: merge_spans(spans),
        },
    })
}

/// Collects sorted newly-introduced root-relative ancestor directories for `paths`.
pub(crate) fn collect_ancestor_dirs(paths: &[String], seen: &mut HashSet<String>) -> Vec<String> {
    let mut added = Vec::new();
    for rel_path in paths {
        let mut search_from = 0usize;
        while let Some(rel_slash) = rel_path[search_from..].find('/') {
            let slash = search_from.saturating_add(rel_slash);
            if slash > 0 {
                let dir = &rel_path[..slash];
                if !seen.contains(dir) {
                    let owned = dir.to_owned();
                    seen.insert(owned.clone());
                    added.push(owned);
                }
            }
            search_from = slash.saturating_add(1);
        }
    }
    added.sort();
    added
}

fn estimate_entry_bytes(entry: &FilesSearchEntry) -> usize {
    entry
        .path
        .len()
        .saturating_mul(2)
        .saturating_add(48)
        .saturating_add(entry.matches.len().saturating_mul(14))
}

pub(crate) fn should_invalidate_from_watch(notice: &WatchNotification) -> bool {
    if notice.git_meta_changed || notice.overflow {
        return true;
    }
    for file in &notice.files {
        if file.kind == FilesWatchEventKind::Create as i32
            || file.kind == FilesWatchEventKind::Delete as i32
        {
            return true;
        }
        if file.path == ".gitignore" || file.path.ends_with("/.gitignore") {
            return true;
        }
    }
    false
}

async fn build_git_path_index(
    scans: &crate::scans::Scans,
    root_path: &Path,
    deadline: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> Result<RootPathIndex, FilesError> {
    if *cancel.borrow() {
        return Err(FilesError::cancelled());
    }
    let outcome = run_readonly_git_full(
        &[
            "--no-optional-locks",
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ],
        root_path,
        None,
        GIT_LS_FILES_MAX_BUFFER_BYTES,
        deadline,
        cancel,
    )
    .await;

    let stdout = match outcome {
        GitRunOutcome::Success { stdout, .. } => stdout,
        GitRunOutcome::Cancelled => return Err(FilesError::cancelled()),
        GitRunOutcome::Timeout => return Err(FilesError::timeout("Search index timed out.")),
        GitRunOutcome::Failed { .. }
        | GitRunOutcome::MaxBufferExceeded
        | GitRunOutcome::SpawnFailed => {
            return Err(FilesError::unavailable("Could not index repository files."));
        }
    };

    let cancel_parse = cancel.clone();
    scans
        .run(move || -> Result<RootPathIndex, FilesError> {
            let mut seen = HashSet::new();
            let mut entries = Vec::new();
            for (count, raw) in stdout.split(|&b| b == 0).enumerate() {
                if (count & (SCAN_ABORT_CHECK_STRIDE - 1)) == 0 && *cancel_parse.borrow() {
                    return Err(FilesError::cancelled());
                }
                if raw.is_empty() {
                    continue;
                }
                let item = String::from_utf8_lossy(raw);
                let Ok(checked) = validate_relative_path(&item) else {
                    continue;
                };
                if checked.is_empty() {
                    continue;
                }
                let owned = checked.to_owned();
                if seen.insert(owned.clone()) {
                    entries.push(to_indexed_entry(owned, FilesEntryKind::File));
                }
            }
            Ok(RootPathIndex {
                entries,
                paths: seen,
                index_truncated: false,
            })
        })
        .await
        .ok_or_else(|| FilesError::internal_error("Failed to parse repository path index."))?
}

async fn build_non_repo_path_index(
    scans: &crate::scans::Scans,
    root_path: &Path,
    max_files: usize,
    max_depth: usize,
    cancel: &watch::Receiver<bool>,
) -> Result<RootPathIndex, FilesError> {
    if *cancel.borrow() {
        return Err(FilesError::cancelled());
    }
    let root_owned = root_path.to_path_buf();
    let cancel_walk = cancel.clone();
    scans
        .run(move || -> Result<RootPathIndex, FilesError> {
            struct QueueItem {
                abs_dir: PathBuf,
                rel_dir: String,
                depth: usize,
            }

            let root_real = fs::canonicalize(&root_owned)
                .map_err(|_| FilesError::unavailable("Could not inspect Files root."))?;

            let mut entries = Vec::new();
            let mut index_truncated = false;
            let mut queue = VecDeque::new();
            queue.push_back(QueueItem {
                abs_dir: root_real.clone(),
                rel_dir: String::new(),
                depth: 0,
            });

            while let Some(current) = queue.pop_front() {
                if *cancel_walk.borrow() {
                    return Err(FilesError::cancelled());
                }
                let Ok(read_dir) = fs::read_dir(&current.abs_dir) else {
                    continue;
                };

                let mut child_dirs: Vec<QueueItem> = Vec::new();
                let mut child_files: Vec<IndexedPathEntry> = Vec::new();

                for entry_res in read_dir {
                    if *cancel_walk.borrow() {
                        return Err(FilesError::cancelled());
                    }
                    let Ok(entry) = entry_res else {
                        continue;
                    };
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if name == ".git" {
                        continue;
                    }
                    let rel_path = if current.rel_dir.is_empty() {
                        name.clone()
                    } else {
                        format!("{}/{name}", current.rel_dir)
                    };
                    let Ok(checked) = validate_relative_path(&rel_path) else {
                        continue;
                    };
                    if checked.is_empty() {
                        continue;
                    }
                    let Ok(ft) = entry.file_type() else {
                        continue;
                    };
                    if ft.is_symlink() {
                        // List symlinks without recursing into symlinked directories.
                        child_files.push(to_indexed_entry(
                            checked.to_owned(),
                            FilesEntryKind::Symlink,
                        ));
                    } else if ft.is_dir() {
                        if current.depth.saturating_add(1) < max_depth {
                            let abs_child = current.abs_dir.join(&name);
                            if is_inside_root(&root_real, &abs_child) {
                                child_dirs.push(QueueItem {
                                    abs_dir: abs_child,
                                    rel_dir: checked.to_owned(),
                                    depth: current.depth.saturating_add(1),
                                });
                            }
                        }
                    } else {
                        child_files
                            .push(to_indexed_entry(checked.to_owned(), FilesEntryKind::File));
                    }
                }

                child_files.sort_by(|a, b| a.path.cmp(&b.path));
                for item in child_files {
                    if entries.len() >= max_files {
                        index_truncated = true;
                        break;
                    }
                    entries.push(item);
                }
                if index_truncated {
                    break;
                }

                child_dirs.sort_by(|a, b| a.rel_dir.cmp(&b.rel_dir));
                for sub in child_dirs {
                    queue.push_back(sub);
                }
            }

            let paths = entries.iter().map(|e| e.path.clone()).collect();
            Ok(RootPathIndex {
                entries,
                paths,
                index_truncated,
            })
        })
        .await
        .ok_or_else(|| FilesError::internal_error("Failed to build non-repository path index."))?
}

type IndexBuildResultSlot = Arc<Mutex<Option<Result<Arc<RootPathIndex>, FilesError>>>>;

struct InFlightBuild {
    cancel_tx: watch::Sender<bool>,
    waiters: usize,
    notify: Arc<Notify>,
    result: IndexBuildResultSlot,
}

#[derive(Default)]
struct IndexState {
    cache: HashMap<PathBuf, Arc<RootPathIndex>>,
    in_flight: HashMap<PathBuf, Arc<Mutex<InFlightBuild>>>,
    generations: HashMap<PathBuf, u64>,
}

impl IndexState {
    fn evict_root(&mut self, root_path: &Path) {
        let generation = self.generations.entry(root_path.to_path_buf()).or_insert(0);
        *generation = generation.wrapping_add(1);
        self.cache.remove(root_path);
        if let Some(flight) = self.in_flight.remove(root_path) {
            let _ = flight.lock_unpoisoned().cancel_tx.send(true);
        }
    }
}

/// Shared daemon-side per-root path index synced with `LocalFilesWatcher`.
#[derive(Clone)]
pub struct FilesPathIndex {
    state: Arc<Mutex<IndexState>>,
    watcher: LocalFilesWatcher,
    tasks: TaskTracker,
    non_repo_max_files: usize,
    non_repo_max_depth: usize,
}

impl FilesPathIndex {
    pub fn new(watcher: LocalFilesWatcher, tasks: TaskTracker) -> Self {
        let state = Arc::new(Mutex::new(IndexState::default()));

        {
            let state_ev = Arc::clone(&state);
            watcher.on_event(Arc::new(move |notice| {
                let mut guard = state_ev.lock_unpoisoned();
                let should_evict = should_invalidate_from_watch(notice)
                    || guard.cache.get(&notice.root_path).is_some_and(|cached| {
                        // macOS FSEvents coalesces create+write into `Update`; evict whenever
                        // any touched path is absent from the cached index.
                        notice.files.iter().any(|f| !cached.paths.contains(&f.path))
                    });
                if should_evict {
                    guard.evict_root(&notice.root_path);
                }
            }));
        }
        {
            let state_rel = Arc::clone(&state);
            watcher.on_root_released(Arc::new(move |root_path| {
                state_rel.lock_unpoisoned().evict_root(root_path);
            }));
        }

        Self {
            state,
            watcher,
            tasks,
            non_repo_max_files: FILES_SEARCH_NON_REPO_MAX_FILES,
            non_repo_max_depth: FILES_SEARCH_NON_REPO_MAX_DEPTH,
        }
    }

    pub fn has_cached_index(&self, root_path: &Path) -> bool {
        self.state.lock_unpoisoned().cache.contains_key(root_path)
    }

    pub fn invalidate(&self, root_path: &Path) {
        self.state.lock_unpoisoned().evict_root(root_path);
    }

    fn should_retain_cache(&self, root_path: &Path) -> bool {
        self.watcher.listener_count(root_path) > 0
    }

    async fn obtain_index(
        &self,
        resolved: &ResolvedLocalRoot,
        deadline: Duration,
        cancel: &mut watch::Receiver<bool>,
    ) -> Result<Arc<RootPathIndex>, FilesError> {
        struct WaiterGuard {
            state: Arc<Mutex<IndexState>>,
            root_path: PathBuf,
            flight: Arc<Mutex<InFlightBuild>>,
        }

        impl Drop for WaiterGuard {
            fn drop(&mut self) {
                let should_cancel = {
                    let mut f = self.flight.lock_unpoisoned();
                    f.waiters = f.waiters.saturating_sub(1);
                    if f.waiters == 0 {
                        let _ = f.cancel_tx.send(true);
                        true
                    } else {
                        false
                    }
                };
                if should_cancel {
                    let mut guard = self.state.lock_unpoisoned();
                    if guard
                        .in_flight
                        .get(&self.root_path)
                        .is_some_and(|cur| Arc::ptr_eq(cur, &self.flight))
                    {
                        guard.in_flight.remove(&self.root_path);
                    }
                }
            }
        }

        if *cancel.borrow() {
            return Err(FilesError::cancelled());
        }
        let root_path = resolved.root_path.clone();

        let (flight, notify, result_slot) = {
            let mut guard = self.state.lock_unpoisoned();
            if self.should_retain_cache(&root_path) {
                if let Some(cached) = guard.cache.get(&root_path) {
                    return Ok(Arc::clone(cached));
                }
            } else {
                guard.cache.remove(&root_path);
            }

            if let Some(existing) = guard.in_flight.get(&root_path) {
                let mut f = existing.lock_unpoisoned();
                f.waiters = f.waiters.saturating_add(1);
                (
                    Arc::clone(existing),
                    Arc::clone(&f.notify),
                    Arc::clone(&f.result),
                )
            } else {
                let build_gen = *guard.generations.get(&root_path).unwrap_or(&0);
                let (cancel_tx, mut build_cancel_rx) = watch::channel(false);
                let notify = Arc::new(Notify::new());
                let result_slot: IndexBuildResultSlot = Arc::new(Mutex::new(None));
                let flight = Arc::new(Mutex::new(InFlightBuild {
                    cancel_tx,
                    waiters: 1,
                    notify: Arc::clone(&notify),
                    result: Arc::clone(&result_slot),
                }));
                guard
                    .in_flight
                    .insert(root_path.clone(), Arc::clone(&flight));

                let state_bg = Arc::clone(&self.state);
                let watcher_bg = self.watcher.clone();
                let flight_bg = Arc::clone(&flight);
                let notify_bg = Arc::clone(&notify);
                let result_bg = Arc::clone(&result_slot);
                let root_bg = root_path.clone();
                let kind_bg = resolved.kind;
                let max_files = self.non_repo_max_files;
                let max_depth = self.non_repo_max_depth;
                let tasks = self.tasks.clone();

                tasks.spawn(async move {
                    let scans = watcher_bg.scans();
                    let built = if kind_bg == FilesRootKind::Git {
                        build_git_path_index(scans, &root_bg, deadline, &mut build_cancel_rx).await
                    } else {
                        build_non_repo_path_index(
                            scans,
                            &root_bg,
                            max_files,
                            max_depth,
                            &build_cancel_rx,
                        )
                        .await
                    }
                    .map(Arc::new);

                    {
                        let mut guard = state_bg.lock_unpoisoned();
                        if let Ok(ref index) = built
                            && *guard.generations.get(&root_bg).unwrap_or(&0) == build_gen
                            && watcher_bg.listener_count(&root_bg) > 0
                        {
                            guard.cache.insert(root_bg.clone(), Arc::clone(index));
                        }
                        if guard
                            .in_flight
                            .get(&root_bg)
                            .is_some_and(|cur| Arc::ptr_eq(cur, &flight_bg))
                        {
                            guard.in_flight.remove(&root_bg);
                        }
                    }

                    *result_bg.lock_unpoisoned() = Some(built);
                    notify_bg.notify_waiters();
                });

                (flight, notify, result_slot)
            }
        };

        // Ensure waiter count is decremented even if this future is dropped on mux RESET.
        let _waiter_guard = WaiterGuard {
            state: Arc::clone(&self.state),
            root_path: root_path.clone(),
            flight: Arc::clone(&flight),
        };

        loop {
            let notified = notify.notified();
            if let Some(res) = result_slot.lock_unpoisoned().as_ref().cloned() {
                if *cancel.borrow() {
                    return Err(FilesError::cancelled());
                }
                return res;
            }
            tokio::select! {
                biased;
                _ = cancel.wait_for(|&c| c) => {
                    return Err(FilesError::cancelled());
                }
                () = notified => {}
            }
        }
    }

    /// Runs a path-indexed search and returns chunked `SearchResponse` frames ready to stream.
    pub async fn search(
        &self,
        root_handle: &RootHandle,
        resolved: &ResolvedLocalRoot,
        query: &str,
        limit: Option<u32>,
        deadline: Duration,
        cancel: &mut watch::Receiver<bool>,
    ) -> Result<Vec<SearchResponse>, FilesError> {
        if *cancel.borrow() {
            return Err(FilesError::cancelled());
        }
        if query.encode_utf16().count() > FILES_SEARCH_MAX_QUERY_LENGTH {
            return Err(FilesError::invalid_request(
                "Search query exceeds maximum length.",
            ));
        }

        let Some(parsed) = parse_search_query(query) else {
            return Ok(vec![SearchResponse {
                root: root_handle.as_str().to_owned(),
                seq: 0,
                entries: Vec::new(),
                ancestors: Vec::new(),
                done: true,
                total_matches: 0,
                truncated: false,
                index_truncated: false,
            }]);
        };

        let effective_limit = limit.map_or(FILES_SEARCH_MAX_RESULTS, |l| {
            (l as usize).clamp(1, FILES_SEARCH_MAX_RESULTS)
        });

        let index = self.obtain_index(resolved, deadline, cancel).await?;
        if *cancel.borrow() {
            return Err(FilesError::cancelled());
        }

        let root_handle_owned = root_handle.as_str().to_owned();
        let cancel_scan = cancel.clone();
        let scans = self.watcher.scans();
        scans
            .run(move || -> Result<Vec<SearchResponse>, FilesError> {
                let mut tier0: Vec<FilesSearchEntry> = Vec::new();
                let mut tier1: Vec<FilesSearchEntry> = Vec::new();
                let mut tier2: Vec<FilesSearchEntry> = Vec::new();
                let mut total_matches = 0u64;

                for (i, indexed) in index.entries.iter().enumerate() {
                    if (i & (SCAN_ABORT_CHECK_STRIDE - 1)) == 0 && *cancel_scan.borrow() {
                        return Err(FilesError::cancelled());
                    }
                    let Some(matched) = match_indexed_path(indexed, &parsed) else {
                        continue;
                    };
                    total_matches = total_matches.saturating_add(1);
                    match matched.tier {
                        0 => {
                            if tier0.len() < effective_limit {
                                tier0.push(matched.entry);
                            }
                        }
                        1 => {
                            if tier1.len() < effective_limit {
                                tier1.push(matched.entry);
                            }
                        }
                        _ => {
                            if tier2.len() < effective_limit {
                                tier2.push(matched.entry);
                            }
                        }
                    }
                }

                let mut selected: Vec<FilesSearchEntry> = Vec::with_capacity(
                    usize::try_from(total_matches)
                        .map_or(effective_limit, |total| effective_limit.min(total)),
                );
                for bucket in [tier0, tier1, tier2] {
                    for item in bucket {
                        if selected.len() >= effective_limit {
                            break;
                        }
                        selected.push(item);
                    }
                    if selected.len() >= effective_limit {
                        break;
                    }
                }

                let truncated = total_matches > selected.len() as u64;
                if selected.is_empty() {
                    return Ok(vec![SearchResponse {
                        root: root_handle_owned,
                        seq: 0,
                        entries: Vec::new(),
                        ancestors: Vec::new(),
                        done: true,
                        total_matches: 0,
                        truncated: false,
                        index_truncated: index.index_truncated,
                    }]);
                }

                let mut chunks = Vec::new();
                let mut seen_ancestors = HashSet::new();
                let mut seq = 0u64;
                let mut cursor = 0usize;

                while cursor < selected.len() {
                    if *cancel_scan.borrow() {
                        return Err(FilesError::cancelled());
                    }
                    let mut batch_entries = Vec::new();
                    let mut batch_paths = Vec::new();
                    let mut estimated_bytes = 256usize;

                    while batch_entries.len() < FILES_SEARCH_CHUNK_SIZE
                        && let Some(item) = selected.get(cursor)
                    {
                        let next_bytes = estimate_entry_bytes(item);
                        if !batch_entries.is_empty()
                            && estimated_bytes.saturating_add(next_bytes) > DEFAULT_MAX_CHUNK_BYTES
                        {
                            break;
                        }
                        estimated_bytes = estimated_bytes.saturating_add(next_bytes);
                        batch_paths.push(item.path.clone());
                        batch_entries.push(item.clone());
                        cursor = cursor.saturating_add(1);
                    }

                    let ancestors = collect_ancestor_dirs(&batch_paths, &mut seen_ancestors);
                    let done = cursor >= selected.len();
                    chunks.push(SearchResponse {
                        root: root_handle_owned.clone(),
                        seq,
                        entries: batch_entries,
                        ancestors,
                        done,
                        total_matches,
                        truncated,
                        index_truncated: done && index.index_truncated,
                    });
                    seq = seq.saturating_add(1);
                }

                Ok(chunks)
            })
            .await
            .ok_or_else(|| FilesError::internal_error("Failed to execute path search."))?
    }
}

#[cfg(test)]
mod tests {
    use std::process::Command;

    use uuid::Uuid;

    use super::*;

    fn git(dir: &Path, args: &[&str]) {
        let status = Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("GIT_AUTHOR_NAME", "Test")
            .env("GIT_AUTHOR_EMAIL", "test@sigo.local")
            .env("GIT_COMMITTER_NAME", "Test")
            .env("GIT_COMMITTER_EMAIL", "test@sigo.local")
            .status()
            .expect("spawn git");
        assert!(status.success(), "git {args:?} failed");
    }

    #[test]
    fn match_ranks_basename_prefix_over_basename_over_dir_and_computes_utf16_spans() {
        let q = parse_search_query("pane").unwrap();
        let e_prefix = to_indexed_entry("apps/ui/pane-frame.tsx".into(), FilesEntryKind::File);
        let e_base = to_indexed_entry("apps/ui/my-pane.tsx".into(), FilesEntryKind::File);
        let e_dir = to_indexed_entry("pane/index.ts".into(), FilesEntryKind::File);
        let e_cjk = to_indexed_entry("笔记/测试-Pane.md".into(), FilesEntryKind::File);

        let m0 = match_indexed_path(&e_prefix, &q).unwrap();
        let m1 = match_indexed_path(&e_base, &q).unwrap();
        let m2 = match_indexed_path(&e_dir, &q).unwrap();
        let mc = match_indexed_path(&e_cjk, &q).unwrap();

        assert_eq!(m0.tier, 0);
        assert_eq!(m1.tier, 1);
        assert_eq!(m2.tier, 2);
        assert_eq!(m0.entry.matches.len(), 1);
        assert_eq!(
            (m0.entry.matches[0].start, m0.entry.matches[0].end),
            (8, 12)
        );
        // Two CJK chars + slash + two CJK chars + hyphen = 6 UTF-16 code units, so "Pane" spans [6, 10].
        assert_eq!(
            (mc.entry.matches[0].start, mc.entry.matches[0].end),
            (6, 10)
        );
    }

    #[test]
    fn multi_token_search_merges_overlapping_spans() {
        let q = parse_search_query("web pane").unwrap();
        let e = to_indexed_entry("apps/web/src/pane-drop.ts".into(), FilesEntryKind::File);
        let m = match_indexed_path(&e, &q).unwrap();
        assert_eq!(m.tier, 2);
        assert_eq!(m.entry.matches.len(), 2);
        assert_eq!((m.entry.matches[0].start, m.entry.matches[0].end), (5, 8));
        assert_eq!((m.entry.matches[1].start, m.entry.matches[1].end), (13, 17));
    }

    #[tokio::test]
    async fn indexes_git_repo_and_non_repo_with_caps_and_ancestors() {
        let dir = PathBuf::from("/tmp").join(format!("sigo-search-unit-{}", Uuid::new_v4()));
        let repo = dir.join("repo");
        let plain = dir.join("plain");
        fs::create_dir_all(repo.join("packages/deep/nested/chain")).unwrap();
        fs::create_dir_all(repo.join("ignored-dir")).unwrap();
        fs::create_dir_all(plain.join("nested/sub")).unwrap();

        git(&repo, &["init", "-b", "main"]);
        fs::write(repo.join(".gitignore"), "ignored-dir/\n").unwrap();
        fs::write(
            repo.join("packages/deep/nested/chain/leaf.ts"),
            "export {};\n",
        )
        .unwrap();
        fs::write(repo.join("ignored-dir/cache.txt"), "skip\n").unwrap();
        git(
            &repo,
            &["add", ".gitignore", "packages/deep/nested/chain/leaf.ts"],
        );
        git(&repo, &["commit", "-m", "init"]);

        fs::write(plain.join("nested/sub/plain-needle.txt"), "hi\n").unwrap();

        let watcher = LocalFilesWatcher::with_backend(
            sigo_platform::fs_watch::SystemFsWatcher,
            TaskTracker::new(),
        );
        let index = FilesPathIndex::new(watcher, TaskTracker::new());
        let (_tx, mut cancel) = watch::channel(false);

        let repo_real = fs::canonicalize(&repo).unwrap();
        let resolved_repo = ResolvedLocalRoot {
            root_path: repo_real,
            name: "repo".into(),
            kind: FilesRootKind::Git,
            branch: Some("main".into()),
        };

        let chunks = index
            .search(
                &"r1".parse().unwrap(),
                &resolved_repo,
                "leaf",
                None,
                FILES_SEARCH_DEADLINE,
                &mut cancel,
            )
            .await
            .unwrap();
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].entries.len(), 1);
        assert_eq!(
            chunks[0].entries[0].path,
            "packages/deep/nested/chain/leaf.ts"
        );
        assert_eq!(
            chunks[0].ancestors,
            vec![
                "packages",
                "packages/deep",
                "packages/deep/nested",
                "packages/deep/nested/chain",
            ]
        );
        assert_eq!(chunks[0].total_matches, 1);
        assert!(!chunks[0].truncated);

        // Ignored file must never appear.
        let ignored = index
            .search(
                &"r1".parse().unwrap(),
                &resolved_repo,
                "cache.txt",
                None,
                FILES_SEARCH_DEADLINE,
                &mut cancel,
            )
            .await
            .unwrap();
        assert_eq!(ignored[0].total_matches, 0);
        assert_eq!(ignored[0].entries, Vec::<FilesSearchEntry>::new());

        // Non-repo bounded walk finds nested file.
        let plain_real = fs::canonicalize(&plain).unwrap();
        let resolved_plain = ResolvedLocalRoot {
            root_path: plain_real,
            name: "plain".into(),
            kind: FilesRootKind::Directory,
            branch: None,
        };
        let plain_chunks = index
            .search(
                &"r2".parse().unwrap(),
                &resolved_plain,
                "plain-needle",
                None,
                FILES_SEARCH_DEADLINE,
                &mut cancel,
            )
            .await
            .unwrap();
        assert_eq!(
            plain_chunks[0].entries[0].path,
            "nested/sub/plain-needle.txt"
        );
        assert_eq!(plain_chunks[0].ancestors, vec!["nested", "nested/sub"]);

        let _ = fs::remove_dir_all(&dir);
    }
}
