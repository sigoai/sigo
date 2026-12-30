use crate::bindings::labels::{CorePhase, DirectoryStatus, PowerStatus};
use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum CoreSourceKind {
    Explicit,
    Selected,
    #[default]
    Scanned,
    Unknown,
}

impl From<&str> for CoreSourceKind {
    fn from(value: &str) -> Self {
        match value {
            "explicit" => Self::Explicit,
            "selected" => Self::Selected,
            "scanned" => Self::Scanned,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum LoginItemPolicyVm {
    #[default]
    AutoFollow,
    ManualOverride,
}

impl From<sigo_environment_client::LoginItemPolicy> for LoginItemPolicyVm {
    fn from(policy: sigo_environment_client::LoginItemPolicy) -> Self {
        match policy {
            sigo_environment_client::LoginItemPolicy::AutoFollow => Self::AutoFollow,
            sigo_environment_client::LoginItemPolicy::ManualOverride => Self::ManualOverride,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum CoreLogKind {
    Connected,
    Unreachable,
    Reconnecting,
    Selected,
    Degraded,
    Unknown,
}

impl From<&str> for CoreLogKind {
    fn from(value: &str) -> Self {
        match value {
            "connected" => Self::Connected,
            "unreachable" => Self::Unreachable,
            "reconnecting" => Self::Reconnecting,
            "selected" => Self::Selected,
            "degraded" => Self::Degraded,
            _ => Self::Unknown,
        }
    }
}

/// One connection log entry. `scope`, `stage`, `code` and `outcome` stay wire tokens; the labels
/// people read belong to the view.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct CoreLogEntryVm {
    pub at_ms: i64,
    pub kind: CoreLogKind,
    pub detail: String,
    pub scope: Option<String>,
    pub stage: Option<String>,
    pub code: Option<String>,
    pub duration_ms: Option<u32>,
    pub attempt: Option<u32>,
    pub generation: Option<u32>,
    pub outcome: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct DegradedModuleSnapshot {
    pub module: String,
    pub code: String,
    pub message: String,
    pub recovery_action: String,
}

/// Acyclic, read-only view-model snapshot of `This computer` exposed to NSH TSX via `SigoComputer`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ComputerSnapshot {
    /// What the service does, which decides the page of the main window (ADR-0101).
    pub service: HostService,
    pub command_issue: CommandIssue,
    pub action_error: String,
    pub action_in_flight: bool,
    /// Active Host daemon PID (`0` when none).
    pub daemon_pid: u64,
    #[serde(flatten)]
    pub transport: ComputerTransportSnapshot,
    /// `DeskStateCoreLost` phase (`connected`, `not_found`, `grace`, `reconnecting`, `warning`).
    pub core_phase: CorePhase,
    /// Selected or active local `herdr-core` socket path, if known.
    pub core_socket: String,
    /// Local core source kind (`explicit`, `selected`, `scanned`).
    pub core_source_kind: CoreSourceKind,
    /// Number of discovered local `herdr-core` candidates.
    pub core_count: u32,
    /// Directory projection freshness (`fresh`, `syncing`, `stale`; DP-002).
    pub directory_freshness: DirectoryStatus,
    /// Power monitor state (`idle`, `suspended`, `probing`; DP-001).
    pub power_state: PowerStatus,
    /// Whether terminal input may be delivered (false while disconnected/reconnecting).
    pub input_allowed: bool,
    /// Count of degraded daemon modules (`DP-006`).
    pub degraded_count: u32,
    /// Summary of degraded modules for quick display.
    pub degraded_summary: String,
    pub degraded_modules: Vec<DegradedModuleSnapshot>,
    #[serde(flatten)]
    pub login: ComputerLoginSnapshot,
    /// Whether the main window is currently open (`DP-016`, `DP-021`).
    pub window_open: bool,
    /// Current tray status line (`Online`, `Signed out`, `Computer service running via CLI`, etc.).
    pub tray_status: String,
    /// Number of event-driven `EnvironmentStreamService` events processed (`DP-015`).
    pub directory_event_count: u64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(into = "TransportFlags", try_from = "TransportFlags")]
pub enum ComputerTransportSnapshot {
    #[default]
    #[prop(rename = "normal")]
    Normal,
    #[prop(rename = "reconnecting")]
    Reconnecting,
    #[prop(rename = "plannedRestart")]
    PlannedRestart,
}

// Automation exposes two flat flags. NSH receives the mutually exclusive phase.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TransportFlags {
    transport_banner_visible: bool,
    planned_restart_in_flight: bool,
}

impl From<ComputerTransportSnapshot> for TransportFlags {
    fn from(phase: ComputerTransportSnapshot) -> Self {
        Self {
            transport_banner_visible: phase == ComputerTransportSnapshot::Reconnecting,
            planned_restart_in_flight: phase == ComputerTransportSnapshot::PlannedRestart,
        }
    }
}

impl TryFrom<TransportFlags> for ComputerTransportSnapshot {
    type Error = &'static str;

    fn try_from(flags: TransportFlags) -> Result<Self, Self::Error> {
        match (
            flags.transport_banner_visible,
            flags.planned_restart_in_flight,
        ) {
            (false, false) => Ok(Self::Normal),
            (true, false) => Ok(Self::Reconnecting),
            (false, true) => Ok(Self::PlannedRestart),
            (true, true) => Err("A planned restart suppresses the reconnecting banner."),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ComputerLoginSnapshot {
    /// Whether launch-at-login is currently enabled (`DP-020`).
    pub open_at_login: bool,
    /// Login-item policy (`autoFollow` or `manualOverride`).
    pub login_item_policy: LoginItemPolicyVm,
    /// What keeps launch-at-login from the user's choice, for Settings to explain.
    pub login_item_issue: LoginItemIssue,
    /// Whether Desktop launched hidden at login (`DP-021`).
    pub started_hidden: bool,
}

/// What keeps "Start at login" from being what the user chose, for Settings to explain.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum LoginItemIssue {
    #[default]
    None,
    /// macOS keeps the item but does not open it until the user allows it in System Settings.
    NeedsApproval,
    TurnOnFailed,
    TurnOffFailed,
    /// The item that an older version added could not be removed.
    LegacyItemKept,
}

impl From<sigo_desktop_supervisor::login_item::LoginItemIssue> for LoginItemIssue {
    fn from(issue: sigo_desktop_supervisor::login_item::LoginItemIssue) -> Self {
        use sigo_desktop_supervisor::login_item::LoginItemIssue as Issue;
        match issue {
            Issue::None => Self::None,
            Issue::NeedsApproval => Self::NeedsApproval,
            Issue::TurnOnFailed => Self::TurnOnFailed,
            Issue::TurnOffFailed => Self::TurnOffFailed,
            Issue::LegacyItemKept => Self::LegacyItemKept,
        }
    }
}

/// Why `sigo` does not run in a terminal, for Settings to explain (ADR-0126).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum CommandIssue {
    #[default]
    None,
    /// Another program has the name, and Sigo keeps it.
    Occupied,
    Missing,
}

impl From<sigo_desktop_supervisor::host_service::CommandIssue> for CommandIssue {
    fn from(issue: sigo_desktop_supervisor::host_service::CommandIssue) -> Self {
        use sigo_desktop_supervisor::host_service::CommandIssue as Issue;
        match issue {
            Issue::None => Self::None,
            Issue::Occupied => Self::Occupied,
            Issue::Missing => Self::Missing,
        }
    }
}

/// What this computer's service is doing, in the states of the `DeskComputer*` boards.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[prop(tag = "kind")]
pub enum HostService {
    /// Sigo looks at the service, or works on it for less than a second.
    #[default]
    Loading,
    Starting,
    Updating,
    Running,
    /// It runs, but the other devices of the Account lost it.
    Unreachable {
        lost_at_ms: i64,
    },
    /// The bundled version did not take over.
    UpdateFailed {
        /// Whether the version that still runs can open terminals here.
        terminals_open: bool,
        details: String,
    },
    /// macOS does not let Sigo run in the background.
    Blocked {
        terminals_open: bool,
    },
    TurnedOff,
    StartFailed {
        attempts: u32,
        /// The bundled runtime failed verification, so only a new installation helps.
        damaged: bool,
        details: String,
    },
    /// A newer service runs that this app cannot use.
    UpdateDesktop,
}

impl From<sigo_desktop_supervisor::host_service::HostService> for HostService {
    fn from(service: sigo_desktop_supervisor::host_service::HostService) -> Self {
        use sigo_desktop_supervisor::host_service::HostService as State;
        match service {
            State::Loading => Self::Loading,
            State::Starting => Self::Starting,
            State::Updating => Self::Updating,
            State::Running => Self::Running,
            State::Unreachable { lost_at_ms } => Self::Unreachable { lost_at_ms },
            State::UpdateFailed {
                terminals_open,
                details,
            } => Self::UpdateFailed {
                terminals_open,
                details,
            },
            State::Blocked { terminals_open } => Self::Blocked { terminals_open },
            State::TurnedOff => Self::TurnedOff,
            State::StartFailed {
                attempts,
                damaged,
                details,
            } => Self::StartFailed {
                attempts,
                damaged,
                details,
            },
            State::UpdateDesktop => Self::UpdateDesktop,
        }
    }
}

impl Default for ComputerSnapshot {
    fn default() -> Self {
        Self {
            service: HostService::default(),
            command_issue: CommandIssue::None,
            action_error: String::new(),
            action_in_flight: false,
            daemon_pid: 0,
            transport: ComputerTransportSnapshot::Normal,
            core_phase: CorePhase::Connected,
            core_socket: String::new(),
            core_source_kind: CoreSourceKind::Scanned,
            core_count: 0,
            directory_freshness: DirectoryStatus::Fresh,
            power_state: PowerStatus::Idle,
            input_allowed: true,
            degraded_count: 0,
            degraded_summary: String::new(),
            degraded_modules: Vec::new(),
            login: ComputerLoginSnapshot {
                open_at_login: false,
                login_item_policy: LoginItemPolicyVm::AutoFollow,
                login_item_issue: LoginItemIssue::None,
                started_hidden: false,
            },
            window_open: true,
            tray_status: String::from("Signed out"),
            directory_event_count: 0,
        }
    }
}

impl From<sigo_desktop_supervisor::supervisor::Snapshot> for ComputerSnapshot {
    fn from(state: sigo_desktop_supervisor::supervisor::Snapshot) -> Self {
        use sigo_desktop_supervisor::supervisor::ConnectionState;
        let degraded_modules = state
            .degraded
            .iter()
            .map(|module| DegradedModuleSnapshot {
                module: module.module.clone(),
                code: sigo_host_state::degraded_code_str(module.code).to_owned(),
                message: module.message.clone(),
                recovery_action: module.recovery_action.clone(),
            })
            .collect::<Vec<_>>();
        let degraded_summary = state
            .degraded
            .iter()
            .map(|module| format!("{}: {}", module.module, module.message))
            .collect::<Vec<_>>()
            .join("; ");
        let login = state.surface.login;
        Self {
            service: state.service.into(),
            command_issue: state.command_issue.into(),
            action_error: state.action_error,
            action_in_flight: state.action_in_flight,
            daemon_pid: state.daemon_pid,
            transport: match state.connection {
                ConnectionState::Normal => ComputerTransportSnapshot::Normal,
                ConnectionState::Reconnecting => ComputerTransportSnapshot::Reconnecting,
                ConnectionState::PlannedRestart => ComputerTransportSnapshot::PlannedRestart,
            },
            core_phase: state.core_phase.label().into(),
            core_socket: state.core_socket,
            core_source_kind: state.core_source.as_str().into(),
            core_count: state.core_count,
            directory_freshness: state.directory_freshness.into(),
            power_state: state.power.label().into(),
            input_allowed: state.input_allowed,
            degraded_count: u32::try_from(degraded_modules.len()).unwrap_or(u32::MAX),
            degraded_summary,
            degraded_modules,
            login: ComputerLoginSnapshot {
                open_at_login: login.open_at_login,
                login_item_policy: login.policy.into(),
                login_item_issue: login.issue.into(),
                started_hidden: login.started_hidden,
            },
            window_open: state.surface.window_open,
            tray_status: state.surface.tray_status,
            directory_event_count: state.directory_events,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{ComputerSnapshot, ComputerTransportSnapshot};

    #[test]
    fn automation_flags_round_trip_each_transport_phase() {
        for (phase, banner, restarting) in [
            (ComputerTransportSnapshot::Normal, false, false),
            (ComputerTransportSnapshot::Reconnecting, true, false),
            (ComputerTransportSnapshot::PlannedRestart, false, true),
        ] {
            let snapshot = ComputerSnapshot {
                transport: phase,
                ..ComputerSnapshot::default()
            };
            let json = serde_json::to_value(&snapshot).unwrap();
            assert_eq!(json["transportBannerVisible"], banner);
            assert_eq!(json["plannedRestartInFlight"], restarting);
            assert_eq!(
                serde_json::from_value::<ComputerSnapshot>(json).unwrap(),
                snapshot
            );
        }
    }
}
