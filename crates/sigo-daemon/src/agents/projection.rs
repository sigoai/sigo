//! Live `herdr-core` event-driven agent projection and owner-scope `AgentService` RPC handlers.
//!
//! Subscribes to `events.subscribe` on local `herdr-core` sockets with zero steady-state polling,
//! backfills missing event fields (`status_ms`, etc.) via `terminal.get` with stale-overwrite and
//! tombstone guards, coalesces local agent completion cache writes (`cli-cache/local-agents.json`),
//! and serves `ListAgents`, `WaitAgent` (server-stream), `ReplyAgent`, and `StopAgent`.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex as StdMutex, RwLock as StdRwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use herdr_client::events::{CoreEventNotification, CoreEventType};
use herdr_client::session::{CoreRpcCallOptions, CoreSession, CoreSessionOptions};
use herdr_client::types::{
    EventsSubscribeParams, Foreground, InterruptOutcome, InterruptResult, KeysResult,
    METHOD_TERMINAL_INTERRUPT, METHOD_TERMINAL_KEYS, METHOD_TERMINAL_SEND, MachineState,
    MachineView, SendResult, Terminal as CoreTerminal, TerminalInterruptParams, TerminalKeysParams,
    TerminalListParams, TerminalSendParams,
};
use sigo_channel::rpc::{RpcContext, RpcResponseWriter, StatusCode, Trailer};
use sigo_protocol::terminals::v1::{
    ListAgentsResponse, ReplyAgentRequest, ReplyAgentResponse, ReplyInputKind, StopAgentRequest,
    StopAgentResponse, WaitAgentEventKind, WaitAgentRequest, WaitAgentResponse,
};
use tokio::sync::{Mutex, Notify, broadcast, watch};

use crate::agents::cache::{
    CachedLocalAgent, build_local_agents_snapshot, write_local_agents_cache,
};
use crate::agents::inbox::{
    AgentState, CoreMachineInfo, CoreTerminals, InboxEntry, InboxRequest, InboxResolution,
    ProjectedInbox, TerminalReference, entry_to_proto, project_inbox,
};
use crate::core_probe::CoreConfig;
use crate::streams::TerminalStreamManager;

/// Maximum wait timeout allowed for `AgentService/WaitAgent` (1 hour, matching TS `MAX_AGENT_WAIT_MS`).
pub const MAX_AGENT_WAIT_MS: u64 = 60 * 60 * 1000;

/// Maximum buffered state updates during a `WaitAgent` stream before overflow abort.
const MAX_WAIT_BACKLOG: usize = 64;

/// Maximum text length accepted by Quick reply (`contexts/terminals/src/quick-reply.ts`).
pub const MAX_QUICK_REPLY_TEXT: usize = 1_000;

/// Allowlisted keys for Quick reply (`contexts/terminals/src/quick-reply.ts`).
pub const QUICK_REPLY_KEYS: &[&str] =
    &["1", "2", "3", "4", "5", "6", "7", "8", "9", "enter", "esc"];

/// Timeout for write RPCs (`reply`, `stop`) wrapping `INPUT_TIMEOUT_MS` (10 s).
const WRITE_TIMEOUT: Duration = Duration::from_secs(12);

/// Core RPC timeout for `terminal.send`, `terminal.keys`, and `terminal.interrupt`
/// (`packages/hc-rpc/src/methods.ts: INPUT_TIMEOUT_MS = 10_000`).
const CORE_INPUT_TIMEOUT: Duration = Duration::from_secs(10);

/// Seconds `herdr-core` watches a stopped program before answering `still_working`
/// (`packages/hc-rpc/src/methods.ts: INTERRUPT_WATCH_SECONDS = 5`).
const INTERRUPT_WATCH_SECONDS: f64 = 5.0;

/// Coalescing window for writing `cli-cache/local-agents.json`, matching TS `cli-agent-cache.ts`.
const CACHE_COALESCE_DELAY: Duration = Duration::from_millis(50);

/// Initial retry delay when reconnecting to `herdr-core` events.
const RETRY_MIN: Duration = Duration::from_millis(200);

/// Maximum retry delay when `herdr-core` is unreachable.
const RETRY_MAX: Duration = Duration::from_secs(3);

/// Bounded takeover/reply handler history size.
const MAX_HANDLER_RECORDS: usize = 512;

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
}

/// Validates a Quick reply text string against `contexts/terminals/src/quick-reply.ts` rules:
/// non-empty, trimmed non-empty, <= 1000 UTF-16 units, and free of C0/C1/DEL/line/bidi controls.
pub fn is_valid_quick_reply_text(text: &str) -> bool {
    if text.is_empty() || text.encode_utf16().count() > MAX_QUICK_REPLY_TEXT {
        return false;
    }
    if text.trim().is_empty() {
        return false;
    }
    !text.chars().any(is_forbidden_reply_char)
}

fn is_forbidden_reply_char(ch: char) -> bool {
    matches!(
        ch,
        '\u{0000}'..='\u{001f}'
            | '\u{007f}'..='\u{009f}'
            | '\u{061c}'
            | '\u{200e}'
            | '\u{200f}'
            | '\u{2028}'..='\u{202e}'
            | '\u{2066}'..='\u{2069}'
    )
}

/// Validates a Quick reply key name against the allowlist (`1`..`9`, `enter`, `esc`).
pub fn is_valid_quick_reply_key(key: &str) -> bool {
    QUICK_REPLY_KEYS.contains(&key)
}

struct TrackedTerminal {
    terminal: CoreTerminal,
    seq: u64,
}

/// Reason a shared core document was invalidated on the `events.subscribe` stream.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DocInvalidationReason {
    Event,
    Missed,
    Reconnect,
}

/// Origin of an Agent projection publication (SIGO-261): initial/reconnect/missed snapshots
/// establish known history that must never be pushed as new alerts, while live `Event` updates
/// represent new transitions eligible for push delivery.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProjectionOrigin {
    Snapshot,
    Missed,
    Event,
}

type PublishListener = Arc<dyn Fn(&ProjectedInbox, ProjectionOrigin) + Send + Sync>;

/// Document invalidation event fanned out from the shared per-core `events.subscribe` stream.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DocInvalidatedEvent {
    pub core_id: String,
    pub doc_name: String,
    pub version: Option<u64>,
    pub reason: DocInvalidationReason,
}

struct HostCoreState {
    core_id: String,
    core_name: Option<String>,
    seq: u64,
    terminals: HashMap<String, TrackedTerminal>,
    deleted_seq: HashMap<String, u64>,
    machines: Vec<MachineView>,
    placed: Option<HashSet<String>>,
}

/// Live agent projection and `AgentService` RPC implementation owned by `sigo-daemon`.
#[derive(Clone)]
pub struct AgentProjectionManager {
    inner: Arc<AgentProjectionInner>,
}

struct AgentProjectionInner {
    state_dir: PathBuf,
    core_config: CoreConfig,
    streams: TerminalStreamManager,
    hosts: StdMutex<HashMap<String, HostCoreState>>,
    projected: StdRwLock<Option<(ProjectedInbox, ProjectionOrigin)>>,
    publish_listeners: StdMutex<Vec<PublishListener>>,
    version_tx: watch::Sender<u64>,
    doc_tx: broadcast::Sender<DocInvalidatedEvent>,
    cache_dirty: Notify,
    last_cached_agents: StdMutex<Option<Vec<CachedLocalAgent>>>,
    in_flight_replies: Mutex<HashSet<String>>,
    handlers: StdMutex<HashMap<String, u64>>,
}

impl AgentProjectionManager {
    pub fn new(
        state_dir: PathBuf,
        core_config: CoreConfig,
        streams: TerminalStreamManager,
    ) -> Self {
        let (version_tx, _) = watch::channel(0u64);
        let (doc_tx, _) = broadcast::channel(64);
        Self {
            inner: Arc::new(AgentProjectionInner {
                state_dir,
                core_config,
                streams,
                hosts: StdMutex::new(HashMap::new()),
                projected: StdRwLock::new(None),
                publish_listeners: StdMutex::new(Vec::new()),
                version_tx,
                doc_tx,
                cache_dirty: Notify::new(),
                last_cached_agents: StdMutex::new(None),
                in_flight_replies: Mutex::new(HashSet::new()),
                handlers: StdMutex::new(HashMap::new()),
            }),
        }
    }

    /// Returns the latest projected Inbox snapshot, if any core has connected.
    pub fn current(&self) -> Option<ProjectedInbox> {
        self.inner
            .projected
            .read()
            .expect("projected lock")
            .as_ref()
            .map(|(projected, _)| projected.clone())
    }

    /// Returns the latest projected Inbox snapshot together with its publication origin.
    pub fn current_with_origin(&self) -> Option<(ProjectedInbox, ProjectionOrigin)> {
        self.inner.projected.read().expect("projected lock").clone()
    }

    /// Registers a synchronous listener invoked on every projection publication (preserving exact
    /// `Snapshot`/`Missed` vs `Event` ordering before async tasks wake, SIGO-261).
    pub fn add_publish_listener(&self, listener: PublishListener) {
        self.inner
            .publish_listeners
            .lock()
            .expect("publish listeners lock")
            .push(listener);
    }

    /// Subscribes to monotonic projection version ticks (zero polling).
    pub fn subscribe_version(&self) -> watch::Receiver<u64> {
        self.inner.version_tx.subscribe()
    }

    /// Returns the underlying terminal stream manager (for core session lookups).
    pub fn streams(&self) -> &TerminalStreamManager {
        &self.inner.streams
    }

    /// Returns the local Environment ID for this daemon.
    pub fn local_environment_id(&self) -> String {
        self.inner.streams.local_environment_id()
    }

    /// Subscribes to shared document invalidation events from the per-core `events.subscribe` stream.
    pub fn subscribe_doc_invalidations(&self) -> broadcast::Receiver<DocInvalidatedEvent> {
        self.inner.doc_tx.subscribe()
    }

    /// Returns known terminal `cwd` values for `core_id` (preferring foreground cwd when present).
    pub fn terminal_cwds(&self, core_id: &str) -> HashMap<String, String> {
        let hosts = self.inner.hosts.lock().expect("hosts lock");
        let Some(host) = hosts.get(core_id) else {
            return HashMap::new();
        };
        host.terminals
            .iter()
            .filter_map(|(address, tracked)| {
                let cwd = tracked
                    .terminal
                    .foreground
                    .as_ref()
                    .map(|fg| fg.cwd.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| {
                        let c = tracked.terminal.cwd.trim();
                        (!c.is_empty()).then_some(c)
                    })?;
                Some((address.clone(), cwd.to_owned()))
            })
            .collect()
    }

    /// Spawns the background `herdr-core` event-subscription watcher and coalesced cache writer.
    ///
    /// Runs completely off the daemon `hello` critical path and exits cleanly when `shutdown` fires.
    pub fn spawn(&self, shutdown: watch::Receiver<bool>) {
        // 1. Coalesced `cli-cache/local-agents.json` writer task.
        {
            let mgr = self.clone();
            let mut shutdown_cache = shutdown.clone();
            tokio::spawn(async move {
                loop {
                    tokio::select! {
                        _ = mgr.inner.cache_dirty.notified() => {}
                        _ = shutdown_cache.wait_for(|&v| v) => break,
                    }
                    // Coalesce bursts of core events before writing atomically; cancel cleanly
                    // on shutdown (matching `apps/host-daemon/src/cli-agent-cache.ts`) so the
                    // offline overview retains the last live observation timestamp.
                    tokio::select! {
                        _ = tokio::time::sleep(CACHE_COALESCE_DELAY) => {}
                        _ = shutdown_cache.wait_for(|&v| v) => break,
                    }
                    mgr.flush_local_agent_cache();
                }
            });
        }

        // 2. Background `herdr-core` event-subscription supervisor.
        {
            let mgr = self.clone();
            tokio::spawn(async move {
                mgr.run_socket_supervisor(shutdown).await;
            });
        }
    }

    fn flush_local_agent_cache(&self) {
        let Some(projected) = self.current() else {
            return;
        };
        let next = build_local_agents_snapshot(0, &projected.inbox.entries).agents;
        {
            let guard = self
                .inner
                .last_cached_agents
                .lock()
                .expect("last_cached_agents lock");
            if guard.as_ref() == Some(&next) {
                return;
            }
        }
        if let Err(err) = write_local_agents_cache(
            &self.inner.state_dir,
            now_unix_ms(),
            &projected.inbox.entries,
        ) {
            tracing::debug!(error = %err, "failed to update local-agents.json cache");
            return;
        }
        *self
            .inner
            .last_cached_agents
            .lock()
            .expect("last_cached_agents lock") = Some(next);
    }

    async fn run_socket_supervisor(&self, mut shutdown: watch::Receiver<bool>) {
        let mut active_tasks: HashMap<PathBuf, (watch::Sender<bool>, tokio::task::JoinHandle<()>)> =
            HashMap::new();
        let mut scan_delay = RETRY_MIN;

        loop {
            if *shutdown.borrow() {
                break;
            }
            let sockets = self.inner.core_config.resolved_sockets();
            let desired: HashSet<PathBuf> = sockets.into_iter().collect();

            // Stop watchers for sockets that disappeared.
            let stale: Vec<PathBuf> = active_tasks
                .keys()
                .filter(|path| !desired.contains(*path))
                .cloned()
                .collect();
            for path in stale {
                if let Some((stop_tx, handle)) = active_tasks.remove(&path) {
                    let _ = stop_tx.send(true);
                    handle.abort();
                }
            }

            // Spawn watchers for any new sockets.
            for path in desired {
                if active_tasks.contains_key(&path) {
                    continue;
                }
                let (stop_tx, stop_rx) = watch::channel(false);
                let mgr = self.clone();
                let watch_path = path.clone();
                let shutdown_child = shutdown.clone();
                let handle = tokio::spawn(async move {
                    mgr.watch_core_socket(watch_path, stop_rx, shutdown_child)
                        .await;
                });
                active_tasks.insert(path, (stop_tx, handle));
            }

            // Steady state: explicit sockets never need polling; scanned mode checks occasionally
            // only while no sockets are found.
            if !active_tasks.is_empty()
                && self.inner.core_config.source
                    == sigo_protocol::environment::v1::CoreSourceKind::Explicit
            {
                let _ = shutdown.wait_for(|&v| v).await;
                break;
            }

            let wait = if active_tasks.is_empty() {
                let d = scan_delay;
                scan_delay = (scan_delay * 2).min(RETRY_MAX);
                d
            } else {
                scan_delay = RETRY_MIN;
                Duration::from_secs(5)
            };

            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = shutdown.wait_for(|&v| v) => break,
            }
        }

        for (_, (stop_tx, handle)) in active_tasks {
            let _ = stop_tx.send(true);
            handle.abort();
        }
    }

    async fn watch_core_socket(
        &self,
        socket_path: PathBuf,
        mut stop: watch::Receiver<bool>,
        mut shutdown: watch::Receiver<bool>,
    ) {
        let mut backoff = RETRY_MIN;
        loop {
            if *stop.borrow() || *shutdown.borrow() {
                break;
            }
            let opts = CoreSessionOptions {
                framed: true,
                idle_heartbeat: Some(Duration::from_secs(15)),
                ..Default::default()
            };
            let connect_res = tokio::select! {
                res = CoreSession::connect(&socket_path, opts) => res,
                _ = stop.wait_for(|&v| v) => break,
                _ = shutdown.wait_for(|&v| v) => break,
            };
            let session = match connect_res {
                Ok(s) => s,
                Err(err) => {
                    tracing::debug!(socket = %socket_path.display(), error = %err, "agent projection connect retry");
                    tokio::select! {
                        _ = tokio::time::sleep(backoff) => {}
                        _ = stop.wait_for(|&v| v) => break,
                        _ = shutdown.wait_for(|&v| v) => break,
                    }
                    backoff = (backoff * 2).min(RETRY_MAX);
                    continue;
                }
            };

            let core_id = session.core_id().to_owned();
            let core_name = session.core_name().map(ToOwned::to_owned);

            let subscribe_res = tokio::select! {
                res = session.subscribe_events(EventsSubscribeParams::default(), None) => res,
                _ = stop.wait_for(|&v| v) => {
                    session.close("watcher stopped");
                    break;
                }
                _ = shutdown.wait_for(|&v| v) => {
                    session.close("daemon shutting down");
                    break;
                }
            };

            let mut event_stream = match subscribe_res {
                Ok(stream) => stream,
                Err(err) => {
                    tracing::debug!(core_id = %core_id, error = %err, "events.subscribe failed");
                    session.close("subscribe failed");
                    tokio::select! {
                        _ = tokio::time::sleep(backoff) => {}
                        _ = stop.wait_for(|&v| v) => break,
                        _ = shutdown.wait_for(|&v| v) => break,
                    }
                    backoff = (backoff * 2).min(RETRY_MAX);
                    continue;
                }
            };

            backoff = RETRY_MIN;
            let machines = session
                .machine_list()
                .await
                .map(|res| res.machines)
                .unwrap_or_default();
            let placed = read_placed_terminals(&session).await;

            let initial = event_stream.initial().clone();
            self.replace_host_snapshot(
                &core_id,
                core_name.clone(),
                initial.seq,
                initial.terminals,
                machines,
                placed,
                ProjectionOrigin::Snapshot,
            );
            let _ = self.inner.doc_tx.send(DocInvalidatedEvent {
                core_id: core_id.clone(),
                doc_name: herdr_client::layout::HERDR_APP_DOC_NAME.to_owned(),
                version: None,
                reason: DocInvalidationReason::Reconnect,
            });

            loop {
                let next = tokio::select! {
                    ev = event_stream.next_event() => ev,
                    _ = stop.wait_for(|&v| v) => {
                        event_stream.close();
                        session.close("watcher stopped");
                        self.remove_host(&core_id);
                        return;
                    }
                    _ = shutdown.wait_for(|&v| v) => {
                        event_stream.close();
                        session.close("daemon shutting down");
                        return;
                    }
                };

                match next {
                    Some(Ok(CoreEventNotification::Heartbeat)) => {}
                    Some(Ok(CoreEventNotification::Unknown { method, .. })) => {
                        tracing::debug!(core_id = %core_id, method = %method, "ignoring unknown core notification");
                    }
                    Some(Ok(CoreEventNotification::Missed { seq, terminals })) => {
                        let machines = session
                            .machine_list()
                            .await
                            .map(|res| res.machines)
                            .unwrap_or_default();
                        let placed = read_placed_terminals(&session).await;
                        self.replace_host_snapshot(
                            &core_id,
                            core_name.clone(),
                            seq,
                            terminals,
                            machines,
                            placed,
                            ProjectionOrigin::Missed,
                        );
                        let _ = self.inner.doc_tx.send(DocInvalidatedEvent {
                            core_id: core_id.clone(),
                            doc_name: herdr_client::layout::HERDR_APP_DOC_NAME.to_owned(),
                            version: None,
                            reason: DocInvalidationReason::Missed,
                        });
                    }
                    Some(Ok(CoreEventNotification::Event {
                        seq,
                        event_type,
                        terminal: address,
                        data,
                    })) => {
                        self.apply_event(&session, &core_id, seq, event_type, address, data)
                            .await;
                    }
                    Some(Err(err)) => {
                        tracing::debug!(core_id = %core_id, error = %err, "core event stream error");
                        break;
                    }
                    None => {
                        tracing::debug!(core_id = %core_id, "core event stream closed");
                        break;
                    }
                }
            }

            event_stream.close();
            session.close("reconnecting");
            self.remove_host(&core_id);

            tokio::select! {
                _ = tokio::time::sleep(backoff) => {}
                _ = stop.wait_for(|&v| v) => break,
                _ = shutdown.wait_for(|&v| v) => break,
            }
            backoff = (backoff * 2).min(RETRY_MAX);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn replace_host_snapshot(
        &self,
        core_id: &str,
        core_name: Option<String>,
        seq: u64,
        terminals: Vec<CoreTerminal>,
        machines: Vec<MachineView>,
        placed: Option<HashSet<String>>,
        origin: ProjectionOrigin,
    ) {
        let mut map = HashMap::with_capacity(terminals.len());
        for terminal in terminals {
            map.insert(terminal.address.clone(), TrackedTerminal { terminal, seq });
        }
        {
            let mut hosts = self.inner.hosts.lock().expect("hosts lock");
            hosts.insert(
                core_id.to_owned(),
                HostCoreState {
                    core_id: core_id.to_owned(),
                    core_name,
                    seq,
                    terminals: map,
                    deleted_seq: HashMap::new(),
                    machines,
                    placed,
                },
            );
        }
        self.reproject_and_publish(origin);
    }

    fn remove_host(&self, core_id: &str) {
        let removed = {
            let mut hosts = self.inner.hosts.lock().expect("hosts lock");
            hosts.remove(core_id).is_some()
        };
        if removed {
            self.reproject_and_publish(ProjectionOrigin::Snapshot);
        }
    }

    async fn apply_event(
        &self,
        session: &CoreSession,
        core_id: &str,
        seq: u64,
        event_type: CoreEventType,
        address: String,
        data: serde_json::Value,
    ) {
        if matches!(event_type, CoreEventType::Doc) {
            let doc_name = data
                .get("name")
                .and_then(serde_json::Value::as_str)
                .unwrap_or(herdr_client::layout::HERDR_APP_DOC_NAME)
                .to_owned();
            let version = data.get("version").and_then(serde_json::Value::as_u64);
            let _ = self.inner.doc_tx.send(DocInvalidatedEvent {
                core_id: core_id.to_owned(),
                doc_name: doc_name.clone(),
                version,
                reason: DocInvalidationReason::Event,
            });
            if doc_name == herdr_client::layout::HERDR_APP_DOC_NAME {
                let placed = read_placed_terminals(session).await;
                let changed = {
                    let mut hosts = self.inner.hosts.lock().expect("hosts lock");
                    if let Some(host) = hosts.get_mut(core_id) {
                        host.seq = host.seq.max(seq);
                        if host.placed != placed {
                            host.placed = placed;
                            true
                        } else {
                            false
                        }
                    } else {
                        false
                    }
                };
                if changed {
                    self.reproject_and_publish(ProjectionOrigin::Event);
                }
            }
            return;
        }
        if address.is_empty() {
            return;
        }
        match event_type {
            CoreEventType::Size | CoreEventType::Doc => return,
            CoreEventType::Unknown(ref kind) if kind == "foreground" => {
                // `foreground` event may carry the Foreground object directly, nested under
                // `data.foreground`, or null when exited. If parsing a non-null payload fails,
                // fall through to `terminal.get` backfill instead of clearing `foreground`.
                let parsed_fg: Option<Option<Foreground>> = if data.is_null() {
                    Some(None)
                } else if let Ok(fg) = serde_json::from_value::<Foreground>(data.clone()) {
                    Some(Some(fg))
                } else if let Some(inner) = data.get("foreground") {
                    if inner.is_null() {
                        Some(None)
                    } else {
                        serde_json::from_value::<Foreground>(inner.clone())
                            .ok()
                            .map(Some)
                    }
                } else {
                    None
                };
                if let Some(fg_val) = parsed_fg {
                    let updated = {
                        let mut hosts = self.inner.hosts.lock().expect("hosts lock");
                        if let Some(host) = hosts.get_mut(core_id) {
                            host.seq = host.seq.max(seq);
                            if let Some(tracked) = host.terminals.get_mut(&address) {
                                tracked.terminal.foreground = fg_val;
                                tracked.seq = tracked.seq.max(seq);
                                true
                            } else {
                                false
                            }
                        } else {
                            false
                        }
                    };
                    if updated {
                        self.reproject_and_publish(ProjectionOrigin::Event);
                        return;
                    }
                }
            }
            CoreEventType::Unknown(ref kind) if kind == "exited" || kind == "supplement" => {
                // Fall through to `terminal.get` backfill for exited / supplement updates.
            }
            CoreEventType::Unknown(_) => return,
            CoreEventType::Removed => {
                let changed = {
                    let mut hosts = self.inner.hosts.lock().expect("hosts lock");
                    if let Some(host) = hosts.get_mut(core_id) {
                        host.seq = host.seq.max(seq);
                        host.deleted_seq.insert(address.clone(), seq);
                        host.terminals.remove(&address).is_some()
                    } else {
                        false
                    }
                };
                if changed {
                    self.reproject_and_publish(ProjectionOrigin::Event);
                }
                return;
            }
            CoreEventType::Title => {
                if let Some(new_title) = data.get("title").and_then(serde_json::Value::as_str) {
                    let updated = {
                        let mut hosts = self.inner.hosts.lock().expect("hosts lock");
                        if let Some(host) = hosts.get_mut(core_id) {
                            host.seq = host.seq.max(seq);
                            if let Some(tracked) = host.terminals.get_mut(&address) {
                                tracked.terminal.title = new_title.to_owned();
                                tracked.seq = tracked.seq.max(seq);
                                true
                            } else {
                                false
                            }
                        } else {
                            false
                        }
                    };
                    if updated {
                        self.reproject_and_publish(ProjectionOrigin::Event);
                        return;
                    }
                }
            }
            CoreEventType::Created => {
                if let Ok(mut parsed) = serde_json::from_value::<CoreTerminal>(data.clone()) {
                    if parsed.address.is_empty() {
                        parsed.address = address.clone();
                    }
                    let inserted = {
                        let mut hosts = self.inner.hosts.lock().expect("hosts lock");
                        if let Some(host) = hosts.get_mut(core_id) {
                            host.seq = host.seq.max(seq);
                            if host
                                .deleted_seq
                                .get(&address)
                                .is_some_and(|&del_seq| del_seq >= seq)
                            {
                                false
                            } else {
                                host.terminals.insert(
                                    address.clone(),
                                    TrackedTerminal {
                                        terminal: parsed,
                                        seq,
                                    },
                                );
                                true
                            }
                        } else {
                            false
                        }
                    };
                    if inserted {
                        self.reproject_and_publish(ProjectionOrigin::Event);
                        return;
                    }
                }
            }
            CoreEventType::Status
            | CoreEventType::Turn
            | CoreEventType::Labels
            | CoreEventType::Finished
            | CoreEventType::Keep
            | CoreEventType::Lost
            | CoreEventType::Restarted => {}
        }

        // Lazily backfill complete terminal facts (`status_ms`, `foreground`, `labels`, `turn`)
        // via `terminal.get` with tombstone and sequence guards.
        match session.terminal_get(&address).await {
            Ok(mut terminal) => {
                if terminal.address.is_empty() {
                    terminal.address = address.clone();
                }
                let updated = {
                    let mut hosts = self.inner.hosts.lock().expect("hosts lock");
                    if let Some(host) = hosts.get_mut(core_id) {
                        host.seq = host.seq.max(seq);
                        if host
                            .deleted_seq
                            .get(&address)
                            .is_some_and(|&del_seq| del_seq > seq)
                            || host
                                .terminals
                                .get(&address)
                                .is_some_and(|existing| existing.seq > seq)
                        {
                            false
                        } else {
                            host.terminals
                                .insert(address, TrackedTerminal { terminal, seq });
                            true
                        }
                    } else {
                        false
                    }
                };
                if updated {
                    self.reproject_and_publish(ProjectionOrigin::Event);
                }
            }
            Err(herdr_client::error::CoreError::Rpc(rpc_err)) if rpc_err.is_not_found() => {
                let removed = {
                    let mut hosts = self.inner.hosts.lock().expect("hosts lock");
                    if let Some(host) = hosts.get_mut(core_id) {
                        host.terminals.remove(&address).is_some()
                    } else {
                        false
                    }
                };
                if removed {
                    self.reproject_and_publish(ProjectionOrigin::Event);
                }
            }
            Err(err) => {
                tracing::debug!(core_id = %core_id, address = %address, error = %err, "terminal.get backfill failed");
            }
        }
    }

    fn build_core_terminals(&self) -> Vec<CoreTerminals> {
        let hosts = self.inner.hosts.lock().expect("hosts lock");
        let mut seen_ids: HashSet<String> = HashSet::new();
        let mut targets: Vec<CoreTerminals> = Vec::new();

        for host in hosts.values() {
            if !seen_ids.insert(host.core_id.clone()) {
                continue;
            }
            let local_terminals: Vec<CoreTerminal> = host
                .terminals
                .values()
                .filter(|t| !t.terminal.address.contains('/'))
                .map(|t| t.terminal.clone())
                .collect();
            targets.push(CoreTerminals {
                core_id: host.core_id.clone(),
                core_name: host.core_name.clone(),
                terminals: local_terminals,
                placed: host.placed.clone(),
                machine: None,
            });
        }

        // Also project any connected machine targets prefixed with `<machine.name>/`.
        struct MachineCandidate {
            order: usize,
            source_core_id: String,
            machine: MachineView,
            terminals: Vec<CoreTerminal>,
        }
        let mut candidates = Vec::new();
        let mut order = 0usize;
        for host in hosts.values() {
            for machine in &host.machines {
                if machine.name.is_empty() || machine.name.contains('/') {
                    continue;
                }
                let prefix = format!("{}/", machine.name);
                let mut m_terms = Vec::new();
                for tracked in host.terminals.values() {
                    if let Some(stripped) = tracked.terminal.address.strip_prefix(&prefix) {
                        let mut cloned = tracked.terminal.clone();
                        cloned.address = stripped.to_owned();
                        m_terms.push(cloned);
                    }
                }
                candidates.push(MachineCandidate {
                    order,
                    source_core_id: host.core_id.clone(),
                    machine: machine.clone(),
                    terminals: m_terms,
                });
                order += 1;
            }
        }
        let rank = |c: &MachineCandidate| {
            let conn = if c.machine.state == MachineState::Connected {
                0
            } else {
                2
            };
            let empty = if c.terminals.is_empty() { 1 } else { 0 };
            conn + empty
        };
        let mut chosen: HashMap<String, MachineCandidate> = HashMap::new();
        for c in candidates {
            let replace = chosen
                .get(&c.machine.id)
                .is_none_or(|cur| rank(&c) < rank(cur));
            if replace {
                chosen.insert(c.machine.id.clone(), c);
            }
        }
        let mut chosen_list: Vec<MachineCandidate> = chosen.into_values().collect();
        chosen_list.sort_by_key(|c| c.order);

        for c in chosen_list {
            if !seen_ids.insert(c.machine.id.clone()) {
                continue;
            }
            targets.push(CoreTerminals {
                core_id: c.machine.id,
                core_name: None,
                terminals: c.terminals,
                placed: None,
                machine: Some(CoreMachineInfo {
                    name: c.machine.name,
                    host: c.machine.host,
                    source_core_id: c.source_core_id,
                }),
            });
        }

        targets
    }

    fn reproject_and_publish(&self, origin: ProjectionOrigin) {
        let targets = self.build_core_terminals();
        let env_id = self.inner.streams.local_environment_id();
        let next = if targets.is_empty() {
            None
        } else {
            Some(project_inbox(&env_id, &targets))
        };
        let listeners = if next.is_some() {
            self.inner
                .publish_listeners
                .lock()
                .expect("publish listeners lock")
                .clone()
        } else {
            Vec::new()
        };
        let has_snapshot = next.is_some();
        {
            let mut guard = self.inner.projected.write().expect("projected lock");
            *guard = next.as_ref().map(|p| (p.clone(), origin));
        }
        if let Some(ref projected) = next {
            for listener in &listeners {
                listener(projected, origin);
            }
        }
        let next_ver = self.inner.version_tx.borrow().wrapping_add(1);
        let _ = self.inner.version_tx.send(next_ver);
        if has_snapshot {
            self.inner.cache_dirty.notify_one();
        }
    }

    /// Reads fresh terminal lists directly from all reachable local `herdr-core` sessions,
    /// independent of event subscription lag (used for authoritative verification in `reply`/`stop`).
    pub(crate) async fn read_inbox_fresh(
        &self,
    ) -> Option<(ProjectedInbox, HashMap<String, CoreSession>)> {
        let cores = self.inner.streams.list_core_sessions().await;
        if cores.is_empty() {
            return None;
        }
        let mut targets = Vec::with_capacity(cores.len());
        let mut sessions = HashMap::with_capacity(cores.len());
        for (core_id, _path, session) in cores {
            let Ok(list) = session
                .terminal_list(TerminalListParams {
                    all: Some(true),
                    labels: None,
                })
                .await
            else {
                continue;
            };
            let local_terminals: Vec<CoreTerminal> = list
                .terminals
                .into_iter()
                .filter(|t| !t.address.contains('/'))
                .collect();
            let placed = read_placed_terminals(&session).await;
            targets.push(CoreTerminals {
                core_id: core_id.clone(),
                core_name: session.core_name().map(ToOwned::to_owned),
                terminals: local_terminals,
                placed,
                machine: None,
            });
            sessions.insert(core_id, session);
        }
        if targets.is_empty() {
            return None;
        }
        let env_id = self.inner.streams.local_environment_id();
        Some((project_inbox(&env_id, &targets), sessions))
    }

    /// Waits briefly for the background event watcher to publish its first snapshot, or falls back
    /// to an on-demand fresh read if no snapshot has arrived yet.
    pub async fn ensure_projected(&self) -> Option<ProjectedInbox> {
        if let Some(current) = self.current() {
            return Some(current);
        }
        let mut rx = self.inner.version_tx.subscribe();
        let _ = tokio::time::timeout(Duration::from_millis(300), rx.changed()).await;
        if let Some(current) = self.current() {
            return Some(current);
        }
        let (fresh, _) = self.read_inbox_fresh().await?;
        Some(fresh)
    }

    fn handler_since(&self, core_id: &str, address: &str, blocked_at: u64) -> bool {
        let key = format!("{core_id}\0{address}");
        self.inner
            .handlers
            .lock()
            .expect("handlers lock")
            .get(&key)
            .is_some_and(|&at| at >= blocked_at)
    }

    fn record_handler(&self, core_id: &str, address: &str, at: u64) -> Option<u64> {
        let key = format!("{core_id}\0{address}");
        let mut guard = self.inner.handlers.lock().expect("handlers lock");
        if guard.len() >= MAX_HANDLER_RECORDS
            && !guard.contains_key(&key)
            && let Some(oldest_key) = guard
                .iter()
                .min_by_key(|&(_, &ts)| ts)
                .map(|(k, _)| k.clone())
        {
            guard.remove(&oldest_key);
        }
        guard.insert(key, at)
    }

    fn restore_handler(&self, core_id: &str, address: &str, previous: Option<u64>) {
        let key = format!("{core_id}\0{address}");
        let mut guard = self.inner.handlers.lock().expect("handlers lock");
        match previous {
            Some(ts) => {
                guard.insert(key, ts);
            }
            None => {
                guard.remove(&key);
            }
        }
    }

    /// Handles `AgentService/ListAgents` RPC (owner scope).
    pub async fn list_agents(&self) -> ListAgentsResponse {
        let Some(projected) = self.ensure_projected().await else {
            return ListAgentsResponse {
                entries: Vec::new(),
                error_code: "core_unavailable".to_owned(),
            };
        };
        let entries = projected
            .inbox
            .entries
            .iter()
            .filter(|entry| entry.state.is_some())
            .map(entry_to_proto)
            .collect();
        ListAgentsResponse {
            entries,
            error_code: String::new(),
        }
    }

    /// Handles `AgentService/WaitAgent` server-streaming RPC (owner scope).
    pub async fn wait_agent(
        &self,
        req: WaitAgentRequest,
        writer: RpcResponseWriter,
        ctx: RpcContext,
    ) -> Result<(), Trailer> {
        self.wait_agent_with_revocation(req, writer, ctx, None, |resp| resp)
            .await
    }

    /// Streams `WaitAgent` state transitions until `Done`, error, timeout, cancellation, or
    /// optional Relay device revocation (used by both owner `AgentService` and Trusted-device-only
    /// `RemoteComputerTargetService/WaitTargetAgent`).
    pub async fn wait_agent_with_revocation<M, F>(
        &self,
        req: WaitAgentRequest,
        writer: RpcResponseWriter,
        ctx: RpcContext,
        mut revocation_rx: Option<watch::Receiver<bool>>,
        map_response: F,
    ) -> Result<(), Trailer>
    where
        M: prost::Message,
        F: Fn(WaitAgentResponse) -> M,
    {
        if revocation_rx.as_ref().is_some_and(|rx| *rx.borrow()) {
            return Err(Trailer::error(
                StatusCode::Unauthenticated,
                sigo_protocol::DOMAIN_CODE_DEVICE_REVOKED,
                "Device access was revoked.",
            ));
        }
        let Some(pref) = req.reference else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                "",
                "Missing agent terminal reference.",
            ));
        };
        let timeout_ms = req.timeout_ms;
        if timeout_ms == 0 || timeout_ms > MAX_AGENT_WAIT_MS {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                "",
                "timeout_ms must be between 1 and 3600000.",
            ));
        }

        let target = TerminalReference {
            environment_id: pref.environment_id,
            core_id: pref.core_id,
            address: pref.address,
        };
        let expected_created_at = req.has_created_at.then_some(req.created_at);
        let local_env_id = self.inner.streams.local_environment_id();

        if target.environment_id != local_env_id {
            let msg = map_response(WaitAgentResponse {
                kind: WaitAgentEventKind::Error as i32,
                entry: None,
                error_code: "agent_gone".to_owned(),
            });
            let _ = writer.send(&msg).await;
            return Ok(());
        }

        let mut version_rx = self.inner.version_tx.subscribe();
        let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
        let mut previous: Option<(Option<AgentState>, u64, Option<u64>)> = None;
        let mut emitted_count = 0usize;

        // Wait briefly for the first projection snapshot if none has published yet.
        if self.current().is_none() {
            let _ = tokio::time::timeout(Duration::from_millis(300), version_rx.changed()).await;
        }

        loop {
            if ctx.is_cancelled() {
                return Ok(());
            }
            if revocation_rx.as_ref().is_some_and(|rx| *rx.borrow()) {
                return Err(Trailer::error(
                    StatusCode::Unauthenticated,
                    sigo_protocol::DOMAIN_CODE_DEVICE_REVOKED,
                    "Device access was revoked.",
                ));
            }

            let event = match self.current() {
                None => Some(WaitAgentResponse {
                    kind: WaitAgentEventKind::Error as i32,
                    entry: None,
                    error_code: "core_unavailable".to_owned(),
                }),
                Some(projected) => {
                    if projected.resolve_reference(&target) == InboxResolution::CoreUnavailable {
                        Some(WaitAgentResponse {
                            kind: WaitAgentEventKind::Error as i32,
                            entry: None,
                            error_code: "core_unavailable".to_owned(),
                        })
                    } else {
                        match projected
                            .inbox
                            .entries
                            .iter()
                            .find(|entry| entry.reference == target)
                        {
                            None => Some(WaitAgentResponse {
                                kind: WaitAgentEventKind::Error as i32,
                                entry: None,
                                error_code: "agent_gone".to_owned(),
                            }),
                            Some(entry) if entry.created_at != expected_created_at => {
                                Some(WaitAgentResponse {
                                    kind: WaitAgentEventKind::Error as i32,
                                    entry: None,
                                    error_code: "agent_gone".to_owned(),
                                })
                            }
                            Some(entry) if entry.state == Some(AgentState::Done) => {
                                Some(WaitAgentResponse {
                                    kind: WaitAgentEventKind::Done as i32,
                                    entry: Some(entry_to_proto(entry)),
                                    error_code: String::new(),
                                })
                            }
                            Some(entry) => {
                                let signature = (entry.state, entry.turn, entry.since);
                                if previous.as_ref() != Some(&signature) {
                                    previous = Some(signature);
                                    Some(WaitAgentResponse {
                                        kind: WaitAgentEventKind::Agent as i32,
                                        entry: Some(entry_to_proto(entry)),
                                        error_code: String::new(),
                                    })
                                } else {
                                    None
                                }
                            }
                        }
                    }
                }
            };

            if let Some(resp) = event {
                let is_terminal = resp.kind != WaitAgentEventKind::Agent as i32;
                if !is_terminal {
                    emitted_count += 1;
                    if emitted_count > MAX_WAIT_BACKLOG {
                        return Err(Trailer::error(
                            StatusCode::Internal,
                            "",
                            "Agent stream backlog exceeded its limit.",
                        ));
                    }
                }
                let mapped = map_response(resp);
                if writer.send(&mapped).await.is_err() {
                    return Ok(());
                }
                if is_terminal {
                    return Ok(());
                }
            }

            tokio::select! {
                changed = version_rx.changed() => {
                    if changed.is_err() {
                        return Ok(());
                    }
                }
                _ = tokio::time::sleep_until(deadline) => {
                    let msg = map_response(WaitAgentResponse {
                        kind: WaitAgentEventKind::Error as i32,
                        entry: None,
                        error_code: "wait_timeout".to_owned(),
                    });
                    let _ = writer.send(&msg).await;
                    return Ok(());
                }
                _ = async {
                    if let Some(ref mut rx) = revocation_rx {
                        let _ = rx.wait_for(|&revoked| revoked).await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                }, if revocation_rx.is_some() => {
                    return Err(Trailer::error(
                        StatusCode::Unauthenticated,
                        sigo_protocol::DOMAIN_CODE_DEVICE_REVOKED,
                        "Device access was revoked.",
                    ));
                }
                _ = ctx.cancelled() => {
                    return Ok(());
                }
            }
        }
    }

    /// Handles `AgentService/ReplyAgent` RPC (owner scope).
    pub async fn reply_agent(&self, req: ReplyAgentRequest) -> ReplyAgentResponse {
        match tokio::time::timeout(WRITE_TIMEOUT, self.reply_agent_inner(req)).await {
            Ok(resp) => resp,
            Err(_) => ReplyAgentResponse {
                status: String::new(),
                error_code: "outcome_unknown".to_owned(),
                agent: None,
            },
        }
    }

    async fn reply_agent_inner(&self, req: ReplyAgentRequest) -> ReplyAgentResponse {
        let Some(proto_request) = req.request else {
            return ReplyAgentResponse {
                status: String::new(),
                error_code: "invalid_input".to_owned(),
                agent: None,
            };
        };
        let Some(pref) = proto_request.reference else {
            return ReplyAgentResponse {
                status: String::new(),
                error_code: "invalid_input".to_owned(),
                agent: None,
            };
        };
        let input_kind =
            ReplyInputKind::try_from(req.input_kind).unwrap_or(ReplyInputKind::Unspecified);
        match input_kind {
            ReplyInputKind::Key => {
                if !is_valid_quick_reply_key(&req.input_value) {
                    return ReplyAgentResponse {
                        status: String::new(),
                        error_code: "invalid_input".to_owned(),
                        agent: None,
                    };
                }
            }
            ReplyInputKind::Text => {
                if !is_valid_quick_reply_text(&req.input_value) {
                    return ReplyAgentResponse {
                        status: String::new(),
                        error_code: "invalid_input".to_owned(),
                        agent: None,
                    };
                }
            }
            ReplyInputKind::Unspecified => {
                return ReplyAgentResponse {
                    status: String::new(),
                    error_code: "invalid_input".to_owned(),
                    agent: None,
                };
            }
        }

        let reference = TerminalReference {
            environment_id: pref.environment_id,
            core_id: pref.core_id,
            address: pref.address,
        };
        if reference.environment_id != self.inner.streams.local_environment_id() {
            return ReplyAgentResponse {
                status: String::new(),
                error_code: "agent_gone".to_owned(),
                agent: None,
            };
        }

        let inbox_request = InboxRequest {
            reference: reference.clone(),
            created_at: proto_request.created_at,
            turn: proto_request.turn,
            blocked_at: proto_request.blocked_at,
        };
        let dedup_key = format!(
            "{}\0{}\0{}\0{}\0{}",
            reference.core_id,
            reference.address,
            inbox_request.created_at,
            inbox_request.turn,
            inbox_request.blocked_at
        );

        let already_handled = self.handler_since(
            &reference.core_id,
            &reference.address,
            inbox_request.blocked_at,
        );
        {
            let mut in_flight = self.inner.in_flight_replies.lock().await;
            if already_handled || !in_flight.insert(dedup_key.clone()) {
                let agent = self
                    .current()
                    .and_then(|p| find_entry(&p, &reference))
                    .map(|e| entry_to_proto(&e));
                return ReplyAgentResponse {
                    status: "handled".to_owned(),
                    error_code: String::new(),
                    agent,
                };
            }
        }

        let result = self
            .execute_verified_reply(&inbox_request, input_kind, &req.input_value)
            .await;

        self.inner.in_flight_replies.lock().await.remove(&dedup_key);
        result
    }

    async fn execute_verified_reply(
        &self,
        request: &InboxRequest,
        input_kind: ReplyInputKind,
        input_value: &str,
    ) -> ReplyAgentResponse {
        let Some((projected, sessions)) = self.read_inbox_fresh().await else {
            return ReplyAgentResponse {
                status: String::new(),
                error_code: "core_unavailable".to_owned(),
                agent: None,
            };
        };

        match projected.resolve_request(request) {
            InboxResolution::CoreUnavailable => {
                return ReplyAgentResponse {
                    status: String::new(),
                    error_code: "core_unavailable".to_owned(),
                    agent: None,
                };
            }
            InboxResolution::Handled => {
                return stale_reply_response("handled", &projected, &request.reference);
            }
            InboxResolution::Superseded => {
                return stale_reply_response("superseded", &projected, &request.reference);
            }
            InboxResolution::Unverifiable => {
                return stale_reply_response("unverifiable", &projected, &request.reference);
            }
            InboxResolution::TerminalUnavailable => {
                return stale_reply_response(
                    "terminal_unavailable",
                    &projected,
                    &request.reference,
                );
            }
            InboxResolution::Current(_) => {}
        }

        let Some(session) = sessions.get(&request.reference.core_id) else {
            return ReplyAgentResponse {
                status: String::new(),
                error_code: "core_unavailable".to_owned(),
                agent: None,
            };
        };

        let previous_handler = self.record_handler(
            &request.reference.core_id,
            &request.reference.address,
            now_unix_ms(),
        );

        let input_opts = CoreRpcCallOptions {
            timeout: Some(CORE_INPUT_TIMEOUT),
            write: true,
        };
        let send_res = match input_kind {
            ReplyInputKind::Key => session
                .call_typed::<_, KeysResult>(
                    METHOD_TERMINAL_KEYS,
                    &TerminalKeysParams {
                        caller: None,
                        keys: vec![input_value.to_owned()],
                        terminal: request.reference.address.clone(),
                    },
                    input_opts,
                )
                .await
                .map(|_| ()),
            ReplyInputKind::Text => session
                .call_typed::<_, SendResult>(
                    METHOD_TERMINAL_SEND,
                    &TerminalSendParams {
                        caller: None,
                        force: Some(true),
                        condition: None,
                        terminal: request.reference.address.clone(),
                        text: input_value.to_owned(),
                        timeout: None,
                        wait: Some(false),
                    },
                    input_opts,
                )
                .await
                .map(|_| ()),
            ReplyInputKind::Unspecified => unreachable!(),
        };

        if let Err(err) = send_res {
            tracing::warn!(error = %err, "agent reply send to core failed");
            if err.is_write_outcome_unknown() {
                return ReplyAgentResponse {
                    status: String::new(),
                    error_code: "outcome_unknown".to_owned(),
                    agent: None,
                };
            }
            self.restore_handler(
                &request.reference.core_id,
                &request.reference.address,
                previous_handler,
            );
            if let Some((after, _)) = self.read_inbox_fresh().await {
                return match after.resolve_request(request) {
                    InboxResolution::CoreUnavailable | InboxResolution::Current(_) => {
                        ReplyAgentResponse {
                            status: String::new(),
                            error_code: "core_unavailable".to_owned(),
                            agent: None,
                        }
                    }
                    InboxResolution::Handled => {
                        stale_reply_response("handled", &after, &request.reference)
                    }
                    InboxResolution::Superseded => {
                        stale_reply_response("superseded", &after, &request.reference)
                    }
                    InboxResolution::Unverifiable => {
                        stale_reply_response("unverifiable", &after, &request.reference)
                    }
                    InboxResolution::TerminalUnavailable => {
                        stale_reply_response("terminal_unavailable", &after, &request.reference)
                    }
                };
            }
            return ReplyAgentResponse {
                status: String::new(),
                error_code: "core_unavailable".to_owned(),
                agent: None,
            };
        }

        let after_agent = self
            .read_inbox_fresh()
            .await
            .and_then(|(after, _)| find_entry(&after, &request.reference))
            .map(|e| entry_to_proto(&e));

        ReplyAgentResponse {
            status: "sent".to_owned(),
            error_code: String::new(),
            agent: after_agent,
        }
    }

    /// Handles `AgentService/StopAgent` RPC (owner scope).
    pub async fn stop_agent(&self, req: StopAgentRequest) -> StopAgentResponse {
        match tokio::time::timeout(WRITE_TIMEOUT, self.stop_agent_inner(req)).await {
            Ok(resp) => resp,
            Err(_) => StopAgentResponse {
                stopped: false,
                error_code: "outcome_unknown".to_owned(),
            },
        }
    }

    async fn stop_agent_inner(&self, req: StopAgentRequest) -> StopAgentResponse {
        let Some(pref) = req.reference else {
            return StopAgentResponse {
                stopped: false,
                error_code: "agent_gone".to_owned(),
            };
        };
        let reference = TerminalReference {
            environment_id: pref.environment_id,
            core_id: pref.core_id,
            address: pref.address,
        };
        if reference.environment_id != self.inner.streams.local_environment_id() {
            return StopAgentResponse {
                stopped: false,
                error_code: "agent_gone".to_owned(),
            };
        }

        let Some((projected, sessions)) = self.read_inbox_fresh().await else {
            return StopAgentResponse {
                stopped: false,
                error_code: "core_unavailable".to_owned(),
            };
        };
        if projected.resolve_reference(&reference) == InboxResolution::CoreUnavailable {
            return StopAgentResponse {
                stopped: false,
                error_code: "core_unavailable".to_owned(),
            };
        }

        let expected_created_at = req.has_created_at.then_some(req.created_at);
        let expected_since = req.has_since.then_some(req.since);
        let expected_state = AgentState::from_proto(req.state);

        let Some(entry) = find_entry(&projected, &reference) else {
            return StopAgentResponse {
                stopped: false,
                error_code: "agent_gone".to_owned(),
            };
        };
        if entry.created_at != expected_created_at {
            return StopAgentResponse {
                stopped: false,
                error_code: "agent_gone".to_owned(),
            };
        }
        if entry.state != expected_state
            || entry.turn != req.turn
            || entry.since != expected_since
            || !matches!(entry.state, Some(AgentState::Working | AgentState::Blocked))
        {
            return StopAgentResponse {
                stopped: false,
                error_code: "agent_changed".to_owned(),
            };
        }

        let Some(session) = sessions.get(&reference.core_id) else {
            return StopAgentResponse {
                stopped: false,
                error_code: "core_unavailable".to_owned(),
            };
        };

        match session
            .call_typed::<_, InterruptResult>(
                METHOD_TERMINAL_INTERRUPT,
                &TerminalInterruptParams {
                    terminal: reference.address.clone(),
                    timeout: Some(INTERRUPT_WATCH_SECONDS),
                },
                CoreRpcCallOptions {
                    timeout: Some(CORE_INPUT_TIMEOUT),
                    write: true,
                },
            )
            .await
        {
            Ok(result) => {
                let _ = self.record_handler(&reference.core_id, &reference.address, now_unix_ms());
                if result.outcome == InterruptOutcome::Stopped {
                    StopAgentResponse {
                        stopped: true,
                        error_code: String::new(),
                    }
                } else {
                    StopAgentResponse {
                        stopped: false,
                        error_code: "not_stopped".to_owned(),
                    }
                }
            }
            Err(err) if err.is_write_outcome_unknown() => StopAgentResponse {
                stopped: false,
                error_code: "outcome_unknown".to_owned(),
            },
            Err(_) => StopAgentResponse {
                stopped: false,
                error_code: "core_unavailable".to_owned(),
            },
        }
    }
}

fn find_entry(projected: &ProjectedInbox, reference: &TerminalReference) -> Option<InboxEntry> {
    projected
        .inbox
        .entries
        .iter()
        .find(|entry| entry.reference == *reference)
        .cloned()
}

/// Reads the shared `herdr-app` layout document from a core session and extracts all terminal
/// addresses placed in any pane, matching `apps/host-daemon/src/layout-watch.ts:placed`.
///
/// Always returns `Some(set)` (empty when `herdr-app` is absent, null, or unreadable) so unplaced
/// background terminals are marked `detached: true` consistently with TS `AgentProjection`.
async fn read_placed_terminals(session: &CoreSession) -> Option<HashSet<String>> {
    let mut placed = HashSet::new();
    if let Ok(result) = session
        .doc_get(herdr_client::layout::HERDR_APP_DOC_NAME)
        .await
        && !result.value.is_null()
    {
        extract_placed_from_layout(&result.value, &mut placed);
    }
    Some(placed)
}

fn extract_placed_from_layout(doc: &serde_json::Value, into: &mut HashSet<String>) {
    let Some(spaces) = doc.get("spaces").and_then(serde_json::Value::as_array) else {
        return;
    };
    for space in spaces {
        let Some(tabs) = space.get("tabs").and_then(serde_json::Value::as_array) else {
            continue;
        };
        for tab in tabs {
            if let Some(root) = tab.get("root") {
                collect_node_terminals(root, into);
            }
        }
    }
}

fn collect_node_terminals(node: &serde_json::Value, into: &mut HashSet<String>) {
    let Some(obj) = node.as_object() else {
        return;
    };
    match obj.get("type").and_then(serde_json::Value::as_str) {
        Some("row" | "column") => {
            if let Some(children) = obj.get("children").and_then(serde_json::Value::as_array) {
                for child in children {
                    collect_node_terminals(child, into);
                }
            }
        }
        Some("block") => {
            if let Some(terminal) = obj
                .get("content")
                .and_then(|c| c.get("terminal"))
                .and_then(serde_json::Value::as_str)
                .filter(|s| !s.is_empty())
            {
                into.insert(terminal.to_owned());
            }
        }
        _ => {}
    }
}

fn stale_reply_response(
    status: &str,
    projected: &ProjectedInbox,
    reference: &TerminalReference,
) -> ReplyAgentResponse {
    ReplyAgentResponse {
        status: status.to_owned(),
        error_code: String::new(),
        agent: find_entry(projected, reference).map(|e| entry_to_proto(&e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_quick_reply_inputs() {
        assert!(is_valid_quick_reply_key("1"));
        assert!(is_valid_quick_reply_key("9"));
        assert!(is_valid_quick_reply_key("enter"));
        assert!(is_valid_quick_reply_key("esc"));
        assert!(!is_valid_quick_reply_key("0"));
        assert!(!is_valid_quick_reply_key("ctrl+c"));

        assert!(is_valid_quick_reply_text("approved"));
        assert!(is_valid_quick_reply_text("继续执行 🚀"));
        assert!(!is_valid_quick_reply_text(""));
        assert!(!is_valid_quick_reply_text("   "));
        assert!(!is_valid_quick_reply_text("line1\nline2"));
        assert!(!is_valid_quick_reply_text("bad\x1b[31m"));
        assert!(!is_valid_quick_reply_text("bidi\u{202e}spoof"));
        assert!(!is_valid_quick_reply_text(&"a".repeat(1001)));
    }
}
