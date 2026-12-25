//! Sans-IO connection and reconnect state machine for Sigo Desktop environments (ADR-0087).
//!
//! Pure synchronous transitions with time (`UnixMs`) and jitter passed as explicit arguments so
//! reconnect schedules, silent daemon restart recovery, and disconnect lifecycles are fully
//! deterministic and property-testable without I/O or an async runtime.

// Sans-IO by construction: import from `core` and `alloc`; I/O, threads and clocks belong to the
// client crate that drives this machine (ADR-0087 section 10, ADR-0097 section 8).
#![cfg_attr(not(test), no_std)]

extern crate alloc;

pub mod convergence;
pub mod core_health;
pub mod daemon;
pub mod login_item;

use alloc::string::String;
use alloc::vec::Vec;
use core::time::Duration;

use sigo_types::time::UnixMs;

pub use crate::convergence::{
    Convergence, HostActivity, HostDaemonObservation, ServingDaemon, decide_convergence,
};
pub use crate::core_health::{
    CoreDisconnectCause, CoreHealthAction, CoreHealthConfig, CoreHealthEvent, CoreHealthKind,
    CoreHealthMachine, CoreHealthPhase, CorePowerPhase, DirectorySyncState,
};
pub use crate::daemon::{
    ComputerServicePhase, DaemonAction, DaemonEvent, DaemonHolder, ManagedDaemonMachine,
    QUIT_ONLINE_CONFIRMATION_MESSAGE, QuitPolicy, TrayStatusProjection, evaluate_quit_policy,
    project_tray_status,
};
pub use crate::login_item::{LoginItemMachine, LoginItemPolicy};

/// Reason an environment connection was lost, rejected, or closed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DisconnectReason {
    /// Local Unix socket does not exist yet (Host daemon not running or restarting).
    SocketMissing,
    /// Underlying transport closed or failed during I/O.
    TransportClosed,
    /// Daemon protocol version is incompatible and requires an update.
    ProtocolMismatch,
    /// Access or socket ownership check failed.
    PermissionDenied,
    /// Daemon signaled or underwent a planned restart.
    Restarting,
    /// Caller explicitly requested disconnect.
    Manual,
}

impl DisconnectReason {
    /// Returns `true` when the machine should schedule an automatic reconnect attempt.
    #[must_use]
    pub const fn is_retryable(self) -> bool {
        matches!(
            self,
            Self::SocketMissing | Self::TransportClosed | Self::Restarting
        )
    }
}

/// Deterministic exponential backoff configuration for reconnect scheduling.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BackoffConfig {
    /// Initial retry delay in milliseconds (clamped to >= 1 ms).
    pub initial_ms: u64,
    /// Maximum retry delay in milliseconds (clamped to >= `initial_ms`).
    pub max_ms: u64,
    /// Maximum additive jitter percentage in `[0, 50]` applied using caller-provided entropy.
    pub max_jitter_percent: u8,
}

impl Default for BackoffConfig {
    fn default() -> Self {
        Self {
            initial_ms: 150,
            max_ms: 5_000,
            max_jitter_percent: 20,
        }
    }
}

impl BackoffConfig {
    /// Computes the bounded reconnect delay for 1-based `attempt` using caller-supplied `jitter_seed`.
    #[must_use]
    pub fn delay_ms(&self, attempt: u32, jitter_seed: u32) -> u64 {
        let initial = self.initial_ms.max(1);
        let max_ms = self.max_ms.max(initial);
        let shift = attempt.saturating_sub(1).min(30);
        let multiplier = 1_u64.checked_shl(shift).unwrap_or(u64::MAX);
        let base = initial.saturating_mul(multiplier).min(max_ms);
        let jitter_pct = u64::from(self.max_jitter_percent.min(50));
        if jitter_pct == 0 || base >= max_ms {
            return base;
        }
        let max_jitter = base.saturating_mul(jitter_pct) / 100;
        if max_jitter == 0 {
            return base;
        }
        let jitter = u64::from(jitter_seed) % (max_jitter.saturating_add(1));
        base.saturating_add(jitter).min(max_ms)
    }
}

/// Observable connection lifecycle state for one Environment transport.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConnectionState {
    /// Idle and not attempting to connect.
    Disconnected,
    /// Opening the underlying transport (e.g. local Unix socket mux).
    Connecting { attempt: u32 },
    /// Transport is open; waiting for `EnvironmentService/Hello` negotiation.
    Handshaking { attempt: u32 },
    /// Connected and negotiated with the Host daemon.
    Connected {
        /// Monotonic connection generation incremented on every successful handshake.
        generation: u64,
        /// Remote/local Host daemon PID reported by `Hello`.
        daemon_pid: u64,
        /// Environment identifier reported by `Hello`.
        environment_id: String,
        /// Negotiated protocol version.
        protocol_version: u32,
    },
    /// Waiting for backoff timer before opening the next transport attempt.
    Reconnecting {
        attempt: u32,
        next_retry_at: UnixMs,
        reason: DisconnectReason,
        /// `true` when recovering from an established session (silent reconnect semantics).
        was_connected: bool,
    },
    /// Terminal non-retryable failure (permission denied or protocol mismatch).
    Failed { reason: DisconnectReason },
}

impl ConnectionState {
    /// Returns a stable machine-readable status label for view models.
    #[must_use]
    pub const fn label(&self) -> &'static str {
        match self {
            Self::Disconnected => "disconnected",
            Self::Connecting { .. } => "connecting",
            Self::Handshaking { .. } => "handshaking",
            Self::Connected { .. } => "connected",
            Self::Reconnecting { .. } => "reconnecting",
            Self::Failed { .. } => "failed",
        }
    }

    /// Returns `true` when the environment session is ready for RPC and terminal streams.
    #[must_use]
    pub const fn is_connected(&self) -> bool {
        matches!(self, Self::Connected { .. })
    }
}

/// Input events driven into [`EnvironmentMachine::transition`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConnectionEvent {
    /// Start connecting (or immediately retry if disconnected/failed/reconnecting).
    ConnectRequested,
    /// Underlying transport opened; ready to send `Hello`.
    TransportOpened,
    /// `EnvironmentService/Hello` succeeded.
    HelloAccepted {
        daemon_pid: u64,
        environment_id: String,
        protocol_version: u32,
    },
    /// `EnvironmentService/Hello` or transport open failed.
    ConnectFailed { reason: DisconnectReason },
    /// The connection's Secure channel closed (peer gone, Host daemon restarted, or a failed
    /// liveness probe closed it). A call error is never this event (ADR-0095).
    ChannelClosed { reason: DisconnectReason },
    /// Scheduled reconnect backoff timer expired.
    RetryTimerElapsed,
    /// Host daemon initiated a planned seamless restart / upgrade drain (`PrepareRestart`).
    PlannedRestartStarted { target_pid: Option<u64> },
    /// Host OS entered system sleep; suspend failure counting and retry timers.
    SystemSuspended,
    /// Host OS woke from system sleep; trigger immediate health check or reconnect.
    SystemResumed,
    /// Caller requested clean shutdown.
    DisconnectRequested,
}

/// Side-effect commands emitted by [`EnvironmentMachine::transition`] for the Layer 3 driver.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConnectionAction {
    /// Open a fresh transport connection for `attempt`.
    OpenTransport { attempt: u32 },
    /// Send `EnvironmentService/Hello` on the opened transport.
    SendHello,
    /// Schedule a retry wakeup at `at` for `attempt`.
    ScheduleRetry { at: UnixMs, attempt: u32 },
    /// Cancel any pending retry timer.
    CancelRetry,
    /// Close the active transport, if any.
    CloseTransport,
    /// Forward power state change to `CoreManagementService/ReportCorePower`.
    ReportPower { suspended: bool },
    /// Run an immediate liveness probe (`Ping` / `Diagnostics`) on an existing connection.
    ProbeHealth,
    /// Notify observers that the environment reached `Connected`.
    NotifyConnected {
        generation: u64,
        daemon_pid: u64,
        environment_id: String,
        reconnected: bool,
    },
    /// Notify observers that the environment left `Connected` or failed.
    NotifyDisconnected {
        reason: DisconnectReason,
        will_retry: bool,
    },
}

/// Pure sans-IO state machine governing one Environment connection lifecycle.
#[derive(Debug, Clone)]
pub struct EnvironmentMachine {
    config: BackoffConfig,
    state: ConnectionState,
    generation: u64,
    ever_connected: bool,
    planned_restart: bool,
    power_suspended: bool,
    consecutive_failures: u32,
    /// How often the peer refused this version since the last successful `Hello`.
    version_refusals: u32,
}

impl EnvironmentMachine {
    /// Creates a new machine in [`ConnectionState::Disconnected`].
    #[must_use]
    pub fn new(config: BackoffConfig) -> Self {
        Self {
            config,
            state: ConnectionState::Disconnected,
            generation: 0,
            ever_connected: false,
            planned_restart: false,
            power_suspended: false,
            consecutive_failures: 0,
            version_refusals: 0,
        }
    }

    /// Returns the current lifecycle state.
    #[must_use]
    pub fn state(&self) -> &ConnectionState {
        &self.state
    }

    /// Returns the monotonic generation count of completed handshakes.
    #[must_use]
    pub const fn generation(&self) -> u64 {
        self.generation
    }

    /// Returns `true` while draining across a planned seamless daemon restart (`DP-023`).
    #[must_use]
    pub const fn is_planned_restart(&self) -> bool {
        self.planned_restart
    }

    /// Returns `true` while the host OS is suspended (`DP-001`).
    #[must_use]
    pub const fn is_power_suspended(&self) -> bool {
        self.power_suspended
    }

    /// Returns consecutive transport/handshake failures since the last successful `Hello`.
    #[must_use]
    pub const fn consecutive_failures(&self) -> u32 {
        self.consecutive_failures
    }

    /// Returns `true` when user-visible disconnect notices should be suppressed (planned restart
    /// drain or OS sleep).
    #[must_use]
    pub const fn suppress_interruption_notice(&self) -> bool {
        self.planned_restart || self.power_suspended
    }

    /// Applies [`ConnectionEvent::ChannelClosed`] only when the active connected generation
    /// still matches `generation`, ignoring results reported by a retired connection generation.
    pub fn channel_closed_for_generation(
        &mut self,
        generation: u64,
        reason: DisconnectReason,
        now: UnixMs,
        jitter_seed: u32,
    ) -> Vec<ConnectionAction> {
        if matches!(
            self.state,
            ConnectionState::Connected {
                generation: active,
                ..
            } if active == generation
        ) {
            self.transition(ConnectionEvent::ChannelClosed { reason }, now, jitter_seed)
        } else {
            Vec::new()
        }
    }

    /// Applies `event` at logical wall time `now` with caller-supplied `jitter_seed` and returns
    /// the ordered list of driver actions to execute.
    pub fn transition(
        &mut self,
        event: ConnectionEvent,
        now: UnixMs,
        jitter_seed: u32,
    ) -> Vec<ConnectionAction> {
        let mut actions = Vec::new();
        match event {
            ConnectionEvent::ConnectRequested => match &self.state {
                // Suspended systems do not open transports; `SystemResumed` drives recovery.
                _ if self.power_suspended => {}
                ConnectionState::Disconnected | ConnectionState::Failed { .. } => {
                    self.state = ConnectionState::Connecting { attempt: 1 };
                    actions.push(ConnectionAction::OpenTransport { attempt: 1 });
                }
                ConnectionState::Reconnecting { attempt, .. } => {
                    let next = (*attempt).max(1);
                    self.state = ConnectionState::Connecting { attempt: next };
                    actions.push(ConnectionAction::CancelRetry);
                    actions.push(ConnectionAction::OpenTransport { attempt: next });
                }
                ConnectionState::Connecting { .. }
                | ConnectionState::Handshaking { .. }
                | ConnectionState::Connected { .. } => {}
            },
            ConnectionEvent::TransportOpened => {
                if let ConnectionState::Connecting { attempt } = self.state {
                    self.state = ConnectionState::Handshaking { attempt };
                    actions.push(ConnectionAction::SendHello);
                }
            }
            ConnectionEvent::HelloAccepted {
                daemon_pid,
                environment_id,
                protocol_version,
            } => {
                if matches!(self.state, ConnectionState::Handshaking { .. }) {
                    self.generation = self.generation.saturating_add(1);
                    let reconnected = self.ever_connected;
                    self.ever_connected = true;
                    self.planned_restart = false;
                    self.consecutive_failures = 0;
                    self.version_refusals = 0;
                    let generation = self.generation;
                    self.state = ConnectionState::Connected {
                        generation,
                        daemon_pid,
                        environment_id: environment_id.clone(),
                        protocol_version,
                    };
                    actions.push(ConnectionAction::CancelRetry);
                    actions.push(ConnectionAction::NotifyConnected {
                        generation,
                        daemon_pid,
                        environment_id,
                        reconnected,
                    });
                }
            }
            ConnectionEvent::ConnectFailed { reason } => match self.state {
                ConnectionState::Connecting { attempt }
                | ConnectionState::Handshaking { attempt } => {
                    if matches!(self.state, ConnectionState::Handshaking { .. }) {
                        actions.push(ConnectionAction::CloseTransport);
                    }
                    self.handle_failure(attempt, reason, false, now, jitter_seed, &mut actions);
                }
                ConnectionState::Disconnected
                | ConnectionState::Connected { .. }
                | ConnectionState::Reconnecting { .. }
                | ConnectionState::Failed { .. } => {}
            },
            ConnectionEvent::ChannelClosed { reason } => match self.state {
                ConnectionState::Connected { .. } => {
                    actions.push(ConnectionAction::CloseTransport);
                    self.handle_failure(0, reason, true, now, jitter_seed, &mut actions);
                }
                ConnectionState::Handshaking { attempt } => {
                    actions.push(ConnectionAction::CloseTransport);
                    self.handle_failure(attempt, reason, false, now, jitter_seed, &mut actions);
                }
                ConnectionState::Connecting { attempt } => {
                    self.handle_failure(attempt, reason, false, now, jitter_seed, &mut actions);
                }
                // The peer that refused this version is gone, so it may come back updated. Each
                // refusal waits longer, for a peer that hangs up right after it refuses.
                ConnectionState::Failed {
                    reason: DisconnectReason::ProtocolMismatch,
                } => {
                    let attempt = self.version_refusals;
                    self.handle_failure(attempt, reason, false, now, jitter_seed, &mut actions);
                }
                ConnectionState::Disconnected
                | ConnectionState::Reconnecting { .. }
                | ConnectionState::Failed { .. } => {}
            },
            ConnectionEvent::RetryTimerElapsed => {
                if !self.power_suspended
                    && let ConnectionState::Reconnecting { attempt, .. } = self.state
                {
                    self.state = ConnectionState::Connecting { attempt };
                    actions.push(ConnectionAction::OpenTransport { attempt });
                }
            }
            ConnectionEvent::PlannedRestartStarted { .. } => match self.state {
                ConnectionState::Connected { .. } => {
                    self.planned_restart = true;
                    actions.push(ConnectionAction::CloseTransport);
                    let delay = Duration::from_millis(self.config.delay_ms(1, jitter_seed));
                    let next_retry_at = now.saturating_add(delay);
                    self.state = ConnectionState::Reconnecting {
                        attempt: 1,
                        next_retry_at,
                        reason: DisconnectReason::Restarting,
                        was_connected: true,
                    };
                    actions.push(ConnectionAction::NotifyDisconnected {
                        reason: DisconnectReason::Restarting,
                        will_retry: true,
                    });
                    if !self.power_suspended {
                        actions.push(ConnectionAction::ScheduleRetry {
                            at: next_retry_at,
                            attempt: 1,
                        });
                    }
                }
                ConnectionState::Reconnecting { .. } => {
                    self.planned_restart = true;
                }
                ConnectionState::Disconnected
                | ConnectionState::Connecting { .. }
                | ConnectionState::Handshaking { .. }
                | ConnectionState::Failed { .. } => {}
            },
            ConnectionEvent::SystemSuspended => {
                if !self.power_suspended {
                    self.power_suspended = true;
                    match &self.state {
                        ConnectionState::Connecting { attempt }
                        | ConnectionState::Handshaking { attempt } => {
                            let attempt = (*attempt).max(1);
                            actions.push(ConnectionAction::CloseTransport);
                            self.state = ConnectionState::Reconnecting {
                                attempt,
                                next_retry_at: now,
                                reason: DisconnectReason::TransportClosed,
                                was_connected: self.ever_connected,
                            };
                        }
                        ConnectionState::Reconnecting { .. } => {
                            actions.push(ConnectionAction::CancelRetry);
                        }
                        ConnectionState::Disconnected
                        | ConnectionState::Connected { .. }
                        | ConnectionState::Failed { .. } => {}
                    }
                    actions.push(ConnectionAction::ReportPower { suspended: true });
                }
            }
            ConnectionEvent::SystemResumed => {
                if self.power_suspended {
                    self.power_suspended = false;
                    actions.push(ConnectionAction::ReportPower { suspended: false });
                    match self.state {
                        ConnectionState::Connected { .. } => {
                            actions.push(ConnectionAction::ProbeHealth);
                        }
                        ConnectionState::Reconnecting { .. } => {
                            self.state = ConnectionState::Connecting { attempt: 1 };
                            actions.push(ConnectionAction::CancelRetry);
                            actions.push(ConnectionAction::OpenTransport { attempt: 1 });
                        }
                        ConnectionState::Disconnected
                        | ConnectionState::Connecting { .. }
                        | ConnectionState::Handshaking { .. }
                        | ConnectionState::Failed { .. } => {}
                    }
                }
            }
            ConnectionEvent::DisconnectRequested => {
                let was_active = matches!(
                    self.state,
                    ConnectionState::Connected { .. } | ConnectionState::Handshaking { .. }
                );
                let had_retry = matches!(self.state, ConnectionState::Reconnecting { .. });
                self.planned_restart = false;
                if had_retry {
                    actions.push(ConnectionAction::CancelRetry);
                }
                if was_active {
                    actions.push(ConnectionAction::CloseTransport);
                }
                if !matches!(self.state, ConnectionState::Disconnected) {
                    self.state = ConnectionState::Disconnected;
                    actions.push(ConnectionAction::NotifyDisconnected {
                        reason: DisconnectReason::Manual,
                        will_retry: false,
                    });
                }
            }
        }
        actions
    }

    fn handle_failure(
        &mut self,
        previous_attempt: u32,
        reason: DisconnectReason,
        was_connected: bool,
        now: UnixMs,
        jitter_seed: u32,
        actions: &mut Vec<ConnectionAction>,
    ) {
        if reason == DisconnectReason::Manual {
            self.planned_restart = false;
            self.state = ConnectionState::Disconnected;
            actions.push(ConnectionAction::NotifyDisconnected {
                reason,
                will_retry: false,
            });
            return;
        }
        if reason == DisconnectReason::ProtocolMismatch {
            self.version_refusals = self.version_refusals.saturating_add(1);
        }
        if !reason.is_retryable() {
            self.planned_restart = false;
            self.state = ConnectionState::Failed { reason };
            actions.push(ConnectionAction::NotifyDisconnected {
                reason,
                will_retry: false,
            });
            return;
        }
        if !self.power_suspended && !self.planned_restart {
            self.consecutive_failures = self.consecutive_failures.saturating_add(1);
        }
        let next_attempt = if self.power_suspended {
            previous_attempt.max(1)
        } else {
            previous_attempt.saturating_add(1).max(1)
        };
        let delay = Duration::from_millis(self.config.delay_ms(next_attempt, jitter_seed));
        let next_retry_at = now.saturating_add(delay);
        let effective_reason = if self.planned_restart {
            DisconnectReason::Restarting
        } else {
            reason
        };
        self.state = ConnectionState::Reconnecting {
            attempt: next_attempt,
            next_retry_at,
            reason: effective_reason,
            was_connected,
        };
        actions.push(ConnectionAction::NotifyDisconnected {
            reason: effective_reason,
            will_retry: true,
        });
        if !self.power_suspended {
            actions.push(ConnectionAction::ScheduleRetry {
                at: next_retry_at,
                attempt: next_attempt,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    #[test]
    fn connect_handshake_and_silent_reconnect_increment_generation() {
        let mut machine = EnvironmentMachine::new(BackoffConfig {
            initial_ms: 100,
            max_ms: 1_000,
            max_jitter_percent: 0,
        });
        let t0 = UnixMs(1_000);

        let a1 = machine.transition(ConnectionEvent::ConnectRequested, t0, 0);
        assert_eq!(a1, vec![ConnectionAction::OpenTransport { attempt: 1 }]);
        assert_eq!(machine.state(), &ConnectionState::Connecting { attempt: 1 });

        let a2 = machine.transition(ConnectionEvent::TransportOpened, t0, 0);
        assert_eq!(a2, vec![ConnectionAction::SendHello]);
        assert_eq!(
            machine.state(),
            &ConnectionState::Handshaking { attempt: 1 }
        );

        let a3 = machine.transition(
            ConnectionEvent::HelloAccepted {
                daemon_pid: 101,
                environment_id: String::from("env-local"),
                protocol_version: 1,
            },
            UnixMs(1_050),
            0,
        );
        assert_eq!(
            a3,
            vec![
                ConnectionAction::CancelRetry,
                ConnectionAction::NotifyConnected {
                    generation: 1,
                    daemon_pid: 101,
                    environment_id: String::from("env-local"),
                    reconnected: false,
                },
            ]
        );
        assert!(machine.state().is_connected());

        // Daemon restarts: transport drops -> schedules retry at t + 100ms.
        let a4 = machine.transition(
            ConnectionEvent::ChannelClosed {
                reason: DisconnectReason::TransportClosed,
            },
            UnixMs(2_000),
            0,
        );
        assert_eq!(
            a4,
            vec![
                ConnectionAction::CloseTransport,
                ConnectionAction::NotifyDisconnected {
                    reason: DisconnectReason::TransportClosed,
                    will_retry: true,
                },
                ConnectionAction::ScheduleRetry {
                    at: UnixMs(2_100),
                    attempt: 1,
                },
            ]
        );

        let a5 = machine.transition(ConnectionEvent::RetryTimerElapsed, UnixMs(2_100), 0);
        assert_eq!(a5, vec![ConnectionAction::OpenTransport { attempt: 1 }]);
        let _ = machine.transition(ConnectionEvent::TransportOpened, UnixMs(2_110), 0);
        let a6 = machine.transition(
            ConnectionEvent::HelloAccepted {
                daemon_pid: 202,
                environment_id: String::from("env-local"),
                protocol_version: 1,
            },
            UnixMs(2_120),
            0,
        );
        assert_eq!(
            a6,
            vec![
                ConnectionAction::CancelRetry,
                ConnectionAction::NotifyConnected {
                    generation: 2,
                    daemon_pid: 202,
                    environment_id: String::from("env-local"),
                    reconnected: true,
                },
            ]
        );
    }

    #[test]
    fn non_retryable_failure_stops_without_scheduling_retry() {
        let mut machine = EnvironmentMachine::new(BackoffConfig::default());
        let _ = machine.transition(ConnectionEvent::ConnectRequested, UnixMs(0), 0);
        let actions = machine.transition(
            ConnectionEvent::ConnectFailed {
                reason: DisconnectReason::PermissionDenied,
            },
            UnixMs(10),
            7,
        );
        assert_eq!(
            actions,
            vec![ConnectionAction::NotifyDisconnected {
                reason: DisconnectReason::PermissionDenied,
                will_retry: false,
            }]
        );
        assert_eq!(
            machine.state(),
            &ConnectionState::Failed {
                reason: DisconnectReason::PermissionDenied,
            }
        );
    }

    #[test]
    fn a_peer_that_refused_the_version_is_tried_again_only_after_it_leaves() {
        let mut machine = EnvironmentMachine::new(BackoffConfig {
            initial_ms: 100,
            max_ms: 1_000,
            max_jitter_percent: 0,
        });
        let refused = ConnectionEvent::ConnectFailed {
            reason: DisconnectReason::ProtocolMismatch,
        };
        let left = ConnectionEvent::ChannelClosed {
            reason: DisconnectReason::TransportClosed,
        };
        let now = UnixMs(0);
        let mut waits = Vec::new();
        let _ = machine.transition(ConnectionEvent::ConnectRequested, now, 0);
        for _ in 0..4 {
            let _ = machine.transition(ConnectionEvent::TransportOpened, now, 0);
            assert!(
                !machine
                    .transition(refused.clone(), now, 0)
                    .iter()
                    .any(|action| matches!(action, ConnectionAction::ScheduleRetry { .. }))
            );
            assert_eq!(
                machine.transition(ConnectionEvent::RetryTimerElapsed, now, 0),
                []
            );
            for action in machine.transition(left.clone(), now, 0) {
                if let ConnectionAction::ScheduleRetry { at, .. } = action {
                    waits.push(at.0);
                }
            }
            let _ = machine.transition(ConnectionEvent::RetryTimerElapsed, now, 0);
        }
        // A peer that hangs up right after it refuses is not tried in a tight loop.
        assert_eq!(waits, [200, 400, 800, 1_000]);
    }

    #[test]
    fn manual_disconnect_cancels_retry_and_closes_transport() {
        let mut machine = EnvironmentMachine::new(BackoffConfig::default());
        let _ = machine.transition(ConnectionEvent::ConnectRequested, UnixMs(0), 0);
        let _ = machine.transition(
            ConnectionEvent::ConnectFailed {
                reason: DisconnectReason::SocketMissing,
            },
            UnixMs(10),
            3,
        );
        let actions = machine.transition(ConnectionEvent::DisconnectRequested, UnixMs(20), 0);
        assert_eq!(
            actions,
            vec![
                ConnectionAction::CancelRetry,
                ConnectionAction::NotifyDisconnected {
                    reason: DisconnectReason::Manual,
                    will_retry: false,
                },
            ]
        );
        assert_eq!(machine.state(), &ConnectionState::Disconnected);
    }

    #[test]
    fn retired_generation_transport_loss_cannot_mutate_newer_generation() {
        let mut machine = EnvironmentMachine::new(BackoffConfig {
            initial_ms: 100,
            max_ms: 1_000,
            max_jitter_percent: 0,
        });
        let t0 = UnixMs(1_000);
        let _ = machine.transition(ConnectionEvent::ConnectRequested, t0, 0);
        let _ = machine.transition(ConnectionEvent::TransportOpened, t0, 0);
        let _ = machine.transition(
            ConnectionEvent::HelloAccepted {
                daemon_pid: 101,
                environment_id: String::from("env-local"),
                protocol_version: 1,
            },
            t0,
            0,
        );
        let _ = machine.channel_closed_for_generation(
            1,
            DisconnectReason::TransportClosed,
            UnixMs(1_100),
            0,
        );
        let _ = machine.transition(ConnectionEvent::RetryTimerElapsed, UnixMs(1_200), 0);
        let _ = machine.transition(ConnectionEvent::TransportOpened, UnixMs(1_210), 0);
        let _ = machine.transition(
            ConnectionEvent::HelloAccepted {
                daemon_pid: 202,
                environment_id: String::from("env-local"),
                protocol_version: 1,
            },
            UnixMs(1_220),
            0,
        );
        assert_eq!(machine.generation(), 2);
        assert!(machine.state().is_connected());

        // A late close/error from generation 1 is ignored; generation 2 still fails cleanly.
        let stale = machine.channel_closed_for_generation(
            1,
            DisconnectReason::TransportClosed,
            UnixMs(1_300),
            0,
        );
        assert_eq!(stale, Vec::<ConnectionAction>::new());
        assert_eq!(
            machine.state(),
            &ConnectionState::Connected {
                generation: 2,
                daemon_pid: 202,
                environment_id: String::from("env-local"),
                protocol_version: 1,
            }
        );

        let current = machine.channel_closed_for_generation(
            2,
            DisconnectReason::TransportClosed,
            UnixMs(1_400),
            0,
        );
        assert!(current.contains(&ConnectionAction::CloseTransport));
        assert!(matches!(
            machine.state(),
            ConnectionState::Reconnecting { attempt: 1, .. }
        ));
    }

    #[test]
    fn suspend_during_handshake_cancels_attempt_and_wake_reopens_transport() {
        let mut machine = EnvironmentMachine::new(BackoffConfig {
            initial_ms: 100,
            max_ms: 1_000,
            max_jitter_percent: 0,
        });
        let t0 = UnixMs(2_000);
        let _ = machine.transition(ConnectionEvent::ConnectRequested, t0, 0);
        let _ = machine.transition(ConnectionEvent::TransportOpened, t0, 0);
        assert!(matches!(
            machine.state(),
            ConnectionState::Handshaking { .. }
        ));

        let sleep_actions = machine.transition(ConnectionEvent::SystemSuspended, UnixMs(2_100), 0);
        assert!(sleep_actions.contains(&ConnectionAction::CloseTransport));
        assert!(sleep_actions.contains(&ConnectionAction::ReportPower { suspended: true }));
        assert!(
            !sleep_actions
                .iter()
                .any(|action| matches!(action, ConnectionAction::ScheduleRetry { .. }))
        );
        assert!(matches!(
            machine.state(),
            ConnectionState::Reconnecting { .. }
        ));

        let ignored_connect =
            machine.transition(ConnectionEvent::ConnectRequested, UnixMs(2_200), 0);
        assert_eq!(ignored_connect, Vec::<ConnectionAction>::new());
        let ignored_retry =
            machine.transition(ConnectionEvent::RetryTimerElapsed, UnixMs(2_300), 0);
        assert_eq!(ignored_retry, Vec::<ConnectionAction>::new());

        let wake_actions = machine.transition(ConnectionEvent::SystemResumed, UnixMs(3_000), 0);
        assert!(wake_actions.contains(&ConnectionAction::OpenTransport { attempt: 1 }));
        assert!(matches!(
            machine.state(),
            ConnectionState::Connecting { attempt: 1 }
        ));
    }

    fn arb_reason() -> impl Strategy<Value = DisconnectReason> {
        prop_oneof![
            Just(DisconnectReason::SocketMissing),
            Just(DisconnectReason::TransportClosed),
            Just(DisconnectReason::ProtocolMismatch),
            Just(DisconnectReason::PermissionDenied),
            Just(DisconnectReason::Restarting),
            Just(DisconnectReason::Manual),
        ]
    }

    fn arb_event() -> impl Strategy<Value = ConnectionEvent> {
        prop_oneof![
            Just(ConnectionEvent::ConnectRequested),
            Just(ConnectionEvent::TransportOpened),
            (1_u64..10_000, 1_u32..3).prop_map(|(pid, ver)| ConnectionEvent::HelloAccepted {
                daemon_pid: pid,
                environment_id: String::from("env-1"),
                protocol_version: ver,
            }),
            arb_reason().prop_map(|reason| ConnectionEvent::ConnectFailed { reason }),
            arb_reason().prop_map(|reason| ConnectionEvent::ChannelClosed { reason }),
            Just(ConnectionEvent::RetryTimerElapsed),
            Just(ConnectionEvent::DisconnectRequested),
        ]
    }

    proptest! {
        #[test]
        fn backoff_is_always_bounded(
            initial_ms in 1_u64..2_000,
            span_ms in 0_u64..20_000,
            jitter_pct in 0_u8..=100,
            attempt in 0_u32..100,
            seed in any::<u32>(),
        ) {
            let max_ms = initial_ms.saturating_add(span_ms);
            let cfg = BackoffConfig {
                initial_ms,
                max_ms,
                max_jitter_percent: jitter_pct,
            };
            let delay = cfg.delay_ms(attempt, seed);
            prop_assert!(delay >= initial_ms);
            prop_assert!(delay <= max_ms);
        }

        #[test]
        fn arbitrary_event_sequences_preserve_invariants(
            steps in prop::collection::vec((arb_event(), 0_u64..1_000, any::<u32>()), 1..80),
        ) {
            let cfg = BackoffConfig::default();
            let mut machine = EnvironmentMachine::new(cfg);
            let mut now = UnixMs(10_000);
            let mut last_gen = 0_u64;

            for (event, dt_ms, seed) in steps {
                now = now.saturating_add(Duration::from_millis(dt_ms));
                let actions = machine.transition(event, now, seed);

                // Generation is strictly monotonic.
                prop_assert!(machine.generation() >= last_gen);
                last_gen = machine.generation();

                // Connected state never schedules a retry in the same transition.
                if machine.state().is_connected() {
                    let has_retry = actions
                        .iter()
                        .any(|a| matches!(a, ConnectionAction::ScheduleRetry { .. }));
                    prop_assert!(!has_retry);
                }

                // Disconnected and Failed states never emit OpenTransport or SendHello.
                if matches!(
                    machine.state(),
                    ConnectionState::Disconnected | ConnectionState::Failed { .. }
                ) {
                    let has_connect_action = actions.iter().any(|a| {
                        matches!(
                            a,
                            ConnectionAction::OpenTransport { .. } | ConnectionAction::SendHello
                        )
                    });
                    prop_assert!(!has_connect_action);
                }

                // Any scheduled retry time is at least `now + initial_ms`.
                for action in actions {
                    if let ConnectionAction::ScheduleRetry { at, attempt } = action {
                        prop_assert!(attempt >= 1);
                        prop_assert!(at >= now.saturating_add(Duration::from_millis(cfg.initial_ms)));
                        prop_assert!(at <= now.saturating_add(Duration::from_millis(cfg.max_ms)));
                    }
                }
            }
        }
    }
}
