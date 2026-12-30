use crate::{
    host_service::{CommandIssue, HostService},
    login_item::LoginItemSnapshot,
};
use sigo_environment_client::{
    CoreHealthKind, CoreHealthSnapshot, CorePowerStatus, CoreStateSnapshot, DegradedCapabilityInfo,
    EnvironmentConnectionSnapshot,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Surface {
    pub login: LoginItemSnapshot,
    pub window_open: bool,
    pub tray_status: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot {
    pub surface: Surface,
    pub service: HostService,
    pub command_issue: CommandIssue,
    pub action_error: String,
    pub action_in_flight: bool,
    pub daemon_pid: u64,
    pub connection: ConnectionState,
    pub core_phase: CoreHealthKind,
    pub core_socket: String,
    pub core_source: String,
    pub core_count: u32,
    pub directory_freshness: &'static str,
    pub power: CorePowerStatus,
    pub input_allowed: bool,
    pub degraded: Vec<DegradedCapabilityInfo>,
    pub directory_events: u64,
    pub notices: Vec<String>,
    pub revision: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConnectionState {
    Normal,
    Reconnecting,
    PlannedRestart,
}

impl Snapshot {
    pub(super) fn new(surface: Surface) -> Self {
        Self {
            surface,
            service: HostService::Loading,
            command_issue: CommandIssue::None,
            action_error: String::new(),
            action_in_flight: false,
            daemon_pid: 0,
            connection: ConnectionState::Normal,
            core_phase: CoreHealthKind::Connected,
            core_socket: String::new(),
            core_source: String::from("scanned"),
            core_count: 0,
            directory_freshness: "fresh",
            power: CorePowerStatus::Idle,
            input_allowed: false,
            degraded: Vec::new(),
            directory_events: 0,
            notices: Vec::new(),
            revision: 0,
        }
    }

    pub(super) fn apply_core(&mut self, state: &CoreStateSnapshot) {
        let source = &state.current.source;
        self.core_source.clone_from(&source.kind);
        self.core_socket = source.sockets.first().cloned().unwrap_or_default();
        self.core_count = u32::try_from(state.candidates.len()).unwrap_or(u32::MAX);
        self.core_phase = match state.current.state.as_str() {
            "reachable" | "connected" => CoreHealthKind::Connected,
            "not_found" => CoreHealthKind::NotFound,
            _ if source.sockets.is_empty() => CoreHealthKind::NotFound,
            _ => CoreHealthKind::Reconnecting,
        };
    }

    pub(super) fn apply_health(&mut self, health: &CoreHealthSnapshot) {
        self.core_phase = health.phase;
        self.directory_freshness = health.directory_freshness;
    }

    /// The workbench receives the same input gate that the Desktop snapshot describes.
    pub(super) fn project(
        &mut self,
        service: HostService,
        env: Option<&EnvironmentConnectionSnapshot>,
        restarting: bool,
    ) {
        self.daemon_pid = env.map_or(0, |env| env.daemon_pid);
        let planned_restart = restarting || env.is_some_and(|env| env.planned_restart);
        let reconnecting = env.is_some_and(|env| {
            !env.connected
                && !env.suppress_interruption_notice()
                && env.version_mismatch.is_none()
                && matches!(
                    env.state_label,
                    "reconnecting" | "connecting" | "handshaking"
                )
        });
        let banner = service.opens_workbench() && reconnecting && !planned_restart;
        if banner && self.connection != ConnectionState::Reconnecting {
            self.notices.push(String::from("Reconnecting…"));
        }
        self.connection = if planned_restart {
            ConnectionState::PlannedRestart
        } else if banner {
            ConnectionState::Reconnecting
        } else {
            ConnectionState::Normal
        };
        self.input_allowed = service.opens_workbench()
            && !banner
            && env.is_none_or(|env| {
                env.connected || planned_restart || env.suppress_interruption_notice()
            })
            && matches!(
                self.core_phase,
                CoreHealthKind::Connected | CoreHealthKind::NotFound
            );
        self.service = service;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::login_item::LoginItemIssue;
    use sigo_environment_client::LoginItemPolicy;

    fn snapshot() -> Snapshot {
        Snapshot::new(Surface {
            login: LoginItemSnapshot {
                open_at_login: false,
                policy: LoginItemPolicy::AutoFollow,
                issue: LoginItemIssue::None,
                started_hidden: false,
                window_open: true,
                stubbed: true,
            },
            window_open: true,
            tray_status: String::new(),
        })
    }

    #[test]
    fn a_planned_restart_keeps_input_allowed_without_recording_an_interruption() {
        let mut state = snapshot();
        let lost = EnvironmentConnectionSnapshot {
            state_label: "reconnecting",
            ..EnvironmentConnectionSnapshot::default()
        };
        state.project(HostService::Running, Some(&lost), true);
        assert_eq!(state.connection, ConnectionState::PlannedRestart);
        assert!(state.input_allowed);
        assert_eq!(state.notices, Vec::<String>::new());
        state.project(HostService::Running, Some(&lost), false);
        assert_eq!(state.connection, ConnectionState::Reconnecting);
        assert!(!state.input_allowed);
        state.project(HostService::Running, Some(&lost), false);
        assert_eq!(state.notices.len(), 1);
        let recovered = EnvironmentConnectionSnapshot {
            connected: true,
            state_label: "connected",
            ..lost
        };
        state.project(HostService::Running, Some(&recovered), false);
        assert_eq!(state.connection, ConnectionState::Normal);
        assert!(state.input_allowed);
    }

    #[test]
    fn a_core_warning_gates_input_even_after_transport_recovers() {
        let mut state = snapshot();
        let connected = EnvironmentConnectionSnapshot {
            connected: true,
            state_label: "connected",
            ..EnvironmentConnectionSnapshot::default()
        };
        state.apply_health(&CoreHealthSnapshot {
            phase: CoreHealthKind::Warning,
            directory_freshness: "stale",
            ..CoreHealthSnapshot::default()
        });
        state.project(HostService::Running, Some(&connected), false);
        assert!(!state.input_allowed);
        assert_eq!(state.directory_freshness, "stale");
        state.apply_health(&CoreHealthSnapshot::default());
        state.project(HostService::Running, Some(&connected), false);
        assert!(state.input_allowed);
    }
}
