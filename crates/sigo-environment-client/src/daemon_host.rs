//! Layer 3 daemon supervision port and coordinator driving
//! `sigo_environment_machine::ManagedDaemonMachine` (DP-003..009, DP-016..019, DP-022..025).
//!
//! No OS process spawning or `std::thread` lives here; the platform adapter (`sigo-native`)
//! implements [`DaemonHostPort`] and injects it via constructor injection (ADR-0087 section 9).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use sigo_environment_machine::{
    BackoffConfig, ComputerServicePhase, DaemonAction, DaemonEvent, DaemonHolder,
    ManagedDaemonMachine,
};
use sigo_host_core::StartupHealth;
use sigo_types::time::{Clock, UnixMs};
use tokio::sync::watch;

use crate::error::EnvironmentClientError;
use crate::types::DegradedCapabilityInfo;

/// Domain summary of `<state_dir>/daemon-health.json` (`sigo-host-core::StartupHealth`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartupHealthSummary {
    Serving {
        version: String,
        since_ms: i64,
    },
    Failed {
        version: String,
        code: Option<String>,
        message: String,
        consecutive_failures: u32,
        first_failure_at_ms: i64,
        last_failure_at_ms: i64,
    },
}

impl From<StartupHealth> for StartupHealthSummary {
    fn from(health: StartupHealth) -> Self {
        match health {
            StartupHealth::Serving { version, since, .. } => Self::Serving {
                version,
                since_ms: since,
            },
            StartupHealth::Failed {
                version,
                code,
                message,
                consecutive_failures,
                first_failure_at,
                last_failure_at,
                ..
            } => Self::Failed {
                version,
                code,
                message,
                consecutive_failures,
                first_failure_at_ms: first_failure_at,
                last_failure_at_ms: last_failure_at,
            },
        }
    }
}

/// Port implemented by `sigo-native` to spawn, stop, inspect, or unregister the local Host daemon.
pub trait DaemonHostPort: Send + Sync {
    /// Spawns the bundled Host daemon targeting `state_dir` and returns its OS PID.
    fn spawn_managed_daemon(&self, state_dir: &Path) -> Result<u64, EnvironmentClientError>;

    /// Gracefully stops the supervised Host daemon with PID `pid` (if still managed by Desktop).
    fn stop_managed_daemon(&self, pid: Option<u64>) -> Result<(), EnvironmentClientError>;

    /// Reports whether process `pid` is currently alive.
    fn is_process_alive(&self, pid: u64) -> bool;

    /// Reads `<state_dir>/daemon-health.json` if present.
    fn read_startup_health(&self, state_dir: &Path) -> Option<StartupHealthSummary>;

    /// Stops any OS user service registration and disables login-item launch (`Remove Sigo`, DP-007).
    fn remove_service_and_login_item(&self, state_dir: &Path)
    -> Result<(), EnvironmentClientError>;
}

/// Acyclic view-model snapshot of managed Host daemon supervision.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DaemonHostSnapshot {
    pub phase: ComputerServicePhase,
    pub holder: DaemonHolder,
    pub transport_banner_visible: bool,
    pub planned_restart_in_flight: bool,
    pub startup_health: Option<StartupHealthSummary>,
    pub degraded: Vec<DegradedCapabilityInfo>,
}

impl Default for DaemonHostSnapshot {
    fn default() -> Self {
        Self {
            phase: ComputerServicePhase::Starting,
            holder: DaemonHolder::None,
            transport_banner_visible: false,
            planned_restart_in_flight: false,
            startup_health: None,
            degraded: Vec::new(),
        }
    }
}

struct CoordinatorState {
    machine: ManagedDaemonMachine,
    startup_health: Option<StartupHealthSummary>,
    degraded: Vec<DegradedCapabilityInfo>,
    next_restart_at: Option<UnixMs>,
    jitter_seed: u32,
}

/// Coordinates [`ManagedDaemonMachine`] transitions with a [`DaemonHostPort`] adapter.
pub struct DaemonHostCoordinator {
    state_dir: PathBuf,
    can_manage: bool,
    port: Arc<dyn DaemonHostPort>,
    clock: Arc<dyn Clock>,
    state: Mutex<CoordinatorState>,
    snapshot_tx: watch::Sender<DaemonHostSnapshot>,
}

impl DaemonHostCoordinator {
    /// Creates a new coordinator for `state_dir`.
    #[must_use]
    pub fn new(
        state_dir: PathBuf,
        can_manage: bool,
        backoff: BackoffConfig,
        port: Arc<dyn DaemonHostPort>,
        clock: Arc<dyn Clock>,
    ) -> Self {
        let machine = ManagedDaemonMachine::new(backoff);
        let initial_health = port.read_startup_health(&state_dir);
        let (snapshot_tx, _) = watch::channel(DaemonHostSnapshot {
            startup_health: initial_health.clone(),
            ..DaemonHostSnapshot::default()
        });
        Self {
            state_dir,
            can_manage,
            port,
            clock,
            state: Mutex::new(CoordinatorState {
                machine,
                startup_health: initial_health,
                degraded: Vec::new(),
                next_restart_at: None,
                jitter_seed: 1,
            }),
            snapshot_tx,
        }
    }

    #[must_use]
    pub fn snapshot(&self) -> DaemonHostSnapshot {
        self.snapshot_tx.borrow().clone()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<DaemonHostSnapshot> {
        self.snapshot_tx.subscribe()
    }

    #[must_use]
    pub fn next_restart_at(&self) -> Option<UnixMs> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .next_restart_at
    }

    /// Drives one [`DaemonEvent`] through `ManagedDaemonMachine` and executes resulting port actions.
    pub fn handle_event(
        &self,
        event: DaemonEvent,
    ) -> Result<DaemonHostSnapshot, EnvironmentClientError> {
        let now = self.clock.now();
        let (actions, current_pid) = {
            let mut guard = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let prev_pid = guard.machine.holder().pid();
            let seed = guard.jitter_seed;
            guard.jitter_seed = guard.jitter_seed.wrapping_add(1);
            let actions = guard.machine.transition(event, now, seed);
            for action in &actions {
                match *action {
                    DaemonAction::ScheduleManagedRestart { at, .. } => {
                        guard.next_restart_at = Some(at);
                    }
                    DaemonAction::CancelManagedRestart => {
                        guard.next_restart_at = None;
                    }
                    _ => {}
                }
            }
            (actions, prev_pid)
        };

        for action in actions {
            match action {
                DaemonAction::SpawnManagedDaemon => {
                    match self.port.spawn_managed_daemon(&self.state_dir) {
                        Ok(pid) => {
                            let mut guard = self
                                .state
                                .lock()
                                .unwrap_or_else(std::sync::PoisonError::into_inner);
                            let _ = guard.machine.transition(
                                DaemonEvent::ManagedReady { pid },
                                self.clock.now(),
                                0,
                            );
                            guard.next_restart_at = None;
                        }
                        Err(err) => {
                            let health = self.port.read_startup_health(&self.state_dir);
                            let failures = match &health {
                                Some(StartupHealthSummary::Failed {
                                    consecutive_failures,
                                    ..
                                }) => *consecutive_failures,
                                _ => 1,
                            };
                            let mut guard = self
                                .state
                                .lock()
                                .unwrap_or_else(std::sync::PoisonError::into_inner);
                            guard.startup_health = health;
                            // An elapsed deadline left behind would wake the supervisor forever.
                            guard.next_restart_at = None;
                            let _ = guard.machine.transition(
                                DaemonEvent::StartupFailed {
                                    consecutive_failures: failures,
                                },
                                self.clock.now(),
                                0,
                            );
                            self.publish_locked(&guard);
                            return Err(err);
                        }
                    }
                }
                DaemonAction::StopDaemon => {
                    self.port.stop_managed_daemon(current_pid)?;
                }
                DaemonAction::RemoveServiceAndLoginItem => {
                    let _ = self.port.stop_managed_daemon(current_pid);
                    self.port.remove_service_and_login_item(&self.state_dir)?;
                }
                DaemonAction::ConnectExisting
                | DaemonAction::ScheduleManagedRestart { .. }
                | DaemonAction::CancelManagedRestart
                | DaemonAction::SetTransportBanner { .. } => {}
            }
        }

        let snap = {
            let mut guard = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.startup_health = self.port.read_startup_health(&self.state_dir);
            self.publish_locked(&guard)
        };
        Ok(snap)
    }

    /// Updates degraded daemon capability list from `Hello`/`Status`/`Diagnostics`.
    pub fn set_degraded_modules(
        &self,
        degraded: Vec<DegradedCapabilityInfo>,
    ) -> DaemonHostSnapshot {
        let now = self.clock.now();
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let count = degraded.len();
        guard.degraded = degraded;
        let _ = guard
            .machine
            .transition(DaemonEvent::DegradedModulesChanged { count }, now, 0);
        self.publish_locked(&guard)
    }

    /// Refreshes startup health from disk without spawning or stopping processes (DP-005).
    pub fn refresh_startup_health(&self) -> DaemonHostSnapshot {
        let health = self.port.read_startup_health(&self.state_dir);
        let now = self.clock.now();
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.startup_health.clone_from(&health);
        if let Some(StartupHealthSummary::Failed {
            consecutive_failures,
            ..
        }) = health
            && matches!(guard.machine.holder(), DaemonHolder::None)
        {
            let _ = guard.machine.transition(
                DaemonEvent::StartupFailed {
                    consecutive_failures,
                },
                now,
                0,
            );
        }
        self.publish_locked(&guard)
    }

    /// Polls liveness of the active holder; emits `ExternalHolderExited` or `ManagedExitedUnexpectedly`
    /// if the process died, or spawns on elapsed restart timer.
    pub fn poll_liveness(&self) -> Result<DaemonHostSnapshot, EnvironmentClientError> {
        let now = self.clock.now();
        let action_event = {
            let guard = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(at) = guard.next_restart_at
                && now >= at
            {
                Some(DaemonEvent::RestartTimerElapsed)
            } else {
                match guard.machine.holder() {
                    DaemonHolder::DesktopManaged { pid } if !self.port.is_process_alive(pid) => {
                        Some(DaemonEvent::ManagedExitedUnexpectedly { exit_code: None })
                    }
                    DaemonHolder::ExternalCli { pid } if !self.port.is_process_alive(pid) => {
                        Some(DaemonEvent::ExternalHolderExited {
                            can_manage: self.can_manage,
                        })
                    }
                    _ => None,
                }
            }
        };
        if let Some(ev) = action_event {
            self.handle_event(ev)
        } else {
            Ok(self.snapshot())
        }
    }

    fn publish_locked(&self, guard: &CoordinatorState) -> DaemonHostSnapshot {
        let snap = DaemonHostSnapshot {
            phase: guard.machine.phase(),
            holder: guard.machine.holder(),
            transport_banner_visible: guard.machine.transport_banner_visible(),
            planned_restart_in_flight: guard.machine.planned_restart_in_flight(),
            startup_health: guard.startup_health.clone(),
            degraded: guard.degraded.clone(),
        };
        let _ = self.snapshot_tx.send_replace(snap.clone());
        snap
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::time::Duration;

    use sigo_types::time::FakeClock;

    use super::*;
    use crate::error::ChannelError;

    struct FakeHostPort {
        next_pid: AtomicU64,
        alive_pid: AtomicU64,
        spawn_count: AtomicU64,
        stop_count: AtomicU64,
        removed: AtomicBool,
        startup_health: Mutex<Option<StartupHealthSummary>>,
        refuses_spawn: AtomicBool,
    }

    impl FakeHostPort {
        fn new() -> Self {
            Self {
                next_pid: AtomicU64::new(400),
                alive_pid: AtomicU64::new(0),
                spawn_count: AtomicU64::new(0),
                stop_count: AtomicU64::new(0),
                removed: AtomicBool::new(false),
                startup_health: Mutex::new(None),
                refuses_spawn: AtomicBool::new(false),
            }
        }
    }

    impl DaemonHostPort for FakeHostPort {
        fn spawn_managed_daemon(&self, _state_dir: &Path) -> Result<u64, EnvironmentClientError> {
            if self.refuses_spawn.load(Ordering::Acquire) {
                return Err(EnvironmentClientError::Channel(ChannelError::Unreachable(
                    "refused".to_owned(),
                )));
            }
            let pid = self.next_pid.fetch_add(1, Ordering::Relaxed);
            self.spawn_count.fetch_add(1, Ordering::Relaxed);
            self.alive_pid.store(pid, Ordering::Release);
            Ok(pid)
        }

        fn stop_managed_daemon(&self, _pid: Option<u64>) -> Result<(), EnvironmentClientError> {
            self.stop_count.fetch_add(1, Ordering::Relaxed);
            self.alive_pid.store(0, Ordering::Release);
            Ok(())
        }

        fn is_process_alive(&self, pid: u64) -> bool {
            self.alive_pid.load(Ordering::Acquire) == pid
        }

        fn read_startup_health(&self, _state_dir: &Path) -> Option<StartupHealthSummary> {
            self.startup_health.lock().unwrap().clone()
        }

        fn remove_service_and_login_item(
            &self,
            _state_dir: &Path,
        ) -> Result<(), EnvironmentClientError> {
            self.removed.store(true, Ordering::Release);
            Ok(())
        }
    }

    #[test]
    fn a_refused_respawn_fails_once_and_leaves_no_elapsed_timer() {
        let port = Arc::new(FakeHostPort::new());
        let clock = Arc::new(FakeClock::new(UnixMs(1_000)));
        let coord = DaemonHostCoordinator::new(
            PathBuf::from("/tmp/fake-state"),
            true,
            BackoffConfig {
                initial_ms: 200,
                max_ms: 1_000,
                max_jitter_percent: 0,
            },
            Arc::<FakeHostPort>::clone(&port),
            Arc::<FakeClock>::clone(&clock),
        );
        coord
            .handle_event(DaemonEvent::ExistingHolderDetected {
                holder: DaemonHolder::DesktopManaged { pid: 400 },
            })
            .unwrap();
        coord.poll_liveness().unwrap();
        assert!(coord.next_restart_at().is_some());

        port.refuses_spawn.store(true, Ordering::Release);
        clock.advance(Duration::from_millis(250));
        coord.poll_liveness().unwrap_err();
        assert_eq!(coord.snapshot().phase, ComputerServicePhase::StartFailed);
        assert_eq!(coord.next_restart_at(), None);
    }

    #[test]
    fn fake_port_handles_cli_takeover_crash_restart_go_offline_and_remove_sigo() {
        let port = Arc::new(FakeHostPort::new());
        let clock = Arc::new(FakeClock::new(UnixMs(1_000)));
        let coord = DaemonHostCoordinator::new(
            PathBuf::from("/tmp/fake-state"),
            true,
            BackoffConfig {
                initial_ms: 200,
                max_ms: 1_000,
                max_jitter_percent: 0,
            },
            Arc::<FakeHostPort>::clone(&port),
            Arc::<FakeClock>::clone(&clock),
        );

        // 1. CLI running first -> Desktop connects without spawning.
        port.alive_pid.store(777, Ordering::Release);
        let snap = coord
            .handle_event(DaemonEvent::ExistingHolderDetected {
                holder: DaemonHolder::ExternalCli { pid: 777 },
            })
            .unwrap();
        assert_eq!(snap.holder, DaemonHolder::ExternalCli { pid: 777 });
        assert_eq!(port.spawn_count.load(Ordering::Acquire), 0);

        // 2. CLI exits -> Desktop cleanly takes over hosting.
        port.alive_pid.store(0, Ordering::Release);
        let snap = coord.poll_liveness().unwrap();
        assert_eq!(snap.holder, DaemonHolder::DesktopManaged { pid: 400 });
        assert_eq!(port.spawn_count.load(Ordering::Acquire), 1);
        assert_eq!(snap.phase, ComputerServicePhase::Running);

        // 3. Managed child killed -> transport banner appears, backoff respawn restores new PID.
        port.alive_pid.store(0, Ordering::Release);
        let crashed = coord.poll_liveness().unwrap();
        assert!(crashed.transport_banner_visible);
        assert_eq!(crashed.phase, ComputerServicePhase::Restarting);
        clock.advance(Duration::from_millis(250));
        let recovered = coord.poll_liveness().unwrap();
        assert!(!recovered.transport_banner_visible);
        assert_eq!(recovered.holder, DaemonHolder::DesktopManaged { pid: 401 });

        // 4. Go offline stops daemon; Remove Sigo unregisters service and disables login item.
        let offline = coord.handle_event(DaemonEvent::GoOfflineRequested).unwrap();
        assert_eq!(offline.phase, ComputerServicePhase::Offline);
        assert_eq!(port.stop_count.load(Ordering::Acquire), 1);

        let removed = coord
            .handle_event(DaemonEvent::RemoveSigoRequested)
            .unwrap();
        assert_eq!(removed.phase, ComputerServicePhase::Removed);
        assert!(port.removed.load(Ordering::Acquire));
    }
}
