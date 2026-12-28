use sigo_channel::session::{SessionOptions, SessionRole};
use sigo_protocol::runtime::v1::RuntimeStateSnapshot;
use tokio::net::UnixStream;

use std::fs;

use sigo_host_state::ensure_private_socket_dir;
use uuid::Uuid;

use super::*;
use crate::has_webhook_endpoints;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct RuntimeDemand {
    pub wake_now: bool,
    pub next_wake_at_ms: Option<i64>,
}

/// Reads the Runtime demand from `<state_dir>/runtime-state.pb` (never opens SQLite and never
/// starts the Runtime process). A missing file means no configured Bot or Routine.
fn inspect_runtime_demand(state_dir: &Path, _now_ms: i64) -> RuntimeDemand {
    let Some(snapshot) = State::read(state_dir) else {
        return RuntimeDemand::default();
    };
    RuntimeDemand {
        wake_now: snapshot.wake_now(),
        next_wake_at_ms: snapshot.next_wake(),
    }
}

fn temp_state_dir(prefix: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
    ensure_private_socket_dir(&dir).unwrap();
    dir
}

#[test]
fn exit_classification_matches_adr_0068() {
    assert_eq!(
        classify_runtime_exit(true, Some(0)),
        RuntimeExitClass::CleanIdle
    );
    assert_eq!(
        classify_runtime_exit(false, Some(0)),
        RuntimeExitClass::Crash
    );
    assert_eq!(
        classify_runtime_exit(false, Some(2)),
        RuntimeExitClass::FatalConfig
    );
    assert_eq!(classify_runtime_exit(false, None), RuntimeExitClass::Crash);
    assert_eq!(
        classify_runtime_exit(false, Some(1)),
        RuntimeExitClass::Crash
    );
}

#[test]
fn empty_state_dir_has_zero_runtime_demand_and_creates_no_files() {
    let dir = temp_state_dir("sigo-rt-demand");
    let demand = inspect_runtime_demand(&dir, SystemClock.now().0);
    assert!(!demand.wake_now);
    assert_eq!(demand.next_wake_at_ms, None);
    assert!(!dir.join("bots.sqlite").exists());
    assert!(!dir.join("runtime-state.pb").exists());
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn snapshot_demand_and_webhook_flag_are_read_without_sqlite() {
    let dir = temp_state_dir("sigo-rt-snapshot-demand");
    let snapshot = RuntimeStateSnapshot {
        revision: 1,
        has_configured_work: true,
        has_webhook_endpoints: true,
        demand: Some(sigo_protocol::runtime::v1::RuntimeDemand {
            wake_now: true,
            next_wake_at_ms: Some(12345),
        }),
        ..Default::default()
    };
    sigo_protocol::runtime_state::write_runtime_state(&dir, &snapshot, None).unwrap();
    let demand = inspect_runtime_demand(&dir, 0);
    assert!(demand.wake_now);
    assert_eq!(demand.next_wake_at_ms, Some(12345));
    assert!(has_webhook_endpoints(&dir));
    assert!(!dir.join("bots.sqlite").exists());
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn broken_runtime_executable_reports_degraded_and_backs_off() {
    let dir = temp_state_dir("sigo-rt-unavail");
    let supervision = SupervisionRegistry::new();
    let sup = RuntimeSupervisor::new(
        RuntimeSupervisorConfig {
            state_dir: dir.clone(),
            fallback_environment_id: "env-test".parse().unwrap(),
            executable: Some(dir.join("missing-sigo-runtime-bin")),
            idle_timeout: Duration::from_secs(60),
            retry_base_ms: 500,
            retry_max_ms: 5_000,
        },
        supervision.clone(),
    );

    let err1 = sup
        .wake(RuntimeWakeSource::Request, None)
        .await
        .unwrap_err();
    assert_eq!(retry_after_ms(&err1), None);
    let degraded = supervision.snapshot();
    assert_eq!(degraded.len(), 1);
    assert_eq!(degraded[0].module, "runtime_host");
    assert_eq!(degraded[0].code, DegradedCode::RuntimeUnavailable);

    let err2 = sup
        .wake(RuntimeWakeSource::Request, None)
        .await
        .unwrap_err();
    assert_eq!(retry_after_ms(&err2), Some(500));

    let err3 = sup
        .wake(RuntimeWakeSource::Request, None)
        .await
        .unwrap_err();
    assert!(retry_after_ms(&err3).is_some());

    sup.shutdown().await;
    let _ = fs::remove_dir_all(&dir);
}

fn retry_after_ms(error: &RuntimeUnavailable) -> Option<u64> {
    match error {
        RuntimeUnavailable::Unavailable { retry_after_ms, .. } => *retry_after_ms,
        RuntimeUnavailable::Refused(refusal) => panic!("refused: {refusal}"),
    }
}

fn test_actor(dir: &Path) -> RuntimeSupervisorActor {
    let (_tx, rx) = mpsc::channel(64);
    let mut actor = RuntimeSupervisorActor::new(
        RuntimeSupervisorConfig {
            state_dir: dir.to_path_buf(),
            fallback_environment_id: "env-test".parse().unwrap(),
            executable: None,
            idle_timeout: Duration::from_secs(60),
            retry_base_ms: 100,
            retry_max_ms: 1_000,
        },
        SupervisionRegistry::new(),
        Arc::new(tokio::sync::Notify::new()),
        watch::Sender::new(None),
        watch::Sender::new(HostActivity::Idle),
        rx,
        CancellationToken::new(),
    );
    actor.drain_timeout = Duration::from_millis(120);
    actor.sigterm_grace = Duration::from_millis(120);
    actor
}

fn fake_active_runtime(child: RuntimeChild, pid: u32) -> ActiveRuntime {
    let (parent, peer) = std::os::unix::net::UnixStream::pair().unwrap();
    parent.set_nonblocking(true).unwrap();
    let tokio_parent = UnixStream::from_std(parent).unwrap();
    let session = MuxSession::open_local_unix(
        tokio_parent,
        SessionRole::Initiator,
        SessionOptions::default(),
    )
    .unwrap();
    drop(peer);
    let internal = RuntimeClient::new(RpcClient::new(session.clone()));
    ActiveRuntime {
        generation: 1,
        pid,
        child,
        session,
        internal,
        expected_exit: false,
        started_at: Instant::now(),
    }
}

#[tokio::test(start_paused = true)]
async fn sim_runtime_shutdown_drain_terminate_kill_escalation_and_reap() {
    let dir = temp_state_dir("sigo-rt-sim-escalate");

    // Drain-ignoring + SIGTERM-ignoring child: SIGTERM at drain deadline, SIGKILL after grace.
    let mut actor = test_actor(&dir);
    let fake = FakeChild::new(Some(Duration::from_secs(30)), false);
    let signals_ref = Arc::clone(&fake.signals);
    let started = Instant::now();
    actor
        .stop_runtime_escalating(fake_active_runtime(RuntimeChild::Fake(fake), 4242), "test")
        .await;
    let elapsed = started.elapsed();
    assert_eq!(elapsed, Duration::from_millis(240));
    let recorded = signals_ref.lock_unpoisoned().clone();
    assert_eq!(recorded, vec![Signal::Terminate, Signal::Kill]);
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_request_that_arrives_before_the_exit_is_handled_starts_another_runtime() {
    let dir = temp_state_dir("sigo-rt-exit-race");
    let mut actor = test_actor(&dir);
    actor.config.executable = Some(dir.join("next-runtime"));
    let mut fake = FakeChild::new(None, true);
    fake.signal(Signal::Kill);
    actor.state.active = Some(fake_active_runtime(RuntimeChild::Fake(fake), 4245));

    let started = actor.ensure_active(RuntimeWakeSource::Request).await;

    let message = started
        .err()
        .expect("the exited Runtime is not used")
        .to_string();
    assert!(message.contains("next-runtime"), "{message}");
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test(start_paused = true)]
async fn sim_runtime_exits_during_drain_and_is_reaped_before_deadline() {
    let dir = temp_state_dir("sigo-rt-sim-drain");
    let mut actor = test_actor(&dir);
    let fake = FakeChild::new(Some(Duration::from_millis(40)), true);
    let signals = Arc::clone(&fake.signals);
    let started = Instant::now();
    actor
        .stop_runtime_escalating(fake_active_runtime(RuntimeChild::Fake(fake), 4243), "test")
        .await;
    assert_eq!(started.elapsed(), Duration::from_millis(40));
    assert!(signals.lock_unpoisoned().is_empty());
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test(start_paused = true)]
async fn sim_runtime_sigterm_is_enough_when_child_handles_it() {
    let dir = temp_state_dir("sigo-rt-sim-term");
    let mut actor = test_actor(&dir);
    let fake = FakeChild::new(Some(Duration::from_secs(30)), true);
    let signals = Arc::clone(&fake.signals);
    let started = Instant::now();
    actor
        .stop_runtime_escalating(fake_active_runtime(RuntimeChild::Fake(fake), 4244), "test")
        .await;
    assert_eq!(started.elapsed(), Duration::from_millis(120));
    assert_eq!(*signals.lock_unpoisoned(), vec![Signal::Terminate]);
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test(start_paused = true)]
async fn sim_runtime_state_watch_starts_from_disk_and_tracks_updates_without_polling() {
    let dir = temp_state_dir("sigo-rt-sim-state");
    let initial = RuntimeStateSnapshot {
        revision: 1,
        demand: Some(sigo_protocol::runtime::v1::RuntimeDemand {
            wake_now: false,
            next_wake_at_ms: Some(12345),
        }),
        ..Default::default()
    };
    sigo_protocol::runtime_state::write_runtime_state(&dir, &initial, None).unwrap();
    let mut actor = test_actor(&dir);
    let mut rx = actor.state_tx.subscribe();
    actor.reload_snapshot_from_disk();
    assert!(rx.has_changed().unwrap());
    assert_eq!(
        rx.borrow_and_update().as_ref().and_then(State::next_wake),
        Some(12345)
    );
    fs::remove_file(dir.join("runtime-state.pb")).unwrap();
    actor.handle_state_update(Some(Ok(Some(StateUpdate::turn(true)))));
    assert!(rx.has_changed().unwrap());
    assert!(
        rx.borrow_and_update()
            .as_ref()
            .is_some_and(State::turn_running)
    );
    actor.handle_state_update(Some(Ok(None)));
    assert!(!rx.has_changed().unwrap());
    actor.handle_state_update(Some(Ok(Some(StateUpdate::turn(false)))));
    assert!(rx.has_changed().unwrap());
    assert!(
        !rx.borrow_and_update()
            .as_ref()
            .is_some_and(State::turn_running)
    );
    drop(actor);
    assert!(rx.changed().await.is_err());
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test(start_paused = true)]
async fn sim_a_bot_turn_counts_only_while_the_runtime_that_reported_it_runs() {
    let dir = temp_state_dir("sigo-rt-sim-activity");
    let mut actor = test_actor(&dir);
    let activity = actor.activity_tx.subscribe();
    let report = |running| Some(Ok(Some(StateUpdate::turn(running))));

    // Without a Runtime process there is no turn, whatever the last report said.
    actor.handle_state_update(report(true));
    actor.publish_activity();
    assert_eq!(*activity.borrow(), HostActivity::Idle);

    let fake = FakeChild::new(None, true);
    actor.state.active = Some(fake_active_runtime(RuntimeChild::Fake(fake), 4245));
    actor.publish_activity();
    assert_eq!(*activity.borrow(), HostActivity::BotTurnRunning);
    actor.handle_state_update(report(false));
    actor.publish_activity();
    assert_eq!(*activity.borrow(), HostActivity::Idle);

    actor.handle_state_update(report(true));
    actor.publish_activity();
    actor.handle_child_exit(1, 4245, Some(1));
    actor.publish_activity();
    assert_eq!(*activity.borrow(), HostActivity::Idle);
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test(start_paused = true)]
async fn sim_unfinished_work_wakes_the_runtime_again_after_a_crash() {
    let dir = temp_state_dir("sigo-rt-sim-unfinished");
    let report = |wake_now| Some(Ok(Some(StateUpdate::demand(wake_now))));
    let pause_after = |actor: &mut RuntimeSupervisorActor, exit_code| {
        actor.state.wake_deadline = None;
        let fake = FakeChild::new(None, true);
        let mut runtime = fake_active_runtime(RuntimeChild::Fake(fake), 4246);
        runtime.expected_exit = exit_code == Some(0);
        actor.state.active = Some(runtime);
        // As after every start that succeeds.
        actor.state.consecutive_failures = 0;
        actor.state.retry_not_before_ms = None;
        actor.handle_child_exit(1, 4246, exit_code);
        let due = actor.state.wake_deadline?;
        Some(due.saturating_duration_since(Instant::now()).as_millis())
    };

    let mut actor = test_actor(&dir);
    actor.handle_state_update(report(true));
    // The bounds of this actor are 100 ms and 1 s.
    let pauses: Vec<_> = (0..6)
        .map(|_| pause_after(&mut actor, None).unwrap())
        .collect();
    for (pause, at_most) in pauses.iter().zip([0, 100, 300, 700, 900, 900]) {
        // The time that the test itself takes makes them a little shorter.
        let in_bounds = *pause <= at_most && *pause + 50 > at_most;
        assert!(in_bounds, "{pauses:?}");
    }

    assert_eq!(pause_after(&mut actor, Some(0)), None);
    assert_eq!(pause_after(&mut actor, Some(1)), Some(0));
    actor.handle_state_update(report(false));
    assert_eq!(pause_after(&mut actor, Some(1)), None);

    // A start that fails is tried again too.
    let mut actor = test_actor(&dir);
    actor
        .trigger_background_wake(RuntimeWakeSource::Schedule)
        .await;
    assert!(actor.state.active.is_none());
    assert!(actor.state.wake_deadline.is_some());
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test(start_paused = true)]
async fn a_start_committed_before_publication_wakes_runtime_on_boot_and_after_a_crash() {
    let dir = temp_state_dir("sigo-attempt-recovery");
    sigo_host_state::set_unfinished_attempts(&dir, true).unwrap();
    assert!(crate::has_configured_work(&dir));
    let mut actor = test_actor(&dir);
    actor.config.executable = Some(dir.join("missing-runtime"));
    actor.handle_command(Command::ReconcileStartup).await;
    assert!(actor.state.wake_deadline.is_some() || actor.state.active.is_some());
    let fake = FakeChild::new(None, true);
    actor.state.active = Some(fake_active_runtime(RuntimeChild::Fake(fake), 4246));
    actor.state.wake_deadline = None;
    actor.handle_child_exit(1, 4246, Some(1));
    assert!(actor.state.wake_deadline.is_some());
    sigo_host_state::set_unfinished_attempts(&dir, false).unwrap();
    assert!(!crate::has_configured_work(&dir));
    assert!(!actor.has_unfinished_work());
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test(start_paused = true)]
async fn sim_runtime_supervisor_never_spawns_without_runtime_state() {
    let dir = temp_state_dir("sigo-rt-sim-idle");
    let missing_exe = dir.join("must-never-spawn");
    let sup = RuntimeSupervisor::new(
        RuntimeSupervisorConfig {
            state_dir: dir.clone(),
            fallback_environment_id: "env-test".parse().unwrap(),
            executable: Some(missing_exe.clone()),
            idle_timeout: Duration::from_secs(60),
            retry_base_ms: 500,
            retry_max_ms: 5_000,
        },
        SupervisionRegistry::new(),
    );
    sup.reconcile_startup_demand().await;
    tokio::task::yield_now().await;
    assert_eq!(sup.active_pid(), None);
    assert!(!dir.join("runtime-state.pb").exists());
    sup.shutdown().await;
    assert!(!missing_exe.exists());
    let _ = fs::remove_dir_all(&dir);
}
