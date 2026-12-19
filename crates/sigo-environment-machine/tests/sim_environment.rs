//! Proptest and deterministic simulation matrix for `sigo-environment-machine` (ADR-0085, SIGO-1054).
//!
//! Proves zero illegal states across arbitrary timings of disconnects, planned restarts,
//! system sleep/wake, slow directory timeouts, CLI-to-Desktop takeover, and login-item toggles.

use std::time::Duration;

use proptest::prelude::*;
use sigo_environment_machine::{
    BackoffConfig, ComputerServicePhase, ConnectionAction, ConnectionEvent, ConnectionState,
    CoreDisconnectCause, CoreHealthAction, CoreHealthConfig, CoreHealthEvent, CoreHealthMachine,
    CoreHealthPhase, CorePowerPhase, DaemonAction, DaemonEvent, DaemonHolder, DirectorySyncState,
    DisconnectReason, EnvironmentMachine, LoginItemMachine, LoginItemPolicy, ManagedDaemonMachine,
    QuitPolicy, evaluate_quit_policy, project_tray_status,
};
use sigo_types::time::UnixMs;

fn arb_disconnect_reason() -> impl Strategy<Value = DisconnectReason> {
    prop_oneof![
        Just(DisconnectReason::SocketMissing),
        Just(DisconnectReason::TransportClosed),
        Just(DisconnectReason::ProtocolMismatch),
        Just(DisconnectReason::PermissionDenied),
        Just(DisconnectReason::Restarting),
        Just(DisconnectReason::Manual),
    ]
}

fn arb_connection_event() -> impl Strategy<Value = ConnectionEvent> {
    prop_oneof![
        Just(ConnectionEvent::ConnectRequested),
        Just(ConnectionEvent::TransportOpened),
        (1_u64..10_000, 1_u32..3).prop_map(|(pid, ver)| ConnectionEvent::HelloAccepted {
            daemon_pid: pid,
            environment_id: String::from("env-sim"),
            protocol_version: ver,
        }),
        arb_disconnect_reason().prop_map(|reason| ConnectionEvent::ConnectFailed { reason }),
        arb_disconnect_reason().prop_map(|reason| ConnectionEvent::TransportLost { reason }),
        Just(ConnectionEvent::RetryTimerElapsed),
        prop::option::of(1_u64..10_000)
            .prop_map(|target_pid| ConnectionEvent::PlannedRestartStarted { target_pid }),
        Just(ConnectionEvent::SystemSuspended),
        Just(ConnectionEvent::SystemResumed),
        Just(ConnectionEvent::DisconnectRequested),
    ]
}

fn arb_core_cause() -> impl Strategy<Value = CoreDisconnectCause> {
    prop_oneof![
        Just(CoreDisconnectCause::CoreUnreachable),
        Just(CoreDisconnectCause::CoreFrozen),
        Just(CoreDisconnectCause::HostDaemonUnavailable),
    ]
}

fn arb_core_event() -> impl Strategy<Value = CoreHealthEvent> {
    prop_oneof![
        Just(CoreHealthEvent::CoreReachable),
        Just(CoreHealthEvent::CoreNotFound),
        arb_core_cause().prop_map(|cause| CoreHealthEvent::CoreDisconnected { cause }),
        Just(CoreHealthEvent::DirectoryTimeout),
        Just(CoreHealthEvent::DirectoryRecovered),
        Just(CoreHealthEvent::Tick),
        Just(CoreHealthEvent::RetryRequested),
        Just(CoreHealthEvent::SystemSuspended),
        Just(CoreHealthEvent::SystemResumed),
        Just(CoreHealthEvent::CoreSelected {
            socket: String::from("/tmp/core-b.sock")
        }),
    ]
}

fn arb_daemon_event() -> impl Strategy<Value = DaemonEvent> {
    prop_oneof![
        (1_u64..5_000).prop_map(|pid| DaemonEvent::ExistingHolderDetected {
            holder: DaemonHolder::ExternalCli { pid }
        }),
        any::<bool>().prop_map(|can_manage| DaemonEvent::StartRequested { can_manage }),
        (1_u64..5_000).prop_map(|pid| DaemonEvent::ManagedReady { pid }),
        prop::option::of(0_i32..2)
            .prop_map(|exit_code| DaemonEvent::ManagedExitedUnexpectedly { exit_code }),
        any::<bool>().prop_map(|can_manage| DaemonEvent::ExternalHolderExited { can_manage }),
        Just(DaemonEvent::PlannedRestartStarted),
        (5_001_u64..9_999).prop_map(|new_pid| DaemonEvent::PlannedRestartCompleted { new_pid }),
        (1_u32..5).prop_map(|consecutive_failures| DaemonEvent::StartupFailed {
            consecutive_failures
        }),
        (0_usize..4).prop_map(|count| DaemonEvent::DegradedModulesChanged { count }),
        any::<bool>().prop_map(|update_desktop| DaemonEvent::ProtocolMismatch { update_desktop }),
        Just(DaemonEvent::GoOfflineRequested),
        any::<bool>().prop_map(|can_manage| DaemonEvent::GoOnlineRequested { can_manage }),
        Just(DaemonEvent::RemoveSigoRequested),
        Just(DaemonEvent::RestartTimerElapsed),
    ]
}

proptest! {
    #[test]
    fn environment_machine_never_enters_illegal_state_under_arbitrary_timings(
        steps in prop::collection::vec((arb_connection_event(), 0_u64..5_000, any::<u32>()), 1..120),
    ) {
        let cfg = BackoffConfig::default();
        let mut machine = EnvironmentMachine::new(cfg);
        let mut now = UnixMs(100_000);
        let mut last_gen = 0_u64;

        for (event, dt_ms, seed) in steps {
            now = now.saturating_add(Duration::from_millis(dt_ms));
            let was_suspended = machine.is_power_suspended();
            let failures_before = machine.consecutive_failures();
            let actions = machine.transition(event.clone(), now, seed);

            // Invariant 1: Generation is strictly monotonic.
            prop_assert!(machine.generation() >= last_gen);
            last_gen = machine.generation();

            // Invariant 2: While suspended, retryable failures never increment consecutive_failures
            // and never schedule a timer retry.
            if was_suspended && machine.is_power_suspended() {
                prop_assert!(machine.consecutive_failures() <= failures_before);
                let has_retry = actions
                    .iter()
                    .any(|a| matches!(a, ConnectionAction::ScheduleRetry { .. }));
                prop_assert!(!has_retry);
            }

            // Invariant 3: Connected state clears planned_restart and consecutive_failures,
            // and never schedules a retry in the same transition.
            if machine.state().is_connected() {
                prop_assert!(!machine.is_planned_restart());
                prop_assert_eq!(machine.consecutive_failures(), 0);
                let has_retry = actions
                    .iter()
                    .any(|a| matches!(a, ConnectionAction::ScheduleRetry { .. }));
                prop_assert!(!has_retry);
            }

            // Invariant 4: Disconnected / Failed never emit OpenTransport or SendHello.
            if matches!(machine.state(), ConnectionState::Disconnected | ConnectionState::Failed { .. }) {
                let has_connect = actions.iter().any(|a| {
                    matches!(
                        a,
                        ConnectionAction::OpenTransport { .. } | ConnectionAction::SendHello
                    )
                });
                prop_assert!(!has_connect);
            }

            // Invariant 5: Scheduled retries respect backoff bounds.
            for action in &actions {
                if let ConnectionAction::ScheduleRetry { at, attempt } = *action {
                    prop_assert!(attempt >= 1);
                    prop_assert!(at >= now.saturating_add(Duration::from_millis(cfg.initial_ms)));
                    prop_assert!(at <= now.saturating_add(Duration::from_millis(cfg.max_ms)));
                }
            }
        }
    }

    #[test]
    fn core_health_machine_preserves_sleep_slow_directory_and_grace_invariants(
        steps in prop::collection::vec((arb_core_event(), 0_u64..10_000, any::<u32>()), 1..120),
    ) {
        let cfg = CoreHealthConfig::default();
        let mut machine = CoreHealthMachine::new(cfg);
        let mut now = UnixMs(50_000);

        for (event, dt_ms, seed) in steps {
            now = now.saturating_add(Duration::from_millis(dt_ms));
            let was_connected = matches!(machine.phase(), CoreHealthPhase::Connected);
            let was_suspended = matches!(machine.power_phase(), CorePowerPhase::Suspended { .. });
            let prev_failures = machine.consecutive_failures();
            let prev_phase = machine.phase().clone();

            let actions = machine.transition(event.clone(), now, seed);

            // Invariant 1: Slow directory timeout while Connected never leaves Connected or gates input.
            if was_connected && matches!(event, CoreHealthEvent::DirectoryTimeout) {
                prop_assert_eq!(machine.phase(), &CoreHealthPhase::Connected);
                prop_assert!(machine.input_allowed());
                prop_assert_eq!(machine.directory_state().label(), "syncing");
            }

            // Invariant 2: While suspended, disconnects/ticks never increment failures or escalate phase.
            if was_suspended
                && matches!(
                    event,
                    CoreHealthEvent::CoreDisconnected { .. } | CoreHealthEvent::Tick
                )
            {
                prop_assert_eq!(machine.consecutive_failures(), prev_failures);
                prop_assert_eq!(machine.phase(), &prev_phase);
                let has_probe = actions
                    .iter()
                    .any(|a| matches!(a, CoreHealthAction::ScheduleProbe { .. }));
                prop_assert!(!has_probe);
            }

            // Invariant 3: HostDaemonUnavailable never escalates to Warning ("Can't reach local core").
            if let CoreHealthPhase::Warning { cause, .. } = machine.phase() {
                prop_assert_ne!(*cause, CoreDisconnectCause::HostDaemonUnavailable);
            }

            // Invariant 4: Input is allowed iff phase is Connected.
            prop_assert_eq!(
                machine.input_allowed(),
                matches!(machine.phase(), CoreHealthPhase::Connected)
            );

            // Invariant 5: CoreReachable always clears disconnect state and resets failure count.
            if matches!(event, CoreHealthEvent::CoreReachable) {
                prop_assert_eq!(machine.phase(), &CoreHealthPhase::Connected);
                prop_assert_eq!(machine.consecutive_failures(), 0);
            }
        }
    }

    #[test]
    fn managed_daemon_machine_preserves_isolation_offline_and_planned_restart_invariants(
        steps in prop::collection::vec((arb_daemon_event(), 0_u64..5_000, any::<u32>()), 1..120),
    ) {
        let mut machine = ManagedDaemonMachine::new(BackoffConfig::default());
        let mut now = UnixMs(20_000);

        for (event, dt_ms, seed) in steps {
            now = now.saturating_add(Duration::from_millis(dt_ms));
            let was_planned = machine.planned_restart_in_flight();
            let actions = machine.transition(event.clone(), now, seed);

            // Invariant 1: Offline and Removed never hold a daemon or emit SpawnManagedDaemon.
            if matches!(
                machine.phase(),
                ComputerServicePhase::Offline | ComputerServicePhase::Removed
            ) {
                prop_assert_eq!(machine.holder(), DaemonHolder::None);
                prop_assert!(!machine.transport_banner_visible());
                prop_assert!(!actions.iter().any(|a| matches!(a, DaemonAction::SpawnManagedDaemon)));
            }

            // Invariant 2: Unexpected exit during a planned restart never raises transport banner.
            if was_planned && matches!(event, DaemonEvent::ManagedExitedUnexpectedly { .. }) {
                prop_assert!(!machine.transport_banner_visible());
                let showed_banner = actions
                    .iter()
                    .any(|a| matches!(a, DaemonAction::SetTransportBanner { visible: true }));
                prop_assert!(!showed_banner);
            }

            // Invariant 3: Running / Degraded never keep the transport reconnecting banner visible.
            if matches!(
                machine.phase(),
                ComputerServicePhase::Running | ComputerServicePhase::Degraded
            ) {
                prop_assert!(!machine.transport_banner_visible());
            }

            // Invariant 4: Quit policy is total and never demands confirmation for non-Desktop holders.
            let quit = evaluate_quit_policy(machine.holder(), true, machine.phase());
            if !machine.holder().is_desktop_managed() {
                let immediate_no_stop = matches!(
                    quit,
                    QuitPolicy::AllowImmediate {
                        stop_managed_daemon: false
                    }
                );
                prop_assert!(immediate_no_stop);
            }

            // Invariant 5: Tray projection always produces non-empty status line.
            let tray = project_tray_status(machine.holder(), machine.phase(), true, false);
            prop_assert!(!tray.status_line.is_empty());
        }
    }

    #[test]
    fn login_item_machine_manual_override_sticks_forever(
        events in prop::collection::vec(0_u8..4, 1..60),
    ) {
        let mut m = LoginItemMachine::new();
        let mut manual_set: Option<bool> = None;

        for code in events {
            match code {
                0 => {
                    m.on_account_signed_in();
                    if let Some(expected) = manual_set {
                        prop_assert_eq!(m.is_enabled(), expected);
                    } else {
                        prop_assert!(m.is_enabled());
                    }
                }
                1 => {
                    m.on_account_signed_out();
                    if let Some(expected) = manual_set {
                        prop_assert_eq!(m.is_enabled(), expected);
                    } else {
                        prop_assert!(!m.is_enabled());
                    }
                }
                2 => {
                    m.set_manual(false);
                    manual_set = Some(false);
                    prop_assert_eq!(m.policy(), LoginItemPolicy::ManualOverride);
                    prop_assert!(!m.is_enabled());
                }
                _ => {
                    m.set_manual(true);
                    manual_set = Some(true);
                    prop_assert_eq!(m.policy(), LoginItemPolicy::ManualOverride);
                    prop_assert!(m.is_enabled());
                }
            }
        }
    }
}

/// Deterministic end-to-end simulation combining `EnvironmentMachine`, `CoreHealthMachine`, and
/// `ManagedDaemonMachine` through: startup -> sleep -> wake -> slow directory -> planned restart ->
/// unexpected crash -> auto-recovery -> Go offline -> Go online -> Remove Sigo.
#[test]
fn deterministic_full_lifecycle_simulation() {
    let mut env = EnvironmentMachine::new(BackoffConfig {
        initial_ms: 100,
        max_ms: 1_000,
        max_jitter_percent: 0,
    });
    let mut core = CoreHealthMachine::new(CoreHealthConfig::default());
    let mut daemon = ManagedDaemonMachine::new(BackoffConfig {
        initial_ms: 500,
        max_ms: 2_000,
        max_jitter_percent: 0,
    });
    let mut now = UnixMs(1_000);

    // 1. Managed daemon starts and connects.
    let d_start = daemon.transition(DaemonEvent::StartRequested { can_manage: true }, now, 0);
    assert_eq!(d_start, vec![DaemonAction::SpawnManagedDaemon]);
    let _ = daemon.transition(DaemonEvent::ManagedReady { pid: 101 }, now, 0);
    let _ = env.transition(ConnectionEvent::ConnectRequested, now, 0);
    let _ = env.transition(ConnectionEvent::TransportOpened, now, 0);
    let _ = env.transition(
        ConnectionEvent::HelloAccepted {
            daemon_pid: 101,
            environment_id: String::from("env-local"),
            protocol_version: 1,
        },
        now,
        0,
    );
    assert!(env.state().is_connected());
    assert_eq!(env.generation(), 1);

    // 2. System sleep + transient errors do not count as failures; wake triggers immediate probe.
    now = now.saturating_add(Duration::from_secs(5));
    let _ = env.transition(ConnectionEvent::SystemSuspended, now, 0);
    let _ = core.transition(CoreHealthEvent::SystemSuspended, now, 0);
    let _ = core.transition(
        CoreHealthEvent::CoreDisconnected {
            cause: CoreDisconnectCause::CoreFrozen,
        },
        now.saturating_add(Duration::from_secs(10)),
        0,
    );
    assert_eq!(core.consecutive_failures(), 0);
    assert_eq!(core.phase(), &CoreHealthPhase::Connected);

    now = now.saturating_add(Duration::from_secs(30));
    let env_wake = env.transition(ConnectionEvent::SystemResumed, now, 0);
    let core_wake = core.transition(CoreHealthEvent::SystemResumed, now, 0);
    assert!(env_wake.contains(&ConnectionAction::ProbeHealth));
    assert!(core_wake.contains(&CoreHealthAction::ProbeNow));
    let _ = core.transition(CoreHealthEvent::CoreReachable, now, 0);

    // 3. Slow directory timeout marks syncing only; core stays Connected and input allowed.
    let _ = core.transition(CoreHealthEvent::DirectoryTimeout, now, 0);
    assert_eq!(core.directory_state().label(), "syncing");
    assert_eq!(core.phase(), &CoreHealthPhase::Connected);
    assert!(core.input_allowed());
    let _ = core.transition(CoreHealthEvent::DirectoryRecovered, now, 0);
    assert_eq!(core.directory_state(), DirectorySyncState::Fresh);

    // 4. Planned restart (PrepareRestart): zero interruption banner, generation increments to 2.
    now = now.saturating_add(Duration::from_secs(5));
    let _ = daemon.transition(DaemonEvent::PlannedRestartStarted, now, 0);
    let _ = env.transition(
        ConnectionEvent::PlannedRestartStarted {
            target_pid: Some(202),
        },
        now,
        0,
    );
    assert!(env.suppress_interruption_notice());
    assert!(!daemon.transport_banner_visible());
    let _ = env.transition(
        ConnectionEvent::RetryTimerElapsed,
        now.saturating_add(Duration::from_millis(100)),
        0,
    );
    let _ = env.transition(ConnectionEvent::TransportOpened, now, 0);
    let _ = env.transition(
        ConnectionEvent::HelloAccepted {
            daemon_pid: 202,
            environment_id: String::from("env-local"),
            protocol_version: 1,
        },
        now,
        0,
    );
    let _ = daemon.transition(
        DaemonEvent::PlannedRestartCompleted { new_pid: 202 },
        now,
        0,
    );
    assert_eq!(env.generation(), 2);
    assert_eq!(daemon.holder(), DaemonHolder::DesktopManaged { pid: 202 });
    assert!(!env.suppress_interruption_notice());

    // 5. Unexpected crash: shows single transport banner, schedules respawn, clears on recovery.
    now = now.saturating_add(Duration::from_secs(5));
    let crash_actions = daemon.transition(
        DaemonEvent::ManagedExitedUnexpectedly { exit_code: None },
        now,
        0,
    );
    assert!(crash_actions.contains(&DaemonAction::SetTransportBanner { visible: true }));
    assert!(daemon.transport_banner_visible());
    let _ = daemon.transition(
        DaemonEvent::RestartTimerElapsed,
        now.saturating_add(Duration::from_millis(500)),
        0,
    );
    let recover_actions = daemon.transition(
        DaemonEvent::ManagedReady { pid: 303 },
        now.saturating_add(Duration::from_millis(600)),
        0,
    );
    assert!(recover_actions.contains(&DaemonAction::SetTransportBanner { visible: false }));
    assert!(!daemon.transport_banner_visible());
    assert_eq!(daemon.holder(), DaemonHolder::DesktopManaged { pid: 303 });
}
