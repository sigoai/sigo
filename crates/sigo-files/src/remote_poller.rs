//! Single-flight 2 s poller for remote `hc machine` Files roots (ADR-0038, SIGO-427, SIGO-859).
//!
//! - Polls working-tree Git changes, branch, and open watched files every 2 s.
//! - Runs ONLY while >= 1 client watches the root AND >= 1 watching client reports `visible = true`.
//! - Zero idle wakeups: when all watching clients are hidden, cancels any in-flight poll immediately
//!   and clears all timers; when the last subscriber leaves, exits the per-root task completely.
//! - Remote machine disconnects degrade only that machine's roots (preserving last known entries
//!   with `unavailable = true`), never affecting local or sibling remote roots.

use crate::{FilesSession, RootHandle};
use sigo_types::id::CoreId;
use sigo_types::patch::Patch;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fmt::Write as _;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::model::{
    ChangeEntry, ChangeStatus, ChangesSnapshot, ChangesSummary, ChangesUnavailableReason, RootKind,
    WatchEventKind, WatchFileChange,
};
use herdr_client::types::MachineState;
use sha2::{Digest, Sha256};
use sigo_types::sync::MutexExt;
use tokio::sync::{oneshot, watch};
use tokio_util::task::TaskTracker;

use crate::ManagedFilesRoot;
use crate::classification::FILES_TEXT_MAX_LINES;
use crate::config::{CoreSessionRef, TerminalRootPort};
use crate::remote_machine::{
    ConnectedRemoteMachine, CoreFileReadFailure, DEFAULT_REMOTE_EXEC_TIMEOUT_SECS, RemotePlatform,
    compute_remote_working_tree_changes, exec_hardened_remote_git, exec_on_machine,
    join_remote_path, read_core_file_on_machine,
};
use crate::watch::{
    FILES_WATCH_MAX_DIRS_PER_EVENT, FILES_WATCH_MAX_FILES_PER_EVENT, WatchNotification,
    WatchReceiver, WatchSender, parent_relative_dir, watch_channel,
};

/// Fixed 2 s polling interval for remote `hc machine` roots while watched and visible (ADR-0038).
pub(crate) const FILES_REMOTE_POLL_INTERVAL: Duration = Duration::from_secs(2);

static NEXT_SUB_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
struct SharedSessionState {
    visibility: HashMap<FilesSession, bool>,
    open_files: HashMap<(FilesSession, RootHandle), Vec<String>>,
}

impl SharedSessionState {
    fn is_visible(&self, session_id: &FilesSession) -> bool {
        self.visibility.get(session_id).copied().unwrap_or(true)
    }

    fn collect_visible_open_files(
        &self,
        root_handle: &RootHandle,
        watching_sessions: &HashSet<FilesSession>,
    ) -> Vec<String> {
        let mut unique = BTreeSet::new();
        for sid in watching_sessions {
            if !self.is_visible(sid) {
                continue;
            }
            if let Some(paths) = self.open_files.get(&(sid.clone(), root_handle.clone())) {
                for p in paths {
                    unique.insert(p.clone());
                }
            }
        }
        unique.into_iter().collect()
    }
}

// Synchronous subscription and Drop update the live set under one lock. Only the
// reconciliation wakeup coalesces, so a burst of add/remove calls cannot lose a release.
struct RemoteRoot {
    watches: HashMap<u64, (FilesSession, WatchSender)>,
    changes: HashMap<u64, FilesSession>,
    latest: watch::Sender<Option<ChangesSnapshot>>,
    wake: watch::Sender<()>,
}

impl RemoteRoot {
    fn sessions(&self) -> HashSet<FilesSession> {
        self.watches
            .values()
            .map(|(session, _)| session)
            .chain(self.changes.values())
            .cloned()
            .collect()
    }
}

type Roots = Arc<Mutex<HashMap<String, RemoteRoot>>>;

struct Subscription {
    key: String,
    id: u64,
    roots: Roots,
}

impl Drop for Subscription {
    fn drop(&mut self) {
        let mut roots = self.roots.lock_unpoisoned();
        if let Some(root) = roots.get_mut(&self.key) {
            root.watches.remove(&self.id);
            root.changes.remove(&self.id);
            root.wake.send_replace(());
        }
    }
}

pub struct RemoteWatchSubscription {
    _subscription: Subscription,
    rx: WatchReceiver,
}

impl RemoteWatchSubscription {
    pub async fn recv(&mut self) -> Option<WatchNotification> {
        self.rx.recv().await
    }
}

pub struct RemoteChangesSubscription {
    _subscription: Subscription,
    rx: watch::Receiver<Option<ChangesSnapshot>>,
}

impl RemoteChangesSubscription {
    pub async fn recv(&mut self) -> Option<ChangesSnapshot> {
        self.rx.changed().await.ok()?;
        self.rx.borrow_and_update().clone()
    }
}

#[derive(Clone)]
pub struct RemoteFilesPoller {
    sessions: Arc<Mutex<SharedSessionState>>,
    roots: Roots,
    terminal_root: Arc<dyn TerminalRootPort>,
    tasks: TaskTracker,
    poll_interval: Duration,
}

impl RemoteFilesPoller {
    pub fn new(
        poll_interval: Duration,
        terminal_root: Arc<dyn TerminalRootPort>,
        tasks: TaskTracker,
    ) -> Self {
        Self {
            sessions: Arc::new(Mutex::new(SharedSessionState::default())),
            roots: Arc::new(Mutex::new(HashMap::new())),
            terminal_root,
            tasks,
            poll_interval,
        }
    }

    pub fn active_root_count(&self) -> usize {
        self.roots.lock_unpoisoned().len()
    }

    pub fn set_visibility(&self, session_id: &FilesSession, visible: bool) {
        let changed = {
            let mut s = self.sessions.lock_unpoisoned();
            let prev = s.visibility.insert(session_id.to_owned(), visible);
            prev != Some(visible)
        };
        if changed {
            self.reconcile_all();
        }
    }

    pub fn is_session_visible(&self, session_id: &FilesSession) -> bool {
        self.sessions.lock_unpoisoned().is_visible(session_id)
    }

    pub fn set_open_files(
        &self,
        session_id: &FilesSession,
        root_handle: &RootHandle,
        paths: Vec<String>,
    ) {
        let mut s = self.sessions.lock_unpoisoned();
        if paths.is_empty() {
            s.open_files
                .remove(&(session_id.to_owned(), root_handle.clone()));
        } else {
            s.open_files
                .insert((session_id.to_owned(), root_handle.clone()), paths);
        }
    }

    pub fn detach_session(&self, session_id: &FilesSession) {
        {
            let mut s = self.sessions.lock_unpoisoned();
            s.visibility.remove(session_id);
            s.open_files.retain(|(sid, _), _| sid != session_id);
        }
        self.reconcile_all();
    }

    fn reconcile_all(&self) {
        for root in self.roots.lock_unpoisoned().values() {
            root.wake.send_replace(());
        }
    }

    fn subscribe<T>(
        &self,
        managed: &ManagedFilesRoot,
        register: impl FnOnce(&mut RemoteRoot, u64) -> T,
    ) -> (Subscription, T) {
        let key = format!(
            "remote:{}:{}",
            managed.machine_id.as_ref().map_or("", CoreId::as_str),
            managed.resolved.root_path.display()
        );
        let mut roots = self.roots.lock_unpoisoned();
        let root = roots.entry(key.clone()).or_insert_with(|| {
            let (wake, rx) = watch::channel(());
            self.tasks.spawn(run_remote_root_coordinator(
                key.clone(),
                managed.clone(),
                Arc::clone(&self.terminal_root),
                Arc::clone(&self.sessions),
                Arc::clone(&self.roots),
                self.tasks.clone(),
                self.poll_interval,
                rx,
            ));
            RemoteRoot {
                watches: HashMap::new(),
                changes: HashMap::new(),
                latest: watch::channel(None).0,
                wake,
            }
        });
        let id = NEXT_SUB_ID.fetch_add(1, Ordering::Relaxed);
        let receiver = register(root, id);
        root.wake.send_replace(());
        (
            Subscription {
                key,
                id,
                roots: Arc::clone(&self.roots),
            },
            receiver,
        )
    }

    pub fn watch(
        &self,
        session_id: FilesSession,
        managed: &ManagedFilesRoot,
    ) -> RemoteWatchSubscription {
        let (subscription, rx) = self.subscribe(managed, |root, id| {
            let (tx, rx) = watch_channel();
            root.watches.insert(id, (session_id, tx));
            rx
        });
        RemoteWatchSubscription {
            _subscription: subscription,
            rx,
        }
    }

    pub fn observe_changes(
        &self,
        session_id: FilesSession,
        managed: &ManagedFilesRoot,
    ) -> RemoteChangesSubscription {
        let (subscription, rx) = self.subscribe(managed, |root, id| {
            root.changes.insert(id, session_id);
            // The latest complete snapshot replaces any older unread result.
            let mut rx = root.latest.subscribe();
            if rx.borrow().is_some() {
                rx.mark_changed();
            }
            rx
        });
        RemoteChangesSubscription {
            _subscription: subscription,
            rx,
        }
    }
}

struct CycleOutcome {
    snapshot: Option<ChangesSnapshot>,
    next_entries_by_path: Option<HashMap<String, ChangeEntry>>,
    next_branch: Patch<Option<String>>,
    open_fingerprints: HashMap<String, String>,
    notification: Option<WatchNotification>,
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn build_unavailable_snapshot(
    root_handle: &RootHandle,
    previous: Option<&ChangesSnapshot>,
    reason: ChangesUnavailableReason,
) -> ChangesSnapshot {
    if let Some(prev) = previous {
        return ChangesSnapshot {
            root: root_handle.clone(),
            is_git_repo: prev.is_git_repo,
            entries: prev.entries.clone(),
            summary: prev.summary,
            truncated: prev.truncated,
            unavailable_reason: Some(reason),
        };
    }
    ChangesSnapshot {
        root: root_handle.clone(),
        is_git_repo: true,
        entries: Vec::new(),
        summary: ChangesSummary {
            file_count: 0,
            added: 0,
            removed: 0,
        },
        truncated: false,
        unavailable_reason: Some(reason),
    }
}

async fn resolve_connected_machine(
    terminal_root: &Arc<dyn TerminalRootPort>,
    machine_id: &CoreId,
) -> Option<ConnectedRemoteMachine> {
    let cores: Vec<CoreSessionRef> = terminal_root.list_core_sessions().await;
    for entry in cores {
        let session = entry.session;
        if let Ok(machines) = session.machine_list().await
            && let Some(m) = machines
                .machines
                .into_iter()
                .find(|m| m.id == machine_id.as_str() && !m.name.is_empty())
        {
            if m.state == MachineState::Connected {
                return Some(ConnectedRemoteMachine {
                    session,
                    machine_name: m.name,
                });
            }
            return None;
        }
    }
    None
}

async fn fingerprint_remote_file(
    machine: &ConnectedRemoteMachine,
    root_path: &str,
    platform: RemotePlatform,
    rel_path: &str,
    cancel: &mut watch::Receiver<bool>,
) -> Option<String> {
    let abs_path = join_remote_path(root_path, rel_path);
    match read_core_file_on_machine(
        machine,
        &abs_path,
        Some(1),
        Some(FILES_TEXT_MAX_LINES),
        Duration::from_secs(5),
        cancel,
    )
    .await
    {
        Ok(text_res) => Some(format!(
            "text:{}:{}",
            text_res.lines,
            sha256_hex(text_res.text.as_bytes())
        )),
        Err(CoreFileReadFailure::Error(err))
            if err.code() == sigo_types::error::codes::NOT_FOUND =>
        {
            Some("missing".to_owned())
        }
        Err(CoreFileReadFailure::NotText) => {
            if platform == RemotePlatform::Windows {
                return Some("binary:windows".to_owned());
            }
            let argv = vec!["cat".to_owned(), abs_path];
            let res = exec_on_machine(machine, &argv, Some(root_path), false, None, 5, cancel)
                .await
                .ok()?;
            if res.timed_out {
                return None;
            }
            if res.code != Some(0) {
                let stderr = String::from_utf8_lossy(&res.stderr).to_ascii_lowercase();
                if stderr.contains("no such file")
                    || stderr.contains("not found")
                    || stderr.contains("enoent")
                {
                    return Some("missing".to_owned());
                }
                return None;
            }
            let len_tag = if res.truncated {
                "trunc".to_owned()
            } else {
                res.stdout.len().to_string()
            };
            Some(format!("bin:{len_tag}:{}", sha256_hex(&res.stdout)))
        }
        Err(_) => None,
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
async fn execute_poll_cycle(
    managed: ManagedFilesRoot,
    terminal_root: Arc<dyn TerminalRootPort>,
    open_paths: Vec<String>,
    prev_snapshot: Option<ChangesSnapshot>,
    prev_entries_by_path: HashMap<String, ChangeEntry>,
    prev_branch: Option<String>,
    mut prev_fingerprints: HashMap<String, String>,
    has_baseline: bool,
    next_seq: u64,
    mut cancel: watch::Receiver<bool>,
) -> Option<CycleOutcome> {
    if *cancel.borrow() {
        return None;
    }
    let root_handle = managed.handle.clone();
    let root_path_str = managed.resolved.root_path.to_string_lossy().into_owned();
    let machine_id = managed.machine_id.as_ref()?;

    let machine = tokio::select! {
        biased;
        _ = cancel.wait_for(|&c| c) => return None,
        m = resolve_connected_machine(&terminal_root, machine_id) => m,
    };
    if *cancel.borrow() {
        return None;
    }

    let Some(machine) = machine else {
        let degraded = build_unavailable_snapshot(
            &root_handle,
            prev_snapshot.as_ref(),
            ChangesUnavailableReason::Failed,
        );
        return Some(CycleOutcome {
            snapshot: Some(degraded),
            next_entries_by_path: None,
            next_branch: Patch::Keep,
            open_fingerprints: prev_fingerprints,
            notification: None,
        });
    };

    let mut file_changes: BTreeMap<String, WatchEventKind> = BTreeMap::new();
    let mut git_meta_changed = false;
    let mut changes_changed = false;
    let mut branch_update: Option<Option<String>> = None;
    let mut next_branch: Patch<Option<String>> = Patch::Keep;
    let mut out_snapshot: Option<ChangesSnapshot> = None;
    let mut next_entries_by_path: Option<HashMap<String, ChangeEntry>> = None;

    if managed.resolved.kind == RootKind::Git && managed.scoped_file_path.is_none() {
        let mut c1 = cancel.clone();
        let mut c2 = cancel.clone();
        let (changes_res, branch_res) = tokio::join!(
            compute_remote_working_tree_changes(
                &machine,
                &root_handle,
                &root_path_str,
                DEFAULT_REMOTE_EXEC_TIMEOUT_SECS,
                &mut c1,
            ),
            exec_hardened_remote_git(
                &machine,
                &["symbolic-ref", "--quiet", "--short", "HEAD"],
                &root_path_str,
                None,
                4,
                &mut c2,
            ),
        );
        if *cancel.borrow() {
            return None;
        }

        if let Ok(br) = branch_res
            && br.code == Some(0)
        {
            let raw = String::from_utf8_lossy(&br.stdout).trim().to_owned();
            let parsed = (!raw.is_empty()).then_some(raw);
            if has_baseline && parsed != prev_branch {
                git_meta_changed = true;
                branch_update = Some(parsed.clone());
            }
            next_branch = Patch::Set(parsed);
        }

        match changes_res {
            Ok(snapshot) => {
                if prev_snapshot.as_ref() != Some(&snapshot) && has_baseline {
                    changes_changed = true;
                }
                let mut next_map: HashMap<String, ChangeEntry> =
                    HashMap::with_capacity(snapshot.entries.len());
                for item in &snapshot.entries {
                    next_map.insert(item.path.clone(), item.clone());
                }
                if has_baseline {
                    for (path, next_item) in &next_map {
                        match prev_entries_by_path.get(path) {
                            None => {
                                let kind = if next_item.status == ChangeStatus::Deleted {
                                    WatchEventKind::Delete
                                } else if next_item.status == ChangeStatus::Added {
                                    WatchEventKind::Create
                                } else {
                                    WatchEventKind::Update
                                };
                                file_changes.insert(path.clone(), kind);
                            }
                            Some(prev_item) if prev_item != next_item => {
                                let kind = if next_item.status == ChangeStatus::Deleted {
                                    WatchEventKind::Delete
                                } else {
                                    WatchEventKind::Update
                                };
                                file_changes.insert(path.clone(), kind);
                            }
                            Some(_) => {}
                        }
                    }
                    for path in prev_entries_by_path.keys() {
                        if !next_map.contains_key(path) {
                            file_changes.insert(path.clone(), WatchEventKind::Update);
                        }
                    }
                }
                out_snapshot = Some(snapshot);
                next_entries_by_path = Some(next_map);
            }
            Err(reason) => {
                if !*cancel.borrow() {
                    out_snapshot = Some(build_unavailable_snapshot(
                        &root_handle,
                        prev_snapshot.as_ref(),
                        reason,
                    ));
                }
            }
        }
    }

    // Re-read open watched files to catch edits/deletions even on already-modified files.
    let open_set: HashSet<&str> = open_paths.iter().map(String::as_str).collect();
    prev_fingerprints.retain(|k, _| open_set.contains(k.as_str()));

    let platform = managed.remote_platform.unwrap_or(RemotePlatform::Posix);
    for rel_path in open_paths {
        if *cancel.borrow() {
            return None;
        }
        let Some(fp) =
            fingerprint_remote_file(&machine, &root_path_str, platform, &rel_path, &mut cancel)
                .await
        else {
            continue;
        };
        if *cancel.borrow() {
            return None;
        }
        let prev_fp = prev_fingerprints.insert(rel_path.clone(), fp.clone());
        if let Some(prev) = prev_fp
            && prev != fp
        {
            file_changes.insert(
                rel_path,
                if fp == "missing" {
                    WatchEventKind::Delete
                } else {
                    WatchEventKind::Update
                },
            );
            changes_changed = true;
        }
    }

    let notification = if !file_changes.is_empty() || git_meta_changed || changes_changed {
        let total_files = file_changes.len();
        let files: Vec<WatchFileChange> = file_changes
            .into_iter()
            .take(FILES_WATCH_MAX_FILES_PER_EVENT)
            .map(|(path, kind)| WatchFileChange { path, kind })
            .collect();
        let mut dir_set: BTreeSet<String> = BTreeSet::new();
        for f in &files {
            dir_set.insert(parent_relative_dir(&f.path).to_owned());
        }
        let overflow = total_files > FILES_WATCH_MAX_FILES_PER_EVENT
            || dir_set.len() > FILES_WATCH_MAX_DIRS_PER_EVENT;
        let dirs: Vec<String> = dir_set
            .into_iter()
            .take(FILES_WATCH_MAX_DIRS_PER_EVENT)
            .collect();
        let any_changes = changes_changed || !files.is_empty() || git_meta_changed;
        Some(WatchNotification {
            root_handle,
            root_path: PathBuf::from(&root_path_str),
            seq: next_seq,
            dirs,
            files,
            git_meta_changed,
            changes_changed: any_changes,
            branch: branch_update,
            overflow,
        })
    } else {
        None
    };

    Some(CycleOutcome {
        snapshot: out_snapshot,
        next_entries_by_path,
        next_branch,
        open_fingerprints: prev_fingerprints,
        notification,
    })
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
async fn run_remote_root_coordinator(
    key: String,
    managed: ManagedFilesRoot,
    terminal_root: Arc<dyn TerminalRootPort>,
    sessions: Arc<Mutex<SharedSessionState>>,
    roots: Roots,
    tasks: TaskTracker,
    poll_interval: Duration,
    mut wake: watch::Receiver<()>,
) {
    let mut last_snapshot: Option<ChangesSnapshot> = None;
    let mut last_entries_by_path: HashMap<String, ChangeEntry> = HashMap::new();
    let mut last_branch: Option<String> = managed.resolved.branch.clone();
    let mut open_fingerprints: HashMap<String, String> = HashMap::new();
    let mut has_baseline = false;
    let mut seq = 0u64;
    let mut next_tick = None;
    let mut in_flight: Option<oneshot::Receiver<Option<CycleOutcome>>> = None;

    loop {
        let watching = {
            let mut roots = roots.lock_unpoisoned();
            let Some(root) = roots.get(&key) else { return };
            let watching = root.sessions();
            if watching.is_empty() {
                roots.remove(&key);
                return;
            }
            watching
        };
        let open_paths = {
            let sessions = sessions.lock_unpoisoned();
            watching
                .iter()
                .any(|sid| sessions.is_visible(sid))
                .then(|| sessions.collect_visible_open_files(&managed.handle, &watching))
        };
        if let Some(open_paths) = open_paths {
            if in_flight.is_none() && next_tick.is_none() {
                // Only the current cycle owns a reply slot. Dropping its receiver on
                // hide or release cancels the worker and discards any stale completion.
                let (mut tx, rx) = oneshot::channel();
                let (cancel, cancel_rx) = watch::channel(false);
                let cycle = execute_poll_cycle(
                    managed.clone(),
                    Arc::clone(&terminal_root),
                    open_paths,
                    last_snapshot.clone(),
                    last_entries_by_path.clone(),
                    last_branch.clone(),
                    open_fingerprints.clone(),
                    has_baseline,
                    seq.saturating_add(1),
                    cancel_rx,
                );
                tasks.spawn(async move {
                    tokio::select! {
                        biased;
                        () = tx.closed() => { cancel.send_replace(true); }
                        result = cycle => { let _ = tx.send(result); }
                    }
                });
                in_flight = Some(rx);
            }
        } else {
            in_flight = None;
            next_tick = None;
        }

        tokio::select! {
            biased;
            result = wake.changed() => {
                if result.is_err() { return; }
            }
            result = async {
                match in_flight.as_mut() {
                    Some(rx) => rx.await,
                    None => std::future::pending().await,
                }
            } => {
                in_flight = None;
                next_tick = Some(crate::numeric::instant_in(poll_interval));
                let Ok(Some(out)) = result else { continue };
                if let Patch::Set(branch) = out.next_branch {
                    last_branch = branch;
                }
                if let Some(entries) = out.next_entries_by_path {
                    last_entries_by_path = entries;
                }
                open_fingerprints = out.open_fingerprints;
                has_baseline = true;
                let roots = roots.lock_unpoisoned();
                let Some(root) = roots.get(&key) else { return };
                if let Some(snapshot) = out.snapshot
                    && last_snapshot.as_ref() != Some(&snapshot)
                {
                    last_snapshot = Some(snapshot.clone());
                    root.latest.send_replace(Some(snapshot));
                }
                if let Some(notice) = out.notification {
                    seq = notice.seq;
                    for (_, tx) in root.watches.values() {
                        tx.send(notice.clone());
                    }
                }
            }
            () = async {
                match next_tick {
                    Some(deadline) => tokio::time::sleep_until(deadline).await,
                    None => std::future::pending().await,
                }
            } => { next_tick = None; }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_types::BoxFuture;

    struct NoCore;

    impl TerminalRootPort for NoCore {
        fn list_core_sessions(&self) -> BoxFuture<'_, Vec<CoreSessionRef>> {
            Box::pin(async { Vec::new() })
        }
    }

    #[tokio::test]
    async fn rapid_subscribe_and_drop_preserves_live_remote_subscribers() {
        let poller = RemoteFilesPoller::new(
            Duration::from_secs(60),
            Arc::new(NoCore),
            TaskTracker::new(),
        );
        let session = FilesSession::from(sigo_types::id::WorkbenchSession::Local);
        let managed = ManagedFilesRoot {
            handle: "r1".parse().unwrap(),
            revision: 1,
            resolved: crate::ResolvedLocalRoot {
                root_path: PathBuf::from("/remote"),
                name: "remote".into(),
                kind: RootKind::Git,
                branch: None,
            },
            is_remote_machine: true,
            machine_id: Some(CoreId::from_static("remote")),
            remote_platform: None,
            scoped_file_path: None,
        };
        let mut live = poller.observe_changes(session.clone(), &managed);
        for _ in 0..512 {
            drop(poller.watch(session.clone(), &managed));
            drop(poller.observe_changes(session.clone(), &managed));
        }
        let snapshot = tokio::time::timeout(Duration::from_secs(2), live.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            snapshot.unavailable_reason,
            Some(ChangesUnavailableReason::Failed)
        );
        assert_eq!(poller.active_root_count(), 1);
        drop(live);
        tokio::time::timeout(Duration::from_secs(2), async {
            while poller.active_root_count() != 0 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
    }

    #[test]
    fn visibility_and_open_files_tracking_respects_session_isolation() {
        let poller = RemoteFilesPoller::new(
            Duration::from_millis(50),
            Arc::new(NoCore),
            TaskTracker::new(),
        );
        let first = FilesSession::from(sigo_types::id::WorkbenchSession::Local);
        let second = FilesSession::from(sigo_types::id::WorkbenchSession::Runtime);
        let root = "r1".parse().unwrap();
        assert!(poller.is_session_visible(&first));
        poller.set_visibility(&first, false);
        assert!(!poller.is_session_visible(&first));
        assert!(poller.is_session_visible(&second));

        poller.set_open_files(&first, &root, vec!["README.md".into()]);
        poller.set_open_files(&second, &root, vec!["src/lib.rs".into()]);

        let watching: HashSet<FilesSession> = [first.clone(), second].into_iter().collect();
        let visible_files = poller
            .sessions
            .lock()
            .unwrap()
            .collect_visible_open_files(&root, &watching);
        assert_eq!(visible_files, vec!["src/lib.rs".to_owned()]);

        poller.set_visibility(&first, true);
        let visible_files = poller
            .sessions
            .lock()
            .unwrap()
            .collect_visible_open_files(&root, &watching);
        assert_eq!(
            visible_files,
            vec!["README.md".to_owned(), "src/lib.rs".to_owned()]
        );

        poller.detach_session(&first);
        let visible_files = poller
            .sessions
            .lock()
            .unwrap()
            .collect_visible_open_files(&root, &watching);
        assert_eq!(visible_files, vec!["src/lib.rs".to_owned()]);
    }
}
