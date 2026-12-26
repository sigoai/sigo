//! Private anti-corruption layer translating generated `sigo_protocol` messages into pure
//! `sigo-environment-client` domain types (ADR-0087 section 9).

use sigo_channel::MuxError;
use sigo_daemon_client::LocalClientError;
use sigo_environment_machine::HostActivity;
use sigo_host_state::SocketPermissionError;
use sigo_protocol::access::v1::{
    ListDevicesResponse, ListOwnerDevicesResponse, PendingApproval, TrustedDevice,
};
use sigo_protocol::environment::v1::{
    CoreCandidate, CoreHealthState, CoreLogEntry, CorePowerEventKind, CorePowerState, CoreReport,
    CoreSelectOutcome, DaemonDescriptor, DegradedCapability, DiagnosticsResponse,
    EnvironmentTopicCursor, GetAccountLinkStatusResponse, GetCoreLogResponse, GetCoreStateResponse,
    GetHostDaemonStatusResponse, GetLocalEnvironmentResponse, HelloResponse,
    HostActivity as WireHostActivity, LinkAccountResponse, MachineTargetConnectionState,
    MachineTargetStatus, PrepareRestartResponse, ReportCorePowerResponse, SelectCoreResponse,
    StatusResponse, StreamEnvironmentResponse, stream_environment_response,
};
use sigo_protocol::layout::v1::{
    CommandLaunch, CreateTerminalIntent, EditLayoutRequest, EditLayoutResponse, ReadLayoutResponse,
    RenameIntent, ShellLaunch, SpacePlacement, TabPlacement, TerminalLaunch, TerminalPlacement,
    edit_layout_request, edit_layout_response, terminal_launch, terminal_placement,
};
use sigo_protocol::terminals::v1::{
    AgentState, CatalogPane, CatalogSpace, CatalogTab, CatalogTarget, CatalogTerminal,
    DirectoryFreshness, EndTerminalRequest, EnvironmentCatalog as ProtoCatalog,
    EnvironmentDirectory as ProtoEnvironmentDirectory, GetCatalogResponse, GetInboxResponse,
    InboxEntry, InboxGroup, LocalCoreConnectionState, LocalCoreStatus, ProjectedCoreDirectory,
    ProjectedMachineTarget, ProjectedTerminal, ProjectedTerminalProgram, ProjectedTerminalScratch,
    RerunTerminalRequest, TerminalRef,
};
use sigo_rpc::{RpcError, StatusCode};
use sigo_types::error::{ErrorKind, codes};
use sigo_types::id::{CoreId, EnvironmentId, SpaceId, TerminalId};

use crate::core_mgmt::{
    AccountLinkStatusInfo, CoreCandidateInfo, CoreLogEntryInfo, CorePowerEvent, CorePowerReport,
    CorePowerStatus, CoreReportInfo, CoreSelectOutcomeInfo, CoreSourceInfo, CoreStateSnapshot,
    DirectoryFreshnessKind, EnvironmentDirectoryInfo, EnvironmentStreamCursor,
    EnvironmentStreamEvent, HostDaemonStatusInfo, LinkedAccountSummary, LocalCoreStatusInfo,
    LocalEnvironmentInfo, PrepareRestartInfo, ProjectedCoreDirectoryInfo,
    ProjectedMachineTargetInfo, ProjectedTerminalInfo, ProjectedTerminalProgramInfo,
    ProjectedTerminalScratchInfo, ReadyExplainer,
};
use crate::error::{CallError, CallSource, ChannelError, EnvironmentClientError};
use crate::types::{
    CatalogPaneInfo, CatalogSpaceInfo, CatalogTabInfo, CatalogTargetInfo, CatalogTerminalInfo,
    CoreHealth, CreateTerminalSpec, DaemonDescriptorInfo, DaemonDiagnostics, DaemonStatus,
    DegradedCapabilityInfo, DeviceAccessInfo, EnvironmentCatalog, EnvironmentDevicesInfo,
    EnvironmentInbox, HelloInfo, InboxEntryInfo, LayoutEditOutcome, LayoutSnapshot,
    LinkAccountResult, PendingDeviceApprovalInfo, RevokedDeviceInfo,
};

/// Why the local Secure channel could not be opened.
pub(crate) fn map_local_error(err: LocalClientError) -> ChannelError {
    match err {
        LocalClientError::Permissions(SocketPermissionError::Missing) => {
            ChannelError::SocketMissing
        }
        LocalClientError::Permissions(other) => ChannelError::PermissionDenied(other.to_string()),
        LocalClientError::PermissionDenied => {
            ChannelError::PermissionDenied(String::from("permission denied by daemon"))
        }
        LocalClientError::UpdateClient { daemon_version } => ChannelError::VersionMismatch {
            update_desktop: true,
            daemon_version,
        },
        LocalClientError::UpdateDaemon { daemon_version } => ChannelError::VersionMismatch {
            update_desktop: false,
            daemon_version,
        },
        LocalClientError::Domain { code, message, .. } => ChannelError::HandshakeFailed(
            CallError::domain(ErrorKind::FailedPrecondition, code, message),
        ),
        LocalClientError::Connect(io) => match io.kind() {
            std::io::ErrorKind::NotFound => ChannelError::SocketMissing,
            std::io::ErrorKind::ConnectionRefused => ChannelError::SocketRefused,
            _ => ChannelError::Unreachable(io.to_string()),
        },
        LocalClientError::Rpc(msg) => ChannelError::Unreachable(msg),
        LocalClientError::Transport(error) => ChannelError::Unreachable(error.to_string()),
        LocalClientError::RpcFailure(error) => ChannelError::Unreachable(error.to_string()),
        LocalClientError::InvalidId(error) => ChannelError::Unreachable(error.to_string()),
    }
}

/// Names the finished terminal whose command runs again.
pub(crate) fn build_rerun_terminal_request(
    environment_id: &EnvironmentId,
    core_id: &CoreId,
    terminal_id: &TerminalId,
) -> RerunTerminalRequest {
    RerunTerminalRequest {
        reference: Some(TerminalRef {
            environment_id: environment_id.to_string(),
            core_id: core_id.to_string(),
            terminal_id: terminal_id.to_string(),
        }),
    }
}

/// Names the terminal whose program ends.
pub(crate) fn build_end_terminal_request(
    environment_id: &EnvironmentId,
    core_id: &CoreId,
    terminal_id: &TerminalId,
) -> EndTerminalRequest {
    EndTerminalRequest {
        reference: Some(TerminalRef {
            environment_id: environment_id.to_string(),
            core_id: core_id.to_string(),
            terminal_id: terminal_id.to_string(),
        }),
    }
}

/// The only projection of an RPC failure onto the client errors. No arm falls through to a channel
/// error: a new RPC status, RPC failure or mux failure has to be placed here explicitly.
pub(crate) fn map_rpc_error(err: RpcError) -> EnvironmentClientError {
    match err {
        RpcError::Status {
            status,
            domain_code,
            message,
            details,
        } => map_answer(status, domain_code, message, details),
        RpcError::DeadlineExceeded => CallError::deadline().into(),
        RpcError::Cancelled => CallError::new(ErrorKind::Cancelled, "RPC call cancelled.").into(),
        RpcError::Protocol(message) => CallError::unanswered(message).into(),
        RpcError::Decode(error) => {
            CallError::unanswered(format!("failed to decode response protobuf: {error}"))
                .with_source(CallSource::Decode(error))
                .into()
        }
        RpcError::Mux(err) => map_mux_error(&err),
    }
}

/// An answer of the Host. It is a call error, except for the access verdict on this device.
fn map_answer(
    status: i32,
    domain_code: String,
    message: String,
    details: std::collections::HashMap<String, String>,
) -> EnvironmentClientError {
    let kind = status_kind(status);
    let access_verdict = match domain_code.as_str() {
        codes::DEVICE_REVOKED | codes::SESSION_REQUIRED => true,
        "" => kind == ErrorKind::Unauthenticated,
        // For example a connector whose own account needs a new sign-in.
        _ => false,
    };
    if access_verdict {
        return ChannelError::DeviceRevoked.into();
    }
    if kind == ErrorKind::DeadlineExceeded && domain_code.is_empty() {
        return CallError::deadline().into();
    }
    let message = if message.is_empty() {
        format!("status {kind}")
    } else {
        message
    };
    let mut call = CallError::domain(kind, domain_code, message);
    call.domain.details = details.into_iter().collect();
    call.into()
}

fn status_kind(status: i32) -> ErrorKind {
    match StatusCode::try_from(status).unwrap_or(StatusCode::Unspecified) {
        StatusCode::Cancelled => ErrorKind::Cancelled,
        StatusCode::InvalidArgument => ErrorKind::InvalidArgument,
        StatusCode::DeadlineExceeded => ErrorKind::DeadlineExceeded,
        StatusCode::NotFound => ErrorKind::NotFound,
        StatusCode::AlreadyExists => ErrorKind::AlreadyExists,
        StatusCode::PermissionDenied => ErrorKind::PermissionDenied,
        StatusCode::Unauthenticated => ErrorKind::Unauthenticated,
        StatusCode::FailedPrecondition => ErrorKind::FailedPrecondition,
        StatusCode::Conflict => ErrorKind::Conflict,
        StatusCode::Unimplemented => ErrorKind::Unimplemented,
        StatusCode::Unavailable => ErrorKind::Unavailable,
        // An error trailer never carries `Ok`, and a number this client does not know reads as
        // `Unspecified`. Both are a fault of the Host, not a status of their own.
        StatusCode::Internal | StatusCode::Unspecified | StatusCode::Ok => ErrorKind::Internal,
    }
}

/// Tells one broken stream from the end of the whole Secure channel.
pub(crate) fn map_mux_error(err: &MuxError) -> EnvironmentClientError {
    let message = err.to_string();
    match err {
        MuxError::StreamReset | MuxError::StreamCannotSend | MuxError::StreamLimitExceeded => {
            CallError::unanswered(message).into()
        }
        MuxError::InvalidFrame
        | MuxError::InvalidStreamId
        | MuxError::InvalidPeerStreamId
        | MuxError::InvalidOpen
        | MuxError::UnopenedStream
        | MuxError::InvalidCredit
        | MuxError::CreditOutOfOrder
        | MuxError::InvalidData
        | MuxError::InvalidMessageLengths
        | MuxError::MessageLengthMismatch
        | MuxError::InvalidClose
        | MuxError::InvalidReset
        | MuxError::InvalidDecompressedSize
        | MuxError::BufferLimitExceeded
        | MuxError::ControlQueueOverflow
        | MuxError::AuthenticationTimeout
        | MuxError::ExpectedAuthAck
        | MuxError::HeartbeatTimeout
        | MuxError::InvalidCarrierFrame
        | MuxError::SessionClosed(_)
        | MuxError::Transport(_) => ChannelError::Lost(message).into(),
    }
}

/// A refused Hello keeps the direction of the version negotiation and the reported daemon version.
pub(crate) fn map_hello_error(err: RpcError) -> EnvironmentClientError {
    if let RpcError::Status {
        domain_code,
        status,
        details,
        ..
    } = &err
        && (domain_code == codes::UPDATE_CLIENT
            || domain_code == codes::UPDATE_DAEMON
            || *status == StatusCode::Unimplemented as i32)
    {
        return EnvironmentClientError::Channel(ChannelError::VersionMismatch {
            update_desktop: domain_code == codes::UPDATE_CLIENT,
            daemon_version: details
                .get("daemon_version")
                .filter(|version| !version.is_empty())
                .cloned(),
        });
    }
    map_rpc_error(err)
}

fn map_descriptor(desc: DaemonDescriptor) -> Result<DaemonDescriptorInfo, EnvironmentClientError> {
    Ok(DaemonDescriptorInfo {
        environment_id: desc.environment_id.parse()?,
        app_version: desc.app_version,
        pid: desc.pid,
        started_at_ms: desc.started_at_ms,
        host: desc.host,
    })
}

fn map_degraded(item: DegradedCapability) -> DegradedCapabilityInfo {
    DegradedCapabilityInfo {
        module: item.module,
        code: item.code,
        message: item.message,
        recovery_action: item.recovery_action,
    }
}

pub(crate) fn map_hello(resp: HelloResponse) -> Result<HelloInfo, EnvironmentClientError> {
    Ok(HelloInfo {
        protocol_version: resp.protocol_version,
        app_version: resp.app_version,
        features: resp.features,
        daemon: resp.daemon.map(map_descriptor).transpose()?,
        degraded: resp.degraded.into_iter().map(map_degraded).collect(),
    })
}

pub(crate) fn map_status(resp: StatusResponse) -> Result<DaemonStatus, EnvironmentClientError> {
    Ok(DaemonStatus {
        daemon: resp.daemon.map(map_descriptor).transpose()?,
        link_state: resp.link_state,
        service_origin: resp.service_origin,
        trusted_devices: resp.trusted_devices,
        workbench_origin: resp.workbench_origin,
        degraded: resp.degraded.into_iter().map(map_degraded).collect(),
        activity: resp.activity.and_then(map_activity),
    })
}

/// A value from a newer daemon counts as not reported.
pub(crate) fn map_activity(value: i32) -> Option<HostActivity> {
    match WireHostActivity::try_from(value).ok()? {
        WireHostActivity::Unspecified => None,
        WireHostActivity::Idle => Some(HostActivity::Idle),
        WireHostActivity::BotTurnRunning => Some(HostActivity::BotTurnRunning),
    }
}

pub(crate) fn map_diagnostics(
    resp: DiagnosticsResponse,
) -> Result<DaemonDiagnostics, EnvironmentClientError> {
    let core_health = match resp.core.map(|c| c.state) {
        Some(v) if v == CoreHealthState::Reachable as i32 => CoreHealth::Reachable,
        Some(v) if v == CoreHealthState::Unreachable as i32 => CoreHealth::Unreachable,
        Some(v) if v == CoreHealthState::NotFound as i32 => CoreHealth::NotFound,
        Some(v) if v == CoreHealthState::Unknown as i32 => CoreHealth::Unknown,
        _ => CoreHealth::Unspecified,
    };
    Ok(DaemonDiagnostics {
        daemon: resp.daemon.map(map_descriptor).transpose()?,
        core_health,
        degraded: resp.degraded.into_iter().map(map_degraded).collect(),
    })
}

fn map_terminal(t: CatalogTerminal) -> Result<CatalogTerminalInfo, EnvironmentClientError> {
    Ok(CatalogTerminalInfo {
        terminal_id: t.terminal_id.parse()?,
        name: t.name,
        title: t.title,
        state: t.state,
    })
}

fn map_pane(p: CatalogPane) -> Result<CatalogPaneInfo, EnvironmentClientError> {
    Ok(CatalogPaneInfo {
        id: p.id.parse()?,
        name: p.name,
        terminal_id: p.terminal_id.parse()?,
    })
}

fn map_tab(tab: CatalogTab) -> Result<CatalogTabInfo, EnvironmentClientError> {
    Ok(CatalogTabInfo {
        id: tab.id.parse()?,
        name: tab.name,
        panes: tab
            .panes
            .into_iter()
            .map(map_pane)
            .collect::<Result<_, _>>()?,
    })
}

fn map_space(space: CatalogSpace) -> Result<CatalogSpaceInfo, EnvironmentClientError> {
    Ok(CatalogSpaceInfo {
        id: space.id.parse()?,
        name: space.name,
        checkout_directory: space.checkout_directory,
        tabs: space
            .tabs
            .into_iter()
            .map(map_tab)
            .collect::<Result<_, _>>()?,
    })
}

fn map_target(target: CatalogTarget) -> Result<CatalogTargetInfo, EnvironmentClientError> {
    Ok(CatalogTargetInfo {
        id: target.id.parse()?,
        name: target.name,
        socket_path: target.socket_path,
        status: target.status,
        spaces: target
            .spaces
            .into_iter()
            .map(map_space)
            .collect::<Result<_, _>>()?,
        terminals: target
            .terminals
            .into_iter()
            .map(map_terminal)
            .collect::<Result<_, _>>()?,
    })
}

pub(crate) fn map_catalog(
    resp: GetCatalogResponse,
) -> Result<EnvironmentCatalog, EnvironmentClientError> {
    let ProtoCatalog {
        environment_id,
        name,
        targets,
    } = resp.catalog.ok_or_else(|| {
        EnvironmentClientError::Call(CallError::invalid_response(String::from(
            "GetCatalog returned empty catalog",
        )))
    })?;
    Ok(EnvironmentCatalog {
        environment_id: environment_id.parse()?,
        name,
        targets: targets
            .into_iter()
            .map(map_target)
            .collect::<Result<_, _>>()?,
    })
}

pub(crate) fn map_read_layout(resp: ReadLayoutResponse) -> LayoutSnapshot {
    match resp.snapshot {
        Some(doc) => LayoutSnapshot {
            version: doc.version,
            value_json: doc.value_json,
        },
        None => LayoutSnapshot {
            version: 0,
            value_json: None,
        },
    }
}

pub(crate) fn build_create_terminal_request(
    core_id: &CoreId,
    version: u64,
    spec: CreateTerminalSpec,
) -> EditLayoutRequest {
    let placement = match spec.tab_space_id {
        Some(space_id) => TerminalPlacement {
            kind: Some(terminal_placement::Kind::Tab(TabPlacement {
                space_id: space_id.into_inner(),
            })),
        },
        None => TerminalPlacement {
            kind: Some(terminal_placement::Kind::Space(SpacePlacement {
                name: spec.space_name,
                folder: spec.folder,
            })),
        },
    };
    let run = match spec.command {
        Some(command) => TerminalLaunch {
            kind: Some(terminal_launch::Kind::Command(CommandLaunch { command })),
        },
        None => TerminalLaunch {
            kind: Some(terminal_launch::Kind::Shell(ShellLaunch {})),
        },
    };
    EditLayoutRequest {
        core_id: core_id.to_string(),
        version,
        intent: Some(edit_layout_request::Intent::CreateTerminal(
            CreateTerminalIntent {
                id: spec.intent_id.into_inner(),
                placement: Some(placement),
                run: Some(run),
                worktree: spec.worktree,
                new_worktree: None,
                name: spec.name,
            },
        )),
    }
}

pub(crate) fn build_rename_space_request(
    core_id: &CoreId,
    version: u64,
    space_id: &SpaceId,
    name: &str,
) -> EditLayoutRequest {
    EditLayoutRequest {
        core_id: core_id.to_string(),
        version,
        intent: Some(edit_layout_request::Intent::Rename(RenameIntent {
            space_id: space_id.to_string(),
            tab_id: None,
            name: name.to_owned(),
        })),
    }
}

fn map_agent_state(raw: i32) -> &'static str {
    match AgentState::try_from(raw) {
        Ok(AgentState::NeedsYou) => "Needs you",
        Ok(AgentState::InProgress) => "In progress",
        Ok(AgentState::Done) => "Done",
        Ok(AgentState::Error) => "Error",
        // `Idle` and states this build does not know.
        _ => "Idle",
    }
}

fn map_inbox_group(raw: i32) -> &'static str {
    match InboxGroup::try_from(raw) {
        Ok(InboxGroup::NeedsYou) => "Needs you",
        Ok(InboxGroup::Done) => "Done",
        Ok(InboxGroup::InProgress) => "In progress",
        // `Idle` and groups this build does not know.
        _ => "Idle",
    }
}

fn map_inbox_entry(entry: InboxEntry) -> Result<InboxEntryInfo, EnvironmentClientError> {
    let r = entry.reference.ok_or_else(|| {
        CallError::invalid_response("Inbox entry is missing its terminal reference")
    })?;
    Ok(InboxEntryInfo {
        environment_id: r.environment_id.parse()?,
        core_id: r.core_id.parse()?,
        terminal_id: r.terminal_id.parse()?,
        title: entry.title,
        agent: entry.agent,
        state: map_agent_state(entry.state).to_owned(),
        group: map_inbox_group(entry.group).to_owned(),
        cwd: entry.cwd,
    })
}

pub(crate) fn map_inbox(
    resp: GetInboxResponse,
) -> Result<EnvironmentInbox, EnvironmentClientError> {
    let entries = resp
        .inbox
        .map(|snap| {
            snap.entries
                .into_iter()
                .map(map_inbox_entry)
                .collect::<Result<_, _>>()
        })
        .transpose()?
        .unwrap_or_default();
    Ok(EnvironmentInbox { entries })
}

pub(crate) fn map_link_account(
    resp: LinkAccountResponse,
) -> Result<LinkAccountResult, EnvironmentClientError> {
    let (linked_service, linked_account_id, linked_account_name) = match resp.linked {
        Some(linked) => (
            Some(linked.service),
            Some(linked.account_id.parse()?),
            linked.account_name,
        ),
        None => (None, None, None),
    };
    let (login_state, login_reason, active_computer) = match resp.login {
        Some(login) => (Some(login.state), login.reason, login.computer),
        None => (None, None, None),
    };
    Ok(LinkAccountResult {
        linked_service,
        linked_account_id,
        linked_account_name,
        login_state,
        login_reason,
        active_computer: active_computer
            .map(|computer| {
                Ok::<_, EnvironmentClientError>(sigo_service_client::environments::ActiveComputer {
                    id: computer.id.parse()?,
                    name: computer.name,
                    generation: computer.generation,
                })
            })
            .transpose()?,
    })
}

fn map_trusted_device(d: TrustedDevice) -> Result<DeviceAccessInfo, EnvironmentClientError> {
    Ok(DeviceAccessInfo {
        id: d.id.parse()?,
        name: d.has_name.then_some(d.name),
        kind: d.has_kind.then_some(d.kind),
        added_via: d.added_via,
        added_at_ms: d.has_added_at.then_some(d.added_at_ms),
        last_active_at_ms: d.has_last_active_at.then_some(d.last_active_at_ms),
        online: d.online,
        confirmed: d.confirmed,
    })
}

fn map_pending_approval(
    a: PendingApproval,
) -> Result<PendingDeviceApprovalInfo, EnvironmentClientError> {
    Ok(PendingDeviceApprovalInfo {
        device_id: a.device_id.parse()?,
        name: a.has_name.then_some(a.name),
        kind: a.has_kind.then_some(a.kind),
        code: a.code,
        expires_at_ms: a.expires_at_ms,
    })
}

pub(crate) fn map_owner_devices(
    resp: ListOwnerDevicesResponse,
) -> Result<EnvironmentDevicesInfo, EnvironmentClientError> {
    let revoked: Vec<RevokedDeviceInfo> = resp
        .revoked
        .into_iter()
        .map(|r| {
            Ok(RevokedDeviceInfo {
                id: r.id.parse()?,
                revoked_at_ms: r.revoked_at_ms,
            })
        })
        .collect::<Result<_, EnvironmentClientError>>()?;
    let revoked_ids = revoked.iter().map(|r| r.id.clone()).collect();
    Ok(EnvironmentDevicesInfo {
        policy: resp.policy,
        current_device_id: None,
        approvals: resp
            .approvals
            .into_iter()
            .map(map_pending_approval)
            .collect::<Result<_, _>>()?,
        devices: resp
            .devices
            .into_iter()
            .map(map_trusted_device)
            .collect::<Result<_, _>>()?,
        revoked_ids,
        revoked,
    })
}

pub(crate) fn map_remote_devices(
    resp: ListDevicesResponse,
) -> Result<EnvironmentDevicesInfo, EnvironmentClientError> {
    Ok(EnvironmentDevicesInfo {
        policy: resp.policy,
        current_device_id: (!resp.current_device_id.is_empty())
            .then(|| resp.current_device_id.parse())
            .transpose()?,
        approvals: resp
            .approvals
            .into_iter()
            .map(map_pending_approval)
            .collect::<Result<_, _>>()?,
        devices: resp
            .devices
            .into_iter()
            .map(map_trusted_device)
            .collect::<Result<_, _>>()?,
        revoked_ids: Vec::new(),
        revoked: Vec::new(),
    })
}

pub(crate) fn map_edit_layout(
    resp: EditLayoutResponse,
) -> Result<LayoutEditOutcome, EnvironmentClientError> {
    match resp.result {
        Some(edit_layout_response::Result::Settled(settled)) => Ok(LayoutEditOutcome::Settled {
            version: settled.snapshot.map_or(0, |s| s.version),
            created_tab_id: settled.created_tab_id.map(|id| id.parse()).transpose()?,
            created_pane_id: settled.created_pane_id.map(|id| id.parse()).transpose()?,
            focused_pane_id: settled.focused_pane_id.map(|id| id.parse()).transpose()?,
        }),
        Some(edit_layout_response::Result::TerminalCreated(created)) => {
            let Some(snapshot) = created.snapshot else {
                return Err(EnvironmentClientError::Call(CallError::invalid_response(
                    String::from("EditLayout returned a created terminal without a snapshot"),
                )));
            };
            if created.space_id.is_empty()
                || created.tab_id.is_empty()
                || created.pane_id.is_empty()
            {
                return Err(EnvironmentClientError::Call(CallError::invalid_response(
                    String::from("EditLayout returned an incomplete terminal position"),
                )));
            }
            Ok(LayoutEditOutcome::Settled {
                version: snapshot.version,
                created_tab_id: created
                    .tab_created
                    .then(|| created.tab_id.parse())
                    .transpose()?,
                created_pane_id: Some(created.pane_id.parse()?),
                focused_pane_id: None,
            })
        }
        Some(edit_layout_response::Result::Conflict(conflict)) => Ok(LayoutEditOutcome::Conflict {
            current_version: conflict.snapshot.map_or(0, |s| s.version),
        }),
        Some(edit_layout_response::Result::Rejected(rejected)) => Ok(LayoutEditOutcome::Rejected {
            code: rejected.code,
        }),
        None => Err(EnvironmentClientError::Call(CallError::invalid_response(
            String::from("EditLayout returned empty result"),
        ))),
    }
}

pub(crate) fn map_prepare_restart(resp: PrepareRestartResponse) -> PrepareRestartInfo {
    PrepareRestartInfo {
        new_pid: resp.new_pid,
        transferred_streams: resp.transferred_streams,
        listener_inherited: resp.listener_inherited,
    }
}

pub(crate) fn map_local_environment(
    resp: GetLocalEnvironmentResponse,
) -> Result<LocalEnvironmentInfo, EnvironmentClientError> {
    Ok(LocalEnvironmentInfo {
        id: resp.id.parse()?,
        name: resp.name,
    })
}

pub(crate) fn map_account_link_status(
    resp: GetAccountLinkStatusResponse,
) -> Result<AccountLinkStatusInfo, EnvironmentClientError> {
    Ok(AccountLinkStatusInfo {
        linked: resp
            .linked
            .map(|info| {
                Ok::<_, EnvironmentClientError>(LinkedAccountSummary {
                    service: info.service,
                    account_id: info.account_id.parse()?,
                    account_name: info.account_name,
                })
            })
            .transpose()?,
    })
}

fn map_core_report(report: Option<CoreReport>) -> Result<CoreReportInfo, EnvironmentClientError> {
    match report {
        Some(r) => Ok(CoreReportInfo {
            source: match r.source {
                Some(src) => CoreSourceInfo {
                    kind: src.kind,
                    sockets: src.sockets,
                },
                None => CoreSourceInfo {
                    kind: String::from("scanned"),
                    sockets: Vec::new(),
                },
            },
            state: r.state,
            core_ids: r
                .core_ids
                .into_iter()
                .map(|id| id.parse())
                .collect::<Result<_, _>>()?,
        }),
        None => Ok(CoreReportInfo {
            source: CoreSourceInfo {
                kind: String::from("scanned"),
                sockets: Vec::new(),
            },
            state: String::from("not_found"),
            core_ids: Vec::new(),
        }),
    }
}

fn map_core_candidate(cand: CoreCandidate) -> Result<CoreCandidateInfo, EnvironmentClientError> {
    Ok(CoreCandidateInfo {
        socket: cand.socket,
        state: cand.state,
        core_id: cand.core_id.map(|id| id.parse()).transpose()?,
        terminals: cand.terminals,
    })
}

pub(crate) fn map_core_state(
    resp: GetCoreStateResponse,
) -> Result<CoreStateSnapshot, EnvironmentClientError> {
    Ok(CoreStateSnapshot {
        current: map_core_report(resp.current)?,
        candidates: resp
            .candidates
            .into_iter()
            .map(map_core_candidate)
            .collect::<Result<_, _>>()?,
    })
}

pub(crate) fn map_select_core(resp: SelectCoreResponse) -> CoreSelectOutcomeInfo {
    match CoreSelectOutcome::try_from(resp.outcome) {
        Ok(CoreSelectOutcome::Selected) => CoreSelectOutcomeInfo::Selected,
        Ok(CoreSelectOutcome::Explicit) => CoreSelectOutcomeInfo::Explicit,
        _ => CoreSelectOutcomeInfo::NotFound,
    }
}

fn map_core_log_entry(entry: CoreLogEntry) -> CoreLogEntryInfo {
    CoreLogEntryInfo {
        at_ms: entry.at_ms,
        kind: entry.kind,
        detail: entry.detail,
        scope: entry.scope,
        stage: entry.stage,
        code: entry.code,
        duration_ms: entry.duration_ms,
        attempt: entry.attempt,
        generation: entry.generation,
        outcome: entry.outcome,
    }
}

pub(crate) fn map_core_log(resp: GetCoreLogResponse) -> Vec<CoreLogEntryInfo> {
    resp.entries.into_iter().map(map_core_log_entry).collect()
}

pub(crate) fn to_proto_power_event(event: CorePowerEvent) -> i32 {
    match event {
        CorePowerEvent::Suspend => CorePowerEventKind::Suspend as i32,
        CorePowerEvent::Resume => CorePowerEventKind::Resume as i32,
    }
}

pub(crate) fn map_power_report(resp: ReportCorePowerResponse) -> CorePowerReport {
    let state = match CorePowerState::try_from(resp.state) {
        Ok(CorePowerState::Suspended) => CorePowerStatus::Suspended,
        Ok(CorePowerState::Probing) => CorePowerStatus::Probing,
        _ => CorePowerStatus::Idle,
    };
    CorePowerReport { ok: resp.ok, state }
}

pub(crate) fn map_host_daemon_status(resp: GetHostDaemonStatusResponse) -> HostDaemonStatusInfo {
    HostDaemonStatusInfo {
        host: resp.host,
        pid: resp.pid,
        started_at_ms: resp.started_at_ms,
        app_version: resp.app_version,
    }
}

pub(crate) fn to_proto_stream_cursor(
    cursor: Option<EnvironmentStreamCursor>,
) -> Option<EnvironmentTopicCursor> {
    cursor.map(|c| EnvironmentTopicCursor {
        generation: c.generation,
        seq: c.seq,
    })
}

fn map_freshness(raw: i32) -> DirectoryFreshnessKind {
    match DirectoryFreshness::try_from(raw) {
        Ok(DirectoryFreshness::Syncing) => DirectoryFreshnessKind::Syncing,
        Ok(DirectoryFreshness::Stale) => DirectoryFreshnessKind::Stale,
        _ => DirectoryFreshnessKind::Fresh,
    }
}

fn map_local_core_status(status: LocalCoreStatus) -> LocalCoreStatusInfo {
    let state = match LocalCoreConnectionState::try_from(status.state) {
        Ok(LocalCoreConnectionState::Connecting) => String::from("connecting"),
        Ok(LocalCoreConnectionState::Connected) => String::from("connected"),
        Ok(LocalCoreConnectionState::Reconnecting) => String::from("reconnecting"),
        Ok(LocalCoreConnectionState::Unreachable) => String::from("unreachable"),
        _ => String::from("unspecified"),
    };
    LocalCoreStatusInfo {
        state,
        generation: status.generation,
        freshness: map_freshness(status.freshness),
        last_synced_at_ms: status.last_synced_at_ms,
        last_error_stage: status.last_error_stage,
        last_error_code: status.last_error_code,
        attempt: status.attempt,
        next_retry_at_ms: status.next_retry_at_ms,
        suspended: status.suspended,
        last_recovered_at_ms: status.last_recovered_at_ms,
    }
}

fn map_projected_program(program: ProjectedTerminalProgram) -> ProjectedTerminalProgramInfo {
    ProjectedTerminalProgramInfo {
        key: program.key,
        name: program.name,
        agent: program.agent,
    }
}

fn map_projected_scratch(scratch: ProjectedTerminalScratch) -> ProjectedTerminalScratchInfo {
    ProjectedTerminalScratchInfo {
        root: scratch.root,
        foreground_busy: scratch.foreground_busy,
    }
}

fn map_projected_machine(
    machine: ProjectedMachineTarget,
) -> Result<ProjectedMachineTargetInfo, EnvironmentClientError> {
    Ok(ProjectedMachineTargetInfo {
        id: machine.id.parse()?,
        name: machine.name,
        source_core_id: None,
        state: machine.state,
        raw_state: machine.raw_state,
        freshness: None,
        since_ms: machine.since_ms,
        why: machine.why,
        host: machine.host,
        version: machine.version,
        generation: machine.generation,
        last_synced_at_ms: machine.last_synced_at_ms,
        expected_id: machine.expected_id.map(|id| id.parse()).transpose()?,
        actual_id: machine.actual_id.map(|id| id.parse()).transpose()?,
    })
}

fn map_machine_target_status(
    status: MachineTargetStatus,
) -> Result<ProjectedMachineTargetInfo, EnvironmentClientError> {
    let state = match MachineTargetConnectionState::try_from(status.state) {
        Ok(MachineTargetConnectionState::Connected) => String::from("connected"),
        Ok(MachineTargetConnectionState::Reconnecting) => String::from("reconnecting"),
        Ok(MachineTargetConnectionState::Unreachable) => String::from("unreachable"),
        Ok(MachineTargetConnectionState::IdentityMismatch) => String::from("identity_mismatch"),
        _ => String::from("unspecified"),
    };
    Ok(ProjectedMachineTargetInfo {
        id: status.id.parse()?,
        name: status.name,
        source_core_id: (!status.source_core_id.is_empty())
            .then(|| status.source_core_id.parse())
            .transpose()?,
        state,
        raw_state: status.raw_state,
        freshness: Some(map_freshness(status.freshness)),
        since_ms: status.since_ms,
        why: status.why,
        host: status.host,
        version: status.version,
        generation: status.generation,
        last_synced_at_ms: status.last_synced_at_ms,
        expected_id: status.expected_id.map(|id| id.parse()).transpose()?,
        actual_id: status.actual_id.map(|id| id.parse()).transpose()?,
    })
}

fn map_projected_terminal(
    term: ProjectedTerminal,
) -> Result<ProjectedTerminalInfo, EnvironmentClientError> {
    Ok(ProjectedTerminalInfo {
        shell_completion: term
            .shell_completion
            .map(|proof| {
                Ok::<_, EnvironmentClientError>(crate::core_mgmt::ProjectedShellCompletionInfo {
                    pane_id: proof.pane_id.parse()?,
                    created_ms: proof.created_ms,
                })
            })
            .transpose()?,
        terminal_id: term.terminal_id.parse()?,
        name: term.name,
        title: term.title,
        state: term.state,
        cwd: term.cwd,
        exit_code: term.exit_code,
        finished_at_ms: term.finished_at_ms,
        program: term.program.map(map_projected_program),
        chat_hook: term.chat_hook,
        scratch: term.scratch.map(map_projected_scratch),
    })
}

fn map_projected_core(
    core: ProjectedCoreDirectory,
) -> Result<ProjectedCoreDirectoryInfo, EnvironmentClientError> {
    Ok(ProjectedCoreDirectoryInfo {
        core_id: core.core_id.parse()?,
        name: core.name,
        machine: core.machine.map(map_projected_machine).transpose()?,
        freshness: map_freshness(core.freshness),
        terminals: core
            .terminals
            .into_iter()
            .map(map_projected_terminal)
            .collect::<Result<_, _>>()?,
    })
}

fn map_environment_directory(
    dir: ProtoEnvironmentDirectory,
) -> Result<EnvironmentDirectoryInfo, EnvironmentClientError> {
    Ok(EnvironmentDirectoryInfo {
        environment_id: dir.environment_id.parse()?,
        name: dir.name,
        freshness: map_freshness(dir.freshness),
        core_status: dir.core_status.map(map_local_core_status),
        cores: dir
            .cores
            .into_iter()
            .map(map_projected_core)
            .collect::<Result<_, _>>()?,
    })
}

pub(crate) fn map_stream_event(
    resp: StreamEnvironmentResponse,
) -> Result<Option<EnvironmentStreamEvent>, EnvironmentClientError> {
    let Some(event) = resp.event else {
        return Ok(None);
    };
    Ok(match event {
        stream_environment_response::Event::Snapshot(snap) => {
            Some(EnvironmentStreamEvent::Snapshot {
                revision: snap.revision,
                generation: snap.generation,
                directory: snap
                    .directory
                    .map(map_environment_directory)
                    .transpose()?
                    .map(Box::new),
                local_core: snap.local_core.map(map_local_core_status),
                machines: snap
                    .machines
                    .into_iter()
                    .map(map_machine_target_status)
                    .collect::<Result<_, _>>()?,
            })
        }
        stream_environment_response::Event::Delta(delta) => Some(EnvironmentStreamEvent::Delta {
            revision: delta.revision,
            generation: delta.generation,
            core_id: delta.core_id.parse()?,
            upserts: delta
                .upserts
                .into_iter()
                .map(map_projected_terminal)
                .collect::<Result<_, _>>()?,
            removes: delta
                .removes
                .into_iter()
                .map(|id| id.parse())
                .collect::<Result<_, _>>()?,
            core: delta
                .core
                .map(map_projected_core)
                .transpose()?
                .map(Box::new),
            remove_core: delta.remove_core,
            freshness: map_freshness(delta.freshness),
        }),
        stream_environment_response::Event::Status(status) => {
            Some(EnvironmentStreamEvent::StatusUpdate {
                revision: status.revision,
                generation: status.generation,
                local_core: status.local_core.map(map_local_core_status),
                freshness: map_freshness(status.freshness),
                machines: status
                    .machines
                    .into_iter()
                    .map(map_machine_target_status)
                    .collect::<Result<_, _>>()?,
                has_machines: status.has_machines,
            })
        }
        stream_environment_response::Event::Heartbeat(hb) => {
            Some(EnvironmentStreamEvent::Heartbeat {
                revision: hb.revision,
                generation: hb.generation,
                at_ms: hb.at_ms,
                superseded: hb.superseded,
            })
        }
        stream_environment_response::Event::CaughtUp(cu) => {
            Some(EnvironmentStreamEvent::CaughtUp {
                cursor: cu.cursor.map(|c| EnvironmentStreamCursor {
                    generation: c.generation,
                    seq: c.seq,
                }),
            })
        }
        stream_environment_response::Event::ExplainerReady(ready) => {
            Some(EnvironmentStreamEvent::ExplainerReady(ReadyExplainer {
                explainer_id: ready.explainer_id.parse()?,
                version: ready.version,
                title: ready.title,
                core_id: ready.core_id.parse()?,
                terminal_id: ready.terminal_id.parse()?,
                published_at_ms: ready.published_at_ms,
                has_thumbnail: ready.has_thumbnail,
            }))
        }
    })
}

#[cfg(test)]
mod tests {
    use sigo_protocol::environment::v1::{
        EnvironmentDelta, EnvironmentSnapshot, EnvironmentStatusUpdate,
    };

    use super::*;

    fn answered(status: i32, domain_code: &str) -> EnvironmentClientError {
        map_rpc_error(RpcError::Status {
            status,
            domain_code: domain_code.to_owned(),
            message: "SQLite error: no such column: stale_reason".to_owned(),
            details: std::collections::HashMap::default(),
        })
    }

    #[test]
    fn an_activity_that_is_absent_or_unknown_counts_as_not_reported() {
        let activity = |activity| {
            map_status(StatusResponse {
                activity,
                ..Default::default()
            })
            .unwrap()
            .activity
        };
        assert_eq!(activity(None), None);
        assert_eq!(activity(Some(1)), Some(HostActivity::Idle));
        assert_eq!(activity(Some(2)), Some(HostActivity::BotTurnRunning));
        assert_eq!(activity(Some(99)), None);
    }

    #[test]
    fn coded_answers_preserve_the_typed_error_and_details() {
        let error = map_rpc_error(RpcError::Status {
            status: StatusCode::FailedPrecondition as i32,
            domain_code: codes::APPROVAL_REQUIRED.to_owned(),
            message: "Approval required.".to_owned(),
            details: [("request_id".to_owned(), "r1".to_owned())].into(),
        });
        let call = error.as_call().unwrap();
        assert_eq!(call.domain.kind, ErrorKind::FailedPrecondition);
        assert_eq!(call.domain.code, codes::APPROVAL_REQUIRED);
        assert_eq!(call.domain.details["request_id"], "r1");
        assert_eq!(call.domain.message, "Approval required.");
    }

    #[test]
    fn decoding_failures_keep_their_source_and_unknown_outcome() {
        let failure = <GetInboxResponse as prost::Message>::decode(&[0xff][..]).unwrap_err();
        let error = map_rpc_error(RpcError::Decode(failure));
        let call = error.as_call().unwrap();
        assert!(call.is_unanswered());
        assert!(std::error::Error::source(call).is_some());
    }

    #[test]
    fn every_failed_answer_is_a_call_error_of_its_own_kind() {
        // Numbers and kinds from sigo/rpc/v1; a failing handler (for example a Bots store error)
        // must not look like a lost connection.
        for (status, kind) in [
            (StatusCode::Cancelled, ErrorKind::Cancelled),
            (StatusCode::InvalidArgument, ErrorKind::InvalidArgument),
            (StatusCode::DeadlineExceeded, ErrorKind::DeadlineExceeded),
            (StatusCode::NotFound, ErrorKind::NotFound),
            (StatusCode::AlreadyExists, ErrorKind::AlreadyExists),
            (StatusCode::PermissionDenied, ErrorKind::PermissionDenied),
            (
                StatusCode::FailedPrecondition,
                ErrorKind::FailedPrecondition,
            ),
            (StatusCode::Conflict, ErrorKind::Conflict),
            (StatusCode::Unimplemented, ErrorKind::Unimplemented),
            (StatusCode::Internal, ErrorKind::Internal),
            (StatusCode::Unavailable, ErrorKind::Unavailable),
        ] {
            let error = answered(status as i32, "");
            let call = error.as_call().expect("a call error");
            assert_eq!(call.domain.kind, kind);
            assert_eq!(call.domain_code(), None);
            assert_eq!(error.is_unknown_call(), status == StatusCode::Unimplemented);
        }
        let unknown = answered(9_999, "");
        assert_eq!(unknown.as_call().unwrap().domain.kind, ErrorKind::Internal);
        assert!(map_rpc_error(RpcError::DeadlineExceeded).is_deadline());
    }

    #[test]
    fn only_the_computer_can_refuse_this_device() {
        for refusal in [
            answered(StatusCode::Unauthenticated as i32, ""),
            answered(StatusCode::Unauthenticated as i32, codes::SESSION_REQUIRED),
            answered(StatusCode::PermissionDenied as i32, codes::DEVICE_REVOKED),
        ] {
            assert!(matches!(
                refusal,
                EnvironmentClientError::Channel(ChannelError::DeviceRevoked)
            ));
        }
        // A connector that needs its own sign-in says nothing about this device.
        let connector = answered(StatusCode::Unauthenticated as i32, codes::AUTH_FAILED);
        assert_eq!(connector.domain_code(), Some(codes::AUTH_FAILED));
    }

    #[test]
    fn a_reset_stream_is_not_a_lost_channel() {
        let reset = map_rpc_error(RpcError::Mux(MuxError::StreamReset));
        assert!(reset.as_call().is_some_and(CallError::is_unanswered));
        for ended in [
            MuxError::HeartbeatTimeout,
            MuxError::SessionClosed("closed".to_owned()),
        ] {
            assert!(matches!(
                map_mux_error(&ended),
                EnvironmentClientError::Channel(ChannelError::Lost(_))
            ));
        }
    }

    #[test]
    fn a_refused_action_is_not_a_revoked_device() {
        // One call the Host does not allow says nothing about the trust of this device.
        for code in [codes::OWNER_ONLY, codes::REMOTE_WRITE_DISABLED] {
            let error = map_rpc_error(RpcError::Status {
                status: StatusCode::PermissionDenied as i32,
                domain_code: code.to_owned(),
                message: "Not allowed.".to_owned(),
                details: std::collections::HashMap::default(),
            });
            assert!(
                !matches!(
                    error,
                    EnvironmentClientError::Channel(ChannelError::DeviceRevoked)
                ),
                "{code} mapped to {error:?}"
            );
        }
    }

    #[test]
    fn distinguishes_an_unserved_local_socket_from_other_transport_errors() {
        use std::io::{Error, ErrorKind};

        for (kind, expected) in [
            (ErrorKind::ConnectionRefused, "refused"),
            (ErrorKind::NotFound, "missing"),
            (ErrorKind::TimedOut, "transport"),
        ] {
            let result = map_local_error(LocalClientError::Connect(Error::from(kind)));
            let actual = match result {
                ChannelError::SocketRefused => "refused",
                ChannelError::SocketMissing => "missing",
                ChannelError::Unreachable(_) => "transport",
                other => panic!("unexpected error: {other}"),
            };
            assert_eq!(actual, expected);
        }
    }

    #[test]
    fn maps_terminal_directory_stream_program_chat_hook_scratch_and_machine() {
        let snap_resp = StreamEnvironmentResponse {
            event: Some(stream_environment_response::Event::Snapshot(
                EnvironmentSnapshot {
                    revision: 4,
                    generation: 2,
                    reason: 1,
                    incarnation: None,
                    directory: Some(ProtoEnvironmentDirectory {
                        environment_id: String::from("env-1"),
                        name: String::from("MacBook"),
                        freshness: DirectoryFreshness::Fresh as i32,
                        core_status: None,
                        cores: vec![ProjectedCoreDirectory {
                            core_id: String::from("remote-core-1"),
                            name: String::from("gpu-box"),
                            machine: Some(ProjectedMachineTarget {
                                id: String::from("m-1"),
                                name: String::from("gpu-box"),
                                state: String::from("reconnecting"),
                                raw_state: Some(String::from("dialing")),
                                since_ms: Some(10_000),
                                why: Some(String::from("ssh timeout")),
                                host: Some(String::from("gpu.internal")),
                                version: Some(String::from("0.9.0")),
                                generation: Some(5),
                                last_synced_at_ms: Some(9_500),
                                expected_id: Some(String::from("exp-1")),
                                actual_id: Some(String::from("act-1")),
                            }),
                            freshness: DirectoryFreshness::Stale as i32,
                            terminals: vec![ProjectedTerminal {
                                shell_completion: None,
                                terminal_id: String::from("t1"),
                                name: Some(String::from("claude")),
                                title: String::from("Implementing feature"),
                                state: String::from("live"),
                                cwd: Some(String::from("/repo")),
                                exit_code: None,
                                finished_at_ms: None,
                                program: Some(ProjectedTerminalProgram {
                                    key: String::from("claude"),
                                    name: String::from("Claude Code"),
                                    agent: true,
                                }),
                                chat_hook: true,
                                scratch: Some(ProjectedTerminalScratch {
                                    root: String::from("/repo"),
                                    foreground_busy: Some(false),
                                }),
                            }],
                        }],
                    }),
                    local_core: None,
                    machines: vec![MachineTargetStatus {
                        id: String::from("m-1"),
                        name: String::from("gpu-box"),
                        source_core_id: String::from("local-core"),
                        state: MachineTargetConnectionState::Unreachable as i32,
                        raw_state: Some(String::from("offline")),
                        freshness: DirectoryFreshness::Stale as i32,
                        since_ms: Some(12_000),
                        why: Some(String::from("connection refused")),
                        host: Some(String::from("gpu.internal")),
                        version: None,
                        generation: Some(6),
                        last_synced_at_ms: None,
                        expected_id: None,
                        actual_id: None,
                    }],
                },
            )),
        };

        let event = map_stream_event(snap_resp)
            .unwrap()
            .expect("snapshot mapped");
        match event {
            EnvironmentStreamEvent::Snapshot {
                directory,
                machines,
                ..
            } => {
                let dir = directory.expect("directory present");
                assert_eq!(dir.cores.len(), 1);
                let core = &dir.cores[0];
                let machine = core.machine.as_ref().expect("core machine mapped");
                assert_eq!(machine.id.as_str(), "m-1");
                assert_eq!(machine.state, "reconnecting");
                assert_eq!(machine.why.as_deref(), Some("ssh timeout"));
                assert_eq!(
                    machine.expected_id.as_ref().map(CoreId::as_str),
                    Some("exp-1")
                );
                assert_eq!(
                    machine.actual_id.as_ref().map(CoreId::as_str),
                    Some("act-1")
                );

                let term = &core.terminals[0];
                let prog = term.program.as_ref().expect("program mapped");
                assert_eq!(prog.key, "claude");
                assert_eq!(prog.name, "Claude Code");
                assert!(prog.agent);
                assert!(term.chat_hook);
                let scratch = term.scratch.as_ref().expect("scratch mapped");
                assert_eq!(scratch.root, "/repo");
                assert_eq!(scratch.foreground_busy, Some(false));

                assert_eq!(machines.len(), 1);
                assert_eq!(machines[0].state, "unreachable");
                assert_eq!(machines[0].why.as_deref(), Some("connection refused"));
                assert_eq!(
                    machines[0].source_core_id.as_ref().map(CoreId::as_str),
                    Some("local-core")
                );
            }
            other => panic!("expected Snapshot, got {other:?}"),
        }

        let delta_resp = StreamEnvironmentResponse {
            event: Some(stream_environment_response::Event::Delta(
                EnvironmentDelta {
                    revision: 5,
                    generation: 2,
                    core_id: String::from("remote-core-1"),
                    upserts: vec![],
                    removes: vec![String::from("t1")],
                    core: None,
                    remove_core: true,
                    freshness: DirectoryFreshness::Fresh as i32,
                },
            )),
        };
        match map_stream_event(delta_resp).unwrap().expect("delta mapped") {
            EnvironmentStreamEvent::Delta { remove_core, .. } => assert!(remove_core),
            other => panic!("expected Delta, got {other:?}"),
        }

        let status_resp = StreamEnvironmentResponse {
            event: Some(stream_environment_response::Event::Status(
                EnvironmentStatusUpdate {
                    revision: 6,
                    generation: 2,
                    local_core: None,
                    freshness: DirectoryFreshness::Fresh as i32,
                    machines: vec![],
                    has_machines: true,
                },
            )),
        };
        match map_stream_event(status_resp)
            .unwrap()
            .expect("status mapped")
        {
            EnvironmentStreamEvent::StatusUpdate { has_machines, .. } => assert!(has_machines),
            other => panic!("expected StatusUpdate, got {other:?}"),
        }
    }
}
