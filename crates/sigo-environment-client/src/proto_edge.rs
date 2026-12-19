//! Private anti-corruption layer translating generated `sigo_protocol` messages into pure
//! `sigo-environment-client` domain types (ADR-0087 section 9).

use sigo_host_core::{LocalClientError, SocketPermissionError};
use sigo_protocol::access::v1::{
    ListDevicesResponse, ListOwnerDevicesResponse, PendingApproval, TrustedDevice,
};
use sigo_protocol::environment::v1::{
    CoreCandidate, CoreHealthState, CoreLogEntry, CorePowerEventKind, CorePowerState, CoreReport,
    CoreSelectOutcome, DaemonDescriptor, DegradedCapability, DiagnosticsResponse,
    EnvironmentTopicCursor, GetAccountLinkStatusResponse, GetCoreLogResponse, GetCoreStateResponse,
    GetHostDaemonStatusResponse, GetLocalEnvironmentResponse, HelloResponse, LinkAccountResponse,
    PrepareRestartResponse, ReportCorePowerResponse, SelectCoreResponse, StatusResponse,
    StreamEnvironmentResponse, stream_environment_response,
};
use sigo_protocol::layout::v1::{
    CommandLaunch, CreateTerminalIntent, EditLayoutRequest, EditLayoutResponse, ReadLayoutResponse,
    RenameIntent, ShellLaunch, SpacePlacement, TabPlacement, TerminalLaunch, TerminalPlacement,
    edit_layout_request, edit_layout_response, terminal_launch, terminal_placement,
};
use sigo_protocol::terminals::v1::{
    AgentState, CatalogPane, CatalogSpace, CatalogTab, CatalogTarget, CatalogTerminal,
    DirectoryFreshness, EnvironmentCatalog as ProtoCatalog,
    EnvironmentDirectory as ProtoEnvironmentDirectory, GetCatalogResponse, GetInboxResponse,
    InboxEntry, InboxGroup, LocalCoreConnectionState, LocalCoreStatus, ProjectedCoreDirectory,
    ProjectedTerminal,
};
use sigo_rpc::{RpcError, StatusCode};
use sigo_types::error::codes;

use crate::core_mgmt::{
    AccountLinkStatusInfo, CoreCandidateInfo, CoreLogEntryInfo, CorePowerEvent, CorePowerReport,
    CorePowerStatus, CoreReportInfo, CoreSelectOutcomeInfo, CoreSourceInfo, CoreStateSnapshot,
    DirectoryFreshnessKind, EnvironmentDirectoryInfo, EnvironmentStreamCursor,
    EnvironmentStreamEvent, HostDaemonStatusInfo, LinkedAccountSummary, LocalCoreStatusInfo,
    LocalEnvironmentInfo, PrepareRestartInfo, ProjectedCoreDirectoryInfo, ProjectedTerminalInfo,
};
use crate::types::{
    CatalogPaneInfo, CatalogSpaceInfo, CatalogTabInfo, CatalogTargetInfo, CatalogTerminalInfo,
    CoreHealth, CreateTerminalSpec, DaemonDescriptorInfo, DaemonDiagnostics, DaemonStatus,
    DegradedCapabilityInfo, DeviceAccessInfo, EnvironmentCatalog, EnvironmentClientError,
    EnvironmentDevicesInfo, EnvironmentInbox, HelloInfo, InboxEntryInfo, LayoutEditOutcome,
    LayoutSnapshot, LinkAccountResult, PendingDeviceApprovalInfo, RevokedDeviceInfo,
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
            status,
            domain_code,
            message,
            ..
        } if !domain_code.is_empty() => EnvironmentClientError::Domain {
            code: domain_code,
            message: if message.is_empty() {
                format!("status {status}")
            } else {
                message
            },
        },
        RpcError::Status {
            status, message, ..
        } if status == StatusCode::InvalidArgument as i32 => EnvironmentClientError::Domain {
            code: String::from("invalid_argument"),
            message,
        },
        RpcError::Status {
            status, message, ..
        } if status == StatusCode::PermissionDenied as i32 => {
            EnvironmentClientError::PermissionDenied(message)
        }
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
        has_name: d.has_name,
        kind: if d.has_kind { d.kind } else { String::new() },
        has_kind: d.has_kind,
        added_via: d.added_via,
        added_at_ms: d.has_added_at.then_some(d.added_at_ms),
        last_active_at_ms: d.has_last_active_at.then_some(d.last_active_at_ms),
        online: d.online,
        confirmed: d.confirmed,
    }
}

fn map_pending_approval(a: PendingApproval) -> PendingDeviceApprovalInfo {
    PendingDeviceApprovalInfo {
        device_id: a.device_id,
        name: if a.has_name { a.name } else { String::new() },
        has_name: a.has_name,
        kind: if a.has_kind { a.kind } else { String::new() },
        has_kind: a.has_kind,
        code: a.code,
        expires_at_ms: a.expires_at_ms,
    }
}

pub(crate) fn map_owner_devices(resp: ListOwnerDevicesResponse) -> EnvironmentDevicesInfo {
    let revoked: Vec<RevokedDeviceInfo> = resp
        .revoked
        .into_iter()
        .map(|r| RevokedDeviceInfo {
            id: r.id,
            revoked_at_ms: r.revoked_at_ms,
        })
        .collect();
    let revoked_ids = revoked.iter().map(|r| r.id.clone()).collect();
    EnvironmentDevicesInfo {
        policy: resp.policy,
        current_device_id: None,
        approvals: resp
            .approvals
            .into_iter()
            .map(map_pending_approval)
            .collect(),
        devices: resp.devices.into_iter().map(map_trusted_device).collect(),
        revoked_ids,
        revoked,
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
        revoked: Vec::new(),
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

pub(crate) fn map_prepare_restart(resp: PrepareRestartResponse) -> PrepareRestartInfo {
    PrepareRestartInfo {
        new_pid: resp.new_pid,
        transferred_streams: resp.transferred_streams,
        listener_inherited: resp.listener_inherited,
    }
}

pub(crate) fn map_local_environment(resp: GetLocalEnvironmentResponse) -> LocalEnvironmentInfo {
    LocalEnvironmentInfo {
        id: resp.id,
        name: resp.name,
    }
}

pub(crate) fn map_account_link_status(resp: GetAccountLinkStatusResponse) -> AccountLinkStatusInfo {
    AccountLinkStatusInfo {
        linked: resp.linked.map(|info| LinkedAccountSummary {
            service: info.service,
            account_id: info.account_id,
            account_name: info.account_name,
        }),
    }
}

fn map_core_report(report: Option<CoreReport>) -> CoreReportInfo {
    match report {
        Some(r) => CoreReportInfo {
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
            core_ids: r.core_ids,
        },
        None => CoreReportInfo {
            source: CoreSourceInfo {
                kind: String::from("scanned"),
                sockets: Vec::new(),
            },
            state: String::from("not_found"),
            core_ids: Vec::new(),
        },
    }
}

fn map_core_candidate(cand: CoreCandidate) -> CoreCandidateInfo {
    CoreCandidateInfo {
        socket: cand.socket,
        state: cand.state,
        core_id: cand.core_id,
        terminals: cand.terminals,
    }
}

pub(crate) fn map_core_state(resp: GetCoreStateResponse) -> CoreStateSnapshot {
    CoreStateSnapshot {
        current: map_core_report(resp.current),
        candidates: resp
            .candidates
            .into_iter()
            .map(map_core_candidate)
            .collect(),
    }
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

fn map_projected_terminal(term: ProjectedTerminal) -> ProjectedTerminalInfo {
    ProjectedTerminalInfo {
        terminal_id: term.terminal_id,
        name: term.name,
        title: term.title,
        state: term.state,
        cwd: term.cwd,
        exit_code: term.exit_code,
        finished_at_ms: term.finished_at_ms,
    }
}

fn map_projected_core(core: ProjectedCoreDirectory) -> ProjectedCoreDirectoryInfo {
    ProjectedCoreDirectoryInfo {
        core_id: core.core_id,
        name: core.name,
        freshness: map_freshness(core.freshness),
        terminals: core
            .terminals
            .into_iter()
            .map(map_projected_terminal)
            .collect(),
    }
}

fn map_environment_directory(dir: ProtoEnvironmentDirectory) -> EnvironmentDirectoryInfo {
    EnvironmentDirectoryInfo {
        environment_id: dir.environment_id,
        name: dir.name,
        freshness: map_freshness(dir.freshness),
        core_status: dir.core_status.map(map_local_core_status),
        cores: dir.cores.into_iter().map(map_projected_core).collect(),
    }
}

pub(crate) fn map_stream_event(resp: StreamEnvironmentResponse) -> Option<EnvironmentStreamEvent> {
    match resp.event? {
        stream_environment_response::Event::Snapshot(snap) => {
            Some(EnvironmentStreamEvent::Snapshot {
                revision: snap.revision,
                generation: snap.generation,
                directory: snap
                    .directory
                    .map(|d| Box::new(map_environment_directory(d))),
                local_core: snap.local_core.map(map_local_core_status),
            })
        }
        stream_environment_response::Event::Delta(delta) => Some(EnvironmentStreamEvent::Delta {
            revision: delta.revision,
            generation: delta.generation,
            core_id: delta.core_id,
            upserts: delta
                .upserts
                .into_iter()
                .map(map_projected_terminal)
                .collect(),
            removes: delta.removes,
            freshness: map_freshness(delta.freshness),
        }),
        stream_environment_response::Event::Status(status) => {
            Some(EnvironmentStreamEvent::StatusUpdate {
                revision: status.revision,
                generation: status.generation,
                local_core: status.local_core.map(map_local_core_status),
                freshness: map_freshness(status.freshness),
            })
        }
        stream_environment_response::Event::Heartbeat(hb) => {
            Some(EnvironmentStreamEvent::Heartbeat {
                revision: hb.revision,
                generation: hb.generation,
                at_ms: hb.at_ms,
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
    }
}
