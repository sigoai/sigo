//! Private anti-corruption layer translating generated `sigo_protocol` messages into pure
//! `sigo-environment-client` domain types (ADR-0087 section 9).

use sigo_host_core::{LocalClientError, SocketPermissionError};
use sigo_protocol::environment::v1::{
    CoreHealthState, DaemonDescriptor, DegradedCapability, DiagnosticsResponse, HelloResponse,
    StatusResponse,
};
use sigo_protocol::layout::v1::{
    CommandLaunch, CreateTerminalIntent, EditLayoutRequest, EditLayoutResponse, ReadLayoutResponse,
    ShellLaunch, SpacePlacement, TabPlacement, TerminalLaunch, TerminalPlacement,
    edit_layout_request, edit_layout_response, terminal_launch, terminal_placement,
};
use sigo_protocol::terminals::v1::{
    CatalogPane, CatalogSpace, CatalogTab, CatalogTarget, CatalogTerminal,
    EnvironmentCatalog as ProtoCatalog, GetCatalogResponse,
};
use sigo_rpc::RpcError;

use crate::types::{
    CatalogPaneInfo, CatalogSpaceInfo, CatalogTabInfo, CatalogTargetInfo, CatalogTerminalInfo,
    CoreHealth, CreateTerminalSpec, DaemonDescriptorInfo, DaemonDiagnostics, DaemonStatus,
    DegradedCapabilityInfo, EnvironmentCatalog, EnvironmentClientError, HelloInfo,
    LayoutEditOutcome, LayoutSnapshot,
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
                folder: None,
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
                worktree: None,
                new_worktree: None,
                name: spec.name,
            },
        )),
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
