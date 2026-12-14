//! Local Unix domain socket listener running plaintext `sigo-channel` mux + Protobuf RPCs (ADR-0072).

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use prost::Message;
use sigo_channel::rpc::{RpcServer, StatusCode, Trailer};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol::environment::v1::{
    DaemonDescriptor, DiagnosticsRequest, DiagnosticsResponse, HelloRequest, HelloResponse,
    StatusRequest, StatusResponse,
};
use sigo_protocol::{
    DOMAIN_CODE_PERMISSION_DENIED, METHOD_ENVIRONMENT_DIAGNOSTICS, METHOD_ENVIRONMENT_HELLO,
    METHOD_ENVIRONMENT_STATUS, SUPPORTED_PROTOCOL_VERSIONS, negotiate_hello,
};
use tokio::net::UnixListener;
use tokio::sync::watch;

use crate::core_probe::{CoreConfig, probe_core};
use crate::paths::{SocketPermissionError, ensure_private_socket_dir, resolve_socket_endpoint};
use crate::peer::{PeerCredentials, identify_unix_peer};
use crate::relay_link::{RelayState, read_environment_snapshot};
use crate::supervisor::SupervisionRegistry;

/// Shared immutable + live state served by `EnvironmentService` RPC handlers.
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
}

impl DaemonRpcState {
    fn descriptor(&self) -> DaemonDescriptor {
        let environment_id = read_environment_snapshot(&self.state_dir)
            .ok()
            .flatten()
            .map(|s| s.environment_id)
            .unwrap_or_default();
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

/// Active local Unix socket server handle; removes the socket file on `stop()`.
pub struct LocalRpcListener {
    socket_path: PathBuf,
    task: tokio::task::JoinHandle<()>,
}

impl LocalRpcListener {
    pub fn socket_path(&self) -> &Path {
        &self.socket_path
    }

    pub async fn stop(self) {
        let _ = self.task.await;
        let _ = fs::remove_file(&self.socket_path);
    }
}

/// Binds the owner-only local Unix socket (`0600` in a `0700` directory) and starts serving
/// `EnvironmentService/{Hello,Status,Diagnostics}` over `sigo-channel` mux.
pub fn start_local_rpc_listener(
    rpc_state: Arc<DaemonRpcState>,
    shutdown: watch::Receiver<bool>,
) -> Result<LocalRpcListener, SocketPermissionError> {
    let endpoint = resolve_socket_endpoint(&rpc_state.state_dir)?;
    let Some(parent) = endpoint.path.parent() else {
        return Err(SocketPermissionError::Missing);
    };
    ensure_private_socket_dir(parent)?;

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

    let socket_path = endpoint.path;
    let cleanup_path = socket_path.clone();
    let task = tokio::spawn(async move {
        let mut shutdown = shutdown;
        loop {
            tokio::select! {
                accepted = listener.accept() => {
                    let Ok((stream, _)) = accepted else {
                        break;
                    };
                    let state = Arc::clone(&rpc_state);
                    tokio::spawn(async move {
                        handle_unix_connection(stream, state).await;
                    });
                }
                _ = shutdown.wait_for(|&v| v) => break,
            }
        }
        drop(listener);
        let _ = fs::remove_file(&cleanup_path);
    });

    Ok(LocalRpcListener { socket_path, task })
}

async fn handle_unix_connection(stream: tokio::net::UnixStream, state: Arc<DaemonRpcState>) {
    let peer = match identify_unix_peer(&stream) {
        Ok(peer) => peer,
        Err(_) => return,
    };

    let Ok(session) =
        MuxSession::open_local_unix(stream, SessionRole::Responder, SessionOptions::default())
    else {
        return;
    };
    let server = RpcServer::new(session.clone());
    register_environment_handlers(&server, state, peer);
    let dispatch = server.spawn_dispatch();
    let _ = session.closed().await;
    dispatch.abort();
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

/// Registers `EnvironmentService` handlers on an `RpcServer` with peer-credential authorization.
pub fn register_environment_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    peer: PeerCredentials,
) {
    // `Hello` is permitted for diagnostic negotiation even when peer UID differs.
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_ENVIRONMENT_HELLO, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let req = HelloRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        "",
                        format!("Invalid HelloRequest: {err}"),
                    )
                })?;

                match negotiate_hello(
                    &req.protocol_versions,
                    &req.features,
                    SUPPORTED_PROTOCOL_VERSIONS,
                    &state.features,
                ) {
                    Ok((protocol_version, features)) => {
                        let resp = HelloResponse {
                            protocol_version,
                            app_version: state.app_version.clone(),
                            features,
                            daemon: Some(state.descriptor()),
                            degraded: state.supervision.snapshot(),
                        };
                        Ok(resp.encode_to_vec())
                    }
                    Err(domain_code) => {
                        let mut details = HashMap::new();
                        details.insert("daemon_version".to_owned(), state.app_version.clone());
                        let message = if domain_code == sigo_protocol::DOMAIN_CODE_UPDATE_CLIENT {
                            "Update the CLI to negotiate with the Host daemon."
                        } else {
                            "Update the Host daemon to negotiate with the CLI."
                        };
                        Err(
                            Trailer::error(StatusCode::FailedPrecondition, domain_code, message)
                                .with_details(details),
                        )
                    }
                }
            }
        });
    }

    // `Status` requires Local owner credentials.
    {
        let state = Arc::clone(&state);
        let peer = peer.clone();
        server.handle_unary_bytes(METHOD_ENVIRONMENT_STATUS, move |body, _ctx| {
            let state = Arc::clone(&state);
            let peer = peer.clone();
            async move {
                require_local_owner(&peer)?;
                let _req = StatusRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        "",
                        format!("Invalid StatusRequest: {err}"),
                    )
                })?;

                let snapshot = read_environment_snapshot(&state.state_dir).ok().flatten();
                let (link_state, service_origin, trusted_devices) = match snapshot {
                    None => ("not_linked".to_owned(), String::new(), 0),
                    Some(s) if s.unlinked_at.is_some() => {
                        ("unlinked".to_owned(), s.service_origin, s.trusted_devices)
                    }
                    Some(s) => ("linked".to_owned(), s.service_origin, s.trusted_devices),
                };

                let resp = StatusResponse {
                    daemon: Some(state.descriptor()),
                    link_state,
                    service_origin,
                    trusted_devices,
                    workbench_origin: state.workbench_origin.clone(),
                    degraded: state.supervision.snapshot(),
                };
                Ok(resp.encode_to_vec())
            }
        });
    }

    // `Diagnostics` requires Local owner credentials and probes herdr-core live on demand.
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_ENVIRONMENT_DIAGNOSTICS, move |body, _ctx| {
            let state = Arc::clone(&state);
            let peer = peer.clone();
            async move {
                require_local_owner(&peer)?;
                let _req = DiagnosticsRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        "",
                        format!("Invalid DiagnosticsRequest: {err}"),
                    )
                })?;

                let core = probe_core(&state.core_config, &state.supervision).await;
                let resp = DiagnosticsResponse {
                    daemon: Some(state.descriptor()),
                    core: Some(core),
                    relay: state.relay_state.get() as i32,
                    degraded: state.supervision.snapshot(),
                };
                Ok(resp.encode_to_vec())
            }
        });
    }
}
