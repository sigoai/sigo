//! Pure sans-IO managed Host daemon supervision, single-service ownership, tray projection,
//! and quit-guard policy (ADR-0087, `DeskComputerService.dc.html`, `DeskComputerTray.dc.html`,
//! DP-003..009, DP-016..017, DP-019, DP-022..025).

use alloc::vec::Vec;
use core::time::Duration;

use sigo_types::time::UnixMs;

use crate::BackoffConfig;

/// Who currently owns the single local Host daemon process for this state directory.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DaemonHolder {
    /// No Host daemon is currently serving.
    None,
    /// An external CLI Host daemon (`sigo daemon run`) holds the lock.
    ExternalCli { pid: u64 },
    /// This Desktop app spawned and supervises the bundled Host daemon.
    DesktopManaged { pid: u64 },
    /// The OS user service manager (`launchd` / `systemd --user`) supervises the daemon.
    SystemService { pid: u64 },
}

impl DaemonHolder {
    #[must_use]
    pub const fn pid(self) -> Option<u64> {
        match self {
            Self::None => None,
            Self::ExternalCli { pid }
            | Self::DesktopManaged { pid }
            | Self::SystemService { pid } => Some(pid),
        }
    }

    #[must_use]
    pub const fn host_label(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::ExternalCli { .. } => "cli",
            Self::DesktopManaged { .. } => "desktop",
            Self::SystemService { .. } => "service",
        }
    }

    #[must_use]
    pub const fn is_desktop_managed(self) -> bool {
        matches!(self, Self::DesktopManaged { .. })
    }
}

/// Service phase matching `DeskComputerService.dc.html` `state` attribute.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ComputerServicePhase {
    Running,
    Degraded,
    Offline,
    Starting,
    Restarting,
    Updating,
    Attention,
    StartFailed,
    UpdateDesktop,
    UpdateComputer,
    Removed,
}

impl ComputerServicePhase {
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Degraded => "degraded",
            Self::Offline => "offline",
            Self::Starting => "starting",
            Self::Restarting => "restarting",
            Self::Updating => "updating",
            Self::Attention => "attention",
            Self::StartFailed => "startFailed",
            Self::UpdateDesktop => "updateDesktop",
            Self::UpdateComputer => "updateComputer",
            Self::Removed => "removed",
        }
    }
}

/// Quit confirmation decision when the user triggers Quit Sigo (DP-007, DP-016, DP-017, DP-022).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QuitPolicy {
    /// Exit immediately without showing a confirmation prompt.
    AllowImmediate { stop_managed_daemon: bool },
    /// Show native quit confirmation sheet before stopping the managed daemon and exiting.
    RequireConfirmation { message: &'static str },
}

/// Canonical confirmation copy verified by `DP-016`.
pub const QUIT_ONLINE_CONFIRMATION_MESSAGE: &str =
    "Your phone will not be able to connect to this computer after quitting.";

/// Pure quit-guard policy:
/// - When Desktop hosts the Host daemon AND the user is signed in (computer online): confirm first.
/// - When an external CLI daemon or OS user service hosts the daemon: never stop it and skip confirmation.
/// - When signed out: skip confirmation (stop desktop-managed daemon cleanly on quit).
#[must_use]
pub fn evaluate_quit_policy(
    holder: DaemonHolder,
    signed_in: bool,
    phase: ComputerServicePhase,
) -> QuitPolicy {
    match holder {
        DaemonHolder::DesktopManaged { .. } => {
            let online = signed_in
                && matches!(
                    phase,
                    ComputerServicePhase::Running | ComputerServicePhase::Degraded
                );
            if online {
                QuitPolicy::RequireConfirmation {
                    message: QUIT_ONLINE_CONFIRMATION_MESSAGE,
                }
            } else {
                QuitPolicy::AllowImmediate {
                    stop_managed_daemon: true,
                }
            }
        }
        DaemonHolder::ExternalCli { .. }
        | DaemonHolder::SystemService { .. }
        | DaemonHolder::None => QuitPolicy::AllowImmediate {
            stop_managed_daemon: false,
        },
    }
}

/// Projected menu-bar / tray state matching `DeskComputerTray.dc.html` and DP-003/DP-016/DP-017.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayStatusProjection {
    pub status_line: &'static str,
    pub status_kind: &'static str,
    pub action_label: Option<&'static str>,
}

/// Projects canonical tray status copy and action from live daemon holder and account state.
#[must_use]
pub fn project_tray_status(
    holder: DaemonHolder,
    phase: ComputerServicePhase,
    signed_in: bool,
    local_only: bool,
) -> TrayStatusProjection {
    if matches!(phase, ComputerServicePhase::Removed) {
        return TrayStatusProjection {
            status_line: "Computer service removed",
            status_kind: "offline",
            action_label: None,
        };
    }
    if matches!(phase, ComputerServicePhase::Offline) {
        return TrayStatusProjection {
            status_line: "Offline",
            status_kind: "offline",
            action_label: Some("Go online"),
        };
    }
    if matches!(phase, ComputerServicePhase::Restarting) {
        return TrayStatusProjection {
            status_line: "Restarting computer service",
            status_kind: "attention",
            action_label: None,
        };
    }
    if matches!(phase, ComputerServicePhase::Starting) {
        return TrayStatusProjection {
            status_line: "Starting computer service",
            status_kind: "idle",
            action_label: None,
        };
    }
    if matches!(
        phase,
        ComputerServicePhase::Attention
            | ComputerServicePhase::StartFailed
            | ComputerServicePhase::UpdateDesktop
            | ComputerServicePhase::UpdateComputer
    ) {
        return TrayStatusProjection {
            status_line: "Computer service needs attention",
            status_kind: "attention",
            action_label: Some("Go online"),
        };
    }
    if matches!(holder, DaemonHolder::ExternalCli { .. }) {
        return TrayStatusProjection {
            status_line: "Computer service running via CLI",
            status_kind: if signed_in { "online" } else { "idle" },
            action_label: None,
        };
    }
    if !signed_in {
        return TrayStatusProjection {
            status_line: "Signed out",
            status_kind: "idle",
            action_label: None,
        };
    }
    if local_only {
        return TrayStatusProjection {
            status_line: "Local only",
            status_kind: "idle",
            action_label: Some("Go offline"),
        };
    }
    TrayStatusProjection {
        status_line: "Online",
        status_kind: if matches!(phase, ComputerServicePhase::Degraded) {
            "attention"
        } else {
            "online"
        },
        action_label: Some("Go offline"),
    }
}

/// Inputs driving [`ManagedDaemonMachine`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DaemonEvent {
    /// Initial probe found an already-serving daemon (e.g. external CLI or OS service).
    ExistingHolderDetected { holder: DaemonHolder },
    /// No daemon is serving; start supervising if management is allowed.
    StartRequested { can_manage: bool },
    /// Managed Host daemon process started and answered `Hello`.
    ManagedReady { pid: u64 },
    /// Managed Host daemon subprocess exited unexpectedly (`SIGKILL` / crash, DP-024).
    ManagedExitedUnexpectedly { exit_code: Option<i32> },
    /// External CLI daemon exited; Desktop should take over hosting if management is enabled (DP-003).
    ExternalHolderExited { can_manage: bool },
    /// A planned `PrepareRestart` drain began; keep interruption banners suppressed (DP-023).
    PlannedRestartStarted,
    /// Planned restart completed and the replacement daemon is serving on `new_pid`.
    PlannedRestartCompleted { new_pid: u64 },
    /// Startup failed with recorded `StartupHealth::Failed` count (DP-005).
    StartupFailed { consecutive_failures: u32 },
    /// Degraded daemon capability count changed (DP-006).
    DegradedModulesChanged { count: usize },
    /// Protocol compatibility check reported required update.
    ProtocolMismatch { update_desktop: bool },
    /// User chose "Go offline" (DP-007).
    GoOfflineRequested,
    /// User chose "Go online" (DP-007).
    GoOnlineRequested { can_manage: bool },
    /// User confirmed "Remove Sigo" (DP-007).
    RemoveSigoRequested,
    /// Scheduled restart backoff timer elapsed.
    RestartTimerElapsed,
}

/// Side-effect commands emitted by [`ManagedDaemonMachine`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DaemonAction {
    /// Connect `EnvironmentClient` to the already-serving daemon without spawning a child.
    ConnectExisting,
    /// Spawn the bundled Host daemon child process.
    SpawnManagedDaemon,
    /// Schedule a managed daemon respawn at `at`.
    ScheduleManagedRestart { at: UnixMs, attempt: u32 },
    /// Cancel any pending respawn timer.
    CancelManagedRestart,
    /// Gracefully stop the managed daemon child (or OS service when going offline).
    StopDaemon,
    /// Stop service, remove OS registration, and disable launch-at-login.
    RemoveServiceAndLoginItem,
    /// Display the single transport-reconnecting notice (never local-core-lost, DP-024).
    SetTransportBanner { visible: bool },
}

/// Pure sans-IO state machine governing Host daemon supervision, failover, and lifecycle effects.
#[derive(Debug, Clone)]
pub struct ManagedDaemonMachine {
    backoff: BackoffConfig,
    holder: DaemonHolder,
    phase: ComputerServicePhase,
    degraded_count: usize,
    restart_attempts: u32,
    planned_restart_in_flight: bool,
    transport_banner_visible: bool,
}

impl ManagedDaemonMachine {
    #[must_use]
    pub fn new(backoff: BackoffConfig) -> Self {
        Self {
            backoff,
            holder: DaemonHolder::None,
            phase: ComputerServicePhase::Starting,
            degraded_count: 0,
            restart_attempts: 0,
            planned_restart_in_flight: false,
            transport_banner_visible: false,
        }
    }

    #[must_use]
    pub const fn holder(&self) -> DaemonHolder {
        self.holder
    }

    #[must_use]
    pub const fn phase(&self) -> ComputerServicePhase {
        self.phase
    }

    #[must_use]
    pub const fn degraded_count(&self) -> usize {
        self.degraded_count
    }

    #[must_use]
    pub const fn planned_restart_in_flight(&self) -> bool {
        self.planned_restart_in_flight
    }

    #[must_use]
    pub const fn transport_banner_visible(&self) -> bool {
        self.transport_banner_visible
    }

    /// Applies `event` at logical time `now` and returns ordered commands for the supervisor.
    pub fn transition(
        &mut self,
        event: DaemonEvent,
        now: UnixMs,
        jitter_seed: u32,
    ) -> Vec<DaemonAction> {
        let mut actions = Vec::new();
        match event {
            DaemonEvent::ExistingHolderDetected { holder } => {
                if matches!(holder, DaemonHolder::None) {
                    return actions;
                }
                self.holder = holder;
                self.restart_attempts = 0;
                self.planned_restart_in_flight = false;
                self.phase = self.running_or_degraded();
                actions.push(DaemonAction::CancelManagedRestart);
                if self.transport_banner_visible {
                    self.transport_banner_visible = false;
                    actions.push(DaemonAction::SetTransportBanner { visible: false });
                }
                actions.push(DaemonAction::ConnectExisting);
            }
            DaemonEvent::StartRequested { can_manage } => {
                if matches!(
                    self.phase,
                    ComputerServicePhase::Offline | ComputerServicePhase::Removed
                ) {
                    return actions;
                }
                if !matches!(self.holder, DaemonHolder::None) {
                    return actions;
                }
                self.phase = ComputerServicePhase::Starting;
                if can_manage {
                    actions.push(DaemonAction::SpawnManagedDaemon);
                } else {
                    actions.push(DaemonAction::ConnectExisting);
                }
            }
            DaemonEvent::ManagedReady { pid } => {
                self.holder = DaemonHolder::DesktopManaged { pid };
                self.restart_attempts = 0;
                self.planned_restart_in_flight = false;
                self.phase = self.running_or_degraded();
                actions.push(DaemonAction::CancelManagedRestart);
                if self.transport_banner_visible {
                    self.transport_banner_visible = false;
                    actions.push(DaemonAction::SetTransportBanner { visible: false });
                }
            }
            DaemonEvent::PlannedRestartStarted => {
                if !matches!(self.holder, DaemonHolder::None) {
                    self.planned_restart_in_flight = true;
                    // DP-023: Planned restart shows NO interruption banner and stays Running/Degraded.
                }
            }
            DaemonEvent::PlannedRestartCompleted { new_pid } => {
                self.planned_restart_in_flight = false;
                self.holder = match self.holder {
                    DaemonHolder::ExternalCli { .. } => DaemonHolder::ExternalCli { pid: new_pid },
                    DaemonHolder::SystemService { .. } => {
                        DaemonHolder::SystemService { pid: new_pid }
                    }
                    DaemonHolder::DesktopManaged { .. } | DaemonHolder::None => {
                        DaemonHolder::DesktopManaged { pid: new_pid }
                    }
                };
                self.restart_attempts = 0;
                self.phase = self.running_or_degraded();
                if self.transport_banner_visible {
                    self.transport_banner_visible = false;
                    actions.push(DaemonAction::SetTransportBanner { visible: false });
                }
            }
            DaemonEvent::ManagedExitedUnexpectedly { .. } => {
                if matches!(
                    self.phase,
                    ComputerServicePhase::Offline | ComputerServicePhase::Removed
                ) {
                    self.holder = DaemonHolder::None;
                    return actions;
                }
                if self.planned_restart_in_flight {
                    // During planned restart, old PID exits as replacement takes over; no error banner.
                    return actions;
                }
                self.holder = DaemonHolder::None;
                self.restart_attempts = self.restart_attempts.saturating_add(1).max(1);
                self.phase = ComputerServicePhase::Restarting;
                if !self.transport_banner_visible {
                    self.transport_banner_visible = true;
                    actions.push(DaemonAction::SetTransportBanner { visible: true });
                }
                let delay = self.backoff.delay_ms(self.restart_attempts, jitter_seed);
                let at = now.saturating_add(Duration::from_millis(delay));
                actions.push(DaemonAction::ScheduleManagedRestart {
                    at,
                    attempt: self.restart_attempts,
                });
            }
            DaemonEvent::ExternalHolderExited { can_manage } => {
                if !matches!(self.holder, DaemonHolder::ExternalCli { .. }) {
                    return actions;
                }
                if matches!(
                    self.phase,
                    ComputerServicePhase::Offline | ComputerServicePhase::Removed
                ) {
                    self.holder = DaemonHolder::None;
                    self.planned_restart_in_flight = false;
                    return actions;
                }
                self.holder = DaemonHolder::None;
                self.planned_restart_in_flight = false;
                if can_manage {
                    // DP-003: When external CLI exits, Desktop cleanly takes over hosting.
                    self.phase = ComputerServicePhase::Restarting;
                    if !self.transport_banner_visible {
                        self.transport_banner_visible = true;
                        actions.push(DaemonAction::SetTransportBanner { visible: true });
                    }
                    actions.push(DaemonAction::SpawnManagedDaemon);
                } else {
                    self.phase = ComputerServicePhase::Attention;
                }
            }
            DaemonEvent::RestartTimerElapsed => {
                if matches!(self.phase, ComputerServicePhase::Restarting) {
                    actions.push(DaemonAction::SpawnManagedDaemon);
                }
            }
            DaemonEvent::StartupFailed {
                consecutive_failures,
            } => {
                if matches!(
                    self.phase,
                    ComputerServicePhase::Offline | ComputerServicePhase::Removed
                ) {
                    return actions;
                }
                self.holder = DaemonHolder::None;
                self.phase = if consecutive_failures >= 1 {
                    ComputerServicePhase::StartFailed
                } else {
                    ComputerServicePhase::Attention
                };
                actions.push(DaemonAction::CancelManagedRestart);
            }
            DaemonEvent::DegradedModulesChanged { count } => {
                self.degraded_count = count;
                if matches!(
                    self.phase,
                    ComputerServicePhase::Running | ComputerServicePhase::Degraded
                ) {
                    self.phase = self.running_or_degraded();
                }
            }
            DaemonEvent::ProtocolMismatch { update_desktop } => {
                self.phase = if update_desktop {
                    ComputerServicePhase::UpdateDesktop
                } else {
                    ComputerServicePhase::UpdateComputer
                };
                actions.push(DaemonAction::CancelManagedRestart);
            }
            DaemonEvent::GoOfflineRequested => {
                self.planned_restart_in_flight = false;
                self.holder = DaemonHolder::None;
                self.phase = ComputerServicePhase::Offline;
                actions.push(DaemonAction::CancelManagedRestart);
                if self.transport_banner_visible {
                    self.transport_banner_visible = false;
                    actions.push(DaemonAction::SetTransportBanner { visible: false });
                }
                actions.push(DaemonAction::StopDaemon);
            }
            DaemonEvent::GoOnlineRequested { can_manage } => {
                self.restart_attempts = 0;
                self.planned_restart_in_flight = false;
                self.phase = ComputerServicePhase::Starting;
                if can_manage {
                    actions.push(DaemonAction::SpawnManagedDaemon);
                } else {
                    actions.push(DaemonAction::ConnectExisting);
                }
            }
            DaemonEvent::RemoveSigoRequested => {
                self.planned_restart_in_flight = false;
                self.holder = DaemonHolder::None;
                self.phase = ComputerServicePhase::Removed;
                actions.push(DaemonAction::CancelManagedRestart);
                if self.transport_banner_visible {
                    self.transport_banner_visible = false;
                    actions.push(DaemonAction::SetTransportBanner { visible: false });
                }
                actions.push(DaemonAction::RemoveServiceAndLoginItem);
            }
        }
        actions
    }

    const fn running_or_degraded(&self) -> ComputerServicePhase {
        if self.degraded_count > 0 {
            ComputerServicePhase::Degraded
        } else {
            ComputerServicePhase::Running
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_first_then_desktop_takeover_on_cli_exit() {
        let mut machine = ManagedDaemonMachine::new(BackoffConfig::default());
        let a1 = machine.transition(
            DaemonEvent::ExistingHolderDetected {
                holder: DaemonHolder::ExternalCli { pid: 500 },
            },
            UnixMs(1_000),
            0,
        );
        assert!(a1.contains(&DaemonAction::ConnectExisting));
        assert!(!a1.contains(&DaemonAction::SpawnManagedDaemon));
        assert_eq!(machine.holder(), DaemonHolder::ExternalCli { pid: 500 });
        assert_eq!(
            project_tray_status(machine.holder(), machine.phase(), false, false).status_line,
            "Computer service running via CLI"
        );

        let a2 = machine.transition(
            DaemonEvent::ExternalHolderExited { can_manage: true },
            UnixMs(2_000),
            0,
        );
        assert!(a2.contains(&DaemonAction::SpawnManagedDaemon));
        let _ = machine.transition(DaemonEvent::ManagedReady { pid: 600 }, UnixMs(2_500), 0);
        assert_eq!(machine.holder(), DaemonHolder::DesktopManaged { pid: 600 });
        assert_eq!(machine.phase(), ComputerServicePhase::Running);
        assert!(!machine.transport_banner_visible());
    }

    #[test]
    fn planned_restart_suppresses_transport_banner_and_updates_pid() {
        let mut machine = ManagedDaemonMachine::new(BackoffConfig::default());
        let _ = machine.transition(DaemonEvent::ManagedReady { pid: 100 }, UnixMs(1_000), 0);
        let a1 = machine.transition(DaemonEvent::PlannedRestartStarted, UnixMs(2_000), 0);
        assert_eq!(a1, Vec::<DaemonAction>::new());
        // Old PID exits while planned restart is in flight -> no crash banner or respawn!
        let a2 = machine.transition(
            DaemonEvent::ManagedExitedUnexpectedly { exit_code: Some(0) },
            UnixMs(2_100),
            0,
        );
        assert_eq!(a2, Vec::<DaemonAction>::new());
        assert!(!machine.transport_banner_visible());

        let _ = machine.transition(
            DaemonEvent::PlannedRestartCompleted { new_pid: 200 },
            UnixMs(2_300),
            0,
        );
        assert_eq!(machine.holder(), DaemonHolder::DesktopManaged { pid: 200 });
        assert_eq!(machine.phase(), ComputerServicePhase::Running);
    }

    #[test]
    fn quit_policy_distinguishes_online_managed_vs_signed_out_and_cli() {
        assert_eq!(
            evaluate_quit_policy(
                DaemonHolder::DesktopManaged { pid: 1 },
                true,
                ComputerServicePhase::Running
            ),
            QuitPolicy::RequireConfirmation {
                message: QUIT_ONLINE_CONFIRMATION_MESSAGE
            }
        );
        assert_eq!(
            evaluate_quit_policy(
                DaemonHolder::DesktopManaged { pid: 1 },
                false,
                ComputerServicePhase::Running
            ),
            QuitPolicy::AllowImmediate {
                stop_managed_daemon: true
            }
        );
        assert_eq!(
            evaluate_quit_policy(
                DaemonHolder::ExternalCli { pid: 2 },
                true,
                ComputerServicePhase::Running
            ),
            QuitPolicy::AllowImmediate {
                stop_managed_daemon: false
            }
        );
    }
}
