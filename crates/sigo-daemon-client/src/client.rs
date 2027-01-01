//! Lightweight async client for calling the local Host daemon over its Unix socket (ADR-0072).

use std::path::Path;
use std::time::Duration;

use sigo_channel::MuxError;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions, SessionRole};
use sigo_protocol::access::v1::{
    AddDeviceCodeState, ApproveOwnerDeviceRequest, ApproveOwnerDeviceResponse,
    CancelAddDeviceCodeRequest, CancelAddDeviceCodeResponse, GetAddDeviceCodeStatusRequest,
    GetAddDeviceCodeStatusResponse, IssueAddDeviceCodeRequest, IssueAddDeviceCodeResponse,
    owner_access_service,
};
use sigo_protocol::environment::v1::{
    CoreManagementServiceClient, EnvironmentServiceClient, GetAccountLinkStatusRequest,
    GetLocalEnvironmentRequest, GetReportedEnvironmentOriginRequest, HelloRequest, HelloResponse,
    LinkAccountRequest, PingRequest, PrepareRestartRequest,
};
use sigo_protocol::{METHOD_TERMINAL_RECORDS, SUPPORTED_PROTOCOL_VERSIONS};
use sigo_rpc::{
    OpenHeader, RpcCallOptions, RpcCallStream, RpcClient, RpcError, encode_open_header,
    new_trace_id,
};
use sigo_service_client::{ReportedEnvironmentOrigin, ServiceOrigin};
use sigo_types::error::codes;
use sigo_types::id::{AccountId, ApprovalRequestId, DeviceId};
use thiserror::Error;
use tokio::net::UnixStream;

use sigo_host_state::{SocketPermissionError, inspect_native_socket};

/// Errors returned when contacting the local Host daemon over its Unix socket.
#[derive(Debug, Error)]
pub enum LocalClientError {
    #[error(transparent)]
    Permissions(#[from] SocketPermissionError),

    #[error("could not connect to local daemon socket: {0}")]
    Connect(#[source] std::io::Error),

    #[error("RPC call failed: {0}")]
    Transport(#[source] MuxError),

    #[error("RPC call failed: {0}")]
    RpcFailure(#[source] RpcError),

    #[error("RPC call failed: {0}")]
    InvalidId(#[source] sigo_types::id::IdError),

    #[error("daemon requires client update (daemon version: {daemon_version:?})")]
    UpdateClient { daemon_version: Option<String> },

    #[error("client requires daemon update (daemon version: {daemon_version:?})")]
    UpdateDaemon { daemon_version: Option<String> },

    #[error("permission denied by local daemon")]
    PermissionDenied,

    #[error("{message}")]
    Domain {
        code: String,
        message: String,
        details: Box<DomainDetails>,
    },

    #[error("RPC call failed: {0}")]
    Rpc(String),
}

/// What a daemon can add to a refusal.
#[derive(Debug, Default)]
pub struct DomainDetails {
    pub request_id: Option<ApprovalRequestId>,
    /// Contract version named by a `sync_contract_mismatch`.
    pub required_version: Option<String>,
    /// What to do, where the daemon knows it better than its caller.
    pub next: Option<String>,
}

mod conversions;
pub use conversions::{
    IssuedAddDeviceCode, LocalAccountLink, LocalComputerIdentity, OwnerAddDeviceStatus,
    PendingDeviceApproval,
};

/// RPC deadline in milliseconds, saturating at `u64::MAX` (about 584 million years).
fn deadline_ms(timeout: Duration) -> u64 {
    u64::try_from(timeout.as_millis()).unwrap_or(u64::MAX)
}

fn deadline(timeout: Duration) -> RpcCallOptions {
    RpcCallOptions {
        deadline_ms: deadline_ms(timeout),
        ..Default::default()
    }
}

pub const HOST_TIMEOUT: Duration = Duration::from_secs(3);

/// A negotiated owner session. Dropping it closes the socket even on cancellation.
pub struct LocalHost {
    pub client: LocalDaemonClient,
}

impl LocalHost {
    /// Read the active link if the daemon is reachable.
    pub async fn account_link(state_dir: &Path) -> Option<LocalAccountLink> {
        Self::lookup(state_dir, async |client| {
            client.local_account_link(HOST_TIMEOUT).await
        })
        .await
        .flatten()
    }

    /// Resolve the prospective origin, or leave it unknown when the daemon cannot answer.
    pub async fn reported_environment_origin(
        state_dir: &Path,
        service: &ServiceOrigin,
        account_id: &AccountId,
    ) -> Option<ReportedEnvironmentOrigin> {
        Self::lookup(state_dir, async |client| {
            client
                .reported_environment_origin(service, account_id, HOST_TIMEOUT)
                .await
        })
        .await
    }

    /// Probe an existing daemon within one deadline, including the handshake.
    async fn lookup<T>(
        state_dir: &Path,
        request: impl AsyncFnOnce(&LocalDaemonClient) -> Result<T, LocalClientError>,
    ) -> Option<T> {
        tokio::time::timeout(HOST_TIMEOUT, async {
            let host = Self::connect(state_dir).await?;
            request(&host.client).await
        })
        .await
        .ok()?
        .ok()
    }

    /// Connect to a running daemon and negotiate the local protocol.
    pub async fn connect(state_dir: &Path) -> Result<Self, LocalClientError> {
        let host = Self {
            client: LocalDaemonClient::connect(state_dir, HOST_TIMEOUT).await?,
        };
        host.client
            .hello(env!("CARGO_PKG_VERSION"), Vec::new(), HOST_TIMEOUT)
            .await?;
        Ok(host)
    }
}

impl Drop for LocalHost {
    fn drop(&mut self) {
        self.client.close();
    }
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
                .map_err(LocalClientError::Transport)?;
        let rpc = RpcClient::new(session.clone());
        Ok(Self { session, rpc })
    }

    /// Exposes the underlying `RpcClient` for arbitrary Protobuf RPC calls over this Unix socket.
    pub fn rpc(&self) -> &RpcClient {
        &self.rpc
    }

    /// Negotiate the local protocol before starting an owner operation.
    pub async fn hello(
        &self,
        app_version: &str,
        features: Vec<String>,
        timeout: Duration,
    ) -> Result<(), LocalClientError> {
        self.negotiate(app_version, features, timeout)
            .await
            .map(|_| ())
    }

    async fn negotiate(
        &self,
        app_version: &str,
        features: Vec<String>,
        timeout: Duration,
    ) -> Result<HelloResponse, LocalClientError> {
        EnvironmentServiceClient::new(self.rpc.clone())
            .hello(
                &HelloRequest {
                    protocol_versions: SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
                    app_version: app_version.to_owned(),
                    features,
                },
                deadline(timeout),
            )
            .await
            .map_err(map_rpc_error)
    }

    /// Read the running daemon's process identity for the updater.
    pub async fn daemon_identity(
        &self,
        timeout: Duration,
    ) -> Result<(u32, String), LocalClientError> {
        let hello = self
            .negotiate("0.0.0", vec!["status".to_owned()], timeout)
            .await?;
        let pid = hello
            .daemon
            .as_ref()
            .and_then(|d| u32::try_from(d.pid).ok())
            .unwrap_or(0);
        let version = hello
            .daemon
            .map(|d| d.app_version)
            .filter(|v| !v.is_empty())
            .unwrap_or(hello.app_version);
        Ok((pid, version))
    }

    /// Executes `EnvironmentService/Ping` (typed liveness check).
    pub async fn ping(&self, timeout: Duration) -> Result<(), LocalClientError> {
        EnvironmentServiceClient::new(self.rpc.clone())
            .ping(&PingRequest {}, deadline(timeout))
            .await
            .map(|_| ())
            .map_err(map_rpc_error)
    }

    /// Triggers a planned seamless restart handoff (`EnvironmentService/PrepareRestart`).
    pub async fn prepare_restart(
        &self,
        next_executable: Option<String>,
        timeout: Duration,
    ) -> Result<u64, LocalClientError> {
        let req = PrepareRestartRequest {
            next_executable: next_executable.unwrap_or_default(),
        };
        EnvironmentServiceClient::new(self.rpc.clone())
            .prepare_restart(&req, deadline(timeout))
            .await
            .map(|response| response.new_pid)
            .map_err(map_rpc_error)
    }

    /// Invokes any unary RPC method by full path with raw Protobuf payloads, preserving structured
    /// `RpcError::Status` trailers for descriptor-driven `sigo api`.
    pub async fn call_unary_bytes(
        &self,
        method: &str,
        request: Vec<u8>,
        timeout: Duration,
    ) -> Result<Vec<u8>, RpcError> {
        self.rpc
            .unary_bytes(method, request, deadline(timeout))
            .await
    }

    /// Invokes any server-streaming RPC method by full path with raw Protobuf payloads, preserving
    /// structured `RpcError::Status` trailers for descriptor-driven `sigo api`.
    pub async fn call_server_stream_bytes(
        &self,
        method: &str,
        request: Vec<u8>,
        timeout: Duration,
    ) -> Result<RpcCallStream, RpcError> {
        self.rpc
            .server_stream_bytes(method, request, deadline(timeout))
            .await
    }

    /// Reads the identity of the daemon on this owner connection.
    pub async fn local_computer_identity(
        &self,
        timeout: Duration,
    ) -> Result<LocalComputerIdentity, LocalClientError> {
        let local = CoreManagementServiceClient::new(self.rpc.clone())
            .get_local_environment(&GetLocalEnvironmentRequest {}, deadline(timeout))
            .await
            .map_err(map_rpc_error)?;
        Ok(LocalComputerIdentity {
            id: local.id.parse().map_err(LocalClientError::InvalidId)?,
            name: local.name,
        })
    }

    /// Reads the daemon's current Account link.
    pub async fn local_account_link(
        &self,
        timeout: Duration,
    ) -> Result<Option<LocalAccountLink>, LocalClientError> {
        CoreManagementServiceClient::new(self.rpc.clone())
            .get_account_link_status(&GetAccountLinkStatusRequest {}, deadline(timeout))
            .await
            .map_err(map_rpc_error)?
            .linked
            .map(LocalAccountLink::from_wire)
            .transpose()
    }

    /// Resolves the local Computer's origin for a prospective link, without linking it.
    pub async fn reported_environment_origin(
        &self,
        service: &ServiceOrigin,
        account_id: &AccountId,
        timeout: Duration,
    ) -> Result<ReportedEnvironmentOrigin, LocalClientError> {
        let response = CoreManagementServiceClient::new(self.rpc.clone())
            .get_reported_environment_origin(
                &GetReportedEnvironmentOriginRequest {
                    service: service.as_str().to_owned(),
                    account_id: account_id.to_string(),
                },
                deadline(timeout),
            )
            .await
            .map_err(map_rpc_error)?;
        conversions::reported_environment_origin(response)
    }

    /// Links the local Computer using the current Account session.
    pub async fn link_local_account(
        &self,
        service: &str,
        bearer: &str,
        timeout: Duration,
    ) -> Result<Option<LocalAccountLink>, LocalClientError> {
        CoreManagementServiceClient::new(self.rpc.clone())
            .link_account(
                &LinkAccountRequest {
                    service: service.to_owned(),
                    bearer: Some(bearer.to_owned()),
                    replaces: None,
                },
                deadline(timeout),
            )
            .await
            .map_err(map_rpc_error)?
            .linked
            .map(LocalAccountLink::from_wire)
            .transpose()
    }

    /// Issues a single-use Add-device code for this Environment.
    pub async fn issue_add_device_code(
        &self,
        timeout: Duration,
    ) -> Result<IssuedAddDeviceCode, LocalClientError> {
        let issued: IssueAddDeviceCodeResponse = self
            .rpc
            .unary(
                owner_access_service::methods::ISSUE_ADD_DEVICE_CODE,
                &IssueAddDeviceCodeRequest {},
                deadline(timeout),
            )
            .await
            .map_err(map_rpc_error)?;
        Ok(IssuedAddDeviceCode {
            code: issued.code,
            expires_at_ms: issued.expires_at_ms,
            environment_id: issued
                .environment_id
                .parse()
                .map_err(LocalClientError::InvalidId)?,
            fingerprint: issued.fingerprint,
            policy_enforced: issued.policy_enforced,
        })
    }

    /// Reads Access's current outcome for a code issued by this Environment.
    pub async fn get_add_device_code_status(
        &self,
        code: &str,
        timeout: Duration,
    ) -> Result<OwnerAddDeviceStatus, LocalClientError> {
        let response: GetAddDeviceCodeStatusResponse = self
            .rpc
            .unary(
                owner_access_service::methods::GET_ADD_DEVICE_CODE_STATUS,
                &GetAddDeviceCodeStatusRequest {
                    code: code.to_owned(),
                },
                deadline(timeout),
            )
            .await
            .map_err(map_rpc_error)?;
        match AddDeviceCodeState::try_from(response.state).ok() {
            Some(AddDeviceCodeState::Waiting) => Ok(OwnerAddDeviceStatus::Waiting),
            Some(AddDeviceCodeState::Redeemed) => Ok(OwnerAddDeviceStatus::Redeemed {
                device_name: if response.has_device_name {
                    response.device_name
                } else {
                    String::new()
                },
            }),
            Some(AddDeviceCodeState::Pending) => response
                .approval
                .map(|approval| {
                    PendingDeviceApproval::from_wire(approval).map(OwnerAddDeviceStatus::Pending)
                })
                .transpose()?
                .ok_or_else(|| {
                    LocalClientError::Rpc("The pending request has no approval details".into())
                }),
            Some(AddDeviceCodeState::Denied) => Ok(OwnerAddDeviceStatus::Denied),
            Some(AddDeviceCodeState::Cancelled) => Ok(OwnerAddDeviceStatus::Cancelled),
            Some(AddDeviceCodeState::Expired) => Ok(OwnerAddDeviceStatus::Expired),
            Some(AddDeviceCodeState::Revoked) => Ok(OwnerAddDeviceStatus::Revoked),
            _ => Err(LocalClientError::Rpc(
                "The daemon returned an unsupported Add-device code status".into(),
            )),
        }
    }

    /// Invalidates an unused Add-device code.
    pub async fn cancel_add_device_code(
        &self,
        code: &str,
        timeout: Duration,
    ) -> Result<(), LocalClientError> {
        let _: CancelAddDeviceCodeResponse = self
            .rpc
            .unary(
                owner_access_service::methods::CANCEL_ADD_DEVICE_CODE,
                &CancelAddDeviceCodeRequest {
                    code: code.to_owned(),
                },
                deadline(timeout),
            )
            .await
            .map_err(map_rpc_error)?;
        Ok(())
    }

    pub async fn approve_reviewed_device(
        &self,
        device_id: &DeviceId,
        code: String,
        expires_at_ms: i64,
        timeout: Duration,
    ) -> Result<bool, LocalClientError> {
        self.rpc
            .unary::<_, ApproveOwnerDeviceResponse>(
                owner_access_service::methods::APPROVE_OWNER_DEVICE,
                &ApproveOwnerDeviceRequest {
                    device_id: device_id.to_string(),
                    has_expected_approval: true,
                    expected_code: code,
                    expected_expires_at_ms: expires_at_ms,
                },
                deadline(timeout),
            )
            .await
            .map(|response| response.done)
            .map_err(map_rpc_error)
    }

    /// Opens a dedicated raw mux stream speaking revision 10 binary terminal records
    /// (`InteractiveTerminal` priority, compression strictly disabled per ADR-0072).
    pub fn open_terminal_records_stream(&self) -> Result<MuxStream, MuxError> {
        self.open_terminal_records_stream_with_priority(StreamPriority::InteractiveTerminal)
    }

    /// Opens a dedicated raw mux stream speaking revision 10 binary terminal records using an
    /// explicit mux lane priority (`InteractiveTerminal` for the focused pane, `BackgroundTerminal`
    /// for unfocused panes per ADR-0087 Gate 7).
    pub fn open_terminal_records_stream_with_priority(
        &self,
        priority: StreamPriority,
    ) -> Result<MuxStream, MuxError> {
        let header = OpenHeader {
            method: METHOD_TERMINAL_RECORDS.to_owned(),
            deadline_ms: 0,
            trace_id: new_trace_id().to_string(),
        };
        self.session.open_stream(
            &StreamOptions::new(priority)
                .with_compressible(false)
                .with_metadata(encode_open_header(&header)),
        )
    }

    /// Opens a raw policy-approved mux stream on the local Host daemon Unix socket session.
    pub fn open_raw_stream(&self, options: &StreamOptions) -> Result<MuxStream, MuxError> {
        self.session.open_stream(options)
    }

    /// Resolves with a close reason when the underlying mux session closes unexpectedly.
    pub fn wait_closed(&self) -> impl Future<Output = String> + Send + 'static {
        let session = self.session.clone();
        async move { session.closed().await.to_string() }
    }

    pub fn close(&self) {
        self.session.close("client done");
    }
}

impl From<RpcError> for LocalClientError {
    fn from(err: RpcError) -> Self {
        map_rpc_error(err)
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
            if domain_code == codes::UPDATE_CLIENT {
                return LocalClientError::UpdateClient { daemon_version };
            }
            if domain_code == codes::UPDATE_DAEMON
                || status == sigo_rpc::StatusCode::Unimplemented as i32
            {
                return LocalClientError::UpdateDaemon { daemon_version };
            }
            if status == sigo_rpc::StatusCode::PermissionDenied as i32 {
                return LocalClientError::PermissionDenied;
            }
            if !domain_code.is_empty() {
                let request_id = details
                    .get("request_id")
                    .or_else(|| details.get("requestId"))
                    .and_then(|v| v.parse().ok());
                return LocalClientError::Domain {
                    code: domain_code,
                    message,
                    details: Box::new(DomainDetails {
                        request_id,
                        required_version: details.get("required_version").cloned(),
                        next: details.get("next").cloned(),
                    }),
                };
            }
            if status == sigo_rpc::StatusCode::Unauthenticated as i32 {
                return LocalClientError::PermissionDenied;
            }
            LocalClientError::Rpc(if message.is_empty() {
                format!("status={status} code={domain_code}")
            } else {
                message
            })
        }
        other => LocalClientError::RpcFailure(other),
    }
}

#[cfg(test)]
mod deadline_tests {
    use std::time::Duration;

    use super::deadline_ms;

    #[test]
    fn deadline_ms_saturates_instead_of_wrapping() {
        assert_eq!(deadline_ms(Duration::from_millis(1_500)), 1_500);
        assert_eq!(deadline_ms(Duration::MAX), u64::MAX);
    }
}
