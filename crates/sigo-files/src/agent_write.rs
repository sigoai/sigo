//! Server-side agent write attribution tracker (ADR-0038, SIGO-430, SIGO-858).
//!
//! - Correlates local `LocalFilesWatcher` file mutations with live `In progress` (`working`)
//!   agent terminals reported by the narrow `AgentActivityPort`.
//! - Holds each file mark for 4 s (`FILES_AGENT_WRITE_TTL_MS`), refreshes on subsequent writes,
//!   names the agent ONLY when exactly one qualifying agent is working in that root, and clears
//!   on expiry, file deletion, or when the last watcher disconnects.
//! - Zero idle wakeups: per-root expiry task runs only while active marks exist.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::model::{AgentWrite, WatchEventKind};
use sigo_types::sync::MutexExt;
use sigo_types::time::Clock;
use tokio::sync::{Notify, watch};
use tokio_util::task::TaskTracker;

use crate::config::{ActiveAgentTerminal, AgentActivityPort};
use crate::paths::is_inside_root;
use crate::watch::{LocalFilesWatcher, WatchNotification};

/// Duration in milliseconds an agent-write mark stays active after the last change to a file.
pub(crate) const FILES_AGENT_WRITE_TTL_MS: u64 = 4_000;
/// Maximum active agent-write marks carried in a single watch event.
pub(crate) const FILES_WATCH_MAX_AGENT_WRITES: usize = 256;

fn normalize_local_path(raw: &str) -> PathBuf {
    std::fs::canonicalize(raw).unwrap_or_else(|_| PathBuf::from(raw))
}

struct RootAgentState {
    listeners: HashMap<u64, watch::Sender<Option<Vec<AgentWrite>>>>,
    active: HashMap<String, AgentWrite>,
    expiry_notify: Arc<Notify>,
    expiry_running: bool,
}

struct TrackerInner {
    roots: Mutex<HashMap<PathBuf, RootAgentState>>,
    activity: Arc<dyn AgentActivityPort>,
    clock: Arc<dyn Clock>,
    tasks: TaskTracker,
    next_id: AtomicU64,
}

/// Passive server-side tracker attributing local file writes to active `working` agents.
#[derive(Clone)]
pub struct FilesAgentWriteTracker {
    inner: Arc<TrackerInner>,
}

/// RAII subscription receiving authoritative `Vec<AgentWrite>` snapshots for a watched root.
pub struct AgentWriteSubscription {
    root_path: PathBuf,
    listener_id: u64,
    rx: watch::Receiver<Option<Vec<AgentWrite>>>,
    inner: Arc<TrackerInner>,
}

impl AgentWriteSubscription {
    pub async fn recv(&mut self) -> Option<Vec<AgentWrite>> {
        self.rx.changed().await.ok()?;
        self.rx.borrow_and_update().clone()
    }
}

impl Drop for AgentWriteSubscription {
    fn drop(&mut self) {
        let mut roots = self.inner.roots.lock_unpoisoned();
        if let Some(state) = roots.get_mut(&self.root_path) {
            state.listeners.remove(&self.listener_id);
            if state.listeners.is_empty() && state.active.is_empty() {
                roots.remove(&self.root_path);
            }
        }
    }
}

fn snapshot_writes(active: &HashMap<String, AgentWrite>) -> Vec<AgentWrite> {
    let mut entries: Vec<&AgentWrite> = active.values().collect();
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    entries.into_iter().cloned().collect()
}

fn enforce_max_entries(active: &mut HashMap<String, AgentWrite>) {
    while active.len() > FILES_WATCH_MAX_AGENT_WRITES {
        let oldest = active
            .iter()
            .min_by_key(|(_, entry)| entry.updated_at)
            .map(|(k, _)| k.clone());
        if let Some(key) = oldest {
            active.remove(&key);
        } else {
            break;
        }
    }
}

fn emit_root_snapshot(inner: &TrackerInner, root_path: &Path) {
    let (writes, senders) = {
        let mut roots = inner.roots.lock_unpoisoned();
        let Some(state) = roots.get_mut(root_path) else {
            return;
        };
        let writes = snapshot_writes(&state.active);
        let senders: Vec<watch::Sender<Option<Vec<AgentWrite>>>> =
            state.listeners.values().cloned().collect();
        if state.listeners.is_empty() && state.active.is_empty() {
            roots.remove(root_path);
        }
        (writes, senders)
    };
    for tx in senders {
        tx.send_replace(Some(writes.clone()));
    }
}

fn ensure_expiry_task(inner: &Arc<TrackerInner>, root_path: &Path) {
    let notify = {
        let mut roots = inner.roots.lock_unpoisoned();
        let Some(state) = roots.get_mut(root_path) else {
            return;
        };
        if state.active.is_empty() {
            return;
        }
        if state.expiry_running {
            state.expiry_notify.notify_one();
            return;
        }
        state.expiry_running = true;
        Arc::clone(&state.expiry_notify)
    };

    let inner_cloned = Arc::clone(inner);
    let tasks = inner.tasks.clone();
    let root_owned = root_path.to_path_buf();
    tasks.spawn(async move {
        loop {
            let next_expiry = {
                let mut roots = inner_cloned.roots.lock_unpoisoned();
                let Some(state) = roots.get_mut(&root_owned) else {
                    return;
                };
                let now = u64::try_from(inner_cloned.clock.now().0).unwrap_or(0);
                let before = state.active.len();
                state.active.retain(|_, entry| entry.expires_at > now);
                let removed = state.active.len() != before;
                let min_exp = state.active.values().map(|e| e.expires_at).min();
                if min_exp.is_none() {
                    state.expiry_running = false;
                }
                (removed, min_exp)
            };

            if next_expiry.0 {
                emit_root_snapshot(&inner_cloned, &root_owned);
            }

            let Some(earliest_ms) = next_expiry.1 else {
                return;
            };
            let now = u64::try_from(inner_cloned.clock.now().0).unwrap_or(0);
            let wait_ms = earliest_ms.saturating_sub(now).max(1);
            tokio::select! {
                () = tokio::time::sleep(Duration::from_millis(wait_ms)) => {}
                () = notify.notified() => {}
            }
        }
    });
}

impl FilesAgentWriteTracker {
    pub fn new(
        watcher: &LocalFilesWatcher,
        activity: Arc<dyn AgentActivityPort>,
        clock: Arc<dyn Clock>,
        tasks: TaskTracker,
    ) -> Self {
        let inner = Arc::new(TrackerInner {
            roots: Mutex::new(HashMap::new()),
            activity,
            clock,
            tasks,
            next_id: AtomicU64::new(1),
        });

        let inner_ev = Arc::clone(&inner);
        watcher.on_event(Arc::new(move |notification: &WatchNotification| {
            if notification.files.is_empty() {
                return;
            }
            let notif = notification.clone();
            let inner = Arc::clone(&inner_ev);
            let tasks = inner.tasks.clone();
            tasks.spawn(async move {
                process_watch_notification(inner, notif).await;
            });
        }));

        let inner_rel = Arc::clone(&inner);
        watcher.on_root_released(Arc::new(move |released_path: &Path| {
            let mut roots = inner_rel.roots.lock_unpoisoned();
            if let Some(state) = roots.get_mut(released_path) {
                state.active.clear();
                state.expiry_notify.notify_one();
                if state.listeners.is_empty() {
                    roots.remove(released_path);
                }
            }
        }));

        Self { inner }
    }

    /// Observes authoritative active agent-write snapshots for `root_path`.
    pub fn observe(&self, root_path: PathBuf) -> AgentWriteSubscription {
        let listener_id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        // Only the newest complete snapshot matters when a subscriber falls behind.
        let (tx, rx) = watch::channel(None);
        {
            let mut roots = self.inner.roots.lock_unpoisoned();
            let state = roots
                .entry(root_path.clone())
                .or_insert_with(|| RootAgentState {
                    listeners: HashMap::new(),
                    active: HashMap::new(),
                    expiry_notify: Arc::new(Notify::new()),
                    expiry_running: false,
                });
            state.listeners.insert(listener_id, tx);
        }
        AgentWriteSubscription {
            root_path,
            listener_id,
            rx,
            inner: Arc::clone(&self.inner),
        }
    }

    /// Synchronously returns currently active (non-expired) agent writes for `root_path`.
    pub fn get_active_writes(&self, root_path: &Path) -> Vec<AgentWrite> {
        let roots = self.inner.roots.lock_unpoisoned();
        let Some(state) = roots.get(root_path) else {
            return Vec::new();
        };
        let now = u64::try_from(self.inner.clock.now().0).unwrap_or(0);
        let mut entries: Vec<&AgentWrite> = state
            .active
            .values()
            .filter(|e| e.expires_at > now)
            .collect();
        entries.sort_by(|a, b| a.path.cmp(&b.path));
        entries.into_iter().cloned().collect()
    }
}

async fn process_watch_notification(inner: Arc<TrackerInner>, notification: WatchNotification) {
    let mut written_paths = Vec::new();
    let mut removed_existing = false;

    {
        let mut roots = inner.roots.lock_unpoisoned();
        let Some(state) = roots.get_mut(&notification.root_path) else {
            return;
        };
        for change in &notification.files {
            if change.kind == WatchEventKind::Delete {
                if state.active.remove(&change.path).is_some() {
                    removed_existing = true;
                }
            } else {
                written_paths.push(change.path.clone());
            }
        }
    }

    if written_paths.is_empty() {
        if removed_existing {
            emit_root_snapshot(&inner, &notification.root_path);
        }
        return;
    }

    let activity = Arc::clone(&inner.activity);
    let candidates: Vec<ActiveAgentTerminal> = activity.working_agents().await;
    let norm_root = normalize_local_path(&notification.root_path.to_string_lossy());
    let mut qualifying: HashMap<sigo_types::id::TerminalRef, ActiveAgentTerminal> = HashMap::new();
    for term in candidates {
        let norm_cwd = normalize_local_path(&term.cwd);
        if is_inside_root(&norm_root, &norm_cwd) {
            qualifying.insert(term.id.clone(), term);
        }
    }

    if qualifying.is_empty() {
        if removed_existing {
            emit_root_snapshot(&inner, &notification.root_path);
        }
        return;
    }

    let agent_name = if qualifying.len() == 1 {
        qualifying.values().next().and_then(|t| t.name.clone())
    } else {
        None
    };

    let updated_at = u64::try_from(inner.clock.now().0).unwrap_or(0);
    let expires_at = updated_at.saturating_add(FILES_AGENT_WRITE_TTL_MS);

    {
        let mut roots = inner.roots.lock_unpoisoned();
        let Some(state) = roots.get_mut(&notification.root_path) else {
            return;
        };
        for path in written_paths {
            state.active.insert(
                path.clone(),
                AgentWrite {
                    path,
                    agent_name: agent_name.clone(),
                    updated_at,
                    expires_at,
                },
            );
        }
        enforce_max_entries(&mut state.active);
    }

    ensure_expiry_task(&inner, &notification.root_path);
    emit_root_snapshot(&inner, &notification.root_path);
}
