//! Lightweight async client for calling the local Host daemon over its Unix socket (ADR-0072).

use std::path::Path;
use std::time::Duration;

use sigo_channel::error::RpcError;
use sigo_channel::rpc::{RpcCallOptions, RpcClient};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol::environment::v1::{
    DiagnosticsRequest, DiagnosticsResponse, HelloRequest, HelloResponse, StatusRequest,
    StatusResponse,
};
use sigo_protocol::{
    DOMAIN_CODE_UPDATE_CLIENT, DOMAIN_CODE_UPDATE_DAEMON, METHOD_ENVIRONMENT_DIAGNOSTICS,
    METHOD_ENVIRONMENT_HELLO, METHOD_ENVIRONMENT_STATUS, SUPPORTED_PROTOCOL_VERSIONS,
};
use thiserror::Error;
use tokio::net::UnixStream;

use crate::paths::{SocketPermissionError, inspect_native_socket};

const DEFAULT_RPC_DEADLINE_MS: u64 = 1_500;

/// Errors returned when contacting the local Host daemon over its Unix socket.
#[derive(Debug, Error)]
pub enum LocalClientError {
    #[error(transparent)]
    Permissions(#[from] SocketPermissionError),

    #[error("could not connect to local daemon socket: {0}")]
    Connect(std::io::Error),

    #[error("daemon requires client update (daemon version: {daemon_version:?})")]
    UpdateClient { daemon_version: Option<String> },

    #[error("client requires daemon update (daemon version: {daemon_version:?})")]
    UpdateDaemon { daemon_version: Option<String> },

    #[error("permission denied by local daemon")]
    PermissionDenied,

    #[error("RPC call failed: {0}")]
    Rpc(String),
}

/// Client handle connected to a local Host daemon Unix socket.
pub struct LocalDaemonClient {
    session: MuxSession,
    rpc: RpcClient,
}

impl LocalDaemonClient {
    /// Verifies socket permissions and connects to the local Host daemon Unix socket.
    pub async fn connect(state_dir: &Path, timeout: Duration) -> Result<Self, LocalClientError> {
        let endpoint = inspect_native_socket(state_dir)?;
        let stream = tokio::time::timeout(timeout, UnixStream::connect(&endpoint.path))
            .await
            .map_err(|_| {
                LocalClientError::Connect(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    "timed out connecting to daemon socket",
                ))
            })?
            .map_err(LocalClientError::Connect)?;

        let session =
            MuxSession::open_local_unix(stream, SessionRole::Initiator, SessionOptions::default())
                .map_err(|err| LocalClientError::Rpc(err.to_string()))?;
        let rpc = RpcClient::new(session.clone());
        Ok(Self { session, rpc })
    }

    /// Negotiates `EnvironmentService/Hello`.
    pub async fn hello(
        &self,
        app_version: &str,
        features: Vec<String>,
        timeout: Duration,
    ) -> Result<HelloResponse, LocalClientError> {
        let req = HelloRequest {
            protocol_versions: SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
            app_version: app_version.to_owned(),
            features,
        };
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_ENVIRONMENT_HELLO, &req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Queries `EnvironmentService/Status` (returns cached status from daemon).
    pub async fn status(&self, timeout: Duration) -> Result<StatusResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().max(1).min(u128::from(
                DEFAULT_RPC_DEADLINE_MS.max(timeout.as_millis() as u64),
            )) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_ENVIRONMENT_STATUS, &StatusRequest {}, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Queries `EnvironmentService/Diagnostics` (live core/relay/degraded modules).
    pub async fn diagnostics(
        &self,
        timeout: Duration,
    ) -> Result<DiagnosticsResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_ENVIRONMENT_DIAGNOSTICS, &DiagnosticsRequest {}, opts)
            .await
            .map_err(map_rpc_error)
    }

    pub fn close(self) {
        self.session.close("client done");
    }
}

fn map_rpc_error(err: RpcError) -> LocalClientError {
    match err {
        RpcError::Status {
            status,
            domain_code,
            message,
            details,
        } => {
            let daemon_version = details
                .get("daemon_version")
                .filter(|v| !v.is_empty())
                .cloned();
            if domain_code == DOMAIN_CODE_UPDATE_CLIENT {
                return LocalClientError::UpdateClient { daemon_version };
            }
            if domain_code == DOMAIN_CODE_UPDATE_DAEMON
                || status == sigo_channel::rpc::StatusCode::Unimplemented as i32
            {
                return LocalClientError::UpdateDaemon { daemon_version };
            }
            if status == sigo_channel::rpc::StatusCode::PermissionDenied as i32
                || status == sigo_channel::rpc::StatusCode::Unauthenticated as i32
            {
                return LocalClientError::PermissionDenied;
            }
            LocalClientError::Rpc(if message.is_empty() {
                format!("status={status} code={domain_code}")
            } else {
                message
            })
        }
        other => LocalClientError::Rpc(other.to_string()),
    }
}
