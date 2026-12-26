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

use sigo_types::id::{CoreId, EnvironmentId};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use herdr_client::events::{CoreEventNotification, CoreEventType};
use herdr_client::session::CoreSession;
use herdr_client::types::{
    EventsSubscribeParams, MachineState, MachineView, Terminal as CoreTerminal, TerminalListParams,
};
use sigo_protocol::environment::v1::{
    EnvironmentCaughtUp, EnvironmentDelta, EnvironmentExplainerReady, EnvironmentSnapshot,
    EnvironmentSnapshotReason, EnvironmentStatusUpdate, EnvironmentTopicCursor,
    MachineTargetConnectionState, MachineTargetStatus, StreamEnvironmentResponse,
    stream_environment_response,
};
use sigo_protocol::terminals::v1::{
    DirectoryFreshness, EnvironmentDirectory, ListDirectoryResponse, LocalCoreConnectionState,
    LocalCoreStatus, ProjectedCoreDirectory, ProjectedMachineTarget, ProjectedTerminal,
};
use sigo_terminal_streams::TerminalStreams;
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::{Mutex, Notify, broadcast, mpsc, watch};
use tokio_util::task::TaskTracker;
use uuid::Uuid;

use crate::config::{CoreStatePort, EnvironmentScopePort};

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
        core_id: CoreId,
        core_name: Option<String>,
        session: CoreSession,
        seq: u64,
        terminals: Vec<CoreTerminal>,
        machines: Vec<MachineView>,
        /// Connected, non-blocked machine target IDs after reconciliation.
        machine_ids: Vec<CoreId>,
        origin: SharedFeedOrigin,
    },
    Event {
        core_id: CoreId,
        session: CoreSession,
        seq: u64,
        event_type: CoreEventType,
        terminal: String,
        /// Full `CoreTerminal` already parsed/fetched by `EnvironmentProjectionHub`, avoiding
        /// a second `terminal.get` RPC on the shared control session.
        prefetched: Option<Box<CoreTerminal>>,
    },
    Removed {
        core_id: CoreId,
    },
}

/// Somebody who follows one terminal.
struct TerminalListener {
    core_id: CoreId,
    terminal: String,
    tx: mpsc::UnboundedSender<()>,
}

impl TerminalListener {
    /// A new snapshot or a lost core may change anything.
    fn hears(&self, event: &SharedCoreFeedEvent) -> bool {
        match event {
            SharedCoreFeedEvent::Event {
                core_id, terminal, ..
            } => *core_id == self.core_id && *terminal == self.terminal,
            SharedCoreFeedEvent::Snapshot { core_id, .. }
            | SharedCoreFeedEvent::Removed { core_id } => *core_id == self.core_id,
        }
    }
}

const BROADCAST_CAPACITY: usize = 256;
const HISTORY_CAPACITY: usize = 64;
const RETRY_DELAY: Duration = Duration::from_millis(250);
const IDENTITY_MISMATCH_WHY: &str =
    "Remote machine permanent identity changed; refused to bind the new core at the same address.";

#[derive(Debug, Clone)]
struct TrackedMachine {
    id: CoreId,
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
    expected_id: Option<CoreId>,
    actual_id: Option<CoreId>,
}

impl TrackedMachine {
    fn to_projected_machine(&self) -> ProjectedMachineTarget {
        let state_str = if self.identity_locked {
            "identity_mismatch".to_owned()
        } else {
            self.raw_state.clone()
        };
        ProjectedMachineTarget {
            id: self.id.to_string(),
            name: self.name.clone(),
            state: state_str,
            raw_state: Some(self.raw_state.clone()),
            since_ms: self.since_ms,
            why: self.why.clone(),
            host: self.host.clone(),
            version: self.version.clone(),
            generation: Some(self.generation),
            last_synced_at_ms: self.last_synced_at_ms,
            expected_id: self.expected_id.as_ref().map(ToString::to_string),
            actual_id: self.actual_id.as_ref().map(ToString::to_string),
        }
    }

    fn to_machine_status(&self, source_core_id: &CoreId) -> MachineTargetStatus {
        MachineTargetStatus {
            id: self.id.to_string(),
            name: self.name.clone(),
            source_core_id: source_core_id.to_string(),
            state: self.state as i32,
            raw_state: Some(self.raw_state.clone()),
            freshness: self.freshness as i32,
            since_ms: self.since_ms,
            why: self.why.clone(),
            host: self.host.clone(),
            version: self.version.clone(),
            generation: Some(self.generation),
            last_synced_at_ms: self.last_synced_at_ms,
            expected_id: self.expected_id.as_ref().map(ToString::to_string),
            actual_id: self.actual_id.as_ref().map(ToString::to_string),
        }
    }
}

struct CachedHostFeedSnapshot {
    core_id: CoreId,
    core_name: Option<String>,
    session: CoreSession,
    seq: u64,
    terminals: Vec<CoreTerminal>,
    machines: Vec<MachineView>,
    machine_ids: Vec<CoreId>,
}

struct HostProjectionState {
    core_id: CoreId,
    core_name: String,
    freshness: DirectoryFreshness,
    local_terminals: Vec<ProjectedTerminal>,
    name_bindings: HashMap<String, CoreId>,
    blocked_names: HashSet<String>,
    tracked_machines: BTreeMap<CoreId, TrackedMachine>,
    machine_terminals: HashMap<CoreId, Vec<ProjectedTerminal>>,
    terminal_event_seqs: HashMap<String, u64>,
    removed_event_seqs: HashMap<String, u64>,
    last_feed_snapshot: Option<CachedHostFeedSnapshot>,
}
impl HostProjectionState {
    fn new(core_id: CoreId, core_name: String) -> Self {
        Self {
            core_id,
            core_name,
            freshness: DirectoryFreshness::Fresh,
            local_terminals: Default::default(),
            name_bindings: Default::default(),
            blocked_names: Default::default(),
            tracked_machines: Default::default(),
            machine_terminals: Default::default(),
            terminal_event_seqs: Default::default(),
            removed_event_seqs: Default::default(),
            last_feed_snapshot: Default::default(),
        }
    }
}

struct ProjectionHubState {
    incarnation: String,
    generation: u64,
    revision: u64,
    synced_at_ms: i64,
    hosts: BTreeMap<CoreId, HostProjectionState>,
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
        environment_id: &EnvironmentId,
        environment_name: &str,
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
                core_id: host.core_id.to_string(),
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
                    core_id: tracked.id.to_string(),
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
                environment_id: environment_id.to_string(),
                name: environment_name.to_owned(),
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
    core_state: Arc<dyn CoreStatePort>,
    environment_scope: Arc<dyn EnvironmentScopePort>,
    tasks: TaskTracker,
    state: StdMutex<ProjectionHubState>,
    tx: broadcast::Sender<StreamEnvironmentResponse>,
    watch_guard: Mutex<Option<tokio::task::JoinHandle<()>>>,
    shutdown_tx: watch::Sender<bool>,
    watcher_exited: Notify,
    feed_listeners: StdMutex<Vec<mpsc::UnboundedSender<SharedCoreFeedEvent>>>,
    terminal_listeners: StdMutex<Vec<TerminalListener>>,
    ready_tx: watch::Sender<bool>,
    ready_rx: watch::Receiver<bool>,
}

mod hub;
mod machines;
mod watch_core;

#[cfg(test)]
mod tests;

use machines::{project_core_terminal, reconcile_host_machines};
