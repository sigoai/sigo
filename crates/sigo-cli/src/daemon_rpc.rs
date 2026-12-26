//! CLI wire adapters over the authenticated local daemon connection.

use std::path::Path;
use std::time::Duration;

use prost::Message;

use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::MuxStream;
use sigo_protocol::access::v1::{
    ApproveOwnerDeviceRequest, ApproveOwnerDeviceResponse, ConfirmOwnerDeviceRequest,
    ConfirmOwnerDeviceResponse, DenyOwnerDeviceRequest, DenyOwnerDeviceResponse,
    ListOwnerDevicesRequest, ListOwnerDevicesResponse, RestoreOwnerDeviceRequest,
    RestoreOwnerDeviceResponse, RevokeOwnerDeviceRequest, RevokeOwnerDeviceResponse,
    SetOwnerPolicyRequest, SetOwnerPolicyResponse, owner_access_service,
};
use sigo_protocol::conversations::v1::native_explainer_service;
use sigo_protocol::environment::v1::{
    CallRemoteWorkbenchRequest, CallRemoteWorkbenchResponse, ConnectPeerEnvironmentRequest,
    ConnectPeerEnvironmentResponse, DiagnosticsRequest, DiagnosticsResponse,
    EnvironmentServiceClient, ExecRemoteTerminalProgramRequest, ExecRemoteTerminalProgramResponse,
    HelloRequest, HelloResponse, ListRemoteAgentsRequest, ListRemoteAgentsResponse,
    ListRemoteDevicesRequest, ListRemoteDevicesResponse, MutateEnvironmentRequest,
    MutateEnvironmentResponse, PeerEnvironmentServiceClient, RefreshLinkRequest,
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
use sigo_protocol::{METHOD_PEER_ENVIRONMENT_ATTACH, SUPPORTED_PROTOCOL_VERSIONS};
use sigo_rpc::{
    OpenHeader, RpcCallOptions, RpcError, ServerResponseStream, encode_open_header, new_trace_id,
};

use sigo_types::id::DeviceId;

use sigo_daemon_client::{LocalClientError, LocalDaemonClient};

mod workspace;

/// Saturate large deadlines instead of wrapping.
fn deadline(timeout: Duration) -> RpcCallOptions {
    RpcCallOptions {
        deadline_ms: u64::try_from(timeout.as_millis()).unwrap_or(u64::MAX),
        ..Default::default()
    }
}

/// CLI adapter for RPC responses that are decoded and rendered by commands.
pub struct CliDaemonClient(LocalDaemonClient);

impl std::ops::Deref for CliDaemonClient {
    type Target = LocalDaemonClient;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl CliDaemonClient {
    pub async fn connect(state_dir: &Path, timeout: Duration) -> Result<Self, LocalClientError> {
        LocalDaemonClient::connect(state_dir, timeout)
            .await
            .map(Self)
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
        self.rpc()
            .unary(environment_service::methods::HELLO, &req, deadline(timeout))
            .await
            .map_err(Into::into)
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
        let options = deadline(timeout);
        self.rpc()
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
            .map_err(Into::into)
    }

    pub async fn native_explainer(
        &self,
        request: &sigo_protocol::conversations::v1::NativeExplainerServiceExecuteRequest,
        timeout: Duration,
    ) -> Result<
        sigo_protocol::conversations::v1::NativeExplainerServiceExecuteResponse,
        LocalClientError,
    > {
        let options = deadline(timeout);
        self.rpc()
            .unary(native_explainer_service::methods::EXECUTE, request, options)
            .await
            .map_err(Into::into)
    }

    /// Watches `EnvironmentService/WatchActivity`: the current activity, then every change of it.
    pub async fn watch_activity(
        &self,
    ) -> Result<ServerResponseStream<WatchActivityResponse>, LocalClientError> {
        EnvironmentServiceClient::new(self.rpc().clone())
            .watch_activity(&WatchActivityRequest {}, RpcCallOptions::default())
            .await
            .map_err(Into::into)
    }

    /// Queries `EnvironmentService/Status` (returns cached status from daemon).
    pub async fn status(&self, timeout: Duration) -> Result<StatusResponse, LocalClientError> {
        let mut opts = deadline(timeout);
        opts.deadline_ms = opts.deadline_ms.max(1);
        self.rpc()
            .unary(
                environment_service::methods::STATUS,
                &StatusRequest {},
                opts,
            )
            .await
            .map_err(Into::into)
    }

    /// Queries `EnvironmentService/Diagnostics` (live core/relay/degraded modules).
    pub async fn diagnostics(
        &self,
        timeout: Duration,
    ) -> Result<DiagnosticsResponse, LocalClientError> {
        self.rpc()
            .unary(
                environment_service::methods::DIAGNOSTICS,
                &DiagnosticsRequest {},
                deadline(timeout),
            )
            .await
            .map_err(Into::into)
    }

    /// Executes `TerminalService/SendInput` (exact UTF-8 bytes without pressing Enter).
    pub async fn send_terminal_input(
        &self,
        req: &SendInputRequest,
        timeout: Duration,
    ) -> Result<SendInputResponse, LocalClientError> {
        TerminalServiceClient::new(self.rpc().clone())
            .send_input(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Executes `TerminalService/ExecProgram` in the terminal's foreground working directory.
    pub async fn exec_terminal_program(
        &self,
        req: &ExecProgramRequest,
        timeout: Duration,
    ) -> Result<ExecProgramResponse, LocalClientError> {
        TerminalServiceClient::new(self.rpc().clone())
            .exec_program(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Queries `AgentService/ListAgents` for projected local agents.
    pub async fn list_agents(
        &self,
        timeout: Duration,
    ) -> Result<ListAgentsResponse, LocalClientError> {
        AgentServiceClient::new(self.rpc().clone())
            .list_agents(&ListAgentsRequest {}, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Opens an `AgentService/WaitAgent` server-streaming RPC call.
    pub async fn wait_agent(
        &self,
        req: &WaitAgentRequest,
        timeout: Duration,
    ) -> Result<ServerResponseStream<WaitAgentResponse>, LocalClientError> {
        AgentServiceClient::new(self.rpc().clone())
            .wait_agent(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Executes `AgentService/ReplyAgent` to answer a verified blocked Request.
    pub async fn reply_agent(
        &self,
        req: &ReplyAgentRequest,
        timeout: Duration,
    ) -> Result<ReplyAgentResponse, LocalClientError> {
        AgentServiceClient::new(self.rpc().clone())
            .reply_agent(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Executes `AgentService/StopAgent` to stop an agent's current turn.
    pub async fn stop_agent(
        &self,
        req: &StopAgentRequest,
        timeout: Duration,
    ) -> Result<StopAgentResponse, LocalClientError> {
        AgentServiceClient::new(self.rpc().clone())
            .stop_agent(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `EnvironmentService/MutateEnvironment` (rename or unlink through the local daemon).
    pub async fn mutate_environment(
        &self,
        req: &MutateEnvironmentRequest,
        timeout: Duration,
    ) -> Result<MutateEnvironmentResponse, LocalClientError> {
        EnvironmentServiceClient::new(self.rpc().clone())
            .mutate_environment(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `EnvironmentService/RefreshLink` to wake the Relay supervisor immediately.
    pub async fn refresh_link(
        &self,
        timeout: Duration,
    ) -> Result<RefreshLinkResponse, LocalClientError> {
        EnvironmentServiceClient::new(self.rpc().clone())
            .refresh_link(&RefreshLinkRequest {}, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Queries `WorkbenchService/GetCatalog` for local targets (including Remote machines),
    /// Spaces, and Terminals.
    pub async fn get_workbench_catalog(
        &self,
        timeout: Duration,
    ) -> Result<GetCatalogResponse, LocalClientError> {
        WorkbenchServiceClient::new(self.rpc().clone())
            .get_catalog(&GetCatalogRequest {}, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Queries `WorkbenchService/ReadScreen` for a local or Remote machine Terminal's screen text.
    pub async fn read_workbench_screen(
        &self,
        req: &ReadScreenRequest,
        timeout: Duration,
    ) -> Result<ReadScreenResponse, RpcError> {
        WorkbenchServiceClient::new(self.rpc().clone())
            .read_screen(req, deadline(timeout))
            .await
    }

    /// Calls `OwnerAccessService/ListOwnerDevices`.
    pub async fn list_owner_devices(
        &self,
        timeout: Duration,
    ) -> Result<ListOwnerDevicesResponse, LocalClientError> {
        self.rpc()
            .unary(
                owner_access_service::methods::LIST_OWNER_DEVICES,
                &ListOwnerDevicesRequest {},
                deadline(timeout),
            )
            .await
            .map_err(Into::into)
    }

    /// Calls `OwnerAccessService/SetOwnerPolicy`.
    pub async fn set_owner_policy(
        &self,
        policy: &str,
        timeout: Duration,
    ) -> Result<SetOwnerPolicyResponse, LocalClientError> {
        self.rpc()
            .unary(
                owner_access_service::methods::SET_OWNER_POLICY,
                &SetOwnerPolicyRequest {
                    policy: policy.to_owned(),
                },
                deadline(timeout),
            )
            .await
            .map_err(Into::into)
    }

    /// Calls `OwnerAccessService/ApproveOwnerDevice`.
    pub async fn approve_owner_device(
        &self,
        req: &ApproveOwnerDeviceRequest,
        timeout: Duration,
    ) -> Result<ApproveOwnerDeviceResponse, LocalClientError> {
        self.rpc()
            .unary(
                owner_access_service::methods::APPROVE_OWNER_DEVICE,
                req,
                deadline(timeout),
            )
            .await
            .map_err(Into::into)
    }

    /// Calls `OwnerAccessService/DenyOwnerDevice`.
    pub async fn deny_owner_device(
        &self,
        device_id: &DeviceId,
        timeout: Duration,
    ) -> Result<DenyOwnerDeviceResponse, LocalClientError> {
        self.rpc()
            .unary(
                owner_access_service::methods::DENY_OWNER_DEVICE,
                &DenyOwnerDeviceRequest {
                    device_id: device_id.to_string(),
                },
                deadline(timeout),
            )
            .await
            .map_err(Into::into)
    }

    /// Calls `OwnerAccessService/ConfirmOwnerDevice`.
    pub async fn confirm_owner_device(
        &self,
        device_id: &DeviceId,
        timeout: Duration,
    ) -> Result<ConfirmOwnerDeviceResponse, LocalClientError> {
        self.rpc()
            .unary(
                owner_access_service::methods::CONFIRM_OWNER_DEVICE,
                &ConfirmOwnerDeviceRequest {
                    device_id: device_id.to_string(),
                },
                deadline(timeout),
            )
            .await
            .map_err(Into::into)
    }

    /// Calls `OwnerAccessService/RevokeOwnerDevice`.
    pub async fn revoke_owner_device(
        &self,
        device_id: &DeviceId,
        timeout: Duration,
    ) -> Result<RevokeOwnerDeviceResponse, LocalClientError> {
        self.rpc()
            .unary(
                owner_access_service::methods::REVOKE_OWNER_DEVICE,
                &RevokeOwnerDeviceRequest {
                    device_id: device_id.to_string(),
                },
                deadline(timeout),
            )
            .await
            .map_err(Into::into)
    }

    /// Calls `OwnerAccessService/RestoreOwnerDevice`.
    pub async fn restore_owner_device(
        &self,
        device_id: &DeviceId,
        timeout: Duration,
    ) -> Result<RestoreOwnerDeviceResponse, LocalClientError> {
        self.rpc()
            .unary(
                owner_access_service::methods::RESTORE_OWNER_DEVICE,
                &RestoreOwnerDeviceRequest {
                    device_id: device_id.to_string(),
                },
                deadline(timeout),
            )
            .await
            .map_err(Into::into)
    }

    /// Calls `PeerEnvironmentService/ConnectPeerEnvironment` on the local Host daemon.
    pub async fn connect_peer_environment(
        &self,
        req: &ConnectPeerEnvironmentRequest,
        timeout: Duration,
    ) -> Result<ConnectPeerEnvironmentResponse, LocalClientError> {
        PeerEnvironmentServiceClient::new(self.rpc().clone())
            .connect_peer_environment(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `PeerEnvironmentService/ListRemoteDevices` on the local Host daemon.
    pub async fn list_remote_devices(
        &self,
        req: &ListRemoteDevicesRequest,
        timeout: Duration,
    ) -> Result<ListRemoteDevicesResponse, LocalClientError> {
        PeerEnvironmentServiceClient::new(self.rpc().clone())
            .list_remote_devices(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `PeerEnvironmentService/CallRemoteWorkbench` on the local Host daemon.
    pub async fn call_remote_workbench(
        &self,
        req: &CallRemoteWorkbenchRequest,
        timeout: Duration,
    ) -> Result<CallRemoteWorkbenchResponse, LocalClientError> {
        PeerEnvironmentServiceClient::new(self.rpc().clone())
            .call_remote_workbench(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `PeerEnvironmentService/ListRemoteAgents` on the local Host daemon.
    pub async fn list_remote_agents(
        &self,
        req: &ListRemoteAgentsRequest,
        timeout: Duration,
    ) -> Result<ListRemoteAgentsResponse, LocalClientError> {
        PeerEnvironmentServiceClient::new(self.rpc().clone())
            .list_remote_agents(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Opens a `PeerEnvironmentService/WaitRemoteAgent` server-streaming RPC call on the local Host daemon.
    pub async fn wait_remote_agent(
        &self,
        req: &WaitRemoteAgentRequest,
        timeout: Duration,
    ) -> Result<ServerResponseStream<WaitRemoteAgentResponse>, LocalClientError> {
        PeerEnvironmentServiceClient::new(self.rpc().clone())
            .wait_remote_agent(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `PeerEnvironmentService/ReplyRemoteAgent` on the local Host daemon.
    pub async fn reply_remote_agent(
        &self,
        req: &ReplyRemoteAgentRequest,
        timeout: Duration,
    ) -> Result<ReplyRemoteAgentResponse, LocalClientError> {
        PeerEnvironmentServiceClient::new(self.rpc().clone())
            .reply_remote_agent(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `PeerEnvironmentService/StopRemoteAgent` on the local Host daemon.
    pub async fn stop_remote_agent(
        &self,
        req: &StopRemoteAgentRequest,
        timeout: Duration,
    ) -> Result<StopRemoteAgentResponse, LocalClientError> {
        PeerEnvironmentServiceClient::new(self.rpc().clone())
            .stop_remote_agent(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `PeerEnvironmentService/SendRemoteTerminalInput` on the local Host daemon.
    pub async fn send_remote_terminal_input(
        &self,
        req: &SendRemoteTerminalInputRequest,
        timeout: Duration,
    ) -> Result<SendRemoteTerminalInputResponse, LocalClientError> {
        PeerEnvironmentServiceClient::new(self.rpc().clone())
            .send_remote_terminal_input(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `PeerEnvironmentService/ExecRemoteTerminalProgram` on the local Host daemon.
    pub async fn exec_remote_terminal_program(
        &self,
        req: &ExecRemoteTerminalProgramRequest,
        timeout: Duration,
    ) -> Result<ExecRemoteTerminalProgramResponse, LocalClientError> {
        PeerEnvironmentServiceClient::new(self.rpc().clone())
            .exec_remote_terminal_program(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `PeerEnvironmentService/UpdatePeerEnvironment` on the local Host daemon.
    pub async fn update_peer_environment(
        &self,
        req: &UpdatePeerEnvironmentRequest,
        timeout: Duration,
    ) -> Result<UpdatePeerEnvironmentResponse, LocalClientError> {
        PeerEnvironmentServiceClient::new(self.rpc().clone())
            .update_peer_environment(req, deadline(timeout))
            .await
            .map_err(Into::into)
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
            .open_raw_stream(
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
}
