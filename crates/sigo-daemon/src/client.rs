//! Lightweight async client for calling the local Host daemon over its Unix socket (ADR-0072).

use std::path::Path;
use std::time::Duration;

use prost::Message;
use sigo_channel::error::RpcError;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::rpc::{OpenHeader, RpcCallOptions, RpcCallStream, RpcClient, encode_open_header};
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions, SessionRole};
use sigo_protocol::access::v1::{
    ApproveOwnerDeviceRequest, ApproveOwnerDeviceResponse, ConfirmOwnerDeviceRequest,
    ConfirmOwnerDeviceResponse, DenyOwnerDeviceRequest, DenyOwnerDeviceResponse,
    ListOwnerDevicesRequest, ListOwnerDevicesResponse, RestoreOwnerDeviceRequest,
    RestoreOwnerDeviceResponse, RevokeOwnerDeviceRequest, RevokeOwnerDeviceResponse,
    SetOwnerPolicyRequest, SetOwnerPolicyResponse,
};
use sigo_protocol::conversations::v1::{GetCallerContextRequest, GetCallerContextResponse};
use sigo_protocol::environment::v1::{
    CallRemoteWorkbenchRequest, CallRemoteWorkbenchResponse, ConnectRemoteComputerRequest,
    ConnectRemoteComputerResponse, DiagnosticsRequest, DiagnosticsResponse,
    ExecRemoteTerminalProgramRequest, ExecRemoteTerminalProgramResponse, HelloRequest,
    HelloResponse, ListLocalDevicesRequest, ListLocalDevicesResponse, ListRemoteAgentsRequest,
    ListRemoteAgentsResponse, ListRemoteDevicesRequest, ListRemoteDevicesResponse,
    MutateComputerRequest, MutateComputerResponse, RefreshLinkRequest, RefreshLinkResponse,
    RemoteTerminalAttachInit, RemoteTerminalAttachReply, ReplyRemoteAgentRequest,
    ReplyRemoteAgentResponse, SendRemoteTerminalInputRequest, SendRemoteTerminalInputResponse,
    StatusRequest, StatusResponse, StopRemoteAgentRequest, StopRemoteAgentResponse,
    UpdateRemoteComputerRequest, UpdateRemoteComputerResponse, WaitRemoteAgentRequest,
};
use sigo_protocol::terminal::v1::{
    ExecProgramRequest, ExecProgramResponse, ListCatalogRequest, ListCatalogResponse,
    PrepareRestartRequest, PrepareRestartResponse, SendInputRequest, SendInputResponse,
};
use sigo_protocol::terminals::v1::{
    GetCatalogRequest, GetCatalogResponse, ListAgentsRequest, ListAgentsResponse,
    ReadScreenRequest, ReadScreenResponse, ReplyAgentRequest, ReplyAgentResponse, StopAgentRequest,
    StopAgentResponse, WaitAgentRequest,
};
use sigo_protocol::workspaces::v1::{
    CatalogRequest, CatalogResponse, ForgetRequest, ForgetResponse, GetDocumentRequest,
    GetDocumentResponse, GetProjectRequest, GetProjectResponse, GetTaskRequest, GetTaskResponse,
    ListDocumentsRequest, ListDocumentsResponse, ListProjectsRequest, ListProjectsResponse,
    ListTasksRequest, ListTasksResponse, MutateRequest, MutateResponse, SelectWorkspaceRequest,
    SelectWorkspaceResponse,
};
use sigo_protocol::{
    DOMAIN_CODE_UPDATE_CLIENT, DOMAIN_CODE_UPDATE_DAEMON, METHOD_AGENT_LIST, METHOD_AGENT_REPLY,
    METHOD_AGENT_STOP, METHOD_AGENT_WAIT, METHOD_COMPUTER_LIST_LOCAL_DEVICES,
    METHOD_COMPUTER_MUTATE, METHOD_COMPUTER_REFRESH_LINK, METHOD_CONVERSATIONS_GET_CALLER_CONTEXT,
    METHOD_ENVIRONMENT_DIAGNOSTICS, METHOD_ENVIRONMENT_HELLO, METHOD_ENVIRONMENT_STATUS,
    METHOD_OWNER_ACCESS_APPROVE_DEVICE, METHOD_OWNER_ACCESS_CONFIRM_DEVICE,
    METHOD_OWNER_ACCESS_DENY_DEVICE, METHOD_OWNER_ACCESS_LIST_DEVICES,
    METHOD_OWNER_ACCESS_RESTORE_DEVICE, METHOD_OWNER_ACCESS_REVOKE_DEVICE,
    METHOD_OWNER_ACCESS_SET_POLICY, METHOD_REMOTE_COMPUTER_ATTACH, METHOD_REMOTE_COMPUTER_CONNECT,
    METHOD_REMOTE_COMPUTER_EXEC_TERMINAL_PROGRAM, METHOD_REMOTE_COMPUTER_LIST_AGENTS,
    METHOD_REMOTE_COMPUTER_LIST_DEVICES, METHOD_REMOTE_COMPUTER_REPLY_AGENT,
    METHOD_REMOTE_COMPUTER_SEND_TERMINAL_INPUT, METHOD_REMOTE_COMPUTER_STOP_AGENT,
    METHOD_REMOTE_COMPUTER_UPDATE, METHOD_REMOTE_COMPUTER_WAIT_AGENT,
    METHOD_REMOTE_COMPUTER_WORKBENCH, METHOD_TERMINAL_EXEC_PROGRAM, METHOD_TERMINAL_LIST_CATALOG,
    METHOD_TERMINAL_PREPARE_RESTART, METHOD_TERMINAL_RECORDS, METHOD_TERMINAL_SEND_INPUT,
    METHOD_WORKBENCH_GET_CATALOG, METHOD_WORKBENCH_READ_SCREEN, METHOD_WORKSPACES_CATALOG,
    METHOD_WORKSPACES_FORGET, METHOD_WORKSPACES_GET_DOCUMENT, METHOD_WORKSPACES_GET_PROJECT,
    METHOD_WORKSPACES_GET_TASK, METHOD_WORKSPACES_LIST_DOCUMENTS, METHOD_WORKSPACES_LIST_PROJECTS,
    METHOD_WORKSPACES_LIST_TASKS, METHOD_WORKSPACES_MUTATE, METHOD_WORKSPACES_SELECT,
    SUPPORTED_PROTOCOL_VERSIONS,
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

    #[error("{message}")]
    Domain {
        code: String,
        message: String,
        request_id: Option<String>,
    },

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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_ENVIRONMENT_HELLO, &req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Resolves the terminal and conversation of this native caller when available.
    pub async fn caller_context(
        &self,
        timeout: Duration,
    ) -> Result<GetCallerContextResponse, LocalClientError> {
        let options = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(
                METHOD_CONVERSATIONS_GET_CALLER_CONTEXT,
                &GetCallerContextRequest {},
                options,
            )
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
    ) -> Result<crate::explainer_follow_ups::AnswerResponse, LocalClientError> {
        use crate::explainer_follow_ups::{ANSWER_METHOD, AnswerRequest};
        let options = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(
                ANSWER_METHOD,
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(
                sigo_protocol::METHOD_NATIVE_EXPLAINER_EXECUTE,
                request,
                options,
            )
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

    /// Queries `TerminalService/ListCatalog` for local targets, spaces, and terminals.
    pub async fn list_catalog(
        &self,
        timeout: Duration,
    ) -> Result<ListCatalogResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_TERMINAL_LIST_CATALOG, &ListCatalogRequest {}, opts)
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_TERMINAL_SEND_INPUT, req, opts)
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_TERMINAL_EXEC_PROGRAM, req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Queries `AgentService/ListAgents` for projected local agents.
    pub async fn list_agents(
        &self,
        timeout: Duration,
    ) -> Result<ListAgentsResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_AGENT_LIST, &ListAgentsRequest {}, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Opens an `AgentService/WaitAgent` server-streaming RPC call.
    pub async fn wait_agent(
        &self,
        req: &WaitAgentRequest,
        timeout: Duration,
    ) -> Result<RpcCallStream, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .server_stream_bytes(METHOD_AGENT_WAIT, req.encode_to_vec(), opts)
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_AGENT_REPLY, req, opts)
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_AGENT_STOP, req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Triggers a planned seamless restart handoff (`TerminalService/PrepareRestart`).
    pub async fn prepare_restart(
        &self,
        next_executable: Option<String>,
        timeout: Duration,
    ) -> Result<PrepareRestartResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        let req = PrepareRestartRequest {
            next_executable: next_executable.unwrap_or_default(),
        };
        self.rpc
            .unary(METHOD_TERMINAL_PREPARE_RESTART, &req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `ComputerService/MutateComputer` (rename or unlink through the local daemon).
    pub async fn mutate_computer(
        &self,
        req: &MutateComputerRequest,
        timeout: Duration,
    ) -> Result<MutateComputerResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_COMPUTER_MUTATE, req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `ComputerService/RefreshLink` to wake the Relay supervisor immediately.
    pub async fn refresh_link(
        &self,
        timeout: Duration,
    ) -> Result<RefreshLinkResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_COMPUTER_REFRESH_LINK, &RefreshLinkRequest {}, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `ComputerService/ListLocalDevices` to inspect local trusted devices.
    pub async fn list_local_devices(
        &self,
        timeout: Duration,
    ) -> Result<ListLocalDevicesResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(
                METHOD_COMPUTER_LIST_LOCAL_DEVICES,
                &ListLocalDevicesRequest {},
                opts,
            )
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_WORKBENCH_GET_CATALOG, &GetCatalogRequest {}, opts)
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_WORKBENCH_READ_SCREEN, req, opts)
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_WORKSPACES_CATALOG, req, opts)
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_WORKSPACES_SELECT, req, opts)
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_WORKSPACES_LIST_TASKS, req, opts)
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_WORKSPACES_GET_TASK, req, opts)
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_WORKSPACES_LIST_DOCUMENTS, req, opts)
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_WORKSPACES_GET_DOCUMENT, req, opts)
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_WORKSPACES_LIST_PROJECTS, req, opts)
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_WORKSPACES_GET_PROJECT, req, opts)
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_WORKSPACES_MUTATE, req, opts)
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_WORKSPACES_FORGET, req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `OwnerAccessService/ListOwnerDevices`.
    pub async fn list_owner_devices(
        &self,
        timeout: Duration,
    ) -> Result<ListOwnerDevicesResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(
                METHOD_OWNER_ACCESS_LIST_DEVICES,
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
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(
                METHOD_OWNER_ACCESS_SET_POLICY,
                &SetOwnerPolicyRequest {
                    policy: policy.to_owned(),
                },
                opts,
            )
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `OwnerAccessService/ApproveOwnerDevice`.
    pub async fn approve_owner_device(
        &self,
        req: &ApproveOwnerDeviceRequest,
        timeout: Duration,
    ) -> Result<ApproveOwnerDeviceResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_OWNER_ACCESS_APPROVE_DEVICE, req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `OwnerAccessService/DenyOwnerDevice`.
    pub async fn deny_owner_device(
        &self,
        device_id: &str,
        timeout: Duration,
    ) -> Result<DenyOwnerDeviceResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(
                METHOD_OWNER_ACCESS_DENY_DEVICE,
                &DenyOwnerDeviceRequest {
                    device_id: device_id.to_owned(),
                },
                opts,
            )
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `OwnerAccessService/ConfirmOwnerDevice`.
    pub async fn confirm_owner_device(
        &self,
        device_id: &str,
        timeout: Duration,
    ) -> Result<ConfirmOwnerDeviceResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(
                METHOD_OWNER_ACCESS_CONFIRM_DEVICE,
                &ConfirmOwnerDeviceRequest {
                    device_id: device_id.to_owned(),
                },
                opts,
            )
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `OwnerAccessService/RevokeOwnerDevice`.
    pub async fn revoke_owner_device(
        &self,
        device_id: &str,
        timeout: Duration,
    ) -> Result<RevokeOwnerDeviceResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(
                METHOD_OWNER_ACCESS_REVOKE_DEVICE,
                &RevokeOwnerDeviceRequest {
                    device_id: device_id.to_owned(),
                },
                opts,
            )
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `OwnerAccessService/RestoreOwnerDevice`.
    pub async fn restore_owner_device(
        &self,
        device_id: &str,
        timeout: Duration,
    ) -> Result<RestoreOwnerDeviceResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(
                METHOD_OWNER_ACCESS_RESTORE_DEVICE,
                &RestoreOwnerDeviceRequest {
                    device_id: device_id.to_owned(),
                },
                opts,
            )
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `RemoteComputerService/ConnectRemoteComputer` on the local Host daemon.
    pub async fn connect_remote_computer(
        &self,
        req: &ConnectRemoteComputerRequest,
        timeout: Duration,
    ) -> Result<ConnectRemoteComputerResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_REMOTE_COMPUTER_CONNECT, req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `RemoteComputerService/ListRemoteDevices` on the local Host daemon.
    pub async fn list_remote_devices(
        &self,
        req: &ListRemoteDevicesRequest,
        timeout: Duration,
    ) -> Result<ListRemoteDevicesResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_REMOTE_COMPUTER_LIST_DEVICES, req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `RemoteComputerService/CallRemoteWorkbench` on the local Host daemon.
    pub async fn call_remote_workbench(
        &self,
        req: &CallRemoteWorkbenchRequest,
        timeout: Duration,
    ) -> Result<CallRemoteWorkbenchResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_REMOTE_COMPUTER_WORKBENCH, req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `RemoteComputerService/ListRemoteAgents` on the local Host daemon.
    pub async fn list_remote_agents(
        &self,
        req: &ListRemoteAgentsRequest,
        timeout: Duration,
    ) -> Result<ListRemoteAgentsResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_REMOTE_COMPUTER_LIST_AGENTS, req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Opens a `RemoteComputerService/WaitRemoteAgent` server-streaming RPC call on the local Host daemon.
    pub async fn wait_remote_agent(
        &self,
        req: &WaitRemoteAgentRequest,
        timeout: Duration,
    ) -> Result<RpcCallStream, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .server_stream_bytes(METHOD_REMOTE_COMPUTER_WAIT_AGENT, req.encode_to_vec(), opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `RemoteComputerService/ReplyRemoteAgent` on the local Host daemon.
    pub async fn reply_remote_agent(
        &self,
        req: &ReplyRemoteAgentRequest,
        timeout: Duration,
    ) -> Result<ReplyRemoteAgentResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_REMOTE_COMPUTER_REPLY_AGENT, req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `RemoteComputerService/StopRemoteAgent` on the local Host daemon.
    pub async fn stop_remote_agent(
        &self,
        req: &StopRemoteAgentRequest,
        timeout: Duration,
    ) -> Result<StopRemoteAgentResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_REMOTE_COMPUTER_STOP_AGENT, req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `RemoteComputerService/SendRemoteTerminalInput` on the local Host daemon.
    pub async fn send_remote_terminal_input(
        &self,
        req: &SendRemoteTerminalInputRequest,
        timeout: Duration,
    ) -> Result<SendRemoteTerminalInputResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_REMOTE_COMPUTER_SEND_TERMINAL_INPUT, req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `RemoteComputerService/ExecRemoteTerminalProgram` on the local Host daemon.
    pub async fn exec_remote_terminal_program(
        &self,
        req: &ExecRemoteTerminalProgramRequest,
        timeout: Duration,
    ) -> Result<ExecRemoteTerminalProgramResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_REMOTE_COMPUTER_EXEC_TERMINAL_PROGRAM, req, opts)
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `RemoteComputerService/UpdateRemoteComputer` on the local Host daemon.
    pub async fn update_remote_computer(
        &self,
        req: &UpdateRemoteComputerRequest,
        timeout: Duration,
    ) -> Result<UpdateRemoteComputerResponse, LocalClientError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_REMOTE_COMPUTER_UPDATE, req, opts)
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
            method: METHOD_REMOTE_COMPUTER_ATTACH.to_owned(),
            deadline_ms: 0,
            trace_id: String::new(),
        };
        let stream = self
            .session
            .open_stream(
                StreamOptions::new(StreamPriority::InteractiveTerminal)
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

    /// Opens a dedicated raw mux stream speaking revision 7 binary terminal records
    /// (`InteractiveTerminal` priority, compression strictly disabled per ADR-0072).
    pub fn open_terminal_records_stream(&self) -> Result<MuxStream, LocalClientError> {
        let header = OpenHeader {
            method: METHOD_TERMINAL_RECORDS.to_owned(),
            deadline_ms: 0,
            trace_id: String::new(),
        };
        self.session
            .open_stream(
                StreamOptions::new(StreamPriority::InteractiveTerminal)
                    .with_compressible(false)
                    .with_metadata(encode_open_header(&header)),
            )
            .map_err(|err| LocalClientError::Rpc(err.to_string()))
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
            if status == sigo_channel::rpc::StatusCode::PermissionDenied as i32 {
                return LocalClientError::PermissionDenied;
            }
            if !domain_code.is_empty() {
                let request_id = details
                    .get("request_id")
                    .or_else(|| details.get("requestId"))
                    .filter(|v| !v.is_empty())
                    .cloned();
                return LocalClientError::Domain {
                    code: domain_code,
                    message,
                    request_id,
                };
            }
            if status == sigo_channel::rpc::StatusCode::Unauthenticated as i32 {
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
