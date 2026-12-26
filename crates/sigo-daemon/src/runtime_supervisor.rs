//! On-demand Runtime host process supervisor actor, wake scheduler, and transparent prefix RPC
//! forwarder (ADR-0068, ADR-0072, ADR-0082).
//!
//! `RuntimeSupervisor` is a single-owner actor that owns the Runtime child process handle, backoff
//! state, idle/wake timers, the `RuntimeInternalService` session, and all in-flight forwarded
//! operations (tracked in an owned `JoinSet`). It deterministically escalates shutdown as
//! `Drain -> SIGTERM -> SIGKILL` and reaps the child before returning.

use std::collections::HashMap;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::time::Instant;

#[cfg(unix)]
use std::os::fd::AsFd;

use sigo_channel::mux_frames::StreamOptions;
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions, SessionRole};
#[cfg(unix)]
use sigo_platform::fd::InheritableFd;
#[cfg(unix)]
use sigo_platform::process::{Signal, signal_process};
use sigo_protocol::environment::v1::{DegradedCapabilityCode, HostActivity};
use sigo_protocol::runtime::v1::{
    DrainRequest, FlushSnapshotsRequest, IdleCheckRequest, PrepareLivePreviewRequest,
    PrepareLivePreviewResponse, RelaySyncRequest, RelaySyncResponse, RuntimeInternalServiceClient,
    RuntimeStateSnapshot, WakeRequest, WakeResponse, WakeSource, WatchRuntimeStateRequest,
    WatchRuntimeStateResponse, WebhookDeliverRequest, WebhookDeliverResponse,
};
use sigo_protocol::runtime_state::{merge_runtime_state_update, read_runtime_state};
use sigo_rpc::{
    FRAME_TRAILER, OpenHeader, RpcCallOptions, RpcClient, RpcError, ServerResponseStream,
    StatusCode, Trailer, encode_open_header, encode_trailer_frame, in_rpc_span, new_trace_id,
};
use sigo_store::StoreError;
use sigo_types::error::{DomainError, codes};
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};
use tokio::net::UnixStream;
use tokio::process::{Child, Command as TokioCommand};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::live_preview::LivePreviewBroker;
use crate::relay_link::read_environment_snapshot;
use sigo_host_core::{
    DEFAULT_FIRST_RETRY_MS, DEFAULT_MAX_RETRY_MS, EnvironmentStoreError, SupervisionRegistry,
    startup_retry_delay_ms_with_bounds,
};

/// Default Runtime idle exit window (7 minutes — within the ADR-0072 5..10 min range).
pub(crate) const DEFAULT_RUNTIME_IDLE_MS: u64 = 7 * 60 * 1000;

/// Environment variable overriding the Runtime idle exit timeout in milliseconds (for testing).
pub(crate) const ENV_RUNTIME_IDLE_MS: &str = "SIGO_RUNTIME_IDLE_MS";

/// Environment variable overriding the Runtime executable path (for crash/unavailability testing).
pub(crate) const ENV_RUNTIME_EXECUTABLE: &str = "SIGO_RUNTIME_EXECUTABLE";

/// Environment variables overriding ADR-0068 Runtime crash backoff bounds in milliseconds.
pub(crate) const ENV_RUNTIME_RETRY_BASE_MS: &str = "SIGO_RUNTIME_RETRY_BASE_MS";
pub(crate) const ENV_RUNTIME_RETRY_MAX_MS: &str = "SIGO_RUNTIME_RETRY_MAX_MS";

/// Environment override for the deterministic Drain deadline in milliseconds (default 3000).
pub(crate) const ENV_RUNTIME_DRAIN_MS: &str = "SIGO_RUNTIME_DRAIN_MS";

/// Environment override for the SIGTERM grace window in milliseconds (default 2000).
pub(crate) const ENV_RUNTIME_SIGTERM_GRACE_MS: &str = "SIGO_RUNTIME_SIGTERM_GRACE_MS";

pub(crate) const RUNTIME_MODULE_NAME: &str = "runtime_host";
const RUNTIME_BOOT_TIMEOUT: Duration = Duration::from_secs(10);
/// A Runtime that lived this long did not crash because of its start.
const RUNTIME_STEADY_AFTER: Duration = Duration::from_mins(1);
const RUNTIME_IDLE_CHECK_TIMEOUT: Duration = Duration::from_secs(5);
const DEFAULT_RUNTIME_DRAIN_TIMEOUT_MS: u64 = 3_000;
const DEFAULT_RUNTIME_SIGTERM_GRACE_MS: u64 = 2_000;

/// Trigger source for waking the on-demand Runtime process.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RuntimeWakeSource {
    Request,
    Schedule,
    Webhook,
}

impl RuntimeWakeSource {
    fn into_proto(self) -> WakeSource {
        match self {
            Self::Request => WakeSource::Request,
            Self::Schedule => WakeSource::Schedule,
            Self::Webhook => WakeSource::Webhook,
        }
    }
}

/// Classified Runtime child exit categories (ADR-0068).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RuntimeExitClass {
    /// Expected idle exit or planned daemon shutdown (exit code 0).
    CleanIdle,
    /// Invalid configuration or CLI usage (exit code 2): degrade without tight retry loops.
    FatalConfig,
    /// Unexpected crash, signal (`SIGKILL`), or non-zero failure: degrade and apply backoff.
    Crash,
}

/// Classifies a Runtime process exit under ADR-0068 rules.
pub(crate) fn classify_runtime_exit(
    expected_exit: bool,
    exit_code: Option<i32>,
) -> RuntimeExitClass {
    if expected_exit && exit_code == Some(0) {
        RuntimeExitClass::CleanIdle
    } else if exit_code == Some(2) {
        RuntimeExitClass::FatalConfig
    } else {
        RuntimeExitClass::Crash
    }
}

/// Snapshot of durable Runtime demand read from `<state_dir>/runtime-state.pb`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[cfg(test)]
pub(crate) struct RuntimeDemand {
    pub wake_now: bool,
    pub next_wake_at_ms: Option<i64>,
}

/// Reads the Runtime demand from `<state_dir>/runtime-state.pb` (never opens SQLite and never
/// starts the Runtime process). A missing file means no configured Bot or Routine.
#[cfg(test)]
pub(crate) fn inspect_runtime_demand(state_dir: &Path, _now_ms: i64) -> RuntimeDemand {
    let Some(snapshot) = read_runtime_state(state_dir).ok().flatten() else {
        return RuntimeDemand::default();
    };
    let Some(demand) = snapshot.demand else {
        return RuntimeDemand::default();
    };
    RuntimeDemand {
        wake_now: demand.wake_now,
        next_wake_at_ms: demand.next_wake_at_ms,
    }
}

/// Reports whether the Runtime snapshot records configured Bots or Routines.
pub(crate) fn has_configured_work(state_dir: &Path) -> bool {
    read_runtime_state(state_dir)
        .ok()
        .flatten()
        .is_some_and(|snapshot| snapshot.has_configured_work)
}

/// Reports whether the Runtime snapshot contains any persisted Routine webhook endpoints.
pub(crate) fn has_webhook_endpoints(state_dir: &Path) -> bool {
    read_runtime_state(state_dir)
        .ok()
        .flatten()
        .is_some_and(|snapshot| snapshot.has_webhook_endpoints)
}

/// Why the Runtime process does not answer.
#[derive(Debug, Clone, thiserror::Error)]
pub(crate) enum RuntimeUnavailable {
    /// It could not be started or reached. Another try can help.
    #[error("{message}")]
    Unavailable {
        message: String,
        retry_after_ms: Option<u64>,
    },
    /// Starting it would be unsafe.
    #[error(transparent)]
    Refused(DomainError),
}

impl RuntimeUnavailable {
    pub(crate) fn into_trailer(self) -> Trailer {
        let (message, retry_after_ms) = match self {
            Self::Refused(refusal) => return refusal.into(),
            Self::Unavailable {
                message,
                retry_after_ms,
            } => (message, retry_after_ms),
        };
        let mut trailer =
            Trailer::error(StatusCode::Unavailable, codes::RUNTIME_UNAVAILABLE, message);
        if let Some(retry_ms) = retry_after_ms {
            let mut details = HashMap::new();
            details.insert("retry_after_ms".to_owned(), retry_ms.to_string());
            trailer = trailer.with_details(details);
        }
        trailer
    }
}

/// Configuration for [`RuntimeSupervisor`].
#[derive(Debug, Clone)]
pub(crate) struct RuntimeSupervisorConfig {
    pub state_dir: PathBuf,
    pub fallback_environment_id: String,
    pub executable: Option<PathBuf>,
    pub idle_timeout: Duration,
    pub retry_base_ms: u64,
    pub retry_max_ms: u64,
}

impl RuntimeSupervisorConfig {
    pub(crate) fn from_env(state_dir: PathBuf, fallback_environment_id: String) -> Self {
        let idle_ms = std::env::var(ENV_RUNTIME_IDLE_MS)
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(DEFAULT_RUNTIME_IDLE_MS)
            .max(50);
        let executable = std::env::var_os(ENV_RUNTIME_EXECUTABLE)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
        let retry_base_ms = std::env::var(ENV_RUNTIME_RETRY_BASE_MS)
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(DEFAULT_FIRST_RETRY_MS);
        let retry_max_ms = std::env::var(ENV_RUNTIME_RETRY_MAX_MS)
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| v >= retry_base_ms)
            .unwrap_or(DEFAULT_MAX_RETRY_MS.max(retry_base_ms));

        Self {
            state_dir,
            fallback_environment_id,
            executable,
            idle_timeout: Duration::from_millis(idle_ms),
            retry_base_ms,
            retry_max_ms,
        }
    }
}

/// Callback notified whenever Bot or Routine state changes inside `sigo-runtime`.
pub(crate) type BotsChangedHook = Arc<dyn Fn() + Send + Sync>;
type SharedHook = Arc<Mutex<Option<BotsChangedHook>>>;
type StateCache = Arc<Mutex<Option<RuntimeStateSnapshot>>>;

fn notify_hook(hook: &SharedHook) {
    let callback = hook.lock_unpoisoned().clone();
    if let Some(callback) = callback {
        callback();
    }
}

/// Binary-compatible service handle owned by the actor and cloned into scoped operation tasks.
#[derive(Clone)]
struct ActiveHandle {
    session: MuxSession,
    internal: RuntimeInternalServiceClient,
}

struct ActiveRuntime {
    generation: u64,
    pid: u32,
    child: RuntimeChild,
    session: MuxSession,
    internal: RuntimeInternalServiceClient,
    expected_exit: bool,
    started_at: Instant,
}

/// Owning handle for the Runtime child process (real OS child, or a deterministic in-process fake
/// used by virtual-time simulations).
enum RuntimeChild {
    Real(Child),
    #[cfg(test)]
    Fake(FakeChild),
}

impl RuntimeChild {
    async fn wait_code(&mut self) -> Option<i32> {
        match self {
            Self::Real(child) => child.wait().await.ok().and_then(|status| status.code()),
            #[cfg(test)]
            Self::Fake(child) => child.wait_code().await,
        }
    }

    fn has_exited(&mut self) -> bool {
        match self {
            Self::Real(child) => matches!(child.try_wait(), Ok(Some(_))),
            #[cfg(test)]
            Self::Fake(child) => *child.killed.lock_unpoisoned(),
        }
    }

    fn signal(&mut self, pid: u32, signal: Signal) {
        match self {
            Self::Real(_) => {
                #[cfg(unix)]
                let _ = signal_process(pid, signal);
            }
            #[cfg(test)]
            Self::Fake(child) => child.signal(signal),
        }
    }

    fn start_kill(&mut self) {
        match self {
            Self::Real(child) => {
                let _ = child.start_kill();
            }
            #[cfg(test)]
            Self::Fake(child) => child.signal(Signal::Kill),
        }
    }
}

#[cfg(test)]
struct FakeChild {
    exits_after: Option<Duration>,
    exit_on_term: bool,
    killed: Arc<Mutex<bool>>,
    signals: Arc<Mutex<Vec<Signal>>>,
    notify: Arc<tokio::sync::Notify>,
}

#[cfg(test)]
impl FakeChild {
    fn new(exits_after: Option<Duration>, exit_on_term: bool) -> Self {
        Self {
            exits_after,
            exit_on_term,
            killed: Arc::new(Mutex::new(false)),
            signals: Arc::new(Mutex::new(Vec::new())),
            notify: Arc::new(tokio::sync::Notify::new()),
        }
    }

    fn signal(&mut self, signal: Signal) {
        self.signals.lock_unpoisoned().push(signal);
        if signal == Signal::Kill || (signal == Signal::Terminate && self.exit_on_term) {
            *self.killed.lock_unpoisoned() = true;
            self.notify.notify_waiters();
        }
    }

    async fn wait_code(&mut self) -> Option<i32> {
        if let Some(delay) = self.exits_after {
            tokio::select! {
                () = tokio::time::sleep(delay) => return Some(0),
                () = wait_fake_killed(&self.killed, &self.notify) => return Some(0),
            }
        }
        wait_fake_killed(&self.killed, &self.notify).await;
        Some(0)
    }
}

#[cfg(test)]
async fn wait_fake_killed(killed: &Arc<Mutex<bool>>, notify: &Arc<tokio::sync::Notify>) {
    loop {
        let notified = notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if *killed.lock_unpoisoned() {
            return;
        }
        notified.await;
    }
}

impl ActiveRuntime {
    fn handle(&self) -> ActiveHandle {
        ActiveHandle {
            session: self.session.clone(),
            internal: self.internal.clone(),
        }
    }
}

enum Command {
    Wake {
        source: RuntimeWakeSource,
        detail: Option<String>,
        reply: oneshot::Sender<Result<WakeResponse, RuntimeUnavailable>>,
    },
    DeliverWebhook {
        delivery_json: String,
        reply: oneshot::Sender<Result<WebhookDeliverResponse, RuntimeUnavailable>>,
    },
    SyncRelayWebhooks {
        reply: oneshot::Sender<Result<RelaySyncResponse, RuntimeUnavailable>>,
    },
    PrepareLivePreview {
        bot_id: String,
        attempt_id: String,
        wake: bool,
        reply: oneshot::Sender<Result<PrepareLivePreviewResponse, Trailer>>,
    },
    FlushSnapshots {
        reply: oneshot::Sender<()>,
    },
    Forward {
        incoming: MuxStream,
        header: OpenHeader,
        call_token: CancellationToken,
        reply: oneshot::Sender<()>,
    },
    ReconcileStartup,
    Shutdown {
        reply: oneshot::Sender<()>,
    },
}

enum OperationCompletion {
    Wake {
        result: Result<WakeResponse, RuntimeUnavailable>,
        reply: oneshot::Sender<Result<WakeResponse, RuntimeUnavailable>>,
    },
    DeliverWebhook {
        result: Result<WebhookDeliverResponse, RuntimeUnavailable>,
        reply: oneshot::Sender<Result<WebhookDeliverResponse, RuntimeUnavailable>>,
    },
    SyncRelayWebhooks {
        result: Result<RelaySyncResponse, RuntimeUnavailable>,
        reply: oneshot::Sender<Result<RelaySyncResponse, RuntimeUnavailable>>,
    },
    PrepareLivePreview {
        result: Result<PrepareLivePreviewResponse, Trailer>,
        reply: oneshot::Sender<Result<PrepareLivePreviewResponse, Trailer>>,
    },
    Forward {
        reply: oneshot::Sender<()>,
    },
    Background,
}

enum ActorEvent {
    Command(Option<Command>),
    OpDone(Option<Result<OperationCompletion, tokio::task::JoinError>>),
    StateUpdate(Option<Result<Option<WatchRuntimeStateResponse>, RpcError>>),
    ChildExit(u64, u32, Option<i32>),
    Timer,
}

struct ActorState {
    active: Option<ActiveRuntime>,
    watch_stream: Option<ServerResponseStream<WatchRuntimeStateResponse>>,
    snapshot: Option<RuntimeStateSnapshot>,
    consecutive_failures: u32,
    retry_not_before_ms: Option<i64>,
    /// Crashes since a Runtime ran steadily. A start that succeeds does not end the row: work that
    /// crashes the Runtime each time must not start it again without a pause.
    crashes_in_a_row: u32,
    idle_deadline: Option<Instant>,
    wake_deadline: Option<Instant>,
    in_flight: usize,
    shutting_down: bool,
}

struct RuntimeSupervisorActor {
    config: RuntimeSupervisorConfig,
    supervision: SupervisionRegistry,
    hook: SharedHook,
    state_cache: StateCache,
    active_pid: Arc<AtomicU32>,
    activity_tx: watch::Sender<HostActivity>,
    commands_rx: mpsc::UnboundedReceiver<Command>,
    ops: JoinSet<OperationCompletion>,
    state: ActorState,
    drain_timeout: Duration,
    sigterm_grace: Duration,
}

async fn wait_child(active: &mut Option<ActiveRuntime>) -> (u64, u32, Option<i32>) {
    match active {
        Some(runtime) => {
            let code = runtime.child.wait_code().await;
            (runtime.generation, runtime.pid, code)
        }
        None => std::future::pending().await,
    }
}

async fn next_state_update(
    stream: &mut Option<ServerResponseStream<WatchRuntimeStateResponse>>,
) -> Option<Result<Option<WatchRuntimeStateResponse>, RpcError>> {
    match stream {
        Some(stream) => Some(stream.recv().await),
        None => std::future::pending().await,
    }
}

fn env_millis(name: &str, default_ms: u64) -> Duration {
    let millis = std::env::var(name)
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|&value| value > 0)
        .unwrap_or(default_ms)
        .min(60_000);
    Duration::from_millis(millis)
}

impl RuntimeSupervisorActor {
    fn new(
        config: RuntimeSupervisorConfig,
        supervision: SupervisionRegistry,
        hook: SharedHook,
        state_cache: StateCache,
        active_pid: Arc<AtomicU32>,
        activity_tx: watch::Sender<HostActivity>,
        commands_rx: mpsc::UnboundedReceiver<Command>,
    ) -> Self {
        let snapshot = state_cache.lock_unpoisoned().clone();
        Self {
            config,
            supervision,
            hook,
            state_cache,
            active_pid,
            activity_tx,
            commands_rx,
            ops: JoinSet::new(),
            drain_timeout: env_millis(ENV_RUNTIME_DRAIN_MS, DEFAULT_RUNTIME_DRAIN_TIMEOUT_MS),
            sigterm_grace: env_millis(
                ENV_RUNTIME_SIGTERM_GRACE_MS,
                DEFAULT_RUNTIME_SIGTERM_GRACE_MS,
            ),
            state: ActorState {
                active: None,
                watch_stream: None,
                snapshot,
                consecutive_failures: 0,
                retry_not_before_ms: None,
                crashes_in_a_row: 0,
                idle_deadline: None,
                wake_deadline: None,
                in_flight: 0,
                shutting_down: false,
            },
        }
    }

    async fn run(mut self) {
        loop {
            self.publish_activity();
            let deadline = match (self.state.idle_deadline, self.state.wake_deadline) {
                (Some(idle), Some(wake)) => Some(idle.min(wake)),
                (Some(idle), None) => Some(idle),
                (None, Some(wake)) => Some(wake),
                (None, None) => None,
            };
            let timer = async move {
                match deadline {
                    Some(deadline) => {
                        tokio::time::sleep_until(deadline).await;
                    }
                    None => std::future::pending::<()>().await,
                }
            };
            let ops_nonempty = !self.ops.is_empty();
            let event = tokio::select! {
                biased;
                command = self.commands_rx.recv() => ActorEvent::Command(command),
                completed = self.ops.join_next(), if ops_nonempty => ActorEvent::OpDone(completed),
                update = next_state_update(&mut self.state.watch_stream) => ActorEvent::StateUpdate(update),
                (generation, pid, code) = wait_child(&mut self.state.active) => {
                    ActorEvent::ChildExit(generation, pid, code)
                }
                () = timer => ActorEvent::Timer,
            };

            let exit = match event {
                ActorEvent::Command(None) => {
                    self.shutdown_after_channel_drop().await;
                    true
                }
                ActorEvent::Command(Some(command)) => self.handle_command(command).await,
                ActorEvent::OpDone(completed) => {
                    self.handle_op_done(completed);
                    false
                }
                ActorEvent::StateUpdate(update) => {
                    self.handle_state_update(update);
                    false
                }
                ActorEvent::ChildExit(generation, pid, code) => {
                    self.handle_child_exit(generation, pid, code);
                    false
                }
                ActorEvent::Timer => {
                    self.handle_timer().await;
                    false
                }
            };
            if exit {
                break;
            }
        }
        self.ops.abort_all();
        while self.ops.join_next().await.is_some() {}
    }

    /// A turn runs in the Runtime process, so without a process there is no turn.
    fn publish_activity(&self) {
        let turn_running = self.state.active.is_some()
            && self
                .state
                .snapshot
                .as_ref()
                .is_some_and(|snapshot| snapshot.bot_turn_running);
        let activity = if turn_running {
            HostActivity::BotTurnRunning
        } else {
            HostActivity::Idle
        };
        self.activity_tx
            .send_if_modified(|current| std::mem::replace(current, activity) != activity);
    }

    async fn shutdown_after_channel_drop(&mut self) {
        self.state.shutting_down = true;
        self.state.idle_deadline = None;
        self.state.wake_deadline = None;
        self.state.watch_stream = None;
        if let Some(active) = self.state.active.take() {
            self.active_pid.store(0, Ordering::Release);
            self.stop_runtime_escalating(active, "Host daemon dropped")
                .await;
        }
    }

    async fn handle_command(&mut self, command: Command) -> bool {
        match command {
            Command::Wake {
                source,
                detail,
                reply,
            } => {
                let active = match self.ensure_active(source).await {
                    Ok(active) => active,
                    Err(unavailable) => {
                        let _ = reply.send(Err(unavailable));
                        return false;
                    }
                };
                self.begin_operation();
                let options = RpcCallOptions {
                    deadline_ms: 5_000,
                    ..Default::default()
                };
                self.ops.spawn(async move {
                    let result = active
                        .internal
                        .wake(
                            &WakeRequest {
                                source: source.into_proto() as i32,
                                detail,
                            },
                            options,
                        )
                        .await
                        .map_err(|err| RuntimeUnavailable::Unavailable {
                            message: format!("Runtime wake failed: {err}"),
                            retry_after_ms: None,
                        });
                    OperationCompletion::Wake { result, reply }
                });
                false
            }
            Command::DeliverWebhook {
                delivery_json,
                reply,
            } => {
                let active = match self.ensure_active(RuntimeWakeSource::Webhook).await {
                    Ok(active) => active,
                    Err(unavailable) => {
                        let _ = reply.send(Err(unavailable));
                        return false;
                    }
                };
                self.begin_operation();
                let options = RpcCallOptions {
                    deadline_ms: 15_000,
                    ..Default::default()
                };
                self.ops.spawn(async move {
                    let result = active
                        .internal
                        .webhook_deliver(&WebhookDeliverRequest { delivery_json }, options)
                        .await
                        .map_err(|err| RuntimeUnavailable::Unavailable {
                            message: format!("Runtime webhook delivery failed: {err}"),
                            retry_after_ms: None,
                        });
                    OperationCompletion::DeliverWebhook { result, reply }
                });
                false
            }
            Command::SyncRelayWebhooks { reply } => {
                let active = match self.ensure_active(RuntimeWakeSource::Webhook).await {
                    Ok(active) => active,
                    Err(unavailable) => {
                        let _ = reply.send(Err(unavailable));
                        return false;
                    }
                };
                self.begin_operation();
                let options = RpcCallOptions {
                    deadline_ms: 15_000,
                    ..Default::default()
                };
                self.ops.spawn(async move {
                    let result = active
                        .internal
                        .relay_sync(&RelaySyncRequest {}, options)
                        .await
                        .map_err(|err| RuntimeUnavailable::Unavailable {
                            message: format!("Runtime relay webhook sync failed: {err}"),
                            retry_after_ms: None,
                        });
                    OperationCompletion::SyncRelayWebhooks { result, reply }
                });
                false
            }
            Command::PrepareLivePreview {
                bot_id,
                attempt_id,
                wake,
                reply,
            } => {
                let active = match self.ensure_active(RuntimeWakeSource::Request).await {
                    Ok(active) => active,
                    Err(unavailable) => {
                        let _ = reply.send(Err(unavailable.into_trailer()));
                        return false;
                    }
                };
                self.begin_operation();
                let options = RpcCallOptions {
                    deadline_ms: 15_000,
                    ..Default::default()
                };
                self.ops.spawn(async move {
                    let result = active
                        .internal
                        .prepare_live_preview(
                            &PrepareLivePreviewRequest {
                                bot_id,
                                attempt_id,
                                wake,
                            },
                            options,
                        )
                        .await
                        .map_err(|err| match err {
                            RpcError::Status {
                                status,
                                domain_code,
                                message,
                                details,
                            } => Trailer {
                                status,
                                domain_code,
                                message,
                                details,
                            },
                            other => Trailer::error(
                                StatusCode::Unavailable,
                                codes::RUNTIME_UNAVAILABLE,
                                format!("Runtime prepare_live_preview failed: {other}"),
                            ),
                        });
                    OperationCompletion::PrepareLivePreview { result, reply }
                });
                false
            }
            Command::FlushSnapshots { reply } => {
                let active = self.state.active.as_ref().map(ActiveRuntime::handle);
                if let Some(active) = active {
                    let _ = active
                        .internal
                        .flush_snapshots(
                            &FlushSnapshotsRequest {},
                            RpcCallOptions {
                                deadline_ms: 5_000,
                                ..Default::default()
                            },
                        )
                        .await;
                }
                let _ = reply.send(());
                false
            }
            Command::Forward {
                incoming,
                header,
                call_token,
                reply,
            } => {
                let active = match self.ensure_active(RuntimeWakeSource::Request).await {
                    Ok(active) => active,
                    Err(unavailable) => {
                        send_trailer_and_close(&incoming, &unavailable.into_trailer()).await;
                        let _ = reply.send(());
                        return false;
                    }
                };
                let opts = incoming.options();
                let upstream = match active.session.open_stream(
                    &StreamOptions::new(opts.priority)
                        .with_compressible(opts.compressible)
                        .with_metadata(encode_open_header(&header)),
                ) {
                    Ok(stream) => stream,
                    Err(err) => {
                        let trailer = Trailer::error(
                            StatusCode::Unavailable,
                            codes::RUNTIME_UNAVAILABLE,
                            format!(
                                "Could not open upstream Runtime stream for {}: {err}",
                                header.method
                            ),
                        );
                        send_trailer_and_close(&incoming, &trailer).await;
                        let _ = reply.send(());
                        return false;
                    }
                };
                self.begin_operation();
                self.ops.spawn(async move {
                    forward_streams(incoming, upstream, call_token).await;
                    OperationCompletion::Forward { reply }
                });
                false
            }
            Command::ReconcileStartup => {
                self.reload_snapshot_from_disk();
                self.apply_wake_from_snapshot();
                if self.has_unfinished_work() && !self.state.shutting_down {
                    self.trigger_background_wake(RuntimeWakeSource::Schedule)
                        .await;
                }
                false
            }
            Command::Shutdown { reply } => {
                self.state.shutting_down = true;
                self.state.idle_deadline = None;
                self.state.wake_deadline = None;
                self.state.watch_stream = None;
                if let Some(active) = self.state.active.take() {
                    self.active_pid.store(0, Ordering::Release);
                    self.stop_runtime_escalating(active, "Host daemon shutting down")
                        .await;
                }
                let _ = reply.send(());
                true
            }
        }
    }

    fn begin_operation(&mut self) {
        self.state.in_flight = self.state.in_flight.saturating_add(1);
        self.state.idle_deadline = None;
    }

    fn finish_operation(&mut self) {
        self.state.in_flight = self.state.in_flight.saturating_sub(1);
        self.arm_idle_timer_if_needed();
    }

    fn arm_idle_timer_if_needed(&mut self) {
        if self.state.shutting_down || self.state.active.is_none() || self.state.in_flight > 0 {
            self.state.idle_deadline = None;
            return;
        }
        if self.state.idle_deadline.is_none() {
            self.state.idle_deadline = Some(Instant::now() + self.config.idle_timeout);
        }
    }

    fn apply_wake_target(&mut self, wake_at_ms: Option<i64>) {
        if self.state.shutting_down {
            self.state.wake_deadline = None;
            return;
        }
        match wake_at_ms {
            Some(target_ms) => {
                let now = SystemClock.now().0;
                let delay_ms = u64::try_from(target_ms.saturating_sub(now)).unwrap_or(0);
                self.state.wake_deadline = Some(Instant::now() + Duration::from_millis(delay_ms));
            }
            None => self.state.wake_deadline = None,
        }
    }

    /// Whether the last Runtime left work that must go on without anybody asking for it.
    fn has_unfinished_work(&self) -> bool {
        let snapshot = self.state.snapshot.as_ref();
        let demand = snapshot.and_then(|snapshot| snapshot.demand.as_ref());
        demand.is_some_and(|demand| demand.wake_now)
    }

    /// Wakes the Runtime once the backoff is over: at once after one crash, later after several in a
    /// row.
    fn wake_after_backoff(&mut self) {
        let pause_ms = startup_retry_delay_ms_with_bounds(
            self.state.crashes_in_a_row,
            self.config.retry_base_ms,
            self.config.retry_max_ms,
        );
        let paused = SystemClock.now().0.saturating_add_unsigned(pause_ms);
        let not_before = self.state.retry_not_before_ms.unwrap_or(paused);
        self.apply_wake_target(Some(paused.max(not_before)));
    }

    fn apply_wake_from_snapshot(&mut self) {
        let target = self
            .state
            .snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.demand.as_ref())
            .and_then(|demand| demand.next_wake_at_ms);
        self.apply_wake_target(target);
    }

    fn reload_snapshot_from_disk(&mut self) {
        if let Ok(Some(snapshot)) = read_runtime_state(&self.config.state_dir) {
            *self.state_cache.lock_unpoisoned() = Some(snapshot.clone());
            self.state.snapshot = Some(snapshot);
        }
    }

    fn handle_state_update(
        &mut self,
        update: Option<Result<Option<WatchRuntimeStateResponse>, RpcError>>,
    ) {
        match update {
            Some(Ok(Some(update))) => {
                let next = merge_runtime_state_update(self.state.snapshot.clone(), &update);
                *self.state_cache.lock_unpoisoned() = Some(next.clone());
                self.state.snapshot = Some(next);
                self.apply_wake_from_snapshot();
                notify_hook(&self.hook);
            }
            Some(Ok(None) | Err(_)) => {
                self.state.watch_stream = None;
            }
            None => {}
        }
    }

    fn handle_op_done(
        &mut self,
        completed: Option<Result<OperationCompletion, tokio::task::JoinError>>,
    ) {
        let Some(Ok(completion)) = completed else {
            self.finish_operation();
            return;
        };
        match completion {
            OperationCompletion::Wake { result, reply } => {
                if let Ok(response) = &result {
                    self.apply_wake_target(response.next_wake_at_ms);
                }
                let notified = result.is_ok();
                let _ = reply.send(result);
                if notified {
                    notify_hook(&self.hook);
                }
            }
            OperationCompletion::DeliverWebhook { result, reply } => {
                if let Ok(response) = &result {
                    self.apply_wake_target(response.next_wake_at_ms);
                }
                let notified = result.is_ok();
                let _ = reply.send(result);
                if notified {
                    notify_hook(&self.hook);
                }
            }
            OperationCompletion::SyncRelayWebhooks { result, reply } => {
                if let Ok(response) = &result {
                    self.apply_wake_target(response.next_wake_at_ms);
                }
                let notified = result.is_ok();
                let _ = reply.send(result);
                if notified {
                    notify_hook(&self.hook);
                }
            }
            OperationCompletion::PrepareLivePreview { result, reply } => {
                let _ = reply.send(result);
            }
            OperationCompletion::Forward { reply } => {
                let _ = reply.send(());
            }
            OperationCompletion::Background => {}
        }
        self.finish_operation();
    }

    fn handle_child_exit(&mut self, generation: u64, pid: u32, exit_code: Option<i32>) {
        let Some(runtime) = self.state.active.as_ref() else {
            return;
        };
        if runtime.generation != generation {
            return;
        }
        let Some(runtime) = self.state.active.take() else {
            return;
        };
        self.active_pid.store(0, Ordering::Release);
        self.state.watch_stream = None;
        self.state.idle_deadline = None;
        runtime.session.close("runtime process exited");
        let exit_class = classify_runtime_exit(runtime.expected_exit, exit_code);
        self.handle_runtime_exit(generation, pid, exit_class, exit_code);
        let steady = runtime.started_at.elapsed() >= RUNTIME_STEADY_AFTER;
        if steady || exit_class == RuntimeExitClass::CleanIdle {
            self.state.crashes_in_a_row = 0;
        }
        if exit_class != RuntimeExitClass::CleanIdle {
            self.state.crashes_in_a_row = self.state.crashes_in_a_row.saturating_add(1);
            if self.has_unfinished_work() {
                self.wake_after_backoff();
            }
        }
        notify_hook(&self.hook);
    }

    async fn handle_timer(&mut self) {
        let now = Instant::now();
        let wake_due = self
            .state
            .wake_deadline
            .is_some_and(|deadline| deadline <= now);
        if wake_due {
            self.state.wake_deadline = None;
            if !self.state.shutting_down {
                self.trigger_background_wake(RuntimeWakeSource::Schedule)
                    .await;
            }
            return;
        }
        let idle_due = self
            .state
            .idle_deadline
            .is_some_and(|deadline| deadline <= now);
        if idle_due {
            self.state.idle_deadline = None;
            self.try_idle_exit().await;
        }
    }

    async fn trigger_background_wake(&mut self, source: RuntimeWakeSource) {
        let Ok(active) = self.ensure_active(source).await else {
            // Nobody waits for an error here, so what was due must not be forgotten.
            self.wake_after_backoff();
            return;
        };
        self.begin_operation();
        let options = RpcCallOptions {
            deadline_ms: 5_000,
            ..Default::default()
        };
        self.ops.spawn(async move {
            let _ = active
                .internal
                .wake(
                    &WakeRequest {
                        source: source.into_proto() as i32,
                        detail: None,
                    },
                    options,
                )
                .await;
            OperationCompletion::Background
        });
    }

    async fn try_idle_exit(&mut self) {
        if self.state.active.is_none() || self.state.in_flight > 0 || self.state.shutting_down {
            return;
        }
        let Some(active) = self.state.active.as_ref().map(ActiveRuntime::handle) else {
            return;
        };
        let check = active
            .internal
            .idle_check(
                &IdleCheckRequest {},
                RpcCallOptions {
                    deadline_ms: u64::try_from(RUNTIME_IDLE_CHECK_TIMEOUT.as_millis())
                        .unwrap_or(u64::MAX),
                    ..Default::default()
                },
            )
            .await
            .ok();
        if let Some(ref info) = check {
            self.apply_wake_target(info.next_wake_at_ms);
            if !info.idle || self.state.in_flight > 0 {
                self.arm_idle_timer_if_needed();
                return;
            }
        }
        let Some(runtime) = self.state.active.take() else {
            return;
        };
        let pid = runtime.pid;
        self.active_pid.store(0, Ordering::Release);
        self.state.watch_stream = None;
        self.state.idle_deadline = None;
        self.stop_runtime_escalating(runtime, "idle exit").await;
        emit_runtime_lifecycle_notice(&format!("Runtime worker idle; stopped (pid {pid})."));
        tracing::info!(pid, "Runtime worker idle; stopped (pid {pid}).");
    }

    async fn stop_runtime_escalating(&mut self, runtime: ActiveRuntime, reason: &str) {
        let ActiveRuntime {
            pid,
            mut child,
            session,
            internal,
            ..
        } = runtime;
        let drain_timeout = self.drain_timeout;
        let grace = self.sigterm_grace;
        let drain_deadline = Instant::now() + drain_timeout;

        let drain_future = internal.drain(
            &DrainRequest {},
            RpcCallOptions {
                deadline_ms: u64::try_from(drain_timeout.as_millis()).unwrap_or(u64::MAX),
                ..Default::default()
            },
        );
        tokio::pin!(drain_future);
        let mut child_reaped = false;
        tokio::select! {
            biased;
            _ = &mut drain_future => {}
            outcome = tokio::time::timeout_at(drain_deadline, child.wait_code()) => {
                child_reaped = matches!(outcome, Ok(Some(_)));
            }
        }
        if !child_reaped {
            let remaining = drain_deadline.saturating_duration_since(Instant::now());
            if !remaining.is_zero()
                && let Ok(Some(_)) = tokio::time::timeout(remaining, child.wait_code()).await
            {
                child_reaped = true;
            }
        }
        if !child_reaped {
            tracing::warn!(pid, reason, "Runtime ignored Drain; sending SIGTERM");
            child.signal(pid, Signal::Terminate);
            let grace_deadline = Instant::now() + grace;
            if let Ok(Some(_)) = tokio::time::timeout_at(grace_deadline, child.wait_code()).await {
                child_reaped = true;
            }
        }
        if !child_reaped {
            tracing::warn!(pid, reason, "Runtime ignored SIGTERM; sending SIGKILL");
            child.signal(pid, Signal::Kill);
            if tokio::time::timeout(Duration::from_secs(5), child.wait_code())
                .await
                .is_err()
            {
                child.start_kill();
                let _ = child.wait_code().await;
            }
        }
        session.close(reason);
    }

    async fn ensure_active(
        &mut self,
        _source: RuntimeWakeSource,
    ) -> Result<ActiveHandle, RuntimeUnavailable> {
        if self.state.shutting_down {
            return Err(RuntimeUnavailable::Unavailable {
                message: "Host daemon is shutting down.".to_owned(),
                retry_after_ms: None,
            });
        }
        if let Some(runtime) = &mut self.state.active {
            if !runtime.child.has_exited() {
                return Ok(runtime.handle());
            }
            // A request can arrive before the event loop hears of the exit. It goes to the next Runtime.
            let (generation, pid) = (runtime.generation, runtime.pid);
            let exit_code = runtime.child.wait_code().await;
            self.handle_child_exit(generation, pid, exit_code);
        }
        let now = SystemClock.now().0;
        if let Some(not_before) = self.state.retry_not_before_ms
            && now < not_before
        {
            let remaining = not_before.abs_diff(now);
            return Err(RuntimeUnavailable::Unavailable {
                message: format!(
                    "Runtime is backing off after {} consecutive failure(s). Retry in {} ms.",
                    self.state.consecutive_failures, remaining
                ),
                retry_after_ms: Some(remaining),
            });
        }
        self.spawn_runtime_locked().await
    }

    #[cfg(unix)]
    async fn spawn_runtime_locked(&mut self) -> Result<ActiveHandle, RuntimeUnavailable> {
        // The Runtime writes the Environment ID into its rows. While the store that holds the ID
        // has migration drift, a stand-in ID would split those rows, so the Runtime stays down.
        let snapshot = match read_environment_snapshot(&self.config.state_dir) {
            Err(EnvironmentStoreError::Store(StoreError::MigrationDrift(drift))) => {
                return Err(RuntimeUnavailable::Refused((*drift).into()));
            }
            outcome => outcome.ok().flatten(),
        };
        let exe = match &self.config.executable {
            Some(path) => path.clone(),
            None => std::env::current_exe().map_err(|err| {
                self.record_failure(format!("Could not locate sigo executable: {err}"), false)
            })?,
        };

        let (parent_std, child_std) = std::os::unix::net::UnixStream::pair().map_err(|err| {
            self.record_failure(format!("Could not create Runtime socketpair: {err}"), false)
        })?;
        parent_std.set_nonblocking(true).map_err(|err| {
            self.record_failure(format!("Could not configure Runtime socket: {err}"), false)
        })?;
        let inherited_fd = InheritableFd::duplicate(&child_std).map_err(|err| {
            self.record_failure(
                format!("Could not prepare Runtime channel fd: {err}"),
                false,
            )
        })?;
        drop(child_std);

        let environment_id = snapshot
            .map(|snapshot| snapshot.environment_id)
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| self.config.fallback_environment_id.clone());

        let mut cmd = TokioCommand::new(&exe);
        cmd.arg("--internal-runtime")
            .arg("--state-dir")
            .arg(&self.config.state_dir)
            .arg("--environment-id")
            .arg(&environment_id)
            .arg("--fd")
            .arg(inherited_fd.number().to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit());

        let spawn_res = cmd.spawn();
        drop(inherited_fd);

        let child = spawn_res.map_err(|err| {
            self.record_failure(
                format!("Failed to spawn Runtime process '{}': {err}", exe.display()),
                false,
            )
        })?;

        let pid = child.id().unwrap_or(0);
        let mut child = RuntimeChild::Real(child);
        let parent_tokio = UnixStream::from_std(parent_std).map_err(|err| {
            child.start_kill();
            self.record_failure(format!("Could not attach Runtime socket: {err}"), false)
        })?;
        let session = MuxSession::open_local_unix(
            parent_tokio,
            SessionRole::Initiator,
            SessionOptions::default(),
        )
        .map_err(|err| {
            child.start_kill();
            self.record_failure(format!("Could not start Runtime mux: {err}"), false)
        })?;
        let internal = RuntimeInternalServiceClient::new(RpcClient::new(session.clone()));

        let boot_res = tokio::time::timeout(
            RUNTIME_BOOT_TIMEOUT,
            internal.wake(
                &WakeRequest {
                    source: WakeSource::Request as i32,
                    detail: Some("boot".to_owned()),
                },
                RpcCallOptions {
                    deadline_ms: u64::try_from(RUNTIME_BOOT_TIMEOUT.as_millis())
                        .unwrap_or(u64::MAX),
                    ..Default::default()
                },
            ),
        )
        .await;
        let boot_ok = matches!(boot_res, Ok(Ok(resp)) if resp.accepted);
        if !boot_ok {
            session.close("runtime boot failed");
            if pid > 0 {
                child.signal(pid, Signal::Kill);
            }
            let status = tokio::time::timeout(Duration::from_secs(2), child.wait_code())
                .await
                .ok()
                .flatten();
            let fatal = status == Some(2);
            return Err(self.record_failure(
                format!("Runtime process (pid {pid}) failed to become ready (exit: {status:?})."),
                fatal,
            ));
        }

        let watch_stream = internal
            .watch_runtime_state(
                &WatchRuntimeStateRequest {},
                RpcCallOptions {
                    deadline_ms: 0,
                    ..Default::default()
                },
            )
            .await
            .ok();

        let generation = self
            .state
            .active
            .as_ref()
            .map_or(1, |runtime| runtime.generation.saturating_add(1));
        self.active_pid.store(pid, Ordering::Release);
        let runtime = ActiveRuntime {
            generation,
            pid,
            child,
            session,
            internal,
            expected_exit: false,
            started_at: Instant::now(),
        };
        let handle = runtime.handle();
        // The previous process took its turn with it. This one reports its own state first.
        if let Some(snapshot) = &mut self.state.snapshot {
            snapshot.bot_turn_running = false;
        }
        self.state.active = Some(runtime);
        self.state.watch_stream = watch_stream;
        self.state.consecutive_failures = 0;
        self.state.retry_not_before_ms = None;
        self.supervision.recover(RUNTIME_MODULE_NAME);
        emit_runtime_lifecycle_notice(&format!("Runtime process active (pid {pid})."));
        tracing::info!(pid, "Runtime process active (pid {pid}).");
        Ok(handle)
    }

    #[cfg(not(unix))]
    async fn spawn_runtime_locked(&mut self) -> Result<ActiveHandle, RuntimeUnavailable> {
        Err(self.record_failure("On-demand Runtime requires Unix socketpairs.", true))
    }

    fn handle_runtime_exit(
        &mut self,
        generation: u64,
        pid: u32,
        exit_class: RuntimeExitClass,
        exit_code: Option<i32>,
    ) {
        let _ = generation;
        if self.state.shutting_down {
            return;
        }
        match exit_class {
            RuntimeExitClass::CleanIdle => {
                self.state.consecutive_failures = 0;
                self.state.retry_not_before_ms = None;
                self.supervision.recover(RUNTIME_MODULE_NAME);
            }
            RuntimeExitClass::FatalConfig => {
                self.state.consecutive_failures = self.state.consecutive_failures.saturating_add(1);
                let delay_ms = self.config.retry_max_ms;
                self.state.retry_not_before_ms =
                    Some(SystemClock.now().0.saturating_add_unsigned(delay_ms));
                self.supervision.degrade(
                    RUNTIME_MODULE_NAME,
                    DegradedCapabilityCode::RuntimeUnavailable,
                    format!(
                        "Runtime process (pid {pid}) exited with configuration error (code 2)."
                    ),
                    "sigo daemon logs",
                );
            }
            RuntimeExitClass::Crash => {
                self.state.consecutive_failures = self.state.consecutive_failures.saturating_add(1);
                let failures = self.state.consecutive_failures;
                let delay_ms = startup_retry_delay_ms_with_bounds(
                    failures,
                    self.config.retry_base_ms,
                    self.config.retry_max_ms,
                );
                self.state.retry_not_before_ms =
                    (delay_ms > 0).then(|| SystemClock.now().0.saturating_add_unsigned(delay_ms));
                self.supervision.degrade(
                    RUNTIME_MODULE_NAME,
                    DegradedCapabilityCode::RuntimeUnavailable,
                    format!(
                        "Runtime process (pid {pid}) exited unexpectedly (code: {exit_code:?}, consecutive failures: {failures})."
                    ),
                    "sigo doctor",
                );
                emit_runtime_lifecycle_notice(&format!("Runtime worker exited (pid {pid})."));
                tracing::warn!(
                    pid,
                    exit_code = ?exit_code,
                    consecutive_failures = failures,
                    retry_delay_ms = delay_ms,
                    "Runtime process crashed; resident daemon unaffected"
                );
            }
        }
    }

    fn record_failure(&mut self, message: String, fatal: bool) -> RuntimeUnavailable {
        self.state.consecutive_failures = self.state.consecutive_failures.saturating_add(1);
        let failures = self.state.consecutive_failures;
        let delay_ms = if fatal {
            self.config.retry_max_ms
        } else {
            startup_retry_delay_ms_with_bounds(
                failures,
                self.config.retry_base_ms,
                self.config.retry_max_ms,
            )
        };
        if delay_ms > 0 {
            self.state.retry_not_before_ms =
                Some(SystemClock.now().0.saturating_add_unsigned(delay_ms));
        }
        self.supervision.degrade(
            RUNTIME_MODULE_NAME,
            DegradedCapabilityCode::RuntimeUnavailable,
            message.clone(),
            "sigo daemon logs",
        );
        RuntimeUnavailable::Unavailable {
            message,
            retry_after_ms: (delay_ms > 0).then_some(delay_ms),
        }
    }
}

async fn forward_streams(incoming: MuxStream, upstream: MuxStream, call_token: CancellationToken) {
    let incoming = Arc::new(incoming);
    let upstream = Arc::new(upstream);
    let mut forwarders = JoinSet::new();

    let c2r_in = Arc::clone(&incoming);
    let c2r_up = Arc::clone(&upstream);
    let c2r_cancel = call_token.clone();
    forwarders.spawn(async move {
        loop {
            tokio::select! {
                biased;
                () = c2r_cancel.cancelled() => {
                    c2r_up.reset();
                    break;
                }
                received = c2r_in.recv() => match received {
                    Ok(Some(frame)) => {
                        if c2r_up.send(frame).await.is_err() {
                            break;
                        }
                    }
                    Ok(None) => {
                        c2r_up.close();
                        break;
                    }
                    Err(_) => {
                        c2r_up.reset();
                        break;
                    }
                }
            }
        }
        false
    });

    let r2c_in = Arc::clone(&incoming);
    let r2c_up = Arc::clone(&upstream);
    let r2c_cancel = call_token.clone();
    forwarders.spawn(async move {
        let mut saw_trailer = false;
        loop {
            let received = tokio::select! {
                biased;
                () = r2c_cancel.cancelled() => {
                    r2c_up.reset();
                    r2c_in.reset();
                    return true;
                }
                () = r2c_in.cancelled() => {
                    r2c_up.reset();
                    return true;
                }
                received = r2c_up.recv() => received,
            };
            match received {
                Ok(Some(frame)) => {
                    if frame.first() == Some(&FRAME_TRAILER) {
                        saw_trailer = true;
                    }
                    if r2c_in.send(frame).await.is_err() {
                        r2c_up.reset();
                        return true;
                    }
                }
                Ok(None) => {
                    if saw_trailer {
                        r2c_in.close();
                    } else {
                        send_trailer_and_close(
                            &r2c_in,
                            &Trailer::error(
                                StatusCode::Unavailable,
                                codes::RUNTIME_UNAVAILABLE,
                                "Runtime process exited before completing the request.",
                            ),
                        )
                        .await;
                    }
                    return true;
                }
                Err(_) => {
                    if saw_trailer {
                        r2c_in.close();
                    } else {
                        send_trailer_and_close(
                            &r2c_in,
                            &Trailer::error(
                                StatusCode::Unavailable,
                                codes::RUNTIME_UNAVAILABLE,
                                "Runtime process disconnected mid-request.",
                            ),
                        )
                        .await;
                    }
                    return true;
                }
            }
        }
    });

    while let Some(res) = forwarders.join_next().await {
        if matches!(res, Ok(true)) {
            call_token.cancel();
            forwarders.abort_all();
            while forwarders.join_next().await.is_some() {}
            break;
        }
    }
}

async fn send_trailer_and_close(stream: &MuxStream, trailer: &Trailer) {
    if stream.is_cancelled() {
        return;
    }
    let _ = stream.send(encode_trailer_frame(trailer)).await;
    stream.close_and_flush().await;
}

/// Emits human-readable Runtime lifecycle notices to stdout when running foreground
/// `sigo daemon run` without `--json`.
fn emit_runtime_lifecycle_notice(line: &str) {
    let mut is_daemon_run = false;
    let mut is_json = false;
    for arg in std::env::args_os() {
        if arg == "run" || arg == "start" {
            is_daemon_run = true;
        } else if arg == "--json" {
            is_json = true;
        }
    }
    if is_daemon_run && !is_json {
        #[cfg(unix)]
        {
            if let Ok(stdout) = std::io::stdout().as_fd().try_clone_to_owned() {
                let _ = std::fs::File::from(stdout).write_all(format!("{line}\n").as_bytes());
            }
        }
    }
}

struct SupervisorShared {
    state_dir: PathBuf,
    live_preview: LivePreviewBroker,
    hook: SharedHook,
    active_pid: Arc<AtomicU32>,
    activity_rx: watch::Receiver<HostActivity>,
    state_cache: StateCache,
    commands_tx: mpsc::UnboundedSender<Command>,
    pending_actor: Mutex<Option<RuntimeSupervisorActor>>,
    tracker: TaskTracker,
    started: AtomicBool,
}

/// On-demand Runtime process supervisor shared by the Host daemon RPC and Relay servers.
#[derive(Clone)]
pub(crate) struct RuntimeSupervisor {
    inner: Arc<SupervisorShared>,
}

impl RuntimeSupervisor {
    #[cfg(test)]
    pub(crate) fn new(config: RuntimeSupervisorConfig, supervision: SupervisionRegistry) -> Self {
        Self::build(config, supervision, None)
    }

    /// Builds a supervisor whose Live Preview broker validates device trust against `access`.
    pub(crate) fn with_live_preview_access(
        config: RuntimeSupervisorConfig,
        supervision: SupervisionRegistry,
        access: sigo_access::AccessManager,
    ) -> Self {
        Self::build(config, supervision, Some(access))
    }

    fn build(
        config: RuntimeSupervisorConfig,
        supervision: SupervisionRegistry,
        live_preview_access: Option<sigo_access::AccessManager>,
    ) -> Self {
        let state_dir = config.state_dir.clone();
        let initial_snapshot = read_runtime_state(&state_dir).ok().flatten();
        let state_cache: StateCache = Arc::new(Mutex::new(initial_snapshot));
        let active_pid = Arc::new(AtomicU32::new(0));
        let hook: SharedHook = Arc::new(Mutex::new(None));
        let (commands_tx, commands_rx) = mpsc::unbounded_channel();
        let (activity_tx, activity_rx) = watch::channel(HostActivity::Idle);
        let actor = RuntimeSupervisorActor::new(
            config,
            supervision,
            Arc::clone(&hook),
            Arc::clone(&state_cache),
            Arc::clone(&active_pid),
            activity_tx,
            commands_rx,
        );
        let inner = Arc::new(SupervisorShared {
            state_dir,
            live_preview: match live_preview_access {
                Some(access) => LivePreviewBroker::with_access(access),
                None => LivePreviewBroker::new(),
            },
            hook,
            active_pid,
            activity_rx,
            state_cache,
            commands_tx,
            pending_actor: Mutex::new(Some(actor)),
            tracker: TaskTracker::new(),
            started: AtomicBool::new(false),
        });
        let supervisor = Self { inner };
        supervisor.ensure_actor_started();
        supervisor
    }

    fn ensure_actor_started(&self) {
        if self.inner.started.load(Ordering::Acquire) {
            return;
        }
        if tokio::runtime::Handle::try_current().is_err() {
            return;
        }
        let actor = self.inner.pending_actor.lock_unpoisoned().take();
        if let Some(actor) = actor {
            self.inner.tracker.spawn(actor.run());
            self.inner.started.store(true, Ordering::Release);
        }
    }

    /// Returns the Host daemon's lazily-started Live Preview broker.
    pub(crate) fn live_preview(&self) -> &LivePreviewBroker {
        &self.inner.live_preview
    }

    /// Latest Runtime state snapshot from the WatchRuntimeState push cache or the on-disk file.
    pub(crate) fn runtime_state(&self) -> Option<RuntimeStateSnapshot> {
        if let Some(snapshot) = self.inner.state_cache.lock_unpoisoned().clone() {
            return Some(snapshot);
        }
        read_runtime_state(&self.inner.state_dir).ok().flatten()
    }

    /// Registers a zero-poll callback invoked whenever Bot DecisionCards, Tasks, or Routines
    /// change in `sigo-runtime`.
    pub(crate) fn set_on_bots_changed(&self, hook: BotsChangedHook) {
        *self.inner.hook.lock_unpoisoned() = Some(hook);
    }

    /// Flushes E2E-encrypted Bot snapshots if `sigo-runtime` is ALREADY running.
    pub(crate) async fn flush_snapshots_if_active(&self) {
        if self.active_pid().is_none() {
            return;
        }
        let (reply_tx, reply_rx) = oneshot::channel();
        if self
            .inner
            .commands_tx
            .send(Command::FlushSnapshots { reply: reply_tx })
            .is_err()
        {
            return;
        }
        let _ = reply_rx.await;
    }

    /// Reconciles durable Runtime demand at daemon startup without spawning Runtime when unused.
    pub(crate) fn reconcile_startup_demand(&self) {
        self.ensure_actor_started();
        let _ = self.inner.commands_tx.send(Command::ReconcileStartup);
    }

    /// Returns the PID of the currently running Runtime child process, or `None` when idle.
    pub(crate) fn active_pid(&self) -> Option<u32> {
        let pid = self.inner.active_pid.load(Ordering::Acquire);
        (pid != 0).then_some(pid)
    }

    /// Whether a planned stop of the Host daemon would interrupt a Bot turn (ADR-0101).
    pub(crate) fn activity(&self) -> watch::Receiver<HostActivity> {
        self.inner.activity_rx.clone()
    }

    /// Returns the earliest scheduled future wake timestamp (epoch ms) without spawning Runtime.
    pub(crate) fn next_wake_at(&self) -> Option<i64> {
        self.runtime_state()
            .and_then(|snapshot| snapshot.demand)
            .and_then(|demand| demand.next_wake_at_ms)
    }

    async fn send_command<T>(
        &self,
        build: impl FnOnce(oneshot::Sender<T>) -> Command,
    ) -> Option<T> {
        self.ensure_actor_started();
        let (reply_tx, reply_rx) = oneshot::channel();
        self.inner.commands_tx.send(build(reply_tx)).ok()?;
        reply_rx.await.ok()
    }

    fn stopped_error() -> RuntimeUnavailable {
        RuntimeUnavailable::Unavailable {
            message: "Runtime supervisor is stopped.".to_owned(),
            retry_after_ms: None,
        }
    }

    /// Wakes the Runtime for `source`. The snapshot key rotation uses it directly; other wakes go
    /// through the typed operations below.
    pub(crate) async fn wake(
        &self,
        source: RuntimeWakeSource,
        detail: Option<String>,
    ) -> Result<WakeResponse, RuntimeUnavailable> {
        self.send_command(|reply| Command::Wake {
            source,
            detail,
            reply,
        })
        .await
        .unwrap_or_else(|| Err(Self::stopped_error()))
    }

    /// Wakes Runtime (if stopped) and delivers a Relay `webhook:deliver` JSON payload.
    pub(crate) async fn deliver_relay_webhook(
        &self,
        delivery_json: &str,
    ) -> Result<WebhookDeliverResponse, RuntimeUnavailable> {
        let delivery_json = delivery_json.to_owned();
        self.send_command(|reply| Command::DeliverWebhook {
            delivery_json,
            reply,
        })
        .await
        .unwrap_or_else(|| Err(Self::stopped_error()))
    }

    /// Wakes Runtime (if stopped) on Relay reconnect to register unsynced webhook routes.
    pub(crate) async fn sync_relay_webhooks(
        &self,
    ) -> Result<RelaySyncResponse, RuntimeUnavailable> {
        self.send_command(|reply| Command::SyncRelayWebhooks { reply })
            .await
            .unwrap_or_else(|| Err(Self::stopped_error()))
    }

    /// Wakes Runtime (if stopped) to look up the preview of a result before a Live Preview grant.
    pub(crate) async fn prepare_live_preview(
        &self,
        bot_id: &str,
        attempt_id: &str,
        wake: bool,
    ) -> Result<PrepareLivePreviewResponse, Trailer> {
        let bot_id = bot_id.to_owned();
        let attempt_id = attempt_id.to_owned();
        self.send_command(|reply| Command::PrepareLivePreview {
            bot_id,
            attempt_id,
            wake,
            reply,
        })
        .await
        .unwrap_or_else(|| Err(Self::stopped_error().into_trailer()))
    }

    /// Variant of [`Self::forward_rpc_stream`] bound to a per-call [`CancellationToken`].
    pub(crate) async fn forward_rpc_stream_with_token(
        &self,
        incoming: MuxStream,
        mut header: OpenHeader,
        caller_kind: &'static str,
        call_token: CancellationToken,
    ) {
        if header.trace_id.is_empty() {
            header.trace_id = new_trace_id();
        }
        let method = header.method.clone();
        let trace_id = header.trace_id.clone();
        let stream_id = incoming.id();
        let call = async {
            let (reply_tx, reply_rx) = oneshot::channel();
            self.ensure_actor_started();
            if self
                .inner
                .commands_tx
                .send(Command::Forward {
                    incoming,
                    header,
                    call_token,
                    reply: reply_tx,
                })
                .is_err()
            {
                tracing::debug!(status = ?StatusCode::Unavailable, "RPC finished");
                return;
            }
            let _ = reply_rx.await;
            tracing::debug!(status = ?StatusCode::Ok, "RPC finished");
        };
        in_rpc_span(&method, stream_id, &trace_id, caller_kind, call).await;
    }

    /// Gracefully drains and stops the active Runtime process (if any) and cancels timers.
    pub(crate) async fn shutdown(&self) {
        self.inner.live_preview.close().await;
        self.ensure_actor_started();
        let (reply_tx, reply_rx) = oneshot::channel();
        if let Ok(()) = self
            .inner
            .commands_tx
            .send(Command::Shutdown { reply: reply_tx })
        {
            let _ = reply_rx.await;
            self.inner.tracker.close();
            let _ = tokio::time::timeout(Duration::from_secs(15), self.inner.tracker.wait()).await;
        } else {
            self.inner.tracker.close();
            let () = self.inner.tracker.wait().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use sigo_store::ensure_private_dir;
    use uuid::Uuid;

    use super::*;

    fn temp_state_dir(prefix: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
        ensure_private_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn exit_classification_matches_adr_0068() {
        assert_eq!(
            classify_runtime_exit(true, Some(0)),
            RuntimeExitClass::CleanIdle
        );
        assert_eq!(
            classify_runtime_exit(false, Some(0)),
            RuntimeExitClass::Crash
        );
        assert_eq!(
            classify_runtime_exit(false, Some(2)),
            RuntimeExitClass::FatalConfig
        );
        assert_eq!(classify_runtime_exit(false, None), RuntimeExitClass::Crash);
        assert_eq!(
            classify_runtime_exit(false, Some(1)),
            RuntimeExitClass::Crash
        );
    }

    #[test]
    fn empty_state_dir_has_zero_runtime_demand_and_creates_no_files() {
        let dir = temp_state_dir("sigo-rt-demand");
        let demand = inspect_runtime_demand(&dir, SystemClock.now().0);
        assert!(!demand.wake_now);
        assert_eq!(demand.next_wake_at_ms, None);
        assert!(!dir.join("bots.sqlite").exists());
        assert!(!dir.join("runtime-state.pb").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn snapshot_demand_and_webhook_flag_are_read_without_sqlite() {
        let dir = temp_state_dir("sigo-rt-snapshot-demand");
        let snapshot = RuntimeStateSnapshot {
            revision: 1,
            has_configured_work: true,
            has_webhook_endpoints: true,
            demand: Some(sigo_protocol::runtime::v1::RuntimeDemand {
                wake_now: true,
                next_wake_at_ms: Some(12345),
            }),
            ..Default::default()
        };
        sigo_protocol::runtime_state::write_runtime_state(&dir, &snapshot, None).unwrap();
        let demand = inspect_runtime_demand(&dir, 0);
        assert!(demand.wake_now);
        assert_eq!(demand.next_wake_at_ms, Some(12345));
        assert!(has_webhook_endpoints(&dir));
        assert!(!dir.join("bots.sqlite").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn broken_runtime_executable_reports_degraded_and_backs_off() {
        let dir = temp_state_dir("sigo-rt-unavail");
        let supervision = SupervisionRegistry::new();
        let sup = RuntimeSupervisor::new(
            RuntimeSupervisorConfig {
                state_dir: dir.clone(),
                fallback_environment_id: "env-test".to_owned(),
                executable: Some(dir.join("missing-sigo-runtime-bin")),
                idle_timeout: Duration::from_secs(60),
                retry_base_ms: 500,
                retry_max_ms: 5_000,
            },
            supervision.clone(),
        );

        let err1 = sup
            .wake(RuntimeWakeSource::Request, None)
            .await
            .unwrap_err();
        assert_eq!(retry_after_ms(&err1), None);
        let degraded = supervision.snapshot();
        assert_eq!(degraded.len(), 1);
        assert_eq!(degraded[0].module, "runtime_host");
        assert_eq!(
            degraded[0].code,
            DegradedCapabilityCode::RuntimeUnavailable as i32
        );

        let err2 = sup
            .wake(RuntimeWakeSource::Request, None)
            .await
            .unwrap_err();
        assert_eq!(retry_after_ms(&err2), Some(500));

        let err3 = sup
            .wake(RuntimeWakeSource::Request, None)
            .await
            .unwrap_err();
        assert!(retry_after_ms(&err3).is_some());

        sup.shutdown().await;
        let _ = fs::remove_dir_all(&dir);
    }

    fn retry_after_ms(error: &RuntimeUnavailable) -> Option<u64> {
        match error {
            RuntimeUnavailable::Unavailable { retry_after_ms, .. } => *retry_after_ms,
            RuntimeUnavailable::Refused(refusal) => panic!("refused: {refusal}"),
        }
    }

    fn test_actor(dir: &Path) -> RuntimeSupervisorActor {
        let (_tx, rx) = mpsc::unbounded_channel();
        let mut actor = RuntimeSupervisorActor::new(
            RuntimeSupervisorConfig {
                state_dir: dir.to_path_buf(),
                fallback_environment_id: "env-test".to_owned(),
                executable: None,
                idle_timeout: Duration::from_secs(60),
                retry_base_ms: 100,
                retry_max_ms: 1_000,
            },
            SupervisionRegistry::new(),
            Arc::new(Mutex::new(None)),
            Arc::new(Mutex::new(None)),
            Arc::new(AtomicU32::new(0)),
            watch::Sender::new(HostActivity::Idle),
            rx,
        );
        actor.drain_timeout = Duration::from_millis(120);
        actor.sigterm_grace = Duration::from_millis(120);
        actor
    }

    fn fake_active_runtime(child: RuntimeChild, pid: u32) -> ActiveRuntime {
        let (parent, peer) = std::os::unix::net::UnixStream::pair().unwrap();
        parent.set_nonblocking(true).unwrap();
        let tokio_parent = UnixStream::from_std(parent).unwrap();
        let session = MuxSession::open_local_unix(
            tokio_parent,
            SessionRole::Initiator,
            SessionOptions::default(),
        )
        .unwrap();
        drop(peer);
        let internal = RuntimeInternalServiceClient::new(RpcClient::new(session.clone()));
        ActiveRuntime {
            generation: 1,
            pid,
            child,
            session,
            internal,
            expected_exit: false,
            started_at: Instant::now(),
        }
    }

    #[tokio::test(start_paused = true)]
    async fn sim_runtime_shutdown_drain_terminate_kill_escalation_and_reap() {
        let dir = temp_state_dir("sigo-rt-sim-escalate");

        // Drain-ignoring + SIGTERM-ignoring child: SIGTERM at drain deadline, SIGKILL after grace.
        let mut actor = test_actor(&dir);
        let fake = FakeChild::new(Some(Duration::from_secs(30)), false);
        let signals_ref = Arc::clone(&fake.signals);
        let started = Instant::now();
        actor
            .stop_runtime_escalating(fake_active_runtime(RuntimeChild::Fake(fake), 4242), "test")
            .await;
        let elapsed = started.elapsed();
        assert_eq!(elapsed, Duration::from_millis(240));
        let recorded = signals_ref.lock_unpoisoned().clone();
        assert_eq!(recorded, vec![Signal::Terminate, Signal::Kill]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_request_that_arrives_before_the_exit_is_handled_starts_another_runtime() {
        let dir = temp_state_dir("sigo-rt-exit-race");
        let mut actor = test_actor(&dir);
        actor.config.executable = Some(dir.join("next-runtime"));
        let mut fake = FakeChild::new(None, true);
        fake.signal(Signal::Kill);
        actor.state.active = Some(fake_active_runtime(RuntimeChild::Fake(fake), 4245));

        let started = actor.ensure_active(RuntimeWakeSource::Request).await;

        let message = started
            .err()
            .expect("the exited Runtime is not used")
            .to_string();
        assert!(message.contains("next-runtime"), "{message}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test(start_paused = true)]
    async fn sim_runtime_exits_during_drain_and_is_reaped_before_deadline() {
        let dir = temp_state_dir("sigo-rt-sim-drain");
        let mut actor = test_actor(&dir);
        let fake = FakeChild::new(Some(Duration::from_millis(40)), true);
        let signals = Arc::clone(&fake.signals);
        let started = Instant::now();
        actor
            .stop_runtime_escalating(fake_active_runtime(RuntimeChild::Fake(fake), 4243), "test")
            .await;
        assert_eq!(started.elapsed(), Duration::from_millis(40));
        assert!(signals.lock_unpoisoned().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test(start_paused = true)]
    async fn sim_runtime_sigterm_is_enough_when_child_handles_it() {
        let dir = temp_state_dir("sigo-rt-sim-term");
        let mut actor = test_actor(&dir);
        let fake = FakeChild::new(Some(Duration::from_secs(30)), true);
        let signals = Arc::clone(&fake.signals);
        let started = Instant::now();
        actor
            .stop_runtime_escalating(fake_active_runtime(RuntimeChild::Fake(fake), 4244), "test")
            .await;
        assert_eq!(started.elapsed(), Duration::from_millis(120));
        assert_eq!(*signals.lock_unpoisoned(), vec![Signal::Terminate]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test(start_paused = true)]
    async fn sim_a_bot_turn_counts_only_while_the_runtime_that_reported_it_runs() {
        let dir = temp_state_dir("sigo-rt-sim-activity");
        let mut actor = test_actor(&dir);
        let activity = actor.activity_tx.subscribe();
        let report = |running| {
            Some(Ok(Some(WatchRuntimeStateResponse {
                revision: 1,
                bot_turn_running: Some(running),
                ..Default::default()
            })))
        };

        // Without a Runtime process there is no turn, whatever the last report said.
        actor.handle_state_update(report(true));
        actor.publish_activity();
        assert_eq!(*activity.borrow(), HostActivity::Idle);

        let fake = FakeChild::new(None, true);
        actor.state.active = Some(fake_active_runtime(RuntimeChild::Fake(fake), 4245));
        actor.publish_activity();
        assert_eq!(*activity.borrow(), HostActivity::BotTurnRunning);
        actor.handle_state_update(report(false));
        actor.publish_activity();
        assert_eq!(*activity.borrow(), HostActivity::Idle);

        actor.handle_state_update(report(true));
        actor.publish_activity();
        actor.handle_child_exit(1, 4245, Some(1));
        actor.publish_activity();
        assert_eq!(*activity.borrow(), HostActivity::Idle);
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test(start_paused = true)]
    async fn sim_unfinished_work_wakes_the_runtime_again_after_a_crash() {
        let dir = temp_state_dir("sigo-rt-sim-unfinished");
        let report = |wake_now| {
            Some(Ok(Some(WatchRuntimeStateResponse {
                revision: 1,
                demand: Some(sigo_protocol::runtime::v1::RuntimeDemand {
                    wake_now,
                    next_wake_at_ms: None,
                }),
                ..Default::default()
            })))
        };
        let pause_after = |actor: &mut RuntimeSupervisorActor, exit_code| {
            actor.state.wake_deadline = None;
            let fake = FakeChild::new(None, true);
            let mut runtime = fake_active_runtime(RuntimeChild::Fake(fake), 4246);
            runtime.expected_exit = exit_code == Some(0);
            actor.state.active = Some(runtime);
            // As after every start that succeeds.
            actor.state.consecutive_failures = 0;
            actor.state.retry_not_before_ms = None;
            actor.handle_child_exit(1, 4246, exit_code);
            let due = actor.state.wake_deadline?;
            Some(due.saturating_duration_since(Instant::now()).as_millis())
        };

        let mut actor = test_actor(&dir);
        actor.handle_state_update(report(true));
        // The bounds of this actor are 100 ms and 1 s.
        let pauses: Vec<_> = (0..6)
            .map(|_| pause_after(&mut actor, None).unwrap())
            .collect();
        for (pause, at_most) in pauses.iter().zip([0, 100, 300, 700, 900, 900]) {
            // The time that the test itself takes makes them a little shorter.
            let in_bounds = *pause <= at_most && *pause + 50 > at_most;
            assert!(in_bounds, "{pauses:?}");
        }

        assert_eq!(pause_after(&mut actor, Some(0)), None);
        assert_eq!(pause_after(&mut actor, Some(1)), Some(0));
        actor.handle_state_update(report(false));
        assert_eq!(pause_after(&mut actor, Some(1)), None);

        // A start that fails is tried again too.
        let mut actor = test_actor(&dir);
        actor
            .trigger_background_wake(RuntimeWakeSource::Schedule)
            .await;
        assert!(actor.state.active.is_none());
        assert!(actor.state.wake_deadline.is_some());
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test(start_paused = true)]
    async fn sim_runtime_supervisor_never_spawns_without_runtime_state() {
        let dir = temp_state_dir("sigo-rt-sim-idle");
        let missing_exe = dir.join("must-never-spawn");
        let sup = RuntimeSupervisor::new(
            RuntimeSupervisorConfig {
                state_dir: dir.clone(),
                fallback_environment_id: "env-test".to_owned(),
                executable: Some(missing_exe.clone()),
                idle_timeout: Duration::from_secs(60),
                retry_base_ms: 500,
                retry_max_ms: 5_000,
            },
            SupervisionRegistry::new(),
        );
        sup.reconcile_startup_demand();
        tokio::task::yield_now().await;
        assert_eq!(sup.active_pid(), None);
        assert!(!dir.join("runtime-state.pb").exists());
        sup.shutdown().await;
        assert!(!missing_exe.exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
