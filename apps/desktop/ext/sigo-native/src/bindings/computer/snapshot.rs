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
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct ComputerSnapshot {
    /// What the service does, which decides the page of the main window (ADR-0101).
    pub service: HostService,
    pub action_error: String,
    pub action_in_flight: bool,
    /// Active Host daemon PID (`0` when none).
    pub daemon_pid: u64,
    /// Single global transport-reconnecting banner flag (`DP-024`; suppressed on planned restart).
    pub transport_banner_visible: bool,
    /// `true` during a planned `PrepareRestart` drain (`DP-023`).
    pub planned_restart_in_flight: bool,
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
    /// Whether launch-at-login is currently enabled (`DP-020`).
    pub open_at_login: bool,
    /// Login-item policy (`autoFollow` or `manualOverride`).
    pub login_item_policy: LoginItemPolicyVm,
    /// What keeps launch-at-login from the user's choice, for Settings to explain.
    pub login_item_issue: LoginItemIssue,
    /// Whether Desktop launched hidden at login (`DP-021`).
    pub started_hidden: bool,
    /// Whether the main window is currently open (`DP-016`, `DP-021`).
    pub window_open: bool,
    /// Current tray status line (`Online`, `Signed out`, `Computer service running via CLI`, etc.).
    pub tray_status: String,
    /// Number of event-driven `EnvironmentStreamService` events processed (`DP-015`).
    pub directory_event_count: u64,
    /// Monotonic revision incremented on every snapshot update.
    pub revision: u64,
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
            action_error: String::new(),
            action_in_flight: false,
            daemon_pid: 0,
            transport_banner_visible: false,
            planned_restart_in_flight: false,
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
            open_at_login: false,
            login_item_policy: LoginItemPolicyVm::AutoFollow,
            login_item_issue: LoginItemIssue::None,
            started_hidden: false,
            window_open: true,
            tray_status: String::from("Signed out"),
            directory_event_count: 0,
            revision: 0,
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
            action_error: state.action_error,
            action_in_flight: state.action_in_flight,
            daemon_pid: state.daemon_pid,
            transport_banner_visible: state.connection == ConnectionState::Reconnecting,
            planned_restart_in_flight: state.connection == ConnectionState::PlannedRestart,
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
            open_at_login: login.open_at_login,
            login_item_policy: login.policy.into(),
            login_item_issue: login.issue.into(),
            started_hidden: login.started_hidden,
            window_open: state.surface.window_open,
            tray_status: state.surface.tray_status,
            directory_event_count: state.directory_events,
            revision: state.revision,
        }
    }
}
