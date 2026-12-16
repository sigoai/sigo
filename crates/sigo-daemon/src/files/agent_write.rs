//! Server-side agent write attribution tracker (ADR-0038, SIGO-430, SIGO-858).
//!
//! - Correlates local `LocalFilesWatcher` file mutations with live `In progress` (`working`)
//!   agent terminals whose working directory lies inside that root.
//! - Uses authoritative `herdr-core` terminal status (`AgentProjectionManager` + fallback
//!   `TerminalStreamManager`), never reading agent transcripts.
//! - Holds each file mark for 4 s (`FILES_AGENT_WRITE_TTL_MS`), refreshes on subsequent writes,
//!   names the agent ONLY when exactly one qualifying agent is working in that root, and clears
//!   on expiry, file deletion, or when the last watcher disconnects.
//! - Zero idle wakeups: per-root expiry task runs only while active marks exist.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use herdr_client::types::{AgentStatusState, TerminalListParams, TerminalState};
use sigo_protocol::files::v1::{FilesAgentWrite, FilesWatchEventKind};
use tokio::sync::{Notify, mpsc};

use crate::agents::inbox::AgentState;
use crate::agents::projection::AgentProjectionManager;
use crate::files::paths::is_inside_root;
use crate::files::watch::{LocalFilesWatcher, WatchNotification};
use crate::streams::TerminalStreamManager;

/// Duration in milliseconds an agent-write mark stays active after the last change to a file.
pub const FILES_AGENT_WRITE_TTL_MS: u64 = 4_000;
/// Maximum active agent-write marks carried in a single watch event.
pub const FILES_WATCH_MAX_AGENT_WRITES: usize = 256;
const MAX_AGENT_NAME_LENGTH: usize = 128;

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
}

fn sanitize_agent_name(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.len() > MAX_AGENT_NAME_LENGTH {
        let mut end = MAX_AGENT_NAME_LENGTH;
        while !trimmed.is_char_boundary(end) && end > 0 {
            end -= 1;
        }
        Some(trimmed[..end].to_owned())
    } else {
        Some(trimmed.to_owned())
    }
}

fn normalize_local_path(raw: &str) -> PathBuf {
    std::fs::canonicalize(raw).unwrap_or_else(|_| PathBuf::from(raw))
}

#[derive(Debug, Clone)]
pub struct ActiveAgentTerminal {
    pub id: String,
    pub cwd: String,
    pub name: Option<String>,
}

#[derive(Clone)]
struct AgentRuntimeContext {
    streams: TerminalStreamManager,
    agents: AgentProjectionManager,
}

#[derive(Debug, Clone)]
struct ActiveWriteEntry {
    path: String,
    agent_name: Option<String>,
    updated_at: u64,
    expires_at: u64,
}

struct RootAgentState {
    listeners: HashMap<u64, mpsc::UnboundedSender<Vec<FilesAgentWrite>>>,
    active: HashMap<String, ActiveWriteEntry>,
    expiry_notify: Arc<Notify>,
    expiry_running: bool,
}

struct TrackerInner {
    roots: Mutex<HashMap<PathBuf, RootAgentState>>,
    runtime_ctx: Mutex<Option<AgentRuntimeContext>>,
    next_id: AtomicU64,
}

/// Passive server-side tracker attributing local file writes to active `working` agents.
#[derive(Clone)]
pub struct FilesAgentWriteTracker {
    inner: Arc<TrackerInner>,
}

/// RAII subscription receiving authoritative `Vec<FilesAgentWrite>` snapshots for a watched root.
pub struct AgentWriteSubscription {
    root_path: PathBuf,
    listener_id: u64,
    rx: mpsc::UnboundedReceiver<Vec<FilesAgentWrite>>,
    inner: Arc<TrackerInner>,
}

impl AgentWriteSubscription {
    pub async fn recv(&mut self) -> Option<Vec<FilesAgentWrite>> {
        self.rx.recv().await
    }
}

impl Drop for AgentWriteSubscription {
    fn drop(&mut self) {
        let mut roots = self.inner.roots.lock().expect("agent write roots lock");
        if let Some(state) = roots.get_mut(&self.root_path) {
            state.listeners.remove(&self.listener_id);
            if state.listeners.is_empty() && state.active.is_empty() {
                roots.remove(&self.root_path);
            }
        }
    }
}

fn snapshot_writes(active: &HashMap<String, ActiveWriteEntry>) -> Vec<FilesAgentWrite> {
    let mut entries: Vec<&ActiveWriteEntry> = active.values().collect();
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    entries
        .into_iter()
        .map(|e| FilesAgentWrite {
            path: e.path.clone(),
            agent_name: e.agent_name.clone().unwrap_or_default(),
            has_agent_name: e.agent_name.is_some(),
            updated_at: e.updated_at,
            expires_at: e.expires_at,
        })
        .collect()
}

fn enforce_max_entries(active: &mut HashMap<String, ActiveWriteEntry>) {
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

async fn resolve_local_working_agents(ctx: &AgentRuntimeContext) -> Vec<ActiveAgentTerminal> {
    let core_sessions = ctx.streams.list_core_sessions().await;
    if core_sessions.is_empty() {
        return Vec::new();
    }
    let local_core_ids: HashSet<String> =
        core_sessions.iter().map(|(id, _, _)| id.clone()).collect();
    let mut seen: HashSet<String> = HashSet::new();
    let mut active = Vec::new();

    if let Some(projected) = ctx.agents.current() {
        for entry in projected.inbox.entries {
            if !local_core_ids.contains(&entry.reference.core_id) {
                continue;
            }
            if entry.reference.address.contains('/') {
                continue;
            }
            let key = format!("{}:{}", entry.reference.core_id, entry.reference.address);
            seen.insert(key.clone());
            if entry.state != Some(AgentState::Working) {
                continue;
            }
            let cwd = entry.cwd.or_else(|| {
                ctx.agents
                    .terminal_cwds(&entry.reference.core_id)
                    .remove(&entry.reference.address)
            });
            let Some(cwd) = cwd.filter(|c| !c.is_empty()) else {
                continue;
            };
            let name = sanitize_agent_name(entry.agent.as_deref())
                .or_else(|| sanitize_agent_name(Some(entry.title.as_str())));
            active.push(ActiveAgentTerminal { id: key, cwd, name });
        }
    }

    // Fallback for Bot-owned terminals or environments before AgentProjection catches up.
    for (core_id, _, session) in core_sessions {
        let Ok(list) = session
            .terminal_list(TerminalListParams {
                all: Some(false),
                labels: None,
            })
            .await
        else {
            continue;
        };
        for term in list.terminals {
            if term.address.contains('/') || term.state != TerminalState::Live {
                continue;
            }
            let key = format!("{core_id}:{}", term.address);
            if seen.contains(&key) {
                continue;
            }
            let Some(ref status) = term.status else {
                continue;
            };
            if status.state != AgentStatusState::Working {
                continue;
            }
            let cwd = term
                .foreground
                .as_ref()
                .map(|fg| fg.cwd.as_str())
                .filter(|c| !c.is_empty())
                .or_else(|| (!term.cwd.is_empty()).then_some(term.cwd.as_str()));
            let Some(cwd) = cwd else {
                continue;
            };
            let name = sanitize_agent_name(status.app.as_deref())
                .or_else(|| sanitize_agent_name(term.name.as_deref()))
                .or_else(|| sanitize_agent_name(status.title.as_deref()))
                .or_else(|| sanitize_agent_name(Some(term.title.as_str())));
            active.push(ActiveAgentTerminal {
                id: key,
                cwd: cwd.to_owned(),
                name,
            });
        }
    }

    active
}

fn emit_root_snapshot(inner: &TrackerInner, root_path: &Path) {
    let (writes, senders) = {
        let mut roots = inner.roots.lock().expect("agent write roots lock");
        let Some(state) = roots.get_mut(root_path) else {
            return;
        };
        let writes = snapshot_writes(&state.active);
        let senders: Vec<mpsc::UnboundedSender<Vec<FilesAgentWrite>>> =
            state.listeners.values().cloned().collect();
        if state.listeners.is_empty() && state.active.is_empty() {
            roots.remove(root_path);
        }
        (writes, senders)
    };
    for tx in senders {
        let _ = tx.send(writes.clone());
    }
}

fn ensure_expiry_task(inner: &Arc<TrackerInner>, root_path: &Path) {
    let notify = {
        let mut roots = inner.roots.lock().expect("agent write roots lock");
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
    let root_owned = root_path.to_path_buf();
    tokio::spawn(async move {
        loop {
            let next_expiry = {
                let mut roots = inner_cloned.roots.lock().expect("agent write roots lock");
                let Some(state) = roots.get_mut(&root_owned) else {
                    return;
                };
                let now = now_unix_ms();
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
            let now = now_unix_ms();
            let wait_ms = earliest_ms.saturating_sub(now).max(1);
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(wait_ms)) => {}
                _ = notify.notified() => {}
            }
        }
    });
}

impl FilesAgentWriteTracker {
    pub fn new(watcher: &LocalFilesWatcher) -> Self {
        let inner = Arc::new(TrackerInner {
            roots: Mutex::new(HashMap::new()),
            runtime_ctx: Mutex::new(None),
            next_id: AtomicU64::new(1),
        });

        let inner_ev = Arc::clone(&inner);
        watcher.on_event(Arc::new(move |notification: &WatchNotification| {
            if notification.files.is_empty() {
                return;
            }
            let notif = notification.clone();
            let inner = Arc::clone(&inner_ev);
            tokio::spawn(async move {
                process_watch_notification(inner, notif).await;
            });
        }));

        let inner_rel = Arc::clone(&inner);
        watcher.on_root_released(Arc::new(move |released_path: &Path| {
            let mut roots = inner_rel.roots.lock().expect("agent write roots lock");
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

    /// Binds live core/agent projection handles for resolving `working` agents on local roots.
    pub fn bind_runtime(&self, streams: &TerminalStreamManager, agents: &AgentProjectionManager) {
        let mut guard = self.inner.runtime_ctx.lock().expect("runtime ctx lock");
        *guard = Some(AgentRuntimeContext {
            streams: streams.clone(),
            agents: agents.clone(),
        });
    }

    /// Observes authoritative active agent-write snapshots for `root_path`.
    pub fn observe(&self, root_path: PathBuf) -> AgentWriteSubscription {
        let listener_id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::unbounded_channel();
        {
            let mut roots = self.inner.roots.lock().expect("agent write roots lock");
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
    pub fn get_active_writes(&self, root_path: &Path) -> Vec<FilesAgentWrite> {
        let roots = self.inner.roots.lock().expect("agent write roots lock");
        let Some(state) = roots.get(root_path) else {
            return Vec::new();
        };
        let now = now_unix_ms();
        let mut entries: Vec<&ActiveWriteEntry> = state
            .active
            .values()
            .filter(|e| e.expires_at > now)
            .collect();
        entries.sort_by(|a, b| a.path.cmp(&b.path));
        entries
            .into_iter()
            .map(|e| FilesAgentWrite {
                path: e.path.clone(),
                agent_name: e.agent_name.clone().unwrap_or_default(),
                has_agent_name: e.agent_name.is_some(),
                updated_at: e.updated_at,
                expires_at: e.expires_at,
            })
            .collect()
    }
}

async fn process_watch_notification(inner: Arc<TrackerInner>, notification: WatchNotification) {
    let mut written_paths = Vec::new();
    let mut removed_existing = false;

    {
        let mut roots = inner.roots.lock().expect("agent write roots lock");
        let Some(state) = roots.get_mut(&notification.root_path) else {
            return;
        };
        for change in &notification.files {
            if change.kind == FilesWatchEventKind::Delete as i32 {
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

    let ctx = inner.runtime_ctx.lock().expect("runtime ctx lock").clone();
    let Some(ctx) = ctx else {
        if removed_existing {
            emit_root_snapshot(&inner, &notification.root_path);
        }
        return;
    };

    let candidates = resolve_local_working_agents(&ctx).await;
    let norm_root = normalize_local_path(&notification.root_path.to_string_lossy());
    let mut qualifying: HashMap<String, ActiveAgentTerminal> = HashMap::new();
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

    let updated_at = now_unix_ms();
    let expires_at = updated_at.saturating_add(FILES_AGENT_WRITE_TTL_MS);

    {
        let mut roots = inner.roots.lock().expect("agent write roots lock");
        let Some(state) = roots.get_mut(&notification.root_path) else {
            return;
        };
        for path in written_paths {
            state.active.insert(
                path.clone(),
                ActiveWriteEntry {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_agent_name_and_enforces_bounds() {
        assert_eq!(
            sanitize_agent_name(Some("  claude  ")),
            Some("claude".to_owned())
        );
        assert_eq!(sanitize_agent_name(Some("   ")), None);
        assert_eq!(sanitize_agent_name(None), None);
        let long = "a".repeat(200);
        assert_eq!(sanitize_agent_name(Some(&long)).unwrap().len(), 128);
    }
}
