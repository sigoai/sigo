//! Resident Host daemon lifecycle orchestrator (ADR-0062, ADR-0068, ADR-0072).

use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;

#[cfg(unix)]
use sigo_platform::fd::InheritableFd;
use sigo_protocol::environment::v1::{
    CoreDiagnostics, DegradedCapabilityCode, PrepareRestartResponse,
};
use sigo_store::{AcquireOutcome, HolderRecord, InstanceLock, verify_existing_wal_database};
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::{mpsc, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::access_ports::daemon_access;
use crate::account_link::AccountLinker;
use crate::agents::inbox_service::InboxService;
use crate::agents::inbox_store::InboxMarksStore;
use crate::agents::projection::AgentProjectionManager;
use crate::cloud_host::CloudHostReporter;
use crate::core_manage::CoreManager;
use crate::core_probe::CoreConfig;
use crate::handoff::{
    ENV_HANDOFF_PATH, HANDOFF_FORMAT_VERSION, HandoffEnvelope, take_handoff_file,
    write_handoff_file,
};
use crate::layout::LayoutManager;
use crate::loopback::{RunningLoopback, bind_loopback_listener};
use crate::notifications::NotificationsManager;
use crate::notifications::bot_push::SqliteBotPushSource;
use crate::notifications::handoff::DesktopHandoffTracker;
use crate::operation_approvals::OperationApprovals;
use crate::relay_link::{RelayState, RelayTimingConfig, spawn_relay_supervisor_tracked};
use crate::rpc_router::DaemonRouter;
use crate::rpc_server::{
    DaemonRpcState, ListenerStartMode, LocalRpcListener, RestartRequest,
    start_local_rpc_listener_with_token,
};
use crate::runtime_supervisor::{RuntimeSupervisor, RuntimeSupervisorConfig};
use crate::streams::TerminalStreamManager;
use crate::terminal_directory::TerminalDirectoryManager;
use sigo_workspace_replica::{
    ReplicaCredentialPort, StoredReplicaCredential, WorkspaceReplicaManager,
};

/// Callback injected by the `sigo` binary so the daemon can read stored credentials lazily.
pub type ReplicaCredentialReader =
    Arc<dyn Fn(&str) -> Option<StoredReplicaCredential> + Send + Sync>;
use crate::worktree::WorktreeManager;
use sigo_conversations::resolve_claude_home;
use sigo_host_core::{
    DaemonExitClass, StartupHealth, SupervisionRegistry, record_startup_failure,
    record_startup_serving, startup_retry_delay_ms,
};

/// Wrapper around [`ReplicaCredentialReader`] so [`DaemonOptions`] can derive `Debug`.
#[derive(Clone)]
pub struct ReplicaCredentialProvider(pub ReplicaCredentialReader);

impl std::fmt::Debug for ReplicaCredentialProvider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ReplicaCredentialProvider(<fn>)")
    }
}

impl ReplicaCredentialPort for ReplicaCredentialProvider {
    fn read(&self, service: &str) -> Option<StoredReplicaCredential> {
        (self.0)(service)
    }
}

/// Non-core SQLite stores checked under per-module supervision at daemon startup.
///
/// A corrupt non-core store degrades ONLY its module (`DegradedCapabilityCode::StoreDegraded`)
/// and never terminates the Host daemon (ADR-0068, ADR-0072).
const SUPERVISED_NON_CORE_STORES: &[(&str, &str)] = &[
    ("bots_store", "bots.sqlite"),
    ("daemon_store", "daemon-state.sqlite"),
    ("workspace_replica", "workspace-replica.sqlite"),
];

/// Configuration for running the foreground Host daemon.
#[derive(Debug, Clone)]
pub struct DaemonOptions {
    pub state_dir: PathBuf,
    pub app_version: String,
    pub host: String,
    pub port: u16,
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
    pub origin: String,
    pub workbench_url: String,
    pub socket_path: PathBuf,
    pub holder: HolderRecord,
    pub core_config: CoreConfig,
    pub supervision: SupervisionRegistry,
    pub relay_state: RelayState,
    pub streams: TerminalStreamManager,
    pub agents: AgentProjectionManager,
    pub inbox: InboxService,
    pub notifications: NotificationsManager,
    pub workspace_replica: WorkspaceReplicaManager,
    pub runtime: RuntimeSupervisor,
    pub cloud_host: CloudHostReporter,
    state_dir: PathBuf,
    daemon_token: CancellationToken,
    loopback_token: CancellationToken,
    relay_token: CancellationToken,
    tracker: TaskTracker,
    router: Arc<DaemonRouter>,
    shutdown_tx: watch::Sender<bool>,
    loopback: Option<RunningLoopback>,
    rpc_listener: Option<LocalRpcListener>,
    instance_lock: Option<InstanceLock>,
    restart_rx: mpsc::UnboundedReceiver<RestartRequest>,
}

impl RunningDaemon {
    /// Returns a clone of the process-root [`CancellationToken`] (`daemon_token -> subsystem_token
    /// -> session_token -> rpc_call_token`).
    pub fn daemon_token(&self) -> CancellationToken {
        self.daemon_token.clone()
    }

    /// Returns a clone of the process-root [`TaskTracker`] owning daemon listener, gateway, and
    /// Relay tasks.
    pub fn task_tracker(&self) -> TaskTracker {
        self.tracker.clone()
    }

    /// Returns the shared [`DaemonRouter`] mounted by this daemon.
    pub fn router(&self) -> Arc<DaemonRouter> {
        Arc::clone(&self.router)
    }

    /// Probes `herdr-core` on demand.
    pub async fn probe_core(&self) -> CoreDiagnostics {
        self.streams.core_manager().probe_diagnostics().await
    }

    /// Waits for an incoming planned restart RPC request (`TerminalService/PrepareRestart`).
    pub async fn recv_restart_request(&mut self) -> Option<RestartRequest> {
        self.restart_rx.recv().await
    }

    /// Waits until Cloud host mode requests a clean daemon stop (quota exhaustion or idle hibernate).
    /// Pends forever when Cloud host mode is dormant.
    pub async fn wait_cloud_stop(&self) {
        self.cloud_host.wait_stop().await;
    }

    /// Executes a planned seamless restart handoff (ADR-0072 / SIGO-819):
    /// 1. Stops admitting new connections on the local Unix listener without unlinking `daemon.sock`.
    /// 2. Freezes `herdr-core` readers at frame boundaries, drains queued frames into 256 KiB rings,
    ///    and exports live `herdr-core` socket fds + `unparsed_inbound` + `outstanding_credit`.
    /// 3. Writes owner-only `<stateDir>/handoff.pb` (`0600`).
    /// 4. Releases the SQLite WAL `InstanceLock` so the replacement acquires it immediately.
    /// 5. Spawns the replacement daemon inheriting the listener fd + core fds.
    /// 6. Closes old client mux connections so attached CLIs immediately reconnect (< 100 ms) into
    ///    the inherited listener backlog with 0 gaps and 0 duplicates.
    #[cfg(unix)]
    pub async fn perform_planned_restart(
        mut self,
        next_executable: Option<String>,
        reply: Option<tokio::sync::oneshot::Sender<Result<PrepareRestartResponse, RestartError>>>,
    ) -> Result<PrepareRestartResponse, RestartError> {
        let Some(listener) = self.rpc_listener.take() else {
            let err = RestartError::ListenerStopped;
            if let Some(tx) = reply {
                let _ = tx.send(Err(err.clone()));
            }
            return Err(err);
        };

        // 1. Stop admission and keep the bound listener fd alive.
        let (std_listener, clients_drain, socket_path) = listener.stop_and_take_listener().await;

        // 2. Freeze core streams, drain frames into resume rings, export core fds.
        let (cores, streams, _owned_core_fds) = self.streams.export_for_handoff().await;
        let transferred_streams = streams.len() as u32;

        // 3. Prepare inheritable listener fd (or `-1` if unavailable, triggering atomic swap fallback).
        let inheritable_listener = std_listener
            .as_ref()
            .and_then(|listener| InheritableFd::duplicate(listener).ok());
        let listener_fd = inheritable_listener
            .as_ref()
            .map_or(-1, |fd| fd.number().cast_signed());
        let listener_inherited = listener_fd >= 0;

        // 4. Write owner-only Protobuf handoff file (`0600`).
        let envelope = HandoffEnvelope {
            version: HANDOFF_FORMAT_VERSION,
            daemon_id: self.streams.daemon_id(),
            generation: self.streams.generation().saturating_add(1),
            listener_fd,
            socket_path: socket_path.to_string_lossy().into_owned(),
            cores,
            streams,
        };
        let handoff_path = write_handoff_file(&self.state_dir, &envelope)
            .map_err(|err| RestartError::WriteHandoff(Arc::new(err)))?;

        // 5. Release SQLite WAL instance lock cleanly right before launching replacement.
        self.relay_token.cancel();
        self.loopback_token.cancel();
        self.runtime.shutdown().await;
        self.workspace_replica.shutdown().await;
        self.notifications.shutdown().await;
        self.router.close_peer_environment().await;
        self.inbox.marks().close();
        if let Some(mut lock) = self.instance_lock.take() {
            lock.release();
        }
        // Stop loopback HTTP listener and wait for its TcpListener to drop before replacement binds.
        if let Some(loopback) = self.loopback.take() {
            loopback.stop_and_wait().await;
        }
        let _ = self.shutdown_tx.send(true);

        // 6. Spawn replacement daemon process inheriting listener_fd + core_fds.
        let exe = match next_executable {
            Some(path) if !path.is_empty() => PathBuf::from(path),
            _ => match std::env::current_exe() {
                Ok(path) => path,
                Err(err) => {
                    let failure = RestartError::CurrentExecutable(Arc::new(err));
                    let _ = std::fs::remove_file(&handoff_path);
                    if let Some(tx) = reply {
                        let _ = tx.send(Err(failure.clone()));
                        tokio::time::sleep(Duration::from_millis(15)).await;
                    }
                    self.daemon_token.cancel();
                    clients_drain.drain().await;
                    self.tracker.close();
                    self.tracker.wait().await;
                    return Err(failure);
                }
            },
        };
        let mut cmd = Command::new(&exe);
        cmd.args(["daemon", "run"])
            .env(ENV_HANDOFF_PATH, &handoff_path)
            .env("SIGO_STATE_DIR", &self.state_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit());
        if let Some(port) = url::Url::parse(&self.origin)
            .ok()
            .and_then(|u| u.port())
            .filter(|&p| p > 0)
        {
            cmd.env("SIGO_PORT", port.to_string());
        }
        let child = match cmd.spawn() {
            Ok(child) => child,
            Err(err) => {
                let failure = RestartError::Spawn(Arc::new(err));
                let _ = std::fs::remove_file(&handoff_path);
                if let Some(tx) = reply {
                    let _ = tx.send(Err(failure.clone()));
                    tokio::time::sleep(Duration::from_millis(15)).await;
                }
                self.daemon_token.cancel();
                clients_drain.drain().await;
                self.tracker.close();
                self.tracker.wait().await;
                return Err(failure);
            }
        };

        let response = PrepareRestartResponse {
            new_pid: u64::from(child.id()),
            transferred_streams,
            listener_inherited,
        };

        // 7. Send RPC reply (if triggered via RPC) and give it a brief moment to flush on the wire,
        //    then cancel the root token and drain all tracked tasks so attached CLIs immediately
        //    reconnect into the replacement daemon's inherited listener!
        if let Some(tx) = reply {
            let _ = tx.send(Ok(response));
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        self.daemon_token.cancel();
        clients_drain.drain().await;
        self.tracker.close();
        self.tracker.wait().await;
        // Drop listener + core fd guards now that the child process has inherited them.
        drop(std_listener);
        tracing::info!(
            new_pid = response.new_pid,
            transferred_streams = response.transferred_streams,
            listener_inherited = response.listener_inherited,
            "completed planned daemon restart handoff"
        );
        Ok(response)
    }

    /// Triggers graceful shutdown, cancels the root daemon token, waits for all tracked tasks and
    /// listeners to exit, closes streams, and releases the instance lock.
    pub async fn stop(mut self) {
        tracing::info!(pid = self.holder.pid, "stopping Host daemon");
        self.daemon_token.cancel();
        let _ = self.shutdown_tx.send(true);
        if let Some(loopback) = self.loopback.take() {
            loopback.stop_and_wait().await;
        }
        if let Some(listener) = self.rpc_listener.take() {
            listener.stop().await;
        }
        self.streams.close_all().await;
        self.router.close_peer_environment().await;
        self.runtime.shutdown().await;
        self.workspace_replica.shutdown().await;
        self.notifications.shutdown().await;
        self.inbox.marks().close();
        if self.cloud_host.is_enabled() {
            let _ = tokio::time::timeout(
                Duration::from_secs(5),
                self.cloud_host.report_hibernate_now(),
            )
            .await;
        }
        self.tracker.close();
        self.tracker.wait().await;
        if let Some(mut lock) = self.instance_lock.take() {
            lock.release();
        }
    }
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
pub enum StartOutcome {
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
pub async fn start_daemon(options: DaemonOptions) -> StartOutcome {
    // 0. Load and unlink any planned-restart handoff envelope.
    let handoff = options
        .handoff_path
        .as_deref()
        .and_then(|path| take_handoff_file(path).ok());

    // 1. Single-instance lock (core invariant).
    let instance_lock = match InstanceLock::acquire(&options.state_dir, &options.host) {
        Ok(AcquireOutcome::Acquired(lock)) => lock,
        Ok(AcquireOutcome::Held(holder)) => return StartOutcome::AlreadyRunning(holder),
        Err(err) => {
            let code = if err.is_corrupt() {
                "store_corrupt"
            } else {
                "lock_failed"
            };
            return StartOutcome::Failed {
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
            .map(|provider| Arc::new(provider) as Arc<dyn ReplicaCredentialPort>),
    );
    let agents = AgentProjectionManager::new(
        options.state_dir.clone(),
        options.core_config.clone(),
        streams.clone(),
    );
    let inbox_marks = InboxMarksStore::with_snooze_ms(
        &options.state_dir,
        streams.local_environment_id(),
        supervision.clone(),
        options.inbox_snooze_ms,
    );
    let inbox = InboxService::new(agents.clone(), inbox_marks.clone());
    if let Ok(outbox) = crate::explainer_outbox::ExplainerOutbox::start(
        &options.state_dir,
        options.replica_credential_reader.map(|provider| provider.0),
        shutdown_rx.clone(),
    ) {
        inbox.attach_explainer_outbox(outbox);
    }

    let desktop_handoff = DesktopHandoffTracker::new(
        streams.local_environment_id(),
        agents.clone(),
        streams.clone(),
    );
    let notifications = NotificationsManager::new(
        options.state_dir.clone(),
        agents.clone(),
        inbox_marks.clone(),
        access.clone(),
        streams.clone(),
        desktop_handoff.clone(),
    );
    inbox.attach_handoff(desktop_handoff);
    inbox.attach_notifications(notifications.clone());
    let operation_approvals = OperationApprovals::new(
        options.state_dir.clone(),
        streams.clone(),
        shutdown_rx.clone(),
    );
    inbox.attach_operation_approvals(operation_approvals.clone());
    let layout = LayoutManager::new(streams.clone(), agents.clone());
    let terminal_directory = TerminalDirectoryManager::new(streams.clone(), layout.clone());
    let worktree = WorktreeManager::new(
        options.state_dir.clone(),
        streams.clone(),
        agents.clone(),
        layout.clone(),
    );
    let runtime = RuntimeSupervisor::new(
        RuntimeSupervisorConfig::from_env(
            options.state_dir.clone(),
            streams.local_environment_id(),
        ),
        supervision.clone(),
    );
    notifications.set_bot_push_source(Arc::new(SqliteBotPushSource::new(
        options.state_dir.clone(),
        streams.local_environment_id(),
    )));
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

    // 3. Bind loopback HTTP + WS mux listener (fast, pure Tokio TCP bind, zero aws-lc-rs RNG).
    //    During planned restart handoff with an explicit pinned port, retry briefly in case the
    //    previous daemon's socket is still winding down in the OS kernel.
    let mut loopback_attempt = 0u32;
    let (bound_loopback, _addr, owner_info, workbench_url) = loop {
        match bind_loopback_listener(&options.state_dir, options.port, &[]).await {
            Ok(tuple) => break tuple,
            Err(err)
                if handoff.is_some()
                    && options.port != 0
                    && err.kind() == std::io::ErrorKind::AddrInUse
                    && loopback_attempt < 20 =>
            {
                loopback_attempt += 1;
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
            Err(err) => {
                let mut lock = instance_lock;
                lock.release();
                return StartOutcome::Failed {
                    code: "loopback_bind_failed",
                    message: format!("Could not bind loopback listener: {err}"),
                    exit_class: DaemonExitClass::RestartableFailure,
                };
            }
        }
    };

    // 4. Bind or adopt local Unix socket RPC + terminal-records listener immediately.
    let allow_remote_writes = std::env::var("SIGO_ALLOW_REMOTE_WRITES")
        .map(|v| v == "1")
        .unwrap_or(true);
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
        "terminal-records-v7".to_owned(),
        "workspace-replica".to_owned(),
        "worktree".to_owned(),
    ];
    if sigo_host_core::has_remote_updater(&options.state_dir) {
        features.push(sigo_host_core::REMOTE_RUNTIME_UPDATE_FEATURE.to_owned());
    }
    let tracker = TaskTracker::new();
    let files = crate::files_wiring::new_files_manager(
        &streams,
        &agents,
        crate::files_wiring::resolve_environment_id(&options.state_dir, &streams),
        tracker.clone(),
    );
    let rpc_state = Arc::new(DaemonRpcState {
        state_dir: options.state_dir.clone(),
        app_version: options.app_version.clone(),
        host: holder.host.clone(),
        pid: u64::from(holder.pid),
        started_at_ms: holder.started_at,
        features,
        workbench_origin: owner_info.origin.clone(),
        core_config: options.core_config.clone(),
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
    });
    let daemon_token = CancellationToken::new();
    let router = DaemonRouter::with_tasks(
        Arc::clone(&rpc_state),
        tracker.clone(),
        daemon_token.child_token(),
    );
    let unix_listener_token = daemon_token.child_token();
    let loopback_token = daemon_token.child_token();
    let relay_token = daemon_token.child_token();

    let rpc_listener = match start_local_rpc_listener_with_token(
        Arc::clone(&router),
        unix_listener_token,
        &tracker,
        listener_mode,
    ) {
        Ok(listener) => listener,
        Err(err) => {
            daemon_token.cancel();
            let _ = shutdown_tx.send(true);
            tracker.close();
            tracker.wait().await;
            let mut lock = instance_lock;
            lock.release();
            return StartOutcome::Failed {
                code: "socket_bind_failed",
                message: format!("Could not bind native Unix socket: {err}"),
                exit_class: DaemonExitClass::RestartableFailure,
            };
        }
    };

    let loopback =
        bound_loopback.spawn_with_token(Arc::clone(&router), loopback_token.clone(), &tracker);
    let socket_path = rpc_listener.socket_path().to_path_buf();

    // 5. Record serving health in managed mode.
    if options.managed {
        let _ = record_startup_serving(
            &options.state_dir,
            &options.app_version,
            SystemClock.now().0,
        );
    }

    // 6. Supervise non-core SQLite stores, clean up any legacy local-pairing access schema,
    //    and spawn Agent projection, Inbox marks loop, pending Workspace outboxes, and Relay connector OFF the `hello` critical path.
    supervise_non_core_stores(&options.state_dir, &supervision);
    rpc_state.access.migrate_legacy_if_existing();
    agents.spawn(shutdown_rx.clone());
    let _marks_loop = inbox_marks.spawn_loop(agents.clone(), shutdown_rx.clone());
    let _notifications_loop = notifications.spawn_loop(shutdown_rx.clone());
    workspace_replica.resume_pending_outboxes_at_boot();
    runtime.reconcile_startup_demand();
    cloud_host.spawn(shutdown_rx.clone());
    crate::explainer_follow_ups::spawn(Arc::clone(&rpc_state), shutdown_rx);
    spawn_relay_supervisor_tracked(
        Arc::clone(&router),
        RelayTimingConfig::default(),
        relay_token.clone(),
        &tracker,
    );

    // Log only the loopback origin and socket path, never the local owner secret or workbench URL.
    tracing::info!(
        host = %holder.host,
        pid = holder.pid,
        version = %options.app_version,
        origin = %owner_info.origin,
        socket = %socket_path.display(),
        managed = options.managed,
        "Host daemon started"
    );
    tracing::info!("Listening at {}", owner_info.origin);
    StartOutcome::Started(Box::new(RunningDaemon {
        origin: owner_info.origin,
        workbench_url,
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
        loopback_token,
        relay_token,
        tracker,
        router,
        shutdown_tx,
        loopback: Some(loopback),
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
pub fn supervise_non_core_stores(state_dir: &Path, supervision: &SupervisionRegistry) {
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
}

/// Records a managed startup failure and waits the ADR-0068 exponential backoff delay
/// (interruptible immediately by `shutdown`).
pub async fn record_failure_and_backoff(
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
        _ = tokio::time::sleep(Duration::from_millis(wait_ms)) => {}
        _ = shutdown.wait_for(|&v| v) => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
