//! Demand-driven, shared per-root local recursive filesystem watcher (ADR-0038, SIGO-423, SIGO-858).
//!
//! - One OS subscription per watched canonical root path, reference-counted across active clients.
//! - Zero idle wakeups: stops and releases the OS watcher immediately when the last client leaves.
//! - Receives raw OS events from `sigo_platform::fs_watch` (macOS FSEvents, Linux inotify).
//! - Ignores `.git/objects`, `.git/logs`, and Git-ignored directories (`git ls-files --others --ignored --exclude-standard --directory`).
//! - Coalesces bursts over 75 ms into strictly monotonic `seq`-ordered notifications.

use crate::RootHandle;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::model::{RootKind, WatchEventKind, WatchFileChange};
use sigo_platform::fs_watch::{FsChange, FsEvent, FsWatch, FsWatcherBackend, WatchScope};
use sigo_types::sync::MutexExt;
use tokio::sync::{Notify, mpsc, oneshot, watch};
use tokio_util::task::TaskTracker;

use crate::error::FilesError;
use crate::local_source::{ResolvedLocalRoot, run_readonly_git};
use crate::paths::{to_posix_relative, validate_relative_path};

/// Server-side coalescing window for batching rapid filesystem events (ADR-0038).
pub(crate) const FILES_WATCH_COALESCE_MS: u64 = 75;
/// Maximum coalesced directory notices carried in a single watch event.
pub(crate) const FILES_WATCH_MAX_DIRS_PER_EVENT: usize = 512;
/// Maximum coalesced file changes carried in a single watch event.
pub(crate) const FILES_WATCH_MAX_FILES_PER_EVENT: usize = 2_000;
/// Maximum concurrent active root watch subscriptions per session.
pub(crate) const FILES_MAX_ACTIVE_WATCHES: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum GitPathClass {
    Head,
    Meta,
    Ignore,
}

#[derive(Debug, Clone)]
pub struct WatchNotification {
    pub root_handle: RootHandle,
    pub root_path: PathBuf,
    pub seq: u64,
    pub dirs: Vec<String>,
    pub files: Vec<WatchFileChange>,
    pub git_meta_changed: bool,
    pub changes_changed: bool,
    /// `Some(Some(b))` = branch changed to `b`, `Some(None)` = detached HEAD, `None` = unchanged.
    pub branch: Option<Option<String>>,
    pub overflow: bool,
}

/// Classifies a root-relative `.git` path into HEAD, metadata, or ignored churn.
pub(crate) fn classify_git_path(rel_path: &str) -> GitPathClass {
    if rel_path == ".git"
        || rel_path == ".git/objects"
        || rel_path.starts_with(".git/objects/")
        || rel_path == ".git/logs"
        || rel_path.starts_with(".git/logs/")
        || Path::new(rel_path)
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("lock"))
    {
        return GitPathClass::Ignore;
    }
    if rel_path == ".git/HEAD" {
        return GitPathClass::Head;
    }
    if rel_path == ".git/index"
        || rel_path == ".git/packed-refs"
        || rel_path.starts_with(".git/refs/")
        || rel_path == ".git/MERGE_HEAD"
        || rel_path == ".git/REBASE_HEAD"
        || rel_path == ".git/CHERRY_PICK_HEAD"
        || rel_path == ".git/ORIG_HEAD"
    {
        return GitPathClass::Meta;
    }
    GitPathClass::Ignore
}

/// Returns `true` if `rel_path` equals or lies inside any ignored directory prefix.
pub(crate) fn is_inside_ignored_dir(rel_path: &str, ignored_dirs: &HashSet<String>) -> bool {
    for dir in ignored_dirs {
        if rel_path == dir
            || rel_path
                .strip_prefix(dir.as_str())
                .is_some_and(|rest| rest.starts_with('/'))
        {
            return true;
        }
    }
    false
}

fn event_kind(change: FsChange) -> WatchEventKind {
    match change {
        FsChange::Create => WatchEventKind::Create,
        FsChange::Update => WatchEventKind::Update,
        FsChange::Delete => WatchEventKind::Delete,
    }
}

/// Merges two consecutive watch event kinds for the same file within a coalescing window.
pub(crate) fn merge_event_kind(
    previous: Option<WatchEventKind>,
    next: WatchEventKind,
) -> WatchEventKind {
    match (previous, next) {
        (Some(WatchEventKind::Create), WatchEventKind::Update) => WatchEventKind::Create,
        (Some(WatchEventKind::Delete), WatchEventKind::Create) => WatchEventKind::Update,
        (_, n) => n,
    }
}

/// Returns the canonical root-relative POSIX parent directory (`""` for root-level entries).
pub(crate) fn parent_relative_dir(relative_path: &str) -> &str {
    match relative_path.rfind('/') {
        Some(idx) if idx > 0 => &relative_path[..idx],
        _ => "",
    }
}

async fn resolve_ignored_directories(
    root_path: &Path,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Vec<String>, FilesError> {
    let out = run_readonly_git(
        &[
            "ls-files",
            "-z",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
        ],
        root_path,
        None,
        Duration::from_secs(5),
        cancel,
    )
    .await?;
    let Some(stdout) = out else {
        return Ok(Vec::new());
    };
    let mut dirs = Vec::new();
    for raw in stdout.split(|&b| b == 0) {
        let Some(dir) = raw.strip_suffix(b"/") else {
            continue;
        };
        let s = String::from_utf8_lossy(dir);
        if let Ok(valid) = validate_relative_path(&s)
            && !valid.is_empty()
        {
            dirs.push(valid.to_owned());
        }
    }
    Ok(dirs)
}

async fn read_current_branch(root_path: &Path) -> Option<String> {
    let (_tx, mut cancel) = watch::channel(false);
    let out = run_readonly_git(
        &["symbolic-ref", "--quiet", "--short", "HEAD"],
        root_path,
        None,
        Duration::from_secs(2),
        &mut cancel,
    )
    .await
    .ok()
    .flatten()?;
    let trimmed = String::from_utf8_lossy(&out).trim().to_owned();
    (!trimmed.is_empty()).then_some(trimmed)
}

/// Directories whose churn never reaches the coalescer. Git internals come first because macOS
/// excludes only the first few in the kernel service.
fn watch_scope(root_path: &Path, is_git: bool, ignored_dirs: &HashSet<String>) -> WatchScope {
    let git_internals: &[&str] = if is_git {
        &[".git/objects", ".git/logs"]
    } else {
        &[]
    };
    let ignored: BTreeSet<&str> = ignored_dirs.iter().map(String::as_str).collect();
    WatchScope {
        root: root_path.to_path_buf(),
        excluded: git_internals
            .iter()
            .copied()
            .chain(ignored)
            .map(|dir| root_path.join(dir))
            .collect(),
    }
}

// ============================================================================
// Reference-counted LocalFilesWatcher manager
// ============================================================================

type PassiveListener = Arc<dyn Fn(&WatchNotification) + Send + Sync>;
type ReleaseListener = Arc<dyn Fn(&Path) + Send + Sync>;

// One pending event per subscriber. A second event before delivery invalidates the tree:
// clients rescan once and still receive the latest branch update, including detached HEAD.
#[derive(Clone)]
pub(crate) struct WatchSender {
    pending: Arc<Mutex<Option<WatchNotification>>>,
    wake: watch::Sender<()>,
}

pub(crate) struct WatchReceiver {
    pending: Arc<Mutex<Option<WatchNotification>>>,
    wake: watch::Receiver<()>,
}

pub(crate) fn watch_channel() -> (WatchSender, WatchReceiver) {
    let pending = Arc::new(Mutex::new(None));
    let (tx, rx) = watch::channel(());
    (
        WatchSender {
            pending: Arc::clone(&pending),
            wake: tx,
        },
        WatchReceiver { pending, wake: rx },
    )
}

impl WatchSender {
    pub(crate) fn send(&self, mut notice: WatchNotification) {
        let mut pending = self.pending.lock_unpoisoned();
        if let Some(previous) = pending.take() {
            notice.overflow = true;
            notice.changes_changed = true;
            notice.git_meta_changed |= previous.git_meta_changed;
            notice.branch = notice.branch.or(previous.branch);
            notice.files.clear();
            notice.dirs.clear();
        }
        *pending = Some(notice);
        self.wake.send_replace(());
    }
}

impl WatchReceiver {
    pub(crate) async fn recv(&mut self) -> Option<WatchNotification> {
        loop {
            self.wake.changed().await.ok()?;
            if let Some(notice) = self.pending.lock_unpoisoned().take() {
                return Some(notice);
            }
        }
    }
}

struct ActiveRootWatch {
    listeners: HashMap<u64, WatchSender>,
    stop_tx: Option<oneshot::Sender<()>>,
}

struct WatcherInner {
    scans: crate::scans::Scans,
    backend: Box<dyn FsWatcherBackend>,
    tasks: TaskTracker,
    roots: Mutex<HashMap<PathBuf, ActiveRootWatch>>,
    passive_listeners: Mutex<HashMap<u64, PassiveListener>>,
    release_listeners: Mutex<HashMap<u64, ReleaseListener>>,
    next_id: AtomicU64,
}

/// Shared, reference-counted local worktree watcher (zero active resources when idle).
#[derive(Clone)]
pub struct LocalFilesWatcher {
    inner: Arc<WatcherInner>,
}

/// RAII subscription handle; dropping decrements ref-count and immediately releases the OS watcher at 0.
pub struct LocalWatchSubscription {
    root_path: PathBuf,
    listener_id: u64,
    rx: WatchReceiver,
    inner: Arc<WatcherInner>,
}

impl LocalWatchSubscription {
    pub async fn recv(&mut self) -> Option<WatchNotification> {
        self.rx.recv().await
    }
}

impl Drop for LocalWatchSubscription {
    fn drop(&mut self) {
        let released = {
            let mut roots = self.inner.roots.lock_unpoisoned();
            if let Some(entry) = roots.get_mut(&self.root_path) {
                entry.listeners.remove(&self.listener_id);
                if entry.listeners.is_empty() {
                    if let Some(mut removed) = roots.remove(&self.root_path)
                        && let Some(stop_tx) = removed.stop_tx.take()
                    {
                        let _ = stop_tx.send(());
                    }
                    true
                } else {
                    false
                }
            } else {
                false
            }
        };
        if released {
            let callbacks: Vec<ReleaseListener> = self
                .inner
                .release_listeners
                .lock_unpoisoned()
                .values()
                .cloned()
                .collect();
            for cb in callbacks {
                cb(&self.root_path);
            }
        }
    }
}

impl LocalFilesWatcher {
    pub(crate) fn scans(&self) -> &crate::scans::Scans {
        &self.inner.scans
    }

    pub(crate) fn with_backend(
        backend: impl FsWatcherBackend + 'static,
        tasks: TaskTracker,
    ) -> Self {
        Self {
            inner: Arc::new(WatcherInner {
                scans: crate::scans::Scans::default(),
                backend: Box::new(backend),
                tasks,
                roots: Mutex::new(HashMap::new()),
                passive_listeners: Mutex::new(HashMap::new()),
                release_listeners: Mutex::new(HashMap::new()),
                next_id: AtomicU64::new(1),
            }),
        }
    }

    pub fn active_root_count(&self) -> usize {
        self.inner.roots.lock_unpoisoned().len()
    }

    pub fn listener_count(&self, root_path: &Path) -> usize {
        self.inner
            .roots
            .lock_unpoisoned()
            .get(root_path)
            .map_or(0, |e| e.listeners.len())
    }

    /// Registers a passive observer (e.g. agent write tracker) that does NOT retain OS watchers.
    pub fn on_event(&self, cb: PassiveListener) -> u64 {
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        self.inner
            .passive_listeners
            .lock_unpoisoned()
            .insert(id, cb);
        id
    }

    /// Registers a passive callback fired when a root's last client leaves and OS watcher stops.
    pub fn on_root_released(&self, cb: ReleaseListener) -> u64 {
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        self.inner
            .release_listeners
            .lock_unpoisoned()
            .insert(id, cb);
        id
    }

    /// Subscribes to filesystem + Git metadata changes for `root`. Starts the OS watcher if first.
    pub async fn watch(
        &self,
        root_handle: RootHandle,
        resolved: &ResolvedLocalRoot,
        cancel: &mut watch::Receiver<bool>,
    ) -> Result<LocalWatchSubscription, FilesError> {
        if *cancel.borrow() {
            return Err(FilesError::cancelled());
        }
        let listener_id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = watch_channel();

        // Fast path: attach to an already active OS watcher for this canonical root.
        {
            let mut roots = self.inner.roots.lock_unpoisoned();
            if let Some(existing) = roots.get_mut(&resolved.root_path) {
                existing.listeners.insert(listener_id, tx);
                return Ok(LocalWatchSubscription {
                    root_path: resolved.root_path.clone(),
                    listener_id,
                    rx,
                    inner: Arc::clone(&self.inner),
                });
            }
        }

        // First subscriber for this root: resolve ignored directories before starting OS watcher.
        let is_git = resolved.kind == RootKind::Git;
        let ignored_vec = if is_git {
            resolve_ignored_directories(&resolved.root_path, cancel).await?
        } else {
            Vec::new()
        };
        if *cancel.borrow() {
            return Err(FilesError::cancelled());
        }
        let ignored_dirs: HashSet<String> = ignored_vec.into_iter().collect();

        // Re-check race: another task might have started the watcher while we ran `git ls-files`.
        {
            let mut roots = self.inner.roots.lock_unpoisoned();
            if let Some(existing) = roots.get_mut(&resolved.root_path) {
                existing.listeners.insert(listener_id, tx);
                return Ok(LocalWatchSubscription {
                    root_path: resolved.root_path.clone(),
                    listener_id,
                    rx,
                    inner: Arc::clone(&self.inner),
                });
            }
        }

        // The OS callback must return immediately. A single overflow permit
        // forces a rescan even if the consumer drains the queue before the wakeup.
        let (raw_tx, raw_rx) = mpsc::channel(512);
        let dropped = Arc::new(Notify::new());
        let overflow = Arc::clone(&dropped);
        let scope = watch_scope(&resolved.root_path, is_git, &ignored_dirs);
        let sink = Arc::new(move |event| {
            if let Err(mpsc::error::TrySendError::Full(_)) = raw_tx.try_send(event) {
                overflow.notify_one();
            }
        });
        let os_handle = self.inner.backend.watch(&scope, sink).map_err(|err| {
            FilesError::unavailable(format!("Could not watch files: {err}")).with_source(err)
        })?;
        let (stop_tx, stop_rx) = oneshot::channel();

        {
            let mut roots = self.inner.roots.lock_unpoisoned();
            if let Some(existing) = roots.get_mut(&resolved.root_path) {
                drop(os_handle);
                existing.listeners.insert(listener_id, tx);
                return Ok(LocalWatchSubscription {
                    root_path: resolved.root_path.clone(),
                    listener_id,
                    rx,
                    inner: Arc::clone(&self.inner),
                });
            }
            let mut listeners = HashMap::new();
            listeners.insert(listener_id, tx);
            roots.insert(
                resolved.root_path.clone(),
                ActiveRootWatch {
                    listeners,
                    stop_tx: Some(stop_tx),
                },
            );
        }

        let inner = Arc::clone(&self.inner);
        let tasks = self.inner.tasks.clone();
        let root_path = resolved.root_path.clone();
        tasks.spawn(async move {
            run_coalescer_loop(
                inner,
                root_handle,
                root_path,
                is_git,
                ignored_dirs,
                os_handle,
                raw_rx,
                dropped,
                stop_rx,
            )
            .await;
        });

        Ok(LocalWatchSubscription {
            root_path: resolved.root_path.clone(),
            listener_id,
            rx,
            inner: Arc::clone(&self.inner),
        })
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
async fn run_coalescer_loop(
    inner: Arc<WatcherInner>,
    root_handle: RootHandle,
    root_path: PathBuf,
    is_git: bool,
    ignored_dirs: HashSet<String>,
    os_handle: FsWatch,
    mut raw_rx: mpsc::Receiver<FsEvent>,
    dropped: Arc<Notify>,
    mut stop_rx: oneshot::Receiver<()>,
) {
    let _keep_alive = os_handle;
    let mut seq = 0u64;
    let mut pending_dirs: BTreeSet<String> = BTreeSet::new();
    let mut pending_files: BTreeMap<String, WatchEventKind> = BTreeMap::new();
    let mut pending_git_meta = false;
    let mut pending_head_changed = false;
    let mut pending_overflow = false;
    let mut flush_deadline: Option<tokio::time::Instant> = None;

    loop {
        let has_pending = flush_deadline.is_some();
        tokio::select! {
            biased;
            _ = &mut stop_rx => break,
            () = async {
                if let Some(deadline) = flush_deadline {
                    tokio::time::sleep_until(deadline).await;
                } else {
                    std::future::pending::<()>().await;
                }
            }, if has_pending => {
                flush_deadline = None;
                let dirs: Vec<String> = pending_dirs.iter().cloned().collect();
                let files: Vec<WatchFileChange> = pending_files
                    .iter()
                    .map(|(path, kind)| WatchFileChange {
                        path: path.clone(),
                        kind: *kind,
                    })
                    .collect();
                let git_meta_changed = pending_git_meta;
                let head_changed = pending_head_changed;
                let overflow = pending_overflow;

                pending_dirs.clear();
                pending_files.clear();
                pending_git_meta = false;
                pending_head_changed = false;
                pending_overflow = false;

                if dirs.is_empty() && files.is_empty() && !git_meta_changed && !overflow {
                    continue;
                }

                let branch = if head_changed && is_git {
                    Some(read_current_branch(&root_path).await)
                } else {
                    None
                };

                // Re-check stop after async git branch read.
                if stop_rx.try_recv().is_ok() {
                    break;
                }

                seq = seq.saturating_add(1);
                let changes_changed = !files.is_empty() || git_meta_changed || overflow;
                let notification = WatchNotification {
                    root_handle: root_handle.clone(),
                    root_path: root_path.clone(),
                    seq,
                    dirs,
                    files,
                    git_meta_changed,
                    changes_changed,
                    branch,
                    overflow,
                };
                emit_notification(&inner, &root_path, &notification);
            }
            () = dropped.notified() => {
                pending_overflow = true;
                pending_head_changed |= is_git;
                if flush_deadline.is_none() {
                    flush_deadline = Some(crate::numeric::instant_in(Duration::from_millis(FILES_WATCH_COALESCE_MS)));
                }
            }
            maybe_raw = raw_rx.recv() => {
                let Some(raw) = maybe_raw else { break };
                let dirty = ingest_raw_event(
                    &root_path,
                    &ignored_dirs,
                    &raw,
                    &mut pending_dirs,
                    &mut pending_files,
                    &mut pending_git_meta,
                    &mut pending_head_changed,
                    &mut pending_overflow,
                );
                if dirty && flush_deadline.is_none() {
                    flush_deadline =
                        Some(crate::numeric::instant_in(Duration::from_millis(FILES_WATCH_COALESCE_MS)));
                }
            }
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
fn ingest_raw_event(
    root_path: &Path,
    ignored_dirs: &HashSet<String>,
    raw: &FsEvent,
    pending_dirs: &mut BTreeSet<String>,
    pending_files: &mut BTreeMap<String, WatchEventKind>,
    pending_git_meta: &mut bool,
    pending_head_changed: &mut bool,
    pending_overflow: &mut bool,
) -> bool {
    let (path, kind) = match raw {
        FsEvent::Overflow => {
            *pending_overflow = true;
            return true;
        }
        FsEvent::Changed { path, change } => (path, event_kind(*change)),
    };
    let Some(rel_path) = to_posix_relative(root_path, path) else {
        return false;
    };
    if rel_path == ".git" || rel_path.starts_with(".git/") {
        match classify_git_path(&rel_path) {
            GitPathClass::Head => {
                *pending_git_meta = true;
                *pending_head_changed = true;
                return true;
            }
            GitPathClass::Meta => {
                *pending_git_meta = true;
                return true;
            }
            GitPathClass::Ignore => return false,
        }
    }
    if is_inside_ignored_dir(&rel_path, ignored_dirs) {
        return false;
    }

    let parent = parent_relative_dir(&rel_path).to_owned();
    if !pending_dirs.contains(&parent) {
        if pending_dirs.len() < FILES_WATCH_MAX_DIRS_PER_EVENT {
            pending_dirs.insert(parent);
        } else {
            *pending_overflow = true;
        }
    }

    if let Some(existing) = pending_files.get(&rel_path).copied() {
        pending_files.insert(rel_path, merge_event_kind(Some(existing), kind));
    } else if pending_files.len() < FILES_WATCH_MAX_FILES_PER_EVENT {
        pending_files.insert(rel_path, kind);
    } else {
        *pending_overflow = true;
    }
    true
}

fn emit_notification(inner: &WatcherInner, root_path: &Path, notification: &WatchNotification) {
    let senders: Vec<WatchSender> = {
        let roots = inner.roots.lock_unpoisoned();
        roots
            .get(root_path)
            .map(|e| e.listeners.values().cloned().collect())
            .unwrap_or_default()
    };
    for tx in senders {
        tx.send(notification.clone());
    }
    let passive: Vec<PassiveListener> = inner
        .passive_listeners
        .lock_unpoisoned()
        .values()
        .cloned()
        .collect();
    for cb in passive {
        cb(notification);
    }
}

#[cfg(test)]
mod tests {
    use sigo_platform::fs_watch::FakeFsWatcher;

    use super::*;

    #[test]
    fn classifies_git_paths_and_merges_event_kinds() {
        assert_eq!(classify_git_path(".git/HEAD"), GitPathClass::Head);
        assert_eq!(classify_git_path(".git/index"), GitPathClass::Meta);
        assert_eq!(
            classify_git_path(".git/refs/heads/main"),
            GitPathClass::Meta
        );
        assert_eq!(
            classify_git_path(".git/objects/ab/1234"),
            GitPathClass::Ignore
        );
        assert_eq!(classify_git_path(".git/logs/HEAD"), GitPathClass::Ignore);
        assert_eq!(classify_git_path(".git/index.lock"), GitPathClass::Ignore);

        assert_eq!(
            merge_event_kind(Some(WatchEventKind::Create), WatchEventKind::Update),
            WatchEventKind::Create
        );
        assert_eq!(
            merge_event_kind(Some(WatchEventKind::Delete), WatchEventKind::Create),
            WatchEventKind::Update
        );
        assert_eq!(
            merge_event_kind(Some(WatchEventKind::Create), WatchEventKind::Delete),
            WatchEventKind::Delete
        );
        assert_eq!(parent_relative_dir("README.md"), "");
        assert_eq!(parent_relative_dir("apps/web/src/index.ts"), "apps/web/src");
    }

    #[tokio::test]
    async fn dropped_kernel_events_tell_every_client_to_refresh() {
        let root = PathBuf::from("/fake-root");
        let resolved = ResolvedLocalRoot {
            root_path: root.clone(),
            name: "ut".to_owned(),
            kind: RootKind::Directory,
            branch: None,
        };
        let backend = FakeFsWatcher::default();
        let watcher = LocalFilesWatcher::with_backend(backend.clone(), TaskTracker::new());
        let (_tx, mut cancel) = watch::channel(false);
        let mut sub = watcher
            .watch("h1".parse().unwrap(), &resolved, &mut cancel)
            .await
            .unwrap();

        assert!(backend.emit(&root, FsEvent::Overflow));
        let event = tokio::time::timeout(Duration::from_secs(5), sub.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(event.overflow && event.changes_changed);
        assert_eq!(event.files, Vec::<WatchFileChange>::new());

        drop(sub);
        let released = async {
            while !backend.active_scopes().is_empty() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(5), released)
            .await
            .expect("the last client releases the OS watcher");
    }

    #[tokio::test]
    async fn lagging_watch_rescans_and_receives_later_changes() {
        let root = PathBuf::from("/fake-root");
        let resolved = ResolvedLocalRoot {
            root_path: root.clone(),
            name: "ut".to_owned(),
            kind: RootKind::Directory,
            branch: None,
        };
        let backend = FakeFsWatcher::default();
        let watcher = LocalFilesWatcher::with_backend(backend.clone(), TaskTracker::new());
        let (_tx, mut cancel) = watch::channel(false);
        let mut lagging = watcher
            .watch("h1".parse().unwrap(), &resolved, &mut cancel)
            .await
            .unwrap();
        let mut current = watcher
            .watch("h1".parse().unwrap(), &resolved, &mut cancel)
            .await
            .unwrap();

        for path in ["first", "second"] {
            assert!(backend.emit(
                &root,
                FsEvent::Changed {
                    path: root.join(path),
                    change: FsChange::Create,
                }
            ));
            let event = tokio::time::timeout(Duration::from_secs(5), current.recv())
                .await
                .unwrap()
                .unwrap();
            assert_eq!(event.files[0].path, path);
        }
        let event = lagging.recv().await.unwrap();
        assert!(event.overflow && event.changes_changed);
        assert_eq!(event.files, Vec::<WatchFileChange>::new());

        assert!(backend.emit(
            &root,
            FsEvent::Changed {
                path: root.join("third"),
                change: FsChange::Create,
            }
        ));
        let next = tokio::time::timeout(Duration::from_secs(5), lagging.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(!next.overflow);
        assert_eq!(next.files[0].path, "third");
    }

    #[test]
    fn git_internals_are_excluded_before_ignored_directories() {
        let ignored = HashSet::from(["target".to_owned(), "node_modules".to_owned()]);
        let excluded = |is_git| watch_scope(Path::new("/r"), is_git, &ignored).excluded;
        let expected = |dirs: &[&str]| -> Vec<PathBuf> {
            dirs.iter().map(|dir| Path::new("/r").join(dir)).collect()
        };
        assert_eq!(
            excluded(true),
            expected(&[".git/objects", ".git/logs", "node_modules", "target"])
        );
        assert_eq!(excluded(false), expected(&["node_modules", "target"]));
    }

    #[tokio::test]
    async fn watcher_ref_counts_and_stops_when_last_client_drops() {
        let root = PathBuf::from("/fake-root");
        let resolved = ResolvedLocalRoot {
            root_path: root.clone(),
            name: "ut".to_owned(),
            kind: RootKind::Directory,
            branch: None,
        };

        let backend = FakeFsWatcher::default();
        let watcher = LocalFilesWatcher::with_backend(backend.clone(), TaskTracker::new());
        assert_eq!(watcher.active_root_count(), 0);
        let (_tx, mut cancel) = watch::channel(false);

        let mut sub1 = watcher
            .watch("h1".parse().unwrap(), &resolved, &mut cancel)
            .await
            .unwrap();
        let mut sub2 = watcher
            .watch("h1".parse().unwrap(), &resolved, &mut cancel)
            .await
            .unwrap();
        assert_eq!(watcher.active_root_count(), 1);
        assert_eq!(watcher.listener_count(&root), 2);
        assert_eq!(backend.active_scopes().len(), 1);

        assert!(backend.emit(
            &root,
            FsEvent::Changed {
                path: root.join("hello.txt"),
                change: FsChange::Create,
            },
        ));

        let ev1 = tokio::time::timeout(Duration::from_secs(5), sub1.recv())
            .await
            .expect("sub1 event")
            .expect("sub1 open");
        let ev2 = tokio::time::timeout(Duration::from_secs(5), sub2.recv())
            .await
            .expect("sub2 event")
            .expect("sub2 open");
        assert!(ev1.files.iter().any(|f| f.path == "hello.txt"));
        assert!(ev2.files.iter().any(|f| f.path == "hello.txt"));

        drop(sub1);
        assert_eq!(watcher.listener_count(&root), 1);
        assert_eq!(watcher.active_root_count(), 1);

        drop(sub2);
        assert_eq!(watcher.listener_count(&root), 0);
        assert_eq!(watcher.active_root_count(), 0);
    }
}
