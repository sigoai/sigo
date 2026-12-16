//! Cross-Computer initiator CLI client over the local Host daemon's `RemoteComputerService`
//! and raw `AttachTerminal` Unix socket tunnel (ADR-0063, ADR-0072).

use std::path::Path;
use std::time::Duration;

use sigo_channel::rpc::RpcCallStream;
use sigo_channel::session::MuxStream;
use sigo_daemon::client::{LocalClientError, LocalDaemonClient};
use sigo_protocol::environment::v1::call_remote_workbench_request::Operation as WorkbenchOp;
use sigo_protocol::environment::v1::{
    CallRemoteWorkbenchRequest, ConnectRemoteComputerRequest, ExecRemoteTerminalProgramRequest,
    GetRemoteWorkbenchCatalogRequest, ListRemoteAgentsRequest, ListRemoteDevicesRequest,
    ListRemoteDevicesResponse, RemoteAgentEntry, RemoteAgentRequest, RemoteComputerOutcome,
    RemoteComputerTarget, RemoteTerminalAttachInit, RemoteWorkbenchCatalog,
    RemoteWorkbenchScreenQuery, RemoteWorkbenchTerminalRef, ReplyRemoteAgentRequest,
    SendRemoteTerminalInputRequest, StopRemoteAgentRequest, UpdateRemoteComputerRequest,
    WaitRemoteAgentRequest,
};
use sigo_protocol::terminal::v1::{
    ExecProgramRequest, ExecProgramResponse, SendInputRequest, SendInputResponse,
};
use sigo_protocol::terminals::v1::{
    AgentEntry, AgentRequest, AgentTerminalRef, GetCatalogResponse, ListAgentsResponse,
    ReadScreenRequest, ReadScreenResponse, ReplyAgentRequest, ReplyAgentResponse, StopAgentRequest,
    StopAgentResponse, WaitAgentRequest, WorkbenchPane, WorkbenchSpace, WorkbenchTab,
    WorkbenchTarget, WorkbenchTerminal,
};
use sigo_records::records::TerminalReference;

use crate::codes::ErrorCode;
use crate::computer::{CatalogEntry, ComputerCatalog, require_generation};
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
    /// Policy, auth, approval, or link-generation error (MUST NOT trigger Cloud wake).
    Other(CliError),
}

impl RemoteConnectError {
    pub fn into_cli_error(self) -> CliError {
        match self {
            Self::LocalUnavailable(err)
            | Self::ComputerOffline(err)
            | Self::Unconfirmed(err)
            | Self::Other(err) => err,
        }
    }

    pub fn is_cloud_wake_eligible(&self) -> bool {
        matches!(self, Self::ComputerOffline(_) | Self::Unconfirmed(_))
    }
}

/// Metadata returned when `RemoteComputerService/ConnectRemoteComputer` succeeds.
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

fn local_daemon_unavailable_error() -> CliError {
    CliError::new(
        ErrorCode::ComputerOffline,
        "Could not confirm the request with the local Computer service.",
        "sigo status",
    )
}

fn pending_approval_error(code: &str, computer_id: &str) -> RemoteConnectError {
    RemoteConnectError::Other(CliError::new(
        ErrorCode::ApprovalRequired,
        format!("Approve this Computer on the selected Computer. Verification code {code}."),
        format!(
            "In the selected Computer's Devices settings or sigo device list, check the verification code and approve this Computer. Then run sigo computer connect {computer_id}."
        ),
    ))
}

pub(crate) fn report_remote_failure(code: &str, computer_id: &str) -> RemoteConnectError {
    match code {
        "account_mismatch" => RemoteConnectError::Other(CliError::new(
            ErrorCode::AccountMismatch,
            "Both Computers must be linked to the same Sigo account and Service.",
            "sigo computer link",
        )),
        "sign_in_required" => RemoteConnectError::Other(CliError::new(
            ErrorCode::SignInRequired,
            "Sign in to your Sigo account.",
            "sigo login",
        )),
        "link_changed" => RemoteConnectError::Other(CliError::new(
            ErrorCode::Failed,
            "The Computer's account link changed before the operation completed.",
            "Run sigo computer list and confirm the current link.",
        )),
        "computer_offline" => RemoteConnectError::ComputerOffline(CliError::new(
            ErrorCode::ComputerOffline,
            "The selected Computer is offline.",
            "sigo computer list",
        )),
        "device_revoked" => RemoteConnectError::Other(CliError::new(
            ErrorCode::Failed,
            "This Computer's access was revoked or denied by the selected Computer.",
            "Restore this device on the selected Computer before reconnecting.",
        )),
        "remote_write_disabled" => RemoteConnectError::Other(CliError::new(
            ErrorCode::RemoteWriteDisabled,
            "Cross-Computer writes are disabled by a Computer service.",
            "Run sigo update on the selected Computer.",
        )),
        "update_client" => RemoteConnectError::Other(CliError::new(
            ErrorCode::Failed,
            "This Sigo CLI is too old for the selected Computer service.",
            "sigo update",
        )),
        "update_daemon" => RemoteConnectError::Other(CliError::new(
            ErrorCode::Failed,
            "Update this computer. The selected Computer service is too old to connect.",
            "Run sigo update on that Computer and restart its Host daemon. If it still runs the old version, install the latest signed Sigo package locally and start the service again.",
        )),
        "computer_version_unknown" => RemoteConnectError::Other(CliError::new(
            ErrorCode::Failed,
            "Could not verify the selected Computer's channel identity or version.",
            format!(
                "Wait for the Computer to finish connecting, then retry sigo computer connect {computer_id}."
            ),
        )),
        "update_unavailable" => RemoteConnectError::Other(CliError::new(
            ErrorCode::Failed,
            "The selected Computer service has no compatible signed remote updater.",
            "Run sigo update on the selected Computer.",
        )),
        "unconfirmed" => RemoteConnectError::Other(CliError::new(
            ErrorCode::Failed,
            "Could not confirm whether the selected Computer started its signed update.",
            format!("Run sigo computer connect {computer_id} to check its version."),
        )),
        _ => RemoteConnectError::Unconfirmed(CliError::new(
            ErrorCode::Failed,
            "Could not confirm access to the selected Computer.",
            "sigo computer list",
        )),
    }
}

fn map_local_client_error(err: LocalClientError) -> RemoteConnectError {
    match err {
        LocalClientError::Domain {
            code,
            message,
            request_id,
        } => {
            if let Some(mapped) = CliError::operation_approval_error(&code, request_id) {
                return RemoteConnectError::Other(mapped);
            }
            RemoteConnectError::Other(CliError::new(ErrorCode::Failed, message, "sigo status"))
        }
        LocalClientError::UpdateClient { .. } => RemoteConnectError::Other(CliError::new(
            ErrorCode::Failed,
            "The local Computer service and this Sigo CLI could not negotiate remote Computer access.",
            "sigo update",
        )),
        LocalClientError::UpdateDaemon { .. } => RemoteConnectError::Other(CliError::new(
            ErrorCode::Failed,
            "The local Computer service and this Sigo CLI could not negotiate remote Computer access.",
            "Update Sigo and restart the local Computer service.",
        )),
        _ => RemoteConnectError::LocalUnavailable(local_daemon_unavailable_error()),
    }
}

pub(crate) fn build_remote_target(
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
) -> Result<RemoteComputerTarget, RemoteConnectError> {
    let Some(ref link) = catalog.link else {
        return Err(RemoteConnectError::Other(CliError::new(
            ErrorCode::AccountMismatch,
            "Link this Computer to the account before connecting to another Computer.",
            "sigo computer link",
        )));
    };
    if link.unlinked_at.is_some() || link.service != catalog.service.as_str() {
        return Err(RemoteConnectError::Other(CliError::new(
            ErrorCode::AccountMismatch,
            "Both Computers must be linked to the same Sigo account and Service.",
            "sigo computer link",
        )));
    }
    let generation =
        require_generation(entry.generation.as_deref()).map_err(RemoteConnectError::Other)?;
    Ok(RemoteComputerTarget {
        service_origin: catalog.service.as_str().to_owned(),
        computer_id: entry.computer.id.clone(),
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
            local_daemon_unavailable_error(),
        )),
    }
}

/// Connects to a remote Computer via the local Host daemon (`RemoteComputerService/ConnectRemoteComputer`).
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
        .connect_remote_computer(
            &ConnectRemoteComputerRequest {
                target: Some(target),
            },
            timeout,
        )
        .await;
    client.close();
    let resp = resp.map_err(map_local_client_error)?;

    match RemoteComputerOutcome::try_from(resp.outcome) {
        Ok(RemoteComputerOutcome::Connected) => Ok(RemoteConnectInfo {
            version: resp.version,
            allow_remote_writes: resp.allow_remote_writes,
            local_allow_remote_writes: resp.local_allow_remote_writes,
        }),
        Ok(RemoteComputerOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Lists Trusted devices on a remote Computer via `RemoteComputerService/ListRemoteDevices`.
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

    match RemoteComputerOutcome::try_from(resp.outcome) {
        Ok(RemoteComputerOutcome::Devices) => Ok(resp),
        Ok(RemoteComputerOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

fn remote_catalog_to_workbench(cat: RemoteWorkbenchCatalog) -> GetCatalogResponse {
    GetCatalogResponse {
        environment_id: cat.environment_id,
        name: cat.name,
        targets: cat
            .targets
            .into_iter()
            .map(|t| WorkbenchTarget {
                id: t.id,
                name: t.name,
                socket_path: t.socket_path,
                status: t.status,
                spaces: t
                    .spaces
                    .into_iter()
                    .map(|s| WorkbenchSpace {
                        id: s.id,
                        name: s.name,
                        checkout_directory: s.checkout_directory,
                        tabs: s
                            .tabs
                            .into_iter()
                            .map(|tab| WorkbenchTab {
                                id: tab.id,
                                name: tab.name,
                                panes: tab
                                    .panes
                                    .into_iter()
                                    .map(|p| WorkbenchPane {
                                        id: p.id,
                                        name: p.name,
                                        terminal_address: p.terminal_address,
                                    })
                                    .collect(),
                            })
                            .collect(),
                    })
                    .collect(),
                terminals: t
                    .terminals
                    .into_iter()
                    .map(|term| WorkbenchTerminal {
                        address: term.address,
                        name: term.name,
                        title: term.title,
                        state: term.state,
                    })
                    .collect(),
            })
            .collect(),
    }
}

/// Fetches a remote Computer's workbench catalog via `RemoteComputerService/CallRemoteWorkbench`.
pub(crate) async fn get_remote_workbench_catalog(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
    timeout: Duration,
) -> Result<GetCatalogResponse, RemoteConnectError> {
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

    match RemoteComputerOutcome::try_from(resp.outcome) {
        Ok(RemoteComputerOutcome::Catalog) => {
            let Some(cat) = resp.catalog else {
                return Err(RemoteConnectError::Unconfirmed(CliError::new(
                    ErrorCode::Failed,
                    "Unexpected Computer catalog reply.",
                    "sigo terminal list",
                )));
            };
            Ok(remote_catalog_to_workbench(cat))
        }
        Ok(RemoteComputerOutcome::Unavailable) => {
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
        Ok(RemoteComputerOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Reads a remote Terminal screen via `RemoteComputerService/CallRemoteWorkbench`.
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
        reference: req.reference.as_ref().map(|r| RemoteWorkbenchTerminalRef {
            environment_id: r.environment_id.clone(),
            core_id: r.core_id.clone(),
            address: r.address.clone(),
        }),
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

    match RemoteComputerOutcome::try_from(resp.outcome) {
        Ok(RemoteComputerOutcome::Screen) => Ok(ReadScreenResponse {
            text: resp.screen.map(|s| s.text).unwrap_or_default(),
        }),
        Ok(RemoteComputerOutcome::Unavailable) => {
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
        Ok(RemoteComputerOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Opens a remote terminal attach stream bridged through the local Host daemon Unix socket
/// (`RemoteComputerService/AttachTerminal`), returning the raw rev-7 records stream and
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
        environment_id: reference.environment_id.clone(),
        core_id: reference.core_id.clone(),
        address: reference.address.clone(),
    };
    let (stream, reply) = match client.open_remote_terminal_attach(&init, timeout).await {
        Ok(pair) => pair,
        Err(err) => {
            client.close();
            return Err(map_local_client_error(err));
        }
    };

    match RemoteComputerOutcome::try_from(reply.outcome) {
        Ok(RemoteComputerOutcome::Ready) => Ok(RemoteAttachStream {
            client,
            stream,
            writable: reply.writable,
        }),
        Ok(RemoteComputerOutcome::Pending) => {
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
    pub stream: RpcCallStream,
}

pub(crate) fn remote_agent_entry_to_proto(entry: RemoteAgentEntry) -> AgentEntry {
    AgentEntry {
        reference: entry.reference.map(|r| AgentTerminalRef {
            environment_id: r.environment_id,
            core_id: r.core_id,
            address: r.address,
        }),
        has_created_at: entry.has_created_at,
        created_at: entry.created_at,
        group: entry.group,
        state: entry.state,
        title: entry.title,
        agent: entry.agent,
        kind: entry.kind,
        has_message: entry.has_message,
        message: entry.message,
        has_progress: entry.has_progress,
        progress: entry.progress,
        has_since: entry.has_since,
        since: entry.since,
        turn: entry.turn,
        parent: entry.parent.map(|r| AgentTerminalRef {
            environment_id: r.environment_id,
            core_id: r.core_id,
            address: r.address,
        }),
        detached: entry.detached,
        cwd: entry.cwd,
        request: entry.request.map(|req| AgentRequest {
            reference: req.reference.map(|r| AgentTerminalRef {
                environment_id: r.environment_id,
                core_id: r.core_id,
                address: r.address,
            }),
            created_at: req.created_at,
            turn: req.turn,
            blocked_at: req.blocked_at,
        }),
        pinned: entry.pinned,
    }
}

/// Lists agents on a remote Computer via `RemoteComputerService/ListRemoteAgents`.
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

    match RemoteComputerOutcome::try_from(resp.outcome) {
        Ok(RemoteComputerOutcome::Agents) => Ok(ListAgentsResponse {
            entries: resp
                .entries
                .into_iter()
                .map(remote_agent_entry_to_proto)
                .collect(),
            error_code: resp.agent_error_code,
        }),
        Ok(RemoteComputerOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Opens a server-streaming `RemoteComputerService/WaitRemoteAgent` call via the local Host daemon.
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
        reference: req.reference.as_ref().map(|r| RemoteWorkbenchTerminalRef {
            environment_id: r.environment_id.clone(),
            core_id: r.core_id.clone(),
            address: r.address.clone(),
        }),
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

/// Replies to a remote agent's current Request via `RemoteComputerService/ReplyRemoteAgent`.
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
        request: req.request.as_ref().map(|r| RemoteAgentRequest {
            reference: r.reference.as_ref().map(|rf| RemoteWorkbenchTerminalRef {
                environment_id: rf.environment_id.clone(),
                core_id: rf.core_id.clone(),
                address: rf.address.clone(),
            }),
            created_at: r.created_at,
            turn: r.turn,
            blocked_at: r.blocked_at,
        }),
        input_kind: req.input_kind,
        input_value: req.input_value.clone(),
    };
    let resp = client.reply_remote_agent(&remote_req, timeout).await;
    client.close();
    let resp = resp.map_err(map_local_client_error)?;

    match RemoteComputerOutcome::try_from(resp.outcome) {
        Ok(RemoteComputerOutcome::AgentReply) => Ok(ReplyAgentResponse {
            status: resp.status,
            error_code: resp.agent_error_code,
            agent: resp.agent.map(remote_agent_entry_to_proto),
        }),
        Ok(RemoteComputerOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Stops a remote agent's current turn via `RemoteComputerService/StopRemoteAgent`.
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
        reference: req.reference.as_ref().map(|r| RemoteWorkbenchTerminalRef {
            environment_id: r.environment_id.clone(),
            core_id: r.core_id.clone(),
            address: r.address.clone(),
        }),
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

    match RemoteComputerOutcome::try_from(resp.outcome) {
        Ok(RemoteComputerOutcome::AgentStopped) => Ok(StopAgentResponse {
            stopped: resp.stopped,
            error_code: resp.agent_error_code,
        }),
        Ok(RemoteComputerOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Sends exact bytes to a remote Terminal via `RemoteComputerService/SendRemoteTerminalInput`.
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
        reference: req.reference.as_ref().map(|r| RemoteWorkbenchTerminalRef {
            environment_id: r.environment_id.clone(),
            core_id: r.core_id.clone(),
            address: r.address.clone(),
        }),
        data: req.data.clone(),
    };
    let resp = client
        .send_remote_terminal_input(&remote_req, timeout)
        .await;
    client.close();
    let resp = resp.map_err(map_local_client_error)?;

    match RemoteComputerOutcome::try_from(resp.outcome) {
        Ok(RemoteComputerOutcome::TerminalSent) => Ok(SendInputResponse {
            accepted: resp.accepted,
            error_code: resp.terminal_error_code,
        }),
        Ok(RemoteComputerOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Executes a program in a remote Terminal's working directory via
/// `RemoteComputerService/ExecRemoteTerminalProgram`.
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
        reference: req.reference.as_ref().map(|r| RemoteWorkbenchTerminalRef {
            environment_id: r.environment_id.clone(),
            core_id: r.core_id.clone(),
            address: r.address.clone(),
        }),
        argv: req.argv.clone(),
        timeout_seconds: req.timeout_seconds,
    };
    let resp = client
        .exec_remote_terminal_program(&remote_req, timeout)
        .await;
    client.close();
    let resp = resp.map_err(map_local_client_error)?;

    match RemoteComputerOutcome::try_from(resp.outcome) {
        Ok(RemoteComputerOutcome::TerminalExecuted) => Ok(ExecProgramResponse {
            stdout: resp.stdout,
            stderr: resp.stderr,
            has_exit_code: resp.has_exit_code,
            exit_code: resp.exit_code,
            timed_out: resp.timed_out,
            truncated: resp.truncated,
            error_code: resp.terminal_error_code,
        }),
        Ok(RemoteComputerOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

/// Requests a signed runtime update on a remote Computer via
/// `RemoteComputerService/UpdateRemoteComputer`.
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
        .update_remote_computer(
            &UpdateRemoteComputerRequest {
                target: Some(target),
            },
            timeout,
        )
        .await;
    client.close();
    let resp = resp.map_err(map_local_client_error)?;

    match RemoteComputerOutcome::try_from(resp.outcome) {
        Ok(RemoteComputerOutcome::UpdateStarted) => Ok(()),
        Ok(RemoteComputerOutcome::Pending) => Err(pending_approval_error(
            &resp.verification_code,
            &entry.computer.id,
        )),
        _ => Err(report_remote_failure(&resp.error_code, &entry.computer.id)),
    }
}

pub(crate) fn pending_remote_approval_error(code: &str, computer_id: &str) -> CliError {
    pending_approval_error(code, computer_id).into_cli_error()
}
