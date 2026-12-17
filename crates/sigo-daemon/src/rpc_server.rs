//! Local Unix domain socket listener running plaintext `sigo-channel` mux + Protobuf RPCs +
//! dedicated raw revision 7 terminal records streams (ADR-0072).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
#[cfg(unix)]
use sigo_platform::fd::adopt_inherited_fd;
use sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS;
use sigo_protocol::environment::v1::{DaemonDescriptor, PrepareRestartResponse};
use sigo_protocol::terminals::v1::{
    AgentService, ExecProgramRequest, ExecProgramResponse, ListAgentsRequest, ListAgentsResponse,
    ReplyAgentRequest, ReplyAgentResponse, SendInputRequest, SendInputResponse, StopAgentRequest,
    StopAgentResponse, TerminalService, WaitAgentRequest, WaitAgentResponse,
};
use sigo_rpc::{ResponseSink, StatusCode, Trailer};
use sigo_types::error::codes;
use tokio::net::UnixListener;
use tokio::sync::{mpsc, oneshot, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::access::{AccessManager, SessionCaller};
use crate::agents::inbox_service::InboxService;
use crate::agents::projection::AgentProjectionManager;
use crate::core_probe::CoreConfig;
use crate::daemon::RestartError;
use crate::files::FilesManager;
#[cfg(unix)]
use crate::handoff::bind_atomic_generation_socket;
use crate::layout::LayoutManager;
use crate::notifications::NotificationsManager;
use crate::operation_approvals::{
    ApprovalExecutionOutcome, OperationApprovalFacts, OperationApprovals,
};
use crate::paths::{SocketPermissionError, ensure_private_socket_dir, resolve_socket_endpoint};
use crate::peer::{PeerCredentials, identify_unix_peer};
use crate::relay_link::{RelayState, read_environment_snapshot};
use crate::rpc_auth::{DaemonAuthorizer, LocalOwnerCtx};
use crate::rpc_router::DaemonRouter;
use crate::runtime_supervisor::RuntimeSupervisor;
use crate::streams::TerminalStreamManager;
use crate::supervisor::SupervisionRegistry;
use crate::terminal_directory::TerminalDirectoryManager;
use crate::workspace_replica::WorkspaceReplicaManager;
use crate::worktree::WorktreeManager;

/// Request sent to the daemon supervisor to initiate a planned seamless restart handoff.
pub struct RestartRequest {
    pub next_executable: Option<String>,
    pub reply: oneshot::Sender<Result<PrepareRestartResponse, RestartError>>,
}

/// Shared immutable + live state served by `EnvironmentService` and `TerminalService` handlers.
#[derive(Clone)]
pub struct DaemonRpcState {
    pub state_dir: PathBuf,
    pub app_version: String,
    pub host: String,
    pub pid: u64,
    pub started_at_ms: i64,
    pub features: Vec<String>,
    pub workbench_origin: String,
    pub core_config: CoreConfig,
    pub relay_state: RelayState,
    pub supervision: SupervisionRegistry,
    pub access: AccessManager,
    pub files: FilesManager,
    pub streams: TerminalStreamManager,
    pub agents: AgentProjectionManager,
    pub inbox: InboxService,
    pub operation_approvals: OperationApprovals,
    pub notifications: NotificationsManager,
    pub layout: LayoutManager,
    pub terminal_directory: TerminalDirectoryManager,
    pub worktree: WorktreeManager,
    pub workspace_replica: WorkspaceReplicaManager,
    pub runtime: RuntimeSupervisor,
    pub restart_tx: Option<mpsc::UnboundedSender<RestartRequest>>,
    pub allow_remote_writes: bool,
    /// Directory where Claude Code keeps its sessions and transcripts.
    pub claude_home: PathBuf,
}

impl DaemonRpcState {
    pub fn environment_id(&self) -> String {
        read_environment_snapshot(&self.state_dir)
            .ok()
            .flatten()
            .map(|s| s.environment_id)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| self.streams.local_environment_id())
    }

    pub fn descriptor(&self) -> DaemonDescriptor {
        let environment_id = self.environment_id();
        DaemonDescriptor {
            environment_id,
            app_version: self.app_version.clone(),
            protocol_versions: SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
            features: self.features.clone(),
            pid: self.pid,
            started_at_ms: self.started_at_ms,
            host: self.host.clone(),
        }
    }
}

/// Handle that cancels and drains active local Unix client sessions after a planned restart
/// handoff has flushed its `PrepareRestartResponse`.
pub struct LocalClientsDrain {
    clients_token: CancellationToken,
    tracker: TaskTracker,
}

impl LocalClientsDrain {
    /// Cancels every active Unix client session and waits for all session tasks to exit.
    pub async fn drain(self) {
        self.clients_token.cancel();
        self.tracker.close();
        self.tracker.wait().await;
    }
}

/// Active local Unix socket server handle.
///
/// Supports either normal shutdown (unlinking the socket file) or planned restart handoff
/// (`stop_and_take_listener()`, keeping the bound socket and returning the live listener fd).
pub struct LocalRpcListener {
    socket_path: PathBuf,
    generation_socket_path: Option<PathBuf>,
    accept_token: CancellationToken,
    clients_token: CancellationToken,
    tracker: TaskTracker,
    task: tokio::task::JoinHandle<Option<std::os::unix::net::UnixListener>>,
}

impl LocalRpcListener {
    pub fn socket_path(&self) -> &Path {
        &self.socket_path
    }

    /// Gracefully stops accepting new connections, cancels active client sessions, waits for all
    /// tracked tasks to finish, and unlinks the local socket file.
    pub async fn stop(self) {
        self.accept_token.cancel();
        self.clients_token.cancel();
        let _ = self.task.await;
        self.tracker.close();
        self.tracker.wait().await;
        let _ = fs::remove_file(&self.socket_path);
        if let Some(gen_path) = self.generation_socket_path {
            let _ = fs::remove_file(gen_path);
        }
    }

    /// Stops accepting new connections WITHOUT unlinking the socket file, returning the live
    /// `std::os::unix::net::UnixListener` for fd inheritance across planned restart AND a drain
    /// handle to close remaining old client sessions once the replacement daemon is listening.
    #[cfg(unix)]
    pub async fn stop_and_take_listener(
        self,
    ) -> (
        Option<std::os::unix::net::UnixListener>,
        LocalClientsDrain,
        PathBuf,
    ) {
        self.accept_token.cancel();
        let listener = self.task.await.ok().flatten();
        (
            listener,
            LocalClientsDrain {
                clients_token: self.clients_token,
                tracker: self.tracker,
            },
            self.socket_path,
        )
    }
}

/// How the local RPC Unix listener should be acquired at daemon startup.
#[derive(Debug, Clone)]
pub enum ListenerStartMode {
    /// Normal bind (replaces any stale socket file).
    Fresh,
    /// Adopt an inherited listening socket fd from a planned restart handoff.
    #[cfg(unix)]
    InheritedFd { fd: u32, socket_path: PathBuf },
    /// Bind a new generation socket and atomically swap a symlink over the stable socket path.
    #[cfg(unix)]
    AtomicGenerationSwap,
}

/// Binds (or adopts) the owner-only local Unix socket (`0600` in a `0700` directory) and starts
/// serving `EnvironmentService/*`, `TerminalService/*`, and raw revision 7 terminal records streams.
pub fn start_local_rpc_listener(
    router: Arc<DaemonRouter>,
    shutdown: watch::Receiver<bool>,
) -> Result<LocalRpcListener, SocketPermissionError> {
    start_local_rpc_listener_with_mode(router, shutdown, ListenerStartMode::Fresh)
}

pub fn start_local_rpc_listener_with_mode(
    router: Arc<DaemonRouter>,
    mut shutdown: watch::Receiver<bool>,
    mode: ListenerStartMode,
) -> Result<LocalRpcListener, SocketPermissionError> {
    let subsystem_token = CancellationToken::new();
    let listener = start_local_rpc_listener_with_token(
        router,
        subsystem_token.clone(),
        &TaskTracker::new(),
        mode,
    )?;
    let bridge_token = subsystem_token;
    let bridge_accept = listener.accept_token.clone();
    listener.tracker.spawn(async move {
        tokio::select! {
            biased;
            () = bridge_accept.cancelled() => {}
            _ = shutdown.wait_for(|&v| v) => {
                bridge_token.cancel();
            }
        }
    });
    Ok(listener)
}

/// Binds (or adopts) the owner-only local Unix socket (`0600` in a `0700` directory) under
/// `subsystem_token` (`daemon_token -> unix_subsystem_token -> session_token -> rpc_call_token`)
/// and tracks its accept loop and client sessions in `parent_tracker` as well as its own tracker.
pub fn start_local_rpc_listener_with_token(
    router: Arc<DaemonRouter>,
    subsystem_token: CancellationToken,
    parent_tracker: &TaskTracker,
    mode: ListenerStartMode,
) -> Result<LocalRpcListener, SocketPermissionError> {
    let endpoint = resolve_socket_endpoint(&router.state().state_dir)?;
    let Some(parent) = endpoint.path.parent() else {
        return Err(SocketPermissionError::Missing);
    };
    ensure_private_socket_dir(parent)?;

    let (listener, socket_path, generation_socket_path) = match mode {
        #[cfg(unix)]
        ListenerStartMode::InheritedFd { fd, socket_path } => {
            let std_listener = std::os::unix::net::UnixListener::from(adopt_inherited_fd(fd)?);
            std_listener.set_nonblocking(true)?;
            let tokio_listener = UnixListener::from_std(std_listener)?;
            let resolved = if socket_path.as_os_str().is_empty() {
                endpoint.path
            } else {
                socket_path
            };
            (tokio_listener, resolved, None)
        }
        #[cfg(unix)]
        ListenerStartMode::AtomicGenerationSwap => {
            let (std_listener, gen_path) = bind_atomic_generation_socket(&endpoint.path)?;
            std_listener.set_nonblocking(true)?;
            let tokio_listener = UnixListener::from_std(std_listener)?;
            (tokio_listener, endpoint.path, Some(gen_path))
        }
        ListenerStartMode::Fresh => {
            // Remove any stale socket file left by an earlier crashed process (refuse non-socket entries).
            if let Ok(meta) = fs::symlink_metadata(&endpoint.path) {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::FileTypeExt;
                    if meta.file_type().is_socket() || meta.file_type().is_symlink() {
                        let _ = fs::remove_file(&endpoint.path);
                    } else {
                        return Err(SocketPermissionError::UnexpectedFile {
                            path: endpoint.path,
                        });
                    }
                }
            }
            let listener = UnixListener::bind(&endpoint.path)?;
            #[cfg(unix)]
            fs::set_permissions(&endpoint.path, fs::Permissions::from_mode(0o600))?;
            (listener, endpoint.path, None)
        }
    };

    let accept_token = subsystem_token.child_token();
    let clients_token = subsystem_token.child_token();
    let tracker = TaskTracker::new();

    let loop_accept_token = accept_token.clone();
    let loop_clients_token = clients_token.clone();
    let loop_tracker = tracker.clone();
    let loop_parent = parent_tracker.clone();
    let task = tracker.spawn(parent_tracker.track_future(async move {
        loop {
            tokio::select! {
                biased;
                () = loop_accept_token.cancelled() => break,
                accepted = listener.accept() => {
                    let Ok((stream, _)) = accepted else {
                        break;
                    };
                    let router = Arc::clone(&router);
                    let session_token = loop_clients_token.child_token();
                    loop_tracker.spawn(loop_parent.track_future(async move {
                        handle_unix_connection(stream, router, session_token).await;
                    }));
                }
            }
        }
        listener.into_std().ok()
    }));

    Ok(LocalRpcListener {
        socket_path,
        generation_socket_path,
        accept_token,
        clients_token,
        tracker,
        task,
    })
}

async fn handle_unix_connection(
    stream: tokio::net::UnixStream,
    router: Arc<DaemonRouter>,
    session_token: CancellationToken,
) {
    let peer = match identify_unix_peer(&stream) {
        Ok(peer) => peer,
        Err(_) => return,
    };

    let Ok(session) =
        MuxSession::open_local_unix(stream, SessionRole::Responder, SessionOptions::default())
    else {
        return;
    };
    serve_authenticated_mux_session_with_token(session, router, peer, session_token, false).await;
}

/// Runs the shared `EnvironmentService`, `EnvironmentStreamService`, `TerminalService`, `InboxService`,
/// and raw revision 7 terminal records dispatcher over an already-authenticated `MuxSession` (used by
/// both the local Unix socket listener and the loopback WebSocket mux gateway).
pub async fn serve_authenticated_mux_session(
    session: MuxSession,
    router: Arc<DaemonRouter>,
    peer: PeerCredentials,
    close_clients_rx: &mut watch::Receiver<bool>,
) {
    serve_authenticated_mux_session_with_options(session, router, peer, close_clients_rx, false)
        .await;
}

/// Variant of [`serve_authenticated_mux_session`] that optionally opens a server-initiated
/// early-subscribe `InboxService/StreamInbox` push stream (even stream ID) immediately upon
/// session establishment (ADR-0066, ADR-0072).
pub async fn serve_authenticated_mux_session_with_options(
    session: MuxSession,
    router: Arc<DaemonRouter>,
    peer: PeerCredentials,
    close_clients_rx: &mut watch::Receiver<bool>,
    early_inbox: bool,
) {
    let session_token = CancellationToken::new();
    let mut serve = std::pin::pin!(serve_authenticated_mux_session_with_token(
        session,
        router,
        peer,
        session_token.clone(),
        early_inbox,
    ));
    let mut close_forwarded = false;
    loop {
        tokio::select! {
            () = &mut serve => break,
            _ = close_clients_rx.wait_for(|&v| v), if !close_forwarded => {
                close_forwarded = true;
                session_token.cancel();
            }
        }
    }
}

/// Serves an authenticated local/loopback `MuxSession` inside an owned [`TaskTracker`] bound to
/// `session_token` (`subsystem_token -> session_token -> rpc_call_token`).
pub async fn serve_authenticated_mux_session_with_token(
    session: MuxSession,
    router: Arc<DaemonRouter>,
    peer: PeerCredentials,
    session_token: CancellationToken,
    early_inbox: bool,
) {
    let state = Arc::clone(router.state());
    let session_tracker = TaskTracker::new();

    if early_inbox && peer.is_local_owner {
        let _ =
            state
                .inbox
                .spawn_early_subscribe(&session, &session_tracker, session_token.clone());
    }

    let dispatch_caller = Arc::new(SessionCaller::Local(peer));
    let mut cancelled_by_token = false;
    loop {
        tokio::select! {
            biased;
            () = session_token.cancelled() => {
                cancelled_by_token = true;
                break;
            }
            _ = session.closed() => break,
            accepted = session.accept_stream() => {
                let Some(mux_stream) = accepted else {
                    break;
                };
                let router = Arc::clone(&router);
                let caller = Arc::clone(&dispatch_caller);
                let call_parent = session_token.clone();
                session_tracker.spawn(async move {
                    router
                        .dispatch_stream_with_token(mux_stream, &caller, &call_parent)
                        .await;
                });
            }
        }
    }

    session_token.cancel();
    if cancelled_by_token {
        session.close("daemon restarting");
    }
    session_tracker.close();
    session_tracker.wait().await;
}

/// Generated `sigo.terminals.v1.TerminalService` implementation (ADR-0081).
pub struct TerminalRpcService {
    state: Arc<DaemonRpcState>,
}

impl TerminalRpcService {
    pub fn new(state: Arc<DaemonRpcState>) -> Self {
        Self { state }
    }
}

impl TerminalService<DaemonAuthorizer> for TerminalRpcService {
    async fn send_input(
        &self,
        caller: LocalOwnerCtx,
        request: SendInputRequest,
    ) -> Result<SendInputResponse, Trailer> {
        let state = &self.state;
        let is_machine = match request.reference.as_ref() {
            Some(r) => {
                state
                    .streams
                    .is_machine_target(&r.core_id, &r.terminal_id)
                    .await
            }
            None => false,
        };
        if is_machine {
            if !state.allow_remote_writes {
                return Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    codes::REMOTE_WRITE_DISABLED,
                    "Cross-Computer writes are disabled by the Computer service.",
                ));
            }
            let target_label = request
                .reference
                .as_ref()
                .map(|r| format!("{}/{}/{}", r.environment_id, r.core_id, r.terminal_id))
                .unwrap_or_else(|| "Terminal".to_owned());
            let facts = OperationApprovalFacts {
                action: "terminal send".to_owned(),
                target: target_label,
            };
            let immediate_state = Arc::clone(state);
            let immediate_req = request.clone();
            let deferred_state = Arc::clone(state);
            let deferred_req = request;
            state
                .operation_approvals
                .admit(
                    caller.peer(),
                    facts,
                    move || async move { immediate_state.streams.send_input(immediate_req).await },
                    move || async move {
                        let res: SendInputResponse =
                            deferred_state.streams.send_input(deferred_req).await;
                        if res.accepted {
                            ApprovalExecutionOutcome::Succeeded
                        } else if res.error_code == codes::OUTCOME_UNKNOWN {
                            ApprovalExecutionOutcome::OutcomeUnknown
                        } else {
                            ApprovalExecutionOutcome::Unavailable
                        }
                    },
                )
                .await
                .map_err(|err| err.into_trailer())
        } else {
            Ok(state.streams.send_input(request).await)
        }
    }

    async fn exec_program(
        &self,
        caller: LocalOwnerCtx,
        request: ExecProgramRequest,
    ) -> Result<ExecProgramResponse, Trailer> {
        let state = &self.state;
        let is_machine = match request.reference.as_ref() {
            Some(r) => {
                state
                    .streams
                    .is_machine_target(&r.core_id, &r.terminal_id)
                    .await
            }
            None => false,
        };
        if is_machine {
            if !state.allow_remote_writes {
                return Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    codes::REMOTE_WRITE_DISABLED,
                    "Cross-Computer writes are disabled by the Computer service.",
                ));
            }
            let target_label = request
                .reference
                .as_ref()
                .map(|r| format!("{}/{}/{}", r.environment_id, r.core_id, r.terminal_id))
                .unwrap_or_else(|| "Terminal".to_owned());
            let facts = OperationApprovalFacts {
                action: "terminal exec".to_owned(),
                target: target_label,
            };
            let immediate_state = Arc::clone(state);
            let immediate_req = request.clone();
            let deferred_state = Arc::clone(state);
            let deferred_req = request;
            state
                .operation_approvals
                .admit(
                    caller.peer(),
                    facts,
                    move || async move {
                        immediate_state.streams.exec_program(immediate_req).await
                    },
                    move || async move {
                        let res: ExecProgramResponse =
                            deferred_state.streams.exec_program(deferred_req).await;
                        if res.error_code.is_empty() {
                            ApprovalExecutionOutcome::Succeeded
                        } else if res.error_code == codes::OUTCOME_UNKNOWN {
                            ApprovalExecutionOutcome::OutcomeUnknown
                        } else {
                            ApprovalExecutionOutcome::Unavailable
                        }
                    },
                )
                .await
                .map_err(|err| err.into_trailer())
        } else {
            Ok(state.streams.exec_program(request).await)
        }
    }
}

/// Generated `sigo.terminals.v1.AgentService` implementation (ADR-0081).
pub struct AgentRpcService {
    state: Arc<DaemonRpcState>,
}

impl AgentRpcService {
    pub fn new(state: Arc<DaemonRpcState>) -> Self {
        Self { state }
    }
}

impl AgentService<DaemonAuthorizer> for AgentRpcService {
    async fn list_agents(
        &self,
        _caller: LocalOwnerCtx,
        _request: ListAgentsRequest,
    ) -> Result<ListAgentsResponse, Trailer> {
        Ok(self.state.agents.list_agents().await)
    }

    async fn wait_agent(
        &self,
        caller: LocalOwnerCtx,
        request: WaitAgentRequest,
        responses: ResponseSink<WaitAgentResponse>,
    ) -> Result<(), Trailer> {
        self.state
            .agents
            .wait_agent(request, responses, caller.call())
            .await
    }

    async fn reply_agent(
        &self,
        caller: LocalOwnerCtx,
        request: ReplyAgentRequest,
    ) -> Result<ReplyAgentResponse, Trailer> {
        let state = &self.state;
        let is_machine = match request.request.as_ref().and_then(|r| r.reference.as_ref()) {
            Some(r) => {
                state
                    .streams
                    .is_machine_target(&r.core_id, &r.terminal_id)
                    .await
            }
            None => false,
        };
        if is_machine {
            if !state.allow_remote_writes {
                return Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    codes::REMOTE_WRITE_DISABLED,
                    "Cross-Computer writes are disabled by the Computer service.",
                ));
            }
            let target_label = request
                .request
                .as_ref()
                .and_then(|r| r.reference.as_ref())
                .map(|r| format!("{} / {} / {}", r.environment_id, r.core_id, r.terminal_id))
                .unwrap_or_else(|| "Agent".to_owned());
            let facts = OperationApprovalFacts {
                action: "Reply to agent".to_owned(),
                target: target_label,
            };
            let immediate_state = Arc::clone(state);
            let immediate_req = request.clone();
            let deferred_state = Arc::clone(state);
            let deferred_req = request;
            state
                .operation_approvals
                .admit(
                    caller.peer(),
                    facts,
                    move || async move { immediate_state.agents.reply_agent(immediate_req).await },
                    move || async move {
                        let res: ReplyAgentResponse =
                            deferred_state.agents.reply_agent(deferred_req).await;
                        if res.status == "sent" {
                            ApprovalExecutionOutcome::Succeeded
                        } else if res.error_code == codes::OUTCOME_UNKNOWN {
                            ApprovalExecutionOutcome::OutcomeUnknown
                        } else {
                            ApprovalExecutionOutcome::Unavailable
                        }
                    },
                )
                .await
                .map_err(|err| err.into_trailer())
        } else {
            Ok(state.agents.reply_agent(request).await)
        }
    }

    async fn stop_agent(
        &self,
        caller: LocalOwnerCtx,
        request: StopAgentRequest,
    ) -> Result<StopAgentResponse, Trailer> {
        let state = &self.state;
        let is_machine = match request.reference.as_ref() {
            Some(r) => {
                state
                    .streams
                    .is_machine_target(&r.core_id, &r.terminal_id)
                    .await
            }
            None => false,
        };
        if is_machine {
            if !state.allow_remote_writes {
                return Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    codes::REMOTE_WRITE_DISABLED,
                    "Cross-Computer writes are disabled by the Computer service.",
                ));
            }
            let target_label = request
                .reference
                .as_ref()
                .map(|r| format!("{} / {} / {}", r.environment_id, r.core_id, r.terminal_id))
                .unwrap_or_else(|| "Agent".to_owned());
            let facts = OperationApprovalFacts {
                action: "Stop agent".to_owned(),
                target: target_label,
            };
            let immediate_state = Arc::clone(state);
            let immediate_req = request.clone();
            let deferred_state = Arc::clone(state);
            let deferred_req = request;
            state
                .operation_approvals
                .admit(
                    caller.peer(),
                    facts,
                    move || async move { immediate_state.agents.stop_agent(immediate_req).await },
                    move || async move {
                        let res: StopAgentResponse =
                            deferred_state.agents.stop_agent(deferred_req).await;
                        if res.stopped {
                            ApprovalExecutionOutcome::Succeeded
                        } else if res.error_code == codes::OUTCOME_UNKNOWN {
                            ApprovalExecutionOutcome::OutcomeUnknown
                        } else {
                            ApprovalExecutionOutcome::Unavailable
                        }
                    },
                )
                .await
                .map_err(|err| err.into_trailer())
        } else {
            Ok(state.agents.stop_agent(request).await)
        }
    }
}
