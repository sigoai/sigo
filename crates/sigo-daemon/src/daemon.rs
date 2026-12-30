//! Resident Host daemon lifecycle orchestrator (ADR-0062, ADR-0068, ADR-0072).

use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;

#[cfg(unix)]
use sigo_platform::fd::InheritableFd;
mod rpc;
pub use sigo_environment::{RestartError, RestartReceipt};
use sigo_store::maintenance::Database;
use sigo_store::{AcquireOutcome, HolderRecord, InstanceLock, SchemaPlan};
#[cfg(test)]
use sigo_types::error::DomainError;
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::access_ports::daemon_access;
use crate::drain::{DrainConfig, DrainDeadline};
use crate::handoff::{
    ENV_HANDOFF_PATH, HANDOFF_FORMAT_VERSION, HandoffEnvelope, take_handoff_file,
    write_handoff_file,
};
use crate::inbox_wiring::InboxStack;
use crate::rpc_router::DaemonRouter;
use crate::rpc_server::HostRuntime;
use crate::rpc_server::{
    ListenerStartMode, LocalRpcListener, RestartRequest, start_local_rpc_listener_with_token,
};
use crate::streams::TerminalStreamManager;
use sigo_environment::AccountLinker;
use sigo_environment::CoreConfig;
use sigo_environment::CoreManager;
use sigo_notifications::NotificationsManager;
use sigo_relay_host::CloudHostReporter;
use sigo_relay_host::{RelayState, RelaySupervisor};
use sigo_runtime_supervisor::{RuntimeSupervisor, RuntimeSupervisorConfig};
use sigo_workspace_replica::{
    ReplicaCredentialPort, StoredReplicaCredential, WorkspaceReplicaManager,
};

/// Callback injected by the `sigo` binary so the daemon can read stored credentials lazily.
pub type ReplicaCredentialReader = Arc<
    dyn Fn(&str) -> sigo_types::BoxFuture<'static, Option<StoredReplicaCredential>> + Send + Sync,
>;
use sigo_conversations::{resolve_agy_home, resolve_claude_home};
use sigo_host_state::{DaemonExitClass, DegradedCode, SupervisionRegistry, record_startup_serving};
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
/// A corrupt non-core store degrades ONLY its module (`DegradedCode::StoreDegraded`)
/// and never terminates the Host daemon (ADR-0068, ADR-0072).
pub(crate) const SUPERVISED_NON_CORE_STORES: &[(&str, Database)] = &[
    ("bots_store", Database::Bots),
    ("daemon_store", Database::DaemonState),
    ("workspace_replica", Database::WorkspaceReplica),
];

/// A database that the Host daemon opens itself, and the module that is degraded without it.
#[derive(Clone, Copy)]
pub(crate) struct OwnedStore {
    pub module: &'static str,
    database: Database,
    pub plan: SchemaPlan,
}

pub(crate) fn owned_stores() -> [OwnedStore; 6] {
    let store = |module, database, plan| OwnedStore {
        module,
        database,
        plan,
    };
    [
        store(
            "access_store",
            Database::Access,
            *sigo_access::schema_plan(),
        ),
        store(
            "environment_store",
            Database::Environment,
            sigo_environment_store::ENVIRONMENT_SCHEMA_PLAN,
        ),
        store(
            "explainer_outbox",
            Database::ExplainerOutbox,
            sigo_explainers::OUTBOX_SCHEMA_PLAN,
        ),
        store(
            sigo_inbox::INBOX_MARKS_MODULE,
            Database::Inbox,
            sigo_inbox::schema_plan(),
        ),
        store(
            "notifications_store",
            Database::Notifications,
            *sigo_notifications::schema_plan(),
        ),
        store(
            "workspace_replica",
            Database::WorkspaceReplica,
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
    pub remote_updater: Option<sigo_peer_environment::RemoteUpdater>,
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
    relay: RelaySupervisor,
    tracker: TaskTracker,
    router: Arc<DaemonRouter>,
    background: CancellationToken,
    rpc_listener: Option<LocalRpcListener>,
    instance_lock: Option<InstanceLock>,
    restart_rx: mpsc::Receiver<RestartRequest>,
}

impl RunningDaemon {
    /// Start the background loops only after serving health and the local listener are ready.
    async fn start_background(
        router: &DaemonRouter,
        inbox: &InboxStack,
        streams: &TerminalStreamManager,
        workspace: &WorkspaceReplicaManager,
        cloud: &CloudHostReporter,
        tracker: &TaskTracker,
        background: &CancellationToken,
    ) {
        let host = router.host();
        supervise_non_core_stores(&host.state_dir, &host.supervision).await;
        let access = &host.access;
        access.migrate_legacy_if_existing();
        inbox.agents.spawn(background.clone());
        if crate::relay::has_linked_devices(&host.state_dir).await
            || sigo_runtime_supervisor::has_configured_work(&host.state_dir)
        {
            inbox.agents.ensure_started();
        }
        inbox
            .marks
            .spawn_loop(inbox.agents.clone(), background.clone());
        inbox.notifications.spawn_loop(background.clone());
        workspace.resume_pending_outboxes_at_boot();
        host.runtime.reconcile_startup_demand().await;
        tracker.spawn(sigo_runtime_supervisor::rotate_snapshot_keys(
            access.clone(),
            host.runtime.clone(),
            host.state_dir.clone(),
            background.clone(),
        ));
        cloud.spawn();
        crate::session_prompts::spawn(
            tracker,
            inbox.agents.clone(),
            streams.clone(),
            crate::session_prompts::PromptHomes {
                claude: resolve_claude_home(),
                agy: resolve_agy_home(),
            },
            background.clone(),
        );
        router
            .explainers
            .spawn_follow_ups(tracker, background.clone());
    }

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
        reply: Option<tokio::sync::oneshot::Sender<Result<RestartReceipt, RestartError>>>,
    ) -> Result<RestartReceipt, RestartError> {
        self.perform_planned_restart_with_config(next_executable, reply, DrainConfig::from_env())
            .await
    }

    /// Planned restart with an explicit drain configuration (virtual-time simulations).
    #[cfg(unix)]
    pub async fn perform_planned_restart_with_config(
        mut self,
        next_executable: Option<String>,
        reply: Option<tokio::sync::oneshot::Sender<Result<RestartReceipt, RestartError>>>,
        drain_config: DrainConfig,
    ) -> Result<RestartReceipt, RestartError> {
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
        self.relay.stop();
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
        self.background.cancel();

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
            daemon_id: self.streams.daemon_id().into_inner(),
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
        self.inbox.marks().close().await;
        if let Some(outbox) = &self.router.host().explainer_outbox {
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

        let response = RestartReceipt {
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
        self.relay.stop();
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
        self.background.cancel();

        self.streams.close_all().await;
        self.router.close_peer_environment().await;
        self.runtime.shutdown().await;
        self.workspace_replica.shutdown().await;
        self.notifications.shutdown().await;
        self.inbox.marks().close().await;
        if let Some(outbox) = &self.router.host().explainer_outbox {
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
        _ => sigo_platform::process::current_executable()
            .map_err(|err| RestartError::CurrentExecutable(Arc::new(err))),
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
    start_daemon_speaking(options, rpc::supported_protocol_versions()).await
}

/// Starts a Host daemon that negotiates `protocol_versions` instead of those of this build, to
/// stand in for a computer that runs another version.
#[doc(hidden)]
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
    let daemon_token = CancellationToken::new();
    let background = daemon_token.child_token();
    // The daemon can perform only one restart. Reject concurrent requests
    // while the first request is waiting for the supervisor.
    let (restart_tx, restart_rx) = mpsc::channel(1);
    let core_manager = CoreManager::new(
        options.state_dir.clone(),
        &options.core_config,
        supervision.clone(),
    );
    core_manager.restore_selection().await;
    let account_linker = AccountLinker::new(
        options.state_dir.clone(),
        relay_state.clone(),
        background.clone(),
    );
    let streams = TerminalStreamManager::with_services(
        options.state_dir.clone(),
        options.core_config.clone(),
        core_manager,
        account_linker,
        &background,
    );
    let workspace_replica = crate::new_workspace_replica_manager(
        &options.state_dir,
        options
            .replica_credential_reader
            .clone()
            .map(|provider| -> Arc<dyn ReplicaCredentialPort> { Arc::new(provider) }),
        &background,
    );
    let tracker = TaskTracker::new();
    // The outbox and Environment identity use separate databases. Let their migrations
    // proceed together while keeping both ready before any requests reach the router.
    let (explainer_outbox, environment_id) = tokio::join!(
        start_outbox(
            &options.state_dir,
            options.replica_credential_reader,
            &streams,
            &relay_state,
            &background,
        ),
        streams.local_environment_id(),
    );
    let runtime = RuntimeSupervisor::with_live_preview_access(
        RuntimeSupervisorConfig::from_env(options.state_dir.clone(), environment_id.clone()),
        supervision.clone(),
        access.clone(),
        daemon_token.child_token(),
        Arc::new(crate::workspace_replica_wiring::WorkspaceWork(
            workspace_replica.clone(),
        )),
    );
    let (origin, listener_mode) = tokio::join!(
        inbox_origin(&options.state_dir),
        listener_mode(&streams, handoff.as_ref()),
    );
    let mut bot_push = runtime.bot_push();
    let loans_shown = Arc::new(tokio::sync::Notify::new());
    let bots_changed = std::mem::replace(&mut bot_push.changed, Arc::clone(&loans_shown));
    let inbox_stack = crate::inbox_wiring::wire_inbox_default(
        environment_id.clone(),
        origin,
        &options.state_dir,
        &streams,
        supervision.clone(),
        options.inbox_snooze_ms,
        access.clone(),
        background.clone(),
        tracker.clone(),
        Some(bot_push),
    );
    tracker.spawn(crate::inbox_wiring::follow_loans(
        inbox_stack.agents.clone(),
        runtime.clone(),
        bots_changed,
        loans_shown,
        background.clone(),
    ));
    inbox_stack.inbox.marks().initialize().await;
    let allow_remote_writes = std::env::var("SIGO_ALLOW_REMOTE_WRITES").map_or(true, |v| v == "1");
    let cloud_host = CloudHostReporter::from_env(
        sigo_environment_store::EnvironmentStore::new(&options.state_dir),
        runtime.clone(),
        &background,
    );

    // Register services from the handles they consume, before opening local admission.
    let host = HostRuntime {
        state_dir: options.state_dir.clone(),
        relay_state: relay_state.clone(),
        supervision: supervision.clone(),
        access,
        inbox: inbox_stack.inbox.clone(),
        runtime: runtime.clone(),
        explainer_outbox,
    };
    let peer = sigo_peer_environment::Config::new(options.state_dir.clone(), tracker.clone())
        .with_app_version(options.app_version.clone())
        .with_features(daemon_features(options.remote_updater.is_some()))
        .with_remote_updater(options.remote_updater)
        .with_allow_remote_writes(allow_remote_writes)
        .with_shutdown(daemon_token.child_token());
    let environment = environment_dependencies(
        &host,
        &streams,
        &inbox_stack,
        &holder,
        &peer,
        protocol_versions,
        Some(restart_tx),
    );
    let router = Arc::new(DaemonRouter::assemble(
        host,
        &streams,
        &inbox_stack,
        environment_id,
        environment,
        peer,
        workspace_replica.clone(),
    ));
    let unix_listener_token = daemon_token.child_token();

    let rpc_listener = match start_local_rpc_listener_with_token(
        Arc::clone(&router),
        &unix_listener_token,
        &tracker,
        listener_mode,
    ) {
        Ok(listener) => listener,
        Err(err) => {
            daemon_token.cancel();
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

    RunningDaemon::start_background(
        &router,
        &inbox_stack,
        &streams,
        &workspace_replica,
        &cloud_host,
        &tracker,
        &background,
    )
    .await;
    let relay = crate::relay::host(Arc::clone(&router)).start(&daemon_token);
    tracker.spawn(relay.drained());
    let daemon = RunningDaemon {
        socket_path,
        holder,
        core_config: options.core_config,
        supervision,
        relay_state,
        streams,
        agents: inbox_stack.agents,
        inbox: inbox_stack.inbox,
        notifications: inbox_stack.notifications,
        workspace_replica,
        runtime,
        cloud_host,
        state_dir: options.state_dir,
        daemon_token,
        relay,
        tracker,
        router,
        background,
        rpc_listener: Some(rpc_listener),
        instance_lock: Some(instance_lock),
        restart_rx,
    };
    tracing::info!(
        host = %daemon.holder.host,
        pid = daemon.holder.pid,
        version = %options.app_version,
        socket = %daemon.socket_path.display(),
        managed = options.managed,
        "Host daemon started"
    );
    tracing::info!("Listening on {}", daemon.socket_path.display());
    DaemonRestartOutcome::Started(Box::new(daemon))
}

#[cfg(unix)]
async fn listener_mode(
    streams: &TerminalStreamManager,
    handoff: Option<&HandoffEnvelope>,
) -> ListenerStartMode {
    let Some(env) = handoff else {
        return ListenerStartMode::Fresh;
    };
    // Adopt live streams and resume rings before accepting clients on the inherited fd.
    streams.adopt_handoff(env).await;
    match u32::try_from(env.listener_fd) {
        Ok(fd) => ListenerStartMode::InheritedFd {
            fd,
            socket_path: PathBuf::from(&env.socket_path),
        },
        Err(_) => ListenerStartMode::AtomicGenerationSwap,
    }
}

#[cfg(not(unix))]
async fn listener_mode(
    _streams: &TerminalStreamManager,
    _handoff: Option<&HandoffEnvelope>,
) -> ListenerStartMode {
    ListenerStartMode::Fresh
}

pub(crate) fn environment_dependencies(
    host: &HostRuntime,
    streams: &TerminalStreamManager,
    inbox: &InboxStack,
    holder: &HolderRecord,
    peer: &sigo_peer_environment::Config,
    protocol_versions: &'static [u32],
    restart_tx: Option<mpsc::Sender<RestartRequest>>,
) -> sigo_environment::EnvironmentDeps {
    sigo_environment::EnvironmentDeps {
        offline_access: sigo_access::OfflineAccess::new(sigo_access::Config::new(&host.state_dir)),
        state_dir: host.state_dir.clone(),
        app_version: peer.app_version.clone(),
        host: holder.host.clone(),
        pid: u64::from(holder.pid),
        started_at_ms: holder.started_at,
        protocol_versions,
        features: peer.features.clone(),
        workbench_origin: peer.workbench_origin.clone(),
        relay_state: host.relay_state.clone(),
        supervision: host.supervision.clone(),
        streams: streams.stream_handle(),
        core_manager: streams.core_manager().clone(),
        environment_projection: streams.environment_projection().clone(),
        operation_approvals: inbox.operation_approvals.clone(),
        restart_tx,
        allow_remote_writes: peer.allow_remote_writes,
        agents: inbox.agents.clone(),
        activity: host.runtime.activity(),
        updates: sigo_environment::ComputerUpdates::new(&host.state_dir),
    }
}

fn daemon_features(has_remote_updater: bool) -> Vec<String> {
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
    if has_remote_updater {
        features.push(sigo_peer_environment::REMOTE_RUNTIME_UPDATE_FEATURE.to_owned());
    }
    features
}

async fn inbox_origin(state_dir: &Path) -> String {
    sigo_environment_store::EnvironmentStore::new(state_dir)
        .computer_name()
        .await
}

async fn start_outbox(
    state_dir: &Path,
    credential: Option<ReplicaCredentialProvider>,
    streams: &TerminalStreamManager,
    relay_state: &RelayState,
    shutdown_rx: &CancellationToken,
) -> Option<sigo_explainers::ExplainerOutbox> {
    let projection = streams.environment_projection().clone();
    let credential = credential.map(|reader| -> sigo_explainers::CredentialReader {
        Arc::new(move |service| {
            let read = (reader.0)(service);
            Box::pin(async move {
                read.await
                    .filter(|credential| credential.receipt_id.is_some())
                    .map(|credential| sigo_explainers::PublicationCredential {
                        account_id: credential.account_id,
                        bearer: credential.bearer,
                    })
            })
        })
    });
    sigo_explainers::ExplainerOutbox::start(
        sigo_environment_store::EnvironmentStore::new(state_dir),
        credential,
        shutdown_rx.clone(),
        relay_state.link_generation(),
        Arc::new(move |ready| {
            projection.announce_explainer_ready(sigo_workbench::EnvironmentExplainerReady {
                explainer_id: ready.explainer_id,
                version: ready.version,
                title: ready.title,
                core_id: ready.core_id,
                terminal_id: ready.terminal_id,
                published_at_ms: ready.published_at_ms,
                has_thumbnail: ready.has_thumbnail,
            });
        }),
    )
    .await
    .ok()
}

/// Validates existing non-core SQLite stores under per-module supervision.
///
/// Uses ADR-0068 read-write + `PRAGMA query_only = ON` so closed WAL databases without `-wal`/`-shm`
/// sidecars pass cleanly, while corrupt non-core stores degrade only their own module without
/// terminating the daemon.
pub(crate) async fn supervise_non_core_stores(state_dir: &Path, supervision: &SupervisionRegistry) {
    let stores = owned_stores().map(|store| (store.module, store.database, store.plan));
    crate::supervision::verify_stores(
        supervision,
        DegradedCode::StoreDegraded,
        state_dir,
        SUPERVISED_NON_CORE_STORES,
        stores,
    )
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn migration_drift_is_reported_with_a_command_that_keeps_the_data() {
        let dir = std::env::temp_dir().join(format!("sigo-daemon-drift-{}", uuid::Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        for OwnedStore { database, plan, .. } in owned_stores() {
            let file = database.filename();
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
        let relay_error = sigo_environment_store::EnvironmentStore::new(&dir)
            .read_link_snapshot()
            .await
            .unwrap_err();
        let drift = relay_error
            .migration_drift()
            .expect("the Relay must reject an unknown Environment schema");
        assert!(drift.recovery_action().contains("environment.sqlite.drift"));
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
