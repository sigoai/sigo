//! Cross-Computer initiator CLI client over the local Host daemon's `PeerEnvironmentService`
//! and raw `AttachTerminal` Unix socket tunnel (ADR-0063, ADR-0072).

use sigo_types::id::EnvironmentId;
use std::path::Path;
use std::time::Duration;

use sigo_channel::session::MuxStream;
use sigo_daemon_client::{LocalClientError, LocalDaemonClient};
use sigo_protocol::environment::v1::call_remote_workbench_request::Operation as WorkbenchOp;
use sigo_protocol::environment::v1::{
    CallRemoteWorkbenchRequest, ConnectPeerEnvironmentRequest, ExecRemoteTerminalProgramRequest,
    GetRemoteWorkbenchCatalogRequest, ListRemoteAgentsRequest, ListRemoteDevicesRequest,
    ListRemoteDevicesResponse, PeerEnvironmentOutcome, PeerEnvironmentTarget,
    RemoteTerminalAttachInit, RemoteWorkbenchScreenQuery, ReplyRemoteAgentRequest,
    SendRemoteTerminalInputRequest, StopRemoteAgentRequest, UpdatePeerEnvironmentRequest,
    WaitRemoteAgentRequest,
};
use sigo_protocol::terminals::v1::{
    EnvironmentCatalog, ExecProgramRequest, ExecProgramResponse, ListAgentsResponse,
    ReadScreenRequest, ReadScreenResponse, ReplyAgentRequest, ReplyAgentResponse, SendInputRequest,
    SendInputResponse, StopAgentRequest, StopAgentResponse, WaitAgentRequest,
};
use sigo_records::records::TerminalReference;
use sigo_rpc::ServerResponseStream;

use crate::codes::ErrorCode;
use crate::computer::{CatalogEntry, ComputerCatalog, require_generation};
use crate::failure::{
    FailureContext, local_client_failure, local_service_unconfirmed, reported_failure,
};
use crate::output::CliError;

const LOCAL_DAEMON_CHECK_TIMEOUT: Duration = Duration::from_secs(2);

/// Classified failure while calling a remote Computer through the local Host daemon.
#[derive(Debug)]
pub enum RemoteConnectError {
    /// The originating local Host daemon is offline or unreachable.
    /// Callers MUST NOT trigger Cloud environment wake on this error.
    LocalUnavailable(CliError),
    /// The remote Computer is offline on Relay (eligible for Cloud wake during attach).
    ComputerOffline(CliError),
    /// Transient remote connection failure (eligible for Cloud wake during attach).
    Unconfirmed(CliError),
    /// The remote Computer holds this Computer's request until someone approves it there.
    PendingApproval {
        verification_code: String,
        error: CliError,
    },
    /// Policy, auth, or link-generation error (MUST NOT trigger Cloud wake).
    Other(CliError),
}

impl RemoteConnectError {
    pub fn into_cli_error(self) -> CliError {
        match self {
            Self::LocalUnavailable(err)
            | Self::ComputerOffline(err)
            | Self::Unconfirmed(err)
            | Self::PendingApproval { error: err, .. }
            | Self::Other(err) => err,
        }
    }

    pub fn is_cloud_wake_eligible(&self) -> bool {
        matches!(self, Self::ComputerOffline(_) | Self::Unconfirmed(_))
    }
}

/// Metadata returned when `PeerEnvironmentService/ConnectPeerEnvironment` succeeds.
pub struct RemoteConnectInfo {
    pub version: String,
    pub allow_remote_writes: bool,
    pub local_allow_remote_writes: bool,
}

/// Active remote terminal attach stream bridged through the local Host daemon Unix socket.
pub struct RemoteAttachStream {
    pub client: LocalDaemonClient,
    pub stream: MuxStream,
    pub writable: bool,
}

fn pending_approval_error(code: &str, computer_id: &EnvironmentId) -> RemoteConnectError {
    RemoteConnectError::PendingApproval {
        verification_code: code.to_owned(),
        error: CliError::new(
            ErrorCode::ApprovalRequired,
            format!("Approve this Computer on the selected Computer. Verification code {code}."),
            format!(
                "In the selected Computer's Devices settings or sigo device list, check the verification code and approve this Computer. Then run sigo computer connect {computer_id}."
            ),
        ),
    }
}

pub(crate) fn report_remote_failure(code: &str, computer_id: &EnvironmentId) -> RemoteConnectError {
    let error = CliError::from_domain(
        reported_failure(code),
        FailureContext::RemoteComputer { computer_id },
    );
    match code {
        "computer_offline" => RemoteConnectError::ComputerOffline(error),
        "account_mismatch"
        | "sign_in_required"
        | "link_changed"
        | "device_revoked"
        | "remote_write_disabled"
        | "update_client"
        | "update_daemon"
        | "computer_version_unknown"
        | "update_unavailable"
        | "unconfirmed" => RemoteConnectError::Other(error),
        _ => RemoteConnectError::Unconfirmed(error),
    }
}

fn map_local_client_error(err: LocalClientError) -> RemoteConnectError {
    let answered = matches!(
        err,
        LocalClientError::Domain { .. }
            | LocalClientError::UpdateClient { .. }
            | LocalClientError::UpdateDaemon { .. }
    );
    let error = CliError::from_domain(local_client_failure(err), FailureContext::RemotePath);
    if answered {
        RemoteConnectError::Other(error)
    } else {
        RemoteConnectError::LocalUnavailable(error)
    }
}

pub(crate) fn build_remote_target(
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
) -> Result<PeerEnvironmentTarget, RemoteConnectError> {
    let Some(ref link) = catalog.link else {
        return Err(RemoteConnectError::Other(CliError::new(
            ErrorCode::AccountMismatch,
            "Link this Computer to the account before connecting to another Computer.",
            "sigo computer link",
        )));
    };
    if link.ended.is_some() || link.service != catalog.service.as_str() {
        return Err(RemoteConnectError::Other(CliError::new(
            ErrorCode::AccountMismatch,
            "Both Computers must be linked to the same Sigo account and Service.",
            "sigo computer link",
        )));
    }
    let generation =
        require_generation(entry.generation.as_deref()).map_err(RemoteConnectError::Other)?;
    Ok(PeerEnvironmentTarget {
        service_origin: catalog.service.as_str().to_owned(),
        environment_id: entry.computer.id.to_string(),
        generation: generation.to_owned(),
        bearer: catalog.bearer.expose_secret().to_owned(),
    })
}

/// Checks that the originating local Host daemon is running before performing remote access
/// or spending Cloud runtime on a wake request.
pub async fn ensure_local_daemon_running(state_dir: &Path) -> Result<(), RemoteConnectError> {
    match LocalDaemonClient::connect(state_dir, LOCAL_DAEMON_CHECK_TIMEOUT).await {
        Ok(client) => {
            client.close();
            Ok(())
        }
        Err(_) => Err(RemoteConnectError::LocalUnavailable(
            local_service_unconfirmed(),
        )),
    }
}

/// Connects to a remote Computer via the local Host daemon (`PeerEnvironmentService/ConnectPeerEnvironment`).
pub(crate) async fn connect_remote_computer(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
    timeout: Duration,
) -> Result<RemoteConnectInfo, RemoteConnectError> {
    let target = build_remote_target(catalog, entry)?;
    let client = LocalDaemonClient::connect(state_dir, LOCAL_DAEMON_CHECK_TIMEOUT)
        .await
        .map_err(map_local_client_error)?;
    let resp = client
        .connect_peer_environment(
            &ConnectPeerEnvironmentRequest {
                target: Some(target),
            },
            timeout,
        )
        .await;
    client.close();
    let resp = resp.map_err(map_local_client_error)?;

    match PeerEnvironmentOutcome::try_from(resp.outcome) {
        Ok(PeerEnvironmentOutcome::Connected) => Ok(RemoteConnectInfo {
            version: resp.version,
            allow_remote_writes: resp.allow_remote_writes,
            local_allow_remote_writes: resp.local_allow_remote_writes,
        }),
        Ok(PeerEnvironmentOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Lists Trusted devices on a remote Computer via `PeerEnvironmentService/ListRemoteDevices`.
pub(crate) async fn list_remote_devices(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
    timeout: Duration,
) -> Result<ListRemoteDevicesResponse, RemoteConnectError> {
    let target = build_remote_target(catalog, entry)?;
    let client = LocalDaemonClient::connect(state_dir, LOCAL_DAEMON_CHECK_TIMEOUT)
        .await
        .map_err(map_local_client_error)?;
    let resp = client
        .list_remote_devices(
            &ListRemoteDevicesRequest {
                target: Some(target),
            },
            timeout,
        )
        .await;
    client.close();
    let resp = resp.map_err(map_local_client_error)?;

    match PeerEnvironmentOutcome::try_from(resp.outcome) {
        Ok(PeerEnvironmentOutcome::Devices) => Ok(resp),
        Ok(PeerEnvironmentOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Fetches a remote Computer's workbench catalog via `PeerEnvironmentService/CallRemoteWorkbench`.
pub(crate) async fn get_remote_workbench_catalog(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
    timeout: Duration,
) -> Result<EnvironmentCatalog, RemoteConnectError> {
    let target = build_remote_target(catalog, entry)?;
    let client = LocalDaemonClient::connect(state_dir, LOCAL_DAEMON_CHECK_TIMEOUT)
        .await
        .map_err(map_local_client_error)?;
    let resp = client
        .call_remote_workbench(
            &CallRemoteWorkbenchRequest {
                target: Some(target),
                operation: Some(WorkbenchOp::Catalog(GetRemoteWorkbenchCatalogRequest {})),
            },
            timeout,
        )
        .await;
    client.close();
    let resp = resp.map_err(map_local_client_error)?;

    match PeerEnvironmentOutcome::try_from(resp.outcome) {
        Ok(PeerEnvironmentOutcome::Catalog) => {
            let Some(cat) = resp.catalog else {
                return Err(RemoteConnectError::Unconfirmed(CliError::new(
                    ErrorCode::Failed,
                    "Unexpected Computer catalog reply.",
                    "sigo terminal list",
                )));
            };
            Ok(cat)
        }
        Ok(PeerEnvironmentOutcome::Unavailable) => {
            if resp.unavailable_reason == "core_unavailable" {
                Err(RemoteConnectError::ComputerOffline(CliError::new(
                    ErrorCode::ComputerOffline,
                    "The selected core is unavailable.",
                    "sigo status",
                )))
            } else {
                Err(RemoteConnectError::Other(CliError::new(
                    ErrorCode::Failed,
                    "The selected Terminal is unavailable.",
                    "sigo terminal list",
                )))
            }
        }
        Ok(PeerEnvironmentOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Reads a remote Terminal screen via `PeerEnvironmentService/CallRemoteWorkbench`.
pub(crate) async fn read_remote_workbench_screen(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
    req: &ReadScreenRequest,
    timeout: Duration,
) -> Result<ReadScreenResponse, RemoteConnectError> {
    let target = build_remote_target(catalog, entry)?;
    let client = LocalDaemonClient::connect(state_dir, LOCAL_DAEMON_CHECK_TIMEOUT)
        .await
        .map_err(map_local_client_error)?;
    let query = RemoteWorkbenchScreenQuery {
        reference: req.reference.clone(),
        lines: req.lines,
    };
    let resp = client
        .call_remote_workbench(
            &CallRemoteWorkbenchRequest {
                target: Some(target),
                operation: Some(WorkbenchOp::Screen(query)),
            },
            timeout,
        )
        .await;
    client.close();
    let resp = resp.map_err(map_local_client_error)?;

    match PeerEnvironmentOutcome::try_from(resp.outcome) {
        Ok(PeerEnvironmentOutcome::Screen) => Ok(ReadScreenResponse {
            text: resp.screen.map(|s| s.text).unwrap_or_default(),
        }),
        Ok(PeerEnvironmentOutcome::Unavailable) => {
            if resp.unavailable_reason == "core_unavailable" {
                Err(RemoteConnectError::ComputerOffline(CliError::new(
                    ErrorCode::ComputerOffline,
                    "The selected core is unavailable.",
                    "sigo status",
                )))
            } else {
                Err(RemoteConnectError::Other(CliError::new(
                    ErrorCode::Failed,
                    "The selected Terminal is unavailable.",
                    "sigo terminal list",
                )))
            }
        }
        Ok(PeerEnvironmentOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Opens a remote terminal attach stream bridged through the local Host daemon Unix socket
/// (`PeerEnvironmentService/AttachTerminal`), returning the raw records stream and
/// combined source + target write-gate authorization.
pub(crate) async fn open_remote_terminal_attach(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
    reference: &TerminalReference,
    timeout: Duration,
) -> Result<RemoteAttachStream, RemoteConnectError> {
    let target = build_remote_target(catalog, entry)?;
    let client = LocalDaemonClient::connect(state_dir, timeout)
        .await
        .map_err(map_local_client_error)?;
    let init = RemoteTerminalAttachInit {
        target: Some(target),
        environment_id: reference.environment_id.to_string(),
        core_id: reference.core_id.to_string(),
        terminal_id: reference.address.to_string(),
    };
    let (stream, reply) = match client.open_remote_terminal_attach(&init, timeout).await {
        Ok(pair) => pair,
        Err(err) => {
            client.close();
            return Err(map_local_client_error(err));
        }
    };

    match PeerEnvironmentOutcome::try_from(reply.outcome) {
        Ok(PeerEnvironmentOutcome::Ready) => Ok(RemoteAttachStream {
            client,
            stream,
            writable: reply.writable,
        }),
        Ok(PeerEnvironmentOutcome::Pending) => {
            stream.close();
            client.close();
            Err(pending_approval_error(
                &reply.verification_code,
                &entry.computer.id,
            ))
        }
        _ => {
            stream.close();
            client.close();
            Err(report_remote_failure(&reply.error_code, &entry.computer.id))
        }
    }
}

/// Active remote agent wait RPC stream through the local Host daemon Unix socket.
pub struct RemoteAgentWaitStream {
    pub client: LocalDaemonClient,
    pub stream: ServerResponseStream<sigo_protocol::environment::v1::WaitRemoteAgentResponse>,
}

/// Lists agents on a remote Computer via `PeerEnvironmentService/ListRemoteAgents`.
pub(crate) async fn list_remote_agents(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
    timeout: Duration,
) -> Result<ListAgentsResponse, RemoteConnectError> {
    let target = build_remote_target(catalog, entry)?;
    let client = LocalDaemonClient::connect(state_dir, LOCAL_DAEMON_CHECK_TIMEOUT)
        .await
        .map_err(map_local_client_error)?;
    let resp = client
        .list_remote_agents(
            &ListRemoteAgentsRequest {
                target: Some(target),
            },
            timeout,
        )
        .await;
    client.close();
    let resp = resp.map_err(map_local_client_error)?;

    match PeerEnvironmentOutcome::try_from(resp.outcome) {
        Ok(PeerEnvironmentOutcome::Agents) => Ok(ListAgentsResponse {
            entries: resp.entries,
            error_code: resp.agent_error_code,
        }),
        Ok(PeerEnvironmentOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Opens a server-streaming `PeerEnvironmentService/WaitRemoteAgent` call via the local Host daemon.
pub(crate) async fn open_remote_agent_wait(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
    req: &WaitAgentRequest,
    timeout: Duration,
) -> Result<RemoteAgentWaitStream, RemoteConnectError> {
    let target = build_remote_target(catalog, entry)?;
    let client = LocalDaemonClient::connect(state_dir, LOCAL_DAEMON_CHECK_TIMEOUT)
        .await
        .map_err(map_local_client_error)?;
    let wait_req = WaitRemoteAgentRequest {
        target: Some(target),
        reference: req.reference.clone(),
        has_created_at: req.has_created_at,
        created_at: req.created_at,
        timeout_ms: req.timeout_ms,
    };
    let stream = match client.wait_remote_agent(&wait_req, timeout).await {
        Ok(stream) => stream,
        Err(err) => {
            client.close();
            return Err(map_local_client_error(err));
        }
    };
    Ok(RemoteAgentWaitStream { client, stream })
}

/// Replies to a remote agent's current Request via `PeerEnvironmentService/ReplyRemoteAgent`.
pub(crate) async fn reply_remote_agent(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
    req: &ReplyAgentRequest,
    timeout: Duration,
) -> Result<ReplyAgentResponse, RemoteConnectError> {
    let target = build_remote_target(catalog, entry)?;
    let client = LocalDaemonClient::connect(state_dir, LOCAL_DAEMON_CHECK_TIMEOUT)
        .await
        .map_err(map_local_client_error)?;
    let remote_req = ReplyRemoteAgentRequest {
        target: Some(target),
        request: req.request.clone(),
        input_kind: req.input_kind,
        input_value: req.input_value.clone(),
    };
    let resp = client.reply_remote_agent(&remote_req, timeout).await;
    client.close();
    let resp = resp.map_err(map_local_client_error)?;

    match PeerEnvironmentOutcome::try_from(resp.outcome) {
        Ok(PeerEnvironmentOutcome::AgentReply) => Ok(ReplyAgentResponse {
            status: resp.status,
            error_code: resp.agent_error_code,
            agent: resp.agent,
        }),
        Ok(PeerEnvironmentOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Stops a remote agent's current turn via `PeerEnvironmentService/StopRemoteAgent`.
pub(crate) async fn stop_remote_agent(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
    req: &StopAgentRequest,
    timeout: Duration,
) -> Result<StopAgentResponse, RemoteConnectError> {
    let target = build_remote_target(catalog, entry)?;
    let client = LocalDaemonClient::connect(state_dir, LOCAL_DAEMON_CHECK_TIMEOUT)
        .await
        .map_err(map_local_client_error)?;
    let remote_req = StopRemoteAgentRequest {
        target: Some(target),
        reference: req.reference.clone(),
        has_created_at: req.has_created_at,
        created_at: req.created_at,
        turn: req.turn,
        state: req.state,
        has_since: req.has_since,
        since: req.since,
    };
    let resp = client.stop_remote_agent(&remote_req, timeout).await;
    client.close();
    let resp = resp.map_err(map_local_client_error)?;

    match PeerEnvironmentOutcome::try_from(resp.outcome) {
        Ok(PeerEnvironmentOutcome::AgentStopped) => Ok(StopAgentResponse {
            stopped: resp.stopped,
            error_code: resp.agent_error_code,
        }),
        Ok(PeerEnvironmentOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Sends exact bytes to a remote Terminal via `PeerEnvironmentService/SendRemoteTerminalInput`.
pub(crate) async fn send_remote_terminal_input(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
    req: &SendInputRequest,
    timeout: Duration,
) -> Result<SendInputResponse, RemoteConnectError> {
    let target = build_remote_target(catalog, entry)?;
    let client = LocalDaemonClient::connect(state_dir, LOCAL_DAEMON_CHECK_TIMEOUT)
        .await
        .map_err(map_local_client_error)?;
    let remote_req = SendRemoteTerminalInputRequest {
        target: Some(target),
        reference: req.reference.clone(),
        data: req.data.clone(),
    };
    let resp = client
        .send_remote_terminal_input(&remote_req, timeout)
        .await;
    client.close();
    let resp = resp.map_err(map_local_client_error)?;

    match PeerEnvironmentOutcome::try_from(resp.outcome) {
        Ok(PeerEnvironmentOutcome::TerminalSent) => Ok(SendInputResponse {
            accepted: resp.accepted,
            error_code: resp.terminal_error_code,
        }),
        Ok(PeerEnvironmentOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Executes a program in a remote Terminal's working directory via
/// `PeerEnvironmentService/ExecRemoteTerminalProgram`.
pub(crate) async fn exec_remote_terminal_program(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
    req: &ExecProgramRequest,
    timeout: Duration,
) -> Result<ExecProgramResponse, RemoteConnectError> {
    let target = build_remote_target(catalog, entry)?;
    let client = LocalDaemonClient::connect(state_dir, LOCAL_DAEMON_CHECK_TIMEOUT)
        .await
        .map_err(map_local_client_error)?;
    let remote_req = ExecRemoteTerminalProgramRequest {
        target: Some(target),
        reference: req.reference.clone(),
        argv: req.argv.clone(),
        timeout_seconds: req.timeout_seconds,
    };
    let resp = client
        .exec_remote_terminal_program(&remote_req, timeout)
        .await;
    client.close();
    let resp = resp.map_err(map_local_client_error)?;

    match PeerEnvironmentOutcome::try_from(resp.outcome) {
        Ok(PeerEnvironmentOutcome::TerminalExecuted) => Ok(ExecProgramResponse {
            stdout: resp.stdout,
            stderr: resp.stderr,
            has_exit_code: resp.has_exit_code,
            exit_code: resp.exit_code,
            timed_out: resp.timed_out,
            truncated: resp.truncated,
            error_code: resp.terminal_error_code,
        }),
        Ok(PeerEnvironmentOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Requests a signed runtime update on a remote Computer via
/// `PeerEnvironmentService/UpdatePeerEnvironment`.
pub(crate) async fn update_remote_computer(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
    timeout: Duration,
) -> Result<(), RemoteConnectError> {
    let target = build_remote_target(catalog, entry)?;
    let client = LocalDaemonClient::connect(state_dir, LOCAL_DAEMON_CHECK_TIMEOUT)
        .await
        .map_err(map_local_client_error)?;
    let resp = client
        .update_peer_environment(
            &UpdatePeerEnvironmentRequest {
                target: Some(target),
            },
            timeout,
        )
        .await;
    client.close();
    let resp = resp.map_err(map_local_client_error)?;

    match PeerEnvironmentOutcome::try_from(resp.outcome) {
        Ok(PeerEnvironmentOutcome::UpdateStarted) => Ok(()),
        Ok(PeerEnvironmentOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

pub(crate) fn pending_remote_approval_error(code: &str, computer_id: &EnvironmentId) -> CliError {
    pending_approval_error(code, computer_id).into_cli_error()
}
