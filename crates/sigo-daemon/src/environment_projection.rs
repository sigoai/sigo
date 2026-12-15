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

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use herdr_client::events::{CoreEventNotification, CoreEventType};
use herdr_client::session::CoreSession;
use herdr_client::types::{
    EventsSubscribeParams, MachineState, MachineView, Terminal as CoreTerminal, TerminalListParams,
    TerminalState,
};
use sigo_protocol::environment::v1::{
    DirectoryFreshness, EnvironmentDelta, EnvironmentDirectory, EnvironmentSnapshot,
    EnvironmentSnapshotReason, LocalCoreConnectionState, LocalCoreStatus,
    MachineTargetConnectionState, MachineTargetStatus, ProjectedCoreDirectory, ProjectedMachine,
    ProjectedTerminal, ProjectedTerminalScratch, StreamEnvironmentResponse,
    stream_environment_response,
};
use tokio::sync::{Mutex, broadcast, watch};
use uuid::Uuid;

use crate::streams::TerminalStreamManager;

const BROADCAST_CAPACITY: usize = 256;
const RETRY_DELAY: Duration = Duration::from_millis(250);
const IDENTITY_MISMATCH_WHY: &str =
    "Remote machine permanent identity changed; refused to bind the new core at the same address.";

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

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
    fn to_projected_machine(&self) -> ProjectedMachine {
        let state_str = if self.identity_locked {
            "identity_mismatch".to_owned()
        } else {
            self.raw_state.clone()
        };
        ProjectedMachine {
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

#[derive(Debug, Default)]
struct HostProjectionState {
    core_id: String,
    core_name: String,
    local_terminals: Vec<ProjectedTerminal>,
    name_bindings: HashMap<String, String>,
    blocked_names: HashSet<String>,
    tracked_machines: BTreeMap<String, TrackedMachine>,
    machine_terminals: HashMap<String, Vec<ProjectedTerminal>>,
}

struct ProjectionHubState {
    incarnation: String,
    generation: u64,
    revision: u64,
    synced_at_ms: i64,
    hosts: BTreeMap<String, HostProjectionState>,
    ready: bool,
}

impl ProjectionHubState {
    fn build_snapshot(
        &self,
        environment_id: &str,
        reason: EnvironmentSnapshotReason,
    ) -> EnvironmentSnapshot {
        let local_core = LocalCoreStatus {
            state: LocalCoreConnectionState::Connected as i32,
            generation: self.generation,
            freshness: DirectoryFreshness::Fresh as i32,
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
        for host in self.hosts.values() {
            cores.push(ProjectedCoreDirectory {
                core_id: host.core_id.clone(),
                name: host.core_name.clone(),
                machine: None,
                freshness: DirectoryFreshness::Fresh as i32,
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
                name: "This computer".to_owned(),
                freshness: DirectoryFreshness::Fresh as i32,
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
        Self {
            inner: Arc::new(EnvironmentProjectionHubInner {
                state: StdMutex::new(ProjectionHubState {
                    incarnation: Uuid::new_v4().to_string(),
                    generation: 1,
                    revision: 0,
                    synced_at_ms: 0,
                    hosts: BTreeMap::new(),
                    ready: false,
                }),
                tx,
                watch_guard: Mutex::new(None),
                ready_tx,
                ready_rx,
            }),
        }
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
        self.ensure_started(streams, environment_id.to_owned())
            .await;

        // Subscribe BEFORE reading the current snapshot so no intervening delta is missed.
        let rx = self.inner.tx.subscribe();

        if let Some(snap) =
            self.current_snapshot(environment_id, EnvironmentSnapshotReason::Initial)
        {
            return Some((snap, rx));
        }

        // Wait briefly for the first core sync to complete.
        let mut ready = self.inner.ready_rx.clone();
        let waited =
            tokio::time::timeout(Duration::from_secs(4), ready.wait_for(|&is_ready| is_ready))
                .await;
        if waited.is_err() {
            return None;
        }
        self.current_snapshot(environment_id, EnvironmentSnapshotReason::Initial)
            .map(|snap| (snap, rx))
    }

    /// Returns a fresh snapshot of the current projected state (e.g. after subscriber lag).
    pub fn current_snapshot(
        &self,
        environment_id: &str,
        reason: EnvironmentSnapshotReason,
    ) -> Option<EnvironmentSnapshot> {
        let g = self.inner.state.lock().expect("env projection lock");
        if !g.ready || g.hosts.is_empty() {
            return None;
        }
        Some(g.build_snapshot(environment_id, reason))
    }

    /// Stops any active shared watcher task (called during daemon shutdown).
    pub async fn stop(&self) {
        if let Some(handle) = self.inner.watch_guard.lock().await.take() {
            handle.abort();
        }
        let mut g = self.inner.state.lock().expect("env projection lock");
        g.hosts.clear();
        g.ready = false;
        let _ = self.inner.ready_tx.send(false);
    }

    async fn ensure_started(&self, streams: &TerminalStreamManager, environment_id: String) {
        let mut guard = self.inner.watch_guard.lock().await;
        if let Some(handle) = guard.as_ref()
            && !handle.is_finished()
        {
            return;
        }
        let hub = self.clone();
        let mgr = streams.clone();
        *guard = Some(tokio::spawn(async move {
            hub.run_supervisor(mgr, environment_id).await;
        }));
    }

    async fn run_supervisor(&self, streams: TerminalStreamManager, environment_id: String) {
        let mut selection_rx = streams.core_manager().subscribe_selection_changes();
        let mut active_watchers: HashMap<String, tokio::task::JoinHandle<()>> = HashMap::new();

        loop {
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
                let mut g = self.inner.state.lock().expect("env projection lock");
                g.hosts.remove(&stale_id);
                if g.hosts.is_empty() {
                    g.ready = false;
                    let _ = self.inner.ready_tx.send(false);
                }
            }

            // Spawn one shared watcher per active core control session.
            for (core_id, _socket, session) in cores {
                if active_watchers.contains_key(&core_id) {
                    continue;
                }
                let hub = self.clone();
                let mgr = streams.clone();
                let env_id = environment_id.clone();
                let cid = core_id.clone();
                let handle = tokio::spawn(async move {
                    hub.watch_core(mgr, cid, session, env_id).await;
                });
                active_watchers.insert(core_id, handle);
            }

            let wait = if active_watchers.is_empty() {
                RETRY_DELAY
            } else {
                Duration::from_secs(2)
            };

            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                changed = selection_rx.changed() => {
                    if changed.is_ok() {
                        for (_, h) in active_watchers.drain() {
                            h.abort();
                        }
                        let mut g = self.inner.state.lock().expect("env projection lock");
                        g.hosts.clear();
                        g.ready = false;
                        g.generation = g.generation.saturating_add(1);
                        let _ = self.inner.ready_tx.send(false);
                    }
                }
            }
        }
    }

    async fn watch_core(
        &self,
        streams: TerminalStreamManager,
        core_id: String,
        session: CoreSession,
        environment_id: String,
    ) {
        let core_name = session.core_name().unwrap_or("").to_owned();
        let machines = session
            .machine_list()
            .await
            .map(|r| r.machines)
            .unwrap_or_default();

        match session
            .subscribe_events(
                EventsSubscribeParams::default(),
                Some(Duration::from_secs(3)),
            )
            .await
        {
            Ok(mut sub) => {
                let initial_terminals = sub.initial().terminals.clone();
                self.apply_full_host_sync(
                    &streams,
                    &core_id,
                    &core_name,
                    &initial_terminals,
                    &machines,
                    &environment_id,
                    EnvironmentSnapshotReason::Initial,
                );

                while let Some(res) = sub.next_event().await {
                    match res {
                        Ok(CoreEventNotification::Heartbeat)
                        | Ok(CoreEventNotification::Unknown { .. }) => {}
                        Ok(CoreEventNotification::Missed { terminals, .. }) => {
                            let latest_machines = session
                                .machine_list()
                                .await
                                .map(|r| r.machines)
                                .unwrap_or_default();
                            self.apply_full_host_sync(
                                &streams,
                                &core_id,
                                &core_name,
                                &terminals,
                                &latest_machines,
                                &environment_id,
                                EnvironmentSnapshotReason::Missed,
                            );
                        }
                        Ok(CoreEventNotification::Event {
                            event_type,
                            terminal,
                            data,
                            ..
                        }) => {
                            self.apply_terminal_event(
                                &session, &core_id, event_type, terminal, data,
                            )
                            .await;
                        }
                        Err(_) => break,
                    }
                }
                sub.close();
            }
            Err(_) => {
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
                        &list.terminals,
                        &machines,
                        &environment_id,
                        EnvironmentSnapshotReason::Initial,
                    );
                }
                while session.is_open() {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn apply_full_host_sync(
        &self,
        streams: &TerminalStreamManager,
        core_id: &str,
        core_name: &str,
        terminals: &[CoreTerminal],
        machines: &[MachineView],
        environment_id: &str,
        reason: EnvironmentSnapshotReason,
    ) {
        let now = now_unix_ms();
        let (blocked_names, snapshot) = {
            let mut g = self.inner.state.lock().expect("env projection lock");
            let host = g
                .hosts
                .entry(core_id.to_owned())
                .or_insert_with(|| HostProjectionState {
                    core_id: core_id.to_owned(),
                    core_name: core_name.to_owned(),
                    ..Default::default()
                });
            host.core_name = core_name.to_owned();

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

            g.synced_at_ms = now;
            g.revision = g.revision.saturating_add(1);
            g.ready = true;
            let snap = g.build_snapshot(environment_id, reason);
            (blocked, snap)
        };

        streams.set_blocked_machines(core_id, blocked_names);
        let _ = self.inner.ready_tx.send(true);
        let _ = self.inner.tx.send(StreamEnvironmentResponse {
            event: Some(stream_environment_response::Event::Snapshot(snapshot)),
        });
    }

    async fn apply_terminal_event(
        &self,
        session: &CoreSession,
        host_core_id: &str,
        event_type: CoreEventType,
        terminal: String,
        data: serde_json::Value,
    ) {
        if terminal.is_empty() {
            return;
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
            return;
        }

        // Resolve target core_id & stripped address, dropping events for blocked/mismatched machines.
        let (target_core_id, stripped_addr, is_machine) =
            if let Some((machine_name, addr)) = terminal.split_once('/') {
                if machine_name.is_empty() || addr.is_empty() {
                    return;
                }
                let resolved = {
                    let g = self.inner.state.lock().expect("env projection lock");
                    let Some(host) = g.hosts.get(host_core_id) else {
                        return;
                    };
                    if host.blocked_names.contains(machine_name) {
                        return;
                    }
                    host.name_bindings.get(machine_name).cloned()
                };
                let Some(machine_id) = resolved else {
                    return;
                };
                (machine_id, addr.to_owned(), true)
            } else {
                (host_core_id.to_owned(), terminal.clone(), false)
            };

        if matches!(event_type, CoreEventType::Removed) {
            let delta = {
                let mut g = self.inner.state.lock().expect("env projection lock");
                if let Some(host) = g.hosts.get_mut(host_core_id) {
                    if is_machine {
                        if let Some(list) = host.machine_terminals.get_mut(&target_core_id) {
                            list.retain(|t| t.address != stripped_addr);
                        }
                    } else {
                        host.local_terminals.retain(|t| t.address != stripped_addr);
                    }
                }
                g.revision = g.revision.saturating_add(1);
                EnvironmentDelta {
                    revision: g.revision,
                    generation: g.generation,
                    core_id: target_core_id,
                    upserts: Vec::new(),
                    removes: vec![stripped_addr],
                    core: None,
                    remove_core: false,
                    freshness: DirectoryFreshness::Fresh as i32,
                }
            };
            let _ = self.inner.tx.send(StreamEnvironmentResponse {
                event: Some(stream_environment_response::Event::Delta(delta)),
            });
            return;
        }

        // Prefer event payload for `Created` (zero extra RPCs); otherwise backfill via `terminal.get`
        // (NEVER `terminal.list`, preserving zero steady-state full-catalog reads).
        let fetched = if matches!(event_type, CoreEventType::Created)
            && let Ok(mut parsed) = serde_json::from_value::<CoreTerminal>(data)
        {
            parsed.address = stripped_addr.clone();
            Some(project_core_terminal(&parsed))
        } else {
            match session.terminal_get(&terminal).await {
                Ok(mut term) => {
                    term.address = stripped_addr.clone();
                    Some(project_core_terminal(&term))
                }
                Err(herdr_client::error::CoreError::Rpc(rpc)) if rpc.is_not_found() => None,
                Err(_) => return,
            }
        };

        let delta = {
            let mut g = self.inner.state.lock().expect("env projection lock");
            let Some(host) = g.hosts.get_mut(host_core_id) else {
                return;
            };
            let list = if is_machine {
                host.machine_terminals
                    .entry(target_core_id.clone())
                    .or_default()
            } else {
                &mut host.local_terminals
            };

            let (upserts, removes) = if let Some(proj) = fetched {
                if let Some(existing) = list.iter_mut().find(|t| t.address == stripped_addr) {
                    *existing = proj.clone();
                } else {
                    list.push(proj.clone());
                }
                (vec![proj], Vec::new())
            } else {
                list.retain(|t| t.address != stripped_addr);
                (Vec::new(), vec![stripped_addr])
            };

            g.revision = g.revision.saturating_add(1);
            EnvironmentDelta {
                revision: g.revision,
                generation: g.generation,
                core_id: target_core_id,
                upserts,
                removes,
                core: None,
                remove_core: false,
                freshness: DirectoryFreshness::Fresh as i32,
            }
        };

        let _ = self.inner.tx.send(StreamEnvironmentResponse {
            event: Some(stream_environment_response::Event::Delta(delta)),
        });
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
    let state = match term.state {
        TerminalState::Live => "live",
        _ => "finished",
    };
    let name = term
        .name
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let cwd = (!term.cwd.is_empty()).then(|| term.cwd.clone());
    let scratch = term
        .labels
        .get("sigo.scratch")
        .filter(|root| !root.is_empty() && root.len() <= 4096)
        .map(|root| {
            let foreground_busy = if term.state != TerminalState::Live {
                Some(false)
            } else if let Some(ref fg) = term.foreground {
                if let Some(root_pid) = term.pid
                    && fg.pid > 0
                {
                    Some(fg.pid as u32 != root_pid)
                } else if !fg.argv.is_empty() && !term.argv.is_empty() {
                    Some(fg.argv != term.argv)
                } else {
                    Some(false)
                }
            } else {
                Some(false)
            };
            ProjectedTerminalScratch {
                root: root.clone(),
                foreground_busy,
            }
        });
    let chat_hook = term
        .labels
        .get("sigo.codex-chat")
        .is_some_and(|v| !v.is_empty())
        || term
            .labels
            .get("sigo.chat-bridge")
            .is_some_and(|v| !v.is_empty());
    ProjectedTerminal {
        address: term.address.clone(),
        name,
        title: term.title.clone(),
        state: state.to_owned(),
        cwd,
        exit_code: term.exit_code,
        finished_at_ms: term.finished_ms.map(|v| v as i64),
        program: None,
        chat_hook,
        scratch,
    }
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
            address: address.to_owned(),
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
        assert_eq!(host.machine_terminals["machine-a"][0].address, "t1");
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
