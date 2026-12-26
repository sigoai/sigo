//! Proptest and deterministic simulation matrix for `sigo-environment-machine` (ADR-0085, SIGO-1054).
//!
//! Proves zero illegal states across arbitrary timings of disconnects, planned restarts,
//! system sleep/wake, slow directory timeouts, and login-item toggles.

use sigo_types::id::EnvironmentId;
use std::time::Duration;

use proptest::prelude::*;
use sigo_environment_machine::{
    BackoffConfig, ConnectionAction, ConnectionEvent, ConnectionState, CoreDisconnectCause,
    CoreHealthAction, CoreHealthConfig, CoreHealthEvent, CoreHealthMachine, CoreHealthPhase,
    CorePowerPhase, DirectorySyncState, DisconnectReason, EnvironmentMachine, LoginItemMachine,
    LoginItemPolicy,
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
            environment_id: Some(EnvironmentId::from_static("env-sim")),
            protocol_version: ver,
        }),
        arb_disconnect_reason().prop_map(|reason| ConnectionEvent::ConnectFailed { reason }),
        arb_disconnect_reason().prop_map(|reason| ConnectionEvent::ChannelClosed { reason }),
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

/// Deterministic end-to-end simulation combining `EnvironmentMachine` and `CoreHealthMachine`
/// through: connect -> sleep -> wake -> slow directory -> planned restart.
#[test]
fn deterministic_full_lifecycle_simulation() {
    let mut env = EnvironmentMachine::new(BackoffConfig {
        initial_ms: 100,
        max_ms: 1_000,
        max_jitter_percent: 0,
    });
    let mut core = CoreHealthMachine::new(CoreHealthConfig::default());
    let mut now = UnixMs(1_000);

    // 1. The connection opens.
    let _ = env.transition(ConnectionEvent::ConnectRequested, now, 0);
    let _ = env.transition(ConnectionEvent::TransportOpened, now, 0);
    let _ = env.transition(
        ConnectionEvent::HelloAccepted {
            daemon_pid: 101,
            environment_id: Some(EnvironmentId::from_static("env-local")),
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
    let _ = env.transition(
        ConnectionEvent::PlannedRestartStarted {
            target_pid: Some(202),
        },
        now,
        0,
    );
    assert!(env.suppress_interruption_notice());
    let _ = env.transition(
        ConnectionEvent::RetryTimerElapsed,
        now.saturating_add(Duration::from_millis(100)),
        0,
    );
    let _ = env.transition(ConnectionEvent::TransportOpened, now, 0);
    let _ = env.transition(
        ConnectionEvent::HelloAccepted {
            daemon_pid: 202,
            environment_id: Some(EnvironmentId::from_static("env-local")),
            protocol_version: 1,
        },
        now,
        0,
    );
    assert_eq!(env.generation(), 2);
    assert!(!env.suppress_interruption_notice());
}
