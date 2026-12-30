use std::collections::VecDeque;
use std::sync::Mutex as StdMutex;

use sigo_environment_client::HostActivity;
use tokio::sync::Notify;

use super::*;

const BUNDLED: &str = "0.2.0";

fn version(text: &str) -> SemVer {
    SemVer::parse(text).unwrap()
}

fn daemon(text: &str, compatible: bool, activity: Option<HostActivity>) -> HostObservation {
    HostObservation {
        serving: Some(ServingDaemon {
            version: Some(version(text)),
            compatible,
            activity,
        }),
        needs_newer_desktop: false,
        service_owned: true,
        permission: ServicePermission::Allowed,
    }
}

fn current() -> HostObservation {
    daemon(BUNDLED, true, Some(HostActivity::Idle))
}

fn nothing(permission: ServicePermission) -> HostObservation {
    HostObservation {
        serving: None,
        needs_newer_desktop: false,
        service_owned: false,
        permission,
    }
}

fn failed() -> UpdateFailure {
    UpdateFailure::Failed {
        details: String::from("rolled back"),
    }
}

struct FakePort {
    converges: bool,
    /// The last one repeats.
    observations: StdMutex<VecDeque<HostObservation>>,
    update_result: Result<(), UpdateFailure>,
    /// The result of every other request.
    request_result: Result<(), UpdateFailure>,
    update_time: Duration,
    idle: Notify,
    command_issue: StdMutex<CommandIssue>,
    calls: StdMutex<Vec<&'static str>>,
}

impl FakePort {
    fn new(observations: impl IntoIterator<Item = HostObservation>) -> Self {
        Self {
            converges: true,
            observations: StdMutex::new(observations.into_iter().collect()),
            update_result: Ok(()),
            request_result: Ok(()),
            update_time: Duration::ZERO,
            idle: Notify::new(),
            command_issue: StdMutex::default(),
            calls: StdMutex::default(),
        }
    }

    fn call(&self, name: &'static str) {
        self.calls.lock().unwrap().push(name);
    }

    fn request(&self, name: &'static str) -> BoxFuture<'_, Result<(), UpdateFailure>> {
        self.call(name);
        Box::pin(std::future::ready(self.request_result.clone()))
    }

    fn look(&self) -> HostObservation {
        let mut observations = self.observations.lock().unwrap();
        if observations.len() > 1 {
            observations.pop_front().unwrap()
        } else {
            observations.front().unwrap().clone()
        }
    }

    fn calls(&self) -> Vec<&'static str> {
        self.calls.lock().unwrap().clone()
    }
}

impl HostServicePort for FakePort {
    fn converges_on(&self) -> Option<SemVer> {
        self.converges.then(|| version(BUNDLED))
    }

    fn observe(&self) -> BoxFuture<'_, HostObservation> {
        Box::pin(std::future::ready(self.look()))
    }

    fn permission(&self) -> BoxFuture<'_, Option<ServicePermission>> {
        Box::pin(std::future::ready(Some(self.look().permission)))
    }

    fn update(&self) -> BoxFuture<'_, Result<(), UpdateFailure>> {
        self.call("update");
        Box::pin(async {
            tokio::time::sleep(self.update_time).await;
            self.update_result.clone()
        })
    }

    fn idle(&self) -> BoxFuture<'_, ()> {
        Box::pin(self.idle.notified())
    }

    fn turn_on(&self) -> BoxFuture<'_, Result<(), UpdateFailure>> {
        self.request("turn on")
    }

    fn restart(&self) -> BoxFuture<'_, Result<(), UpdateFailure>> {
        self.call("restart");
        Box::pin(async {
            tokio::time::sleep(self.update_time).await;
            self.request_result.clone()
        })
    }

    fn turn_off(&self) -> BoxFuture<'_, Result<(), UpdateFailure>> {
        self.request("turn off")
    }

    fn remove(&self) -> BoxFuture<'_, Result<(), UpdateFailure>> {
        self.request("remove")
    }

    fn install_command(&self) -> BoxFuture<'_, ()> {
        self.call("install command");
        *self.command_issue.lock().unwrap() = CommandIssue::None;
        Box::pin(std::future::ready(()))
    }

    fn command_issue(&self) -> BoxFuture<'_, CommandIssue> {
        Box::pin(std::future::ready(*self.command_issue.lock().unwrap()))
    }

    fn start_failure(&self) -> BoxFuture<'_, StartFailure> {
        Box::pin(async {
            StartFailure {
                attempts: 4,
                damaged: false,
                details: String::from("store_corrupt"),
            }
        })
    }
}

fn store(port: FakePort) -> (HostServiceStore, Arc<FakePort>) {
    let port = Arc::new(port);
    let (store, task) = HostServiceStore::new(Arc::<FakePort>::clone(&port));
    drop(tokio::spawn(task.run()));
    (store, port)
}

/// Every state the store publishes while `work` runs, without the first one.
async fn states_during(
    store: &HostServiceStore,
    work: impl Future<Output = ()>,
) -> Vec<HostService> {
    let mut changes = store.subscribe();
    changes.mark_unchanged();
    let mut seen = Vec::new();
    tokio::pin!(work);
    loop {
        tokio::select! {
            biased;
            changed = changes.changed() => {
                changed.unwrap();
                seen.push(changes.borrow_and_update().clone());
            }
            () = &mut work => break,
        }
    }
    if changes.has_changed().unwrap() {
        seen.push(changes.borrow_and_update().clone());
    }
    seen
}

#[tokio::test(start_paused = true)]
async fn the_bundled_version_opens_the_workbench_without_an_update() {
    let (store, port) = store(FakePort::new([current()]));
    assert_eq!(
        states_during(&store, store.converge_at_launch()).await,
        [HostService::Running]
    );
    assert_eq!(port.calls(), [""; 0]);
}

#[tokio::test(start_paused = true)]
async fn an_older_service_is_updated_before_the_workbench_opens() {
    for compatible in [false, true] {
        let mut port = FakePort::new([daemon("0.1.25", compatible, None), current()]);
        port.update_time = Duration::from_secs(5);
        let (store, port) = store(port);
        assert_eq!(
            states_during(&store, store.converge_at_launch()).await,
            [HostService::Updating, HostService::Running]
        );
        assert_eq!(port.calls(), ["update"]);
    }
}

#[tokio::test(start_paused = true)]
async fn an_update_within_a_second_shows_only_the_loading_shape() {
    let mut port = FakePort::new([daemon("0.1.30", true, None), current()]);
    port.update_time = Duration::from_millis(900);
    let (store, _) = store(port);
    assert_eq!(
        states_during(&store, store.converge_at_launch()).await,
        [HostService::Running]
    );
}

#[tokio::test(start_paused = true)]
async fn a_daemon_that_the_service_does_not_own_is_replaced_at_the_same_version() {
    let child = HostObservation {
        service_owned: false,
        ..current()
    };
    let (store, port) = store(FakePort::new([child, current()]));
    store.converge_at_launch().await;
    assert_eq!(port.calls(), ["update"]);
    assert_eq!(store.current(), HostService::Running);
}

#[tokio::test(start_paused = true)]
async fn a_failed_update_is_not_repeated_until_the_person_tries_again() {
    let mut port = FakePort::new([daemon("0.1.25", false, None)]);
    port.update_result = Err(failed());
    let (store, port) = store(port);
    store.converge_at_launch().await;
    let failure = HostService::UpdateFailed {
        terminals_open: false,
        details: String::from("rolled back"),
    };
    assert_eq!(store.current(), failure);
    store.look_again().await;
    assert_eq!(store.current(), failure);
    assert_eq!(port.calls(), ["update"]);

    store.try_again().await;
    assert_eq!(port.calls(), ["update", "update"]);
}

#[tokio::test(start_paused = true)]
async fn a_failed_update_of_a_compatible_service_opens_the_workbench() {
    let mut port = FakePort::new([daemon("0.1.30", true, None)]);
    port.update_result = Err(failed());
    let (store, _) = store(port);
    store.converge_at_launch().await;
    assert!(store.current().opens_workbench());
    assert!(matches!(store.current(), HostService::UpdateFailed { .. }));

    // A retry from Settings keeps the workbench that is open.
    assert_eq!(
        states_during(&store, async {
            store.try_again().await;
        })
        .await,
        []
    );
}

#[tokio::test(start_paused = true)]
async fn a_working_bot_keeps_the_old_version_until_it_is_done() {
    let busy = daemon("0.1.30", true, Some(HostActivity::BotTurnRunning));
    let idle = daemon("0.1.30", true, Some(HostActivity::Idle));
    // Another turn starts between the report and the check, so the store waits once more.
    let (store, port) = store(FakePort::new([busy.clone(), busy, idle, current()]));
    let mut launch = tokio::task::JoinSet::new();
    launch.spawn({
        let store = store.clone();
        async move { store.converge_at_launch().await }
    });
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(store.current(), HostService::Running);
    assert_eq!(port.calls(), [""; 0]);

    port.idle.notify_one();
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(port.calls(), [""; 0]);

    port.idle.notify_one();
    tokio::time::sleep(Duration::from_secs(1)).await;
    launch.abort_all();
    assert_eq!(port.calls(), ["update"]);
    assert_eq!(store.current(), HostService::Running);
}

/// Whether Sigo said, before and after `work` changed the service, that it restarts it.
async fn announced_around(store: &HostServiceStore, work: impl Future<Output = ()>) -> [bool; 3] {
    let before = store.restarts();
    tokio::pin!(work);
    let during = tokio::select! {
        () = &mut work => panic!("the work takes longer"),
        () = tokio::time::sleep(Duration::from_secs(2)) => store.restarts(),
    };
    work.await;
    [before, during, store.restarts()]
}

#[tokio::test(start_paused = true)]
async fn a_restart_that_sigo_starts_is_announced_until_it_is_over() {
    for result in [Ok(()), Err(failed())] {
        let mut port = FakePort::new([current()]);
        port.update_time = Duration::from_secs(5);
        port.request_result = result;
        let (store, _) = store(port);
        store.look_again().await;
        assert_eq!(
            announced_around(&store, store.reconnect()).await,
            [false, true, false]
        );
    }
}

#[tokio::test(start_paused = true)]
async fn dropping_a_request_does_not_cancel_the_service_restart() {
    let mut port = FakePort::new([current()]);
    port.update_time = Duration::from_secs(5);
    let (store, port) = store(port);
    store.look_again().await;
    let request = tokio::spawn({
        let store = store.clone();
        async move { store.reconnect().await }
    });
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(store.restarts());
    request.abort();
    let _ = request.await;
    assert!(store.restarts());
    store.install_command().await;
    assert!(!store.restarts());
    assert_eq!(port.calls(), ["restart", "install command"]);
}

#[tokio::test(start_paused = true)]
async fn an_update_under_an_open_workbench_is_announced() {
    let old = daemon("0.1.30", true, Some(HostActivity::Idle));
    let mut port = FakePort::new([old.clone(), old, current()]);
    port.update_time = Duration::from_secs(5);
    port.idle.notify_one();
    let (store, port) = store(port);
    store.look_again().await;
    assert_eq!(
        announced_around(&store, store.update_when_idle()).await,
        [false, true, false]
    );
    assert_eq!(port.calls(), ["update"]);
}

#[tokio::test(start_paused = true)]
async fn turning_off_ends_the_wait_for_a_bot() {
    let busy = daemon("0.1.30", true, Some(HostActivity::BotTurnRunning));
    let (store, port) = store(FakePort::new([busy]));
    let mut launch = tokio::task::JoinSet::new();
    launch.spawn({
        let store = store.clone();
        async move { store.converge_at_launch().await }
    });
    tokio::time::sleep(Duration::from_secs(1)).await;
    store.turn_off().await.unwrap();
    port.idle.notify_one();
    tokio::time::sleep(Duration::from_secs(1)).await;
    launch.abort_all();
    assert_eq!(port.calls(), ["turn off"]);
    assert_eq!(store.current(), HostService::TurnedOff);
}

#[tokio::test(start_paused = true)]
async fn a_newer_service_is_never_replaced() {
    let (store_, port) = store(FakePort::new([daemon("0.3.0", true, None)]));
    store_.converge_at_launch().await;
    assert_eq!(store_.current(), HostService::Running);
    assert_eq!(port.calls(), [""; 0]);

    let mut incompatible = daemon("0.3.0", false, None);
    incompatible.needs_newer_desktop = true;
    // A newer protocol wins over a version that the daemon did not send.
    incompatible.serving.as_mut().unwrap().version = None;
    let (store_, port) = store(FakePort::new([incompatible]));
    store_.converge_at_launch().await;
    assert_eq!(store_.current(), HostService::UpdateDesktop);
    assert_eq!(port.calls(), [""; 0]);
}

#[tokio::test(start_paused = true)]
async fn a_first_launch_installs_and_starts_the_service() {
    let mut port = FakePort::new([nothing(ServicePermission::Allowed), current()]);
    port.update_time = Duration::from_secs(3);
    let (store, port) = store(port);
    assert_eq!(
        states_during(&store, store.converge_at_launch()).await,
        [HostService::Starting, HostService::Running]
    );
    assert_eq!(port.calls(), ["update"]);
}

#[tokio::test(start_paused = true)]
async fn a_computer_that_was_turned_off_stays_off() {
    let (store, port) = store(FakePort::new([nothing(ServicePermission::TurnedOff)]));
    assert_eq!(
        states_during(&store, store.converge_at_launch()).await,
        [HostService::TurnedOff]
    );
    assert_eq!(port.calls(), ["update"]);
}

#[tokio::test(start_paused = true)]
async fn macos_that_blocks_the_service_is_named() {
    let mut port = FakePort::new([nothing(ServicePermission::Allowed)]);
    port.update_result = Err(UpdateFailure::Blocked);
    let (store_, _) = store(port);
    store_.converge_at_launch().await;
    assert_eq!(
        store_.current(),
        HostService::Blocked {
            terminals_open: false
        }
    );

    // The person allowed it in System Settings, and launchd started the service.
    let (store_, _) = store(FakePort::new([
        nothing(ServicePermission::Blocked),
        current(),
    ]));
    store_.look_again().await;
    store_.look_again().await;
    assert_eq!(store_.current(), HostService::Running);
}

#[tokio::test(start_paused = true)]
async fn a_service_that_cannot_start_says_how_often_it_tried() {
    let mut port = FakePort::new([nothing(ServicePermission::Allowed)]);
    port.update_result = Err(failed());
    let (store, _) = store(port);
    store.converge_at_launch().await;
    assert_eq!(
        store.current(),
        HostService::StartFailed {
            attempts: 4,
            damaged: false,
            details: String::from("rolled back\nstore_corrupt"),
        }
    );
}

#[tokio::test(start_paused = true)]
async fn a_build_that_does_not_converge_never_runs_the_updater() {
    let mut port = FakePort::new([daemon("0.1.25", true, None)]);
    port.converges = false;
    let (store, port) = store(port);
    store.converge_at_launch().await;
    assert_eq!(store.current(), HostService::Running);
    assert_eq!(port.calls(), [""; 0]);
}

#[tokio::test(start_paused = true)]
async fn only_a_running_service_can_be_unreachable() {
    let (store, _) = store(FakePort::new([current()]));
    store.set_lost_since(Some(5)).await;
    assert_eq!(store.current(), HostService::Loading);
    store.converge_at_launch().await;
    store.set_lost_since(Some(5)).await;
    assert_eq!(store.current(), HostService::Unreachable { lost_at_ms: 5 });
    assert!(store.current().opens_workbench());
    store.set_lost_since(None).await;
    assert_eq!(store.current(), HostService::Running);
}

#[test]
fn the_state_crosses_the_bridge_as_a_tagged_union() {
    let failed = HostService::UpdateFailed {
        terminals_open: true,
        details: String::from("why"),
    };
    assert_eq!(
        serde_json::to_value(failed).unwrap(),
        serde_json::json!({ "kind": "updateFailed", "terminalsOpen": true, "details": "why" })
    );
}

#[tokio::test(start_paused = true)]
async fn allowing_a_blocked_service_is_noticed_without_a_button() {
    let (store, port) = store(FakePort::new([
        nothing(ServicePermission::Blocked),
        nothing(ServicePermission::Allowed),
    ]));
    let started = Instant::now();
    store.wait_until_allowed().await;
    assert_eq!(started.elapsed(), PERMISSION_RECHECK * 2);

    // The person was faster than the first look.
    *port.observations.lock().unwrap() = [nothing(ServicePermission::Allowed)].into();
    store.wait_until_allowed().await;
    assert_eq!(started.elapsed(), PERMISSION_RECHECK * 3);
}

#[tokio::test(start_paused = true)]
async fn turning_on_moves_an_older_runtime_to_the_bundled_one() {
    // The update that ran while the service was off had failed, so the old runtime starts first.
    let old = daemon("0.1.30", true, Some(HostActivity::Idle));
    let (store_, port) = store(FakePort::new([old.clone(), current()]));
    store_.turn_off().await.unwrap();
    assert_eq!(store_.turn_on().await, Ok(()));
    assert_eq!(port.calls(), ["turn off", "turn on", "update"]);
    assert_eq!(store_.current(), HostService::Running);

    let mut port = FakePort::new([old]);
    port.update_result = Err(failed());
    let (store_, _) = store(port);
    assert_eq!(store_.turn_on().await, Ok(()));
    let failure = HostService::UpdateFailed {
        terminals_open: true,
        details: String::from("rolled back"),
    };
    assert_eq!(store_.current(), failure);
}

#[tokio::test(start_paused = true)]
async fn turning_on_installs_a_service_that_was_removed() {
    let (store, port) = store(FakePort::new([
        nothing(ServicePermission::Allowed),
        current(),
    ]));
    assert_eq!(store.turn_on().await, Ok(()));
    assert_eq!(port.calls(), ["turn on", "update"]);
    assert_eq!(store.current(), HostService::Running);
}

#[tokio::test(start_paused = true)]
async fn turning_on_waits_for_a_bot_that_the_old_version_resumed() {
    let busy = daemon("0.1.30", true, Some(HostActivity::BotTurnRunning));
    let idle = daemon("0.1.30", true, Some(HostActivity::Idle));
    let (store, port) = store(FakePort::new([
        nothing(ServicePermission::TurnedOff),
        nothing(ServicePermission::TurnedOff),
        busy,
        idle,
        current(),
    ]));
    let mut run = tokio::task::JoinSet::new();
    run.spawn({
        let store = store.clone();
        async move { store.converge_at_launch().await }
    });
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(store.turn_on().await, Ok(()));
    assert_eq!(store.current(), HostService::Running);
    assert_eq!(port.calls(), ["update", "turn on"]);

    port.idle.notify_one();
    tokio::time::sleep(Duration::from_secs(1)).await;
    run.abort_all();
    assert_eq!(port.calls(), ["update", "turn on", "update"]);
}

#[tokio::test(start_paused = true)]
async fn a_service_that_does_not_turn_on_says_why() {
    let mut port = FakePort::new([nothing(ServicePermission::TurnedOff)]);
    port.request_result = Err(failed());
    let (store_, _) = store(port);
    assert_eq!(store_.turn_on().await, Err(failed()));
    assert_eq!(store_.current(), HostService::TurnedOff);

    let mut port = FakePort::new([nothing(ServicePermission::Blocked)]);
    port.request_result = Err(UpdateFailure::Blocked);
    let (store_, port) = store(port);
    assert_eq!(store_.turn_on().await, Ok(()));
    let blocked = HostService::Blocked {
        terminals_open: false,
    };
    assert_eq!(store_.current(), blocked);
    assert_eq!(port.calls(), ["turn on"]);
}

#[tokio::test(start_paused = true)]
async fn a_failed_turn_off_settles_on_what_still_runs() {
    // The service was disabled and stopped, and only the last answer got lost.
    let mut port = FakePort::new([nothing(ServicePermission::TurnedOff)]);
    port.request_result = Err(failed());
    let (store_, _) = store(port);
    store_.look_again().await;
    assert_eq!(store_.turn_off().await, Err(failed()));
    assert_eq!(store_.current(), HostService::TurnedOff);

    let mut port = FakePort::new([current()]);
    port.request_result = Err(failed());
    let (store_, _) = store(port);
    store_.look_again().await;
    assert_eq!(store_.remove().await, Err(failed()));
    assert_eq!(store_.current(), HostService::Running);
}

#[tokio::test(start_paused = true)]
async fn installing_the_command_never_updates_and_waits_for_an_update_that_runs() {
    let busy = daemon("0.1.30", true, Some(HostActivity::BotTurnRunning));
    let (store_, port) = store(FakePort::new([busy]));
    store_.converge_at_launch().await;
    store_.install_command().await;
    assert_eq!(port.calls(), ["install command"]);

    let mut port = FakePort::new([daemon("0.1.25", false, None), current()]);
    port.update_time = Duration::from_secs(200);
    let (store_, port) = store(port);
    let started = Instant::now();
    let install = async {
        store_.install_command().await;
        started.elapsed()
    };
    let ((), waited) = tokio::join!(store_.converge_at_launch(), install);
    assert_eq!(waited, Duration::from_secs(200));
    assert_eq!(port.calls(), ["update", "install command"]);
}

#[tokio::test(start_paused = true)]
async fn a_command_in_the_way_is_known_after_launch_and_gone_after_another_try() {
    let port = FakePort::new([current()]);
    *port.command_issue.lock().unwrap() = CommandIssue::Occupied;
    let (store, port) = store(port);
    assert_eq!(store.command_issue(), CommandIssue::None);
    store.converge_at_launch().await;
    assert_eq!(store.command_issue(), CommandIssue::Occupied);
    assert_eq!(store.current(), HostService::Running);
    store.install_command().await;
    assert_eq!(store.command_issue(), CommandIssue::None);
    assert_eq!(port.calls(), ["install command"]);
}

#[tokio::test(start_paused = true)]
async fn losing_the_account_never_overwrites_another_state() {
    let mut port = FakePort::new([daemon("0.1.25", false, None), current()]);
    port.update_time = Duration::from_secs(5);
    let (store, _) = store(port);
    let mut changes = store.subscribe();
    let update = tokio::spawn({
        let store = store.clone();
        async move { store.converge_at_launch().await }
    });
    changes
        .wait_for(|state| *state == HostService::Updating)
        .await
        .unwrap();
    assert_eq!(store.current(), HostService::Updating);
    store.set_lost_since(Some(5)).await;
    update.await.unwrap();
    assert_eq!(store.current(), HostService::Unreachable { lost_at_ms: 5 });
    store.turn_off().await.unwrap();
    store.set_lost_since(None).await;
    assert_eq!(store.current(), HostService::TurnedOff);
}
