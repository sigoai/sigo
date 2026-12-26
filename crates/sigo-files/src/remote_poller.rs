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

use herdr_client::types::MachineState;
use sha2::{Digest, Sha256};
use sigo_protocol::files::v1::{
    FilesChangeEntry, FilesChangeStatus, FilesChangesSnapshot, FilesChangesSummary,
    FilesChangesUnavailableReason, FilesRootKind, FilesWatchEventKind, FilesWatchFileChange,
};
use sigo_types::sync::MutexExt;
use tokio::sync::{mpsc, watch};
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
    parent_relative_dir,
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

type Subscribers<T> = HashMap<u64, (FilesSession, mpsc::UnboundedSender<T>)>;

enum PollerCmd {
    AddWatch {
        sub_id: u64,
        session_id: FilesSession,
        tx: mpsc::UnboundedSender<WatchNotification>,
    },
    RemoveWatch {
        sub_id: u64,
    },
    AddChanges {
        sub_id: u64,
        session_id: FilesSession,
        tx: mpsc::UnboundedSender<FilesChangesSnapshot>,
    },
    RemoveChanges {
        sub_id: u64,
    },
    Reconcile,
}

pub struct RemoteWatchSubscription {
    sub_id: u64,
    cmd_tx: mpsc::UnboundedSender<PollerCmd>,
    rx: mpsc::UnboundedReceiver<WatchNotification>,
}

impl RemoteWatchSubscription {
    pub async fn recv(&mut self) -> Option<WatchNotification> {
        self.rx.recv().await
    }
}

impl Drop for RemoteWatchSubscription {
    fn drop(&mut self) {
        let _ = self.cmd_tx.send(PollerCmd::RemoveWatch {
            sub_id: self.sub_id,
        });
    }
}

pub struct RemoteChangesSubscription {
    sub_id: u64,
    cmd_tx: mpsc::UnboundedSender<PollerCmd>,
    rx: mpsc::UnboundedReceiver<FilesChangesSnapshot>,
}

impl RemoteChangesSubscription {
    pub async fn recv(&mut self) -> Option<FilesChangesSnapshot> {
        self.rx.recv().await
    }
}

impl Drop for RemoteChangesSubscription {
    fn drop(&mut self) {
        let _ = self.cmd_tx.send(PollerCmd::RemoveChanges {
            sub_id: self.sub_id,
        });
    }
}

#[derive(Clone)]
pub struct RemoteFilesPoller {
    sessions: Arc<Mutex<SharedSessionState>>,
    roots: Arc<Mutex<HashMap<String, mpsc::UnboundedSender<PollerCmd>>>>,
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
        let txs: Vec<mpsc::UnboundedSender<PollerCmd>> =
            self.roots.lock_unpoisoned().values().cloned().collect();
        for tx in txs {
            let _ = tx.send(PollerCmd::Reconcile);
        }
    }

    fn ensure_root_cmd_tx(&self, managed: &ManagedFilesRoot) -> mpsc::UnboundedSender<PollerCmd> {
        let key = format!(
            "remote:{}:{}",
            managed.machine_id.as_ref().map_or("", CoreId::as_str),
            managed.resolved.root_path.display()
        );
        let mut map = self.roots.lock_unpoisoned();
        if let Some(existing) = map.get(&key)
            && !existing.is_closed()
        {
            return existing.clone();
        }
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        map.insert(key.clone(), cmd_tx.clone());
        self.tasks.spawn(run_remote_root_coordinator(
            key,
            managed.clone(),
            Arc::clone(&self.terminal_root),
            Arc::clone(&self.sessions),
            Arc::clone(&self.roots),
            self.tasks.clone(),
            self.poll_interval,
            cmd_tx.clone(),
            cmd_rx,
        ));
        cmd_tx
    }

    pub fn watch(
        &self,
        session_id: FilesSession,
        managed: &ManagedFilesRoot,
    ) -> RemoteWatchSubscription {
        let sub_id = NEXT_SUB_ID.fetch_add(1, Ordering::Relaxed);
        let cmd_tx = self.ensure_root_cmd_tx(managed);
        let (tx, rx) = mpsc::unbounded_channel();
        let _ = cmd_tx.send(PollerCmd::AddWatch {
            sub_id,
            session_id,
            tx,
        });
        RemoteWatchSubscription { sub_id, cmd_tx, rx }
    }

    pub fn observe_changes(
        &self,
        session_id: FilesSession,
        managed: &ManagedFilesRoot,
    ) -> RemoteChangesSubscription {
        let sub_id = NEXT_SUB_ID.fetch_add(1, Ordering::Relaxed);
        let cmd_tx = self.ensure_root_cmd_tx(managed);
        let (tx, rx) = mpsc::unbounded_channel();
        let _ = cmd_tx.send(PollerCmd::AddChanges {
            sub_id,
            session_id,
            tx,
        });
        RemoteChangesSubscription { sub_id, cmd_tx, rx }
    }
}

struct CycleOutcome {
    snapshot: Option<FilesChangesSnapshot>,
    next_entries_by_path: Option<HashMap<String, FilesChangeEntry>>,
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
    previous: Option<&FilesChangesSnapshot>,
    reason: FilesChangesUnavailableReason,
) -> FilesChangesSnapshot {
    if let Some(prev) = previous {
        return FilesChangesSnapshot {
            root: root_handle.as_str().to_owned(),
            is_git_repo: prev.is_git_repo,
            entries: prev.entries.clone(),
            summary: prev.summary,
            truncated: prev.truncated,
            unavailable: true,
            unavailable_reason: reason as i32,
        };
    }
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
        Err(CoreFileReadFailure::Error(err)) if err.code == sigo_types::error::codes::NOT_FOUND => {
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
    prev_snapshot: Option<FilesChangesSnapshot>,
    prev_entries_by_path: HashMap<String, FilesChangeEntry>,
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
            FilesChangesUnavailableReason::Failed,
        );
        return Some(CycleOutcome {
            snapshot: Some(degraded),
            next_entries_by_path: None,
            next_branch: Patch::Keep,
            open_fingerprints: prev_fingerprints,
            notification: None,
        });
    };

    let mut file_changes: BTreeMap<String, FilesWatchEventKind> = BTreeMap::new();
    let mut git_meta_changed = false;
    let mut changes_changed = false;
    let mut branch_update: Option<Option<String>> = None;
    let mut next_branch: Patch<Option<String>> = Patch::Keep;
    let mut out_snapshot: Option<FilesChangesSnapshot> = None;
    let mut next_entries_by_path: Option<HashMap<String, FilesChangeEntry>> = None;

    if managed.resolved.kind == FilesRootKind::Git && managed.scoped_file_path.is_none() {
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
                let mut next_map: HashMap<String, FilesChangeEntry> =
                    HashMap::with_capacity(snapshot.entries.len());
                for item in &snapshot.entries {
                    next_map.insert(item.path.clone(), item.clone());
                }
                if has_baseline {
                    for (path, next_item) in &next_map {
                        match prev_entries_by_path.get(path) {
                            None => {
                                let kind = if next_item.status == FilesChangeStatus::Deleted as i32
                                {
                                    FilesWatchEventKind::Delete
                                } else if next_item.status == FilesChangeStatus::Added as i32 {
                                    FilesWatchEventKind::Create
                                } else {
                                    FilesWatchEventKind::Update
                                };
                                file_changes.insert(path.clone(), kind);
                            }
                            Some(prev_item) if prev_item != next_item => {
                                let kind = if next_item.status == FilesChangeStatus::Deleted as i32
                                {
                                    FilesWatchEventKind::Delete
                                } else {
                                    FilesWatchEventKind::Update
                                };
                                file_changes.insert(path.clone(), kind);
                            }
                            Some(_) => {}
                        }
                    }
                    for path in prev_entries_by_path.keys() {
                        if !next_map.contains_key(path) {
                            file_changes.insert(path.clone(), FilesWatchEventKind::Update);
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
                    FilesWatchEventKind::Delete
                } else {
                    FilesWatchEventKind::Update
                },
            );
            changes_changed = true;
        }
    }

    let notification = if !file_changes.is_empty() || git_meta_changed || changes_changed {
        let total_files = file_changes.len();
        let files: Vec<FilesWatchFileChange> = file_changes
            .into_iter()
            .take(FILES_WATCH_MAX_FILES_PER_EVENT)
            .map(|(path, kind)| FilesWatchFileChange {
                path,
                kind: kind as i32,
            })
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
    roots: Arc<Mutex<HashMap<String, mpsc::UnboundedSender<PollerCmd>>>>,
    tasks: TaskTracker,
    poll_interval: Duration,
    self_tx: mpsc::UnboundedSender<PollerCmd>,
    mut cmd_rx: mpsc::UnboundedReceiver<PollerCmd>,
) {
    let mut watch_subs: Subscribers<WatchNotification> = HashMap::new();
    let mut changes_subs: Subscribers<FilesChangesSnapshot> = HashMap::new();

    let mut last_snapshot: Option<FilesChangesSnapshot> = None;
    let mut last_entries_by_path: HashMap<String, FilesChangeEntry> = HashMap::new();
    let mut last_branch: Option<String> = managed.resolved.branch.clone();
    let mut open_fingerprints: HashMap<String, String> = HashMap::new();
    let mut has_baseline = false;
    let mut seq = 0u64;

    let mut in_flight_cancel: Option<watch::Sender<bool>> = None;
    let (cycle_tx, mut cycle_rx) = mpsc::unbounded_channel::<(u64, Option<CycleOutcome>)>();
    let mut active_cycle_id: Option<u64> = None;
    let mut cycle_counter = 0u64;
    let mut next_tick: Option<tokio::time::Instant> = None;

    let has_visible = |watch_subs: &Subscribers<WatchNotification>,
                       changes_subs: &Subscribers<FilesChangesSnapshot>|
     -> bool {
        let s = sessions.lock_unpoisoned();
        watch_subs.values().any(|(sid, _)| s.is_visible(sid))
            || changes_subs.values().any(|(sid, _)| s.is_visible(sid))
    };

    let start_cycle = |watch_subs: &Subscribers<WatchNotification>,
                       changes_subs: &Subscribers<FilesChangesSnapshot>,
                       last_snapshot: &Option<FilesChangesSnapshot>,
                       last_entries_by_path: &HashMap<String, FilesChangeEntry>,
                       last_branch: &Option<String>,
                       open_fingerprints: &HashMap<String, String>,
                       has_baseline: bool,
                       seq: u64,
                       cycle_counter: &mut u64,
                       active_cycle_id: &mut Option<u64>,
                       in_flight_cancel: &mut Option<watch::Sender<bool>>,
                       next_tick: &mut Option<tokio::time::Instant>| {
        *next_tick = None;
        let mut watching_sessions = HashSet::new();
        for (sid, _) in watch_subs.values() {
            watching_sessions.insert(sid.clone());
        }
        for (sid, _) in changes_subs.values() {
            watching_sessions.insert(sid.clone());
        }
        let open_paths = sessions
            .lock_unpoisoned()
            .collect_visible_open_files(&managed.handle, &watching_sessions);

        *cycle_counter = cycle_counter.saturating_add(1);
        let cid = *cycle_counter;
        *active_cycle_id = Some(cid);
        let (tx, rx) = watch::channel(false);
        *in_flight_cancel = Some(tx);

        let managed_c = managed.clone();
        let terminal_root_c = Arc::clone(&terminal_root);
        let snap_c = last_snapshot.clone();
        let entries_c = last_entries_by_path.clone();
        let branch_c = last_branch.clone();
        let fps_c = open_fingerprints.clone();
        let cycle_tx_c = cycle_tx.clone();
        let tasks_c = tasks.clone();
        tasks_c.spawn(async move {
            let outcome = execute_poll_cycle(
                managed_c,
                terminal_root_c,
                open_paths,
                snap_c,
                entries_c,
                branch_c,
                fps_c,
                has_baseline,
                seq.saturating_add(1),
                rx,
            )
            .await;
            let _ = cycle_tx_c.send((cid, outcome));
        });
    };

    loop {
        tokio::select! {
            biased;
            maybe_cmd = cmd_rx.recv() => {
                let Some(cmd) = maybe_cmd else {
                    break;
                };
                match cmd {
                    PollerCmd::AddWatch { sub_id, session_id, tx } => {
                        watch_subs.insert(sub_id, (session_id, tx));
                    }
                    PollerCmd::RemoveWatch { sub_id } => {
                        watch_subs.remove(&sub_id);
                    }
                    PollerCmd::AddChanges { sub_id, session_id, tx } => {
                        if let Some(ref snap) = last_snapshot {
                            let _ = tx.send(snap.clone());
                        }
                        changes_subs.insert(sub_id, (session_id, tx));
                    }
                    PollerCmd::RemoveChanges { sub_id } => {
                        changes_subs.remove(&sub_id);
                    }
                    PollerCmd::Reconcile => {}
                }

                // Prune closed channels.
                watch_subs.retain(|_, (_, tx)| !tx.is_closed());
                changes_subs.retain(|_, (_, tx)| !tx.is_closed());

                if watch_subs.is_empty() && changes_subs.is_empty() {
                    if let Some(cancel) = in_flight_cancel.take() {
                        let _ = cancel.send(true);
                    }
                    active_cycle_id = None;
                    next_tick = None;
                    let should_exit = {
                        let mut map = roots.lock_unpoisoned();
                        if cmd_rx.is_empty() {
                            if map.get(&key).is_some_and(|tx| tx.same_channel(&self_tx)) {
                                map.remove(&key);
                            }
                            cmd_rx.close();
                            true
                        } else {
                            false
                        }
                    };
                    if should_exit {
                        break;
                    }
                    continue;
                }

                if !has_visible(&watch_subs, &changes_subs) {
                    // Pause immediately: zero timers and abort any in-flight poll.
                    if let Some(cancel) = in_flight_cancel.take() {
                        let _ = cancel.send(true);
                    }
                    active_cycle_id = None;
                    next_tick = None;
                } else if active_cycle_id.is_none() && next_tick.is_none() {
                    start_cycle(
                        &watch_subs,
                        &changes_subs,
                        &last_snapshot,
                        &last_entries_by_path,
                        &last_branch,
                        &open_fingerprints,
                        has_baseline,
                        seq,
                        &mut cycle_counter,
                        &mut active_cycle_id,
                        &mut in_flight_cancel,
                        &mut next_tick,
                    );
                }
            }
            maybe_done = cycle_rx.recv(), if active_cycle_id.is_some() => {
                let Some((cid, outcome)) = maybe_done else {
                    break;
                };
                if active_cycle_id != Some(cid) {
                    continue;
                }
                active_cycle_id = None;
                in_flight_cancel = None;

                if let Some(out) = outcome {
                    if let Patch::Set(br) = out.next_branch {
                        last_branch = br;
                    }
                    if let Some(map) = out.next_entries_by_path {
                        last_entries_by_path = map;
                    }
                    open_fingerprints = out.open_fingerprints;
                    if let Some(snap) = out.snapshot
                        && last_snapshot.as_ref() != Some(&snap)
                    {
                        last_snapshot = Some(snap.clone());
                        changes_subs.retain(|_, (_, tx)| tx.send(snap.clone()).is_ok());
                    }
                    has_baseline = true;
                    if let Some(notice) = out.notification {
                        seq = notice.seq;
                        watch_subs.retain(|_, (_, tx)| tx.send(notice.clone()).is_ok());
                    }
                }

                if watch_subs.is_empty() && changes_subs.is_empty() {
                    let should_exit = {
                        let mut map = roots.lock_unpoisoned();
                        if cmd_rx.is_empty() {
                            if map.get(&key).is_some_and(|tx| tx.same_channel(&self_tx)) {
                                map.remove(&key);
                            }
                            cmd_rx.close();
                            true
                        } else {
                            false
                        }
                    };
                    if should_exit {
                        break;
                    }
                    continue;
                }
                if has_visible(&watch_subs, &changes_subs) {
                    next_tick = Some(crate::numeric::instant_in(poll_interval));
                } else {
                    next_tick = None;
                }
            }
            () = async {
                if let Some(deadline) = next_tick {
                    tokio::time::sleep_until(deadline).await;
                } else {
                    std::future::pending::<()>().await;
                }
            }, if next_tick.is_some() => {
                next_tick = None;
                if has_visible(&watch_subs, &changes_subs) && active_cycle_id.is_none() {
                    start_cycle(
                        &watch_subs,
                        &changes_subs,
                        &last_snapshot,
                        &last_entries_by_path,
                        &last_branch,
                        &open_fingerprints,
                        has_baseline,
                        seq,
                        &mut cycle_counter,
                        &mut active_cycle_id,
                        &mut in_flight_cancel,
                        &mut next_tick,
                    );
                }
            }
        }
    }

    let mut map = roots.lock_unpoisoned();
    if map.get(&key).is_some_and(|tx| tx.same_channel(&self_tx)) {
        map.remove(&key);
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
