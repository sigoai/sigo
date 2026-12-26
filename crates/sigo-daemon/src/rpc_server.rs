//! Local Unix domain socket listener running plaintext `sigo-channel` mux + Protobuf RPCs +
//! dedicated raw revision 10 terminal records streams (ADR-0072).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
#[cfg(unix)]
use sigo_platform::fd::adopt_inherited_fd;

use tokio::net::UnixListener;
use tokio::sync::oneshot;
#[cfg(test)]
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use sigo_access::{AccessManager, SessionCaller};
use sigo_protocol::environment::v1::PrepareRestartResponse;

use crate::daemon::RestartError;
#[cfg(unix)]
use crate::handoff::bind_atomic_generation_socket;
use crate::peer::{PeerCredentials, identify_unix_peer};
use crate::relay_link::RelayState;
use crate::rpc_router::DaemonRouter;
use crate::runtime_supervisor::RuntimeSupervisor;
use sigo_host_state::{
    SocketPermissionError, SupervisionRegistry, ensure_private_socket_dir, resolve_socket_endpoint,
};
use sigo_inbox::InboxService;

/// Request sent to the daemon supervisor to initiate a planned seamless restart handoff.
pub(crate) struct RestartRequest {
    pub next_executable: Option<String>,
    pub reply: oneshot::Sender<Result<PrepareRestartResponse, RestartError>>,
}

/// Narrow host-owned runtime context shared by the transport layers, supervisor, and
/// Relay/loopback adapters. Domain services receive their own constructor-injected dependencies
/// instead of this context.
#[derive(Clone)]
pub(crate) struct HostRuntime {
    pub state_dir: PathBuf,
    pub relay_state: RelayState,
    pub supervision: SupervisionRegistry,
    pub access: AccessManager,
    pub inbox: InboxService,
    pub runtime: RuntimeSupervisor,
    pub explainer_outbox: Arc<OnceLock<crate::explainer_outbox::ExplainerOutbox>>,
}

impl HostRuntime {
    pub(crate) fn explainer_outbox(&self) -> Option<crate::explainer_outbox::ExplainerOutbox> {
        self.explainer_outbox.get().cloned()
    }
}

/// Handle that cancels and drains active local Unix client sessions after a planned restart
/// handoff has flushed its `PrepareRestartResponse`.
pub(crate) struct LocalClientsDrain {
    clients_token: CancellationToken,
    tracker: TaskTracker,
    socket_path: PathBuf,
    generation_socket_path: Option<PathBuf>,
}

impl LocalClientsDrain {
    /// Phase 1: closes tracker admission so no new session task can be admitted.
    pub(crate) fn close_admission(&self) {
        self.tracker.close();
    }

    /// Phase 2/3: cancels every active Unix client session and waits for all session tasks to exit.
    pub(crate) async fn drain(self) {
        self.clients_token.cancel();
        self.tracker.close();
        self.tracker.wait().await;
    }

    /// Regular shutdown variant: drains clients, then unlinks the stable socket (and generation
    /// socket when the atomic swap fallback was used).
    pub(crate) async fn drain_and_unlink(self) {
        let socket_path = self.socket_path.clone();
        let generation_socket_path = self.generation_socket_path.clone();
        self.drain().await;
        let _ = fs::remove_file(&socket_path);
        if let Some(gen_path) = generation_socket_path {
            let _ = fs::remove_file(gen_path);
        }
    }
}

/// Active local Unix socket server handle.
///
/// Supports either normal shutdown (unlinking the socket file) or planned restart handoff
/// (`stop_and_take_listener()`, keeping the bound socket and returning the live listener fd).
pub(crate) struct LocalRpcListener {
    socket_path: PathBuf,
    generation_socket_path: Option<PathBuf>,
    accept_token: CancellationToken,
    clients_token: CancellationToken,
    tracker: TaskTracker,
    task: tokio::task::JoinHandle<Option<std::os::unix::net::UnixListener>>,
}

impl LocalRpcListener {
    pub(crate) fn socket_path(&self) -> &Path {
        &self.socket_path
    }

    /// Stops accepting new connections WITHOUT unlinking the socket file, returning the live
    /// `std::os::unix::net::UnixListener` for fd inheritance across planned restart AND a drain
    /// handle to close remaining old client sessions once the replacement daemon is listening.
    #[cfg(unix)]
    pub(crate) async fn stop_and_take_listener(
        self,
    ) -> (
        Option<std::os::unix::net::UnixListener>,
        LocalClientsDrain,
        PathBuf,
    ) {
        self.accept_token.cancel();
        let listener = self.task.await.ok().flatten();
        self.tracker.close();
        (
            listener,
            LocalClientsDrain {
                clients_token: self.clients_token,
                tracker: self.tracker,
                socket_path: self.socket_path.clone(),
                generation_socket_path: self.generation_socket_path.clone(),
            },
            self.socket_path,
        )
    }
}

/// How the local RPC Unix listener should be acquired at daemon startup.
#[derive(Debug, Clone)]
pub(crate) enum ListenerStartMode {
    /// Normal bind (replaces any stale socket file).
    Fresh,
    /// Adopt an inherited listening socket fd from a planned restart handoff.
    #[cfg(unix)]
    InheritedFd { fd: u32, socket_path: PathBuf },
    /// Bind a new generation socket and atomically swap a symlink over the stable socket path.
    #[cfg(unix)]
    AtomicGenerationSwap,
}

pub(crate) fn start_local_rpc_listener_with_token(
    router: Arc<DaemonRouter>,
    subsystem_token: &CancellationToken,
    parent_tracker: &TaskTracker,
    mode: ListenerStartMode,
) -> Result<LocalRpcListener, SocketPermissionError> {
    let endpoint = resolve_socket_endpoint(&router.host().state_dir)?;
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
                    // Here and not in the task: sessions are numbered as they open, and terminal
                    // control tells a client's later connection by its higher number.
                    let Some((session, peer)) = open_unix_session(stream) else {
                        continue;
                    };
                    let router = Arc::clone(&router);
                    let session_token = loop_clients_token.child_token();
                    loop_tracker.spawn(loop_parent.track_future(async move {
                        serve_authenticated_mux_session_with_token(
                            session,
                            router,
                            peer,
                            session_token,
                            false,
                        )
                        .await;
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

fn open_unix_session(stream: tokio::net::UnixStream) -> Option<(MuxSession, PeerCredentials)> {
    let peer = identify_unix_peer(&stream).ok()?;
    let session =
        MuxSession::open_local_unix(stream, SessionRole::Responder, SessionOptions::default())
            .ok()?;
    Some((session, peer))
}

/// Runs the shared `EnvironmentService`, `EnvironmentStreamService`, `TerminalService`, `InboxService`,
/// and raw revision 10 terminal records dispatcher over an already-authenticated `MuxSession` (used by
/// both the local Unix socket listener and the loopback WebSocket mux gateway).
#[cfg(test)]
pub(crate) async fn serve_authenticated_mux_session(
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
#[cfg(test)]
pub(crate) async fn serve_authenticated_mux_session_with_options(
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
pub(crate) async fn serve_authenticated_mux_session_with_token(
    session: MuxSession,
    router: Arc<DaemonRouter>,
    peer: PeerCredentials,
    session_token: CancellationToken,
    early_inbox: bool,
) {
    let host = Arc::clone(router.host());
    let session_tracker = TaskTracker::new();

    if early_inbox && peer.is_local_owner {
        let _ = host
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
