//! Local Unix domain socket listener running plaintext `sigo-channel` mux + Protobuf RPCs +
//! dedicated raw revision 7 terminal records streams (ADR-0072).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use serde::Deserialize;
use sigo_channel::error::MuxError;
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions, SessionRole};
#[cfg(unix)]
use sigo_platform::fd::adopt_inherited_fd;
use sigo_protocol::environment::v1::DaemonDescriptor;
use sigo_protocol::terminal::v1::{
    ExecProgramRequest, ExecProgramResponse, ListCatalogRequest, ListCatalogResponse,
    PrepareRestartRequest, PrepareRestartResponse, SendInputRequest, SendInputResponse,
    TerminalService,
};
use sigo_protocol::terminals::v1::{
    AgentService, ListAgentsRequest, ListAgentsResponse, ReplyAgentRequest, ReplyAgentResponse,
    StopAgentRequest, StopAgentResponse, WaitAgentRequest, WaitAgentResponse,
};
use sigo_protocol::{DOMAIN_CODE_REMOTE_WRITE_DISABLED, SUPPORTED_PROTOCOL_VERSIONS};
use sigo_rpc::{ResponseSink, RpcServer, StatusCode, Trailer};
use sigo_types::error::DomainError;
use tokio::net::UnixListener;
use tokio::sync::{mpsc, oneshot, watch};

use crate::access::{AccessManager, SessionCaller};
use crate::agents::inbox_service::InboxService;
use crate::agents::projection::AgentProjectionManager;
use crate::core_probe::CoreConfig;
use crate::daemon::RestartError;
use crate::files::FilesManager;
use crate::files::rpc::register_source_comparison_handlers;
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
use crate::rpc_auth::{DaemonAuthorizer, LocalOwnerCtx, WorkbenchCtx};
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

/// Active local Unix socket server handle.
///
/// Supports either normal shutdown (unlinking the socket file) or planned restart handoff
/// (`stop_and_take_listener()`, keeping the bound socket and returning the live listener fd).
pub struct LocalRpcListener {
    socket_path: PathBuf,
    generation_socket_path: Option<PathBuf>,
    stop_accept_tx: watch::Sender<bool>,
    close_clients_tx: watch::Sender<bool>,
    task: tokio::task::JoinHandle<Option<std::os::unix::net::UnixListener>>,
}

impl LocalRpcListener {
    pub fn socket_path(&self) -> &Path {
        &self.socket_path
    }

    /// Gracefully stops accepting new connections, closes active client sessions, and unlinks the
    /// local socket file.
    pub async fn stop(self) {
        let _ = self.stop_accept_tx.send(true);
        let _ = self.close_clients_tx.send(true);
        let _ = self.task.await;
        let _ = fs::remove_file(&self.socket_path);
        if let Some(gen_path) = self.generation_socket_path {
            let _ = fs::remove_file(gen_path);
        }
    }

    /// Stops accepting new connections WITHOUT unlinking the socket file, returning the live
    /// `std::os::unix::net::UnixListener` for fd inheritance across planned restart AND a trigger
    /// to close remaining old client sessions once the replacement daemon is listening.
    #[cfg(unix)]
    pub async fn stop_and_take_listener(
        self,
    ) -> (
        Option<std::os::unix::net::UnixListener>,
        watch::Sender<bool>,
        PathBuf,
    ) {
        let _ = self.stop_accept_tx.send(true);
        let listener = self.task.await.ok().flatten();
        (listener, self.close_clients_tx, self.socket_path)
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
    shutdown: watch::Receiver<bool>,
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

    let (stop_accept_tx, mut stop_accept_rx) = watch::channel(false);
    let (close_clients_tx, close_clients_rx) = watch::channel(false);

    let task = tokio::spawn(async move {
        let mut shutdown = shutdown;
        loop {
            tokio::select! {
                accepted = listener.accept() => {
                    let Ok((stream, _)) = accepted else {
                        break;
                    };
                    let router = Arc::clone(&router);
                    let mut client_close_rx = close_clients_rx.clone();
                    tokio::spawn(async move {
                        handle_unix_connection(stream, router, &mut client_close_rx).await;
                    });
                }
                _ = stop_accept_rx.wait_for(|&v| v) => break,
                _ = shutdown.wait_for(|&v| v) => break,
            }
        }
        listener.into_std().ok()
    });

    Ok(LocalRpcListener {
        socket_path,
        generation_socket_path,
        stop_accept_tx,
        close_clients_tx,
        task,
    })
}

async fn handle_unix_connection(
    stream: tokio::net::UnixStream,
    router: Arc<DaemonRouter>,
    close_clients_rx: &mut watch::Receiver<bool>,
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
    serve_authenticated_mux_session(session, router, peer, close_clients_rx).await;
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
    let state = Arc::clone(router.state());
    let server = Arc::new(RpcServer::new(session.clone()));
    register_source_comparison_handlers(
        &server,
        Arc::clone(&state),
        SessionCaller::Local(peer.clone()),
    );
    crate::explainer_outbox::register_explainer_outbox_handlers(
        &server,
        Arc::clone(&state),
        SessionCaller::Local(peer.clone()),
    );
    crate::explainer_native::register(
        &server,
        Arc::clone(&state),
        SessionCaller::Local(peer.clone()),
    );
    crate::explainer_follow_ups::register(&server, Arc::clone(&state), peer.clone());

    let early_inbox_task = if early_inbox && peer.is_local_owner {
        state
            .inbox
            .spawn_early_subscribe(&server, close_clients_rx.clone())
    } else {
        None
    };

    let dispatch_session = session.clone();
    let dispatch_server = Arc::clone(&server);
    let dispatch_caller = Arc::new(SessionCaller::Local(peer));
    let dispatch = tokio::spawn(async move {
        while let Some(mux_stream) = dispatch_session.accept_stream().await {
            if is_channel_ping_route(&mux_stream.options().metadata) {
                tokio::spawn(handle_channel_ping_stream(mux_stream));
                continue;
            }
            let (router, caller, server) = (
                Arc::clone(&router),
                Arc::clone(&dispatch_caller),
                Arc::clone(&dispatch_server),
            );
            tokio::spawn(async move {
                router.dispatch_stream(mux_stream, &caller, &server).await;
            });
        }
    });

    tokio::select! {
        _ = session.closed() => {}
        _ = close_clients_rx.wait_for(|&v| v) => {
            session.close("daemon restarting");
        }
    }
    if let Some(task) = early_inbox_task {
        task.abort();
    }
    dispatch.abort();
}

const CHANNEL_PING_PATH: &str = "/api/channel/ping";
const CHANNEL_PING_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Deserialize)]
struct ChannelPingRouteMetadata {
    path: String,
    #[serde(default)]
    method: Option<String>,
}

fn is_channel_ping_route(metadata: &[u8]) -> bool {
    let Ok(route) = serde_json::from_slice::<ChannelPingRouteMetadata>(metadata) else {
        return false;
    };
    route.path == CHANNEL_PING_PATH && route.method.as_deref().unwrap_or("POST") == "POST"
}

async fn handle_channel_ping_stream(stream: MuxStream) {
    let read_res = tokio::time::timeout(CHANNEL_PING_TIMEOUT, async {
        let first = stream.recv().await?;
        let Some(_body) = first else {
            return Ok::<bool, MuxError>(false);
        };
        let eof = stream.recv().await?;
        Ok(eof.is_none())
    })
    .await;

    if !matches!(read_res, Ok(Ok(true))) {
        stream.reset();
        return;
    }
    if stream
        .send(br#"{"status":204,"headers":{}}"#.to_vec())
        .await
        .is_err()
    {
        stream.reset();
        return;
    }
    stream.close();
}

/// Generated `sigo.terminal.v1.TerminalService` implementation (ADR-0081).
pub struct TerminalRpcService {
    state: Arc<DaemonRpcState>,
}

impl TerminalRpcService {
    pub fn new(state: Arc<DaemonRpcState>) -> Self {
        Self { state }
    }
}

impl TerminalService<DaemonAuthorizer> for TerminalRpcService {
    async fn list_catalog(
        &self,
        _caller: WorkbenchCtx,
        _request: ListCatalogRequest,
    ) -> Result<ListCatalogResponse, Trailer> {
        Ok(self.state.streams.list_catalog().await)
    }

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
                    .is_machine_target(&r.core_id, &r.address)
                    .await
            }
            None => false,
        };
        if is_machine {
            if !state.allow_remote_writes {
                return Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    DOMAIN_CODE_REMOTE_WRITE_DISABLED,
                    "Cross-Computer writes are disabled by the Computer service.",
                ));
            }
            let target_label = request
                .reference
                .as_ref()
                .map(|r| format!("{}/{}/{}", r.environment_id, r.core_id, r.address))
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
                        } else if res.error_code == "outcome_unknown" {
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
                    .is_machine_target(&r.core_id, &r.address)
                    .await
            }
            None => false,
        };
        if is_machine {
            if !state.allow_remote_writes {
                return Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    DOMAIN_CODE_REMOTE_WRITE_DISABLED,
                    "Cross-Computer writes are disabled by the Computer service.",
                ));
            }
            let target_label = request
                .reference
                .as_ref()
                .map(|r| format!("{}/{}/{}", r.environment_id, r.core_id, r.address))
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
                        } else if res.error_code == "outcome_unknown" {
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

    async fn prepare_restart(
        &self,
        _caller: LocalOwnerCtx,
        request: PrepareRestartRequest,
    ) -> Result<PrepareRestartResponse, Trailer> {
        let Some(tx) = &self.state.restart_tx else {
            return Err(Trailer::error(
                StatusCode::Unimplemented,
                "",
                "Planned restart handoff is not enabled for this daemon instance.",
            ));
        };
        let (reply_tx, reply_rx) = oneshot::channel();
        let next_executable =
            (!request.next_executable.is_empty()).then_some(request.next_executable);
        tx.send(RestartRequest {
            next_executable,
            reply: reply_tx,
        })
        .map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                "",
                "Daemon is already shutting down.",
            )
        })?;
        match reply_rx.await {
            Ok(Ok(resp)) => Ok(resp),
            Ok(Err(err)) => Err(Trailer::from(DomainError::from(err))),
            Err(_) => Err(Trailer::error(
                StatusCode::Unavailable,
                "",
                "Daemon restart aborted.",
            )),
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
                    .is_machine_target(&r.core_id, &r.address)
                    .await
            }
            None => false,
        };
        if is_machine {
            if !state.allow_remote_writes {
                return Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    DOMAIN_CODE_REMOTE_WRITE_DISABLED,
                    "Cross-Computer writes are disabled by the Computer service.",
                ));
            }
            let target_label = request
                .request
                .as_ref()
                .and_then(|r| r.reference.as_ref())
                .map(|r| format!("{} / {} / {}", r.environment_id, r.core_id, r.address))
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
                        } else if res.error_code == "outcome_unknown" {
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
                    .is_machine_target(&r.core_id, &r.address)
                    .await
            }
            None => false,
        };
        if is_machine {
            if !state.allow_remote_writes {
                return Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    DOMAIN_CODE_REMOTE_WRITE_DISABLED,
                    "Cross-Computer writes are disabled by the Computer service.",
                ));
            }
            let target_label = request
                .reference
                .as_ref()
                .map(|r| format!("{} / {} / {}", r.environment_id, r.core_id, r.address))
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
                        } else if res.error_code == "outcome_unknown" {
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
