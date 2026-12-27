//! `TerminalStreams` service handle: lifecycle, core routing, stream opening, and ptracking.

use sigo_types::id::{CoreId, DaemonId, EnvironmentId, StreamId, TerminalId};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use herdr_client::session::{AttachFrame, CoreSession, CoreTerminalChannel};
use herdr_client::types::{MachineState, TerminalAttachParams};
use sigo_records::records::{TerminalGrid, TerminalReference, TerminalResumeCursor, UnmountReason};
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::{Mutex, Notify, broadcast, oneshot, watch};
use tokio_util::task::TaskTracker;

use crate::config::{Config, CoreHostPort, resolve_local_environment_id};
use crate::connection_pool::CoreConnectionPool;
use crate::control::{ControlRegistry, Departure, PtyInstance, TerminalControl, ViewerId};
use crate::cursor::decode_cursor_id;
use crate::events::CoreStreamEvent;
use crate::resume_ring::{RESUME_RING_CAPACITY, ResumeRing};
use crate::stream::{SharedTerminalStream, StreamInnerState};
use crate::terminal_images::MachineLandingTarget;
use crate::tracer::LatencyTracer;
use crate::util::is_not_found_or_finished;

/// Detached streams keep draining and retaining their 256 KiB resume ring for 30 seconds.
const DETACH_GRACE: Duration = Duration::from_secs(30);

/// Output history that a fresh stream asks of core: what a client keeps for a terminal in view.
/// Core 0.1.23 holds less, about 2,600 lines.
const HISTORY_LINES: u64 = 10_000;

/// How long a new stream waits for its first mount rather than drop history it has not read.
const HISTORY_DELIVERY: Duration = Duration::from_secs(5);

/// Maximum concurrent retained resumable streams per daemon (matches TS `terminal-replay.ts`).
const MAX_STREAMS: usize = 128;

/// Handles `herdr-core` sessions, shared resumable terminal streams, control leases, and handoff.
#[derive(Clone)]
pub struct TerminalStreams {
    pub(crate) inner: Arc<TerminalStreamsInner>,
}

pub(crate) struct TerminalStreamsInner {
    pub(crate) state_dir: PathBuf,
    environment_id: Arc<tokio::sync::OnceCell<EnvironmentId>>,
    host: Arc<dyn CoreHostPort>,
    pub(crate) blocked_machines: StdMutex<HashMap<CoreId, HashSet<String>>>,
    pub(crate) daemon_id: StdMutex<DaemonId>,
    pub(crate) generation: AtomicU64,
    pub(crate) next_viewer_id: AtomicU64,
    pub(crate) next_channel_session_id: AtomicU64,
    pub(crate) cores: CoreConnectionPool,
    pub(crate) streams: Mutex<HashMap<StreamId, Arc<SharedTerminalStream>>>,
    pub(crate) controls: Arc<ControlRegistry>,
    pub(crate) on_device_observe: StdMutex<Option<DeviceObserveCallback>>,
    pub(crate) tracer: Arc<LatencyTracer>,
    pub(crate) events: broadcast::Sender<CoreStreamEvent>,
    pub(crate) tasks: TaskTracker,
}

/// Callback invoked whenever a Trusted device mounts/observes a `(core_id, address)` terminal.
pub type DeviceObserveCallback = Arc<dyn Fn(&CoreId, &TerminalId) + Send + Sync>;

/// The resume cursor stores the first eight UUID bytes as 16 ASCII hex digits.
#[expect(
    clippy::expect_used,
    reason = "The generated hex key is always a valid daemon or stream ID"
)]
fn new_stream_key<T: std::str::FromStr<Err = sigo_types::id::IdError>>() -> T {
    uuid::Uuid::new_v4().simple().to_string()[..16]
        .parse()
        .expect("valid resume cursor key")
}

#[cfg(unix)]
async fn may_be_open(socket: &Path) -> bool {
    let connected = tokio::net::UnixStream::connect(socket).await;
    !connected.is_err_and(|error| {
        matches!(
            error.kind(),
            std::io::ErrorKind::NotFound
                | std::io::ErrorKind::ConnectionRefused
                // The path is too long for a socket, so nothing can listen there either.
                | std::io::ErrorKind::InvalidInput
        )
    })
}

#[cfg(not(unix))]
async fn may_be_open(_socket: &Path) -> bool {
    true
}

impl TerminalStreams {
    pub fn new(config: Config, host: Arc<dyn CoreHostPort>) -> Self {
        let daemon_id = new_stream_key();
        let (events, _) = broadcast::channel(128);
        let tasks = TaskTracker::new();
        let cores = CoreConnectionPool::spawn(Arc::clone(&host), tasks.clone(), events.clone());
        let controls = ControlRegistry::new(tasks.clone(), config.state_dir.clone());
        Self {
            inner: Arc::new(TerminalStreamsInner {
                state_dir: config.state_dir,
                environment_id: Arc::new(tokio::sync::OnceCell::new()),
                host,
                blocked_machines: StdMutex::new(HashMap::new()),
                daemon_id: StdMutex::new(daemon_id),
                generation: AtomicU64::new(1),
                next_viewer_id: AtomicU64::new(1),
                next_channel_session_id: AtomicU64::new(1),
                cores,
                streams: Mutex::new(HashMap::new()),
                controls: Arc::new(controls),
                on_device_observe: StdMutex::new(None),
                tracer: Arc::new(LatencyTracer::from_env()),
                events,
                tasks,
            }),
        }
    }

    pub fn with_tracer(self, tracer: Arc<LatencyTracer>) -> Self {
        let (events, _) = broadcast::channel(128);
        let tasks = TaskTracker::new();
        let cores =
            CoreConnectionPool::spawn(Arc::clone(&self.inner.host), tasks.clone(), events.clone());
        let controls = ControlRegistry::new(tasks.clone(), self.inner.state_dir.clone());
        Self {
            inner: Arc::new(TerminalStreamsInner {
                state_dir: self.inner.state_dir.clone(),
                environment_id: Arc::clone(&self.inner.environment_id),
                host: Arc::clone(&self.inner.host),
                blocked_machines: StdMutex::new(HashMap::new()),
                daemon_id: StdMutex::new(self.daemon_id()),
                generation: AtomicU64::new(self.generation()),
                next_viewer_id: AtomicU64::new(1),
                next_channel_session_id: AtomicU64::new(1),
                cores,
                streams: Mutex::new(HashMap::new()),
                controls: Arc::new(controls),
                on_device_observe: StdMutex::new(None),
                tracer,
                events,
                tasks,
            }),
        }
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<CoreStreamEvent> {
        self.inner.events.subscribe()
    }

    pub(crate) fn emit_stream_closed(&self, stream_id: &StreamId) {
        let _ = self.inner.events.send(CoreStreamEvent::StreamClosed {
            stream_id: stream_id.to_owned(),
            at: SystemClock.now(),
        });
    }

    pub fn set_blocked_machines(&self, host_core_id: &CoreId, names: HashSet<String>) {
        let mut guard = self.inner.blocked_machines.lock_unpoisoned();
        if names.is_empty() {
            guard.remove(host_core_id);
        } else {
            guard.insert(host_core_id.to_owned(), names);
        }
    }

    pub fn is_machine_blocked(&self, host_core_id: &CoreId, machine_name: &str) -> bool {
        self.inner
            .blocked_machines
            .lock_unpoisoned()
            .get(host_core_id)
            .is_some_and(|set| set.contains(machine_name))
    }

    pub fn tracer(&self) -> &Arc<LatencyTracer> {
        &self.inner.tracer
    }

    /// Registers a hook called whenever a Trusted device mounts/observes a terminal (used by
    /// Desktop handoff to clear a handoff card once opened on another device).
    pub fn set_on_device_observe(&self, callback: DeviceObserveCallback) {
        *self.inner.on_device_observe.lock_unpoisoned() = Some(callback);
    }

    /// Returns `true` while any Trusted device has a visible mount observing `(core_id, address)`
    /// (suppresses push notifications for actively viewed terminals).
    pub async fn is_observed_by_device(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        address: &TerminalId,
    ) -> bool {
        let key = TerminalReference {
            environment_id: environment_id.to_string().into(),
            core_id: core_id.to_string().into(),
            address: address.to_string().into(),
        };
        let Some(group) = self.inner.controls.get(&key) else {
            return false;
        };
        group.is_observed_by_device().await
    }

    pub fn daemon_id(&self) -> DaemonId {
        self.inner.daemon_id.lock_unpoisoned().clone()
    }

    pub fn generation(&self) -> u64 {
        self.inner.generation.load(Ordering::Acquire)
    }

    pub async fn local_environment_id(&self) -> EnvironmentId {
        self.inner
            .environment_id
            .get_or_init(|| resolve_local_environment_id(&self.inner.state_dir))
            .await
            .clone()
    }

    pub async fn live_core_sessions(&self) -> Vec<(CoreId, PathBuf, CoreSession)> {
        self.refresh_cores().await
    }

    /// Whether a core may run here. Only a socket that is missing or that nobody listens on proves
    /// that its core does not: one that does not answer may still have terminals.
    pub async fn is_core_running(&self) -> bool {
        for socket in self.inner.host.resolved_sockets() {
            if may_be_open(&socket).await {
                return true;
            }
        }
        false
    }

    /// Ensures live `CoreSession` connections for configured, selected, or discovered `herdr-core` sockets.
    async fn refresh_cores(&self) -> Vec<(CoreId, PathBuf, CoreSession)> {
        self.inner.cores.live_control().await
    }

    pub async fn find_core_session(&self, core_id: &CoreId) -> Option<(PathBuf, CoreSession)> {
        self.find_core(core_id).await
    }

    pub(crate) async fn find_core(&self, core_id: &CoreId) -> Option<(PathBuf, CoreSession)> {
        self.inner.cores.find_control(core_id).await
    }

    pub(crate) async fn terminal_session_for(
        &self,
        core_id: &CoreId,
        socket_path: &Path,
    ) -> Option<CoreSession> {
        self.inner
            .cores
            .terminal_session(core_id, socket_path)
            .await
    }

    pub(crate) async fn resolve_terminal_target(
        &self,
        reference: &TerminalReference,
    ) -> Option<(PathBuf, CoreSession, String, Option<MachineLandingTarget>)> {
        let core_id = reference.core_id.try_id().ok()?;
        if let Some((path, _control)) = self.find_core(&core_id).await {
            let session = self.terminal_session_for(&core_id, &path).await?;
            return Some((path, session, reference.address.to_string(), None));
        }
        let cores = self.refresh_cores().await;
        for (host_core_id, socket_path, control_session) in cores {
            let Ok(machines) = control_session.machine_list().await else {
                continue;
            };
            for machine in machines.machines {
                if machine.id == core_id.as_str()
                    && machine.state == MachineState::Connected
                    && !machine.name.is_empty()
                    && !self.is_machine_blocked(&host_core_id, &machine.name)
                {
                    let session = self
                        .terminal_session_for(&host_core_id, &socket_path)
                        .await?;
                    let routed = format!("{}/{}", machine.name, reference.address);
                    return Some((
                        socket_path,
                        session,
                        routed,
                        Some(MachineLandingTarget {
                            host_core_id,
                            machine_name: machine.name,
                        }),
                    ));
                }
            }
        }
        None
    }

    /// Returns true when `(core_id, address)` addresses an `hc machine` target rather than a local
    /// `herdr-core` terminal.
    pub async fn is_machine_target(&self, core_id: &CoreId, address: &TerminalId) -> bool {
        if address.as_str().contains('/') {
            return true;
        }
        let cores = self.refresh_cores().await;
        if cores.iter().any(|(id, _, _)| id == core_id) {
            return false;
        }
        for (_, _, control_session) in cores {
            let Ok(machines) = control_session.machine_list().await else {
                continue;
            };
            if machines.machines.iter().any(|m| m.id == core_id.as_str()) {
                return true;
            }
        }
        false
    }

    pub(crate) async fn open_or_resume_stream(
        &self,
        reference: &TerminalReference,
        resume_scope: &str,
        cursor: Option<&TerminalResumeCursor>,
        screen_only: bool,
        grid: TerminalGrid,
    ) -> Result<(Arc<SharedTerminalStream>, u64, bool), UnmountReason> {
        if reference.environment_id.as_str() != self.local_environment_id().await.as_str() {
            return Err(UnmountReason::TerminalUnavailable);
        }

        let current_daemon_id = self.daemon_id();
        let decoded = cursor.and_then(|c| decode_cursor_id(&c.id));
        let same_daemon = decoded
            .as_ref()
            .is_some_and(|d| d.daemon_id == current_daemon_id);

        // 1. Check if we can seamlessly resume an existing (or adopted!) stream without snapshot.
        if let Some(cur) = cursor {
            let lookup_id = decoded
                .as_ref()
                .filter(|_| same_daemon)
                .map_or(cur.id.as_str(), |d| d.stream_id.as_str());
            let existing = self.inner.streams.lock().await.get(lookup_id).cloned();
            if let Some(stream) = existing {
                let can_resume = {
                    let g = stream.state.lock_unpoisoned();
                    !g.closed
                        && stream.resume_scope == resume_scope
                        && stream.reference == *reference
                        && g.ring.can_resume(cur.offset)
                        && decoded
                            .as_ref()
                            .and_then(|d| d.pty)
                            .is_none_or(|(p, c)| g.pty_pid == Some(p) && g.pty_created_ms == c)
                };
                if can_resume {
                    return Ok((stream, cur.offset, false));
                }
                // Evict stale detached stream for the same terminal and scope when cursor fell out of ring.
                if stream.is_detached()
                    && stream.resume_scope == resume_scope
                    && stream.reference == *reference
                {
                    self.inner.streams.lock().await.remove(&stream.stream_id);
                    self.emit_stream_closed(&stream.stream_id);
                    stream.close_and_drop_reader().await;
                }
            }
        }

        // 2. Open a fresh observing channel from `herdr-core` (local core or `hc machine` target).
        let (socket_path, session, routed_address, machine) = self
            .resolve_terminal_target(reference)
            .await
            .ok_or(UnmountReason::CoreUnavailable)?;

        let params = observing_attach(routed_address.clone(), grid, screen_only);

        let channel = session
            .attach_terminal(params, Some(Duration::from_secs(5)))
            .await
            .map_err(|err| {
                if is_not_found_or_finished(&err) {
                    UnmountReason::TerminalUnavailable
                } else {
                    UnmountReason::CoreUnavailable
                }
            })?;

        let term_pid = channel.terminal().pid;
        let term_created = channel.terminal().created_ms;
        let term_cols = channel.terminal().cols;
        let term_rows = channel.terminal().rows;
        let mut ring = ResumeRing::new(RESUME_RING_CAPACITY);
        if term_cols > 0 && term_rows > 0 {
            ring.record_size(TerminalGrid {
                cols: term_cols,
                rows: term_rows,
            });
        }

        let stream_id: StreamId = new_stream_key();
        let shared = self.spawn_shared_stream(
            stream_id.clone(),
            resume_scope.to_owned(),
            reference.clone(),
            socket_path,
            session,
            routed_address,
            machine,
            channel,
            ring,
            term_pid,
            term_created,
            term_cols,
            term_rows,
            Some(0),
        );

        // Enforce `MAX_STREAMS` cap by evicting a detached stream if needed.
        {
            let mut map = self.inner.streams.lock().await;
            if map.len() >= MAX_STREAMS {
                let victim = map
                    .iter()
                    .find(|(_, s)| s.is_detached())
                    .map(|(k, v)| (k.clone(), Arc::clone(v)));
                if let Some((key, old)) = victim {
                    map.remove(&key);
                    drop(map);
                    self.emit_stream_closed(&key);
                    self.inner.tasks.spawn(async move {
                        old.close_and_drop_reader().await;
                    });
                    map = self.inner.streams.lock().await;
                }
            }
            if map.len() < MAX_STREAMS {
                map.insert(stream_id, Arc::clone(&shared));
            }
        }

        Ok((shared, 0, true))
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub(crate) fn spawn_shared_stream(
        &self,
        stream_id: StreamId,
        resume_scope: String,
        reference: TerminalReference,
        socket_path: PathBuf,
        session: CoreSession,
        routed_address: String,
        machine: Option<MachineLandingTarget>,
        mut channel: CoreTerminalChannel,
        ring: ResumeRing,
        pty_pid: Option<u32>,
        pty_created_ms: u64,
        cols: u16,
        rows: u16,
        first_reader: Option<u64>,
    ) -> Arc<SharedTerminalStream> {
        let observe_channel_id = channel.channel();
        let features = channel.features();
        let data_notify = Arc::new(Notify::new());
        let (stop_tx, mut stop_rx) = oneshot::channel::<()>();

        let shared = Arc::new(SharedTerminalStream {
            stream_id,
            resume_scope,
            reference,
            socket_path,
            machine,
            state: StdMutex::new(StreamInnerState {
                ring,
                closed: false,
                end_reason: None,
                pty_pid,
                pty_created_ms,
                cols,
                rows,
                observe_channel_id,
                features,
                active_viewers: 0,
                last_core_rx_at: None,
            }),
            data_notify: Arc::clone(&data_notify),
            reader_stop_tx: Mutex::new(Some(stop_tx)),
            reader_handle: Mutex::new(None),
            detach_timer: StdMutex::new(None),
            first_reader: watch::Sender::new(first_reader),
        });

        let pump_stream = Arc::clone(&shared);
        let controls = Arc::clone(&self.inner.controls);
        let tracks_grid = !features.resize_notifications && !features.size_control;
        let tasks = self.inner.tasks.clone();
        let history_until = tokio::time::Instant::now() + HISTORY_DELIVERY;
        let handle = tasks.spawn(async move {
            let mut grid_poll = tokio::time::interval(Duration::from_millis(500));
            grid_poll.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            grid_poll.tick().await;
            loop {
                tokio::select! {
                    biased;
                    _ = &mut stop_rx => {
                        return channel;
                    }
                    _ = grid_poll.tick(), if tracks_grid => {
                        if let Ok(term) = session.terminal_get(&routed_address).await
                            && term.cols > 0
                            && term.rows > 0
                        {
                            let changed = {
                                let mut g = pump_stream.state.lock_unpoisoned();
                                if g.cols != term.cols || g.rows != term.rows {
                                    g.cols = term.cols;
                                    g.rows = term.rows;
                                    g.ring.record_size(TerminalGrid {
                                        cols: term.cols,
                                        rows: term.rows,
                                    });
                                    true
                                } else {
                                    false
                                }
                            };
                            if changed {
                                pump_stream.data_notify.notify_waiters();
                                controls.pty_resized(&pump_stream.reference, TerminalGrid {
                                    cols: term.cols,
                                    rows: term.rows,
                                }).await;
                            }
                        }
                    }
                    frame = channel.next_frame() => {
                        match frame {
                            Some(Ok(AttachFrame::Data(data))) => {
                                let len = u32::try_from(data.len()).unwrap_or(u32::MAX);
                                pump_stream.keep_for_first_reader(data.len(), history_until).await;
                                {
                                    let mut g = pump_stream.state.lock_unpoisoned();
                                    g.last_core_rx_at = Some(Instant::now());
                                    g.ring.append_data(&data);
                                }
                                if len > 0 {
                                    let _ = channel.return_credit(len);
                                }
                                pump_stream.data_notify.notify_waiters();
                            }
                            Some(Ok(AttachFrame::Resize(grid) | AttachFrame::SizeControl { grid, .. })) => {
                                {
                                    let mut g = pump_stream.state.lock_unpoisoned();
                                    g.cols = grid.cols;
                                    g.rows = grid.rows;
                                    g.ring.record_size(TerminalGrid {
                                        cols: grid.cols,
                                        rows: grid.rows,
                                    });
                                }
                                pump_stream.data_notify.notify_waiters();
                                controls.pty_resized(&pump_stream.reference, TerminalGrid {
                                    cols: grid.cols,
                                    rows: grid.rows,
                                }).await;
                            }
                            Some(Err(_)) | None => {
                                let core_unavailable = if session.is_open() {
                                    match tokio::time::timeout(
                                        Duration::from_secs(1),
                                        session.terminal_get(&routed_address),
                                    )
                                    .await
                                    {
                                        Ok(Ok(term)) => {
                                            term.state == herdr_client::types::TerminalState::Live
                                        }
                                        Ok(Err(ref err)) => !is_not_found_or_finished(err),
                                        Err(_) => true,
                                    }
                                } else {
                                    true
                                };
                                {
                                    let mut g = pump_stream.state.lock_unpoisoned();
                                    g.closed = true;
                                    if g.end_reason.is_none() {
                                        g.end_reason = Some(if core_unavailable {
                                            UnmountReason::CoreUnavailable
                                        } else {
                                            UnmountReason::TerminalEnded
                                        });
                                    }
                                }
                                pump_stream.data_notify.notify_waiters();
                                return channel;
                            }
                        }
                    }
                }
            }
        });

        // Store join handle immediately.
        if let Ok(mut guard) = shared.reader_handle.try_lock() {
            *guard = Some(handle);
        }
        shared
    }

    /// The program `stream` runs now. Core can attach a terminal before its program has a process,
    /// so a stream that opened without one asks again.
    pub(crate) async fn current_pty(&self, stream: &SharedTerminalStream) -> Option<PtyInstance> {
        if stream.pty_identity().is_none()
            && let Some((_, session, address, _)) =
                self.resolve_terminal_target(&stream.reference).await
            && let Ok(Ok(terminal)) =
                tokio::time::timeout(Duration::from_secs(5), session.terminal_get(&address)).await
            && terminal.pid.is_some()
        {
            let mut state = stream.state.lock_unpoisoned();
            state.pty_pid = terminal.pid;
            state.pty_created_ms = terminal.created_ms;
        }
        stream
            .pty_identity()
            .map(|(pid, created_ms)| PtyInstance { pid, created_ms })
    }

    pub(crate) async fn detach_viewer(
        &self,
        stream: &Arc<SharedTerminalStream>,
        control: &TerminalControl,
        viewer: ViewerId,
        departure: Departure,
    ) {
        let now_empty = {
            let mut sg = stream.state.lock_unpoisoned();
            sg.active_viewers = sg.active_viewers.saturating_sub(1);
            sg.active_viewers == 0
        };
        control.leave(viewer, departure).await;
        if now_empty {
            self.schedule_detach_grace(stream);
        }
    }

    pub(crate) fn schedule_detach_grace(&self, stream: &Arc<SharedTerminalStream>) {
        stream.cancel_detach_timer();
        let mgr = self.clone();
        let stream_for_timer = Arc::clone(stream);
        let tasks = self.inner.tasks.clone();
        let handle = tasks.spawn(async move {
            tokio::time::sleep(DETACH_GRACE).await;
            if stream_for_timer.is_detached() {
                let removed = mgr
                    .inner
                    .streams
                    .lock()
                    .await
                    .remove(&stream_for_timer.stream_id)
                    .is_some();
                if removed {
                    mgr.emit_stream_closed(&stream_for_timer.stream_id);
                }
                stream_for_timer.close_and_drop_reader().await;
            }
        });
        *stream.detach_timer.lock_unpoisoned() = Some(handle);
    }
}

/// The core attach that feeds every viewer of a terminal. It only watches: size control stays off
/// whatever the core supports, so a mount can never move the PTY (ADR-0095). `grid` is what the
/// client measured.
fn observing_attach(
    terminal: String,
    grid: TerminalGrid,
    screen_only: bool,
) -> TerminalAttachParams {
    TerminalAttachParams {
        caller: None,
        cols: grid.cols,
        display: None,
        history: Some(if screen_only { 0 } else { HISTORY_LINES }),
        observe: Some(true),
        resize_notifications: Some(true),
        resumed: None,
        rows: grid.rows,
        terminal,
        size_control: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_observing_attach_never_controls_the_size() {
        let measured = TerminalGrid {
            cols: 132,
            rows: 41,
        };
        let params = observing_attach(String::from("t1"), measured, false);
        assert_eq!(params.observe, Some(true));
        assert_eq!(params.size_control, None);
        assert_eq!(params.resumed, None);
        assert_eq!((params.cols, params.rows), (132, 41), "no placeholder size");
    }
}
