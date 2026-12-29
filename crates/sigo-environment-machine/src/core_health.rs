//! Pure sans-IO local `herdr-core` reachability, grace period, power, and slow-directory
//! state machine (ADR-0087, `DeskStateCoreLost.dc.html`, DP-001, DP-002, DP-011..014).

use alloc::string::String;
use alloc::vec::Vec;
use core::time::Duration;

use sigo_types::time::UnixMs;

use crate::BackoffConfig;

/// Timing thresholds governing `Connected -> Grace -> Reconnecting -> Warning`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CoreHealthConfig {
    /// Silent grace period before showing the neutral "Reconnecting…" notice (default 3 s).
    pub grace_ms: u64,
    /// Elapsed disconnect duration before escalating to the "Can't reach local core" warning (default 15 s).
    pub warning_ms: u64,
    /// Exponential backoff bounds for active recovery probes.
    pub backoff: BackoffConfig,
}

impl Default for CoreHealthConfig {
    fn default() -> Self {
        Self {
            grace_ms: 3_000,
            warning_ms: 15_000,
            backoff: BackoffConfig {
                initial_ms: 500,
                max_ms: 8_000,
                max_jitter_percent: 20,
            },
        }
    }
}

/// Root cause of a local core disconnect.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CoreDisconnectCause {
    /// Local core socket is unresponsive or stopped.
    CoreUnreachable,
    /// Local core froze (`SIGSTOP` / heartbeat timeout).
    CoreFrozen,
    /// Host daemon transport itself dropped (process isolation).
    HostDaemonUnavailable,
}

/// User-observable local core connection phase matching `DeskStateCoreLost.dc.html`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CoreHealthPhase {
    /// Local core is reachable and healthy.
    Connected,
    /// First launch or scan found no running `herdr-core` instance (`DP-013`).
    NotFound,
    /// Brief silent grace period right after disconnect; UI stays visually unchanged while input is gated.
    Grace {
        since: UnixMs,
        until: UnixMs,
        cause: CoreDisconnectCause,
    },
    /// Neutral "Reconnecting…" banner with active backoff probes.
    Reconnecting {
        since: UnixMs,
        attempt: u32,
        next_retry_at: UnixMs,
        cause: CoreDisconnectCause,
    },
    /// Escalated "Can't reach local core" warning with Retry / Use another socket actions.
    Warning {
        since: UnixMs,
        attempt: u32,
        next_retry_at: UnixMs,
        cause: CoreDisconnectCause,
    },
}

/// [`CoreHealthPhase`] without its times and causes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoreHealthKind {
    Connected,
    NotFound,
    Grace,
    Reconnecting,
    Warning,
}

impl CoreHealthKind {
    /// Stable label matching `DeskStateCoreLost.dc.html` `phase` prop.
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Connected => "connected",
            Self::NotFound => "not_found",
            Self::Grace => "grace",
            Self::Reconnecting => "reconnecting",
            Self::Warning => "warning",
        }
    }
}

impl CoreHealthPhase {
    #[must_use]
    pub const fn kind(&self) -> CoreHealthKind {
        match self {
            Self::Connected => CoreHealthKind::Connected,
            Self::NotFound => CoreHealthKind::NotFound,
            Self::Grace { .. } => CoreHealthKind::Grace,
            Self::Reconnecting { .. } => CoreHealthKind::Reconnecting,
            Self::Warning { .. } => CoreHealthKind::Warning,
        }
    }

    /// Stable label, see [`CoreHealthKind::label`].
    #[must_use]
    pub const fn label(&self) -> &'static str {
        self.kind().label()
    }

    /// Returns `true` when terminal input may be delivered to the local core.
    #[must_use]
    pub const fn input_allowed(&self) -> bool {
        matches!(self, Self::Connected)
    }

    /// Returns `true` when the global core-lost warning banner is displayed.
    #[must_use]
    pub const fn shows_core_lost_warning(&self) -> bool {
        matches!(
            self,
            Self::Warning {
                cause: CoreDisconnectCause::CoreUnreachable | CoreDisconnectCause::CoreFrozen,
                ..
            }
        )
    }

    /// Returns `true` when the neutral transport reconnecting banner is displayed.
    #[must_use]
    pub const fn shows_reconnecting_banner(&self) -> bool {
        matches!(self, Self::Reconnecting { .. })
    }
}

/// Directory projection freshness (orthogonal to core reachability for slow-directory tolerance, DP-002).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DirectorySyncState {
    Fresh,
    Syncing { since: UnixMs },
    Stale,
}

impl DirectorySyncState {
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Fresh => "fresh",
            Self::Syncing { .. } => "syncing",
            Self::Stale => "stale",
        }
    }
}

/// System sleep/wake tracking for the local core probe loop (DP-001).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CorePowerPhase {
    Idle,
    Suspended { since: UnixMs },
    Probing { since: UnixMs },
}

impl CorePowerPhase {
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Suspended { .. } => "suspended",
            Self::Probing { .. } => "probing",
        }
    }
}

/// Events fed into [`CoreHealthMachine::transition`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CoreHealthEvent {
    /// Local core responded to health/directory check.
    CoreReachable,
    /// No local `herdr-core` socket was found on launch or scan.
    CoreNotFound,
    /// Active core connection or heartbeat failed.
    CoreDisconnected { cause: CoreDisconnectCause },
    /// A single directory read (`terminal.list`) timed out while active terminals stay connected (DP-002).
    DirectoryTimeout,
    /// A subsequent directory read or event-stream delta succeeded.
    DirectoryRecovered,
    /// Logical timer tick (grace expiry, retry wakeup, or warning escalation).
    Tick,
    /// User clicked "Retry" or triggered an immediate probe.
    RetryRequested,
    /// OS entered system sleep (`NSWorkspaceWillSleepNotification`).
    SystemSuspended,
    /// OS woke from system sleep (`NSWorkspaceDidWakeNotification`).
    SystemResumed,
    /// User selected a different local core socket ("Use another socket" / Settings).
    CoreSelected { socket: String },
}

/// Side-effect commands emitted by [`CoreHealthMachine::transition`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CoreHealthAction {
    /// Schedule a future probe/timer wakeup at `at`.
    ScheduleProbe { at: UnixMs },
    /// Immediately run a core health probe.
    ProbeNow,
    /// Cancel any pending probe timer.
    CancelProbe,
    /// Forward power state transition to `CoreManagementService/ReportCorePower`.
    ReportPower { suspended: bool },
    /// Append a sanitized structured entry to the connection log (no secrets or terminal content).
    RecordLog {
        stage: &'static str,
        code: &'static str,
    },
}

/// Pure sans-IO state machine for local core health, grace/warning transitions, sleep/wake, and
/// slow-directory isolation.
#[derive(Debug, Clone)]
pub struct CoreHealthMachine {
    config: CoreHealthConfig,
    phase: CoreHealthPhase,
    directory: DirectorySyncState,
    power: CorePowerPhase,
    selected_socket: Option<String>,
    suspended_disconnected: bool,
    consecutive_failures: u32,
}

impl CoreHealthMachine {
    /// Creates a new core-health machine starting in [`CoreHealthPhase::Connected`].
    #[must_use]
    pub fn new(config: CoreHealthConfig) -> Self {
        Self {
            config,
            phase: CoreHealthPhase::Connected,
            directory: DirectorySyncState::Fresh,
            power: CorePowerPhase::Idle,
            selected_socket: None,
            suspended_disconnected: false,
            consecutive_failures: 0,
        }
    }

    #[must_use]
    pub fn phase(&self) -> &CoreHealthPhase {
        &self.phase
    }

    #[must_use]
    pub const fn directory_state(&self) -> DirectorySyncState {
        self.directory
    }

    #[must_use]
    pub const fn power_phase(&self) -> CorePowerPhase {
        self.power
    }

    #[must_use]
    pub fn selected_socket(&self) -> Option<&str> {
        self.selected_socket.as_deref()
    }

    #[must_use]
    pub const fn consecutive_failures(&self) -> u32 {
        self.consecutive_failures
    }

    /// When the next [`CoreHealthEvent::Tick`] is due, or `None` while nothing is scheduled.
    #[must_use]
    pub const fn next_tick_at(&self) -> Option<UnixMs> {
        if matches!(self.power, CorePowerPhase::Suspended { .. }) {
            return None;
        }
        match self.phase {
            CoreHealthPhase::Connected | CoreHealthPhase::NotFound => None,
            CoreHealthPhase::Grace { until, .. } => Some(until),
            CoreHealthPhase::Reconnecting { next_retry_at, .. }
            | CoreHealthPhase::Warning { next_retry_at, .. } => Some(next_retry_at),
        }
    }

    /// Returns `true` when terminal input may be delivered to the local core.
    #[must_use]
    pub const fn input_allowed(&self) -> bool {
        self.phase.input_allowed()
    }

    /// Applies `event` at logical wall time `now` with caller-supplied `jitter_seed`.
    pub fn transition(
        &mut self,
        event: CoreHealthEvent,
        now: UnixMs,
        jitter_seed: u32,
    ) -> Vec<CoreHealthAction> {
        let mut actions = Vec::new();
        match event {
            CoreHealthEvent::SystemSuspended => {
                if !matches!(self.power, CorePowerPhase::Suspended { .. }) {
                    self.power = CorePowerPhase::Suspended { since: now };
                    actions.push(CoreHealthAction::CancelProbe);
                    actions.push(CoreHealthAction::ReportPower { suspended: true });
                    actions.push(CoreHealthAction::RecordLog {
                        stage: "power",
                        code: "power_suspend",
                    });
                }
            }
            CoreHealthEvent::SystemResumed => {
                if matches!(self.power, CorePowerPhase::Suspended { .. }) {
                    self.power = CorePowerPhase::Probing { since: now };
                    self.suspended_disconnected = false;
                    actions.push(CoreHealthAction::ReportPower { suspended: false });
                    actions.push(CoreHealthAction::RecordLog {
                        stage: "power",
                        code: "power_resume",
                    });
                    actions.push(CoreHealthAction::ProbeNow);
                }
            }
            CoreHealthEvent::CoreReachable => {
                let was_unhealthy = !matches!(self.phase, CoreHealthPhase::Connected);
                self.phase = CoreHealthPhase::Connected;
                self.consecutive_failures = 0;
                self.suspended_disconnected = false;
                if matches!(self.power, CorePowerPhase::Probing { .. }) {
                    self.power = CorePowerPhase::Idle;
                }
                actions.push(CoreHealthAction::CancelProbe);
                if was_unhealthy {
                    actions.push(CoreHealthAction::RecordLog {
                        stage: "recovery",
                        code: "core_recovered",
                    });
                }
            }
            CoreHealthEvent::CoreNotFound => {
                if matches!(self.power, CorePowerPhase::Suspended { .. }) {
                    return actions;
                }
                if matches!(
                    self.phase,
                    CoreHealthPhase::Connected | CoreHealthPhase::NotFound
                ) {
                    self.phase = CoreHealthPhase::NotFound;
                    self.consecutive_failures = 0;
                    actions.push(CoreHealthAction::CancelProbe);
                    actions.push(CoreHealthAction::RecordLog {
                        stage: "discovery",
                        code: "core_not_found",
                    });
                }
            }
            CoreHealthEvent::DirectoryTimeout => {
                // DP-002: A slow directory read timeout MUST NOT transition out of Connected or
                // disable terminal input; it marks directory freshness as Syncing only.
                if !matches!(self.directory, DirectorySyncState::Syncing { .. }) {
                    self.directory = DirectorySyncState::Syncing { since: now };
                    actions.push(CoreHealthAction::RecordLog {
                        stage: "rpc",
                        code: "directory_timeout",
                    });
                }
            }
            CoreHealthEvent::DirectoryRecovered => {
                if !matches!(self.directory, DirectorySyncState::Fresh) {
                    self.directory = DirectorySyncState::Fresh;
                    actions.push(CoreHealthAction::RecordLog {
                        stage: "rpc",
                        code: "directory_synced",
                    });
                }
            }
            CoreHealthEvent::CoreDisconnected { cause } => {
                // DP-001: Failures observed while suspended do not count toward failure streaks or
                // escalate banners.
                if matches!(self.power, CorePowerPhase::Suspended { .. }) {
                    self.suspended_disconnected = true;
                    return actions;
                }
                if matches!(self.power, CorePowerPhase::Probing { .. }) {
                    self.power = CorePowerPhase::Idle;
                }
                match &self.phase {
                    CoreHealthPhase::Connected | CoreHealthPhase::NotFound => {
                        let until = now.saturating_add(Duration::from_millis(self.config.grace_ms));
                        self.phase = CoreHealthPhase::Grace {
                            since: now,
                            until,
                            cause,
                        };
                        self.consecutive_failures = 1;
                        actions.push(CoreHealthAction::RecordLog {
                            stage: "close",
                            code: cause_code(cause),
                        });
                        if self.config.grace_ms == 0 {
                            self.escalate_from_grace(now, cause, now, jitter_seed, &mut actions);
                        } else {
                            actions.push(CoreHealthAction::ScheduleProbe { at: until });
                        }
                    }
                    CoreHealthPhase::Grace { since, until, .. } => {
                        let since = *since;
                        if now >= *until {
                            self.escalate_from_grace(since, cause, now, jitter_seed, &mut actions);
                        }
                    }
                    CoreHealthPhase::Reconnecting { since, attempt, .. }
                    | CoreHealthPhase::Warning { since, attempt, .. } => {
                        let since = *since;
                        let next_attempt = attempt.saturating_add(1).max(1);
                        self.consecutive_failures = next_attempt;
                        self.schedule_or_warn(
                            since,
                            next_attempt,
                            cause,
                            now,
                            jitter_seed,
                            &mut actions,
                        );
                    }
                }
            }
            CoreHealthEvent::Tick => {
                if matches!(self.power, CorePowerPhase::Suspended { .. }) {
                    return actions;
                }
                match self.phase.clone() {
                    CoreHealthPhase::Grace {
                        since,
                        until,
                        cause,
                    } => {
                        if now >= until {
                            self.escalate_from_grace(since, cause, now, jitter_seed, &mut actions);
                        }
                    }
                    CoreHealthPhase::Reconnecting {
                        since,
                        attempt,
                        next_retry_at,
                        cause,
                    } => {
                        if now >= next_retry_at {
                            let next_attempt = attempt.saturating_add(1).max(1);
                            self.consecutive_failures = next_attempt;
                            actions.push(CoreHealthAction::ProbeNow);
                            self.schedule_or_warn(
                                since,
                                next_attempt,
                                cause,
                                now,
                                jitter_seed,
                                &mut actions,
                            );
                        }
                    }
                    CoreHealthPhase::Warning {
                        since,
                        attempt,
                        next_retry_at,
                        cause,
                    } => {
                        if now >= next_retry_at {
                            let next_attempt = attempt.saturating_add(1).max(1);
                            self.consecutive_failures = next_attempt;
                            let delay = self.config.backoff.delay_ms(next_attempt, jitter_seed);
                            let next = now.saturating_add(Duration::from_millis(delay));
                            self.phase = CoreHealthPhase::Warning {
                                since,
                                attempt: next_attempt,
                                next_retry_at: next,
                                cause,
                            };
                            actions.push(CoreHealthAction::ProbeNow);
                            actions.push(CoreHealthAction::ScheduleProbe { at: next });
                        }
                    }
                    CoreHealthPhase::Connected | CoreHealthPhase::NotFound => {}
                }
            }
            CoreHealthEvent::RetryRequested => {
                if matches!(self.power, CorePowerPhase::Suspended { .. }) {
                    return actions;
                }
                actions.push(CoreHealthAction::CancelProbe);
                actions.push(CoreHealthAction::ProbeNow);
                actions.push(CoreHealthAction::RecordLog {
                    stage: "recovery",
                    code: "manual_retry",
                });
            }
            CoreHealthEvent::CoreSelected { socket } => {
                self.selected_socket = Some(socket);
                if !matches!(self.power, CorePowerPhase::Suspended { .. }) {
                    actions.push(CoreHealthAction::CancelProbe);
                    actions.push(CoreHealthAction::ProbeNow);
                }
                actions.push(CoreHealthAction::RecordLog {
                    stage: "selection",
                    code: "core_selected",
                });
            }
        }
        actions
    }

    fn escalate_from_grace(
        &mut self,
        since: UnixMs,
        cause: CoreDisconnectCause,
        now: UnixMs,
        jitter_seed: u32,
        actions: &mut Vec<CoreHealthAction>,
    ) {
        let attempt = self.consecutive_failures.max(1);
        self.schedule_or_warn(since, attempt, cause, now, jitter_seed, actions);
    }

    fn schedule_or_warn(
        &mut self,
        since: UnixMs,
        attempt: u32,
        cause: CoreDisconnectCause,
        now: UnixMs,
        jitter_seed: u32,
        actions: &mut Vec<CoreHealthAction>,
    ) {
        let delay = self.config.backoff.delay_ms(attempt, jitter_seed);
        let next_retry_at = now.saturating_add(Duration::from_millis(delay));
        let elapsed_ms = now.saturating_duration_since(since).as_millis();
        // Host daemon transport loss uses the single neutral reconnecting banner and never
        // misreports local core lost (DP-024).
        let should_warn = cause != CoreDisconnectCause::HostDaemonUnavailable
            && elapsed_ms >= u128::from(self.config.warning_ms);
        if should_warn {
            self.phase = CoreHealthPhase::Warning {
                since,
                attempt,
                next_retry_at,
                cause,
            };
        } else {
            self.phase = CoreHealthPhase::Reconnecting {
                since,
                attempt,
                next_retry_at,
                cause,
            };
        }
        actions.push(CoreHealthAction::ScheduleProbe { at: next_retry_at });
    }
}

const fn cause_code(cause: CoreDisconnectCause) -> &'static str {
    match cause {
        CoreDisconnectCause::CoreUnreachable => "core_unreachable",
        CoreDisconnectCause::CoreFrozen => "core_frozen",
        CoreDisconnectCause::HostDaemonUnavailable => "host_daemon_unavailable",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grace_progresses_to_reconnecting_then_warning_and_clears_on_recovery() {
        let mut machine = CoreHealthMachine::new(CoreHealthConfig::default());
        let t0 = UnixMs(10_000);
        assert!(machine.input_allowed());

        // Disconnect enters Grace (3s silent period) and gates input immediately.
        let a1 = machine.transition(
            CoreHealthEvent::CoreDisconnected {
                cause: CoreDisconnectCause::CoreUnreachable,
            },
            t0,
            0,
        );
        assert_eq!(machine.phase().label(), "grace");
        assert!(!machine.input_allowed());
        assert!(a1.contains(&CoreHealthAction::ScheduleProbe { at: UnixMs(13_000) }));

        // After 3s -> Reconnecting.
        let _ = machine.transition(CoreHealthEvent::Tick, UnixMs(13_000), 0);
        assert_eq!(machine.phase().label(), "reconnecting");
        assert!(machine.phase().shows_reconnecting_banner());
        assert!(!machine.phase().shows_core_lost_warning());

        // After 15s total elapsed -> Warning ("Can't reach local core").
        let _ = machine.transition(CoreHealthEvent::Tick, UnixMs(26_000), 0);
        assert_eq!(machine.phase().label(), "warning");
        assert!(machine.phase().shows_core_lost_warning());

        // Recovery clears immediately.
        let a_rec = machine.transition(CoreHealthEvent::CoreReachable, UnixMs(27_000), 0);
        assert_eq!(machine.phase(), &CoreHealthPhase::Connected);
        assert!(machine.input_allowed());
        assert_eq!(machine.consecutive_failures(), 0);
        assert!(a_rec.contains(&CoreHealthAction::CancelProbe));
    }

    #[test]
    fn slow_directory_timeout_keeps_connected_and_input_allowed() {
        let mut machine = CoreHealthMachine::new(CoreHealthConfig::default());
        let _ = machine.transition(CoreHealthEvent::DirectoryTimeout, UnixMs(1_000), 0);
        assert_eq!(machine.phase(), &CoreHealthPhase::Connected);
        assert!(machine.input_allowed());
        assert!(!machine.phase().shows_core_lost_warning());
        assert_eq!(machine.directory_state().label(), "syncing");

        let _ = machine.transition(CoreHealthEvent::DirectoryRecovered, UnixMs(5_000), 0);
        assert_eq!(machine.directory_state(), DirectorySyncState::Fresh);
    }

    #[test]
    fn sleep_does_not_count_as_failure_and_wake_probes_immediately() {
        let mut machine = CoreHealthMachine::new(CoreHealthConfig::default());
        let a_sleep = machine.transition(CoreHealthEvent::SystemSuspended, UnixMs(1_000), 0);
        assert!(a_sleep.contains(&CoreHealthAction::ReportPower { suspended: true }));
        assert_eq!(machine.power_phase().label(), "suspended");

        // Disconnects and ticks during sleep never increment failures or show warning.
        for step in 1..=10 {
            let _ = machine.transition(
                CoreHealthEvent::CoreDisconnected {
                    cause: CoreDisconnectCause::CoreFrozen,
                },
                UnixMs(1_000 + step * 5_000),
                u32::try_from(step).unwrap(),
            );
            let _ = machine.transition(CoreHealthEvent::Tick, UnixMs(1_000 + step * 5_000), 0);
        }
        assert_eq!(machine.consecutive_failures(), 0);
        assert_eq!(machine.phase(), &CoreHealthPhase::Connected);

        let a_wake = machine.transition(CoreHealthEvent::SystemResumed, UnixMs(60_000), 0);
        assert!(a_wake.contains(&CoreHealthAction::ReportPower { suspended: false }));
        assert!(a_wake.contains(&CoreHealthAction::ProbeNow));
        assert_eq!(machine.power_phase().label(), "probing");
    }

    #[test]
    fn host_daemon_unavailable_never_escalates_to_core_lost_warning() {
        let mut machine = CoreHealthMachine::new(CoreHealthConfig::default());
        let _ = machine.transition(
            CoreHealthEvent::CoreDisconnected {
                cause: CoreDisconnectCause::HostDaemonUnavailable,
            },
            UnixMs(1_000),
            0,
        );
        let _ = machine.transition(CoreHealthEvent::Tick, UnixMs(5_000), 0);
        let _ = machine.transition(
            CoreHealthEvent::CoreDisconnected {
                cause: CoreDisconnectCause::HostDaemonUnavailable,
            },
            UnixMs(60_000),
            0,
        );
        assert!(!machine.phase().shows_core_lost_warning());
        assert!(machine.phase().shows_reconnecting_banner());
    }

    #[test]
    fn ticks_alone_never_turn_a_lost_host_daemon_into_a_lost_core() {
        let mut machine = CoreHealthMachine::new(CoreHealthConfig::default());
        let _ = machine.transition(
            CoreHealthEvent::CoreDisconnected {
                cause: CoreDisconnectCause::HostDaemonUnavailable,
            },
            UnixMs(1_000),
            0,
        );
        for at in (5_000..200_000).step_by(5_000) {
            let _ = machine.transition(CoreHealthEvent::Tick, UnixMs(at), 0);
        }
        assert_eq!(machine.phase().label(), "reconnecting");
    }
}
