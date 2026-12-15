//! Daemon terminal streams module: shared `herdr-core` subscriptions, 256 KiB resume rings,
//! revision 7 binary terminal records over dedicated mux streams, control leases, local send/exec,
//! and seamless restart handoff (ADR-0028, ADR-0063, ADR-0072).

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use std::os::fd::{FromRawFd, IntoRawFd, OwnedFd};

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as BASE64_STD, URL_SAFE_NO_PAD as BASE64_URL};
use herdr_client::framing::Grid as CoreGrid;
#[cfg(unix)]
use herdr_client::handoff::{CoreConnectionHandoff, CoreHandoffMetadata};
use herdr_client::session::{
    AdoptedAttachSpec, AttachFrame, CoreSession, CoreSessionOptions, CoreTerminalChannel,
    CoreTerminalWriter,
};
use herdr_client::types::{
    Display as CoreDisplay, Terminal as CoreTerminal, TerminalAttachParams, TerminalListParams,
    TerminalState,
};
use serde::{Deserialize, Serialize};
use sigo_channel::session::MuxStream;
use sigo_protocol::terminal::v1::{
    CatalogPane, CatalogSpace, CatalogTab, CatalogTarget, ExecProgramRequest, ExecProgramResponse,
    ListCatalogResponse, SendInputRequest, SendInputResponse, TerminalSummary,
};
use sigo_records::records::{
    ChannelEndReason, ControlHolder, ControlOwner, DownstreamRecord, FileUploadStatus,
    InputReceiptResult, InputRejection, MAX_TERMINAL_RECORD_BYTES, MountMode, PasteResult,
    RecordDecoder, TERMINAL_RECORDS_VERSION, TakeResult, TerminalGrid, TerminalReference,
    TerminalResumeCursor, UnmountReason, UpstreamRecord, encode_downstream_into,
};
use tokio::sync::{Mutex, Notify, mpsc, oneshot};

use crate::account_link::{AccountLinker, read_environment_id_if_exists};
use crate::core_manage::CoreManager;
use crate::core_probe::CoreConfig;
use crate::handoff::{
    HandoffCore, HandoffCredit, HandoffEnvelope, HandoffSizeEvent, HandoffStream,
};
use crate::relay_link::{RelayState, read_environment_snapshot};
use crate::resume_ring::{RESUME_RING_CAPACITY, ResumeRing, ResumeRingSnapshot, SizeEvent};
use crate::supervisor::SupervisionRegistry;

/// Detached streams keep draining and retaining their 256 KiB resume ring for 30 seconds.
const DETACH_GRACE: Duration = Duration::from_secs(30);

/// Maximum concurrent retained resumable streams per daemon (matches TS `terminal-replay.ts`).
const MAX_STREAMS: usize = 128;

/// Maximum combined stdout + stderr bytes returned by `sigo terminal exec` (512 KiB).
pub const TERMINAL_EXEC_OUTPUT_BYTES: usize = 512 * 1024;

/// Default `sigo terminal exec` timeout in seconds.
const DEFAULT_EXEC_TIMEOUT_SECS: u32 = 10;

/// Prefix for structured resume cursor IDs (`v1.<base64url>`).
const REPLAY_CURSOR_PREFIX: &str = "v1.";

/// Persistent local environment identifier filename when not linked to an account.
const LOCAL_ENV_ID_FILE: &str = "local-environment-id";

#[derive(Debug, Clone, Serialize, Deserialize)]
struct WireReplayCursor {
    d: String,
    s: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    p: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    c: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct DecodedCursor {
    daemon_id: String,
    stream_id: String,
    pty: Option<(u32, u64)>,
}

fn encode_cursor_id(daemon_id: &str, stream_id: &str, pty: Option<(u32, u64)>) -> String {
    let payload = WireReplayCursor {
        d: daemon_id.to_owned(),
        s: stream_id.to_owned(),
        p: pty.map(|(p, _)| p),
        c: pty.map(|(_, c)| c),
    };
    let json = serde_json::to_vec(&payload).unwrap_or_default();
    format!("{REPLAY_CURSOR_PREFIX}{}", BASE64_URL.encode(json))
}

fn decode_cursor_id(id: &str) -> Option<DecodedCursor> {
    let raw = id.strip_prefix(REPLAY_CURSOR_PREFIX)?;
    let bytes = BASE64_URL.decode(raw).ok()?;
    let parsed: WireReplayCursor = serde_json::from_slice(&bytes).ok()?;
    if parsed.d.is_empty() || parsed.s.is_empty() || parsed.p.is_some() != parsed.c.is_some() {
        return None;
    }
    Some(DecodedCursor {
        daemon_id: parsed.d,
        stream_id: parsed.s,
        pty: parsed.p.zip(parsed.c),
    })
}

fn now_epoch_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1_000.0)
        .unwrap_or(1.0)
}

/// Optional low-overhead latency tracer for Stage 5 daemon hop budget verification (`p99 <= 1 ms`).
#[derive(Debug, Default)]
pub struct LatencyTracer {
    enabled: AtomicBool,
    input_hops_ns: StdMutex<Vec<u64>>,
    output_hops_ns: StdMutex<Vec<u64>>,
}

impl LatencyTracer {
    pub fn from_env() -> Self {
        let enabled = std::env::var("SIGO_TRACE_LATENCY")
            .ok()
            .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
        Self::new(enabled)
    }

    pub fn new(enabled: bool) -> Self {
        Self {
            enabled: AtomicBool::new(enabled),
            input_hops_ns: StdMutex::new(Vec::new()),
            output_hops_ns: StdMutex::new(Vec::new()),
        }
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::Release);
    }

    #[inline]
    pub fn record_input_hop(&self, dur: Duration) {
        if self.enabled.load(Ordering::Acquire)
            && let Ok(mut guard) = self.input_hops_ns.lock()
        {
            guard.push(dur.as_nanos().min(u128::from(u64::MAX)) as u64);
        }
    }

    #[inline]
    pub fn record_output_hop(&self, dur: Duration) {
        if self.enabled.load(Ordering::Acquire)
            && let Ok(mut guard) = self.output_hops_ns.lock()
        {
            guard.push(dur.as_nanos().min(u128::from(u64::MAX)) as u64);
        }
    }

    pub fn snapshot(&self) -> (Vec<u64>, Vec<u64>) {
        let inp = self
            .input_hops_ns
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let out = self
            .output_hops_ns
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        (inp, out)
    }
}

/// Resolves or creates a stable local `environment_id` for this state directory.
pub fn resolve_local_environment_id(state_dir: &Path) -> String {
    if let Some(id) = read_environment_id_if_exists(state_dir)
        && !id.is_empty()
    {
        return id;
    }
    if let Ok(Some(snap)) = read_environment_snapshot(state_dir)
        && !snap.environment_id.is_empty()
    {
        return snap.environment_id;
    }
    let path = state_dir.join(LOCAL_ENV_ID_FILE);
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let trimmed = existing.trim();
        if uuid::Uuid::parse_str(trimmed).is_ok() {
            return trimmed.to_ascii_lowercase();
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    let _ = std::fs::create_dir_all(state_dir);
    let _ = std::fs::write(&path, &id);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    id
}

struct CoreConnectionEntry {
    socket_path: PathBuf,
    session: CoreSession,
}

#[derive(Debug, Clone)]
struct ViewerEntry {
    viewer_id: u64,
    mount_id: u32,
    holder: ControlHolder,
    control_tx: mpsc::UnboundedSender<DownstreamRecord>,
}

struct ActiveLease {
    viewer_id: u64,
    holder: ControlHolder,
    writer: CoreTerminalWriter,
    drain_task: tokio::task::JoinHandle<()>,
    display: CoreDisplay,
}

impl ActiveLease {
    fn close(self) {
        self.drain_task.abort();
        self.writer.close();
    }
}

struct StreamInnerState {
    ring: ResumeRing,
    closed: bool,
    end_reason: Option<UnmountReason>,
    pty_pid: Option<u32>,
    pty_created_ms: u64,
    cols: u16,
    rows: u16,
    observe_channel_id: u32,
    resize_notifications: bool,
    size_control: bool,
    automatic_input: bool,
    epoch: u32,
    lease: Option<ActiveLease>,
    viewers: Vec<ViewerEntry>,
    /// True if a viewer held control immediately prior to a planned daemon restart.
    had_control_before_restart: bool,
    /// True once any viewer takes control after boot (used for guarded resume take).
    taken_since_boot: bool,
    /// Timestamp of the last byte arrival from core (for daemon hop latency measurement).
    last_core_rx_at: Option<Instant>,
}

struct SharedTerminalStream {
    stream_id: String,
    reference: TerminalReference,
    state: StdMutex<StreamInnerState>,
    data_notify: Arc<Notify>,
    reader_stop_tx: Mutex<Option<oneshot::Sender<()>>>,
    reader_handle: Mutex<Option<tokio::task::JoinHandle<CoreTerminalChannel>>>,
    detach_timer: StdMutex<Option<tokio::task::JoinHandle<()>>>,
}

impl SharedTerminalStream {
    fn pty_identity(&self) -> Option<(u32, u64)> {
        let g = self.state.lock().expect("stream state lock");
        g.pty_pid.map(|pid| (pid, g.pty_created_ms))
    }

    fn cursor_id(&self, daemon_id: &str) -> String {
        encode_cursor_id(daemon_id, &self.stream_id, self.pty_identity())
    }

    fn broadcast_control(&self, exclude_viewer_id: Option<u64>) {
        let (epoch, holder, viewers_list, targets) = {
            let g = self.state.lock().expect("stream state lock");
            let holder = g.lease.as_ref().map(|l| (l.viewer_id, l.holder.clone()));
            let viewers_list: Vec<ControlHolder> =
                g.viewers.iter().map(|v| v.holder.clone()).collect();
            let targets: Vec<(u64, u32, mpsc::UnboundedSender<DownstreamRecord>)> = g
                .viewers
                .iter()
                .filter(|v| exclude_viewer_id != Some(v.viewer_id))
                .map(|v| (v.viewer_id, v.mount_id, v.control_tx.clone()))
                .collect();
            (g.epoch, holder, viewers_list, targets)
        };
        for (vid, mount_id, tx) in targets {
            let owner = match &holder {
                None => ControlOwner::None,
                Some((hid, _)) if *hid == vid => ControlOwner::SelfOwned,
                Some((_, h)) => ControlOwner::Other(h.clone()),
            };
            let _ = tx.send(DownstreamRecord::Control {
                mount_id,
                epoch,
                take_id: 0,
                take: TakeResult::None,
                owner,
                viewers: viewers_list.clone(),
            });
        }
    }

    fn control_snapshot_for(
        &self,
        viewer_id: u64,
        mount_id: u32,
        take_id: u32,
        take: TakeResult,
    ) -> DownstreamRecord {
        let g = self.state.lock().expect("stream state lock");
        let owner = match &g.lease {
            None => ControlOwner::None,
            Some(lease) if lease.viewer_id == viewer_id => ControlOwner::SelfOwned,
            Some(lease) => ControlOwner::Other(lease.holder.clone()),
        };
        let viewers = g.viewers.iter().map(|v| v.holder.clone()).collect();
        DownstreamRecord::Control {
            mount_id,
            epoch: g.epoch,
            take_id,
            take,
            owner,
            viewers,
        }
    }

    fn cancel_detach_timer(&self) {
        if let Some(handle) = self.detach_timer.lock().expect("timer lock").take() {
            handle.abort();
        }
    }

    fn is_detached(&self) -> bool {
        self.state
            .lock()
            .expect("stream state lock")
            .viewers
            .is_empty()
    }

    async fn close_and_drop_reader(&self) {
        self.cancel_detach_timer();
        if let Some(stop_tx) = self.reader_stop_tx.lock().await.take() {
            let _ = stop_tx.send(());
        }
        if let Some(handle) = self.reader_handle.lock().await.take()
            && let Ok(mut ch) = handle.await
        {
            ch.close();
        }
        let lease = {
            let mut g = self.state.lock().expect("stream state lock");
            g.closed = true;
            if g.end_reason.is_none() {
                g.end_reason = Some(UnmountReason::TerminalEnded);
            }
            g.lease.take()
        };
        if let Some(lease) = lease {
            lease.close();
        }
        self.data_notify.notify_waiters();
    }
}

/// Manages `herdr-core` sessions, shared resumable terminal streams, control leases, and handoff.
#[derive(Clone)]
pub struct TerminalStreamManager {
    inner: Arc<TerminalStreamManagerInner>,
}

struct TerminalStreamManagerInner {
    state_dir: PathBuf,
    core_config: CoreConfig,
    core_manager: CoreManager,
    account_linker: AccountLinker,
    daemon_id: StdMutex<String>,
    generation: AtomicU64,
    next_viewer_id: AtomicU64,
    cores: Mutex<HashMap<String, CoreConnectionEntry>>,
    streams: Mutex<HashMap<String, Arc<SharedTerminalStream>>>,
    tracer: Arc<LatencyTracer>,
}

impl TerminalStreamManager {
    pub fn new(state_dir: PathBuf, core_config: CoreConfig) -> Self {
        let (_shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
        let core_manager =
            CoreManager::new(state_dir.clone(), &core_config, SupervisionRegistry::new());
        let account_linker = AccountLinker::new(state_dir.clone(), RelayState::new(), shutdown_rx);
        Self::with_services(state_dir, core_config, core_manager, account_linker)
    }

    pub fn with_services(
        state_dir: PathBuf,
        core_config: CoreConfig,
        core_manager: CoreManager,
        account_linker: AccountLinker,
    ) -> Self {
        let daemon_id = uuid::Uuid::new_v4().simple().to_string()[..16].to_owned();
        Self {
            inner: Arc::new(TerminalStreamManagerInner {
                state_dir,
                core_config,
                core_manager,
                account_linker,
                daemon_id: StdMutex::new(daemon_id),
                generation: AtomicU64::new(1),
                next_viewer_id: AtomicU64::new(1),
                cores: Mutex::new(HashMap::new()),
                streams: Mutex::new(HashMap::new()),
                tracer: Arc::new(LatencyTracer::from_env()),
            }),
        }
    }

    pub fn core_manager(&self) -> &CoreManager {
        &self.inner.core_manager
    }

    pub fn account_linker(&self) -> &AccountLinker {
        &self.inner.account_linker
    }

    pub fn with_tracer(self, tracer: Arc<LatencyTracer>) -> Self {
        Self {
            inner: Arc::new(TerminalStreamManagerInner {
                state_dir: self.inner.state_dir.clone(),
                core_config: self.inner.core_config.clone(),
                core_manager: self.inner.core_manager.clone(),
                account_linker: self.inner.account_linker.clone(),
                daemon_id: StdMutex::new(self.daemon_id()),
                generation: AtomicU64::new(self.generation()),
                next_viewer_id: AtomicU64::new(1),
                cores: Mutex::new(HashMap::new()),
                streams: Mutex::new(HashMap::new()),
                tracer,
            }),
        }
    }

    pub fn tracer(&self) -> &Arc<LatencyTracer> {
        &self.inner.tracer
    }

    pub fn daemon_id(&self) -> String {
        self.inner.daemon_id.lock().expect("daemon_id lock").clone()
    }

    pub fn generation(&self) -> u64 {
        self.inner.generation.load(Ordering::Acquire)
    }

    pub fn local_environment_id(&self) -> String {
        resolve_local_environment_id(&self.inner.state_dir)
    }

    /// Adopts live `herdr-core` connections and 256 KiB resume rings from a planned restart handoff.
    /// Returns the number of adopted streams.
    #[cfg(unix)]
    pub async fn adopt_handoff(&self, envelope: &HandoffEnvelope) -> usize {
        if !envelope.daemon_id.is_empty() {
            *self.inner.daemon_id.lock().expect("daemon_id lock") = envelope.daemon_id.clone();
        }
        self.inner
            .generation
            .store(envelope.generation.max(1), Ordering::Release);

        // Group handoff streams by core_id so all channels on a core are pre-registered atomically
        // BEFORE `run_driver` drains `unparsed_inbound`.
        let mut streams_by_core: HashMap<&str, Vec<&HandoffStream>> = HashMap::new();
        for s in &envelope.streams {
            streams_by_core.entry(&s.core_id).or_default().push(s);
        }

        let mut adopted_count = 0usize;
        for core in &envelope.cores {
            if core.fd < 0 {
                continue;
            }
            let _ = crate::handoff::set_cloexec(core.fd);
            // SAFETY: `core.fd` is an inherited live Unix socket fd transferred from the previous
            // daemon via `HandoffEnvelope`. Each fd appears at most once in `envelope.cores`.
            let owned_fd = unsafe { OwnedFd::from_raw_fd(core.fd) };
            let mut outstanding_credit = BTreeMap::new();
            for credit in &core.outstanding_credit {
                outstanding_credit.insert(credit.channel, credit.owed_bytes);
            }
            let metadata = CoreHandoffMetadata {
                socket_path: PathBuf::from(&core.socket_path),
                core_id: core.core_id.clone(),
                core_name: core.has_core_name.then(|| core.core_name.clone()),
                core_version: core.has_core_version.then(|| core.core_version.clone()),
                framed: core.framed,
                size_control: core.size_control,
                features: core.features.clone(),
                methods: core.methods.clone(),
                next_rpc_id: core.next_rpc_id,
                unparsed_inbound: core.unparsed_inbound.clone(),
                outstanding_credit,
            };
            let handoff = CoreConnectionHandoff::from_fd_and_metadata(owned_fd, metadata);

            let core_streams = streams_by_core
                .remove(core.core_id.as_str())
                .unwrap_or_default();
            let specs: Vec<AdoptedAttachSpec> = core_streams
                .iter()
                .map(|hs| AdoptedAttachSpec {
                    channel: hs.observe_channel,
                    terminal: synthetic_terminal(hs),
                    resize_notifications: hs.resize_notifications,
                    size_control: hs.size_control,
                    automatic_input: hs.automatic_input,
                })
                .collect();

            let opts = CoreSessionOptions {
                framed: core.framed,
                idle_heartbeat: None,
                ..Default::default()
            };

            let Ok((session, channels)) =
                CoreSession::adopt_handoff_with_channels(handoff, specs, opts)
            else {
                continue;
            };

            self.inner.cores.lock().await.insert(
                core.core_id.clone(),
                CoreConnectionEntry {
                    socket_path: PathBuf::from(&core.socket_path),
                    session,
                },
            );

            for (hs, channel) in core_streams.into_iter().zip(channels) {
                let snapshot = ResumeRingSnapshot {
                    start_offset: hs.start_offset,
                    end_offset: hs.end_offset,
                    bytes: hs.ring_bytes.clone(),
                    size_events: hs
                        .size_events
                        .iter()
                        .map(|ev| SizeEvent {
                            offset: ev.offset,
                            grid: TerminalGrid {
                                cols: ev.cols as u16,
                                rows: ev.rows as u16,
                            },
                        })
                        .collect(),
                    last_evicted_grid: hs.has_last_evicted_grid.then_some(TerminalGrid {
                        cols: hs.last_evicted_cols as u16,
                        rows: hs.last_evicted_rows as u16,
                    }),
                };
                let ring = ResumeRing::from_snapshot(RESUME_RING_CAPACITY, snapshot);
                let shared = self.spawn_shared_stream(
                    hs.stream_id.clone(),
                    TerminalReference {
                        environment_id: hs.environment_id.clone(),
                        core_id: hs.core_id.clone(),
                        address: hs.address.clone(),
                    },
                    channel,
                    ring,
                    hs.pty_pid.ne(&0).then_some(hs.pty_pid),
                    hs.pty_created_ms,
                    hs.cols as u16,
                    hs.rows as u16,
                    hs.had_control_holder,
                );
                self.schedule_detach_grace(Arc::clone(&shared));
                self.inner
                    .streams
                    .lock()
                    .await
                    .insert(hs.stream_id.clone(), shared);
                adopted_count += 1;
            }
        }
        adopted_count
    }

    /// Freezes all core reader tasks at frame boundaries, drains queued frames into their
    /// `ResumeRing`s, exports live `herdr-core` socket fds (with `FD_CLOEXEC` cleared), and builds
    /// the serializable `HandoffCore` + `HandoffStream` tables for `handoff.pb`.
    #[cfg(unix)]
    pub async fn export_for_handoff(&self) -> (Vec<HandoffCore>, Vec<HandoffStream>, Vec<OwnedFd>) {
        // 1. Freeze every stream's core reader task and close active control channels (leaving
        //    only the lossless observing channels alive on the core sockets).
        let streams: Vec<Arc<SharedTerminalStream>> = {
            let mut map = self.inner.streams.lock().await;
            map.drain().map(|(_, v)| v).collect()
        };

        let mut stopped_streams: Vec<(Arc<SharedTerminalStream>, Option<CoreTerminalChannel>)> =
            Vec::with_capacity(streams.len());

        for stream in streams {
            stream.cancel_detach_timer();
            let had_holder = {
                let mut g = stream.state.lock().expect("stream state lock");
                let had = g.lease.is_some();
                if let Some(lease) = g.lease.take() {
                    lease.close();
                }
                g.had_control_before_restart = had;
                had
            };
            let _ = had_holder;
            if let Some(stop_tx) = stream.reader_stop_tx.lock().await.take() {
                let _ = stop_tx.send(());
            }
            let ch = if let Some(handle) = stream.reader_handle.lock().await.take() {
                handle.await.ok()
            } else {
                None
            };
            stopped_streams.push((stream, ch));
        }

        // 2. Export every live `CoreSession` (flushes outbound CLOSE frames for active channels,
        //    detaches the live Unix socket fd + `unparsed_inbound` + `outstanding_credit`).
        let cores: Vec<(String, CoreConnectionEntry)> = {
            let mut map = self.inner.cores.lock().await;
            map.drain().collect()
        };

        let mut handoff_cores = Vec::new();
        let mut owned_fds = Vec::new();
        let mut exported_core_ids = std::collections::HashSet::new();

        for (core_id, entry) in cores {
            let Ok(exported) = entry.session.export_handoff().await else {
                continue;
            };
            let (fd, meta) = exported.into_fd_and_metadata();
            let raw_fd = fd.into_raw_fd();
            if crate::handoff::clear_cloexec(raw_fd).is_err() {
                // SAFETY: `raw_fd` is owned here; drop it on error.
                drop(unsafe { OwnedFd::from_raw_fd(raw_fd) });
                continue;
            }
            // Keep ownership of `raw_fd` in `owned_fds` until the child process has spawned.
            // SAFETY: `raw_fd` is a valid uniquely owned file descriptor.
            owned_fds.push(unsafe { OwnedFd::from_raw_fd(raw_fd) });
            exported_core_ids.insert(core_id.clone());

            handoff_cores.push(HandoffCore {
                socket_path: meta.socket_path.to_string_lossy().into_owned(),
                core_id: meta.core_id,
                has_core_name: meta.core_name.is_some(),
                core_name: meta.core_name.unwrap_or_default(),
                has_core_version: meta.core_version.is_some(),
                core_version: meta.core_version.unwrap_or_default(),
                framed: meta.framed,
                size_control: meta.size_control,
                features: meta.features,
                methods: meta.methods,
                next_rpc_id: meta.next_rpc_id,
                unparsed_inbound: meta.unparsed_inbound,
                outstanding_credit: meta
                    .outstanding_credit
                    .into_iter()
                    .map(|(channel, owed_bytes)| HandoffCredit {
                        channel,
                        owed_bytes,
                    })
                    .collect(),
                fd: raw_fd,
            });
        }

        // 3. Drain any frames that `run_driver` pushed into `channel.rx` BEFORE `export_handoff`
        //    finished, directly into each stream's `ResumeRing` (0 gaps, 0 duplicates!).
        let mut handoff_streams = Vec::new();
        for (stream, maybe_ch) in stopped_streams {
            if let Some(mut ch) = maybe_ch {
                while let Some(item) = ch.try_next_frame() {
                    match item {
                        Ok(AttachFrame::Data(data)) => {
                            let mut g = stream.state.lock().expect("stream state lock");
                            g.ring.append_data(&data);
                        }
                        Ok(AttachFrame::Resize(grid))
                        | Ok(AttachFrame::SizeControl { grid, .. }) => {
                            let mut g = stream.state.lock().expect("stream state lock");
                            g.cols = grid.cols;
                            g.rows = grid.rows;
                            g.ring.record_size(TerminalGrid {
                                cols: grid.cols,
                                rows: grid.rows,
                            });
                        }
                        Err(_) => break,
                    }
                }
                // IMPORTANT: Forget/leak the Drop? No — `CoreSession` driver is already stopped so
                // `ch.close()` sends into a closed `cmd_tx` and never touches the core socket!
                drop(ch);
            }

            if !exported_core_ids.contains(&stream.reference.core_id) {
                continue;
            }
            let g = stream.state.lock().expect("stream state lock");
            if g.closed {
                continue;
            }
            let snap = g.ring.snapshot();
            handoff_streams.push(HandoffStream {
                stream_id: stream.stream_id.clone(),
                environment_id: stream.reference.environment_id.clone(),
                core_id: stream.reference.core_id.clone(),
                address: stream.reference.address.clone(),
                observe_channel: g.observe_channel_id,
                pty_pid: g.pty_pid.unwrap_or(0),
                pty_created_ms: g.pty_created_ms,
                cols: u32::from(g.cols),
                rows: u32::from(g.rows),
                resize_notifications: g.resize_notifications,
                size_control: g.size_control,
                automatic_input: g.automatic_input,
                start_offset: snap.start_offset,
                end_offset: snap.end_offset,
                ring_bytes: snap.bytes,
                size_events: snap
                    .size_events
                    .into_iter()
                    .map(|ev| HandoffSizeEvent {
                        offset: ev.offset,
                        cols: u32::from(ev.grid.cols),
                        rows: u32::from(ev.grid.rows),
                    })
                    .collect(),
                has_last_evicted_grid: snap.last_evicted_grid.is_some(),
                last_evicted_cols: snap.last_evicted_grid.map_or(0, |gr| u32::from(gr.cols)),
                last_evicted_rows: snap.last_evicted_grid.map_or(0, |gr| u32::from(gr.rows)),
                had_control_holder: g.had_control_before_restart,
            });
        }

        (handoff_cores, handoff_streams, owned_fds)
    }

    pub async fn close_all(&self) {
        let streams: Vec<Arc<SharedTerminalStream>> = {
            let mut map = self.inner.streams.lock().await;
            map.drain().map(|(_, v)| v).collect()
        };
        for stream in streams {
            stream.close_and_drop_reader().await;
        }
        let cores: Vec<CoreConnectionEntry> = {
            let mut map = self.inner.cores.lock().await;
            map.drain().map(|(_, v)| v).collect()
        };
        for entry in cores {
            entry.session.close("daemon shutting down");
        }
    }

    /// Returns live `CoreSession` connections for configured or discovered `herdr-core` sockets.
    pub async fn live_core_sessions(&self) -> Vec<(String, PathBuf, CoreSession)> {
        self.refresh_cores().await
    }

    /// Ensures live `CoreSession` connections for configured, selected, or discovered `herdr-core` sockets.
    async fn refresh_cores(&self) -> Vec<(String, PathBuf, CoreSession)> {
        let sockets = self.inner.core_manager.resolved_sockets();
        let mut guard = self.inner.cores.lock().await;
        // Drop closed connections and any connections whose socket is no longer in the active source
        // (e.g. after `SelectCore` switches to a different core).
        let stale: Vec<CoreConnectionEntry> = {
            let mut removed = Vec::new();
            let keys_to_drop: Vec<String> = guard
                .iter()
                .filter(|(_, entry)| {
                    !entry.session.is_open() || !sockets.contains(&entry.socket_path)
                })
                .map(|(k, _)| k.clone())
                .collect();
            for key in keys_to_drop {
                if let Some(entry) = guard.remove(&key) {
                    removed.push(entry);
                }
            }
            removed
        };
        for entry in stale {
            if entry.session.is_open() {
                entry.session.close("core selection changed");
            }
        }

        let started = Instant::now();
        let mut any_failed = false;
        for socket in &sockets {
            let already = guard
                .values()
                .any(|entry| &entry.socket_path == socket && entry.session.is_open());
            if already {
                continue;
            }
            let opts = CoreSessionOptions {
                framed: true,
                idle_heartbeat: None,
                ..Default::default()
            };
            match CoreSession::connect(socket, opts).await {
                Ok(session) => {
                    let core_id = session.core_id().to_owned();
                    guard.insert(
                        core_id,
                        CoreConnectionEntry {
                            socket_path: socket.clone(),
                            session,
                        },
                    );
                }
                Err(_) => {
                    any_failed = true;
                }
            }
        }

        let live: Vec<(String, PathBuf, CoreSession)> = guard
            .iter()
            .map(|(id, entry)| (id.clone(), entry.socket_path.clone(), entry.session.clone()))
            .collect();
        drop(guard);

        if !live.is_empty() {
            let live_sockets: Vec<PathBuf> = live.iter().map(|(_, p, _)| p.clone()).collect();
            self.inner
                .core_manager
                .log()
                .record_connected(&live_sockets);
        } else if (any_failed || sockets.is_empty()) && !self.inner.core_manager.is_suspended() {
            let elapsed = started.elapsed().as_millis().min(u128::from(u32::MAX)) as u32;
            self.inner.core_manager.log().record_unreachable(
                &sockets,
                "connect",
                if sockets.is_empty() {
                    "no_socket"
                } else {
                    "connect_failed"
                },
                Some(elapsed),
            );
        }

        live
    }

    pub async fn find_core_session(&self, core_id: &str) -> Option<(PathBuf, CoreSession)> {
        self.find_core(core_id).await
    }

    async fn find_core(&self, core_id: &str) -> Option<(PathBuf, CoreSession)> {
        {
            let guard = self.inner.cores.lock().await;
            if let Some(entry) = guard.get(core_id)
                && entry.session.is_open()
            {
                return Some((entry.socket_path.clone(), entry.session.clone()));
            }
        }
        let cores = self.refresh_cores().await;
        cores
            .into_iter()
            .find(|(id, _, _)| id == core_id)
            .map(|(_, path, session)| (path, session))
    }

    /// Returns all currently reachable `herdr-core` sessions for local projection/verification.
    pub(crate) async fn list_core_sessions(&self) -> Vec<(String, PathBuf, CoreSession)> {
        self.refresh_cores().await
    }

    /// Handles `TerminalService/ListCatalog` RPC.
    pub async fn list_catalog(&self) -> ListCatalogResponse {
        let environment_id = self.local_environment_id();
        let cores = self.refresh_cores().await;
        let mut targets = Vec::with_capacity(cores.len());

        for (core_id, socket_path, session) in cores {
            let list_res = session
                .terminal_list(TerminalListParams {
                    all: Some(true),
                    labels: None,
                })
                .await;
            let Ok(list) = list_res else {
                targets.push(CatalogTarget {
                    id: core_id,
                    name: String::new(),
                    socket_path: socket_path.to_string_lossy().into_owned(),
                    status: "offline".to_owned(),
                    terminals: Vec::new(),
                    spaces: Vec::new(),
                });
                continue;
            };

            let mut local_terminals = Vec::new();
            let mut cwd_map: HashMap<String, String> = HashMap::new();
            let mut name_map: HashMap<String, String> = HashMap::new();
            for term in &list.terminals {
                if term.address.contains('/') {
                    continue;
                }
                let display_name = term
                    .name
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .or_else(|| (!term.title.is_empty()).then_some(term.title.as_str()))
                    .unwrap_or(term.address.as_str())
                    .to_owned();
                let display_title = if !term.title.is_empty() {
                    term.title.clone()
                } else {
                    display_name.clone()
                };
                let state = match term.state {
                    TerminalState::Live => "live",
                    _ => "finished",
                };
                if !term.cwd.is_empty() {
                    cwd_map.insert(term.address.clone(), term.cwd.clone());
                }
                name_map.insert(term.address.clone(), display_name.clone());
                local_terminals.push(TerminalSummary {
                    address: term.address.clone(),
                    name: display_name,
                    title: display_title,
                    state: state.to_owned(),
                });
            }

            let spaces = read_layout_spaces(&session, &name_map, &cwd_map).await;
            targets.push(CatalogTarget {
                id: core_id,
                name: String::new(),
                socket_path: socket_path.to_string_lossy().into_owned(),
                status: "ready".to_owned(),
                terminals: local_terminals,
                spaces,
            });
        }

        ListCatalogResponse {
            environment_id,
            name: "This computer".to_owned(),
            targets,
        }
    }

    /// Handles `TerminalService/SendInput` RPC (delivers exact UTF-8 bytes without pressing Enter).
    pub async fn send_input(&self, req: SendInputRequest) -> SendInputResponse {
        tracing::debug!(
            payload = %crate::logging::RedactedTerminalPayload(req.data.len()),
            "forwarding terminal input RPC"
        );
        let Some(reference) = req.reference else {
            return SendInputResponse {
                accepted: false,
                error_code: "terminal_unavailable".to_owned(),
            };
        };
        if reference.environment_id != self.local_environment_id()
            || reference.address.contains('/')
        {
            return SendInputResponse {
                accepted: false,
                error_code: "terminal_unavailable".to_owned(),
            };
        }
        let Some((_, session)) = self.find_core(&reference.core_id).await else {
            return SendInputResponse {
                accepted: false,
                error_code: "core_unavailable".to_owned(),
            };
        };
        let term = match session.terminal_get(&reference.address).await {
            Ok(t) => t,
            Err(err) => {
                let code = if is_not_found_or_finished(&err) {
                    "terminal_unavailable"
                } else {
                    "core_unavailable"
                };
                return SendInputResponse {
                    accepted: false,
                    error_code: code.to_owned(),
                };
            }
        };
        if term.state != TerminalState::Live {
            return SendInputResponse {
                accepted: false,
                error_code: "terminal_unavailable".to_owned(),
            };
        }
        if term.cols == 0 || term.rows == 0 {
            return SendInputResponse {
                accepted: false,
                error_code: "unsupported".to_owned(),
            };
        }

        let attach_params = TerminalAttachParams {
            caller: None,
            cols: term.cols,
            display: None,
            history: Some(0),
            observe: Some(false),
            resize_notifications: Some(false),
            resumed: None,
            rows: term.rows,
            terminal: reference.address.clone(),
            size_control: None,
        };
        let mut channel = match session
            .attach_terminal(attach_params, Some(Duration::from_secs(5)))
            .await
        {
            Ok(ch) => ch,
            Err(err) => {
                let code = if is_not_found_or_finished(&err) {
                    "terminal_unavailable"
                } else {
                    "core_unavailable"
                };
                return SendInputResponse {
                    accepted: false,
                    error_code: code.to_owned(),
                };
            }
        };
        if channel.send_input(&req.data).is_err() {
            channel.close();
            return SendInputResponse {
                accepted: false,
                error_code: "outcome_unknown".to_owned(),
            };
        }
        // Issue a fast round-trip `terminal.get` on the same framed socket so all queued outbound
        // `DATA` frames are guaranteed written and processed by `herdr-core` before closing.
        let _ = session.terminal_get(&reference.address).await;
        channel.close();
        SendInputResponse {
            accepted: true,
            error_code: String::new(),
        }
    }

    /// Handles `TerminalService/ExecProgram` RPC (executes argv in terminal's foreground cwd,
    /// truncating stdout + stderr combined to 512 KiB).
    pub async fn exec_program(&self, req: ExecProgramRequest) -> ExecProgramResponse {
        let err_resp = |code: &str| ExecProgramResponse {
            stdout: Vec::new(),
            stderr: Vec::new(),
            has_exit_code: false,
            exit_code: 0,
            timed_out: false,
            truncated: false,
            error_code: code.to_owned(),
        };

        let Some(reference) = req.reference else {
            return err_resp("terminal_unavailable");
        };
        if reference.environment_id != self.local_environment_id()
            || reference.address.contains('/')
            || req.argv.is_empty()
        {
            return err_resp("terminal_unavailable");
        }
        let Some((_, session)) = self.find_core(&reference.core_id).await else {
            return err_resp("core_unavailable");
        };
        let term = match session.terminal_get(&reference.address).await {
            Ok(t) => t,
            Err(err) => {
                return err_resp(if is_not_found_or_finished(&err) {
                    "terminal_unavailable"
                } else {
                    "core_unavailable"
                });
            }
        };
        if term.state != TerminalState::Live {
            return err_resp("terminal_unavailable");
        }
        let cwd = term
            .foreground
            .as_ref()
            .map(|fg| fg.cwd.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(term.cwd.as_str());
        if cwd.is_empty() || !Path::new(cwd).is_absolute() {
            return err_resp("unsupported");
        }

        let timeout_secs = if req.timeout_seconds == 0 {
            DEFAULT_EXEC_TIMEOUT_SECS
        } else {
            req.timeout_seconds
        };
        let rpc_timeout = Duration::from_secs(u64::from(timeout_secs).saturating_add(5));
        let exec_res = match session
            .machine_exec(
                &req.argv,
                Some(cwd),
                None,
                Some(timeout_secs),
                Some(rpc_timeout),
            )
            .await
        {
            Ok(res) => res,
            Err(herdr_client::error::CoreError::Rpc(rpc)) => {
                let code = match rpc.kind {
                    herdr_client::types::CoreErrorKind::NotFound
                    | herdr_client::types::CoreErrorKind::Finished => "terminal_unavailable",
                    herdr_client::types::CoreErrorKind::SpawnFailed => "exec_failed",
                    _ if rpc.rpc_code == Some(-32601) => "unsupported",
                    _ => "core_unavailable",
                };
                return err_resp(code);
            }
            Err(herdr_client::error::CoreError::Session(s)) if s.outcome_unknown => {
                return err_resp("outcome_unknown");
            }
            Err(_) => return err_resp("core_unavailable"),
        };

        let raw_stdout = BASE64_STD.decode(&exec_res.stdout).unwrap_or_default();
        let raw_stderr = BASE64_STD.decode(&exec_res.stderr).unwrap_or_default();
        let kept_stdout_len = raw_stdout.len().min(TERMINAL_EXEC_OUTPUT_BYTES);
        let kept_stderr_len = raw_stderr
            .len()
            .min(TERMINAL_EXEC_OUTPUT_BYTES.saturating_sub(kept_stdout_len));
        let truncated = exec_res.truncated
            || kept_stdout_len < raw_stdout.len()
            || kept_stderr_len < raw_stderr.len();

        ExecProgramResponse {
            stdout: raw_stdout[..kept_stdout_len].to_vec(),
            stderr: raw_stderr[..kept_stderr_len].to_vec(),
            has_exit_code: exec_res.code.is_some(),
            exit_code: exec_res.code.unwrap_or(0),
            timed_out: exec_res.timed_out,
            truncated,
            error_code: String::new(),
        }
    }

    /// Runs a dedicated raw mux stream speaking revision 7 binary terminal records.
    pub async fn handle_records_stream(&self, stream: MuxStream) {
        tracing::debug!("opened terminal records stream");
        let stream = Arc::new(stream);
        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Vec<u8>>();

        // Send initial `0x41 hello` (revision 7, maxRecordBytes = 65600).
        let mut hello_buf = Vec::with_capacity(16);
        if encode_downstream_into(
            &DownstreamRecord::Hello {
                version: TERMINAL_RECORDS_VERSION,
                max_record_bytes: MAX_TERMINAL_RECORD_BYTES as u32,
            },
            &mut hello_buf,
        )
        .is_ok()
        {
            let _ = out_tx.send(hello_buf);
        }

        // Single writer task preserves record ordering and supports channel-level budget pacing.
        let budget_bps = Arc::new(AtomicU64::new(0));
        let writer_stream = Arc::clone(&stream);
        let writer_budget = Arc::clone(&budget_bps);
        let writer_task = tokio::spawn(async move {
            let mut next_allowed = Instant::now();
            while let Some(frame) = out_rx.recv().await {
                let bps = writer_budget.load(Ordering::Relaxed);
                if bps > 0 && !frame.is_empty() {
                    let now = Instant::now();
                    if next_allowed > now {
                        tokio::time::sleep(next_allowed - now).await;
                    }
                    let delay_ns = (frame.len() as u128 * 1_000_000_000u128) / u128::from(bps);
                    next_allowed =
                        Instant::now() + Duration::from_nanos(delay_ns.min(1_000_000_000) as u64);
                }
                if writer_stream.send(frame).await.is_err() {
                    break;
                }
            }
        });

        struct ActiveMount {
            viewer_id: u64,
            stream: Arc<SharedTerminalStream>,
            forwarder: tokio::task::JoinHandle<()>,
            expected_restart_pty: Option<(u32, u64)>,
        }

        let mut mounts: HashMap<u32, ActiveMount> = HashMap::new();
        let mut decoder = RecordDecoder::upstream();
        let mut encode_scratch = Vec::with_capacity(128);

        let send_record =
            |rec: &DownstreamRecord, scratch: &mut Vec<u8>, tx: &mpsc::UnboundedSender<Vec<u8>>| {
                scratch.clear();
                if encode_downstream_into(rec, scratch).is_ok() {
                    let _ = tx.send(scratch.clone());
                }
            };

        while let Ok(Some(chunk)) = stream.recv().await {
            let parsed = match decoder.push(&chunk) {
                Ok(records) => records,
                Err(_) => {
                    send_record(
                        &DownstreamRecord::End {
                            reason: ChannelEndReason::ProtocolError,
                        },
                        &mut encode_scratch,
                        &out_tx,
                    );
                    break;
                }
            };

            for record in parsed {
                match record {
                    UpstreamRecord::Budget { bytes_per_second } => {
                        budget_bps.store(u64::from(bytes_per_second), Ordering::Relaxed);
                    }
                    UpstreamRecord::Mount {
                        mount_id,
                        visible: _,
                        screen_only,
                        reference,
                        mode,
                    } => {
                        if let Some(prev) = mounts.remove(&mount_id) {
                            self.detach_viewer(&prev.stream, prev.viewer_id).await;
                            prev.forwarder.abort();
                        }

                        let (resumable, requested_cursor, initial_grid) = match &mode {
                            MountMode::Standard => (false, None, None),
                            MountMode::Resume(cursor) => (true, cursor.clone(), None),
                            MountMode::InitialGrid(grid) => (false, None, Some(*grid)),
                        };

                        let open_res = self
                            .open_or_resume_stream(
                                &reference,
                                requested_cursor.as_ref(),
                                screen_only,
                                initial_grid,
                            )
                            .await;

                        let (shared, start_offset, snapshot, expected_restart_pty) = match open_res
                        {
                            Ok(v) => v,
                            Err(reason) => {
                                send_record(
                                    &DownstreamRecord::Unmounted { mount_id, reason },
                                    &mut encode_scratch,
                                    &out_tx,
                                );
                                continue;
                            }
                        };

                        let viewer_id = self.inner.next_viewer_id.fetch_add(1, Ordering::Relaxed);
                        let (ctrl_tx, mut ctrl_rx) = mpsc::unbounded_channel();
                        shared.cancel_detach_timer();
                        {
                            let mut g = shared.state.lock().expect("stream state lock");
                            g.viewers.push(ViewerEntry {
                                viewer_id,
                                mount_id,
                                holder: ControlHolder::Computer,
                                control_tx: ctrl_tx,
                            });
                        }

                        // Send `mounted`, optional `resume_started`, initial `size`, and `control`.
                        send_record(
                            &DownstreamRecord::Mounted { mount_id },
                            &mut encode_scratch,
                            &out_tx,
                        );
                        if resumable {
                            let cursor_id = shared.cursor_id(&self.daemon_id());
                            send_record(
                                &DownstreamRecord::ResumeStarted {
                                    mount_id,
                                    cursor: TerminalResumeCursor {
                                        id: cursor_id,
                                        offset: start_offset,
                                    },
                                    snapshot,
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                        }
                        let initial_size = {
                            let g = shared.state.lock().expect("stream state lock");
                            g.ring.grid_at(start_offset).or_else(|| {
                                (g.cols > 0 && g.rows > 0).then_some(TerminalGrid {
                                    cols: g.cols,
                                    rows: g.rows,
                                })
                            })
                        };
                        if let Some(grid) = initial_size {
                            send_record(
                                &DownstreamRecord::Size {
                                    mount_id,
                                    cols: grid.cols,
                                    rows: grid.rows,
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                        }
                        let ctrl =
                            shared.control_snapshot_for(viewer_id, mount_id, 0, TakeResult::None);
                        send_record(&ctrl, &mut encode_scratch, &out_tx);
                        shared.broadcast_control(Some(viewer_id));

                        // Spawn output & control forwarder for this mount (reusing its frame buffer).
                        let fwd_stream = Arc::clone(&shared);
                        let fwd_tx = out_tx.clone();
                        let fwd_tracer = Arc::clone(&self.inner.tracer);
                        let forwarder = tokio::spawn(async move {
                            let mut cursor = start_offset;
                            let mut last_size_emitted = initial_size;
                            let mut frame_buf = Vec::with_capacity(4096);
                            let mut ctrl_buf = Vec::with_capacity(128);
                            loop {
                                // Drain any pending control events first.
                                while let Ok(ctrl_rec) = ctrl_rx.try_recv() {
                                    ctrl_buf.clear();
                                    if encode_downstream_into(&ctrl_rec, &mut ctrl_buf).is_ok()
                                        && fwd_tx.send(ctrl_buf.clone()).is_err()
                                    {
                                        return;
                                    }
                                }

                                // Emit any size event at the current cursor offset before data.
                                let (size_at_cursor, chunk_outcome, closed_reason, rx_at) = {
                                    let g = fwd_stream.state.lock().expect("stream state lock");
                                    if cursor < g.ring.start_offset() {
                                        // Viewer fell behind the 256 KiB ring window; end mount cleanly.
                                        (
                                            None,
                                            Ok(None),
                                            Some(UnmountReason::TerminalUnavailable),
                                            None,
                                        )
                                    } else {
                                        let size_ev = g
                                            .ring
                                            .next_size_after(cursor, true)
                                            .filter(|ev| ev.offset == cursor)
                                            .map(|ev| ev.grid)
                                            .filter(|&gr| last_size_emitted != Some(gr));
                                        if size_ev.is_some() {
                                            (size_ev, Ok(None), None, None)
                                        } else {
                                            frame_buf.clear();
                                            let res = g.ring.encode_chunk_into(
                                                mount_id,
                                                cursor,
                                                32 * 1024,
                                                &mut frame_buf,
                                            );
                                            let end_r = if g.closed && cursor >= g.ring.end_offset()
                                            {
                                                Some(
                                                    g.end_reason
                                                        .unwrap_or(UnmountReason::TerminalEnded),
                                                )
                                            } else {
                                                None
                                            };
                                            (None, res, end_r, g.last_core_rx_at)
                                        }
                                    }
                                };

                                if let Some(grid) = size_at_cursor {
                                    last_size_emitted = Some(grid);
                                    ctrl_buf.clear();
                                    if encode_downstream_into(
                                        &DownstreamRecord::Size {
                                            mount_id,
                                            cols: grid.cols,
                                            rows: grid.rows,
                                        },
                                        &mut ctrl_buf,
                                    )
                                    .is_ok()
                                        && fwd_tx.send(ctrl_buf.clone()).is_err()
                                    {
                                        return;
                                    }
                                    continue;
                                }

                                if let Ok(Some(bytes_sent)) = chunk_outcome {
                                    cursor += bytes_sent as u64;
                                    if fwd_tx.send(frame_buf.clone()).is_err() {
                                        return;
                                    }
                                    if let Some(rx_ts) = rx_at {
                                        fwd_tracer.record_output_hop(rx_ts.elapsed());
                                    }
                                    continue;
                                }

                                if let Some(reason) = closed_reason {
                                    ctrl_buf.clear();
                                    if encode_downstream_into(
                                        &DownstreamRecord::Unmounted { mount_id, reason },
                                        &mut ctrl_buf,
                                    )
                                    .is_ok()
                                    {
                                        let _ = fwd_tx.send(ctrl_buf.clone());
                                    }
                                    return;
                                }

                                let notified = fwd_stream.data_notify.notified();
                                // Re-check after registering `Notified` to avoid missed wakeups.
                                let has_more = {
                                    let g = fwd_stream.state.lock().expect("stream state lock");
                                    cursor < g.ring.end_offset() || g.closed
                                };
                                if has_more {
                                    continue;
                                }
                                tokio::select! {
                                    _ = notified => {}
                                    maybe_ctrl = ctrl_rx.recv() => {
                                        match maybe_ctrl {
                                            Some(ctrl_rec) => {
                                                ctrl_buf.clear();
                                                if encode_downstream_into(&ctrl_rec, &mut ctrl_buf).is_ok()
                                                    && fwd_tx.send(ctrl_buf.clone()).is_err()
                                                {
                                                    return;
                                                }
                                            }
                                            None => return,
                                        }
                                    }
                                }
                            }
                        });

                        mounts.insert(
                            mount_id,
                            ActiveMount {
                                viewer_id,
                                stream: shared,
                                forwarder,
                                expected_restart_pty,
                            },
                        );
                    }
                    UpstreamRecord::Unmount { mount_id } => {
                        if let Some(m) = mounts.remove(&mount_id) {
                            m.forwarder.abort();
                            self.detach_viewer(&m.stream, m.viewer_id).await;
                        }
                        send_record(
                            &DownstreamRecord::Unmounted {
                                mount_id,
                                reason: UnmountReason::Unmounted,
                            },
                            &mut encode_scratch,
                            &out_tx,
                        );
                    }
                    UpstreamRecord::Visibility { .. } => {}
                    UpstreamRecord::Take {
                        mount_id,
                        take_id,
                        cols,
                        rows,
                        resume,
                    } => {
                        let Some(m) = mounts.get(&mount_id) else {
                            continue;
                        };
                        let take_result = self
                            .handle_take(
                                &m.stream,
                                m.viewer_id,
                                TerminalGrid { cols, rows },
                                resume,
                                m.expected_restart_pty,
                            )
                            .await;
                        let reply = m.stream.control_snapshot_for(
                            m.viewer_id,
                            mount_id,
                            take_id,
                            take_result,
                        );
                        send_record(&reply, &mut encode_scratch, &out_tx);
                        if take_result == TakeResult::Taken {
                            m.stream.broadcast_control(Some(m.viewer_id));
                        }
                    }
                    UpstreamRecord::Resize {
                        mount_id,
                        epoch,
                        cols,
                        rows,
                    } => {
                        if let Some(m) = mounts.get(&mount_id) {
                            let g = m.stream.state.lock().expect("stream state lock");
                            if g.epoch == epoch
                                && let Some(lease) = &g.lease
                                && lease.viewer_id == m.viewer_id
                            {
                                let _ = lease.writer.send_resize(CoreGrid { cols, rows });
                            }
                        }
                    }
                    UpstreamRecord::Input {
                        mount_id,
                        epoch,
                        seq,
                        data,
                        trace,
                    } => {
                        let hop_start = Instant::now();
                        let receipt = match mounts.get(&mount_id) {
                            None => InputReceiptResult::Rejected {
                                reason: InputRejection::Unmounted,
                            },
                            Some(m) => {
                                let g = m.stream.state.lock().expect("stream state lock");
                                match &g.lease {
                                    None => InputReceiptResult::Rejected {
                                        reason: InputRejection::NotHeld,
                                    },
                                    Some(lease) if lease.viewer_id != m.viewer_id => {
                                        InputReceiptResult::Rejected {
                                            reason: InputRejection::NotHeld,
                                        }
                                    }
                                    Some(_) if g.epoch != epoch => InputReceiptResult::Rejected {
                                        reason: InputRejection::StaleEpoch,
                                    },
                                    Some(lease) => match lease.writer.send_input(&data) {
                                        Ok(()) => {
                                            self.inner.tracer.record_input_hop(hop_start.elapsed());
                                            InputReceiptResult::Accepted {
                                                written_at: trace.then(now_epoch_ms),
                                            }
                                        }
                                        Err(_) => InputReceiptResult::Rejected {
                                            reason: InputRejection::Unavailable,
                                        },
                                    },
                                }
                            }
                        };
                        send_record(
                            &DownstreamRecord::InputReceipt {
                                mount_id,
                                seq,
                                result: receipt,
                            },
                            &mut encode_scratch,
                            &out_tx,
                        );
                    }
                    UpstreamRecord::Reply {
                        mount_id,
                        epoch,
                        seq,
                        data,
                    } => {
                        let receipt = match mounts.get(&mount_id) {
                            None => InputReceiptResult::Rejected {
                                reason: InputRejection::Unmounted,
                            },
                            Some(m) => {
                                let g = m.stream.state.lock().expect("stream state lock");
                                match &g.lease {
                                    None => InputReceiptResult::Rejected {
                                        reason: InputRejection::NotHeld,
                                    },
                                    Some(lease) if lease.viewer_id != m.viewer_id => {
                                        InputReceiptResult::Rejected {
                                            reason: InputRejection::NotHeld,
                                        }
                                    }
                                    Some(_) if g.epoch != epoch => InputReceiptResult::Rejected {
                                        reason: InputRejection::StaleEpoch,
                                    },
                                    Some(lease) => match lease.writer.send_automatic_input(&data) {
                                        Ok(()) => InputReceiptResult::Accepted { written_at: None },
                                        Err(_) => InputReceiptResult::Rejected {
                                            reason: InputRejection::Unavailable,
                                        },
                                    },
                                }
                            }
                        };
                        send_record(
                            &DownstreamRecord::InputReceipt {
                                mount_id,
                                seq,
                                result: receipt,
                            },
                            &mut encode_scratch,
                            &out_tx,
                        );
                    }
                    UpstreamRecord::Cell {
                        mount_id,
                        width,
                        height,
                    } => {
                        if let Some(m) = mounts.get(&mount_id) {
                            let mut g = m.stream.state.lock().expect("stream state lock");
                            if let Some(lease) = g.lease.as_mut()
                                && lease.viewer_id == m.viewer_id
                            {
                                lease.display.cell = Some([u32::from(width), u32::from(height)]);
                                let _ = lease.writer.send_facts(&lease.display);
                            }
                        }
                    }
                    UpstreamRecord::Colors {
                        mount_id,
                        fg,
                        bg,
                        cursor,
                    } => {
                        if let Some(m) = mounts.get(&mount_id) {
                            let mut g = m.stream.state.lock().expect("stream state lock");
                            if let Some(lease) = g.lease.as_mut()
                                && lease.viewer_id == m.viewer_id
                            {
                                lease.display.fg = Some(format!("#{fg:06x}"));
                                lease.display.bg = Some(format!("#{bg:06x}"));
                                lease.display.cursor = Some(format!("#{cursor:06x}"));
                                let _ = lease.writer.send_facts(&lease.display);
                            }
                        }
                    }
                    UpstreamRecord::Image {
                        mount_id,
                        paste_id,
                        seq,
                        last,
                        ..
                    } => {
                        send_record(
                            &DownstreamRecord::InputReceipt {
                                mount_id,
                                seq,
                                result: InputReceiptResult::Accepted { written_at: None },
                            },
                            &mut encode_scratch,
                            &out_tx,
                        );
                        if last {
                            send_record(
                                &DownstreamRecord::Paste {
                                    mount_id,
                                    paste_id,
                                    result: PasteResult::Unsupported,
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                        }
                    }
                    UpstreamRecord::PasteCancel { .. } => {}
                    UpstreamRecord::FileUpload {
                        mount_id, paste_id, ..
                    } => {
                        send_record(
                            &DownstreamRecord::FileUploaded {
                                mount_id,
                                paste_id,
                                status: FileUploadStatus::Unsupported,
                            },
                            &mut encode_scratch,
                            &out_tx,
                        );
                    }
                }
            }
        }

        // Clean up all mounts when the client stream closes.
        for (_, m) in mounts.drain() {
            m.forwarder.abort();
            self.detach_viewer(&m.stream, m.viewer_id).await;
        }
        drop(out_tx);
        let _ = writer_task.await;
        stream.close();
    }

    async fn open_or_resume_stream(
        &self,
        reference: &TerminalReference,
        cursor: Option<&TerminalResumeCursor>,
        screen_only: bool,
        initial_grid: Option<TerminalGrid>,
    ) -> Result<(Arc<SharedTerminalStream>, u64, bool, Option<(u32, u64)>), UnmountReason> {
        if reference.environment_id != self.local_environment_id() {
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
                .map(|d| d.stream_id.as_str())
                .unwrap_or(cur.id.as_str());
            let existing = self.inner.streams.lock().await.get(lookup_id).cloned();
            if let Some(stream) = existing {
                let can_resume = {
                    let g = stream.state.lock().expect("stream state lock");
                    !g.closed
                        && stream.reference == *reference
                        && g.ring.can_resume(cur.offset)
                        && decoded
                            .as_ref()
                            .and_then(|d| d.pty)
                            .is_none_or(|(p, c)| g.pty_pid == Some(p) && g.pty_created_ms == c)
                };
                if can_resume {
                    return Ok((stream, cur.offset, false, None));
                }
                // Evict stale detached stream for the same terminal when cursor fell out of ring.
                if stream.is_detached() && stream.reference == *reference {
                    self.inner.streams.lock().await.remove(&stream.stream_id);
                    stream.close_and_drop_reader().await;
                }
            }
        }

        // 2. Open a fresh observing channel from `herdr-core` (snapshot = true).
        let (_, session) = self
            .find_core(&reference.core_id)
            .await
            .ok_or(UnmountReason::CoreUnavailable)?;

        let attach_grid = initial_grid.unwrap_or(TerminalGrid { cols: 80, rows: 24 });
        let params = TerminalAttachParams {
            caller: None,
            cols: attach_grid.cols,
            display: None,
            history: Some(if screen_only { 0 } else { 2000 }),
            observe: Some(true),
            resize_notifications: Some(true),
            resumed: if session.supports_size_control() {
                Some(true)
            } else {
                None
            },
            rows: attach_grid.rows,
            terminal: reference.address.clone(),
            size_control: if session.supports_size_control() {
                Some(true)
            } else {
                None
            },
        };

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

        let stream_id = uuid::Uuid::new_v4().simple().to_string()[..16].to_owned();
        let shared = self.spawn_shared_stream(
            stream_id.clone(),
            reference.clone(),
            channel,
            ring,
            term_pid,
            term_created,
            term_cols,
            term_rows,
            false,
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
                    tokio::spawn(async move {
                        old.close_and_drop_reader().await;
                    });
                }
            }
            if map.len() < MAX_STREAMS {
                map.insert(stream_id, Arc::clone(&shared));
            }
        }

        let expected_restart_pty = decoded.and_then(|d| (!same_daemon).then_some(d.pty).flatten());
        Ok((shared, 0, true, expected_restart_pty))
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn_shared_stream(
        &self,
        stream_id: String,
        reference: TerminalReference,
        mut channel: CoreTerminalChannel,
        ring: ResumeRing,
        pty_pid: Option<u32>,
        pty_created_ms: u64,
        cols: u16,
        rows: u16,
        had_control_before_restart: bool,
    ) -> Arc<SharedTerminalStream> {
        let observe_channel_id = channel.channel();
        let resize_notifications = channel.resize_notifications();
        let size_control = channel.size_control();
        let automatic_input = channel.automatic_input();
        let data_notify = Arc::new(Notify::new());
        let (stop_tx, mut stop_rx) = oneshot::channel::<()>();

        let shared = Arc::new(SharedTerminalStream {
            stream_id,
            reference,
            state: StdMutex::new(StreamInnerState {
                ring,
                closed: false,
                end_reason: None,
                pty_pid,
                pty_created_ms,
                cols,
                rows,
                observe_channel_id,
                resize_notifications,
                size_control,
                automatic_input,
                epoch: 1,
                lease: None,
                viewers: Vec::new(),
                had_control_before_restart,
                taken_since_boot: false,
                last_core_rx_at: None,
            }),
            data_notify: Arc::clone(&data_notify),
            reader_stop_tx: Mutex::new(Some(stop_tx)),
            reader_handle: Mutex::new(None),
            detach_timer: StdMutex::new(None),
        });

        let pump_stream = Arc::clone(&shared);
        let handle = tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    _ = &mut stop_rx => {
                        return channel;
                    }
                    frame = channel.next_frame() => {
                        match frame {
                            Some(Ok(AttachFrame::Data(data))) => {
                                let len = u32::try_from(data.len()).unwrap_or(u32::MAX);
                                {
                                    let mut g = pump_stream.state.lock().expect("stream state lock");
                                    g.last_core_rx_at = Some(Instant::now());
                                    g.ring.append_data(&data);
                                }
                                if len > 0 {
                                    let _ = channel.return_credit(len);
                                }
                                pump_stream.data_notify.notify_waiters();
                            }
                            Some(Ok(AttachFrame::Resize(grid)))
                            | Some(Ok(AttachFrame::SizeControl { grid, .. })) => {
                                {
                                    let mut g = pump_stream.state.lock().expect("stream state lock");
                                    g.cols = grid.cols;
                                    g.rows = grid.rows;
                                    g.ring.record_size(TerminalGrid {
                                        cols: grid.cols,
                                        rows: grid.rows,
                                    });
                                }
                                pump_stream.data_notify.notify_waiters();
                            }
                            Some(Err(_)) | None => {
                                {
                                    let mut g = pump_stream.state.lock().expect("stream state lock");
                                    g.closed = true;
                                    if g.end_reason.is_none() {
                                        g.end_reason = Some(UnmountReason::TerminalEnded);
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

    async fn handle_take(
        &self,
        stream: &Arc<SharedTerminalStream>,
        viewer_id: u64,
        grid: TerminalGrid,
        resume: bool,
        expected_restart_pty: Option<(u32, u64)>,
    ) -> TakeResult {
        {
            let g = stream.state.lock().expect("stream state lock");
            if g.closed {
                return TakeResult::Unavailable;
            }
            if resume {
                if let Some(lease) = &g.lease
                    && lease.viewer_id != viewer_id
                {
                    return TakeResult::Conflict;
                }
                if let Some((ep, ec)) = expected_restart_pty
                    && (g.pty_pid != Some(ep) || g.pty_created_ms != ec || g.taken_since_boot)
                {
                    return TakeResult::Conflict;
                }
            }
            // Fast path: viewer already owns the active lease -> just resize + bump epoch.
            if let Some(lease) = &g.lease
                && lease.viewer_id == viewer_id
            {
                let _ = lease.writer.send_resize(CoreGrid {
                    cols: grid.cols,
                    rows: grid.rows,
                });
                drop(g);
                let mut g = stream.state.lock().expect("stream state lock");
                g.epoch = g.epoch.saturating_add(1);
                return TakeResult::Taken;
            }
        }

        let Some((_, session)) = self.find_core(&stream.reference.core_id).await else {
            return TakeResult::Unavailable;
        };
        let params = TerminalAttachParams {
            caller: None,
            cols: grid.cols,
            display: None,
            history: Some(0),
            observe: Some(false),
            resize_notifications: Some(false),
            resumed: None,
            rows: grid.rows,
            terminal: stream.reference.address.clone(),
            size_control: None,
        };
        let mut active_ch = match session
            .attach_terminal(params, Some(Duration::from_secs(5)))
            .await
        {
            Ok(ch) => ch,
            Err(_) => return TakeResult::Unavailable,
        };
        let writer = active_ch.writer();

        // Drain inbound frames on the active channel and return byte credit immediately so
        // `herdr-core` flow control never stalls during sustained PTY output while leased.
        let drain_task = tokio::spawn(async move {
            while let Some(item) = active_ch.next_frame().await {
                match item {
                    Ok(AttachFrame::Data(data)) => {
                        let bytes = u32::try_from(data.len()).unwrap_or(u32::MAX);
                        if bytes > 0 {
                            let _ = active_ch.return_credit(bytes);
                        }
                    }
                    Ok(_) => {}
                    Err(_) => break,
                }
            }
        });

        let prev_lease = {
            let mut g = stream.state.lock().expect("stream state lock");
            if g.closed {
                drain_task.abort();
                writer.close();
                return TakeResult::Unavailable;
            }
            if resume
                && let Some(lease) = &g.lease
                && lease.viewer_id != viewer_id
            {
                drain_task.abort();
                writer.close();
                return TakeResult::Conflict;
            }
            g.epoch = g.epoch.saturating_add(1);
            g.taken_since_boot = true;
            g.lease.replace(ActiveLease {
                viewer_id,
                holder: ControlHolder::Computer,
                writer,
                drain_task,
                display: CoreDisplay::default(),
            })
        };
        if let Some(old) = prev_lease {
            old.close();
        }
        TakeResult::Taken
    }

    async fn detach_viewer(&self, stream: &Arc<SharedTerminalStream>, viewer_id: u64) {
        let (released_lease, now_empty) = {
            let mut g = stream.state.lock().expect("stream state lock");
            g.viewers.retain(|v| v.viewer_id != viewer_id);
            let released = if g.lease.as_ref().is_some_and(|l| l.viewer_id == viewer_id) {
                g.epoch = g.epoch.saturating_add(1);
                g.lease.take()
            } else {
                None
            };
            (released, g.viewers.is_empty())
        };
        if let Some(lease) = released_lease {
            lease.close();
            stream.broadcast_control(None);
        } else if !now_empty {
            stream.broadcast_control(None);
        }
        if now_empty {
            self.schedule_detach_grace(Arc::clone(stream));
        }
    }

    fn schedule_detach_grace(&self, stream: Arc<SharedTerminalStream>) {
        stream.cancel_detach_timer();
        let mgr = self.clone();
        let stream_for_timer = Arc::clone(&stream);
        let handle = tokio::spawn(async move {
            tokio::time::sleep(DETACH_GRACE).await;
            if stream_for_timer.is_detached() {
                mgr.inner
                    .streams
                    .lock()
                    .await
                    .remove(&stream_for_timer.stream_id);
                stream_for_timer.close_and_drop_reader().await;
            }
        });
        *stream.detach_timer.lock().expect("timer lock") = Some(handle);
    }
}

fn synthetic_terminal(hs: &HandoffStream) -> CoreTerminal {
    CoreTerminal {
        address: hs.address.clone(),
        argv: Vec::new(),
        cols: hs.cols as u16,
        created_ms: hs.pty_created_ms,
        cwd: String::new(),
        die_with_parent: false,
        exit_code: None,
        finished_ms: None,
        first_message: None,
        foreground: None,
        identity: String::new(),
        keep: false,
        labels: BTreeMap::new(),
        name: None,
        notify: false,
        parent: None,
        paste_gap_ms: None,
        pid: (hs.pty_pid != 0).then_some(hs.pty_pid),
        reason: None,
        records: BTreeMap::new(),
        reported: false,
        rm: false,
        rows: hs.rows as u16,
        screen: herdr_client::types::ScreenExactness::Exact,
        signal: None,
        state: TerminalState::Live,
        status: None,
        status_ms: None,
        stop: None,
        submit: None,
        template: None,
        title: String::new(),
        turn: 0,
    }
}

fn is_not_found_or_finished(err: &herdr_client::error::CoreError) -> bool {
    matches!(
        err,
        herdr_client::error::CoreError::Rpc(rpc)
            if matches!(
                rpc.kind,
                herdr_client::types::CoreErrorKind::NotFound
                    | herdr_client::types::CoreErrorKind::Finished
            )
    )
}

async fn read_layout_spaces(
    session: &CoreSession,
    names: &HashMap<String, String>,
    cwds: &HashMap<String, String>,
) -> Vec<CatalogSpace> {
    let Ok(doc) = session
        .doc_get(herdr_client::layout::HERDR_APP_DOC_NAME)
        .await
    else {
        return Vec::new();
    };
    let Some(spaces_val) = doc
        .value
        .get("spaces")
        .and_then(serde_json::Value::as_array)
    else {
        return Vec::new();
    };
    let mut spaces = Vec::with_capacity(spaces_val.len());
    for (idx, sp) in spaces_val.iter().enumerate() {
        let Some(id) = sp.get("id").and_then(serde_json::Value::as_str) else {
            continue;
        };
        let mut first_cwd: Option<String> = None;
        let mut tabs = Vec::new();
        if let Some(tabs_val) = sp.get("tabs").and_then(serde_json::Value::as_array) {
            for tab in tabs_val {
                let Some(tab_id) = tab.get("id").and_then(serde_json::Value::as_str) else {
                    continue;
                };
                let mut panes = Vec::new();
                if let Some(root) = tab.get("root") {
                    collect_layout_panes(root, names, cwds, &mut panes, &mut first_cwd);
                }
                let tab_name = tab
                    .get("name")
                    .and_then(serde_json::Value::as_str)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(tab_id)
                    .to_owned();
                tabs.push(CatalogTab {
                    id: tab_id.to_owned(),
                    name: tab_name,
                    panes,
                });
            }
        }
        let checkout_directory = match first_cwd.as_deref() {
            Some(dir) if Path::new(dir).is_absolute() => git_checkout_root(dir).await,
            _ => None,
        };
        let space_name = sp
            .get("name")
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .or_else(|| {
                checkout_directory
                    .as_deref()
                    .and_then(|p| Path::new(p).file_name())
                    .and_then(|n| n.to_str())
                    .map(ToOwned::to_owned)
            })
            .unwrap_or_else(|| format!("Space {}", idx + 1));

        spaces.push(CatalogSpace {
            id: id.to_owned(),
            name: space_name,
            checkout_directory: checkout_directory.unwrap_or_default(),
            tabs,
        });
    }
    spaces
}

fn collect_layout_panes(
    node: &serde_json::Value,
    names: &HashMap<String, String>,
    cwds: &HashMap<String, String>,
    panes: &mut Vec<CatalogPane>,
    first_cwd: &mut Option<String>,
) {
    if node.get("type").and_then(serde_json::Value::as_str) == Some("block") {
        let addr = node
            .get("content")
            .and_then(|c| c.get("terminal"))
            .and_then(serde_json::Value::as_str);
        if let Some(addr) = addr
            && let Some(fallback_name) = names.get(addr)
        {
            if first_cwd.is_none()
                && let Some(dir) = cwds.get(addr)
            {
                *first_cwd = Some(dir.clone());
            }
            let pane_id = node
                .get("id")
                .and_then(serde_json::Value::as_str)
                .unwrap_or(addr);
            let title = node
                .get("title")
                .and_then(serde_json::Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(fallback_name.as_str());
            panes.push(CatalogPane {
                id: pane_id.to_owned(),
                name: title.to_owned(),
                terminal_address: addr.to_owned(),
            });
        }
        return;
    }
    if let Some(children) = node.get("children").and_then(serde_json::Value::as_array) {
        for child in children {
            collect_layout_panes(child, names, cwds, panes, first_cwd);
        }
    }
}

async fn git_checkout_root(cwd: &str) -> Option<String> {
    let out = tokio::process::Command::new("git")
        .args(["rev-parse", "--show-toplevel"])
        .current_dir(cwd)
        .output()
        .await
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8(out.stdout).ok()?;
    let trimmed = text.trim_end_matches(&['\n', '\r'][..]);
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}
