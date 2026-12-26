//! Lightweight async client for calling the local Host daemon over its Unix socket (ADR-0072).

use std::path::Path;
use std::time::Duration;

use prost::Message;
use sigo_channel::MuxError;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions, SessionRole};
use sigo_protocol::access::v1::{
    AddDeviceCodeState, ApproveOwnerDeviceRequest, ApproveOwnerDeviceResponse,
    CancelAddDeviceCodeRequest, CancelAddDeviceCodeResponse, ConfirmOwnerDeviceRequest,
    ConfirmOwnerDeviceResponse, DenyOwnerDeviceRequest, DenyOwnerDeviceResponse,
    GetAddDeviceCodeStatusRequest, GetAddDeviceCodeStatusResponse, IssueAddDeviceCodeRequest,
    IssueAddDeviceCodeResponse, ListOwnerDevicesRequest, ListOwnerDevicesResponse,
    RestoreOwnerDeviceRequest, RestoreOwnerDeviceResponse, RevokeOwnerDeviceRequest,
    RevokeOwnerDeviceResponse, SetOwnerPolicyRequest, SetOwnerPolicyResponse, owner_access_service,
};
use sigo_protocol::conversations::v1::{
    ConversationsServiceClient, GetCallerContextRequest, GetCallerContextResponse,
    native_explainer_service,
};
use sigo_protocol::environment::v1::{
    CallRemoteWorkbenchRequest, CallRemoteWorkbenchResponse, ConnectPeerEnvironmentRequest,
    ConnectPeerEnvironmentResponse, CoreManagementServiceClient, DiagnosticsRequest,
    DiagnosticsResponse, EnvironmentServiceClient, ExecRemoteTerminalProgramRequest,
    ExecRemoteTerminalProgramResponse, GetAccountLinkStatusRequest, GetLocalEnvironmentRequest,
    HelloRequest, HelloResponse, LinkAccountRequest, LinkedAccountInfo, ListRemoteAgentsRequest,
    ListRemoteAgentsResponse, ListRemoteDevicesRequest, ListRemoteDevicesResponse,
    MutateEnvironmentRequest, MutateEnvironmentResponse, PeerEnvironmentServiceClient, PingRequest,
    PingResponse, PrepareRestartRequest, PrepareRestartResponse, RefreshLinkRequest,
    RefreshLinkResponse, RemoteTerminalAttachInit, RemoteTerminalAttachReply,
    ReplyRemoteAgentRequest, ReplyRemoteAgentResponse, SendRemoteTerminalInputRequest,
    SendRemoteTerminalInputResponse, StatusRequest, StatusResponse, StopRemoteAgentRequest,
    StopRemoteAgentResponse, UpdatePeerEnvironmentRequest, UpdatePeerEnvironmentResponse,
    WaitRemoteAgentRequest, WaitRemoteAgentResponse, WatchActivityRequest, WatchActivityResponse,
    environment_service,
};
use sigo_protocol::explainers::v1::{AnswerRequest, AnswerResponse, explainer_service};
use sigo_protocol::terminals::v1::{
    AgentServiceClient, ExecProgramRequest, ExecProgramResponse, GetCatalogRequest,
    GetCatalogResponse, ListAgentsRequest, ListAgentsResponse, ReadScreenRequest,
    ReadScreenResponse, ReplyAgentRequest, ReplyAgentResponse, SendInputRequest, SendInputResponse,
    StopAgentRequest, StopAgentResponse, TerminalServiceClient, WaitAgentRequest,
    WaitAgentResponse, WorkbenchServiceClient,
};
use sigo_protocol::workspaces::v1::{
    CatalogRequest, CatalogResponse, ForgetRequest, ForgetResponse, GetDocumentRequest,
    GetDocumentResponse, GetProjectRequest, GetProjectResponse, GetTaskRequest, GetTaskResponse,
    ListDocumentsRequest, ListDocumentsResponse, ListProjectsRequest, ListProjectsResponse,
    ListTasksRequest, ListTasksResponse, MutateRequest, MutateResponse, SelectWorkspaceRequest,
    SelectWorkspaceResponse, WorkspaceReplicaServiceClient,
};
use sigo_protocol::{
    METHOD_PEER_ENVIRONMENT_ATTACH, METHOD_TERMINAL_RECORDS, SUPPORTED_PROTOCOL_VERSIONS,
};
use sigo_rpc::{
    OpenHeader, RpcCallOptions, RpcCallStream, RpcClient, RpcError, ServerResponseStream,
    encode_open_header, new_trace_id,
};
use sigo_types::error::codes;
use sigo_types::id::{AccountId, ApprovalRequestId, DeviceId, EnvironmentId};
use thiserror::Error;
use tokio::net::UnixStream;

use crate::paths::{SocketPermissionError, inspect_native_socket};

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

    #[error("{message}")]
    Domain {
        code: String,
        message: String,
        request_id: Option<ApprovalRequestId>,
        /// Contract version named by a `sync_contract_mismatch`.
        required_version: Option<String>,
    },

    #[error("RPC call failed: {0}")]
    Rpc(String),
}

pub struct LocalComputerIdentity {
    pub id: EnvironmentId,
    pub name: String,
}

pub struct LocalAccountLink {
    pub service: String,
    pub account_id: AccountId,
}

impl TryFrom<LinkedAccountInfo> for LocalAccountLink {
    type Error = LocalClientError;

    fn try_from(value: LinkedAccountInfo) -> Result<Self, Self::Error> {
        Ok(Self {
            service: value.service,
            account_id: value
                .account_id
                .parse()
                .map_err(|err: sigo_types::id::IdError| LocalClientError::Rpc(err.to_string()))?,
        })
    }
}

pub struct IssuedAddDeviceCode {
    pub code: String,
    pub expires_at_ms: i64,
    pub environment_id: EnvironmentId,
    pub fingerprint: String,
    pub policy_enforced: bool,
}

pub enum OwnerAddDeviceStatus {
    Waiting,
    Redeemed { device_name: String },
    Pending(sigo_protocol::access::v1::PendingApproval),
    Denied,
    Cancelled,
    Expired,
    Revoked,
}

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

    /// Exposes the underlying `RpcClient` for arbitrary Protobuf RPC calls over this Unix socket.
    pub fn rpc(&self) -> &RpcClient {
        &self.rpc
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
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        self.rpc
            .unary(environment_service::methods::HELLO, &req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Resolves the terminal and conversation of this native caller when available.
    pub async fn caller_context(
        &self,
        timeout: Duration,
    ) -> Result<GetCallerContextResponse, LocalClientError> {
        let options = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        ConversationsServiceClient::new(self.rpc.clone())
            .get_caller_context(&GetCallerContextRequest {}, options)
            .await
            .map_err(map_rpc_error)
    }

    /// Accepts an explicit answer or clarifying question from an assigned local Explainer follow-up agent.
    pub async fn answer_explainer(
        &self,
        answer: String,
        needs_you: bool,
        choices: Vec<String>,
        checked: bool,
        timeout: Duration,
    ) -> Result<AnswerResponse, LocalClientError> {
        let options = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        self.rpc
            .unary(
                explainer_service::methods::ANSWER,
                &AnswerRequest {
                    answer,
                    needs_you,
                    choices,
                    checked,
                },
                options,
            )
            .await
            .map_err(map_rpc_error)
    }

    pub async fn native_explainer(
        &self,
        request: &sigo_protocol::conversations::v1::NativeExplainerServiceExecuteRequest,
        timeout: Duration,
    ) -> Result<
        sigo_protocol::conversations::v1::NativeExplainerServiceExecuteResponse,
        LocalClientError,
    > {
        let options = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        self.rpc
            .unary(native_explainer_service::methods::EXECUTE, request, options)
            .await
            .map_err(map_rpc_error)
    }

    /// Watches `EnvironmentService/WatchActivity`: the current activity, then every change of it.
    pub async fn watch_activity(
        &self,
    ) -> Result<ServerResponseStream<WatchActivityResponse>, LocalClientError> {
        EnvironmentServiceClient::new(self.rpc.clone())
            .watch_activity(&WatchActivityRequest {}, RpcCallOptions::default())
            .await
            .map_err(map_rpc_error)
    }

    /// Queries `EnvironmentService/Status` (returns cached status from daemon).
    pub async fn status(&self, timeout: Duration) -> Result<StatusResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout).max(1),
            ..Default::default()
        };
        self.rpc
            .unary(
                environment_service::methods::STATUS,
                &StatusRequest {},
                opts,
            )
            .await
            .map_err(map_rpc_error)
    }

    /// Queries `EnvironmentService/Diagnostics` (live core/relay/degraded modules).
    pub async fn diagnostics(
        &self,
        timeout: Duration,
    ) -> Result<DiagnosticsResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        self.rpc
            .unary(
                environment_service::methods::DIAGNOSTICS,
                &DiagnosticsRequest {},
                opts,
            )
            .await
            .map_err(map_rpc_error)
    }

    /// Executes `EnvironmentService/Ping` (typed liveness check).
    pub async fn ping(&self, timeout: Duration) -> Result<PingResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        EnvironmentServiceClient::new(self.rpc.clone())
            .ping(&PingRequest {}, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Executes `TerminalService/SendInput` (exact UTF-8 bytes without pressing Enter).
    pub async fn send_terminal_input(
        &self,
        req: &SendInputRequest,
        timeout: Duration,
    ) -> Result<SendInputResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        TerminalServiceClient::new(self.rpc.clone())
            .send_input(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Executes `TerminalService/ExecProgram` in the terminal's foreground working directory.
    pub async fn exec_terminal_program(
        &self,
        req: &ExecProgramRequest,
        timeout: Duration,
    ) -> Result<ExecProgramResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        TerminalServiceClient::new(self.rpc.clone())
            .exec_program(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Queries `AgentService/ListAgents` for projected local agents.
    pub async fn list_agents(
        &self,
        timeout: Duration,
    ) -> Result<ListAgentsResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        AgentServiceClient::new(self.rpc.clone())
            .list_agents(&ListAgentsRequest {}, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Opens an `AgentService/WaitAgent` server-streaming RPC call.
    pub async fn wait_agent(
        &self,
        req: &WaitAgentRequest,
        timeout: Duration,
    ) -> Result<ServerResponseStream<WaitAgentResponse>, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        AgentServiceClient::new(self.rpc.clone())
            .wait_agent(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Executes `AgentService/ReplyAgent` to answer a verified blocked Request.
    pub async fn reply_agent(
        &self,
        req: &ReplyAgentRequest,
        timeout: Duration,
    ) -> Result<ReplyAgentResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        AgentServiceClient::new(self.rpc.clone())
            .reply_agent(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Executes `AgentService/StopAgent` to stop an agent's current turn.
    pub async fn stop_agent(
        &self,
        req: &StopAgentRequest,
        timeout: Duration,
    ) -> Result<StopAgentResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        AgentServiceClient::new(self.rpc.clone())
            .stop_agent(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Triggers a planned seamless restart handoff (`EnvironmentService/PrepareRestart`).
    pub async fn prepare_restart(
        &self,
        next_executable: Option<String>,
        timeout: Duration,
    ) -> Result<PrepareRestartResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        let req = PrepareRestartRequest {
            next_executable: next_executable.unwrap_or_default(),
        };
        EnvironmentServiceClient::new(self.rpc.clone())
            .prepare_restart(&req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `EnvironmentService/MutateEnvironment` (rename or unlink through the local daemon).
    pub async fn mutate_environment(
        &self,
        req: &MutateEnvironmentRequest,
        timeout: Duration,
    ) -> Result<MutateEnvironmentResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        EnvironmentServiceClient::new(self.rpc.clone())
            .mutate_environment(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `EnvironmentService/RefreshLink` to wake the Relay supervisor immediately.
    pub async fn refresh_link(
        &self,
        timeout: Duration,
    ) -> Result<RefreshLinkResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        EnvironmentServiceClient::new(self.rpc.clone())
            .refresh_link(&RefreshLinkRequest {}, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Queries `WorkbenchService/GetCatalog` for local targets (including Remote machines),
    /// Spaces, and Terminals.
    pub async fn get_workbench_catalog(
        &self,
        timeout: Duration,
    ) -> Result<GetCatalogResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        WorkbenchServiceClient::new(self.rpc.clone())
            .get_catalog(&GetCatalogRequest {}, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Queries `WorkbenchService/ReadScreen` for a local or Remote machine Terminal's screen text.
    pub async fn read_workbench_screen(
        &self,
        req: &ReadScreenRequest,
        timeout: Duration,
    ) -> Result<ReadScreenResponse, RpcError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        WorkbenchServiceClient::new(self.rpc.clone())
            .read_screen(req, opts)
            .await
    }

    /// Invokes any unary RPC method by full path with raw Protobuf payloads, preserving structured
    /// `RpcError::Status` trailers for descriptor-driven `sigo api`.
    pub async fn call_unary_bytes(
        &self,
        method: &str,
        request: Vec<u8>,
        timeout: Duration,
    ) -> Result<Vec<u8>, RpcError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        self.rpc.unary_bytes(method, request, opts).await
    }

    /// Invokes any server-streaming RPC method by full path with raw Protobuf payloads, preserving
    /// structured `RpcError::Status` trailers for descriptor-driven `sigo api`.
    pub async fn call_server_stream_bytes(
        &self,
        method: &str,
        request: Vec<u8>,
        timeout: Duration,
    ) -> Result<RpcCallStream, RpcError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        self.rpc.server_stream_bytes(method, request, opts).await
    }

    /// Calls `WorkspaceReplicaService/Catalog`.
    pub async fn workspace_catalog(
        &self,
        req: &CatalogRequest,
        timeout: Duration,
    ) -> Result<CatalogResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .catalog(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/SelectWorkspace`.
    pub async fn workspace_select(
        &self,
        req: &SelectWorkspaceRequest,
        timeout: Duration,
    ) -> Result<SelectWorkspaceResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .select_workspace(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/ListTasks`.
    pub async fn workspace_list_tasks(
        &self,
        req: &ListTasksRequest,
        timeout: Duration,
    ) -> Result<ListTasksResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .list_tasks(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/GetTask`.
    pub async fn workspace_get_task(
        &self,
        req: &GetTaskRequest,
        timeout: Duration,
    ) -> Result<GetTaskResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .get_task(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/ListDocuments`.
    pub async fn workspace_list_documents(
        &self,
        req: &ListDocumentsRequest,
        timeout: Duration,
    ) -> Result<ListDocumentsResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .list_documents(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/GetDocument`.
    pub async fn workspace_get_document(
        &self,
        req: &GetDocumentRequest,
        timeout: Duration,
    ) -> Result<GetDocumentResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .get_document(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/ListProjects`.
    pub async fn workspace_list_projects(
        &self,
        req: &ListProjectsRequest,
        timeout: Duration,
    ) -> Result<ListProjectsResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .list_projects(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/GetProject`.
    pub async fn workspace_get_project(
        &self,
        req: &GetProjectRequest,
        timeout: Duration,
    ) -> Result<GetProjectResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .get_project(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/Mutate`.
    pub async fn workspace_mutate(
        &self,
        req: &MutateRequest,
        timeout: Duration,
    ) -> Result<MutateResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .mutate(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/Forget`.
    pub async fn workspace_forget(
        &self,
        req: &ForgetRequest,
        timeout: Duration,
    ) -> Result<ForgetResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .forget(req, opts)
            .await
            .map_err(map_rpc_error)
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
            id: local
                .id
                .parse()
                .map_err(|err: sigo_types::id::IdError| LocalClientError::Rpc(err.to_string()))?,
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
            .map(TryInto::try_into)
            .transpose()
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
            .map(TryInto::try_into)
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
                .map_err(|err: sigo_types::id::IdError| LocalClientError::Rpc(err.to_string()))?,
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
                .map(OwnerAddDeviceStatus::Pending)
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

    /// Calls `OwnerAccessService/ListOwnerDevices`.
    pub async fn list_owner_devices(
        &self,
        timeout: Duration,
    ) -> Result<ListOwnerDevicesResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        self.rpc
            .unary(
                owner_access_service::methods::LIST_OWNER_DEVICES,
                &ListOwnerDevicesRequest {},
                opts,
            )
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `OwnerAccessService/SetOwnerPolicy`.
    pub async fn set_owner_policy(
        &self,
        policy: &str,
        timeout: Duration,
    ) -> Result<SetOwnerPolicyResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        self.rpc
            .unary(
                owner_access_service::methods::SET_OWNER_POLICY,
                &SetOwnerPolicyRequest {
                    policy: policy.to_owned(),
                },
                opts,
            )
            .await
            .map_err(map_rpc_error)
    }

    pub async fn approve_reviewed_device(
        &self,
        device_id: &DeviceId,
        code: String,
        expires_at_ms: i64,
        timeout: Duration,
    ) -> Result<ApproveOwnerDeviceResponse, LocalClientError> {
        self.approve_owner_device(
            &ApproveOwnerDeviceRequest {
                device_id: device_id.to_string(),
                has_expected_approval: true,
                expected_code: code,
                expected_expires_at_ms: expires_at_ms,
            },
            timeout,
        )
        .await
    }

    /// Calls `OwnerAccessService/ApproveOwnerDevice`.
    pub async fn approve_owner_device(
        &self,
        req: &ApproveOwnerDeviceRequest,
        timeout: Duration,
    ) -> Result<ApproveOwnerDeviceResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        self.rpc
            .unary(
                owner_access_service::methods::APPROVE_OWNER_DEVICE,
                req,
                opts,
            )
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `OwnerAccessService/DenyOwnerDevice`.
    pub async fn deny_owner_device(
        &self,
        device_id: &DeviceId,
        timeout: Duration,
    ) -> Result<DenyOwnerDeviceResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        self.rpc
            .unary(
                owner_access_service::methods::DENY_OWNER_DEVICE,
                &DenyOwnerDeviceRequest {
                    device_id: device_id.to_string(),
                },
                opts,
            )
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `OwnerAccessService/ConfirmOwnerDevice`.
    pub async fn confirm_owner_device(
        &self,
        device_id: &DeviceId,
        timeout: Duration,
    ) -> Result<ConfirmOwnerDeviceResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        self.rpc
            .unary(
                owner_access_service::methods::CONFIRM_OWNER_DEVICE,
                &ConfirmOwnerDeviceRequest {
                    device_id: device_id.to_string(),
                },
                opts,
            )
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `OwnerAccessService/RevokeOwnerDevice`.
    pub async fn revoke_owner_device(
        &self,
        device_id: &DeviceId,
        timeout: Duration,
    ) -> Result<RevokeOwnerDeviceResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        self.rpc
            .unary(
                owner_access_service::methods::REVOKE_OWNER_DEVICE,
                &RevokeOwnerDeviceRequest {
                    device_id: device_id.to_string(),
                },
                opts,
            )
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `OwnerAccessService/RestoreOwnerDevice`.
    pub async fn restore_owner_device(
        &self,
        device_id: &DeviceId,
        timeout: Duration,
    ) -> Result<RestoreOwnerDeviceResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        self.rpc
            .unary(
                owner_access_service::methods::RESTORE_OWNER_DEVICE,
                &RestoreOwnerDeviceRequest {
                    device_id: device_id.to_string(),
                },
                opts,
            )
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `PeerEnvironmentService/ConnectPeerEnvironment` on the local Host daemon.
    pub async fn connect_peer_environment(
        &self,
        req: &ConnectPeerEnvironmentRequest,
        timeout: Duration,
    ) -> Result<ConnectPeerEnvironmentResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        PeerEnvironmentServiceClient::new(self.rpc.clone())
            .connect_peer_environment(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `PeerEnvironmentService/ListRemoteDevices` on the local Host daemon.
    pub async fn list_remote_devices(
        &self,
        req: &ListRemoteDevicesRequest,
        timeout: Duration,
    ) -> Result<ListRemoteDevicesResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        PeerEnvironmentServiceClient::new(self.rpc.clone())
            .list_remote_devices(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `PeerEnvironmentService/CallRemoteWorkbench` on the local Host daemon.
    pub async fn call_remote_workbench(
        &self,
        req: &CallRemoteWorkbenchRequest,
        timeout: Duration,
    ) -> Result<CallRemoteWorkbenchResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        PeerEnvironmentServiceClient::new(self.rpc.clone())
            .call_remote_workbench(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `PeerEnvironmentService/ListRemoteAgents` on the local Host daemon.
    pub async fn list_remote_agents(
        &self,
        req: &ListRemoteAgentsRequest,
        timeout: Duration,
    ) -> Result<ListRemoteAgentsResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        PeerEnvironmentServiceClient::new(self.rpc.clone())
            .list_remote_agents(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Opens a `PeerEnvironmentService/WaitRemoteAgent` server-streaming RPC call on the local Host daemon.
    pub async fn wait_remote_agent(
        &self,
        req: &WaitRemoteAgentRequest,
        timeout: Duration,
    ) -> Result<ServerResponseStream<WaitRemoteAgentResponse>, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        PeerEnvironmentServiceClient::new(self.rpc.clone())
            .wait_remote_agent(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `PeerEnvironmentService/ReplyRemoteAgent` on the local Host daemon.
    pub async fn reply_remote_agent(
        &self,
        req: &ReplyRemoteAgentRequest,
        timeout: Duration,
    ) -> Result<ReplyRemoteAgentResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        PeerEnvironmentServiceClient::new(self.rpc.clone())
            .reply_remote_agent(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `PeerEnvironmentService/StopRemoteAgent` on the local Host daemon.
    pub async fn stop_remote_agent(
        &self,
        req: &StopRemoteAgentRequest,
        timeout: Duration,
    ) -> Result<StopRemoteAgentResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        PeerEnvironmentServiceClient::new(self.rpc.clone())
            .stop_remote_agent(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `PeerEnvironmentService/SendRemoteTerminalInput` on the local Host daemon.
    pub async fn send_remote_terminal_input(
        &self,
        req: &SendRemoteTerminalInputRequest,
        timeout: Duration,
    ) -> Result<SendRemoteTerminalInputResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        PeerEnvironmentServiceClient::new(self.rpc.clone())
            .send_remote_terminal_input(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `PeerEnvironmentService/ExecRemoteTerminalProgram` on the local Host daemon.
    pub async fn exec_remote_terminal_program(
        &self,
        req: &ExecRemoteTerminalProgramRequest,
        timeout: Duration,
    ) -> Result<ExecRemoteTerminalProgramResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        PeerEnvironmentServiceClient::new(self.rpc.clone())
            .exec_remote_terminal_program(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `PeerEnvironmentService/UpdatePeerEnvironment` on the local Host daemon.
    pub async fn update_peer_environment(
        &self,
        req: &UpdatePeerEnvironmentRequest,
        timeout: Duration,
    ) -> Result<UpdatePeerEnvironmentResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: deadline_ms(timeout),
            ..Default::default()
        };
        PeerEnvironmentServiceClient::new(self.rpc.clone())
            .update_peer_environment(req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Opens a raw local Unix socket mux stream for remote CLI terminal attach bridged over Relay,
    /// performs the `RemoteTerminalAttachInit` / `RemoteTerminalAttachReply` handshake, and returns
    /// the ready stream plus handshake reply (`InteractiveTerminal` priority, uncompressed).
    pub async fn open_remote_terminal_attach(
        &self,
        init: &RemoteTerminalAttachInit,
        timeout: Duration,
    ) -> Result<(MuxStream, RemoteTerminalAttachReply), LocalClientError> {
        let header = OpenHeader {
            method: METHOD_PEER_ENVIRONMENT_ATTACH.to_owned(),
            deadline_ms: 0,
            trace_id: new_trace_id().to_string(),
        };
        let stream = self
            .session
            .open_stream(
                &StreamOptions::new(StreamPriority::InteractiveTerminal)
                    .with_compressible(false)
                    .with_metadata(encode_open_header(&header)),
            )
            .map_err(|err| LocalClientError::Rpc(err.to_string()))?;

        if let Err(err) = stream.send(init.encode_to_vec()).await {
            stream.reset();
            return Err(LocalClientError::Rpc(err.to_string()));
        }

        let reply_bytes = match tokio::time::timeout(timeout, stream.recv()).await {
            Ok(Ok(Some(bytes))) => bytes,
            Ok(Ok(None)) => {
                stream.reset();
                return Err(LocalClientError::Rpc(
                    "remote attach stream closed".to_owned(),
                ));
            }
            Ok(Err(err)) => {
                stream.reset();
                return Err(LocalClientError::Rpc(err.to_string()));
            }
            Err(_) => {
                stream.reset();
                return Err(LocalClientError::Rpc(
                    "timed out waiting for remote attach reply".to_owned(),
                ));
            }
        };

        let reply = RemoteTerminalAttachReply::decode(reply_bytes.as_slice()).map_err(|err| {
            stream.reset();
            LocalClientError::Rpc(format!("invalid remote attach reply: {err}"))
        })?;
        Ok((stream, reply))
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
                let required_version = details.get("required_version").cloned();
                return LocalClientError::Domain {
                    code: domain_code,
                    message,
                    request_id,
                    required_version,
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
        other => LocalClientError::Rpc(other.to_string()),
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
