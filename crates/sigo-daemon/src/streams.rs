//! Daemon terminal streams module: shared `herdr-core` subscriptions, 256 KiB resume rings,
//! revision 7 binary terminal records over dedicated mux streams, control leases, local send/exec,
//! and seamless restart handoff (ADR-0028, ADR-0063, ADR-0072).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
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
    CoreTerminalWriter, HeartbeatOutcome,
};
use herdr_client::types::{
    Display as CoreDisplay, MachineState, Terminal as CoreTerminal, TerminalAttachParams,
    TerminalListParams, TerminalState,
};
use serde::{Deserialize, Serialize};
use sigo_channel::session::MuxStream;
use sigo_protocol::terminal::v1::{
    CatalogPane, CatalogSpace, CatalogTab, CatalogTarget, ExecProgramRequest, ExecProgramResponse,
    ListCatalogResponse, SendInputRequest, SendInputResponse, TerminalSummary,
};
use sigo_records::records::{
    ChannelEndReason, ControlHolder, ControlOwner, DownstreamRecord, FileUploadStatus,
    InputReceiptResult, InputRejection, MAX_RECORD_VIEWERS, MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
    MAX_TERMINAL_RECORD_BYTES, MountMode, PasteResult, RecordDecoder, TERMINAL_RECORDS_VERSION,
    TakeResult, TerminalGrid, TerminalReference, TerminalResumeCursor, UnmountReason,
    UpstreamRecord, encode_downstream_into,
};
use tokio::sync::{Mutex, Notify, mpsc, oneshot, watch};

use crate::account_link::{AccountLinker, read_environment_id_if_exists};
use crate::core_manage::CoreManager;
use crate::core_probe::CoreConfig;
use crate::environment_projection::EnvironmentProjectionHub;
use crate::handoff::{
    HandoffCore, HandoffCredit, HandoffEnvelope, HandoffSizeEvent, HandoffStream,
};
use crate::relay_link::{RelayState, read_environment_snapshot};
use crate::resume_ring::{RESUME_RING_CAPACITY, ResumeRing, ResumeRingSnapshot, SizeEvent};
use crate::supervisor::SupervisionRegistry;
use crate::terminal_images::{
    LandingChunk, LandingKind, MachineLandingTarget, MountImages, MountLandingCallbacks,
    TerminalLandingRoute,
};

/// Detached streams keep draining and retaining their 256 KiB resume ring for 30 seconds.
const DETACH_GRACE: Duration = Duration::from_secs(30);

/// Maximum concurrent retained resumable streams per daemon (matches TS `terminal-replay.ts`).
const MAX_STREAMS: usize = 128;

/// Maximum simultaneous mounts on one records channel (matches TS `DataChannel.MAX_MOUNTS`).
const MAX_MOUNTS_PER_CHANNEL: usize = 512;

/// Hidden-mount output coalescing window in milliseconds (matches TS `HIDDEN_FLUSH_MS`).
const HIDDEN_FLUSH_MS: u64 = 500;

/// Unheld settle window for hidden mounts after attach or resize (matches TS `HIDDEN_SETTLE_MS`).
const HIDDEN_SETTLE_MS: u64 = 1000;

/// Competing unfocused bulk yield window after interactive input (matches TS `INTERACTIVE_YIELD_MS`).
const INTERACTIVE_YIELD_MS: u64 = 16;

/// Interactive small-packet threshold (matches TS `INTERACTIVE_BYTES`).
const INTERACTIVE_BYTES: u64 = 4 * 1024;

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

struct ViewerEntry {
    viewer_id: u64,
    presence_key: String,
    mount_id: u32,
    holder: ControlHolder,
    visible: bool,
    control_tx: mpsc::UnboundedSender<DownstreamRecord>,
    images: Arc<StdMutex<MountImages>>,
}

struct ActiveLease {
    viewer_id: u64,
    holder: ControlHolder,
    writer: CoreTerminalWriter,
    drain_task: tokio::task::JoinHandle<()>,
    display: CoreDisplay,
    suspended: bool,
}

impl ActiveLease {
    fn close(self) {
        self.drain_task.abort();
        self.writer.close();
    }
}

struct ControlGroupState {
    epoch: u32,
    lease: Option<ActiveLease>,
    viewers: Vec<ViewerEntry>,
    /// True if a viewer held control immediately prior to a planned daemon restart.
    had_control_before_restart: bool,
    /// True once any viewer takes control after boot (used for guarded resume take).
    taken_since_boot: bool,
}

/// Shared control arbitration (epochs, active/suspended leases, viewer presence) for one terminal
/// across all connected records channels and mounts (ADR-0016, ADR-0028, ADR-0049).
struct TerminalControlGroup {
    state: StdMutex<ControlGroupState>,
}

impl TerminalControlGroup {
    fn new(had_control_before_restart: bool) -> Self {
        Self {
            state: StdMutex::new(ControlGroupState {
                epoch: 1,
                lease: None,
                viewers: Vec::new(),
                had_control_before_restart,
                taken_since_boot: false,
            }),
        }
    }

    fn presence_for(viewers: &[ViewerEntry], exclude_presence_key: &str) -> Vec<ControlHolder> {
        let mut seen = HashSet::new();
        let mut seen_computer = false;
        let mut out = Vec::new();
        for v in viewers {
            if !v.visible || v.presence_key == exclude_presence_key {
                continue;
            }
            if matches!(v.holder, ControlHolder::Computer) {
                if seen_computer {
                    continue;
                }
                seen_computer = true;
            } else if !seen.insert(v.presence_key.as_str()) {
                continue;
            }
            out.push(v.holder.clone());
            if out.len() >= MAX_RECORD_VIEWERS {
                break;
            }
        }
        out
    }

    fn owner_for(lease: Option<&ActiveLease>, viewer_id: u64) -> ControlOwner {
        match lease {
            Some(l) if !l.suspended => {
                if l.viewer_id == viewer_id {
                    ControlOwner::SelfOwned
                } else {
                    ControlOwner::Other(l.holder.clone())
                }
            }
            _ => ControlOwner::None,
        }
    }

    fn holds(&self, viewer_id: u64, epoch: u32) -> Result<(), InputRejection> {
        let g = self.state.lock().expect("control group lock");
        match &g.lease {
            None => Err(InputRejection::NotHeld),
            Some(l) if l.viewer_id != viewer_id || l.suspended => Err(InputRejection::NotHeld),
            Some(_) if g.epoch != epoch => Err(InputRejection::StaleEpoch),
            Some(_) => Ok(()),
        }
    }

    fn broadcast_control(&self, exclude_viewer_id: Option<u64>, cancel_files: bool) {
        let (targets, images_to_cancel) = {
            let g = self.state.lock().expect("control group lock");
            let mut targets = Vec::with_capacity(g.viewers.len());
            let mut images = Vec::new();
            for v in &g.viewers {
                if cancel_files {
                    images.push(Arc::clone(&v.images));
                }
                if exclude_viewer_id == Some(v.viewer_id) {
                    continue;
                }
                let rec = DownstreamRecord::Control {
                    mount_id: v.mount_id,
                    epoch: g.epoch,
                    take_id: 0,
                    take: TakeResult::None,
                    owner: Self::owner_for(g.lease.as_ref(), v.viewer_id),
                    viewers: Self::presence_for(&g.viewers, &v.presence_key),
                };
                targets.push((v.control_tx.clone(), rec));
            }
            (targets, images)
        };
        for img in images_to_cancel {
            img.lock().expect("mount images lock").cancel_files();
        }
        for (tx, rec) in targets {
            let _ = tx.send(rec);
        }
    }

    fn control_snapshot_for(
        &self,
        viewer_id: u64,
        presence_key: &str,
        mount_id: u32,
        take_id: u32,
        take: TakeResult,
    ) -> DownstreamRecord {
        let g = self.state.lock().expect("control group lock");
        DownstreamRecord::Control {
            mount_id,
            epoch: g.epoch,
            take_id,
            take,
            owner: Self::owner_for(g.lease.as_ref(), viewer_id),
            viewers: Self::presence_for(&g.viewers, presence_key),
        }
    }

    fn apply_display_facts(&self, viewer_id: u64, display: &CoreDisplay) {
        if display.cell.is_none()
            && display.fg.is_none()
            && display.bg.is_none()
            && display.cursor.is_none()
        {
            return;
        }
        let mut g = self.state.lock().expect("control group lock");
        if let Some(lease) = g.lease.as_mut()
            && lease.viewer_id == viewer_id
        {
            if let Some(cell) = display.cell {
                lease.display.cell = Some(cell);
            }
            if let Some(fg) = &display.fg {
                lease.display.fg = Some(fg.clone());
            }
            if let Some(bg) = &display.bg {
                lease.display.bg = Some(bg.clone());
            }
            if let Some(cursor) = &display.cursor {
                lease.display.cursor = Some(cursor.clone());
            }
            let _ = lease.writer.send_facts(&lease.display);
        }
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
    active_viewers: usize,
    /// Timestamp of the last byte arrival from core (for daemon hop latency measurement).
    last_core_rx_at: Option<Instant>,
}

struct SharedTerminalStream {
    stream_id: String,
    resume_scope: String,
    reference: TerminalReference,
    socket_path: PathBuf,
    machine: Option<MachineLandingTarget>,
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

    fn landing_route(&self) -> Option<TerminalLandingRoute> {
        let (pid, created_ms) = self.pty_identity()?;
        if self.socket_path.as_os_str().is_empty() {
            return None;
        }
        Some(TerminalLandingRoute {
            socket_path: self.socket_path.clone(),
            core_id: self.reference.core_id.clone(),
            address: self.reference.address.clone(),
            pid,
            created_ms,
            machine: self.machine.clone(),
        })
    }

    fn cursor_id(&self, daemon_id: &str) -> String {
        encode_cursor_id(daemon_id, &self.stream_id, self.pty_identity())
    }

    fn cancel_detach_timer(&self) {
        if let Some(handle) = self.detach_timer.lock().expect("timer lock").take() {
            handle.abort();
        }
    }

    fn is_detached(&self) -> bool {
        self.state.lock().expect("stream state lock").active_viewers == 0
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
        {
            let mut g = self.state.lock().expect("stream state lock");
            g.closed = true;
            if g.end_reason.is_none() {
                g.end_reason = Some(UnmountReason::TerminalEnded);
            }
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
    environment_projection: EnvironmentProjectionHub,
    blocked_machines: StdMutex<HashMap<String, HashSet<String>>>,
    daemon_id: StdMutex<String>,
    generation: AtomicU64,
    next_viewer_id: AtomicU64,
    next_channel_session_id: AtomicU64,
    cores: Mutex<HashMap<String, CoreConnectionEntry>>,
    terminal_cores: Mutex<HashMap<String, CoreConnectionEntry>>,
    streams: Mutex<HashMap<String, Arc<SharedTerminalStream>>>,
    controls: Mutex<HashMap<TerminalReference, Arc<TerminalControlGroup>>>,
    on_device_observe: StdMutex<Option<DeviceObserveCallback>>,
    tracer: Arc<LatencyTracer>,
}

/// Callback invoked whenever a Trusted device mounts/observes a `(core_id, address)` terminal.
pub type DeviceObserveCallback = Arc<dyn Fn(&str, &str) + Send + Sync>;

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
                environment_projection: EnvironmentProjectionHub::new(),
                blocked_machines: StdMutex::new(HashMap::new()),
                daemon_id: StdMutex::new(daemon_id),
                generation: AtomicU64::new(1),
                next_viewer_id: AtomicU64::new(1),
                next_channel_session_id: AtomicU64::new(1),
                cores: Mutex::new(HashMap::new()),
                terminal_cores: Mutex::new(HashMap::new()),
                streams: Mutex::new(HashMap::new()),
                controls: Mutex::new(HashMap::new()),
                on_device_observe: StdMutex::new(None),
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

    pub fn environment_projection(&self) -> &EnvironmentProjectionHub {
        &self.inner.environment_projection
    }

    /// Updates the set of machine names locked in `identity_mismatch` on `host_core_id` so
    /// terminal attaches and writes refuse routing to impostor cores at the same address.
    pub fn set_blocked_machines(&self, host_core_id: &str, names: HashSet<String>) {
        let mut guard = self
            .inner
            .blocked_machines
            .lock()
            .expect("blocked machines lock");
        if names.is_empty() {
            guard.remove(host_core_id);
        } else {
            guard.insert(host_core_id.to_owned(), names);
        }
    }

    pub fn is_machine_blocked(&self, host_core_id: &str, machine_name: &str) -> bool {
        self.inner
            .blocked_machines
            .lock()
            .expect("blocked machines lock")
            .get(host_core_id)
            .is_some_and(|set| set.contains(machine_name))
    }

    pub fn with_tracer(self, tracer: Arc<LatencyTracer>) -> Self {
        Self {
            inner: Arc::new(TerminalStreamManagerInner {
                state_dir: self.inner.state_dir.clone(),
                core_config: self.inner.core_config.clone(),
                core_manager: self.inner.core_manager.clone(),
                account_linker: self.inner.account_linker.clone(),
                environment_projection: EnvironmentProjectionHub::new(),
                blocked_machines: StdMutex::new(HashMap::new()),
                daemon_id: StdMutex::new(self.daemon_id()),
                generation: AtomicU64::new(self.generation()),
                next_viewer_id: AtomicU64::new(1),
                next_channel_session_id: AtomicU64::new(1),
                cores: Mutex::new(HashMap::new()),
                terminal_cores: Mutex::new(HashMap::new()),
                streams: Mutex::new(HashMap::new()),
                controls: Mutex::new(HashMap::new()),
                on_device_observe: StdMutex::new(None),
                tracer,
            }),
        }
    }

    async fn control_group_for(&self, reference: &TerminalReference) -> Arc<TerminalControlGroup> {
        let mut map = self.inner.controls.lock().await;
        Arc::clone(
            map.entry(reference.clone())
                .or_insert_with(|| Arc::new(TerminalControlGroup::new(false))),
        )
    }

    pub fn tracer(&self) -> &Arc<LatencyTracer> {
        &self.inner.tracer
    }

    /// Registers a hook called whenever a Trusted device mounts/observes a terminal (used by
    /// Desktop handoff to clear a handoff card once opened on another device).
    pub fn set_on_device_observe(&self, callback: DeviceObserveCallback) {
        *self
            .inner
            .on_device_observe
            .lock()
            .expect("on_device_observe lock") = Some(callback);
    }

    /// Returns `true` while any Trusted device has a visible mount observing `(core_id, address)`
    /// (suppresses push notifications for actively viewed terminals).
    pub async fn is_observed_by_device(
        &self,
        environment_id: &str,
        core_id: &str,
        address: &str,
    ) -> bool {
        let key = TerminalReference {
            environment_id: environment_id.to_owned(),
            core_id: core_id.to_owned(),
            address: address.to_owned(),
        };
        let group = {
            let map = self.inner.controls.lock().await;
            map.get(&key).cloned()
        };
        let Some(group) = group else {
            return false;
        };
        let cg = group.state.lock().expect("control group lock");
        cg.viewers
            .iter()
            .any(|v| v.visible && matches!(v.holder, ControlHolder::Device { .. }))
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

            self.inner.terminal_cores.lock().await.insert(
                core.core_id.clone(),
                CoreConnectionEntry {
                    socket_path: PathBuf::from(&core.socket_path),
                    session: session.clone(),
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
                let reference = TerminalReference {
                    environment_id: hs.environment_id.clone(),
                    core_id: hs.core_id.clone(),
                    address: hs.address.clone(),
                };
                if hs.had_control_holder {
                    let ctrl = self.control_group_for(&reference).await;
                    ctrl.state
                        .lock()
                        .expect("control group lock")
                        .had_control_before_restart = true;
                }
                let routed_address = hs.address.clone();
                let shared = self.spawn_shared_stream(
                    hs.stream_id.clone(),
                    "local".to_owned(),
                    reference,
                    PathBuf::from(&core.socket_path),
                    session.clone(),
                    routed_address,
                    None,
                    channel,
                    ring,
                    hs.pty_pid.ne(&0).then_some(hs.pty_pid),
                    hs.pty_created_ms,
                    hs.cols as u16,
                    hs.rows as u16,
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

        let mut stopped_streams: Vec<(
            Arc<SharedTerminalStream>,
            Option<CoreTerminalChannel>,
            bool,
        )> = Vec::with_capacity(streams.len());

        for stream in streams {
            stream.cancel_detach_timer();
            let had_holder = {
                let controls = self.inner.controls.lock().await;
                if let Some(ctrl) = controls.get(&stream.reference) {
                    let mut cg = ctrl.state.lock().expect("control group lock");
                    let had = cg.lease.as_ref().is_some_and(|l| !l.suspended);
                    if let Some(lease) = cg.lease.take() {
                        lease.close();
                    }
                    cg.had_control_before_restart = had;
                    had
                } else {
                    false
                }
            };
            if let Some(stop_tx) = stream.reader_stop_tx.lock().await.take() {
                let _ = stop_tx.send(());
            }
            let ch = if let Some(handle) = stream.reader_handle.lock().await.take() {
                handle.await.ok()
            } else {
                None
            };
            stopped_streams.push((stream, ch, had_holder));
        }

        // 2. Export every live terminal `CoreSession` (flushes outbound CLOSE frames for active
        //    channels, detaches the live Unix socket fd + `unparsed_inbound` + `outstanding_credit`).
        let cores: Vec<(String, CoreConnectionEntry)> = {
            let mut map = self.inner.terminal_cores.lock().await;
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
        for (stream, maybe_ch, had_control_holder) in stopped_streams {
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
                had_control_holder,
            });
        }

        (handoff_cores, handoff_streams, owned_fds)
    }

    pub async fn close_all(&self) {
        self.inner.environment_projection.stop().await;
        let streams: Vec<Arc<SharedTerminalStream>> = {
            let mut map = self.inner.streams.lock().await;
            map.drain().map(|(_, v)| v).collect()
        };
        for stream in streams {
            stream.close_and_drop_reader().await;
        }
        let controls: Vec<Arc<TerminalControlGroup>> = {
            let mut map = self.inner.controls.lock().await;
            map.drain().map(|(_, v)| v).collect()
        };
        for ctrl in controls {
            let lease = ctrl.state.lock().expect("control group lock").lease.take();
            if let Some(lease) = lease {
                lease.close();
            }
        }
        let terminal_cores: Vec<CoreConnectionEntry> = {
            let mut map = self.inner.terminal_cores.lock().await;
            map.drain().map(|(_, v)| v).collect()
        };
        for entry in terminal_cores {
            entry.session.close("daemon shutting down");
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
            let idle_heartbeat_ms = std::env::var("SIGO_CORE_IDLE_HEARTBEAT_MS")
                .ok()
                .and_then(|v| v.trim().parse::<u64>().ok())
                .filter(|&v| v > 0)
                .unwrap_or(15_000);
            let probe_timeout_ms = std::env::var("SIGO_CORE_PROBE_TIMEOUT_MS")
                .ok()
                .and_then(|v| v.trim().parse::<u64>().ok())
                .filter(|&v| v > 0)
                .unwrap_or(2_000);
            let opts = CoreSessionOptions {
                framed: true,
                idle_heartbeat: Some(Duration::from_millis(idle_heartbeat_ms)),
                probe_timeout: Duration::from_millis(probe_timeout_ms),
                ..Default::default()
            };
            match CoreSession::connect(socket, opts).await {
                Ok(session) => {
                    let core_id = session.core_id().to_owned();
                    if self.inner.core_manager.is_suspended() {
                        session.pause_heartbeat();
                    }
                    let power_session = session.clone();
                    let mut power_rx = self.inner.core_manager.subscribe_power();
                    let core_mgr_for_hb = self.inner.core_manager.clone();
                    let socket_for_hb = socket.clone();
                    let mut hb_rx = session.subscribe_heartbeats();
                    let proj_for_hb = self.inner.environment_projection.clone();
                    tokio::spawn(async move {
                        let mut last_suspended = power_rx.borrow().suspended;
                        loop {
                            if !power_session.is_open() {
                                break;
                            }
                            tokio::select! {
                                changed = power_rx.changed() => {
                                    if changed.is_err() {
                                        break;
                                    }
                                    let suspended = power_rx.borrow().suspended;
                                    if suspended != last_suspended {
                                        last_suspended = suspended;
                                        if suspended {
                                            power_session.pause_heartbeat();
                                        } else {
                                            let _ = power_session.resume_heartbeat(true).await;
                                        }
                                    }
                                }
                                ev = hb_rx.recv() => {
                                    match ev {
                                        Ok(hb) => {
                                            let elapsed = hb.duration.as_millis().min(u128::from(u32::MAX)) as u32;
                                            match hb.outcome {
                                                HeartbeatOutcome::Ok => {}
                                                HeartbeatOutcome::IdentityChanged => {
                                                    if !core_mgr_for_hb.is_suspended() {
                                                        core_mgr_for_hb.log().record_unreachable(
                                                            std::slice::from_ref(&socket_for_hb),
                                                            "identity",
                                                            "identity_changed",
                                                            Some(elapsed),
                                                        );
                                                    }
                                                    proj_for_hb.notify_core_lost("identity", "identity_changed");
                                                    break;
                                                }
                                                HeartbeatOutcome::Failed(code) => {
                                                    let code_str = format!("{code:?}").to_lowercase();
                                                    if !core_mgr_for_hb.is_suspended() {
                                                        core_mgr_for_hb.log().record_unreachable(
                                                            std::slice::from_ref(&socket_for_hb),
                                                            "heartbeat",
                                                            &code_str,
                                                            Some(elapsed),
                                                        );
                                                    }
                                                    proj_for_hb.notify_core_lost("heartbeat", &code_str);
                                                    break;
                                                }
                                            }
                                        }
                                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                                    }
                                }
                            }
                        }
                    });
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

    async fn terminal_session_for(&self, core_id: &str, socket_path: &Path) -> Option<CoreSession> {
        {
            let guard = self.inner.terminal_cores.lock().await;
            if let Some(entry) = guard.get(core_id)
                && entry.session.is_open()
                && entry.socket_path == socket_path
            {
                return Some(entry.session.clone());
            }
        }
        let opts = CoreSessionOptions {
            framed: true,
            idle_heartbeat: None,
            ..Default::default()
        };
        let session = CoreSession::connect(socket_path, opts).await.ok()?;
        let mut guard = self.inner.terminal_cores.lock().await;
        if let Some(existing) = guard.get(core_id)
            && existing.session.is_open()
            && existing.socket_path == socket_path
        {
            session.close("duplicate terminal session");
            return Some(existing.session.clone());
        }
        guard.insert(
            core_id.to_owned(),
            CoreConnectionEntry {
                socket_path: socket_path.to_path_buf(),
                session: session.clone(),
            },
        );
        Some(session)
    }

    async fn resolve_terminal_target(
        &self,
        reference: &TerminalReference,
    ) -> Option<(PathBuf, CoreSession, String, Option<MachineLandingTarget>)> {
        if let Some((path, _control)) = self.find_core(&reference.core_id).await {
            let session = self.terminal_session_for(&reference.core_id, &path).await?;
            return Some((path, session, reference.address.clone(), None));
        }
        let cores = self.refresh_cores().await;
        for (host_core_id, socket_path, control_session) in cores {
            let Ok(machines) = control_session.machine_list().await else {
                continue;
            };
            for machine in machines.machines {
                if machine.id == reference.core_id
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

    /// Returns all currently reachable `herdr-core` sessions for local projection/verification.
    pub(crate) async fn list_core_sessions(&self) -> Vec<(String, PathBuf, CoreSession)> {
        self.refresh_cores().await
    }

    /// Returns true when `(core_id, address)` addresses an `hc machine` target rather than a local
    /// `herdr-core` terminal.
    pub async fn is_machine_target(&self, core_id: &str, address: &str) -> bool {
        if address.contains('/') {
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
            if machines.machines.iter().any(|m| m.id == core_id) {
                return true;
            }
        }
        false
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
            name: crate::account_link::resolve_environment_name(),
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

    /// Runs a dedicated raw mux stream speaking revision 7 binary terminal records as the Local owner.
    pub async fn handle_records_stream(&self, stream: MuxStream) {
        self.handle_records_stream_scoped(
            stream,
            ControlHolder::Computer,
            "local".to_owned(),
            None,
        )
        .await;
    }

    /// Runs a dedicated raw mux stream speaking revision 7 binary terminal records with an explicit
    /// `ControlHolder` identity and optional revocation watcher (for Trusted devices over Relay).
    pub async fn handle_records_stream_as(
        &self,
        stream: MuxStream,
        holder: ControlHolder,
        revocation_rx: Option<watch::Receiver<bool>>,
    ) {
        self.handle_records_stream_scoped_with_control(
            stream,
            holder,
            "relay".to_owned(),
            revocation_rx,
            true,
        )
        .await;
    }

    /// Evicts and closes all retained resumable terminal streams belonging to `resume_scope`
    /// (fencing pre-revocation cursors immediately when a device is revoked).
    pub async fn evict_resume_scope(&self, resume_scope: &str) {
        let evicted: Vec<Arc<SharedTerminalStream>> = {
            let mut map = self.inner.streams.lock().await;
            let keys: Vec<String> = map
                .iter()
                .filter(|(_, s)| s.resume_scope == resume_scope)
                .map(|(k, _)| k.clone())
                .collect();
            keys.into_iter().filter_map(|k| map.remove(&k)).collect()
        };
        for stream in evicted {
            stream.close_and_drop_reader().await;
        }
    }

    /// Runs a dedicated raw mux stream speaking revision 7 binary terminal records with an explicit
    /// `ControlHolder` identity, resume-cursor isolation scope, and optional revocation watcher.
    pub async fn handle_records_stream_scoped(
        &self,
        stream: MuxStream,
        holder: ControlHolder,
        resume_scope: String,
        revocation_rx: Option<watch::Receiver<bool>>,
    ) {
        self.handle_records_stream_scoped_with_control(
            stream,
            holder,
            resume_scope,
            revocation_rx,
            true,
        )
        .await;
    }

    /// Runs a dedicated raw mux stream speaking revision 7 binary terminal records with explicit
    /// control-takeover authorization (`allow_control = false` blocks `Take` for write-disabled
    /// CLI-originated Relay streams while keeping observation live).
    pub async fn handle_records_stream_with_control(
        &self,
        stream: MuxStream,
        holder: ControlHolder,
        revocation_rx: Option<watch::Receiver<bool>>,
        allow_control: bool,
    ) {
        self.handle_records_stream_scoped_with_control(
            stream,
            holder,
            "relay".to_owned(),
            revocation_rx,
            allow_control,
        )
        .await;
    }

    /// Runs a dedicated raw mux stream speaking revision 7 binary terminal records with explicit
    /// `ControlHolder` identity, resume-cursor isolation scope, revocation watcher, and
    /// control-takeover authorization.
    pub async fn handle_records_stream_scoped_with_control(
        &self,
        stream: MuxStream,
        holder: ControlHolder,
        resume_scope: String,
        mut revocation_rx: Option<watch::Receiver<bool>>,
        allow_control: bool,
    ) {
        tracing::debug!("opened terminal records stream");
        let stream = Arc::new(stream);
        let channel_session_id = self
            .inner
            .next_channel_session_id
            .fetch_add(1, Ordering::Relaxed);
        let presence_key = if resume_scope.starts_with("device:") {
            resume_scope.clone()
        } else {
            format!("session:{channel_session_id}")
        };
        let channel_epoch = Instant::now();
        let now_ms = move || {
            channel_epoch
                .elapsed()
                .as_millis()
                .min(u128::from(u64::MAX)) as u64
        };

        struct OutboundFrame {
            bytes: Vec<u8>,
            is_output: bool,
        }

        #[derive(Clone)]
        struct ChannelOutboundTx {
            tx: mpsc::UnboundedSender<OutboundFrame>,
            backlog: Arc<ChannelBacklog>,
        }

        impl ChannelOutboundTx {
            fn send(
                &self,
                frame: OutboundFrame,
            ) -> Result<usize, mpsc::error::SendError<OutboundFrame>> {
                let len = frame.bytes.len();
                let pending = self.backlog.add(len);
                if let Err(err) = self.tx.send(frame) {
                    self.backlog.sub(len);
                    return Err(err);
                }
                Ok(pending)
            }

            fn peak_pending_bytes(&self) -> usize {
                self.backlog.peak()
            }
        }

        let (raw_out_tx, mut out_rx) = mpsc::unbounded_channel::<OutboundFrame>();
        let backlog = Arc::new(ChannelBacklog::new());
        let out_tx = ChannelOutboundTx {
            tx: raw_out_tx,
            backlog: Arc::clone(&backlog),
        };

        let send_record =
            |rec: &DownstreamRecord, scratch: &mut Vec<u8>, tx: &ChannelOutboundTx| -> usize {
                scratch.clear();
                if encode_downstream_into(rec, scratch).is_ok() {
                    tx.send(OutboundFrame {
                        bytes: scratch.clone(),
                        is_output: false,
                    })
                    .unwrap_or(0)
                } else {
                    0
                }
            };

        // Send initial `0x41 hello` (revision 7, maxRecordBytes = 65600).
        let mut encode_scratch = Vec::with_capacity(128);
        send_record(
            &DownstreamRecord::Hello {
                version: TERMINAL_RECORDS_VERSION,
                max_record_bytes: MAX_TERMINAL_RECORD_BYTES as u32,
            },
            &mut encode_scratch,
            &out_tx,
        );

        // Single writer task preserves record ordering and enforces channel-level `Budget`
        // (1-second token bucket matching `OutputBudget` in `terminal-output-budget.ts`)
        // strictly on terminal `output` frames so control/receipt frames are never delayed.
        let budget_bps = Arc::new(AtomicU64::new(0));
        let writer_stream = Arc::clone(&stream);
        let writer_budget = Arc::clone(&budget_bps);
        let writer_backlog = Arc::clone(&backlog);
        let writer_task = tokio::spawn(async move {
            let mut last_bps: u64 = 0;
            let mut tokens: f64 = 0.0;
            let mut last_refill = Instant::now();
            while let Some(frame) = out_rx.recv().await {
                let frame_len = frame.bytes.len();
                if frame.is_output && !frame.bytes.is_empty() {
                    let bps = writer_budget.load(Ordering::Relaxed);
                    if bps > 0 {
                        let now = Instant::now();
                        if bps != last_bps {
                            last_bps = bps;
                            tokens = bps as f64;
                            last_refill = now;
                        } else {
                            let elapsed = now.saturating_duration_since(last_refill).as_secs_f64();
                            tokens = (tokens + elapsed * bps as f64).min(bps as f64);
                            last_refill = now;
                        }
                        tokens -= frame_len as f64;
                        if tokens < 0.0 {
                            let wait_secs = (-tokens) / (bps as f64);
                            tokio::time::sleep(Duration::from_secs_f64(wait_secs.min(10.0))).await;
                        }
                    } else {
                        last_bps = 0;
                    }
                }
                let res = writer_stream.send(frame.bytes).await;
                writer_backlog.sub(frame_len);
                if res.is_err() {
                    break;
                }
            }
        });

        struct MountCallbacksImpl {
            mount_id: u32,
            viewer_id: u64,
            control: Arc<TerminalControlGroup>,
            out_tx: ChannelOutboundTx,
        }

        impl MountLandingCallbacks for MountCallbacksImpl {
            fn holds(&self, epoch: u32) -> bool {
                self.control.holds(self.viewer_id, epoch).is_ok()
            }

            fn write(&self, epoch: u32, bytes: &[u8]) -> bool {
                let g = self.control.state.lock().expect("control group lock");
                match &g.lease {
                    Some(lease)
                        if lease.viewer_id == self.viewer_id
                            && !lease.suspended
                            && g.epoch == epoch =>
                    {
                        lease.writer.send_input(bytes).is_ok()
                    }
                    _ => false,
                }
            }

            fn reply_paste(&self, paste_id: u32, result: PasteResult) {
                let mut buf = Vec::with_capacity(32);
                if encode_downstream_into(
                    &DownstreamRecord::Paste {
                        mount_id: self.mount_id,
                        paste_id,
                        result,
                    },
                    &mut buf,
                )
                .is_ok()
                {
                    let _ = self.out_tx.send(OutboundFrame {
                        bytes: buf,
                        is_output: false,
                    });
                }
            }

            fn reply_file(&self, paste_id: u32, status: FileUploadStatus) {
                let mut buf = Vec::with_capacity(64);
                if encode_downstream_into(
                    &DownstreamRecord::FileUploaded {
                        mount_id: self.mount_id,
                        paste_id,
                        status,
                    },
                    &mut buf,
                )
                .is_ok()
                {
                    let _ = self.out_tx.send(OutboundFrame {
                        bytes: buf,
                        is_output: false,
                    });
                }
            }
        }

        struct ActiveMount {
            viewer_id: u64,
            stream: Arc<SharedTerminalStream>,
            control: Arc<TerminalControlGroup>,
            forwarder: tokio::task::JoinHandle<()>,
            expected_restart_pty: Option<(u32, u64)>,
            visible: Arc<AtomicBool>,
            visibility_notify: Arc<Notify>,
            display: CoreDisplay,
            images: Arc<StdMutex<MountImages>>,
        }

        let focused_mount_id = Arc::new(AtomicU64::new(0));
        let interactive_yield_until_ms = Arc::new(AtomicU64::new(0));

        let mut mounts: HashMap<u32, ActiveMount> = HashMap::new();
        let mut decoder = RecordDecoder::upstream();

        let mut revoked_access = false;
        let mut close_reason: Option<ChannelEndReason> = None;
        loop {
            if revocation_rx.as_ref().is_some_and(|rx| *rx.borrow()) {
                revoked_access = true;
                close_reason = Some(ChannelEndReason::AccessRevoked);
                send_record(
                    &DownstreamRecord::End {
                        reason: ChannelEndReason::AccessRevoked,
                    },
                    &mut encode_scratch,
                    &out_tx,
                );
                break;
            }

            let mut clear_revocation = false;
            let next_chunk = if let Some(ref mut rx) = revocation_rx {
                tokio::select! {
                    biased;
                    revoked = rx.wait_for(|&v| v) => {
                        if revoked.is_ok() {
                            revoked_access = true;
                            close_reason = Some(ChannelEndReason::AccessRevoked);
                            send_record(
                                &DownstreamRecord::End {
                                    reason: ChannelEndReason::AccessRevoked,
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            break;
                        }
                        clear_revocation = true;
                        Ok(None)
                    }
                    item = stream.recv() => item,
                }
            } else {
                stream.recv().await
            };
            if clear_revocation {
                revocation_rx = None;
                continue;
            }

            let Ok(Some(chunk)) = next_chunk else {
                break;
            };

            let parsed = match decoder.push(&chunk) {
                Ok(records) => records,
                Err(_) => {
                    close_reason = Some(ChannelEndReason::ProtocolError);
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

            let mut protocol_error = false;
            for record in parsed {
                match record {
                    UpstreamRecord::Budget { bytes_per_second } => {
                        budget_bps.store(u64::from(bytes_per_second), Ordering::Relaxed);
                    }
                    UpstreamRecord::Mount {
                        mount_id,
                        visible,
                        screen_only,
                        reference,
                        mode,
                    } => {
                        if mounts.contains_key(&mount_id) {
                            close_reason = Some(ChannelEndReason::ProtocolError);
                            send_record(
                                &DownstreamRecord::End {
                                    reason: ChannelEndReason::ProtocolError,
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            protocol_error = true;
                            break;
                        }
                        if mounts.len() >= MAX_MOUNTS_PER_CHANNEL {
                            send_record(
                                &DownstreamRecord::Unmounted {
                                    mount_id,
                                    reason: UnmountReason::Limit,
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            continue;
                        }

                        let (resumable, requested_cursor, initial_grid) = match &mode {
                            MountMode::Standard => (false, None, None),
                            MountMode::Resume(cursor) => (true, cursor.clone(), None),
                            MountMode::InitialGrid(grid) => (false, None, visible.then_some(*grid)),
                        };

                        let open_res = self
                            .open_or_resume_stream(
                                &reference,
                                &resume_scope,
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

                        let control = self.control_group_for(&reference).await;
                        let viewer_id = self.inner.next_viewer_id.fetch_add(1, Ordering::Relaxed);
                        let (ctrl_tx, mut ctrl_rx) = mpsc::unbounded_channel();
                        let images = Arc::new(StdMutex::new(MountImages::new(Arc::new(
                            MountCallbacksImpl {
                                mount_id,
                                viewer_id,
                                control: Arc::clone(&control),
                                out_tx: out_tx.clone(),
                            },
                        ))));

                        shared.cancel_detach_timer();
                        {
                            let mut sg = shared.state.lock().expect("stream state lock");
                            sg.active_viewers += 1;
                        }
                        {
                            let mut cg = control.state.lock().expect("control group lock");
                            cg.viewers.push(ViewerEntry {
                                viewer_id,
                                presence_key: presence_key.clone(),
                                mount_id,
                                holder: holder.clone(),
                                visible,
                                control_tx: ctrl_tx,
                                images: Arc::clone(&images),
                            });
                        }
                        if matches!(holder, ControlHolder::Device { .. }) {
                            let cb = self
                                .inner
                                .on_device_observe
                                .lock()
                                .expect("on_device_observe lock")
                                .clone();
                            if let Some(callback) = cb {
                                callback(&reference.core_id, &reference.address);
                            }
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
                        let ctrl = control.control_snapshot_for(
                            viewer_id,
                            &presence_key,
                            mount_id,
                            0,
                            TakeResult::None,
                        );
                        send_record(&ctrl, &mut encode_scratch, &out_tx);
                        control.broadcast_control(Some(viewer_id), false);

                        let visible_flag = Arc::new(AtomicBool::new(visible));
                        let visibility_notify = Arc::new(Notify::new());
                        let initial_settle_until = if visible {
                            0
                        } else {
                            now_ms().saturating_add(HIDDEN_SETTLE_MS)
                        };

                        // Spawn output & control forwarder for this mount (reusing its frame buffer).
                        let fwd_stream = Arc::clone(&shared);
                        let fwd_tx = out_tx.clone();
                        let fwd_tracer = Arc::clone(&self.inner.tracer);
                        let fwd_visible = Arc::clone(&visible_flag);
                        let fwd_vis_notify = Arc::clone(&visibility_notify);
                        let fwd_focused = Arc::clone(&focused_mount_id);
                        let fwd_yield_until = Arc::clone(&interactive_yield_until_ms);
                        let fwd_budget = Arc::clone(&budget_bps);
                        let forwarder = tokio::spawn(async move {
                            let mut cursor = start_offset;
                            let mut last_size_emitted = initial_size;
                            let mut settle_until_ms = initial_settle_until;
                            let mut hidden_hold_since: Option<Instant> = None;
                            let mut frame_buf = Vec::with_capacity(4096);
                            let mut ctrl_buf = Vec::with_capacity(128);
                            loop {
                                // Drain any pending control events first (never delayed by coalescing/budget).
                                while let Ok(ctrl_rec) = ctrl_rx.try_recv() {
                                    ctrl_buf.clear();
                                    if encode_downstream_into(&ctrl_rec, &mut ctrl_buf).is_ok()
                                        && fwd_tx
                                            .send(OutboundFrame {
                                                bytes: ctrl_buf.clone(),
                                                is_output: false,
                                            })
                                            .is_err()
                                    {
                                        return;
                                    }
                                }

                                // Inspect ring state before deciding whether to emit, hold, or wait.
                                let (
                                    fell_behind,
                                    size_at_cursor,
                                    avail_bytes,
                                    closed_reason,
                                    is_closed,
                                ) = {
                                    let g = fwd_stream.state.lock().expect("stream state lock");
                                    if cursor < g.ring.start_offset() {
                                        (
                                            true,
                                            None,
                                            0u64,
                                            Some(UnmountReason::TerminalUnavailable),
                                            true,
                                        )
                                    } else {
                                        let size_ev = g
                                            .ring
                                            .next_size_after(cursor, true)
                                            .filter(|ev| ev.offset == cursor)
                                            .map(|ev| ev.grid)
                                            .filter(|&gr| last_size_emitted != Some(gr));
                                        let avail = g.ring.end_offset().saturating_sub(cursor);
                                        let end_r = if g.closed && cursor >= g.ring.end_offset() {
                                            Some(
                                                g.end_reason
                                                    .unwrap_or(UnmountReason::TerminalEnded),
                                            )
                                        } else {
                                            None
                                        };
                                        (false, size_ev, avail, end_r, g.closed)
                                    }
                                };

                                if fell_behind {
                                    if let Some(reason) = closed_reason {
                                        ctrl_buf.clear();
                                        if encode_downstream_into(
                                            &DownstreamRecord::Unmounted { mount_id, reason },
                                            &mut ctrl_buf,
                                        )
                                        .is_ok()
                                        {
                                            let _ = fwd_tx.send(OutboundFrame {
                                                bytes: ctrl_buf.clone(),
                                                is_output: false,
                                            });
                                        }
                                    }
                                    return;
                                }

                                if let Some(grid) = size_at_cursor {
                                    hidden_hold_since = None;
                                    last_size_emitted = Some(grid);
                                    if !fwd_visible.load(Ordering::Acquire) {
                                        settle_until_ms = now_ms().saturating_add(HIDDEN_SETTLE_MS);
                                    }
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
                                        && fwd_tx
                                            .send(OutboundFrame {
                                                bytes: ctrl_buf.clone(),
                                                is_output: false,
                                            })
                                            .is_err()
                                    {
                                        return;
                                    }
                                    continue;
                                }

                                if avail_bytes > 0 {
                                    let is_visible = fwd_visible.load(Ordering::Acquire);
                                    let budget_active = fwd_budget.load(Ordering::Relaxed) > 0;
                                    // Hidden-mount coalescing (`HIDDEN_FLUSH_MS = 500 ms`) when settled,
                                    // below full chunk, not closing, and not under Relay immediate budget.
                                    if !is_visible
                                        && !is_closed
                                        && !budget_active
                                        && avail_bytes < MAX_TERMINAL_OUTPUT_CHUNK_BYTES as u64
                                        && now_ms() >= settle_until_ms
                                    {
                                        let since =
                                            *hidden_hold_since.get_or_insert_with(Instant::now);
                                        let target = since + Duration::from_millis(HIDDEN_FLUSH_MS);
                                        if Instant::now() < target {
                                            let notified = fwd_stream.data_notify.notified();
                                            let vis_notified = fwd_vis_notify.notified();
                                            tokio::select! {
                                                _ = tokio::time::sleep_until(tokio::time::Instant::from_std(target)) => {}
                                                _ = vis_notified => {
                                                    hidden_hold_since = None;
                                                }
                                                _ = notified => {}
                                                maybe_ctrl = ctrl_rx.recv() => {
                                                    match maybe_ctrl {
                                                        Some(ctrl_rec) => {
                                                            ctrl_buf.clear();
                                                            if encode_downstream_into(&ctrl_rec, &mut ctrl_buf).is_ok()
                                                                && fwd_tx.send(OutboundFrame {
                                                                    bytes: ctrl_buf.clone(),
                                                                    is_output: false,
                                                                }).is_err()
                                                            {
                                                                return;
                                                            }
                                                        }
                                                        None => return,
                                                    }
                                                }
                                            }
                                            continue;
                                        }
                                    } else {
                                        hidden_hold_since = None;
                                    }

                                    // Competing unfocused bulk mounts briefly yield during interactive typing.
                                    let focused = fwd_focused.load(Ordering::Relaxed);
                                    if focused != 0
                                        && focused != u64::from(mount_id)
                                        && avail_bytes > INTERACTIVE_BYTES
                                    {
                                        let yield_until = fwd_yield_until.load(Ordering::Relaxed);
                                        let cur_ms = now_ms();
                                        if cur_ms < yield_until {
                                            tokio::time::sleep(Duration::from_millis(
                                                (yield_until - cur_ms).min(INTERACTIVE_YIELD_MS),
                                            ))
                                            .await;
                                        }
                                    }

                                    let (chunk_outcome, rx_at) = {
                                        let g = fwd_stream.state.lock().expect("stream state lock");
                                        frame_buf.clear();
                                        let res = g.ring.encode_chunk_into(
                                            mount_id,
                                            cursor,
                                            MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
                                            &mut frame_buf,
                                        );
                                        (res, g.last_core_rx_at)
                                    };

                                    if let Ok(Some(bytes_sent)) = chunk_outcome {
                                        hidden_hold_since = None;
                                        cursor += bytes_sent as u64;
                                        if fwd_tx
                                            .send(OutboundFrame {
                                                bytes: frame_buf.clone(),
                                                is_output: true,
                                            })
                                            .is_err()
                                        {
                                            return;
                                        }
                                        if let Some(rx_ts) = rx_at {
                                            fwd_tracer.record_output_hop(rx_ts.elapsed());
                                        }
                                        continue;
                                    }
                                }

                                if let Some(reason) = closed_reason {
                                    ctrl_buf.clear();
                                    if encode_downstream_into(
                                        &DownstreamRecord::Unmounted { mount_id, reason },
                                        &mut ctrl_buf,
                                    )
                                    .is_ok()
                                    {
                                        let _ = fwd_tx.send(OutboundFrame {
                                            bytes: ctrl_buf.clone(),
                                            is_output: false,
                                        });
                                    }
                                    return;
                                }

                                let notified = fwd_stream.data_notify.notified();
                                tokio::pin!(notified);
                                notified.as_mut().enable();
                                let has_more = {
                                    let g = fwd_stream.state.lock().expect("stream state lock");
                                    cursor < g.ring.end_offset() || g.closed
                                };
                                if has_more {
                                    continue;
                                }
                                tokio::select! {
                                    _ = notified => {}
                                    _ = fwd_vis_notify.notified() => {}
                                    maybe_ctrl = ctrl_rx.recv() => {
                                        match maybe_ctrl {
                                            Some(ctrl_rec) => {
                                                ctrl_buf.clear();
                                                if encode_downstream_into(&ctrl_rec, &mut ctrl_buf).is_ok()
                                                    && fwd_tx.send(OutboundFrame {
                                                        bytes: ctrl_buf.clone(),
                                                        is_output: false,
                                                    }).is_err()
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
                                control,
                                forwarder,
                                expected_restart_pty,
                                visible: visible_flag,
                                visibility_notify,
                                display: CoreDisplay::default(),
                                images,
                            },
                        );
                    }
                    UpstreamRecord::Unmount { mount_id } => {
                        if focused_mount_id.load(Ordering::Relaxed) == u64::from(mount_id) {
                            focused_mount_id.store(0, Ordering::Relaxed);
                        }
                        if let Some(m) = mounts.remove(&mount_id) {
                            m.forwarder.abort();
                            m.images.lock().expect("mount images lock").dispose();
                            self.detach_viewer(&m.stream, &m.control, m.viewer_id).await;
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
                    UpstreamRecord::Visibility { mount_id, visible } => {
                        let Some(m) = mounts.get(&mount_id) else {
                            send_record(
                                &DownstreamRecord::Unmounted {
                                    mount_id,
                                    reason: UnmountReason::Unmounted,
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            continue;
                        };
                        let prev = m.visible.swap(visible, Ordering::AcqRel);
                        if prev == visible {
                            continue;
                        }
                        if !visible {
                            m.images.lock().expect("mount images lock").cancel_files();
                            if focused_mount_id.load(Ordering::Relaxed) == u64::from(mount_id) {
                                focused_mount_id.store(0, Ordering::Relaxed);
                            }
                        } else {
                            m.visibility_notify.notify_one();
                        }
                        let epoch_bumped = {
                            let mut cg = m.control.state.lock().expect("control group lock");
                            if let Some(v) =
                                cg.viewers.iter_mut().find(|v| v.viewer_id == m.viewer_id)
                            {
                                v.visible = visible;
                            }
                            if !visible
                                && let Some(lease) = cg.lease.as_mut()
                                && lease.viewer_id == m.viewer_id
                                && !lease.suspended
                            {
                                lease.suspended = true;
                                cg.epoch = cg.epoch.saturating_add(1);
                                true
                            } else {
                                false
                            }
                        };
                        m.control.broadcast_control(None, epoch_bumped);
                    }
                    UpstreamRecord::Take {
                        mount_id,
                        take_id,
                        cols,
                        rows,
                        resume,
                    } => {
                        let started_at = if resume {
                            tracing::info!(
                                mount_id,
                                take_id,
                                "Terminal reconnect take queued (mount {mount_id}, take {take_id})."
                            );
                            Some(Instant::now())
                        } else {
                            None
                        };
                        let Some(m) = mounts.get(&mount_id) else {
                            send_record(
                                &DownstreamRecord::Unmounted {
                                    mount_id,
                                    reason: UnmountReason::Unmounted,
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            continue;
                        };
                        let is_visible = m.visible.load(Ordering::Acquire);
                        if is_visible {
                            let _ = focused_mount_id.compare_exchange(
                                0,
                                u64::from(mount_id),
                                Ordering::Relaxed,
                                Ordering::Relaxed,
                            );
                        }
                        if !allow_control {
                            let reply = m.control.control_snapshot_for(
                                m.viewer_id,
                                &presence_key,
                                mount_id,
                                take_id,
                                TakeResult::Unavailable,
                            );
                            let pending = send_record(&reply, &mut encode_scratch, &out_tx);
                            if let Some(started) = started_at {
                                let elapsed_ms = started.elapsed().as_millis();
                                let take_label = take_result_label(TakeResult::Unavailable);
                                tracing::info!(
                                    mount_id,
                                    take_id,
                                    take = take_label,
                                    processing_ms = elapsed_ms,
                                    pending_bytes = pending,
                                    "Terminal reconnect take replied (mount {mount_id}, take {take_id}, {take_label}, processing ms {elapsed_ms}, pending bytes {pending})."
                                );
                            }
                            continue;
                        }
                        let (take_result, broadcast_change) = self
                            .handle_take(
                                &m.stream,
                                &m.control,
                                m.viewer_id,
                                holder.clone(),
                                TerminalGrid { cols, rows },
                                is_visible,
                                resume,
                                m.expected_restart_pty,
                                &m.display,
                            )
                            .await;
                        let reply = m.control.control_snapshot_for(
                            m.viewer_id,
                            &presence_key,
                            mount_id,
                            take_id,
                            take_result,
                        );
                        let pending = send_record(&reply, &mut encode_scratch, &out_tx);
                        if let Some(started) = started_at {
                            let elapsed_ms = started.elapsed().as_millis();
                            let take_label = take_result_label(take_result);
                            tracing::info!(
                                mount_id,
                                take_id,
                                take = take_label,
                                processing_ms = elapsed_ms,
                                pending_bytes = pending,
                                "Terminal reconnect take replied (mount {mount_id}, take {take_id}, {take_label}, processing ms {elapsed_ms}, pending bytes {pending})."
                            );
                        }
                        if broadcast_change {
                            m.control.broadcast_control(Some(m.viewer_id), true);
                        }
                    }
                    UpstreamRecord::Resize {
                        mount_id,
                        epoch,
                        cols,
                        rows,
                    } => {
                        let Some(m) = mounts.get(&mount_id) else {
                            send_record(
                                &DownstreamRecord::Unmounted {
                                    mount_id,
                                    reason: UnmountReason::Unmounted,
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            continue;
                        };
                        let is_visible = m.visible.load(Ordering::Acquire);
                        let accepted = {
                            let g = m.control.state.lock().expect("control group lock");
                            match &g.lease {
                                Some(lease)
                                    if lease.viewer_id == m.viewer_id
                                        && !lease.suspended
                                        && g.epoch == epoch =>
                                {
                                    lease.writer.send_resize(CoreGrid { cols, rows }).is_ok()
                                }
                                Some(lease)
                                    if !is_visible
                                        && lease.viewer_id == m.viewer_id
                                        && lease.suspended =>
                                {
                                    lease.writer.send_resize(CoreGrid { cols, rows }).is_ok()
                                }
                                _ => false,
                            }
                        };
                        if !accepted {
                            let ctrl = m.control.control_snapshot_for(
                                m.viewer_id,
                                &presence_key,
                                mount_id,
                                0,
                                TakeResult::None,
                            );
                            send_record(&ctrl, &mut encode_scratch, &out_tx);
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
                        let Some(m) = mounts.get(&mount_id) else {
                            send_record(
                                &DownstreamRecord::InputReceipt {
                                    mount_id,
                                    seq,
                                    result: InputReceiptResult::Rejected {
                                        reason: InputRejection::Unmounted,
                                    },
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            send_record(
                                &DownstreamRecord::Unmounted {
                                    mount_id,
                                    reason: UnmountReason::Unmounted,
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            continue;
                        };
                        focused_mount_id.store(u64::from(mount_id), Ordering::Relaxed);
                        interactive_yield_until_ms.store(
                            now_ms().saturating_add(INTERACTIVE_YIELD_MS),
                            Ordering::Relaxed,
                        );
                        m.images.lock().expect("mount images lock").supersede();
                        let receipt = {
                            let g = m.control.state.lock().expect("control group lock");
                            match &g.lease {
                                None => InputReceiptResult::Rejected {
                                    reason: InputRejection::NotHeld,
                                },
                                Some(lease)
                                    if lease.viewer_id != m.viewer_id || lease.suspended =>
                                {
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
                        let Some(m) = mounts.get(&mount_id) else {
                            send_record(
                                &DownstreamRecord::InputReceipt {
                                    mount_id,
                                    seq,
                                    result: InputReceiptResult::Rejected {
                                        reason: InputRejection::Unmounted,
                                    },
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            send_record(
                                &DownstreamRecord::Unmounted {
                                    mount_id,
                                    reason: UnmountReason::Unmounted,
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            continue;
                        };
                        let receipt = {
                            let g = m.control.state.lock().expect("control group lock");
                            match &g.lease {
                                None => InputReceiptResult::Rejected {
                                    reason: InputRejection::NotHeld,
                                },
                                Some(lease)
                                    if lease.viewer_id != m.viewer_id || lease.suspended =>
                                {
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
                        // Cache display facts on the mount even before `Take` so they sync
                        // immediately once this viewer acquires a lease (SIGO-353, SIGO-839).
                        if let Some(m) = mounts.get_mut(&mount_id) {
                            m.display.cell = Some([u32::from(width), u32::from(height)]);
                            m.control.apply_display_facts(m.viewer_id, &m.display);
                        }
                    }
                    UpstreamRecord::Colors {
                        mount_id,
                        fg,
                        bg,
                        cursor,
                    } => {
                        if let Some(m) = mounts.get_mut(&mount_id) {
                            m.display.fg = Some(format!("#{fg:06x}"));
                            m.display.bg = Some(format!("#{bg:06x}"));
                            m.display.cursor = Some(format!("#{cursor:06x}"));
                            m.control.apply_display_facts(m.viewer_id, &m.display);
                        }
                    }
                    UpstreamRecord::Image {
                        mount_id,
                        paste_id,
                        epoch,
                        seq,
                        image_type,
                        total,
                        offset,
                        last: _,
                        bracketed,
                        data,
                    } => {
                        let Some(m) = mounts.get(&mount_id) else {
                            send_record(
                                &DownstreamRecord::InputReceipt {
                                    mount_id,
                                    seq,
                                    result: InputReceiptResult::Rejected {
                                        reason: InputRejection::Unmounted,
                                    },
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            send_record(
                                &DownstreamRecord::Unmounted {
                                    mount_id,
                                    reason: UnmountReason::Unmounted,
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            continue;
                        };
                        focused_mount_id.store(u64::from(mount_id), Ordering::Relaxed);
                        interactive_yield_until_ms.store(
                            now_ms().saturating_add(INTERACTIVE_YIELD_MS),
                            Ordering::Relaxed,
                        );
                        if let Err(reason) = m.control.holds(m.viewer_id, epoch) {
                            m.images
                                .lock()
                                .expect("mount images lock")
                                .drop_transfer(paste_id);
                            send_record(
                                &DownstreamRecord::InputReceipt {
                                    mount_id,
                                    seq,
                                    result: InputReceiptResult::Rejected { reason },
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            continue;
                        }
                        let route = m.stream.landing_route();
                        m.images.lock().expect("mount images lock").receive(
                            LandingChunk {
                                paste_id,
                                epoch,
                                total,
                                offset,
                                kind: LandingKind::Image {
                                    image_type,
                                    bracketed,
                                },
                                data,
                            },
                            route,
                        );
                        send_record(
                            &DownstreamRecord::InputReceipt {
                                mount_id,
                                seq,
                                result: InputReceiptResult::Accepted { written_at: None },
                            },
                            &mut encode_scratch,
                            &out_tx,
                        );
                    }
                    UpstreamRecord::PasteCancel { mount_id, paste_id } => {
                        let Some(m) = mounts.get(&mount_id) else {
                            send_record(
                                &DownstreamRecord::Unmounted {
                                    mount_id,
                                    reason: UnmountReason::Unmounted,
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            continue;
                        };
                        m.images.lock().expect("mount images lock").cancel(paste_id);
                    }
                    UpstreamRecord::FileUpload {
                        mount_id,
                        paste_id,
                        epoch,
                        total,
                        offset,
                        name,
                        data,
                    } => {
                        let Some(m) = mounts.get(&mount_id) else {
                            send_record(
                                &DownstreamRecord::FileUploaded {
                                    mount_id,
                                    paste_id,
                                    status: FileUploadStatus::Rejected,
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            send_record(
                                &DownstreamRecord::Unmounted {
                                    mount_id,
                                    reason: UnmountReason::Unmounted,
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            continue;
                        };
                        if m.control.holds(m.viewer_id, epoch).is_err() {
                            m.images
                                .lock()
                                .expect("mount images lock")
                                .drop_transfer(paste_id);
                            send_record(
                                &DownstreamRecord::FileUploaded {
                                    mount_id,
                                    paste_id,
                                    status: FileUploadStatus::Rejected,
                                },
                                &mut encode_scratch,
                                &out_tx,
                            );
                            continue;
                        }
                        let route = m.stream.landing_route();
                        m.images.lock().expect("mount images lock").receive(
                            LandingChunk {
                                paste_id,
                                epoch,
                                total,
                                offset,
                                kind: LandingKind::FileUpload { name },
                                data,
                            },
                            route,
                        );
                    }
                }
            }
            if protocol_error {
                break;
            }
        }

        // Log channel close diagnostics matching TS DataChannel.#finish (d4364cff).
        if !mounts.is_empty() || close_reason.is_some() {
            let reason_label = channel_end_reason_label(close_reason);
            let mount_count = mounts.len();
            let peak_pending_bytes = out_tx.peak_pending_bytes();
            tracing::info!(
                reason = reason_label,
                mounts = mount_count,
                peak_pending_bytes,
                "Terminal channel closed ({reason_label}, mounts {mount_count}, peak pending bytes {peak_pending_bytes})."
            );
        }

        // Clean up all mounts when the client stream closes.
        for (_, m) in mounts.drain() {
            m.forwarder.abort();
            m.images.lock().expect("mount images lock").dispose();
            self.detach_viewer(&m.stream, &m.control, m.viewer_id).await;
        }
        if revoked_access {
            self.evict_resume_scope(&resume_scope).await;
        }
        drop(out_tx);
        let _ = writer_task.await;
        stream.close();
    }

    async fn open_or_resume_stream(
        &self,
        reference: &TerminalReference,
        resume_scope: &str,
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
                        && stream.resume_scope == resume_scope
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
                // Evict stale detached stream for the same terminal and scope when cursor fell out of ring.
                if stream.is_detached()
                    && stream.resume_scope == resume_scope
                    && stream.reference == *reference
                {
                    self.inner.streams.lock().await.remove(&stream.stream_id);
                    stream.close_and_drop_reader().await;
                }
            }
        }

        // 2. Open a fresh observing channel from `herdr-core` (local core or `hc machine` target).
        let (socket_path, session, routed_address, machine) = self
            .resolve_terminal_target(reference)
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
            terminal: routed_address.clone(),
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
    ) -> Arc<SharedTerminalStream> {
        let observe_channel_id = channel.channel();
        let resize_notifications = channel.resize_notifications();
        let size_control = channel.size_control();
        let automatic_input = channel.automatic_input();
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
                resize_notifications,
                size_control,
                automatic_input,
                active_viewers: 0,
                last_core_rx_at: None,
            }),
            data_notify: Arc::clone(&data_notify),
            reader_stop_tx: Mutex::new(Some(stop_tx)),
            reader_handle: Mutex::new(None),
            detach_timer: StdMutex::new(None),
        });

        let pump_stream = Arc::clone(&shared);
        let tracks_grid = !resize_notifications && !size_control;
        let handle = tokio::spawn(async move {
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
                                let mut g = pump_stream.state.lock().expect("stream state lock");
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
                            }
                        }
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
                                    let mut g = pump_stream.state.lock().expect("stream state lock");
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

    /// Handles `UpstreamRecord::Take` for both visible attention takeovers and background presize
    /// (`visible == false`, SIGO-299). Returns `(TakeResult, should_broadcast_control)`.
    #[allow(clippy::too_many_arguments)]
    async fn handle_take(
        &self,
        stream: &Arc<SharedTerminalStream>,
        control: &Arc<TerminalControlGroup>,
        viewer_id: u64,
        holder: ControlHolder,
        grid: TerminalGrid,
        visible: bool,
        resume: bool,
        expected_restart_pty: Option<(u32, u64)>,
        cached_display: &CoreDisplay,
    ) -> (TakeResult, bool) {
        let (closed, pty_pid, pty_created_ms) = {
            let sg = stream.state.lock().expect("stream state lock");
            (sg.closed, sg.pty_pid, sg.pty_created_ms)
        };
        if closed {
            return (TakeResult::Unavailable, false);
        }

        // Background presize (`visible == false`): resize PTY with a suspended lease without
        // stealing attention or preempting another viewer's lease or visible view (SIGO-299/364).
        if !visible {
            if resume {
                return (TakeResult::Conflict, false);
            }
            {
                let mut cg = control.state.lock().expect("control group lock");
                if let Some(lease) = cg.lease.as_mut() {
                    if lease.viewer_id != viewer_id || !lease.suspended {
                        return (TakeResult::Conflict, false);
                    }
                    if lease
                        .writer
                        .send_resize(CoreGrid {
                            cols: grid.cols,
                            rows: grid.rows,
                        })
                        .is_err()
                    {
                        if let Some(old) = cg.lease.take() {
                            old.close();
                        }
                        return (TakeResult::Unavailable, false);
                    }
                    merge_display(&mut lease.display, cached_display);
                    if has_display(&lease.display) {
                        let _ = lease.writer.send_facts(&lease.display);
                    }
                    return (TakeResult::Taken, false);
                }
                if cg
                    .viewers
                    .iter()
                    .any(|v| v.viewer_id != viewer_id && v.visible)
                {
                    return (TakeResult::Conflict, false);
                }
            }

            let Some((_, session, routed_address, _)) =
                self.resolve_terminal_target(&stream.reference).await
            else {
                return (TakeResult::Unavailable, false);
            };
            let display_opt = has_display(cached_display).then(|| cached_display.clone());
            let params = TerminalAttachParams {
                caller: None,
                cols: grid.cols,
                display: display_opt,
                history: Some(0),
                observe: Some(false),
                resize_notifications: Some(false),
                resumed: None,
                rows: grid.rows,
                terminal: routed_address,
                size_control: None,
            };
            let mut active_ch = match session
                .attach_terminal(params, Some(Duration::from_secs(5)))
                .await
            {
                Ok(ch) => ch,
                Err(_) => return (TakeResult::Unavailable, false),
            };
            let writer = active_ch.writer();
            let drain_task = tokio::spawn(async move {
                while let Some(item) = active_ch.next_frame().await {
                    if let Ok(AttachFrame::Data(data)) = item {
                        let bytes = u32::try_from(data.len()).unwrap_or(u32::MAX);
                        if bytes > 0 {
                            let _ = active_ch.return_credit(bytes);
                        }
                    } else if item.is_err() {
                        break;
                    }
                }
            });

            let mut cg = control.state.lock().expect("control group lock");
            if cg.lease.is_some()
                || cg
                    .viewers
                    .iter()
                    .any(|v| v.viewer_id != viewer_id && v.visible)
            {
                drain_task.abort();
                writer.close();
                return (TakeResult::Conflict, false);
            }
            if has_display(cached_display) {
                let _ = writer.send_facts(cached_display);
            }
            cg.lease = Some(ActiveLease {
                viewer_id,
                holder,
                writer,
                drain_task,
                display: cached_display.clone(),
                suspended: true,
            });
            return (TakeResult::Taken, false);
        }

        // Visible attention take: check guarded resume & fast-path own lease adoption.
        {
            let mut cg = control.state.lock().expect("control group lock");
            if resume {
                if let Some(lease) = &cg.lease
                    && lease.viewer_id != viewer_id
                    && !lease.suspended
                {
                    return (TakeResult::Conflict, false);
                }
                if let Some((ep, ec)) = expected_restart_pty
                    && (pty_pid != Some(ep) || pty_created_ms != ec || cg.taken_since_boot)
                {
                    return (TakeResult::Conflict, false);
                }
            }
            if let Some(lease) = cg.lease.as_mut()
                && lease.viewer_id == viewer_id
            {
                if lease
                    .writer
                    .send_resize(CoreGrid {
                        cols: grid.cols,
                        rows: grid.rows,
                    })
                    .is_err()
                {
                    if let Some(old) = cg.lease.take() {
                        old.close();
                    }
                    cg.epoch = cg.epoch.saturating_add(1);
                    drop(cg);
                    control.broadcast_control(Some(viewer_id), true);
                    return (TakeResult::Unavailable, false);
                }
                lease.suspended = false;
                merge_display(&mut lease.display, cached_display);
                if has_display(&lease.display) {
                    let _ = lease.writer.send_facts(&lease.display);
                }
                cg.epoch = cg.epoch.saturating_add(1);
                cg.taken_since_boot = true;
                return (TakeResult::Taken, true);
            }
        }

        let Some((_, session, routed_address, _)) =
            self.resolve_terminal_target(&stream.reference).await
        else {
            return (TakeResult::Unavailable, false);
        };
        let display_opt = has_display(cached_display).then(|| cached_display.clone());
        let params = TerminalAttachParams {
            caller: None,
            cols: grid.cols,
            display: display_opt,
            history: Some(0),
            observe: Some(false),
            resize_notifications: Some(false),
            resumed: None,
            rows: grid.rows,
            terminal: routed_address,
            size_control: None,
        };
        let mut active_ch = match session
            .attach_terminal(params, Some(Duration::from_secs(5)))
            .await
        {
            Ok(ch) => ch,
            Err(_) => return (TakeResult::Unavailable, false),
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
            let mut cg = control.state.lock().expect("control group lock");
            if stream.state.lock().expect("stream state lock").closed {
                drain_task.abort();
                writer.close();
                return (TakeResult::Unavailable, false);
            }
            if resume
                && let Some(lease) = &cg.lease
                && lease.viewer_id != viewer_id
                && !lease.suspended
            {
                drain_task.abort();
                writer.close();
                return (TakeResult::Conflict, false);
            }
            if has_display(cached_display) {
                let _ = writer.send_facts(cached_display);
            }
            cg.epoch = cg.epoch.saturating_add(1);
            cg.taken_since_boot = true;
            cg.lease.replace(ActiveLease {
                viewer_id,
                holder,
                writer,
                drain_task,
                display: cached_display.clone(),
                suspended: false,
            })
        };
        if let Some(old) = prev_lease {
            old.close();
        }
        (TakeResult::Taken, true)
    }

    async fn detach_viewer(
        &self,
        stream: &Arc<SharedTerminalStream>,
        control: &Arc<TerminalControlGroup>,
        viewer_id: u64,
    ) {
        let now_empty = {
            let mut sg = stream.state.lock().expect("stream state lock");
            sg.active_viewers = sg.active_viewers.saturating_sub(1);
            sg.active_viewers == 0
        };
        let (released_lease, control_empty) = {
            let mut cg = control.state.lock().expect("control group lock");
            cg.viewers.retain(|v| v.viewer_id != viewer_id);
            let released = if cg.lease.as_ref().is_some_and(|l| l.viewer_id == viewer_id) {
                let was_active = cg.lease.as_ref().is_some_and(|l| !l.suspended);
                if was_active {
                    cg.epoch = cg.epoch.saturating_add(1);
                }
                cg.lease.take()
            } else {
                None
            };
            (released, cg.viewers.is_empty())
        };
        if let Some(lease) = released_lease {
            let was_active = !lease.suspended;
            lease.close();
            if !control_empty {
                control.broadcast_control(None, was_active);
            }
        } else if !control_empty {
            control.broadcast_control(None, false);
        }
        if control_empty {
            let mut controls = self.inner.controls.lock().await;
            if controls.get(&stream.reference).is_some_and(|c| {
                c.state
                    .lock()
                    .expect("control group lock")
                    .viewers
                    .is_empty()
            }) {
                controls.remove(&stream.reference);
            }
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

fn has_display(display: &CoreDisplay) -> bool {
    display.cell.is_some()
        || display.fg.is_some()
        || display.bg.is_some()
        || display.cursor.is_some()
}

fn merge_display(target: &mut CoreDisplay, source: &CoreDisplay) {
    if let Some(cell) = source.cell {
        target.cell = Some(cell);
    }
    if let Some(fg) = &source.fg {
        target.fg = Some(fg.clone());
    }
    if let Some(bg) = &source.bg {
        target.bg = Some(bg.clone());
    }
    if let Some(cursor) = &source.cursor {
        target.cursor = Some(cursor.clone());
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

struct ChannelBacklog {
    pending: AtomicUsize,
    peak: AtomicUsize,
}

impl ChannelBacklog {
    fn new() -> Self {
        Self {
            pending: AtomicUsize::new(0),
            peak: AtomicUsize::new(0),
        }
    }

    fn add(&self, bytes: usize) -> usize {
        let next = self
            .pending
            .fetch_add(bytes, Ordering::Relaxed)
            .saturating_add(bytes);
        self.peak.fetch_max(next, Ordering::Relaxed);
        next
    }

    fn sub(&self, bytes: usize) {
        let mut cur = self.pending.load(Ordering::Relaxed);
        while let Err(next) = self.pending.compare_exchange_weak(
            cur,
            cur.saturating_sub(bytes),
            Ordering::Relaxed,
            Ordering::Relaxed,
        ) {
            cur = next;
        }
    }

    fn peak(&self) -> usize {
        self.peak.load(Ordering::Relaxed)
    }
}

fn take_result_label(result: TakeResult) -> &'static str {
    match result {
        TakeResult::None => "none",
        TakeResult::Taken => "taken",
        TakeResult::Conflict => "conflict",
        TakeResult::Unavailable => "unavailable",
    }
}

fn channel_end_reason_label(reason: Option<ChannelEndReason>) -> &'static str {
    match reason {
        None => "peer_closed",
        Some(ChannelEndReason::SessionEnded) => "session_ended",
        Some(ChannelEndReason::AccessRevoked) => "access_revoked",
        Some(ChannelEndReason::CoreChanged) => "core_changed",
        Some(ChannelEndReason::Shutdown) => "shutdown",
        Some(ChannelEndReason::ProtocolError) => "protocol_error",
        Some(ChannelEndReason::Backlog) => "backlog",
    }
}

#[cfg(test)]
mod diagnostics_tests {
    use sigo_records::records::{
        ChannelEndReason, RecordDecoder, TakeResult, UpstreamRecord, encode_upstream,
    };

    use super::{ChannelBacklog, channel_end_reason_label, take_result_label};

    #[test]
    fn channel_backlog_tracks_pending_and_peak_bytes() {
        let backlog = ChannelBacklog::new();
        assert_eq!(backlog.peak(), 0);
        assert_eq!(backlog.add(512), 512);
        assert_eq!(backlog.add(1024), 1536);
        assert_eq!(backlog.peak(), 1536);
        backlog.sub(1024);
        assert_eq!(backlog.add(256), 768);
        assert_eq!(backlog.peak(), 1536);
        backlog.sub(2000);
        assert_eq!(backlog.add(10), 10);
        assert_eq!(backlog.peak(), 1536);
    }

    #[test]
    fn reconnect_take_high_half_random_u32_id_roundtrips() {
        let take_id = 0x8000_1234u32;
        let encoded = encode_upstream(&UpstreamRecord::Take {
            mount_id: 7,
            take_id,
            cols: 120,
            rows: 40,
            resume: true,
        })
        .expect("encode high-half reconnect take");
        let mut decoder = RecordDecoder::upstream();
        let records = decoder.push(&encoded).expect("decode reconnect take");
        assert_eq!(
            records,
            vec![UpstreamRecord::Take {
                mount_id: 7,
                take_id,
                cols: 120,
                rows: 40,
                resume: true,
            }]
        );
    }

    #[test]
    fn diagnostic_labels_match_wire_names() {
        assert_eq!(take_result_label(TakeResult::Taken), "taken");
        assert_eq!(take_result_label(TakeResult::Conflict), "conflict");
        assert_eq!(take_result_label(TakeResult::Unavailable), "unavailable");
        assert_eq!(channel_end_reason_label(None), "peer_closed");
        assert_eq!(
            channel_end_reason_label(Some(ChannelEndReason::AccessRevoked)),
            "access_revoked"
        );
        assert_eq!(
            channel_end_reason_label(Some(ChannelEndReason::ProtocolError)),
            "protocol_error"
        );
        assert_eq!(
            channel_end_reason_label(Some(ChannelEndReason::Backlog)),
            "backlog"
        );
    }
}
