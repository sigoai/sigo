//! Resident Host daemon lifecycle orchestrator (ADR-0062, ADR-0068, ADR-0072).

use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

#[cfg(unix)]
use sigo_platform::fd::InheritableFd;
use sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS;
use sigo_protocol::environment::v1::{
    CoreDiagnostics, DegradedCapabilityCode, PrepareRestartResponse,
};
use sigo_store::{
    AcquireOutcome, HolderRecord, InstanceLock, MigrationDrift, SchemaPlan,
    open_query_only_existing, verify_existing_wal_database, verify_migration_ledger,
};
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::{mpsc, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::access_ports::daemon_access;
use crate::account_link::AccountLinker;
use crate::cloud_host::CloudHostReporter;
use crate::core_manage::CoreManager;
use crate::core_probe::CoreConfig;
use crate::drain::{DrainConfig, DrainDeadline};
use crate::handoff::{
    ENV_HANDOFF_PATH, HANDOFF_FORMAT_VERSION, HandoffEnvelope, take_handoff_file,
    write_handoff_file,
};
use crate::relay_link::{RelayState, RelayTimingConfig, spawn_relay_supervisor_tracked};
use crate::rpc_router::{DaemonRouter, DaemonWiring};
use crate::rpc_server::{
    ListenerStartMode, LocalRpcListener, RestartRequest, start_local_rpc_listener_with_token,
};
use crate::runtime_bot_push::RuntimeStateBotPushSource;
use crate::runtime_supervisor::{RuntimeSupervisor, RuntimeSupervisorConfig};
use crate::streams::TerminalStreamManager;
use sigo_notifications::NotificationsManager;
use sigo_workspace_replica::{
    ReplicaCredentialPort, StoredReplicaCredential, WorkspaceReplicaManager,
};

/// Callback injected by the `sigo` binary so the daemon can read stored credentials lazily.
pub type ReplicaCredentialReader = Arc<
    dyn Fn(&str) -> sigo_types::BoxFuture<'static, Option<StoredReplicaCredential>> + Send + Sync,
>;
use sigo_conversations::resolve_claude_home;
use sigo_host_core::{
    DaemonExitClass, StartupHealth, SupervisionRegistry, record_startup_failure,
    record_startup_serving, startup_retry_delay_ms,
};
use sigo_inbox::{AgentProjectionManager, InboxService};

/// Wrapper around [`ReplicaCredentialReader`] so [`DaemonOptions`] can derive `Debug`.
#[derive(Clone)]
pub struct ReplicaCredentialProvider(pub ReplicaCredentialReader);

impl std::fmt::Debug for ReplicaCredentialProvider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ReplicaCredentialProvider(<fn>)")
    }
}

impl ReplicaCredentialPort for ReplicaCredentialProvider {
    fn read<'a>(
        &'a self,
        service: &'a str,
    ) -> sigo_types::BoxFuture<'a, Option<StoredReplicaCredential>> {
        (self.0)(service)
    }
}

/// Non-core SQLite stores checked under per-module supervision at daemon startup.
///
/// A corrupt non-core store degrades ONLY its module (`DegradedCapabilityCode::StoreDegraded`)
/// and never terminates the Host daemon (ADR-0068, ADR-0072).
pub(crate) const SUPERVISED_NON_CORE_STORES: &[(&str, &str)] = &[
    ("bots_store", "bots.sqlite"),
    ("daemon_store", "daemon-state.sqlite"),
    ("workspace_replica", "workspace-replica.sqlite"),
];

/// A database that the Host daemon opens itself, and the module that is degraded without it.
#[derive(Clone, Copy)]
pub(crate) struct OwnedStore {
    pub module: &'static str,
    file: &'static str,
    pub plan: SchemaPlan,
}

pub(crate) fn owned_stores() -> [OwnedStore; 6] {
    let store = |module, file, plan| OwnedStore { module, file, plan };
    [
        store("access_store", "access.sqlite", *sigo_access::schema_plan()),
        store(
            "environment_store",
            sigo_host_core::ENVIRONMENT_DB_FILE,
            sigo_host_core::ENVIRONMENT_SCHEMA_PLAN,
        ),
        store(
            "explainer_outbox",
            "explainer-outbox.sqlite",
            crate::explainer_outbox::store::SCHEMA_PLAN,
        ),
        store(
            sigo_inbox::INBOX_MARKS_MODULE,
            sigo_inbox::INBOX_DB_FILE,
            sigo_inbox::schema_plan(),
        ),
        store(
            "notifications_store",
            sigo_notifications::NOTIFICATIONS_DB_FILE,
            *sigo_notifications::schema_plan(),
        ),
        store(
            "workspace_replica",
            "workspace-replica.sqlite",
            *sigo_workspace_replica::schema_plan(),
        ),
    ]
}

/// Configuration for running the foreground Host daemon.
#[derive(Debug, Clone)]
pub struct DaemonOptions {
    pub state_dir: PathBuf,
    pub app_version: String,
    pub host: String,
    pub managed: bool,
    pub core_config: CoreConfig,
    /// Optional handoff state file (`handoff.pb`) passed across a planned daemon restart.
    pub handoff_path: Option<PathBuf>,
    /// How long "Remind later" hides an Inbox entry.
    pub inbox_snooze_ms: u64,
    /// Optional callback reading stored account credentials for Workspace replica requests.
    pub replica_credential_reader: Option<ReplicaCredentialProvider>,
}

/// Live handle to a started in-process or foreground Host daemon.
pub struct RunningDaemon {
    pub socket_path: PathBuf,
    pub holder: HolderRecord,
    pub core_config: CoreConfig,
    pub supervision: SupervisionRegistry,
    relay_state: RelayState,
    pub streams: TerminalStreamManager,
    pub agents: AgentProjectionManager,
    pub inbox: InboxService,
    pub notifications: NotificationsManager,
    pub workspace_replica: WorkspaceReplicaManager,
    runtime: RuntimeSupervisor,
    pub(crate) cloud_host: CloudHostReporter,
    state_dir: PathBuf,
    daemon_token: CancellationToken,
    relay_token: CancellationToken,
    tracker: TaskTracker,
    router: Arc<DaemonRouter>,
    shutdown_tx: watch::Sender<bool>,
    rpc_listener: Option<LocalRpcListener>,
    instance_lock: Option<InstanceLock>,
    restart_rx: mpsc::UnboundedReceiver<RestartRequest>,
}

impl RunningDaemon {
    /// Returns a clone of the process-root [`CancellationToken`] (`daemon_token -> subsystem_token
    /// -> session_token -> rpc_call_token`).
    #[cfg(test)]
    pub(crate) fn daemon_token(&self) -> CancellationToken {
        self.daemon_token.clone()
    }

    /// Returns a clone of the process-root [`TaskTracker`] owning daemon listener, gateway, and
    /// Relay tasks.
    #[cfg(test)]
    pub(crate) fn task_tracker(&self) -> TaskTracker {
        self.tracker.clone()
    }

    /// Returns the shared [`DaemonRouter`] mounted by this daemon.
    #[cfg(test)]
    pub(crate) fn router(&self) -> Arc<DaemonRouter> {
        Arc::clone(&self.router)
    }

    /// Probes `herdr-core` on demand.
    pub async fn probe_core(&self) -> CoreDiagnostics {
        self.streams.core_manager().probe_diagnostics().await
    }

    /// Waits for an incoming planned restart RPC request (`TerminalService/PrepareRestart`).
    pub(crate) async fn recv_restart_request(&mut self) -> Option<RestartRequest> {
        self.restart_rx.recv().await
    }

    /// Waits until Cloud host mode requests a clean daemon stop (quota exhaustion or idle hibernate).
    /// Pends forever when Cloud host mode is dormant.
    pub async fn wait_cloud_stop(&self) {
        self.cloud_host.wait_stop().await;
    }

    /// Executes a planned seamless restart handoff (ADR-0072 / ADR-0082):
    /// Phase 1 stops admission on the Unix, loopback, and Relay listeners without unlinking
    /// `daemon.sock`; Phase 2 drains in-flight non-terminal RPCs within `SIGO_UPGRADE_DRAIN_MS`,
    /// exports terminal streams at frame boundaries into owner-only `handoff.pb` with inheritable
    /// `herdr-core` fds, stops subsystems, and releases the SQLite WAL `InstanceLock`; Phase 3
    /// flushes `PrepareRestartResponse` before closing old client mux sessions, hard-cancels
    /// remaining tasks under a hard cap, and leaves the replacement serving the inherited socket.
    #[cfg(unix)]
    pub async fn perform_planned_restart(
        self,
        next_executable: Option<String>,
        reply: Option<tokio::sync::oneshot::Sender<Result<PrepareRestartResponse, RestartError>>>,
    ) -> Result<PrepareRestartResponse, RestartError> {
        self.perform_planned_restart_with_config(next_executable, reply, DrainConfig::from_env())
            .await
    }

    /// Planned restart with an explicit drain configuration (virtual-time simulations).
    #[cfg(unix)]
    pub async fn perform_planned_restart_with_config(
        mut self,
        next_executable: Option<String>,
        reply: Option<tokio::sync::oneshot::Sender<Result<PrepareRestartResponse, RestartError>>>,
        drain_config: DrainConfig,
    ) -> Result<PrepareRestartResponse, RestartError> {
        use tokio::time::Instant as TokioInstant;

        let deadline = DrainDeadline::start(drain_config);
        let Some(listener) = self.rpc_listener.take() else {
            let err = RestartError::ListenerStopped;
            if let Some(tx) = reply {
                let _ = tx.send(Err(err.clone()));
            }
            return Err(err);
        };

        // Phase 1 -- stop admission on every transport while keeping accepted sessions alive.
        self.router.close_admission();
        self.relay_token.cancel();
        let (std_listener, clients_drain, socket_path) = listener.stop_and_take_listener().await;
        clients_drain.close_admission();
        self.tracker.close();

        // Phase 2 -- drain in-flight non-terminal RPC responses (excluding the restart caller),
        // proceeding immediately once idle.
        let _ = self
            .router
            .admission()
            .drain_non_restart_until(deadline.phase2_deadline())
            .await;
        let _ = self.shutdown_tx.send(true);

        // Freeze core streams at frame boundaries, drain queued frames into 256 KiB rings, and
        // export live core fds.
        let (cores, streams, owned_core_fds) = self.streams.export_for_handoff().await;
        let transferred_streams = u32::try_from(streams.len()).unwrap_or(u32::MAX);

        let inheritable_listener = std_listener
            .as_ref()
            .and_then(|listener| InheritableFd::duplicate(listener).ok());
        let listener_fd = inheritable_listener
            .as_ref()
            .map_or(-1, |fd| fd.number().cast_signed());
        let listener_inherited = listener_fd >= 0;

        let envelope = HandoffEnvelope {
            version: HANDOFF_FORMAT_VERSION,
            daemon_id: self.streams.daemon_id(),
            generation: self.streams.generation().saturating_add(1),
            listener_fd,
            socket_path: socket_path.to_string_lossy().into_owned(),
            cores,
            streams,
        };
        let handoff_path = match write_handoff_file(&self.state_dir, &envelope) {
            Ok(path) => path,
            Err(err) => {
                let failure = RestartError::WriteHandoff(Arc::new(err));
                if let Some(tx) = reply {
                    let _ = tx.send(Err(failure.clone()));
                }
                self.finish_planned_restart_shutdown(
                    clients_drain,
                    deadline.hard_deadline(),
                    false,
                )
                .await;
                return Err(failure);
            }
        };

        // Close non-terminal subsystem state in Phase 2: peer environment pool, workspace replica,
        // Runtime, notifications, inbox marks, and loopback listener/sessions.
        self.router.close_peer_environment().await;
        self.workspace_replica.shutdown().await;
        self.runtime.shutdown().await;
        self.notifications.shutdown().await;
        self.inbox.marks().close();
        if let Some(outbox) = self.router.host().explainer_outbox() {
            outbox.shutdown().await;
        }

        // Release SQLite WAL instance lock cleanly right before launching replacement.
        if let Some(lock) = self.instance_lock.take() {
            lock.release_async().await;
        }

        let exe = match resolve_next_executable(next_executable) {
            Ok(exe) => exe,
            Err(failure) => {
                let _ = std::fs::remove_file(&handoff_path);
                if let Some(tx) = reply {
                    let _ = tx.send(Err(failure.clone()));
                }
                drop(std_listener);
                drop(owned_core_fds);
                self.finish_planned_restart_shutdown(
                    clients_drain,
                    deadline.hard_deadline(),
                    false,
                )
                .await;
                return Err(failure);
            }
        };
        let child = match spawn_replacement_daemon(&exe, &handoff_path, &self.state_dir) {
            Ok(child) => child,
            Err(err) => {
                let failure = RestartError::Spawn(Arc::new(err));
                let _ = std::fs::remove_file(&handoff_path);
                if let Some(tx) = reply {
                    let _ = tx.send(Err(failure.clone()));
                }
                drop(std_listener);
                drop(owned_core_fds);
                self.finish_planned_restart_shutdown(
                    clients_drain,
                    deadline.hard_deadline(),
                    false,
                )
                .await;
                return Err(failure);
            }
        };

        let response = PrepareRestartResponse {
            new_pid: u64::from(child.id()),
            transferred_streams,
            listener_inherited,
        };

        // Phase 3 -- send the response and wait until the trailer + CLOSE frame are flushed before
        // cancelling old client sessions so attached CLIs immediately reconnect into the inherited
        // listener backlog with zero gaps and zero duplicates.
        if let Some(tx) = reply {
            let _ = tx.send(Ok(response));
            let flush_deadline = TokioInstant::now() + drain_config.hard_cancel_timeout;
            let _ = self.router.admission().drain_until(flush_deadline).await;
        }
        self.daemon_token.cancel();
        let _ = tokio::time::timeout_at(deadline.hard_deadline(), clients_drain.drain()).await;
        let _ = tokio::time::timeout_at(deadline.hard_deadline(), self.tracker.wait()).await;
        // Drop listener + core fd guards now that the child process has inherited them.
        drop(std_listener);
        drop(owned_core_fds);
        tracing::info!(
            new_pid = response.new_pid,
            transferred_streams = response.transferred_streams,
            listener_inherited = response.listener_inherited,
            "completed planned daemon restart handoff"
        );
        Ok(response)
    }

    #[cfg(unix)]
    async fn finish_planned_restart_shutdown(
        self,
        clients_drain: crate::rpc_server::LocalClientsDrain,
        hard_deadline: tokio::time::Instant,
        unlink_socket: bool,
    ) {
        self.daemon_token.cancel();
        let _ = tokio::time::timeout_at(hard_deadline, clients_drain.drain()).await;
        let _ = tokio::time::timeout_at(hard_deadline, self.tracker.wait()).await;
        if unlink_socket {
            let _ = std::fs::remove_file(&self.socket_path);
        }
    }

    /// Current Relay health snapshot (host status).
    pub fn relay_health(&self) -> sigo_protocol::environment::v1::RelayHealthState {
        self.relay_state.get()
    }

    /// Number of successful Relay (re)connections since startup (host status).
    pub fn relay_reconnect_count(&self) -> u64 {
        self.relay_state.reconnect_count()
    }

    /// PID of the on-demand Runtime child, if running (host status).
    pub fn runtime_active_pid(&self) -> Option<u32> {
        self.runtime.active_pid()
    }

    /// Triggers graceful shutdown, cancels the root daemon token, waits for all tracked tasks and
    /// listeners to exit, closes streams, and releases the instance lock.
    pub async fn stop(self) {
        self.stop_with_config(DrainConfig::from_env()).await;
    }

    /// Three-phase deterministic shutdown (ADR-0082 section 4): stop admission, drain bounded by
    /// `drain_config.drain_timeout`, then hard-cancel and release under the hard-cancel cap.
    pub async fn stop_with_config(mut self, drain_config: DrainConfig) {
        tracing::info!(pid = self.holder.pid, "stopping Host daemon");
        let deadline = DrainDeadline::start(drain_config);

        // Phase 1 -- stop admission on every transport without unlinking the socket yet.
        self.router.close_admission();
        self.relay_token.cancel();
        let listener_parts = match self.rpc_listener.take() {
            Some(listener) => Some(listener.stop_and_take_listener().await),
            None => None,
        };
        if let Some((_, clients_drain, _)) = listener_parts.as_ref() {
            clients_drain.close_admission();
        }
        self.tracker.close();

        // Phase 2 -- drain in-flight non-terminal RPC responses within the bounded drain window;
        // continue immediately once drained.
        let _ = self
            .router
            .admission()
            .drain_until(deadline.phase2_deadline())
            .await;
        let _ = self.shutdown_tx.send(true);

        self.streams.close_all().await;
        self.router.close_peer_environment().await;
        self.runtime.shutdown().await;
        self.workspace_replica.shutdown().await;
        self.notifications.shutdown().await;
        self.inbox.marks().close();
        if let Some(outbox) = self.router.host().explainer_outbox() {
            outbox.shutdown().await;
        }
        if self.cloud_host.is_enabled() {
            let remaining = deadline.remaining_phase2();
            if !remaining.is_zero() {
                let _ =
                    tokio::time::timeout(remaining, self.cloud_host.report_hibernate_now()).await;
            }
        }

        // Phase 3 -- hard cancel remaining child tokens, join under the hard cap, unlink socket,
        // and release the instance lock.
        self.daemon_token.cancel();
        if let Some((std_listener, clients_drain, socket_path)) = listener_parts {
            drop(std_listener);
            let _ =
                tokio::time::timeout_at(deadline.hard_deadline(), clients_drain.drain_and_unlink())
                    .await;
            let _ = std::fs::remove_file(&socket_path);
        }
        let _ = tokio::time::timeout_at(deadline.hard_deadline(), self.tracker.wait()).await;
        if let Some(lock) = self.instance_lock.take() {
            lock.release_async().await;
        }
    }
}

#[cfg(unix)]
fn resolve_next_executable(next_executable: Option<String>) -> Result<PathBuf, RestartError> {
    match next_executable {
        Some(path) if !path.is_empty() => Ok(PathBuf::from(path)),
        _ => std::env::current_exe().map_err(|err| RestartError::CurrentExecutable(Arc::new(err))),
    }
}

#[cfg(unix)]
fn spawn_replacement_daemon(
    exe: &Path,
    handoff_path: &Path,
    state_dir: &Path,
) -> Result<std::process::Child, io::Error> {
    let mut cmd = Command::new(exe);
    cmd.args(["daemon", "run"])
        .env(ENV_HANDOFF_PATH, handoff_path)
        .env("SIGO_STATE_DIR", state_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit());
    cmd.spawn()
}

/// Why a planned restart handoff failed. The waiting RPC caller and the supervisor both get it.
#[derive(Debug, Clone, thiserror::Error)]
pub enum RestartError {
    #[error("RPC listener already stopped.")]
    ListenerStopped,

    #[error("Failed to write handoff state: {0}")]
    WriteHandoff(#[source] Arc<io::Error>),

    #[error("Could not resolve current executable: {0}")]
    CurrentExecutable(#[source] Arc<io::Error>),

    #[error("Failed to spawn replacement daemon: {0}")]
    Spawn(#[source] Arc<io::Error>),
}

impl IntoDomainError for RestartError {
    fn into_domain_error(self) -> DomainError {
        // Clients have always received this failure without a domain code.
        DomainError::new(ErrorKind::Internal, "", self.to_string())
    }
}

/// Outcome of attempting to start the Host daemon.
pub enum DaemonRestartOutcome {
    Started(Box<RunningDaemon>),
    AlreadyRunning(HolderRecord),
    Failed {
        code: &'static str,
        message: String,
        exit_class: DaemonExitClass,
    },
}

/// Starts the Host daemon:
/// 1. Loads any planned-restart `handoff.pb` (if `options.handoff_path` is set).
/// 2. Acquires the SQLite WAL `InstanceLock` (fatal if corrupt or already held).
/// 3. Adopts any inherited `herdr-core` connections + 256 KiB resume rings BEFORE admitting clients.
/// 4. Binds (or adopts inherited fd for) the local Unix socket RPC + terminal-records server FIRST —
///    keeping `aws-lc-rs` RNG seeding and keychain reads completely off the `hello` hot path!
/// 5. Binds the lightweight `127.0.0.1` loopback HTTP listener.
/// 6. Records `daemon-health.json` = `serving` (in managed mode) and spawns supervised non-core
///    modules in the background.
pub async fn start_daemon(options: DaemonOptions) -> DaemonRestartOutcome {
    start_daemon_speaking(options, SUPPORTED_PROTOCOL_VERSIONS).await
}

/// Starts a Host daemon that negotiates `protocol_versions` instead of those of this build, to
/// stand in for a computer that runs another version.
#[doc(hidden)]
#[expect(clippy::too_many_lines, reason = "split in SIGO-1253")]
pub async fn start_daemon_speaking(
    options: DaemonOptions,
    protocol_versions: &'static [u32],
) -> DaemonRestartOutcome {
    // 0. Load and unlink any planned-restart handoff envelope.
    let handoff = options
        .handoff_path
        .as_deref()
        .and_then(|path| take_handoff_file(path).ok());

    // 1. Single-instance lock (core invariant).
    let instance_lock = match InstanceLock::acquire_async(&options.state_dir, &options.host).await {
        Ok(AcquireOutcome::Acquired(lock)) => lock,
        Ok(AcquireOutcome::Held(holder)) => return DaemonRestartOutcome::AlreadyRunning(holder),
        Err(err) => {
            let code = if err.is_corrupt() {
                "store_corrupt"
            } else {
                "lock_failed"
            };
            return DaemonRestartOutcome::Failed {
                code,
                message: err.to_string(),
                exit_class: DaemonExitClass::RestartableFailure,
            };
        }
    };

    let holder = instance_lock.holder().clone();
    let supervision = SupervisionRegistry::new();
    let access = daemon_access(options.state_dir.clone());
    let relay_state = RelayState::new();
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let (restart_tx, restart_rx) = mpsc::unbounded_channel();
    let core_manager = CoreManager::new(
        options.state_dir.clone(),
        &options.core_config,
        supervision.clone(),
    );
    core_manager.restore_selection().await;
    let account_linker = AccountLinker::new(
        options.state_dir.clone(),
        relay_state.clone(),
        shutdown_rx.clone(),
    );
    let streams = TerminalStreamManager::with_services(
        options.state_dir.clone(),
        options.core_config.clone(),
        core_manager,
        account_linker,
    );
    let workspace_replica = crate::new_workspace_replica_manager(
        &options.state_dir,
        options
            .replica_credential_reader
            .clone()
            .map(|provider| -> Arc<dyn ReplicaCredentialPort> { Arc::new(provider) }),
    );
    let tracker = TaskTracker::new();
    let explainer_outbox = Arc::new(OnceLock::new());
    let projection = streams.environment_projection().clone();
    if let Ok(outbox) = crate::explainer_outbox::ExplainerOutbox::start(
        &options.state_dir,
        options.replica_credential_reader.map(|provider| provider.0),
        shutdown_rx.clone(),
        relay_state.link_generation(),
        Arc::new(move |ready| projection.announce_explainer_ready(ready)),
    )
    .await
    {
        let _ = explainer_outbox.set(outbox);
    }
    let inbox_stack = crate::inbox_wiring::wire_inbox_default(
        streams.local_environment_id().await,
        &options.state_dir,
        &streams,
        supervision.clone(),
        options.inbox_snooze_ms,
        access.clone(),
        shutdown_rx.clone(),
        tracker.clone(),
    );
    let agents = inbox_stack.agents;
    let inbox_marks = inbox_stack.marks;
    let inbox = inbox_stack.inbox;
    let notifications = inbox_stack.notifications;
    let operation_approvals = inbox_stack.operation_approvals;
    let allow_remote_writes = std::env::var("SIGO_ALLOW_REMOTE_WRITES").map_or(true, |v| v == "1");
    let workbench_config = crate::workbench_wiring::workbench_config(
        &options.state_dir,
        &streams,
        &agents,
        tracker.clone(),
        allow_remote_writes,
    );
    let (layout, terminal_directory, worktree) =
        crate::workbench_wiring::build_managers(workbench_config, &streams);
    let runtime = RuntimeSupervisor::with_live_preview_access(
        RuntimeSupervisorConfig::from_env(
            options.state_dir.clone(),
            streams.local_environment_id().await,
        ),
        supervision.clone(),
        access.clone(),
    );
    notifications.set_bot_push_source(Arc::new(RuntimeStateBotPushSource::new(runtime.clone())));
    {
        let notifications_for_bots = notifications.clone();
        runtime.set_on_bots_changed(Arc::new(move || {
            notifications_for_bots.notify_bots_changed();
        }));
    }
    let cloud_host = CloudHostReporter::from_env(options.state_dir.clone(), runtime.clone());

    // 2. Adopt live `herdr-core` connections + 256 KiB resume rings BEFORE starting listener accept
    //    so immediately reconnecting CLIs resume cleanly with 0 gaps and 0 duplicates.
    #[cfg(unix)]
    let listener_mode = if let Some(ref env) = handoff {
        let _adopted = streams.adopt_handoff(env).await;
        match u32::try_from(env.listener_fd) {
            Ok(fd) => ListenerStartMode::InheritedFd {
                fd,
                socket_path: PathBuf::from(&env.socket_path),
            },
            Err(_) => ListenerStartMode::AtomicGenerationSwap,
        }
    } else {
        ListenerStartMode::Fresh
    };
    #[cfg(not(unix))]
    let listener_mode = ListenerStartMode::Fresh;

    // 3. Bind or adopt local Unix socket RPC + terminal-records listener immediately.
    let mut features = vec![
        "access".to_owned(),
        "bots".to_owned(),
        "cli-agent".to_owned(),
        "computer".to_owned(),
        "conversations".to_owned(),
        "diagnostics".to_owned(),
        "files".to_owned(),
        "inbox".to_owned(),
        "layout".to_owned(),
        "native-operation-approval".to_owned(),
        "notifications".to_owned(),
        "remote-computer".to_owned(),
        "runtime-ondemand".to_owned(),
        "status".to_owned(),
        "terminal-directory".to_owned(),
        "workspace-replica".to_owned(),
        "worktree".to_owned(),
    ];
    if sigo_host_core::has_remote_updater(&options.state_dir) {
        features.push(sigo_host_core::REMOTE_RUNTIME_UPDATE_FEATURE.to_owned());
    }
    let files = crate::files_wiring::new_files_manager(
        &streams,
        &agents,
        crate::files_wiring::resolve_environment_id(&options.state_dir, &streams).await,
        tracker.clone(),
    );
    let follow_ups_wake = Arc::new(tokio::sync::Notify::new());
    let rpc_state = Arc::new(DaemonWiring {
        state_dir: options.state_dir.clone(),
        app_version: options.app_version.clone(),
        host: holder.host.clone(),
        pid: u64::from(holder.pid),
        started_at_ms: holder.started_at,
        protocol_versions,
        features,
        workbench_origin: String::new(),
        relay_state: relay_state.clone(),
        supervision: supervision.clone(),
        access,
        files,
        streams: streams.clone(),
        agents: agents.clone(),
        inbox: inbox.clone(),
        operation_approvals,
        notifications: notifications.clone(),
        layout,
        terminal_directory,
        worktree,
        workspace_replica: workspace_replica.clone(),
        runtime: runtime.clone(),
        restart_tx: Some(restart_tx),
        allow_remote_writes,
        claude_home: resolve_claude_home(),
        explainer_outbox,
        follow_ups_wake,
    });
    let daemon_token = CancellationToken::new();
    let router = DaemonRouter::with_tasks(&rpc_state, tracker.clone(), daemon_token.child_token());
    let unix_listener_token = daemon_token.child_token();
    let relay_token = daemon_token.child_token();

    let rpc_listener = match start_local_rpc_listener_with_token(
        Arc::clone(&router),
        &unix_listener_token,
        &tracker,
        listener_mode,
    ) {
        Ok(listener) => listener,
        Err(err) => {
            daemon_token.cancel();
            let _ = shutdown_tx.send(true);
            tracker.close();
            tracker.wait().await;
            let lock = instance_lock;
            lock.release_async().await;
            return DaemonRestartOutcome::Failed {
                code: "socket_bind_failed",
                message: format!("Could not bind native Unix socket: {err}"),
                exit_class: DaemonExitClass::RestartableFailure,
            };
        }
    };

    let socket_path = rpc_listener.socket_path().to_path_buf();

    // 4. Record serving health in managed mode.
    if options.managed {
        let _ = record_startup_serving(
            &options.state_dir,
            &options.app_version,
            SystemClock.now().0,
        );
    }

    // 5. Supervise non-core SQLite stores, clean up any legacy local-pairing access schema,
    //    and spawn Agent projection, Inbox marks loop, pending Workspace outboxes, and Relay connector OFF the `hello` critical path.
    supervise_non_core_stores(&options.state_dir, &supervision).await;
    rpc_state.access.migrate_legacy_if_existing();
    agents.spawn(shutdown_rx.clone());
    let linked_with_trusted_devices =
        crate::relay_link::read_environment_snapshot(&options.state_dir)
            .await
            .ok()
            .flatten()
            .is_some_and(|snapshot| snapshot.ended.is_none() && snapshot.trusted_devices > 0);
    if linked_with_trusted_devices
        || crate::runtime_supervisor::has_configured_work(&options.state_dir)
    {
        agents.ensure_started();
    }
    let _marks_loop = inbox_marks.spawn_loop(agents.clone(), shutdown_rx.clone());
    let _notifications_loop = notifications.spawn_loop(shutdown_rx.clone());
    workspace_replica.resume_pending_outboxes_at_boot();
    runtime.reconcile_startup_demand();
    tracker.spawn(crate::snapshot_key_rotation::run(
        rpc_state.access.clone(),
        runtime.clone(),
        options.state_dir.clone(),
        shutdown_rx.clone(),
    ));
    cloud_host.spawn(shutdown_rx.clone());
    crate::session_prompts::spawn(
        &tracker,
        agents.clone(),
        rpc_state.streams.clone(),
        rpc_state.claude_home.clone(),
        shutdown_rx.clone(),
    );
    crate::explainer_follow_ups::spawn(&tracker, rpc_state.explainer_deps(), shutdown_rx);
    spawn_relay_supervisor_tracked(
        Arc::clone(&router),
        RelayTimingConfig::default(),
        relay_token.clone(),
        &tracker,
    );

    tracing::info!(
        host = %holder.host,
        pid = holder.pid,
        version = %options.app_version,
        socket = %socket_path.display(),
        managed = options.managed,
        "Host daemon started"
    );
    tracing::info!("Listening on {}", socket_path.display());
    DaemonRestartOutcome::Started(Box::new(RunningDaemon {
        socket_path,
        holder,
        core_config: options.core_config,
        supervision,
        relay_state,
        streams,
        agents,
        inbox,
        notifications,
        workspace_replica,
        runtime,
        cloud_host,
        state_dir: options.state_dir,
        daemon_token,
        relay_token,
        tracker,
        router,
        shutdown_tx,
        rpc_listener: Some(rpc_listener),
        instance_lock: Some(instance_lock),
        restart_rx,
    }))
}

/// Validates existing non-core SQLite stores under per-module supervision.
///
/// Uses ADR-0068 read-write + `PRAGMA query_only = ON` so closed WAL databases without `-wal`/`-shm`
/// sidecars pass cleanly, while corrupt non-core stores degrade only their own module without
/// terminating the daemon.
pub(crate) async fn supervise_non_core_stores(state_dir: &Path, supervision: &SupervisionRegistry) {
    let state_dir = state_dir.to_owned();
    let supervision = supervision.clone();
    let _ = sigo_store::run_sqlite_async(move || {
        for &(module, filename) in SUPERVISED_NON_CORE_STORES {
            let path = state_dir.join(filename);
            if !path.exists() {
                continue;
            }
            let recovery = format!("rm '{}' && sigo daemon restart", path.display());
            let _ = supervision.supervise_sync(
                module,
                DegradedCapabilityCode::StoreDegraded,
                &recovery,
                || verify_existing_wal_database(&path),
            );
        }
        for OwnedStore { module, file, plan } in owned_stores() {
            if let Some(drift) = find_migration_drift(&state_dir.join(file), &plan) {
                tracing::error!(module, %drift, "Migration drift");
                supervision.degrade(
                    module,
                    DegradedCapabilityCode::StoreDegraded,
                    drift.summary(),
                    drift.recovery_action(),
                );
            }
        }
    })
    .await;
}

/// Compares the ledger of an existing database with `plan` without writing.
fn find_migration_drift(path: &Path, plan: &SchemaPlan) -> Option<MigrationDrift> {
    if !path.exists() {
        return None;
    }
    let conn = open_query_only_existing(path, -1024, Duration::from_millis(500)).ok()?;
    let err = verify_migration_ledger(path, &conn, plan).err()?;
    err.migration_drift().cloned()
}

/// Records a managed startup failure and waits the ADR-0068 exponential backoff delay
/// (interruptible immediately by `shutdown`).
pub(crate) async fn record_failure_and_backoff(
    state_dir: &Path,
    version: &str,
    code: &str,
    message: &str,
    mut shutdown: watch::Receiver<bool>,
    on_backoff: impl FnOnce(u32, u64),
) {
    let Ok(StartupHealth::Failed {
        consecutive_failures,
        ..
    }) = record_startup_failure(state_dir, version, Some(code), message, SystemClock.now().0)
    else {
        return;
    };
    let wait_ms = startup_retry_delay_ms(consecutive_failures);
    if wait_ms == 0 {
        return;
    }
    on_backoff(consecutive_failures, wait_ms);
    tokio::select! {
        () = tokio::time::sleep(Duration::from_millis(wait_ms)) => {}
        _ = shutdown.wait_for(|&v| v) => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    fn migration_drift_is_reported_with_a_command_that_keeps_the_data() {
        let dir = std::env::temp_dir().join(format!("sigo-daemon-drift-{}", uuid::Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        for OwnedStore { file, plan, .. } in owned_stores() {
            let store = sigo_store::SqliteStore::open(
                dir.join(file),
                Some(&plan),
                sigo_store::StoreConfig::default(),
            )
            .unwrap();
            store
                .write(|conn| {
                    conn.execute("UPDATE schema_migrations SET checksum = 'other'", [])?;
                    Ok(())
                })
                .unwrap();
            store.close();
        }
        let supervision = SupervisionRegistry::new();
        supervise_non_core_stores(&dir, &supervision).await;
        let reported: Vec<_> = supervision
            .snapshot()
            .into_iter()
            .map(|item| (item.module, item.message, item.recovery_action))
            .collect();
        for ((module, message, next), (expected, namespace, file)) in reported.iter().zip([
            ("access_store", "access", "access.sqlite"),
            ("environment_store", "environment", "environment.sqlite"),
            (
                "explainer_outbox",
                "explainer-outbox",
                "explainer-outbox.sqlite",
            ),
            ("inbox_marks", "inbox_marks", "inbox.sqlite"),
            (
                "notifications_store",
                "notifications",
                "notifications.sqlite",
            ),
            (
                "workspace_replica",
                "workspace_replica",
                "workspace-replica.sqlite",
            ),
        ]) {
            assert_eq!(module, expected);
            assert!(
                message.starts_with(&format!("Migration drift in namespace '{namespace}'")),
                "{message}"
            );
            assert!(next.starts_with("sigo daemon stop && "), "{next}");
            assert!(next.contains(&format!("{file}.drift")), "{next}");
        }
        assert_eq!(reported.len(), 6);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn restart_failure_keeps_its_text_and_has_no_domain_code() {
        let err = RestartError::Spawn(Arc::new(io::Error::other("no such file")));
        let trailer = sigo_rpc::Trailer::from(DomainError::from(err));
        assert_eq!(trailer.status, sigo_rpc::StatusCode::Internal as i32);
        assert_eq!(trailer.domain_code, "");
        assert_eq!(
            trailer.message,
            "Failed to spawn replacement daemon: no such file"
        );
    }
}
