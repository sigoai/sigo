//! Local Unix domain socket listener running plaintext `sigo-channel` mux + Protobuf RPCs +
//! dedicated raw revision 7 terminal records streams (ADR-0072).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use prost::Message;
use serde::Deserialize;
use sigo_channel::error::MuxError;
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions, SessionRole};
#[cfg(unix)]
use sigo_platform::fd::adopt_inherited_fd;
use sigo_protocol::environment::v1::{
    DaemonDescriptor, EnvironmentHeartbeat, EnvironmentSnapshotReason, StreamEnvironmentRequest,
    StreamEnvironmentResponse, stream_environment_response,
};
use sigo_protocol::terminal::v1::{
    ExecProgramRequest, ExecProgramResponse, ListCatalogRequest, PrepareRestartRequest,
    PrepareRestartResponse, SendInputRequest, SendInputResponse,
};
use sigo_protocol::terminals::v1::{
    GetCatalogRequest, ListAgentsRequest, ReadScreenRequest, ReplyAgentRequest, ReplyAgentResponse,
    StopAgentRequest, StopAgentResponse, WaitAgentRequest,
};
use sigo_protocol::{
    DOMAIN_CODE_CORE_UNAVAILABLE, DOMAIN_CODE_PERMISSION_DENIED, DOMAIN_CODE_REMOTE_WRITE_DISABLED,
    METHOD_AGENT_LIST, METHOD_AGENT_REPLY, METHOD_AGENT_STOP, METHOD_AGENT_WAIT,
    METHOD_BOTS_OPEN_LIVE_PREVIEW, METHOD_BOTS_WAKE_LIVE_PREVIEW, METHOD_ENVIRONMENT_STREAM,
    METHOD_REMOTE_COMPUTER_ATTACH, METHOD_TERMINAL_EXEC_PROGRAM, METHOD_TERMINAL_LIST_CATALOG,
    METHOD_TERMINAL_PREPARE_RESTART, METHOD_TERMINAL_RECORDS, METHOD_TERMINAL_SEND_INPUT,
    METHOD_WORKBENCH_GET_CATALOG, METHOD_WORKBENCH_READ_SCREEN, SUPPORTED_PROTOCOL_VERSIONS,
    is_runtime_method,
};
use sigo_rpc::{
    RpcContext, RpcRequestReader, RpcResponseWriter, RpcServer, StatusCode, Trailer,
    decode_open_header, encode_trailer_frame,
};
use sigo_types::error::DomainError;
use sigo_types::time::{Clock, SystemClock};
use tokio::net::UnixListener;
use tokio::sync::{broadcast, mpsc, oneshot, watch};

use crate::access::{AccessManager, SessionCaller};
use crate::agents::inbox_service::{InboxService, register_inbox_handlers};
use crate::agents::projection::AgentProjectionManager;
use crate::core_manage::register_core_management_handlers;
use crate::core_probe::CoreConfig;
use crate::daemon::RestartError;
use crate::files::FilesManager;
use crate::files::rpc::register_source_comparison_handlers;
#[cfg(unix)]
use crate::handoff::bind_atomic_generation_socket;
use crate::layout::{LayoutManager, register_layout_handlers};
use crate::live_preview::register_live_preview_rpc_handlers;
use crate::notifications::NotificationsManager;
use crate::notifications::rpc::register_notifications_handlers;
use crate::operation_approvals::{
    ApprovalExecutionOutcome, OperationApprovalFacts, OperationApprovals,
};
use crate::paths::{SocketPermissionError, ensure_private_socket_dir, resolve_socket_endpoint};
use crate::peer::{PeerCredentials, identify_unix_peer};
use crate::relay_link::{RelayState, read_environment_snapshot};
use crate::remote_computer::handle_remote_attach_stream;
use crate::rpc_router::DaemonRouter;
use crate::runtime_supervisor::RuntimeSupervisor;
use crate::streams::TerminalStreamManager;
use crate::supervisor::SupervisionRegistry;
use crate::terminal_directory::{TerminalDirectoryManager, register_terminal_directory_handlers};
use crate::workbench::{handle_get_catalog, handle_read_screen};
use crate::workspace_replica::WorkspaceReplicaManager;
use crate::worktree::{WorktreeManager, register_worktree_handlers};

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
    let caller_kind = peer.origin.caller_kind();
    let state = Arc::clone(router.state());
    let server = Arc::new(RpcServer::new(session.clone()));
    register_environment_handlers(&server, Arc::clone(&state), peer.clone());
    register_source_comparison_handlers(
        &server,
        Arc::clone(&state),
        SessionCaller::Local(peer.clone()),
    );
    register_layout_handlers(&server, Arc::clone(&state), peer.clone());
    register_terminal_directory_handlers(&server, Arc::clone(&state), peer.clone());
    register_terminal_handlers(&server, Arc::clone(&state), peer.clone());
    register_agent_handlers(&server, Arc::clone(&state), peer.clone());
    register_inbox_handlers(&server, Arc::clone(&state), peer.clone());
    crate::explainer_outbox::register_explainer_outbox_handlers(
        &server,
        Arc::clone(&state),
        SessionCaller::Local(peer.clone()),
    );
    register_notifications_handlers(
        &server,
        Arc::clone(&state),
        SessionCaller::Local(peer.clone()),
    );
    register_workbench_handlers(&server, Arc::clone(&state), peer.clone());
    register_worktree_handlers(&server, Arc::clone(&state), peer.clone());
    crate::explainer_native::register(
        &server,
        Arc::clone(&state),
        SessionCaller::Local(peer.clone()),
    );
    crate::explainer_follow_ups::register(&server, Arc::clone(&state), peer.clone());
    register_live_preview_rpc_handlers(
        &server,
        Arc::clone(&state),
        SessionCaller::Local(peer.clone()),
    );

    let early_inbox_task = if early_inbox && peer.is_local_owner {
        state
            .inbox
            .spawn_early_subscribe(&server, close_clients_rx.clone())
    } else {
        None
    };

    let dispatch_session = session.clone();
    let dispatch_server = Arc::clone(&server);
    let dispatch_state = Arc::clone(&state);
    let dispatch_caller = Arc::new(SessionCaller::Local(peer.clone()));
    let dispatch_peer = peer;
    let dispatch = tokio::spawn(async move {
        while let Some(mux_stream) = dispatch_session.accept_stream().await {
            if is_channel_ping_route(&mux_stream.options().metadata) {
                tokio::spawn(handle_channel_ping_stream(mux_stream));
                continue;
            }
            let decoded_header = decode_open_header(&mux_stream.options().metadata).ok();
            if decoded_header
                .as_ref()
                .is_some_and(|hdr| hdr.method == METHOD_TERMINAL_RECORDS)
            {
                if !dispatch_peer.is_local_owner {
                    mux_stream.reset();
                    continue;
                }
                let streams = dispatch_state.streams.clone();
                tokio::spawn(async move {
                    streams.handle_records_stream(mux_stream).await;
                });
            } else if decoded_header
                .as_ref()
                .is_some_and(|hdr| hdr.method == METHOD_REMOTE_COMPUTER_ATTACH)
            {
                if !dispatch_peer.is_local_owner {
                    mux_stream.reset();
                    continue;
                }
                let attach_state = Arc::clone(&dispatch_state);
                let attach_peer = dispatch_peer.clone();
                tokio::spawn(async move {
                    handle_remote_attach_stream(mux_stream, attach_state, attach_peer).await;
                });
            } else if let Some(hdr) = decoded_header
                && is_runtime_method(&hdr.method)
                && hdr.method != METHOD_BOTS_OPEN_LIVE_PREVIEW
                && hdr.method != METHOD_BOTS_WAKE_LIVE_PREVIEW
            {
                if !dispatch_peer.is_local_owner {
                    tokio::spawn(async move {
                        let trailer = Trailer::error(
                            StatusCode::PermissionDenied,
                            DOMAIN_CODE_PERMISSION_DENIED,
                            "Only the local owner or a trusted device may call Runtime procedures.",
                        );
                        if !mux_stream.is_cancelled() {
                            let _ = mux_stream.send(encode_trailer_frame(&trailer)).await;
                            mux_stream.close();
                        }
                    });
                    continue;
                }
                let runtime = dispatch_state.runtime.clone();
                tokio::spawn(async move {
                    runtime
                        .forward_rpc_stream(mux_stream, hdr, caller_kind)
                        .await;
                });
            } else {
                let (router, caller, server) = (
                    Arc::clone(&router),
                    Arc::clone(&dispatch_caller),
                    Arc::clone(&dispatch_server),
                );
                tokio::spawn(async move {
                    router.dispatch_stream(mux_stream, &caller, &server).await;
                });
            }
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

fn require_local_owner(peer: &PeerCredentials) -> Result<(), Trailer> {
    if peer.is_local_owner {
        Ok(())
    } else {
        Err(Trailer::error(
            StatusCode::PermissionDenied,
            DOMAIN_CODE_PERMISSION_DENIED,
            "Only the local owner may call this procedure.",
        ))
    }
}

/// Registers the environment services that are not generated yet for a local caller.
pub fn register_environment_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    peer: PeerCredentials,
) {
    register_environment_handlers_for_caller(server, state, SessionCaller::Local(peer));
}

/// Registers `EnvironmentStreamService` and `CoreManagementService` handlers for either a Local
/// owner or a Relay Noise NK device caller.
pub fn register_environment_handlers_for_caller(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    // `StreamEnvironment` streams an initial snapshot followed by live terminal deltas and heartbeats.
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle(
            METHOD_ENVIRONMENT_STREAM,
            Arc::new(move |req, resp, ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                Box::pin(async move {
                    handle_environment_stream_rpc(req, resp, ctx, state, caller).await
                })
            }),
        );
    }

    register_core_management_handlers(server, state, caller);
}

const ENVIRONMENT_STREAM_HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);

fn response_revision_and_gen(resp: &StreamEnvironmentResponse) -> Option<(u64, u64)> {
    match resp.event.as_ref()? {
        stream_environment_response::Event::Snapshot(s) => Some((s.revision, s.generation)),
        stream_environment_response::Event::Delta(d) => Some((d.revision, d.generation)),
        stream_environment_response::Event::Status(s) => Some((s.revision, s.generation)),
        stream_environment_response::Event::Heartbeat(h) => Some((h.revision, h.generation)),
        stream_environment_response::Event::CaughtUp(_) => None,
    }
}

async fn handle_environment_stream_rpc(
    req: RpcRequestReader,
    resp: RpcResponseWriter,
    ctx: RpcContext,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) -> Result<(), Trailer> {
    caller.require_workbench_access(&state.access)?;
    let mut revocation_rx = caller
        .relay_context()
        .and_then(|relay| relay.revocation_receiver());
    let Some(first) = req
        .recv_bytes()
        .await
        .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))?
    else {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            "",
            "Missing StreamEnvironmentRequest message.",
        ));
    };
    let parsed = StreamEnvironmentRequest::decode(first.as_slice()).map_err(|err| {
        Trailer::error(
            StatusCode::InvalidArgument,
            "",
            format!("Invalid StreamEnvironmentRequest: {err}"),
        )
    })?;

    let environment_id = state.environment_id();
    let hub = state.streams.environment_projection().clone();
    let Some((initial_frames, mut last_revision, mut last_generation, mut event_rx)) = hub
        .subscribe_with_resume(
            &state.streams,
            &environment_id,
            parsed.resume_cursor.as_ref(),
        )
        .await
    else {
        return Err(Trailer::error(
            StatusCode::Unavailable,
            DOMAIN_CODE_CORE_UNAVAILABLE,
            "No reachable herdr-core instance.",
        ));
    };

    for frame in initial_frames {
        if resp.send(&frame).await.is_err() {
            return Ok(());
        }
    }

    let mut heartbeat = tokio::time::interval(ENVIRONMENT_STREAM_HEARTBEAT_INTERVAL);
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    heartbeat.tick().await;
    let mut selection_rx = state.streams.core_manager().subscribe_selection_changes();

    loop {
        tokio::select! {
            _ = ctx.cancelled() => break,
            changed = selection_rx.changed() => {
                if changed.is_ok() {
                    break;
                }
            }
            _ = async {
                if let Some(ref mut rx) = revocation_rx {
                    let _ = rx.wait_for(|&revoked| revoked).await;
                } else {
                    std::future::pending::<()>().await;
                }
            }, if revocation_rx.is_some() => break,
            _ = heartbeat.tick() => {
                let hb = StreamEnvironmentResponse {
                    event: Some(stream_environment_response::Event::Heartbeat(
                        EnvironmentHeartbeat {
                            revision: last_revision,
                            generation: last_generation,
                            at_ms: SystemClock.now().0,
                        },
                    )),
                };
                if resp.send(&hb).await.is_err() {
                    break;
                }
            }
            received = event_rx.recv() => {
                match received {
                    Ok(msg) => {
                        if let Some((rev, generation)) = response_revision_and_gen(&msg) {
                            if generation < last_generation
                                || (generation == last_generation && rev <= last_revision)
                            {
                                continue;
                            }
                            last_revision = rev;
                            last_generation = generation;
                        }
                        if resp.send(&msg).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        if let Some(snap) = hub.current_snapshot(
                            &environment_id,
                            EnvironmentSnapshotReason::Lagged,
                        ) {
                            last_revision = snap.revision;
                            last_generation = snap.generation;
                            let msg = StreamEnvironmentResponse {
                                event: Some(stream_environment_response::Event::Snapshot(snap)),
                            };
                            if resp.send(&msg).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    }

    Ok(())
}

/// Registers `TerminalService` handlers (`ListCatalog`, `SendInput`, `ExecProgram`, `PrepareRestart`).
pub fn register_terminal_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    peer: PeerCredentials,
) {
    register_terminal_handlers_for_caller(server, state, SessionCaller::Local(peer));
}

/// Registers `TerminalService` handlers with `SessionCaller` authorization (`ListCatalog` accepts
/// both Local owner and Trusted Relay devices; local write/restart RPCs remain Local owner only).
pub fn register_terminal_handlers_for_caller(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_TERMINAL_LIST_CATALOG, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                let _req = ListCatalogRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        "",
                        format!("Invalid ListCatalogRequest: {err}"),
                    )
                })?;
                let resp = state.streams.list_catalog().await;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes_to_completion(METHOD_TERMINAL_SEND_INPUT, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let peer = caller.require_owner_peer()?.clone();
                let req = SendInputRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        "",
                        format!("Invalid SendInputRequest: {err}"),
                    )
                })?;
                let is_machine = match req.reference.as_ref() {
                    Some(r) => {
                        state
                            .streams
                            .is_machine_target(&r.core_id, &r.address)
                            .await
                    }
                    None => false,
                };
                let resp = if is_machine {
                    if !state.allow_remote_writes {
                        return Err(Trailer::error(
                            StatusCode::PermissionDenied,
                            DOMAIN_CODE_REMOTE_WRITE_DISABLED,
                            "Cross-Computer writes are disabled by the Computer service.",
                        ));
                    }
                    let target_label = req
                        .reference
                        .as_ref()
                        .map(|r| format!("{}/{}/{}", r.environment_id, r.core_id, r.address))
                        .unwrap_or_else(|| "Terminal".to_owned());
                    let facts = OperationApprovalFacts {
                        action: "terminal send".to_owned(),
                        target: target_label,
                    };
                    let immediate_state = Arc::clone(&state);
                    let immediate_req = req.clone();
                    let deferred_state = Arc::clone(&state);
                    let deferred_req = req;
                    state
                        .operation_approvals
                        .admit(
                            &peer,
                            facts,
                            move || async move {
                                immediate_state.streams.send_input(immediate_req).await
                            },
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
                        .map_err(|err| err.into_trailer())?
                } else {
                    state.streams.send_input(req).await
                };
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_TERMINAL_EXEC_PROGRAM, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let peer = caller.require_owner_peer()?.clone();
                let req = ExecProgramRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        "",
                        format!("Invalid ExecProgramRequest: {err}"),
                    )
                })?;
                let is_machine = match req.reference.as_ref() {
                    Some(r) => {
                        state
                            .streams
                            .is_machine_target(&r.core_id, &r.address)
                            .await
                    }
                    None => false,
                };
                let resp = if is_machine {
                    if !state.allow_remote_writes {
                        return Err(Trailer::error(
                            StatusCode::PermissionDenied,
                            DOMAIN_CODE_REMOTE_WRITE_DISABLED,
                            "Cross-Computer writes are disabled by the Computer service.",
                        ));
                    }
                    let target_label = req
                        .reference
                        .as_ref()
                        .map(|r| format!("{}/{}/{}", r.environment_id, r.core_id, r.address))
                        .unwrap_or_else(|| "Terminal".to_owned());
                    let facts = OperationApprovalFacts {
                        action: "terminal exec".to_owned(),
                        target: target_label,
                    };
                    let immediate_state = Arc::clone(&state);
                    let immediate_req = req.clone();
                    let deferred_state = Arc::clone(&state);
                    let deferred_req = req;
                    state
                        .operation_approvals
                        .admit(
                            &peer,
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
                        .map_err(|err| err.into_trailer())?
                } else {
                    state.streams.exec_program(req).await
                };
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_TERMINAL_PREPARE_RESTART, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_owner_access()?;
                let req = PrepareRestartRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        "",
                        format!("Invalid PrepareRestartRequest: {err}"),
                    )
                })?;
                let Some(tx) = &state.restart_tx else {
                    return Err(Trailer::error(
                        StatusCode::Unimplemented,
                        "",
                        "Planned restart handoff is not enabled for this daemon instance.",
                    ));
                };
                let (reply_tx, reply_rx) = oneshot::channel();
                let next_executable =
                    (!req.next_executable.is_empty()).then_some(req.next_executable);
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
                    Ok(Ok(resp)) => Ok(resp.encode_to_vec()),
                    Ok(Err(err)) => Err(Trailer::from(DomainError::from(err))),
                    Err(_) => Err(Trailer::error(
                        StatusCode::Unavailable,
                        "",
                        "Daemon restart aborted.",
                    )),
                }
            }
        });
    }
}

/// Registers `AgentService` handlers (`ListAgents`, `WaitAgent`, `ReplyAgent`, `StopAgent`).
pub fn register_agent_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    peer: PeerCredentials,
) {
    {
        let state = Arc::clone(&state);
        let peer = peer.clone();
        server.handle_unary_bytes(METHOD_AGENT_LIST, move |body, _ctx| {
            let state = Arc::clone(&state);
            let peer = peer.clone();
            async move {
                require_local_owner(&peer)?;
                let _req = ListAgentsRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        "",
                        format!("Invalid ListAgentsRequest: {err}"),
                    )
                })?;
                let resp = state.agents.list_agents().await;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let peer = peer.clone();
        server.handle(
            METHOD_AGENT_WAIT,
            Arc::new(move |req_reader, resp_writer, ctx| {
                let state = Arc::clone(&state);
                let peer = peer.clone();
                Box::pin(async move {
                    require_local_owner(&peer)?;
                    let Some(body) = req_reader
                        .recv_bytes()
                        .await
                        .map_err(|e| Trailer::error(StatusCode::Internal, "", e.to_string()))?
                    else {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            "",
                            "Missing WaitAgentRequest.",
                        ));
                    };
                    let req = WaitAgentRequest::decode(body.as_slice()).map_err(|err| {
                        Trailer::error(
                            StatusCode::InvalidArgument,
                            "",
                            format!("Invalid WaitAgentRequest: {err}"),
                        )
                    })?;
                    state.agents.wait_agent(req, resp_writer, ctx).await
                })
            }),
        );
    }

    {
        let state = Arc::clone(&state);
        let peer = peer.clone();
        server.handle_unary_bytes_to_completion(METHOD_AGENT_REPLY, move |body, _ctx| {
            let state = Arc::clone(&state);
            let peer = peer.clone();
            async move {
                require_local_owner(&peer)?;
                let req = ReplyAgentRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        "",
                        format!("Invalid ReplyAgentRequest: {err}"),
                    )
                })?;
                let is_machine = match req.request.as_ref().and_then(|r| r.reference.as_ref()) {
                    Some(r) => {
                        state
                            .streams
                            .is_machine_target(&r.core_id, &r.address)
                            .await
                    }
                    None => false,
                };
                let resp = if is_machine {
                    if !state.allow_remote_writes {
                        return Err(Trailer::error(
                            StatusCode::PermissionDenied,
                            DOMAIN_CODE_REMOTE_WRITE_DISABLED,
                            "Cross-Computer writes are disabled by the Computer service.",
                        ));
                    }
                    let target_label = req
                        .request
                        .as_ref()
                        .and_then(|r| r.reference.as_ref())
                        .map(|r| format!("{} / {} / {}", r.environment_id, r.core_id, r.address))
                        .unwrap_or_else(|| "Agent".to_owned());
                    let facts = OperationApprovalFacts {
                        action: "Reply to agent".to_owned(),
                        target: target_label,
                    };
                    let immediate_state = Arc::clone(&state);
                    let immediate_req = req.clone();
                    let deferred_state = Arc::clone(&state);
                    let deferred_req = req;
                    state
                        .operation_approvals
                        .admit(
                            &peer,
                            facts,
                            move || async move {
                                immediate_state.agents.reply_agent(immediate_req).await
                            },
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
                        .map_err(|err| err.into_trailer())?
                } else {
                    state.agents.reply_agent(req).await
                };
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_AGENT_STOP, move |body, _ctx| {
            let state = Arc::clone(&state);
            let peer = peer.clone();
            async move {
                require_local_owner(&peer)?;
                let req = StopAgentRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        "",
                        format!("Invalid StopAgentRequest: {err}"),
                    )
                })?;
                let is_machine = match req.reference.as_ref() {
                    Some(r) => {
                        state
                            .streams
                            .is_machine_target(&r.core_id, &r.address)
                            .await
                    }
                    None => false,
                };
                let resp = if is_machine {
                    if !state.allow_remote_writes {
                        return Err(Trailer::error(
                            StatusCode::PermissionDenied,
                            DOMAIN_CODE_REMOTE_WRITE_DISABLED,
                            "Cross-Computer writes are disabled by the Computer service.",
                        ));
                    }
                    let target_label = req
                        .reference
                        .as_ref()
                        .map(|r| format!("{} / {} / {}", r.environment_id, r.core_id, r.address))
                        .unwrap_or_else(|| "Agent".to_owned());
                    let facts = OperationApprovalFacts {
                        action: "Stop agent".to_owned(),
                        target: target_label,
                    };
                    let immediate_state = Arc::clone(&state);
                    let immediate_req = req.clone();
                    let deferred_state = Arc::clone(&state);
                    let deferred_req = req;
                    state
                        .operation_approvals
                        .admit(
                            &peer,
                            facts,
                            move || async move {
                                immediate_state.agents.stop_agent(immediate_req).await
                            },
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
                        .map_err(|err| err.into_trailer())?
                } else {
                    state.agents.stop_agent(req).await
                };
                Ok(resp.encode_to_vec())
            }
        });
    }
}

/// Registers `WorkbenchService` handlers (`GetCatalog`, `ReadScreen`) for a local peer.
pub fn register_workbench_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    peer: PeerCredentials,
) {
    register_workbench_handlers_for_caller(server, state, SessionCaller::Local(peer));
}

/// Registers `WorkbenchService` handlers (`GetCatalog`, `ReadScreen`) for either a Local owner
/// or a Trusted Relay device (`require_workbench_access`).
pub fn register_workbench_handlers_for_caller(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_WORKBENCH_GET_CATALOG, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                let _req = GetCatalogRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        "invalid_argument",
                        format!("Invalid GetCatalogRequest: {err}"),
                    )
                })?;
                let resp = handle_get_catalog(&state.streams).await;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_WORKBENCH_READ_SCREEN, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                let req = ReadScreenRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        "invalid_argument",
                        format!("Invalid ReadScreenRequest: {err}"),
                    )
                })?;
                let resp = handle_read_screen(&state.streams, req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }
}
