//! Private anti-corruption layer translating generated `sigo_protocol` messages into pure
//! `sigo-environment-client` domain types (ADR-0087 section 9).

use sigo_host_core::{LocalClientError, SocketPermissionError};
use sigo_protocol::access::v1::{
    ListDevicesResponse, ListOwnerDevicesResponse, PendingApproval, TrustedDevice,
};
use sigo_protocol::environment::v1::{
    CoreHealthState, DaemonDescriptor, DegradedCapability, DiagnosticsResponse, HelloResponse,
    LinkAccountResponse, StatusResponse,
};
use sigo_protocol::layout::v1::{
    CommandLaunch, CreateTerminalIntent, EditLayoutRequest, EditLayoutResponse, ReadLayoutResponse,
    RenameIntent, ShellLaunch, SpacePlacement, TabPlacement, TerminalLaunch, TerminalPlacement,
    edit_layout_request, edit_layout_response, terminal_launch, terminal_placement,
};
use sigo_protocol::terminals::v1::{
    AgentState, CatalogPane, CatalogSpace, CatalogTab, CatalogTarget, CatalogTerminal,
    EnvironmentCatalog as ProtoCatalog, GetCatalogResponse, GetInboxResponse, InboxEntry,
    InboxGroup,
};
use sigo_rpc::{RpcError, StatusCode};
use sigo_types::error::codes;

use crate::types::{
    CatalogPaneInfo, CatalogSpaceInfo, CatalogTabInfo, CatalogTargetInfo, CatalogTerminalInfo,
    CoreHealth, CreateTerminalSpec, DaemonDescriptorInfo, DaemonDiagnostics, DaemonStatus,
    DegradedCapabilityInfo, DeviceAccessInfo, EnvironmentCatalog, EnvironmentClientError,
    EnvironmentDevicesInfo, EnvironmentInbox, HelloInfo, InboxEntryInfo, LayoutEditOutcome,
    LayoutSnapshot, LinkAccountResult, PendingDeviceApprovalInfo,
};

pub(crate) fn map_local_error(err: LocalClientError) -> EnvironmentClientError {
    match err {
        LocalClientError::Permissions(SocketPermissionError::Missing) => {
            EnvironmentClientError::SocketMissing
        }
        LocalClientError::Permissions(other) => {
            EnvironmentClientError::PermissionDenied(other.to_string())
        }
        LocalClientError::PermissionDenied => {
            EnvironmentClientError::PermissionDenied(String::from("permission denied by daemon"))
        }
        LocalClientError::UpdateClient { daemon_version } => {
            EnvironmentClientError::ProtocolMismatch(format!(
                "client update required (daemon version: {daemon_version:?})"
            ))
        }
        LocalClientError::UpdateDaemon { daemon_version } => {
            EnvironmentClientError::ProtocolMismatch(format!(
                "daemon update required (daemon version: {daemon_version:?})"
            ))
        }
        LocalClientError::Domain { code, message, .. } => {
            EnvironmentClientError::Domain { code, message }
        }
        LocalClientError::Connect(io) => EnvironmentClientError::Transport(io.to_string()),
        LocalClientError::Rpc(msg) => EnvironmentClientError::Transport(msg),
    }
}

pub(crate) fn map_rpc_error(err: RpcError) -> EnvironmentClientError {
    match err {
        RpcError::Status {
            status,
            domain_code,
            ..
        } if domain_code == codes::DEVICE_REVOKED
            || domain_code == codes::SESSION_REQUIRED
            || status == StatusCode::Unauthenticated as i32
            || status == StatusCode::PermissionDenied as i32 =>
        {
            EnvironmentClientError::DeviceRevoked
        }
        RpcError::Status {
            domain_code,
            message,
            ..
        } if !domain_code.is_empty() => EnvironmentClientError::Domain {
            code: domain_code,
            message,
        },
        other => EnvironmentClientError::Transport(other.to_string()),
    }
}

fn map_descriptor(desc: DaemonDescriptor) -> DaemonDescriptorInfo {
    DaemonDescriptorInfo {
        environment_id: desc.environment_id,
        app_version: desc.app_version,
        pid: desc.pid,
        started_at_ms: desc.started_at_ms,
        host: desc.host,
    }
}

fn map_degraded(item: DegradedCapability) -> DegradedCapabilityInfo {
    DegradedCapabilityInfo {
        module: item.module,
        code: item.code,
        message: item.message,
        recovery_action: item.recovery_action,
    }
}

pub(crate) fn map_hello(resp: HelloResponse) -> HelloInfo {
    HelloInfo {
        protocol_version: resp.protocol_version,
        app_version: resp.app_version,
        features: resp.features,
        daemon: resp.daemon.map(map_descriptor),
        degraded: resp.degraded.into_iter().map(map_degraded).collect(),
    }
}

pub(crate) fn map_status(resp: StatusResponse) -> DaemonStatus {
    DaemonStatus {
        daemon: resp.daemon.map(map_descriptor),
        link_state: resp.link_state,
        service_origin: resp.service_origin,
        trusted_devices: resp.trusted_devices,
        workbench_origin: resp.workbench_origin,
        degraded: resp.degraded.into_iter().map(map_degraded).collect(),
    }
}

pub(crate) fn map_diagnostics(resp: DiagnosticsResponse) -> DaemonDiagnostics {
    let core_health = match resp.core.map(|c| c.state) {
        Some(v) if v == CoreHealthState::Reachable as i32 => CoreHealth::Reachable,
        Some(v) if v == CoreHealthState::Unreachable as i32 => CoreHealth::Unreachable,
        Some(v) if v == CoreHealthState::NotFound as i32 => CoreHealth::NotFound,
        Some(v) if v == CoreHealthState::Unknown as i32 => CoreHealth::Unknown,
        _ => CoreHealth::Unspecified,
    };
    DaemonDiagnostics {
        daemon: resp.daemon.map(map_descriptor),
        core_health,
        degraded: resp.degraded.into_iter().map(map_degraded).collect(),
    }
}

fn map_terminal(t: CatalogTerminal) -> CatalogTerminalInfo {
    CatalogTerminalInfo {
        terminal_id: t.terminal_id,
        name: t.name,
        title: t.title,
        state: t.state,
    }
}

fn map_pane(p: CatalogPane) -> CatalogPaneInfo {
    CatalogPaneInfo {
        id: p.id,
        name: p.name,
        terminal_id: p.terminal_id,
    }
}

fn map_tab(tab: CatalogTab) -> CatalogTabInfo {
    CatalogTabInfo {
        id: tab.id,
        name: tab.name,
        panes: tab.panes.into_iter().map(map_pane).collect(),
    }
}

fn map_space(space: CatalogSpace) -> CatalogSpaceInfo {
    CatalogSpaceInfo {
        id: space.id,
        name: space.name,
        checkout_directory: space.checkout_directory,
        tabs: space.tabs.into_iter().map(map_tab).collect(),
    }
}

fn map_target(target: CatalogTarget) -> CatalogTargetInfo {
    CatalogTargetInfo {
        id: target.id,
        name: target.name,
        socket_path: target.socket_path,
        status: target.status,
        spaces: target.spaces.into_iter().map(map_space).collect(),
        terminals: target.terminals.into_iter().map(map_terminal).collect(),
    }
}

pub(crate) fn map_catalog(
    resp: GetCatalogResponse,
) -> Result<EnvironmentCatalog, EnvironmentClientError> {
    let ProtoCatalog {
        environment_id,
        name,
        targets,
    } = resp.catalog.ok_or_else(|| {
        EnvironmentClientError::Transport(String::from("GetCatalog returned empty catalog"))
    })?;
    Ok(EnvironmentCatalog {
        environment_id,
        name,
        targets: targets.into_iter().map(map_target).collect(),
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
    core_id: &str,
    version: u64,
    spec: CreateTerminalSpec,
) -> EditLayoutRequest {
    let placement = match spec.tab_space_id {
        Some(space_id) => TerminalPlacement {
            kind: Some(terminal_placement::Kind::Tab(TabPlacement { space_id })),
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
        core_id: core_id.to_owned(),
        version,
        intent: Some(edit_layout_request::Intent::CreateTerminal(
            CreateTerminalIntent {
                id: spec.intent_id,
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
    core_id: &str,
    version: u64,
    space_id: &str,
    name: &str,
) -> EditLayoutRequest {
    EditLayoutRequest {
        core_id: core_id.to_owned(),
        version,
        intent: Some(edit_layout_request::Intent::Rename(RenameIntent {
            space_id: space_id.to_owned(),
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
        Ok(AgentState::Idle) => "Idle",
        Ok(AgentState::Error) => "Error",
        _ => "Idle",
    }
}

fn map_inbox_group(raw: i32) -> &'static str {
    match InboxGroup::try_from(raw) {
        Ok(InboxGroup::NeedsYou) => "Needs you",
        Ok(InboxGroup::Done) => "Done",
        Ok(InboxGroup::InProgress) => "In progress",
        Ok(InboxGroup::Idle) => "Idle",
        _ => "Idle",
    }
}

fn map_inbox_entry(entry: InboxEntry) -> InboxEntryInfo {
    let (environment_id, core_id, terminal_id) = match entry.reference {
        Some(r) => (r.environment_id, r.core_id, r.terminal_id),
        None => (String::new(), String::new(), String::new()),
    };
    InboxEntryInfo {
        environment_id,
        core_id,
        terminal_id,
        title: entry.title,
        agent: entry.agent,
        state: map_agent_state(entry.state).to_owned(),
        group: map_inbox_group(entry.group).to_owned(),
        cwd: entry.cwd,
    }
}

pub(crate) fn map_inbox(resp: GetInboxResponse) -> EnvironmentInbox {
    let entries = resp
        .inbox
        .map(|snap| snap.entries.into_iter().map(map_inbox_entry).collect())
        .unwrap_or_default();
    EnvironmentInbox { entries }
}

pub(crate) fn map_link_account(resp: LinkAccountResponse) -> LinkAccountResult {
    let (linked_service, linked_account_id, linked_account_name) = match resp.linked {
        Some(linked) => (
            Some(linked.service),
            Some(linked.account_id),
            linked.account_name,
        ),
        None => (None, None, None),
    };
    let (login_state, login_reason) = match resp.login {
        Some(login) => (Some(login.state), login.reason),
        None => (None, None),
    };
    LinkAccountResult {
        linked_service,
        linked_account_id,
        linked_account_name,
        login_state,
        login_reason,
    }
}

fn map_trusted_device(d: TrustedDevice) -> DeviceAccessInfo {
    DeviceAccessInfo {
        id: d.id,
        name: if d.has_name { d.name } else { String::new() },
        kind: if d.has_kind { d.kind } else { String::new() },
        added_via: d.added_via,
        online: d.online,
        confirmed: d.confirmed,
    }
}

fn map_pending_approval(a: PendingApproval) -> PendingDeviceApprovalInfo {
    PendingDeviceApprovalInfo {
        device_id: a.device_id,
        name: if a.has_name { a.name } else { String::new() },
        kind: if a.has_kind { a.kind } else { String::new() },
        code: a.code,
        expires_at_ms: a.expires_at_ms,
    }
}

pub(crate) fn map_owner_devices(resp: ListOwnerDevicesResponse) -> EnvironmentDevicesInfo {
    EnvironmentDevicesInfo {
        policy: resp.policy,
        current_device_id: None,
        approvals: resp
            .approvals
            .into_iter()
            .map(map_pending_approval)
            .collect(),
        devices: resp.devices.into_iter().map(map_trusted_device).collect(),
        revoked_ids: resp.revoked.into_iter().map(|r| r.id).collect(),
    }
}

pub(crate) fn map_remote_devices(resp: ListDevicesResponse) -> EnvironmentDevicesInfo {
    EnvironmentDevicesInfo {
        policy: resp.policy,
        current_device_id: (!resp.current_device_id.is_empty()).then_some(resp.current_device_id),
        approvals: resp
            .approvals
            .into_iter()
            .map(map_pending_approval)
            .collect(),
        devices: resp.devices.into_iter().map(map_trusted_device).collect(),
        revoked_ids: Vec::new(),
    }
}

pub(crate) fn map_edit_layout(
    resp: EditLayoutResponse,
) -> Result<LayoutEditOutcome, EnvironmentClientError> {
    match resp.result {
        Some(edit_layout_response::Result::Settled(settled)) => Ok(LayoutEditOutcome::Settled {
            version: settled.snapshot.map_or(0, |s| s.version),
            created_tab_id: settled.created_tab_id,
            created_pane_id: settled.created_pane_id,
            focused_pane_id: settled.focused_pane_id,
        }),
        Some(edit_layout_response::Result::Conflict(conflict)) => Ok(LayoutEditOutcome::Conflict {
            current_version: conflict.snapshot.map_or(0, |s| s.version),
        }),
        Some(edit_layout_response::Result::Rejected(rejected)) => Ok(LayoutEditOutcome::Rejected {
            code: rejected.code,
        }),
        None => Err(EnvironmentClientError::Transport(String::from(
            "EditLayout returned empty result",
        ))),
    }
}
