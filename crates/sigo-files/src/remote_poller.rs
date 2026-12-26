//! Single-flight 2 s poller for remote `hc machine` Files roots (ADR-0038, SIGO-427, SIGO-859).
//!
//! - Polls working-tree Git changes, branch, and open watched files every 2 s.
//! - Runs ONLY while >= 1 client watches the root AND >= 1 watching client reports `visible = true`.
//! - Zero idle wakeups: when all watching clients are hidden, cancels any in-flight poll immediately
//!   and clears all timers; when the last subscriber leaves, exits the per-root task completely.
//! - Remote machine disconnects degrade only that machine's roots (preserving last known entries
//!   with `unavailable = true`), never affecting local or sibling remote roots.

mod decisions;

use crate::{FilesSession, RootHandle};
use decisions::{Baseline, Observation};
use sigo_types::id::CoreId;
use sigo_types::patch::Patch;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fmt::Write as _;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::model::{ChangesSnapshot, RootKind};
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
use crate::watch::{WatchNotification, WatchReceiver, WatchSender, watch_channel};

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

    fn has_visible_watcher(&self, watching: &HashSet<FilesSession>) -> bool {
        watching.iter().any(|sid| self.is_visible(sid))
    }

    fn visible_paths(
        &self,
        root: &RootHandle,
        watching: &HashSet<FilesSession>,
    ) -> Option<Vec<String>> {
        self.has_visible_watcher(watching)
            .then(|| self.collect_visible_open_files(root, watching))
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
        let mut roots = self.roots.lock_unpoisoned();
        {
            let mut s = self.sessions.lock_unpoisoned();
            s.visibility.remove(session_id);
            s.open_files.retain(|(sid, _), _| sid != session_id);
        }
        for root in roots.values_mut() {
            root.watches.retain(|_, (session, _)| session != session_id);
            root.changes.retain(|_, session| session != session_id);
            root.wake.send_replace(());
        }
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

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        let _ = write!(&mut out, "{b:02x}");
    }
    out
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

async fn execute_poll_cycle(
    managed: ManagedFilesRoot,
    terminal_root: Arc<dyn TerminalRootPort>,
    open_paths: Vec<String>,
    mut cancel: watch::Receiver<bool>,
) -> Option<Observation> {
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
        return Some(Observation::Disconnected);
    };
    let (changes, branch) =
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

            let branch = match branch_res {
                Ok(result) if result.code == Some(0) => {
                    let raw = String::from_utf8_lossy(&result.stdout).trim().to_owned();
                    Patch::Set((!raw.is_empty()).then_some(raw))
                }
                _ => Patch::Keep,
            };
            (Some(changes_res), branch)
        } else {
            (None, Patch::Keep)
        };

    let platform = managed.remote_platform.unwrap_or(RemotePlatform::Posix);
    let mut fingerprints = BTreeMap::new();
    for path in open_paths {
        if *cancel.borrow() {
            return None;
        }
        let value =
            fingerprint_remote_file(&machine, &root_path_str, platform, &path, &mut cancel).await;
        fingerprints.insert(path, value);
    }
    if *cancel.borrow() {
        return None;
    }
    Some(Observation::Connected {
        changes,
        branch,
        fingerprints,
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
    let mut baseline = Baseline::new(managed.resolved.branch.clone());
    let mut next_tick = None;
    let mut in_flight: Option<oneshot::Receiver<Option<Observation>>> = None;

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
            sessions.visible_paths(&managed.handle, &watching)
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
                let roots = roots.lock_unpoisoned();
                let Some(root) = roots.get(&key) else { return };
                let sessions = sessions.lock_unpoisoned();
                if !sessions.has_visible_watcher(&root.sessions()) {
                    next_tick = None;
                    continue;
                }
                let (snapshot, notice) = baseline.reconcile(&managed.handle, managed.resolved.root_path.clone(), out);
                if let Some(snapshot) = snapshot {
                    root.latest.send_replace(Some(snapshot));
                }
                if let Some(notice) = notice {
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
    use crate::model::ChangesUnavailableReason;
    use sigo_types::BoxFuture;
    use std::path::PathBuf;

    struct NoCore;

    impl TerminalRootPort for NoCore {
        fn list_core_sessions(&self) -> BoxFuture<'_, Vec<CoreSessionRef>> {
            Box::pin(async { Vec::new() })
        }
    }

    fn remote_root() -> ManagedFilesRoot {
        ManagedFilesRoot {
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
        }
    }

    #[derive(Default)]
    struct DelayedCore {
        started: tokio::sync::Notify,
        finish: tokio::sync::Notify,
    }

    impl TerminalRootPort for DelayedCore {
        fn list_core_sessions(&self) -> BoxFuture<'_, Vec<CoreSessionRef>> {
            Box::pin(async {
                self.started.notify_one();
                self.finish.notified().await;
                Vec::new()
            })
        }
    }

    #[tokio::test]
    async fn hiding_or_detaching_a_root_discards_an_in_flight_result() {
        let core = Arc::new(DelayedCore::default());
        let poller = RemoteFilesPoller::new(
            Duration::from_secs(60),
            Arc::<DelayedCore>::clone(&core),
            TaskTracker::new(),
        );
        let session = FilesSession::from(sigo_types::id::WorkbenchSession::Local);
        let mut live = poller.observe_changes(session.clone(), &remote_root());
        tokio::time::timeout(Duration::from_secs(2), async {
            core.started.notified().await;
            poller.set_visibility(&session, false);
            core.finish.notify_waiters();
            tokio::task::yield_now().await;
            assert!(!live.rx.has_changed().unwrap());
            poller.set_visibility(&session, true);
            core.started.notified().await;
            poller.detach_session(&session);
            core.finish.notify_waiters();
            assert!(live.recv().await.is_none());
            assert_eq!(poller.active_root_count(), 0);
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn rapid_subscribe_and_drop_preserves_live_remote_subscribers() {
        let poller = RemoteFilesPoller::new(
            Duration::from_secs(60),
            Arc::new(NoCore),
            TaskTracker::new(),
        );
        let session = FilesSession::from(sigo_types::id::WorkbenchSession::Local);
        let managed = remote_root();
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
