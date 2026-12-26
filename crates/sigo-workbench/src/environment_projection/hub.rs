use super::{
    Arc, BROADCAST_CAPACITY, BTreeMap, Clock, CoreSession, CoreStatePort, CoreTerminal,
    DirectoryFreshness, Duration, EnvironmentCaughtUp, EnvironmentDelta, EnvironmentExplainerReady,
    EnvironmentProjectionHub, EnvironmentProjectionHubInner, EnvironmentScopePort,
    EnvironmentSnapshot, EnvironmentSnapshotReason, EnvironmentStatusUpdate,
    EnvironmentTopicCursor, HISTORY_CAPACITY, HashMap, HashSet, ListDirectoryResponse,
    LocalCoreConnectionState, LocalCoreStatus, MachineView, Mutex, MutexExt, Notify,
    ProjectedTerminal, ProjectionHubState, RETRY_DELAY, SharedCoreFeedEvent, SharedFeedOrigin,
    StdMutex, StreamEnvironmentResponse, SystemClock, TaskTracker, TerminalListener,
    TerminalStreams, Uuid, VecDeque, broadcast, mpsc, project_core_terminal,
    stream_environment_response, watch,
};
use sigo_types::id::{CoreId, EnvironmentId, TerminalId};

impl EnvironmentProjectionHub {
    pub fn new(
        core_state: Arc<dyn CoreStatePort>,
        environment_scope: Arc<dyn EnvironmentScopePort>,
    ) -> Self {
        let (tx, _) = broadcast::channel(BROADCAST_CAPACITY);
        let (ready_tx, ready_rx) = watch::channel(false);
        let (shutdown_tx, _) = watch::channel(false);
        Self {
            inner: Arc::new(EnvironmentProjectionHubInner {
                core_state,
                environment_scope,
                tasks: TaskTracker::new(),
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
                terminal_listeners: StdMutex::new(Vec::new()),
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

    /// Sends a ready Explainer to the streams open now. It has no revision and is not recorded, so
    /// a stream that opens or resumes later does not see it.
    pub fn announce_explainer_ready(&self, ready: EnvironmentExplainerReady) {
        let _ = self.inner.tx.send(StreamEnvironmentResponse {
            event: Some(stream_environment_response::Event::ExplainerReady(ready)),
        });
    }

    pub(super) fn emit_feed_event(&self, event: &SharedCoreFeedEvent) {
        let mut listeners = self.inner.feed_listeners.lock_unpoisoned();
        listeners.retain(|tx| tx.send(event.clone()).is_ok());
        drop(listeners);
        self.inner
            .terminal_listeners
            .lock_unpoisoned()
            .retain(|listener| {
                if listener.hears(event) {
                    listener.tx.send(()).is_ok()
                } else {
                    !listener.tx.is_closed()
                }
            });
    }

    /// Says when the shared feed reports something about one terminal, for as long as the receiver is kept.
    pub fn terminal_changes(
        &self,
        core_id: &CoreId,
        terminal: &TerminalId,
    ) -> mpsc::UnboundedReceiver<()> {
        let (tx, rx) = mpsc::unbounded_channel();
        self.inner
            .terminal_listeners
            .lock_unpoisoned()
            .push(TerminalListener {
                core_id: core_id.to_owned(),
                terminal: terminal.to_owned(),
                tx,
            });
        rx
    }

    /// Subscribes to the shared single-connection core event feed (used by `AgentProjectionManager`
    /// so both Environment projection and Agent/Inbox/Layout projection share ONE `CoreSession` and
    /// ONE `events.subscribe` channel per `herdr-core`).
    pub async fn subscribe_core_feed(
        &self,
        streams: &TerminalStreams,
        environment_id: EnvironmentId,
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
        self.inner.tasks.spawn(async move {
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
        streams: &TerminalStreams,
        environment_id: &EnvironmentId,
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

        let name = self.inner.environment_scope.local_environment().await.name;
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
                suspended: Some(self.inner.core_state.is_suspended()),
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

        let snap = g.build_snapshot(environment_id, &name, EnvironmentSnapshotReason::Initial);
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
        streams: &TerminalStreams,
        environment_id: &EnvironmentId,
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
    pub async fn current_directory(
        &self,
        environment_id: &EnvironmentId,
        _name: &str,
    ) -> Option<ListDirectoryResponse> {
        let name = self.inner.environment_scope.local_environment().await.name;
        let g = self.inner.state.lock_unpoisoned();
        if !g.ready || g.hosts.is_empty() {
            return None;
        }
        let snap = g.build_snapshot(environment_id, &name, EnvironmentSnapshotReason::Initial);
        let mut dir = snap.directory?;
        environment_id.as_str().clone_into(&mut dir.environment_id);
        dir.name = name;
        Some(ListDirectoryResponse {
            directory: Some(dir),
        })
    }

    /// The local core that a machine belongs to and its name there, also when its identity changed.
    pub fn machine_route(&self, machine_id: &CoreId) -> Option<(CoreId, String)> {
        let state = self.inner.state.lock_unpoisoned();
        state.hosts.iter().find_map(|(core_id, host)| {
            let machine = host.tracked_machines.get(machine_id)?;
            Some((core_id.clone(), machine.name.clone()))
        })
    }

    /// Lets the next sync drop a machine that a person removed, although its identity was locked.
    pub fn unlock_removed_machine(&self, machine_id: &CoreId) {
        let mut state = self.inner.state.lock_unpoisoned();
        for host in state.hosts.values_mut() {
            if let Some(machine) = host.tracked_machines.get_mut(machine_id) {
                machine.identity_locked = false;
            }
        }
    }

    /// Marks one host core as `Stale` (`Syncing`) while keeping `local_core.state = Connected`
    /// and preserving all currently projected terminals/panes (ADR-0028, SIGO-259).
    pub(super) fn set_host_syncing(&self, core_id: &CoreId) {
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
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub async fn apply_manual_refresh(
        &self,
        streams: &TerminalStreams,
        core_id: &CoreId,
        core_name: &str,
        session: &CoreSession,
        terminals: &[CoreTerminal],
        machines: &[MachineView],
        environment_id: &EnvironmentId,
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
        )
        .await;
    }

    /// Merges a `terminal.list` backfill captured at `backfill_seq` without resurrecting
    /// terminals removed at `seq > backfill_seq` or overwriting newer concurrent event updates.
    pub(super) fn merge_backfill(
        &self,
        host_core_id: &CoreId,
        backfill_seq: u64,
        terminals: &[CoreTerminal],
    ) {
        let deltas = {
            let mut g = self.inner.state.lock_unpoisoned();
            let Some(host) = g.hosts.get_mut(host_core_id) else {
                return;
            };
            let mut local_upserts = Vec::new();
            let mut machine_upserts: HashMap<CoreId, Vec<ProjectedTerminal>> = HashMap::new();
            for term in terminals {
                if host
                    .removed_event_seqs
                    .get(term.address.as_str())
                    .is_some_and(|&removed_seq| removed_seq > backfill_seq)
                {
                    continue;
                }
                if host
                    .terminal_event_seqs
                    .get(term.address.as_str())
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
                    stripped_addr.clone_into(&mut cloned.address);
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
                    core_id: host_core_id.to_string(),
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
                    core_id: machine_id.into_inner(),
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
    pub async fn current_snapshot(
        &self,
        environment_id: &EnvironmentId,
        reason: EnvironmentSnapshotReason,
    ) -> Option<EnvironmentSnapshot> {
        let name = self.inner.environment_scope.local_environment().await.name;
        let g = self.inner.state.lock_unpoisoned();
        if !g.ready || g.hosts.is_empty() {
            return None;
        }
        Some(g.build_snapshot(environment_id, &name, reason))
    }

    /// Stops any active shared watcher task (called during daemon shutdown).
    pub async fn stop(&self) {
        self.inner.shutdown_tx.send_replace(true);
        self.inner.tasks.close();
        if let Some(handle) = self.inner.watch_guard.lock().await.take() {
            handle.abort();
        }
        let mut g = self.inner.state.lock_unpoisoned();
        g.hosts.clear();
        g.ready = false;
        self.inner.ready_tx.send_replace(false);
    }

    pub(super) async fn ensure_started(
        &self,
        streams: &TerminalStreams,
        environment_id: EnvironmentId,
    ) {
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
        *guard = Some(self.inner.tasks.spawn(async move {
            hub.run_supervisor(mgr, environment_id, shutdown_rx).await;
        }));
    }

    pub(super) async fn run_supervisor(
        &self,
        streams: TerminalStreams,
        environment_id: EnvironmentId,
        mut shutdown: watch::Receiver<bool>,
    ) {
        let mut selection_rx = self.inner.core_state.subscribe_selection_changes();
        let mut core_events = streams.subscribe_events();
        let mut active_watchers: HashMap<CoreId, tokio::task::JoinHandle<()>> = HashMap::new();

        loop {
            if *shutdown.borrow() {
                break;
            }
            let cores = streams.live_core_sessions().await;
            let live_ids: HashSet<CoreId> = cores.iter().map(|(id, _, _)| id.clone()).collect();

            // Abort watchers for cores that are no longer active.
            let stale_ids: Vec<CoreId> = active_watchers
                .keys()
                .filter(|id| {
                    !live_ids.contains(*id)
                        || active_watchers
                            .get(*id)
                            .is_some_and(tokio::task::JoinHandle::is_finished)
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
                                suspended: Some(self.inner.core_state.is_suspended()),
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
                    self.emit_feed_event(&SharedCoreFeedEvent::Removed { core_id: stale_id });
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
                let handle = self.inner.tasks.spawn(async move {
                    hub.watch_core(mgr, cid, socket_path, session, env_id, shutdown_child)
                        .await;
                });
                active_watchers.insert(core_id, handle);
            }

            let reconnect_base_ms = std::env::var("SIGO_CORE_RECONNECT_BASE_MS")
                .ok()
                .and_then(|v| v.trim().parse::<u64>().ok())
                .filter(|&v| v > 0)
                .unwrap_or(u64::try_from(RETRY_DELAY.as_millis()).unwrap_or(u64::MAX));

            // With active watchers, every wakeup is event-driven: watcher exit, core lifecycle
            // events, or explicit selection change. No periodic rescans while a healthy core is
            // watched. When no core is watched, OS filesystem events on the candidate socket
            // roots wake discovery; only when no watcher can be installed do we fall back to the
            // bounded reconnect retry (preserving older-core reconnect behavior).
            let has_active_watchers = !active_watchers.is_empty();
            let mut source_watch = (!has_active_watchers)
                .then(|| start_source_watch(self.inner.core_state.source_roots()))
                .flatten();
            let retry_allowed = !has_active_watchers && source_watch.is_none();
            let retry = tokio::time::sleep(Duration::from_millis(reconnect_base_ms));
            tokio::select! {
                _ = shutdown.wait_for(|&v| v) => break,
                () = self.inner.watcher_exited.notified() => {}
                _ = core_events.recv() => {}
                () = async {
                    match source_watch.as_mut() {
                        Some(watch) => {
                            let _ = watch.rx.recv().await;
                        }
                        None => std::future::pending::<()>().await,
                    }
                } => {}
                () = retry, if retry_allowed => {}
                changed = selection_rx.changed() => {
                    if changed.is_ok() {
                        let old_ids: Vec<CoreId> = {
                            let mut g = self.inner.state.lock_unpoisoned();
                            let ids: Vec<CoreId> = g.hosts.keys().cloned().collect();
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
                            self.emit_feed_event(&SharedCoreFeedEvent::Removed { core_id: id });
                        }
                    }
                }
            }
        }

        for (_, h) in active_watchers.drain() {
            h.abort();
        }
    }
}

struct SourceWatch {
    #[cfg(unix)]
    _handles: Vec<sigo_platform::fs_watch::FsWatch>,
    rx: mpsc::UnboundedReceiver<()>,
}

/// Watches candidate core socket directories for filesystem changes that can add or remove a
/// local core socket. Returns `None` when no roots exist or the platform watcher is unavailable.
#[cfg(unix)]
fn start_source_watch(roots: Vec<std::path::PathBuf>) -> Option<SourceWatch> {
    use sigo_platform::fs_watch::{
        FsEvent, FsEventSink, FsWatcherBackend, SystemFsWatcher, WatchScope,
    };

    if roots.is_empty() {
        return None;
    }
    let (tx, rx) = mpsc::unbounded_channel();
    let sink: FsEventSink = Arc::new(move |event| {
        let relevant = match &event {
            FsEvent::Overflow => true,
            FsEvent::Changed { path, .. } => {
                let name_match =
                    path.file_name()
                        .and_then(|name| name.to_str())
                        .is_some_and(|name| {
                            name.strip_suffix(".sock").is_some() || name.contains("herdr-core")
                        });
                name_match
                    || path
                        .components()
                        .any(|part| part.as_os_str() == "herdr-core")
            }
        };
        if relevant {
            let _ = tx.send(());
        }
    });
    let mut handles = Vec::new();
    for root in roots {
        let scope = WatchScope {
            root,
            excluded: Vec::new(),
        };
        if let Ok(handle) = SystemFsWatcher.watch(&scope, Arc::clone(&sink)) {
            handles.push(handle);
        }
    }
    if handles.is_empty() {
        None
    } else {
        Some(SourceWatch {
            _handles: handles,
            rx,
        })
    }
}

#[cfg(not(unix))]
fn start_source_watch(_roots: Vec<std::path::PathBuf>) -> Option<SourceWatch> {
    None
}
