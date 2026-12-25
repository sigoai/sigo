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
    update_time: Duration,
    idle: Notify,
    calls: StdMutex<Vec<&'static str>>,
}

impl FakePort {
    fn new(observations: impl IntoIterator<Item = HostObservation>) -> Self {
        Self {
            converges: true,
            observations: StdMutex::new(observations.into_iter().collect()),
            update_result: Ok(()),
            update_time: Duration::ZERO,
            idle: Notify::new(),
            calls: StdMutex::default(),
        }
    }

    fn call(&self, name: &'static str) {
        self.calls.lock().unwrap().push(name);
    }

    fn calls(&self) -> Vec<&'static str> {
        self.calls.lock().unwrap().clone()
    }
}

impl HostServicePort for FakePort {
    fn converges_on(&self) -> Option<SemVer> {
        self.converges.then(|| version(BUNDLED))
    }

    fn observe(&self) -> PortFuture<'_, HostObservation> {
        let mut observations = self.observations.lock().unwrap();
        let next = if observations.len() > 1 {
            observations.pop_front().unwrap()
        } else {
            observations[0].clone()
        };
        Box::pin(std::future::ready(next))
    }

    fn update(&self) -> PortFuture<'_, Result<(), UpdateFailure>> {
        self.call("update");
        Box::pin(async {
            tokio::time::sleep(self.update_time).await;
            self.update_result.clone()
        })
    }

    fn idle(&self) -> PortFuture<'_, ()> {
        Box::pin(self.idle.notified())
    }

    fn turn_on(&self) -> PortFuture<'_, Result<(), UpdateFailure>> {
        self.call("turn on");
        Box::pin(std::future::ready(self.update_result.clone()))
    }

    fn restart(&self) -> PortFuture<'_, Result<(), UpdateFailure>> {
        self.call("restart");
        Box::pin(std::future::ready(Ok(())))
    }

    fn turn_off(&self) -> PortFuture<'_, Result<(), UpdateFailure>> {
        self.call("turn off");
        Box::pin(std::future::ready(Ok(())))
    }

    fn remove(&self) -> PortFuture<'_, Result<(), UpdateFailure>> {
        self.call("remove");
        Box::pin(std::future::ready(Ok(())))
    }

    fn start_failure(&self) -> StartFailure {
        StartFailure {
            attempts: 4,
            damaged: false,
            details: String::from("store_corrupt"),
        }
    }
}

fn store(port: FakePort) -> (HostServiceStore, Arc<FakePort>) {
    let port = Arc::new(port);
    (HostServiceStore::new(Arc::<FakePort>::clone(&port)), port)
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
    let launch = tokio::spawn({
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
    launch.await.unwrap();
    assert_eq!(port.calls(), ["update"]);
    assert_eq!(store.current(), HostService::Running);
}

#[tokio::test(start_paused = true)]
async fn turning_off_ends_the_wait_for_a_bot() {
    let busy = daemon("0.1.30", true, Some(HostActivity::BotTurnRunning));
    let (store, port) = store(FakePort::new([busy]));
    let launch = tokio::spawn({
        let store = store.clone();
        async move { store.converge_at_launch().await }
    });
    tokio::time::sleep(Duration::from_secs(1)).await;
    store.turn_off().await.unwrap();
    port.idle.notify_one();
    launch.await.unwrap();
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
    let (store_, _) = store(FakePort::new([current()]));
    store_.publish(HostService::Blocked {
        terminals_open: false,
    });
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
    store.set_lost_since(Some(5));
    assert_eq!(store.current(), HostService::Loading);
    store.converge_at_launch().await;
    store.set_lost_since(Some(5));
    assert_eq!(store.current(), HostService::Unreachable { lost_at_ms: 5 });
    assert!(store.current().opens_workbench());
    store.set_lost_since(None);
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
    let store = store(FakePort::new([
        nothing(ServicePermission::Blocked),
        nothing(ServicePermission::Blocked),
        nothing(ServicePermission::Allowed),
    ]))
    .0;
    let started = Instant::now();
    store.wait_until_allowed().await;
    assert_eq!(started.elapsed(), PERMISSION_RECHECK * 2);
}
