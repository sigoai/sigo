//! Shared single-subscription Environment projection hub for `EnvironmentStreamService/StreamEnvironment`.
//!
//! Guarantees (ADR-0072, SIGO-259, SIGO-263, SIGO-264, SIGO-856):
//! - Multiplexes all Local and Relay `StreamEnvironment` subscribers onto ONE `events.subscribe`
//!   channel per `herdr-core` control session (zero extra connections or subscriptions per client).
//! - Zero steady-state `terminal.list` polling: incremental terminal events update in-memory state
//!   via event payloads or targeted `terminal.get` backfill.
//! - Tracks `hc machine` targets via `machine.list` on initial sync / `missed` snapshots with
//!   isolated per-machine freshness, recovery generation, stale terminal preservation on drop, and
//!   permanent identity verification (`identity_mismatch`) that refuses to bind a new core at the
//!   same address.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use herdr_client::events::{CoreEventNotification, CoreEventType};
use herdr_client::session::CoreSession;
use herdr_client::types::{
    EventsSubscribeParams, MachineState, MachineView, Terminal as CoreTerminal, TerminalListParams,
};
use sigo_protocol::environment::v1::{
    EnvironmentCaughtUp, EnvironmentDelta, EnvironmentSnapshot, EnvironmentSnapshotReason,
    EnvironmentStatusUpdate, EnvironmentTopicCursor, MachineTargetConnectionState,
    MachineTargetStatus, StreamEnvironmentResponse, stream_environment_response,
};
use sigo_protocol::terminals::v1::{
    DirectoryFreshness, EnvironmentDirectory, ListDirectoryResponse, LocalCoreConnectionState,
    LocalCoreStatus, ProjectedCoreDirectory, ProjectedMachineTarget, ProjectedTerminal,
};
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::{Mutex, Notify, broadcast, mpsc, watch};
use uuid::Uuid;

use crate::streams::TerminalStreamManager;

/// Origin of a full host sync delivered over the shared per-core `events.subscribe` feed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SharedFeedOrigin {
    Initial,
    Missed,
}

/// Shared core lifecycle and event notifications fanned out from the daemon's single
/// per-core `events.subscribe` channel to both `EnvironmentProjectionHub` and
/// `AgentProjectionManager` (preventing duplicate control connections and subscriptions).
#[derive(Clone)]
pub enum SharedCoreFeedEvent {
    Snapshot {
        core_id: String,
        core_name: Option<String>,
        session: CoreSession,
        seq: u64,
        terminals: Vec<CoreTerminal>,
        machines: Vec<MachineView>,
        /// Connected, non-blocked machine target IDs after reconciliation.
        machine_ids: Vec<String>,
        origin: SharedFeedOrigin,
    },
    Event {
        core_id: String,
        session: CoreSession,
        seq: u64,
        event_type: CoreEventType,
        terminal: String,
        data: serde_json::Value,
        /// Full `CoreTerminal` already parsed/fetched by `EnvironmentProjectionHub`, avoiding
        /// a second `terminal.get` RPC on the shared control session.
        prefetched: Option<Box<CoreTerminal>>,
    },
    Removed {
        core_id: String,
    },
}

const BROADCAST_CAPACITY: usize = 256;
const HISTORY_CAPACITY: usize = 64;
const RETRY_DELAY: Duration = Duration::from_millis(250);
const IDENTITY_MISMATCH_WHY: &str =
    "Remote machine permanent identity changed; refused to bind the new core at the same address.";

#[derive(Debug, Clone)]
struct TrackedMachine {
    id: String,
    name: String,
    state: MachineTargetConnectionState,
    raw_state: String,
    freshness: DirectoryFreshness,
    since_ms: Option<i64>,
    why: Option<String>,
    host: Option<String>,
    version: Option<String>,
    generation: u64,
    last_synced_at_ms: Option<i64>,
    identity_locked: bool,
    expected_id: Option<String>,
    actual_id: Option<String>,
}

impl TrackedMachine {
    fn to_projected_machine(&self) -> ProjectedMachineTarget {
        let state_str = if self.identity_locked {
            "identity_mismatch".to_owned()
        } else {
            self.raw_state.clone()
        };
        ProjectedMachineTarget {
            id: self.id.clone(),
            name: self.name.clone(),
            state: state_str,
            raw_state: Some(self.raw_state.clone()),
            since_ms: self.since_ms,
            why: self.why.clone(),
            host: self.host.clone(),
            version: self.version.clone(),
            generation: Some(self.generation),
            last_synced_at_ms: self.last_synced_at_ms,
            expected_id: self.expected_id.clone(),
            actual_id: self.actual_id.clone(),
        }
    }

    fn to_machine_status(&self, source_core_id: &str) -> MachineTargetStatus {
        MachineTargetStatus {
            id: self.id.clone(),
            name: self.name.clone(),
            source_core_id: source_core_id.to_owned(),
            state: self.state as i32,
            raw_state: Some(self.raw_state.clone()),
            freshness: self.freshness as i32,
            since_ms: self.since_ms,
            why: self.why.clone(),
            host: self.host.clone(),
            version: self.version.clone(),
            generation: Some(self.generation),
            last_synced_at_ms: self.last_synced_at_ms,
            expected_id: self.expected_id.clone(),
            actual_id: self.actual_id.clone(),
        }
    }
}

struct CachedHostFeedSnapshot {
    core_id: String,
    core_name: Option<String>,
    session: CoreSession,
    seq: u64,
    terminals: Vec<CoreTerminal>,
    machines: Vec<MachineView>,
    machine_ids: Vec<String>,
}

#[derive(Default)]
struct HostProjectionState {
    core_id: String,
    core_name: String,
    freshness: DirectoryFreshness,
    local_terminals: Vec<ProjectedTerminal>,
    name_bindings: HashMap<String, String>,
    blocked_names: HashSet<String>,
    tracked_machines: BTreeMap<String, TrackedMachine>,
    machine_terminals: HashMap<String, Vec<ProjectedTerminal>>,
    terminal_event_seqs: HashMap<String, u64>,
    removed_event_seqs: HashMap<String, u64>,
    last_feed_snapshot: Option<CachedHostFeedSnapshot>,
}

struct ProjectionHubState {
    incarnation: String,
    generation: u64,
    revision: u64,
    synced_at_ms: i64,
    hosts: BTreeMap<String, HostProjectionState>,
    history: VecDeque<(u64, StreamEnvironmentResponse)>,
    ready: bool,
    had_connected: bool,
    last_snapshot: Option<EnvironmentSnapshot>,
    reconnect_attempt: u32,
    last_error_stage: Option<String>,
    last_error_code: Option<String>,
}

impl ProjectionHubState {
    fn record_history(&mut self, revision: u64, response: StreamEnvironmentResponse) {
        self.history.push_back((revision, response));
        while self.history.len() > HISTORY_CAPACITY {
            self.history.pop_front();
        }
    }
    fn build_snapshot(
        &self,
        environment_id: &str,
        reason: EnvironmentSnapshotReason,
    ) -> EnvironmentSnapshot {
        let overall_freshness = if self
            .hosts
            .values()
            .any(|h| h.freshness == DirectoryFreshness::Stale)
        {
            DirectoryFreshness::Stale
        } else {
            DirectoryFreshness::Fresh
        };
        let local_core = LocalCoreStatus {
            state: LocalCoreConnectionState::Connected as i32,
            generation: self.generation,
            freshness: overall_freshness as i32,
            last_synced_at_ms: Some(self.synced_at_ms),
            last_error_stage: None,
            last_error_code: None,
            attempt: Some(0),
            next_retry_at_ms: None,
            suspended: Some(false),
            last_recovered_at_ms: None,
        };

        let mut cores = Vec::new();
        let mut machines = Vec::new();
        let mut ordered_hosts: Vec<&HostProjectionState> = self.hosts.values().collect();
        ordered_hosts.sort_by(|a, b| {
            a.core_name
                .cmp(&b.core_name)
                .then_with(|| a.core_id.cmp(&b.core_id))
        });
        for host in ordered_hosts {
            let host_freshness = if host.freshness == DirectoryFreshness::Unspecified {
                DirectoryFreshness::Fresh
            } else {
                host.freshness
            };
            cores.push(ProjectedCoreDirectory {
                core_id: host.core_id.clone(),
                name: host.core_name.clone(),
                machine: None,
                freshness: host_freshness as i32,
                terminals: host.local_terminals.clone(),
            });
            for tracked in host.tracked_machines.values() {
                machines.push(tracked.to_machine_status(&host.core_id));
                let terms = host
                    .machine_terminals
                    .get(&tracked.id)
                    .cloned()
                    .unwrap_or_default();
                cores.push(ProjectedCoreDirectory {
                    core_id: tracked.id.clone(),
                    name: tracked.name.clone(),
                    machine: Some(tracked.to_projected_machine()),
                    freshness: tracked.freshness as i32,
                    terminals: terms,
                });
            }
        }

        EnvironmentSnapshot {
            revision: self.revision,
            generation: self.generation,
            reason: reason as i32,
            incarnation: Some(self.incarnation.clone()),
            directory: Some(EnvironmentDirectory {
                environment_id: environment_id.to_owned(),
                name: crate::account_link::resolve_environment_name(),
                freshness: overall_freshness as i32,
                core_status: Some(local_core.clone()),
                cores,
            }),
            local_core: Some(local_core),
            machines,
        }
    }
}

/// Shared single-subscription Environment projection hub owned by `TerminalStreamManager`.
#[derive(Clone)]
pub struct EnvironmentProjectionHub {
    inner: Arc<EnvironmentProjectionHubInner>,
}

struct EnvironmentProjectionHubInner {
    state: StdMutex<ProjectionHubState>,
    tx: broadcast::Sender<StreamEnvironmentResponse>,
    watch_guard: Mutex<Option<tokio::task::JoinHandle<()>>>,
    shutdown_tx: watch::Sender<bool>,
    watcher_exited: Notify,
    feed_listeners: StdMutex<Vec<mpsc::UnboundedSender<SharedCoreFeedEvent>>>,
    ready_tx: watch::Sender<bool>,
    ready_rx: watch::Receiver<bool>,
}

impl Default for EnvironmentProjectionHub {
    fn default() -> Self {
        Self::new()
    }
}

impl EnvironmentProjectionHub {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(BROADCAST_CAPACITY);
        let (ready_tx, ready_rx) = watch::channel(false);
        let (shutdown_tx, _) = watch::channel(false);
        Self {
            inner: Arc::new(EnvironmentProjectionHubInner {
                state: StdMutex::new(ProjectionHubState {
                    incarnation: Uuid::new_v4().to_string(),
                    generation: 1,
                    revision: 0,
                    synced_at_ms: 0,
                    hosts: BTreeMap::new(),
                    history: VecDeque::with_capacity(HISTORY_CAPACITY),
                    ready: false,
                    had_connected: false,
                    last_snapshot: None,
                    reconnect_attempt: 0,
                    last_error_stage: None,
                    last_error_code: None,
                }),
                tx,
                watch_guard: Mutex::new(None),
                shutdown_tx,
                watcher_exited: Notify::new(),
                feed_listeners: StdMutex::new(Vec::new()),
                ready_tx,
                ready_rx,
            }),
        }
    }

    /// Records the stage/code of an active core connection failure and immediately broadcasts a
    /// `reconnecting` status update (before the supervisor blocks attempting a fresh reconnect).
    pub fn notify_core_lost(&self, stage: &str, code: &str) {
        let status_update = {
            let mut g = self.inner.state.lock_unpoisoned();
            g.last_error_stage = Some(stage.to_owned());
            g.last_error_code = Some(code.to_owned());
            if g.ready && g.had_connected {
                g.ready = false;
                self.inner.ready_tx.send_replace(false);
                g.revision = g.revision.saturating_add(1);
                g.reconnect_attempt = g.reconnect_attempt.saturating_add(1);
                let rev = g.revision;
                let local_core = LocalCoreStatus {
                    state: LocalCoreConnectionState::Reconnecting as i32,
                    generation: g.generation,
                    freshness: DirectoryFreshness::Stale as i32,
                    last_synced_at_ms: Some(g.synced_at_ms),
                    last_error_stage: g.last_error_stage.clone(),
                    last_error_code: g.last_error_code.clone(),
                    attempt: Some(g.reconnect_attempt),
                    next_retry_at_ms: Some(SystemClock.now().0 + 1_000),
                    suspended: Some(false),
                    last_recovered_at_ms: None,
                };
                let update = EnvironmentStatusUpdate {
                    revision: rev,
                    generation: g.generation,
                    local_core: Some(local_core),
                    freshness: DirectoryFreshness::Stale as i32,
                    machines: Vec::new(),
                    has_machines: false,
                };
                let resp = StreamEnvironmentResponse {
                    event: Some(stream_environment_response::Event::Status(update)),
                };
                g.record_history(rev, resp.clone());
                Some(resp)
            } else {
                None
            }
        };
        if let Some(resp) = status_update {
            let _ = self.inner.tx.send(resp);
        }
        self.inner.watcher_exited.notify_one();
    }

    fn emit_feed_event(&self, event: SharedCoreFeedEvent) {
        let mut listeners = self.inner.feed_listeners.lock_unpoisoned();
        listeners.retain(|tx| tx.send(event.clone()).is_ok());
    }

    /// Subscribes to the shared single-connection core event feed (used by `AgentProjectionManager`
    /// so both Environment projection and Agent/Inbox/Layout projection share ONE `CoreSession` and
    /// ONE `events.subscribe` channel per `herdr-core`).
    pub async fn subscribe_core_feed(
        &self,
        streams: &TerminalStreamManager,
        environment_id: String,
        mut shutdown: watch::Receiver<bool>,
    ) -> mpsc::UnboundedReceiver<SharedCoreFeedEvent> {
        let (tx, rx) = mpsc::unbounded_channel();
        {
            let state = self.inner.state.lock_unpoisoned();
            let mut listeners = self.inner.feed_listeners.lock_unpoisoned();
            for host in state.hosts.values() {
                if let Some(ref snap) = host.last_feed_snapshot {
                    let _ = tx.send(SharedCoreFeedEvent::Snapshot {
                        core_id: snap.core_id.clone(),
                        core_name: snap.core_name.clone(),
                        session: snap.session.clone(),
                        seq: snap.seq,
                        terminals: snap.terminals.clone(),
                        machines: snap.machines.clone(),
                        machine_ids: snap.machine_ids.clone(),
                        origin: SharedFeedOrigin::Initial,
                    });
                }
            }
            listeners.push(tx);
        }
        // Forward caller shutdown into the hub's supervisor shutdown channel.
        let shutdown_tx = self.inner.shutdown_tx.clone();
        tokio::spawn(async move {
            let _ = shutdown.wait_for(|&v| v).await;
            shutdown_tx.send_replace(true);
        });
        self.ensure_started(streams, environment_id).await;
        rx
    }

    /// Ensures the shared background watcher is running, waits for the initial snapshot (if
    /// reachable), and returns `(initial_frames, last_revision, last_generation, broadcast_receiver)`.
    ///
    /// When `resume_cursor` matches the hub's current `incarnation` and all intermediate revisions
    /// remain in the bounded history ring, emits ONLY the delta frames (or none if already at head)
    /// followed by `EnvironmentCaughtUp`, avoiding a full snapshot transfer on reconnect.
    pub async fn subscribe_with_resume(
        &self,
        streams: &TerminalStreamManager,
        environment_id: &str,
        resume_cursor: Option<&EnvironmentTopicCursor>,
    ) -> Option<(
        Vec<StreamEnvironmentResponse>,
        u64,
        u64,
        broadcast::Receiver<StreamEnvironmentResponse>,
    )> {
        self.ensure_started(streams, environment_id.to_owned())
            .await;

        // Subscribe BEFORE reading the current state so no intervening delta is missed.
        let rx = self.inner.tx.subscribe();

        if !self.inner.state.lock_unpoisoned().ready {
            let had_prev = self.inner.state.lock_unpoisoned().last_snapshot.is_some();
            if !had_prev {
                if streams.live_core_sessions().await.is_empty() {
                    return None;
                }
                let mut ready = self.inner.ready_rx.clone();
                let waited = tokio::time::timeout(
                    Duration::from_secs(4),
                    ready.wait_for(|&is_ready| is_ready),
                )
                .await;
                if waited.is_err() {
                    return None;
                }
            }
        }

        let g = self.inner.state.lock_unpoisoned();
        if (!g.ready || g.hosts.is_empty()) && g.last_snapshot.is_none() {
            return None;
        }
        if (!g.ready || g.hosts.is_empty())
            && let Some(mut snap) = g.last_snapshot.clone()
        {
            let rev = g.revision;
            let generation = g.generation;
            let lost_status = LocalCoreStatus {
                state: LocalCoreConnectionState::Reconnecting as i32,
                generation,
                freshness: DirectoryFreshness::Stale as i32,
                last_synced_at_ms: Some(g.synced_at_ms),
                last_error_stage: g.last_error_stage.clone(),
                last_error_code: g.last_error_code.clone(),
                attempt: Some(g.reconnect_attempt.max(1)),
                next_retry_at_ms: Some(SystemClock.now().0 + 1_000),
                suspended: Some(streams.core_manager().is_suspended()),
                last_recovered_at_ms: None,
            };
            snap.revision = rev;
            snap.generation = generation;
            snap.local_core = Some(lost_status.clone());
            if let Some(ref mut dir) = snap.directory {
                dir.freshness = DirectoryFreshness::Stale as i32;
                dir.core_status = Some(lost_status);
            }
            let current_cursor = EnvironmentTopicCursor {
                generation: g.incarnation.clone(),
                seq: rev,
            };
            let mut frames = vec![StreamEnvironmentResponse {
                event: Some(stream_environment_response::Event::Snapshot(snap)),
            }];
            if resume_cursor.is_some() {
                frames.push(StreamEnvironmentResponse {
                    event: Some(stream_environment_response::Event::CaughtUp(
                        EnvironmentCaughtUp {
                            cursor: Some(current_cursor),
                        },
                    )),
                });
            }
            return Some((frames, rev, generation, rx));
        }
        let rev = g.revision;
        let generation = g.generation;
        let current_cursor = EnvironmentTopicCursor {
            generation: g.incarnation.clone(),
            seq: rev,
        };

        if let Some(resume) = resume_cursor
            && resume.generation == g.incarnation
            && resume.seq > 0
            && resume.seq <= rev
        {
            if resume.seq == rev {
                let caught_up = StreamEnvironmentResponse {
                    event: Some(stream_environment_response::Event::CaughtUp(
                        EnvironmentCaughtUp {
                            cursor: Some(current_cursor),
                        },
                    )),
                };
                return Some((vec![caught_up], rev, generation, rx));
            }
            let expected_start = resume.seq.saturating_add(1);
            let mut catchup: Vec<StreamEnvironmentResponse> = Vec::new();
            let mut next_expected = expected_start;
            let mut all_deltas = true;
            for (entry_rev, resp) in &g.history {
                if *entry_rev < expected_start {
                    continue;
                }
                if *entry_rev != next_expected {
                    all_deltas = false;
                    break;
                }
                if matches!(
                    resp.event,
                    Some(stream_environment_response::Event::Snapshot(_))
                ) {
                    all_deltas = false;
                    break;
                }
                catchup.push(resp.clone());
                next_expected = next_expected.saturating_add(1);
            }
            if all_deltas && next_expected == rev.saturating_add(1) {
                catchup.push(StreamEnvironmentResponse {
                    event: Some(stream_environment_response::Event::CaughtUp(
                        EnvironmentCaughtUp {
                            cursor: Some(current_cursor),
                        },
                    )),
                });
                return Some((catchup, rev, generation, rx));
            }
        }

        let snap = g.build_snapshot(environment_id, EnvironmentSnapshotReason::Initial);
        let mut frames = vec![StreamEnvironmentResponse {
            event: Some(stream_environment_response::Event::Snapshot(snap)),
        }];
        if resume_cursor.is_some() {
            frames.push(StreamEnvironmentResponse {
                event: Some(stream_environment_response::Event::CaughtUp(
                    EnvironmentCaughtUp {
                        cursor: Some(current_cursor),
                    },
                )),
            });
        }
        Some((frames, rev, generation, rx))
    }

    /// Ensures the shared background watcher is running, waits for the initial snapshot (if
    /// reachable), and returns `(initial_snapshot, broadcast_receiver)`.
    pub async fn subscribe(
        &self,
        streams: &TerminalStreamManager,
        environment_id: &str,
    ) -> Option<(
        EnvironmentSnapshot,
        broadcast::Receiver<StreamEnvironmentResponse>,
    )> {
        let (frames, _, _, rx) = self
            .subscribe_with_resume(streams, environment_id, None)
            .await?;
        let snap = frames.into_iter().find_map(|f| match f.event {
            Some(stream_environment_response::Event::Snapshot(s)) => Some(s),
            _ => None,
        })?;
        Some((snap, rx))
    }

    /// Returns the currently projected `ListDirectoryResponse` without issuing any `terminal.list` RPC.
    pub fn current_directory(
        &self,
        environment_id: &str,
        name: &str,
    ) -> Option<ListDirectoryResponse> {
        let g = self.inner.state.lock_unpoisoned();
        if !g.ready || g.hosts.is_empty() {
            return None;
        }
        let snap = g.build_snapshot(environment_id, EnvironmentSnapshotReason::Initial);
        let mut dir = snap.directory?;
        dir.environment_id = environment_id.to_owned();
        dir.name = name.to_owned();
        Some(ListDirectoryResponse {
            directory: Some(dir),
        })
    }

    /// Marks one host core as `Stale` (`Syncing`) while keeping `local_core.state = Connected`
    /// and preserving all currently projected terminals/panes (ADR-0028, SIGO-259).
    fn set_host_syncing(&self, core_id: &str) {
        let resp = {
            let mut g = self.inner.state.lock_unpoisoned();
            let Some(host) = g.hosts.get_mut(core_id) else {
                return;
            };
            host.freshness = DirectoryFreshness::Stale;
            g.revision = g.revision.saturating_add(1);
            let rev = g.revision;
            let local_core = LocalCoreStatus {
                state: LocalCoreConnectionState::Connected as i32,
                generation: g.generation,
                freshness: DirectoryFreshness::Stale as i32,
                last_synced_at_ms: Some(g.synced_at_ms),
                last_error_stage: None,
                last_error_code: None,
                attempt: Some(0),
                next_retry_at_ms: None,
                suspended: Some(false),
                last_recovered_at_ms: None,
            };
            let update = EnvironmentStatusUpdate {
                revision: rev,
                generation: g.generation,
                local_core: Some(local_core),
                freshness: DirectoryFreshness::Stale as i32,
                machines: Vec::new(),
                has_machines: false,
            };
            let resp = StreamEnvironmentResponse {
                event: Some(stream_environment_response::Event::Status(update)),
            };
            g.record_history(rev, resp.clone());
            resp
        };
        let _ = self.inner.tx.send(resp);
    }

    /// Applies an explicit `ListDirectory(refresh: true)` result to the projection hub so any
    /// `Syncing` (`Stale`) indicator clears immediately upon recovery.
    #[allow(clippy::too_many_arguments)]
    pub fn apply_manual_refresh(
        &self,
        streams: &TerminalStreamManager,
        core_id: &str,
        core_name: &str,
        session: &CoreSession,
        terminals: &[CoreTerminal],
        machines: &[MachineView],
        environment_id: &str,
    ) {
        let core_name_opt = (!core_name.is_empty()).then(|| core_name.to_owned());
        self.apply_full_host_sync(
            streams,
            core_id,
            core_name,
            core_name_opt,
            session,
            0,
            terminals,
            machines,
            environment_id,
            EnvironmentSnapshotReason::Resync,
        );
    }

    /// Merges a `terminal.list` backfill captured at `backfill_seq` without resurrecting
    /// terminals removed at `seq > backfill_seq` or overwriting newer concurrent event updates.
    fn merge_backfill(&self, host_core_id: &str, backfill_seq: u64, terminals: &[CoreTerminal]) {
        let deltas = {
            let mut g = self.inner.state.lock_unpoisoned();
            let Some(host) = g.hosts.get_mut(host_core_id) else {
                return;
            };
            let mut local_upserts = Vec::new();
            let mut machine_upserts: HashMap<String, Vec<ProjectedTerminal>> = HashMap::new();
            for term in terminals {
                if host
                    .removed_event_seqs
                    .get(&term.address)
                    .is_some_and(|&removed_seq| removed_seq > backfill_seq)
                {
                    continue;
                }
                if host
                    .terminal_event_seqs
                    .get(&term.address)
                    .is_some_and(|&event_seq| event_seq > backfill_seq)
                {
                    continue;
                }
                if let Some((m_name, stripped_addr)) = term.address.split_once('/') {
                    if m_name.is_empty() || stripped_addr.is_empty() {
                        continue;
                    }
                    if host.blocked_names.contains(m_name) {
                        continue;
                    }
                    let Some(machine_id) = host.name_bindings.get(m_name).cloned() else {
                        continue;
                    };
                    let mut cloned = term.clone();
                    cloned.address = stripped_addr.to_owned();
                    let proj = project_core_terminal(&cloned);
                    let list = host
                        .machine_terminals
                        .entry(machine_id.clone())
                        .or_default();
                    if let Some(existing) = list.iter_mut().find(|t| t.terminal_id == stripped_addr)
                    {
                        *existing = proj.clone();
                    } else {
                        list.push(proj.clone());
                    }
                    machine_upserts.entry(machine_id).or_default().push(proj);
                } else {
                    let proj = project_core_terminal(term);
                    if let Some(existing) = host
                        .local_terminals
                        .iter_mut()
                        .find(|t| t.terminal_id == term.address)
                    {
                        *existing = proj.clone();
                    } else {
                        host.local_terminals.push(proj.clone());
                    }
                    local_upserts.push(proj);
                }
            }
            host.freshness = DirectoryFreshness::Fresh;
            let mut out = Vec::new();
            if !local_upserts.is_empty() {
                g.revision = g.revision.saturating_add(1);
                let rev = g.revision;
                let delta = EnvironmentDelta {
                    revision: rev,
                    generation: g.generation,
                    core_id: host_core_id.to_owned(),
                    upserts: local_upserts,
                    removes: Vec::new(),
                    core: None,
                    remove_core: false,
                    freshness: DirectoryFreshness::Fresh as i32,
                };
                let resp = StreamEnvironmentResponse {
                    event: Some(stream_environment_response::Event::Delta(delta)),
                };
                g.record_history(rev, resp.clone());
                out.push(resp);
            }
            for (machine_id, upserts) in machine_upserts {
                g.revision = g.revision.saturating_add(1);
                let rev = g.revision;
                let delta = EnvironmentDelta {
                    revision: rev,
                    generation: g.generation,
                    core_id: machine_id,
                    upserts,
                    removes: Vec::new(),
                    core: None,
                    remove_core: false,
                    freshness: DirectoryFreshness::Fresh as i32,
                };
                let resp = StreamEnvironmentResponse {
                    event: Some(stream_environment_response::Event::Delta(delta)),
                };
                g.record_history(rev, resp.clone());
                out.push(resp);
            }
            out
        };
        for resp in deltas {
            let _ = self.inner.tx.send(resp);
        }
    }

    /// Returns a fresh snapshot of the current projected state (e.g. after subscriber lag).
    pub fn current_snapshot(
        &self,
        environment_id: &str,
        reason: EnvironmentSnapshotReason,
    ) -> Option<EnvironmentSnapshot> {
        let g = self.inner.state.lock_unpoisoned();
        if !g.ready || g.hosts.is_empty() {
            return None;
        }
        Some(g.build_snapshot(environment_id, reason))
    }

    /// Stops any active shared watcher task (called during daemon shutdown).
    pub async fn stop(&self) {
        self.inner.shutdown_tx.send_replace(true);
        if let Some(handle) = self.inner.watch_guard.lock().await.take() {
            handle.abort();
        }
        let mut g = self.inner.state.lock_unpoisoned();
        g.hosts.clear();
        g.ready = false;
        self.inner.ready_tx.send_replace(false);
    }

    async fn ensure_started(&self, streams: &TerminalStreamManager, environment_id: String) {
        let mut guard = self.inner.watch_guard.lock().await;
        if let Some(handle) = guard.as_ref()
            && !handle.is_finished()
        {
            return;
        }
        if *self.inner.shutdown_tx.borrow() {
            return;
        }
        let hub = self.clone();
        let mgr = streams.clone();
        let shutdown_rx = self.inner.shutdown_tx.subscribe();
        *guard = Some(tokio::spawn(async move {
            hub.run_supervisor(mgr, environment_id, shutdown_rx).await;
        }));
    }

    async fn run_supervisor(
        &self,
        streams: TerminalStreamManager,
        environment_id: String,
        mut shutdown: watch::Receiver<bool>,
    ) {
        let mut selection_rx = streams.core_manager().subscribe_selection_changes();
        let mut active_watchers: HashMap<String, tokio::task::JoinHandle<()>> = HashMap::new();

        loop {
            if *shutdown.borrow() {
                break;
            }
            let cores = streams.live_core_sessions().await;
            let live_ids: HashSet<String> = cores.iter().map(|(id, _, _)| id.clone()).collect();

            // Abort watchers for cores that are no longer active.
            let stale_ids: Vec<String> = active_watchers
                .keys()
                .filter(|id| {
                    !live_ids.contains(*id)
                        || active_watchers.get(*id).is_some_and(|h| h.is_finished())
                })
                .cloned()
                .collect();
            for stale_id in stale_ids {
                if let Some(handle) = active_watchers.remove(&stale_id) {
                    handle.abort();
                }
                streams.set_blocked_machines(&stale_id, HashSet::new());
                let (removed, status_update) = {
                    let mut g = self.inner.state.lock_unpoisoned();
                    let had = g.hosts.remove(&stale_id).is_some();
                    let was_ready = g.ready;
                    let status = if g.hosts.is_empty() {
                        g.ready = false;
                        self.inner.ready_tx.send_replace(false);
                        if was_ready && g.had_connected {
                            g.revision = g.revision.saturating_add(1);
                            g.reconnect_attempt = g.reconnect_attempt.saturating_add(1);
                            let rev = g.revision;
                            let local_core = LocalCoreStatus {
                                state: LocalCoreConnectionState::Reconnecting as i32,
                                generation: g.generation,
                                freshness: DirectoryFreshness::Stale as i32,
                                last_synced_at_ms: Some(g.synced_at_ms),
                                last_error_stage: g
                                    .last_error_stage
                                    .clone()
                                    .or_else(|| Some("stream".to_owned())),
                                last_error_code: g
                                    .last_error_code
                                    .clone()
                                    .or_else(|| Some("closed".to_owned())),
                                attempt: Some(g.reconnect_attempt),
                                next_retry_at_ms: Some(SystemClock.now().0 + 1_000),
                                suspended: Some(streams.core_manager().is_suspended()),
                                last_recovered_at_ms: None,
                            };
                            let update = EnvironmentStatusUpdate {
                                revision: rev,
                                generation: g.generation,
                                local_core: Some(local_core),
                                freshness: DirectoryFreshness::Stale as i32,
                                machines: Vec::new(),
                                has_machines: false,
                            };
                            let resp = StreamEnvironmentResponse {
                                event: Some(stream_environment_response::Event::Status(
                                    update.clone(),
                                )),
                            };
                            g.record_history(rev, resp.clone());
                            Some(resp)
                        } else {
                            None
                        }
                    } else {
                        None
                    };
                    (had, status)
                };
                if let Some(resp) = status_update {
                    let _ = self.inner.tx.send(resp);
                }
                if removed {
                    self.emit_feed_event(SharedCoreFeedEvent::Removed { core_id: stale_id });
                }
            }

            // Spawn one shared watcher per active core control session.
            for (core_id, socket_path, session) in cores {
                if active_watchers.contains_key(&core_id) {
                    continue;
                }
                let hub = self.clone();
                let mgr = streams.clone();
                let env_id = environment_id.clone();
                let cid = core_id.clone();
                let shutdown_child = shutdown.clone();
                let handle = tokio::spawn(async move {
                    hub.watch_core(mgr, cid, socket_path, session, env_id, shutdown_child)
                        .await;
                });
                active_watchers.insert(core_id, handle);
            }

            let reconnect_base_ms = std::env::var("SIGO_CORE_RECONNECT_BASE_MS")
                .ok()
                .and_then(|v| v.trim().parse::<u64>().ok())
                .filter(|&v| v > 0)
                .unwrap_or(RETRY_DELAY.as_millis() as u64);
            let wait = if active_watchers.is_empty() {
                Duration::from_millis(reconnect_base_ms)
            } else {
                Duration::from_secs(2)
            };

            tokio::select! {
                _ = shutdown.wait_for(|&v| v) => break,
                _ = self.inner.watcher_exited.notified() => {}
                _ = tokio::time::sleep(wait) => {}
                changed = selection_rx.changed() => {
                    if changed.is_ok() {
                        let old_ids: Vec<String> = {
                            let mut g = self.inner.state.lock_unpoisoned();
                            let ids: Vec<String> = g.hosts.keys().cloned().collect();
                            g.hosts.clear();
                            g.ready = false;
                            g.generation = g.generation.saturating_add(1);
                            self.inner.ready_tx.send_replace(false);
                            ids
                        };
                        for (_, h) in active_watchers.drain() {
                            h.abort();
                        }
                        for id in old_ids {
                            self.emit_feed_event(SharedCoreFeedEvent::Removed { core_id: id });
                        }
                    }
                }
            }
        }

        for (_, h) in active_watchers.drain() {
            h.abort();
        }
    }

    async fn watch_core(
        &self,
        streams: TerminalStreamManager,
        core_id: String,
        socket_path: std::path::PathBuf,
        session: CoreSession,
        environment_id: String,
        mut shutdown: watch::Receiver<bool>,
    ) {
        let core_name = crate::terminal_directory::core_display_name(&socket_path);
        let core_name_opt = (!core_name.is_empty()).then(|| core_name.clone());
        let mut is_resync = false;
        while session.is_open() && !*shutdown.borrow() {
            let machines = session
                .machine_list()
                .await
                .map(|r| r.machines)
                .unwrap_or_default();

            let Ok(mut sub) = session
                .subscribe_events(
                    EventsSubscribeParams::default(),
                    Some(Duration::from_secs(3)),
                )
                .await
            else {
                // Fallback for minimal cores lacking `events.subscribe`: one initial `terminal.list`.
                if let Ok(list) = session
                    .terminal_list(TerminalListParams {
                        all: Some(true),
                        labels: None,
                    })
                    .await
                {
                    self.apply_full_host_sync(
                        &streams,
                        &core_id,
                        &core_name,
                        core_name_opt.clone(),
                        &session,
                        0,
                        &list.terminals,
                        &machines,
                        &environment_id,
                        if is_resync {
                            EnvironmentSnapshotReason::Resync
                        } else {
                            EnvironmentSnapshotReason::Initial
                        },
                    );
                }
                while session.is_open() {
                    tokio::select! {
                        _ = shutdown.wait_for(|&v| v) => return,
                        _ = tokio::time::sleep(Duration::from_secs(1)) => {}
                    }
                }
                self.notify_core_lost("stream", "closed");
                break;
            };

            let initial = sub.initial().clone();
            if is_resync {
                match tokio::time::timeout(
                    Duration::from_secs(3),
                    session.terminal_list(TerminalListParams {
                        all: Some(true),
                        labels: None,
                    }),
                )
                .await
                {
                    Ok(Ok(list)) => {
                        self.apply_full_host_sync(
                            &streams,
                            &core_id,
                            &core_name,
                            core_name_opt.clone(),
                            &session,
                            initial.seq,
                            &list.terminals,
                            &machines,
                            &environment_id,
                            EnvironmentSnapshotReason::Resync,
                        );
                    }
                    Ok(Err(_)) | Err(_) => {
                        self.set_host_syncing(&core_id);
                    }
                }
            } else {
                self.apply_full_host_sync(
                    &streams,
                    &core_id,
                    &core_name,
                    core_name_opt.clone(),
                    &session,
                    initial.seq,
                    &initial.terminals,
                    &machines,
                    &environment_id,
                    EnvironmentSnapshotReason::Initial,
                );
            }

            loop {
                let next = tokio::select! {
                    _ = shutdown.wait_for(|&v| v) => {
                        sub.close();
                        return;
                    }
                    ev = sub.next_event() => ev,
                };
                let Some(res) = next else {
                    break;
                };
                match res {
                    Ok(CoreEventNotification::Heartbeat) => {}
                    Ok(CoreEventNotification::Unknown { method, .. }) => {
                        tracing::debug!(core_id = %core_id, method = %method, "ignoring unknown core notification");
                    }
                    Ok(CoreEventNotification::Missed { seq, terminals }) => {
                        let latest_machines = session
                            .machine_list()
                            .await
                            .map(|r| r.machines)
                            .unwrap_or_default();
                        self.apply_full_host_sync(
                            &streams,
                            &core_id,
                            &core_name,
                            core_name_opt.clone(),
                            &session,
                            seq,
                            &terminals,
                            &latest_machines,
                            &environment_id,
                            EnvironmentSnapshotReason::Missed,
                        );
                        let hub = self.clone();
                        let backfill_session = session.clone();
                        let backfill_core_id = core_id.clone();
                        tokio::spawn(async move {
                            if let Ok(Ok(list)) = tokio::time::timeout(
                                Duration::from_secs(3),
                                backfill_session.terminal_list(TerminalListParams {
                                    all: Some(true),
                                    labels: None,
                                }),
                            )
                            .await
                            {
                                hub.merge_backfill(&backfill_core_id, seq, &list.terminals);
                            }
                        });
                    }
                    Ok(CoreEventNotification::Event {
                        seq,
                        event_type,
                        terminal,
                        data,
                    }) => {
                        let prefetched = self
                            .apply_terminal_event(
                                &session,
                                &core_id,
                                seq,
                                event_type.clone(),
                                terminal.clone(),
                                data.clone(),
                            )
                            .await;
                        self.emit_feed_event(SharedCoreFeedEvent::Event {
                            core_id: core_id.clone(),
                            session: session.clone(),
                            seq,
                            event_type,
                            terminal,
                            data,
                            prefetched: prefetched.map(Box::new),
                        });
                    }
                    Err(_) => break,
                }
            }
            sub.close();
            if session.is_open() && !*shutdown.borrow() {
                is_resync = true;
                continue;
            }
            self.notify_core_lost("stream", "closed");
            break;
        }
        self.inner.watcher_exited.notify_one();
    }

    #[allow(clippy::too_many_arguments)]
    fn apply_full_host_sync(
        &self,
        streams: &TerminalStreamManager,
        core_id: &str,
        core_name: &str,
        core_name_opt: Option<String>,
        session: &CoreSession,
        seq: u64,
        terminals: &[CoreTerminal],
        machines: &[MachineView],
        environment_id: &str,
        reason: EnvironmentSnapshotReason,
    ) {
        let now = SystemClock.now().0;
        let (blocked_names, snapshot, machine_ids) = {
            let mut g = self.inner.state.lock_unpoisoned();
            let host = g
                .hosts
                .entry(core_id.to_owned())
                .or_insert_with(|| HostProjectionState {
                    core_id: core_id.to_owned(),
                    core_name: core_name.to_owned(),
                    freshness: DirectoryFreshness::Fresh,
                    ..Default::default()
                });
            host.core_name = core_name.to_owned();
            host.freshness = DirectoryFreshness::Fresh;
            host.terminal_event_seqs.retain(|_, &mut s| s > seq);
            host.removed_event_seqs.retain(|_, &mut s| s > seq);

            let mut local_terms = Vec::new();
            let mut machine_terms_by_name: HashMap<String, Vec<ProjectedTerminal>> = HashMap::new();
            for term in terminals {
                if let Some((m_name, stripped_addr)) = term.address.split_once('/') {
                    if !m_name.is_empty() && !stripped_addr.is_empty() {
                        let mut cloned = term.clone();
                        cloned.address = stripped_addr.to_owned();
                        machine_terms_by_name
                            .entry(m_name.to_owned())
                            .or_default()
                            .push(project_core_terminal(&cloned));
                    }
                } else {
                    local_terms.push(project_core_terminal(term));
                }
            }
            host.local_terminals = local_terms;
            reconcile_host_machines(host, machines, &mut machine_terms_by_name, now);
            let blocked = host.blocked_names.clone();
            let connected_machine_ids: Vec<String> = host
                .tracked_machines
                .values()
                .filter(|m| {
                    !m.identity_locked && m.state == MachineTargetConnectionState::Connected
                })
                .map(|m| m.id.clone())
                .collect();
            host.last_feed_snapshot = Some(CachedHostFeedSnapshot {
                core_id: core_id.to_owned(),
                core_name: core_name_opt.clone(),
                session: session.clone(),
                seq,
                terminals: terminals.to_vec(),
                machines: machines.to_vec(),
                machine_ids: connected_machine_ids.clone(),
            });

            g.synced_at_ms = now;
            g.revision = g.revision.saturating_add(1);
            let rev = g.revision;
            g.ready = true;
            g.had_connected = true;
            g.reconnect_attempt = 0;
            g.last_error_stage = None;
            g.last_error_code = None;
            let snap = g.build_snapshot(environment_id, reason);
            g.last_snapshot = Some(snap.clone());
            g.record_history(
                rev,
                StreamEnvironmentResponse {
                    event: Some(stream_environment_response::Event::Snapshot(snap.clone())),
                },
            );
            (blocked, snap, connected_machine_ids)
        };

        streams.set_blocked_machines(core_id, blocked_names);
        self.inner.ready_tx.send_replace(true);
        let _ = self.inner.tx.send(StreamEnvironmentResponse {
            event: Some(stream_environment_response::Event::Snapshot(snapshot)),
        });
        self.emit_feed_event(SharedCoreFeedEvent::Snapshot {
            core_id: core_id.to_owned(),
            core_name: core_name_opt,
            session: session.clone(),
            seq,
            terminals: terminals.to_vec(),
            machines: machines.to_vec(),
            machine_ids,
            origin: match reason {
                EnvironmentSnapshotReason::Missed => SharedFeedOrigin::Missed,
                _ => SharedFeedOrigin::Initial,
            },
        });
    }

    async fn apply_terminal_event(
        &self,
        session: &CoreSession,
        host_core_id: &str,
        seq: u64,
        event_type: CoreEventType,
        terminal: String,
        data: serde_json::Value,
    ) -> Option<CoreTerminal> {
        if terminal.is_empty() {
            return None;
        }
        let target_is_interesting = match &event_type {
            CoreEventType::Removed
            | CoreEventType::Created
            | CoreEventType::Finished
            | CoreEventType::Restarted
            | CoreEventType::Keep
            | CoreEventType::Title
            | CoreEventType::Labels
            | CoreEventType::Lost => true,
            CoreEventType::Unknown(kind)
                if kind == "foreground" || kind == "exited" || kind == "supplement" =>
            {
                true
            }
            _ => false,
        };
        if !target_is_interesting {
            return None;
        }

        // Resolve target core_id & stripped address, dropping events for blocked/mismatched machines.
        let (target_core_id, stripped_addr, is_machine) =
            if let Some((machine_name, addr)) = terminal.split_once('/') {
                if machine_name.is_empty() || addr.is_empty() {
                    return None;
                }
                let resolved = {
                    let g = self.inner.state.lock_unpoisoned();
                    let host = g.hosts.get(host_core_id)?;
                    if host.blocked_names.contains(machine_name) {
                        return None;
                    }
                    host.name_bindings.get(machine_name).cloned()
                };
                let machine_id = resolved?;
                (machine_id, addr.to_owned(), true)
            } else {
                (host_core_id.to_owned(), terminal.clone(), false)
            };

        if matches!(event_type, CoreEventType::Removed) {
            let delta = {
                let mut g = self.inner.state.lock_unpoisoned();
                if let Some(host) = g.hosts.get_mut(host_core_id) {
                    host.removed_event_seqs.insert(terminal.clone(), seq);
                    host.terminal_event_seqs.insert(terminal.clone(), seq);
                    if is_machine {
                        if let Some(list) = host.machine_terminals.get_mut(&target_core_id) {
                            list.retain(|t| t.terminal_id != stripped_addr);
                        }
                    } else {
                        host.local_terminals
                            .retain(|t| t.terminal_id != stripped_addr);
                    }
                }
                g.revision = g.revision.saturating_add(1);
                let rev = g.revision;
                let delta = EnvironmentDelta {
                    revision: rev,
                    generation: g.generation,
                    core_id: target_core_id,
                    upserts: Vec::new(),
                    removes: vec![stripped_addr],
                    core: None,
                    remove_core: false,
                    freshness: DirectoryFreshness::Fresh as i32,
                };
                g.record_history(
                    rev,
                    StreamEnvironmentResponse {
                        event: Some(stream_environment_response::Event::Delta(delta.clone())),
                    },
                );
                delta
            };
            let _ = self.inner.tx.send(StreamEnvironmentResponse {
                event: Some(stream_environment_response::Event::Delta(delta)),
            });
            return None;
        }

        if matches!(event_type, CoreEventType::Title)
            && let Some(raw_title) = data.get("title").and_then(|v| v.as_str())
        {
            let cleaned = crate::terminal_directory::shown_title(raw_title);
            let delta = {
                let mut g = self.inner.state.lock_unpoisoned();
                let host = g.hosts.get_mut(host_core_id)?;
                host.terminal_event_seqs.insert(terminal.clone(), seq);
                let list = if is_machine {
                    host.machine_terminals
                        .entry(target_core_id.clone())
                        .or_default()
                } else {
                    &mut host.local_terminals
                };
                let existing = list.iter_mut().find(|t| t.terminal_id == stripped_addr);
                if let Some(term) = existing {
                    term.title = cleaned;
                    let proj = term.clone();
                    g.revision = g.revision.saturating_add(1);
                    let rev = g.revision;
                    let delta = EnvironmentDelta {
                        revision: rev,
                        generation: g.generation,
                        core_id: target_core_id.clone(),
                        upserts: vec![proj],
                        removes: Vec::new(),
                        core: None,
                        remove_core: false,
                        freshness: DirectoryFreshness::Fresh as i32,
                    };
                    g.record_history(
                        rev,
                        StreamEnvironmentResponse {
                            event: Some(stream_environment_response::Event::Delta(delta.clone())),
                        },
                    );
                    Some(delta)
                } else {
                    None
                }
            };
            if let Some(delta) = delta {
                let _ = self.inner.tx.send(StreamEnvironmentResponse {
                    event: Some(stream_environment_response::Event::Delta(delta)),
                });
                return None;
            }
        }

        // Prefer event payload for `Created` only when it carries `labels` (zero extra RPCs);
        // otherwise backfill via `terminal.get` so labels such as `sigo.scratch` are preserved
        // (NEVER `terminal.list`, preserving zero steady-state full-catalog reads).
        let (fetched, raw_terminal) = if matches!(event_type, CoreEventType::Created)
            && data.get("labels").is_some()
            && let Ok(mut parsed) = serde_json::from_value::<CoreTerminal>(data)
        {
            let mut raw = parsed.clone();
            raw.address = terminal.clone();
            parsed.address = stripped_addr.clone();
            (Some(project_core_terminal(&parsed)), Some(raw))
        } else {
            match session.terminal_get(&terminal).await {
                Ok(mut term) => {
                    let mut raw = term.clone();
                    raw.address = terminal.clone();
                    term.address = stripped_addr.clone();
                    (Some(project_core_terminal(&term)), Some(raw))
                }
                Err(herdr_client::error::CoreError::Rpc(rpc)) if rpc.is_not_found() => (None, None),
                Err(_) => return None,
            }
        };

        let delta = {
            let mut g = self.inner.state.lock_unpoisoned();
            let Some(host) = g.hosts.get_mut(host_core_id) else {
                return raw_terminal;
            };
            host.terminal_event_seqs.insert(terminal.clone(), seq);
            let list = if is_machine {
                host.machine_terminals
                    .entry(target_core_id.clone())
                    .or_default()
            } else {
                &mut host.local_terminals
            };

            let (upserts, removes) = if let Some(proj) = fetched {
                if let Some(existing) = list.iter_mut().find(|t| t.terminal_id == stripped_addr) {
                    *existing = proj.clone();
                } else {
                    list.push(proj.clone());
                }
                (vec![proj], Vec::new())
            } else {
                list.retain(|t| t.terminal_id != stripped_addr);
                (Vec::new(), vec![stripped_addr])
            };

            g.revision = g.revision.saturating_add(1);
            let rev = g.revision;
            let delta = EnvironmentDelta {
                revision: rev,
                generation: g.generation,
                core_id: target_core_id,
                upserts,
                removes,
                core: None,
                remove_core: false,
                freshness: DirectoryFreshness::Fresh as i32,
            };
            g.record_history(
                rev,
                StreamEnvironmentResponse {
                    event: Some(stream_environment_response::Event::Delta(delta.clone())),
                },
            );
            delta
        };

        let _ = self.inner.tx.send(StreamEnvironmentResponse {
            event: Some(stream_environment_response::Event::Delta(delta)),
        });
        raw_terminal
    }
}

fn normalize_machine_state(state: &MachineState) -> (MachineTargetConnectionState, String) {
    let raw = state.as_str();
    match raw {
        "connected" => (
            MachineTargetConnectionState::Connected,
            "connected".to_owned(),
        ),
        "connecting" | "reconnecting" => {
            (MachineTargetConnectionState::Reconnecting, raw.to_owned())
        }
        "identity_mismatch" => (
            MachineTargetConnectionState::IdentityMismatch,
            "identity_mismatch".to_owned(),
        ),
        other => (MachineTargetConnectionState::Unreachable, other.to_owned()),
    }
}

fn reconcile_host_machines(
    host: &mut HostProjectionState,
    incoming: &[MachineView],
    machine_terms_by_name: &mut HashMap<String, Vec<ProjectedTerminal>>,
    now: i64,
) {
    let mut grouped_by_id: BTreeMap<String, Vec<&MachineView>> = BTreeMap::new();
    let mut mismatched_names: HashSet<String> = HashSet::new();

    for machine in incoming {
        if machine.name.is_empty() || machine.name.contains('/') || machine.id.is_empty() {
            continue;
        }
        if let Some(bound_id) = host.name_bindings.get(&machine.name).cloned()
            && bound_id != machine.id
        {
            // Permanent identity verification failed: lock old target as `identity_mismatch`,
            // block `machine.name`, and never bind or mix terminals from the impostor core.
            mismatched_names.insert(machine.name.clone());
            host.blocked_names.insert(machine.name.clone());
            if let Some(existing) = host.tracked_machines.get_mut(&bound_id) {
                existing.identity_locked = true;
                existing.state = MachineTargetConnectionState::IdentityMismatch;
                existing.raw_state = "identity_mismatch".to_owned();
                existing.freshness = DirectoryFreshness::Stale;
                existing.since_ms = existing.since_ms.or(Some(now));
                existing.why = Some(IDENTITY_MISMATCH_WHY.to_owned());
                existing.expected_id = Some(bound_id);
                existing.actual_id = Some(machine.id.clone());
            }
            continue;
        }
        grouped_by_id
            .entry(machine.id.clone())
            .or_default()
            .push(machine);
    }

    let mut seen_ids: HashSet<String> = HashSet::new();
    for (id, entries) in grouped_by_id {
        seen_ids.insert(id.clone());
        let chosen = entries
            .iter()
            .copied()
            .find(|m| m.state == MachineState::Connected)
            .unwrap_or(entries[0]);
        for entry in &entries {
            host.name_bindings.insert(entry.name.clone(), id.clone());
            if !mismatched_names.contains(&entry.name) {
                host.blocked_names.remove(&entry.name);
            }
        }

        let (normalized, raw_state) = normalize_machine_state(&chosen.state);
        let since_from_core = chosen.since_ms.map(|v| v as i64);

        if let Some(existing) = host.tracked_machines.get_mut(&id) {
            if existing.identity_locked && mismatched_names.contains(&existing.name) {
                continue;
            }
            let recovered = existing.state != MachineTargetConnectionState::Connected
                && normalized == MachineTargetConnectionState::Connected;
            existing.name = chosen.name.clone();
            existing.state = normalized;
            existing.raw_state = raw_state;
            existing.host = (!chosen.host.is_empty()).then(|| chosen.host.clone());
            existing.version = (!chosen.version.is_empty()).then(|| chosen.version.clone());
            existing.identity_locked = false;
            existing.expected_id = None;
            existing.actual_id = None;

            if normalized == MachineTargetConnectionState::Connected {
                existing.freshness = DirectoryFreshness::Fresh;
                existing.since_ms = None;
                existing.why = None;
                existing.last_synced_at_ms = Some(now);
                if recovered {
                    existing.generation = existing.generation.saturating_add(1);
                }
                let terms = machine_terms_by_name
                    .remove(&chosen.name)
                    .unwrap_or_default();
                host.machine_terminals.insert(id.clone(), terms);
            } else {
                existing.freshness = DirectoryFreshness::Stale;
                existing.since_ms = since_from_core.or(existing.since_ms).or(Some(now));
                existing.why = chosen.why.clone();
                // Preserve pre-disconnect terminals so UI panes do not unmount while offline.
            }
        } else {
            let connected = normalized == MachineTargetConnectionState::Connected;
            let record = TrackedMachine {
                id: id.clone(),
                name: chosen.name.clone(),
                state: normalized,
                raw_state,
                freshness: if connected {
                    DirectoryFreshness::Fresh
                } else {
                    DirectoryFreshness::Stale
                },
                since_ms: if connected {
                    None
                } else {
                    since_from_core.or(Some(now))
                },
                why: if connected { None } else { chosen.why.clone() },
                host: (!chosen.host.is_empty()).then(|| chosen.host.clone()),
                version: (!chosen.version.is_empty()).then(|| chosen.version.clone()),
                generation: if connected { 1 } else { 0 },
                last_synced_at_ms: connected.then_some(now),
                identity_locked: false,
                expected_id: None,
                actual_id: None,
            };
            host.tracked_machines.insert(id.clone(), record);
            let terms = machine_terms_by_name
                .remove(&chosen.name)
                .unwrap_or_default();
            host.machine_terminals.insert(id, terms);
        }
    }

    // Prune removed non-locked machines while keeping identity-locked targets visible.
    let to_remove: Vec<String> = host
        .tracked_machines
        .iter()
        .filter(|(id, record)| !seen_ids.contains(*id) && !record.identity_locked)
        .map(|(id, _)| id.clone())
        .collect();
    for id in to_remove {
        host.tracked_machines.remove(&id);
        host.machine_terminals.remove(&id);
        host.name_bindings.retain(|name, bound_id| {
            let keep = bound_id != &id;
            if !keep {
                host.blocked_names.remove(name);
            }
            keep
        });
    }
}

pub(crate) fn project_core_terminal(term: &CoreTerminal) -> ProjectedTerminal {
    crate::terminal_directory::project_terminal(term)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_machine(id: &str, name: &str, state: MachineState) -> MachineView {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "name": name,
            "target": format!("ssh://{name}"),
            "host": format!("{name}.local"),
            "version": "1.0.0",
            "state": state.as_str(),
        }))
        .expect("machine view")
    }

    fn mk_proj_term(address: &str, name: &str) -> ProjectedTerminal {
        ProjectedTerminal {
            terminal_id: address.to_owned(),
            name: Some(name.to_owned()),
            title: name.to_owned(),
            state: "live".to_owned(),
            cwd: Some("/srv".to_owned()),
            exit_code: None,
            finished_at_ms: None,
            program: None,
            chat_hook: false,
            scratch: None,
        }
    }

    #[tokio::test]
    async fn stop_before_the_first_subscriber_keeps_the_watcher_from_starting() {
        let hub = EnvironmentProjectionHub::new();
        hub.stop().await;

        let streams = TerminalStreamManager::new(
            std::env::temp_dir().join(format!("sigo-env-stop-{}", Uuid::new_v4())),
            crate::core_probe::CoreConfig {
                source: sigo_protocol::environment::v1::CoreSourceKind::Explicit,
                sockets: vec![],
            },
        );
        hub.ensure_started(&streams, "env".to_owned()).await;
        assert!(hub.inner.watch_guard.lock().await.is_none());
    }

    #[test]
    fn machine_disconnect_preserves_stale_terminals_and_recovery_increments_only_recovered_generation()
     {
        let mut host = HostProjectionState {
            core_id: "host-1".to_owned(),
            core_name: "host".to_owned(),
            ..Default::default()
        };

        let mut terms = HashMap::from([
            ("alpha".to_owned(), vec![mk_proj_term("t1", "alpha-shell")]),
            ("beta".to_owned(), vec![mk_proj_term("t1", "beta-shell")]),
        ]);
        reconcile_host_machines(
            &mut host,
            &[
                mk_machine("machine-a", "alpha", MachineState::Connected),
                mk_machine("machine-b", "beta", MachineState::Connected),
            ],
            &mut terms,
            1_000,
        );
        assert_eq!(host.tracked_machines["machine-a"].generation, 1);
        assert_eq!(host.tracked_machines["machine-b"].generation, 1);

        // Drop alpha: alpha becomes unreachable + stale, keeps t1; beta unaffected.
        let mut terms_drop =
            HashMap::from([("beta".to_owned(), vec![mk_proj_term("t1", "beta-shell")])]);
        reconcile_host_machines(
            &mut host,
            &[
                mk_machine("machine-a", "alpha", MachineState::Unreachable),
                mk_machine("machine-b", "beta", MachineState::Connected),
            ],
            &mut terms_drop,
            2_000,
        );
        assert_eq!(
            host.tracked_machines["machine-a"].state,
            MachineTargetConnectionState::Unreachable
        );
        assert_eq!(
            host.tracked_machines["machine-a"].freshness,
            DirectoryFreshness::Stale
        );
        assert_eq!(host.machine_terminals["machine-a"].len(), 1);
        assert_eq!(host.machine_terminals["machine-a"][0].terminal_id, "t1");
        assert_eq!(host.tracked_machines["machine-b"].generation, 1);

        // Recover alpha with an additional terminal t2: alpha generation increments to 2, beta stays 1.
        let mut terms_back = HashMap::from([
            (
                "alpha".to_owned(),
                vec![
                    mk_proj_term("t1", "alpha-shell"),
                    mk_proj_term("t2", "alpha-extra"),
                ],
            ),
            ("beta".to_owned(), vec![mk_proj_term("t1", "beta-shell")]),
        ]);
        reconcile_host_machines(
            &mut host,
            &[
                mk_machine("machine-a", "alpha", MachineState::Connected),
                mk_machine("machine-b", "beta", MachineState::Connected),
            ],
            &mut terms_back,
            3_000,
        );
        assert_eq!(host.tracked_machines["machine-a"].generation, 2);
        assert_eq!(host.tracked_machines["machine-b"].generation, 1);
        assert_eq!(host.machine_terminals["machine-a"].len(), 2);
    }

    #[test]
    fn machine_identity_mismatch_locks_target_and_blocks_impostor_core() {
        let mut host = HostProjectionState {
            core_id: "host-1".to_owned(),
            core_name: "host".to_owned(),
            ..Default::default()
        };

        let mut terms = HashMap::from([
            ("alpha".to_owned(), vec![mk_proj_term("t1", "alpha-shell")]),
            ("beta".to_owned(), vec![mk_proj_term("t1", "beta-shell")]),
        ]);
        reconcile_host_machines(
            &mut host,
            &[
                mk_machine("machine-a", "alpha", MachineState::Connected),
                mk_machine("machine-b", "beta", MachineState::Connected),
            ],
            &mut terms,
            1_000,
        );

        // Same name "alpha" returns a different permanent ID "machine-a-new".
        let mut impostor_terms = HashMap::from([
            (
                "alpha".to_owned(),
                vec![
                    mk_proj_term("t1", "hijacked-shell"),
                    mk_proj_term("t9", "new-core-only"),
                ],
            ),
            ("beta".to_owned(), vec![mk_proj_term("t1", "beta-shell")]),
        ]);
        reconcile_host_machines(
            &mut host,
            &[
                mk_machine("machine-a-new", "alpha", MachineState::Connected),
                mk_machine("machine-b", "beta", MachineState::Connected),
            ],
            &mut impostor_terms,
            2_000,
        );

        let alpha = &host.tracked_machines["machine-a"];
        assert_eq!(alpha.state, MachineTargetConnectionState::IdentityMismatch);
        assert_eq!(alpha.freshness, DirectoryFreshness::Stale);
        assert_eq!(alpha.expected_id.as_deref(), Some("machine-a"));
        assert_eq!(alpha.actual_id.as_deref(), Some("machine-a-new"));
        assert!(!host.tracked_machines.contains_key("machine-a-new"));
        assert!(host.blocked_names.contains("alpha"));
        assert_eq!(host.machine_terminals["machine-a"].len(), 1);
        assert_eq!(
            host.machine_terminals["machine-a"][0].name.as_deref(),
            Some("alpha-shell")
        );
        assert_eq!(
            host.tracked_machines["machine-b"].state,
            MachineTargetConnectionState::Connected
        );
    }
}
