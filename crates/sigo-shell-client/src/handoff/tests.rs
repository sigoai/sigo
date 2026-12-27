use std::time::Duration;

use sigo_environment_client::{
    ChannelError, CorePowerEvent, EnvironmentClientError, EnvironmentClientOptions,
    EnvironmentConnectionPort, EnvironmentConnector, HandoffReport as Report, TransportTarget,
    handoff_reply,
};
use sigo_types::time::SystemClock;
use tokio::sync::mpsc;

use super::*;
use sigo_environment_client::PowerEvents;
use sigo_terminal_client::{HANDOFF_DWELL_MS, HANDOFF_TTL_MS, PresenceSample, ScreenLockEvent};
use sigo_types::BoxFuture;
use std::sync::{Arc, Mutex};

/// Host daemon that records handoff reports, and that a test can restart.
#[derive(Clone)]
struct FakeDaemon {
    reports: mpsc::Sender<Report>,
    restart: watch::Sender<u64>,
    pause_reply: watch::Sender<bool>,
}

impl EnvironmentConnector for FakeDaemon {
    fn connect<'a>(
        &'a self,
        _target: &'a TransportTarget,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, ChannelError>> {
        let connection: Box<dyn EnvironmentConnectionPort> = Box::new(self.clone());
        Box::pin(async move { Ok(connection) })
    }
}

impl EnvironmentConnectionPort for FakeDaemon {
    fn unary_rpc_bytes<'a>(
        &'a self,
        method: &'a str,
        request: Vec<u8>,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<Vec<u8>, EnvironmentClientError>> {
        Box::pin(async move {
            let (reply, report) = handoff_reply(method, &request)?;
            if let Some(report) = report {
                let _ = self.reports.send(report).await;
                let _ = self
                    .pause_reply
                    .subscribe()
                    .wait_for(|paused| !*paused)
                    .await;
            }
            Ok(reply)
        })
    }

    fn close(&self) {}

    fn wait_closed(&self) -> BoxFuture<'_, Option<sigo_environment_client::ChannelClose>> {
        let mut restart = self.restart.subscribe();
        Box::pin(async move {
            let _ = restart.changed().await;
            Some(sigo_environment_client::ChannelClose::Lost(String::from(
                "daemon restarted",
            )))
        })
    }
}

async fn connect(daemon: FakeDaemon) -> EnvironmentClient {
    EnvironmentClient::connect_with_ports(
        TransportTarget::Local {
            state_dir: std::path::PathBuf::from("/nonexistent"),
        },
        Arc::new(daemon),
        Arc::new(SystemClock),
        EnvironmentClientOptions::default(),
    )
    .await
    .expect("fake daemon connects")
}

struct Fixture {
    controller: HandoffController,
    demand: WindowDemand,
    environment: watch::Sender<Option<EnvironmentClient>>,
    core: watch::Sender<Option<ConnectedCoreHandle>>,
    layout: watch::Sender<Option<HandoffTarget>>,
    signals: Signals,
    task: tokio::task::JoinHandle<()>,
    daemon: FakeDaemon,
    reports: mpsc::Receiver<Report>,
    shutdown: CancellationToken,
}

impl Fixture {
    async fn connected() -> Self {
        let (tx, reports) = mpsc::channel(16);
        let daemon = FakeDaemon {
            reports: tx,
            restart: watch::channel(0).0,
            pause_reply: watch::channel(false).0,
        };
        let env = connect(daemon.clone()).await;
        let (environment, host) = watch::channel(Some(env));
        let demand = WindowDemand::new(false);
        let (signals, presence) = Signals::new(PresenceSample::Active);
        let (layout, focus) = watch::channel::<Option<HandoffTarget>>(None);
        let (core, core_changes) = watch::channel(None);
        let shutdown = CancellationToken::new();
        let (controller, actor) = HandoffController::start(
            HandoffSources {
                environment: host,
                window: demand.clone(),
                layout: focus,
                core: core_changes,
                project: |target, _| target.clone(),
                presence,
            },
            shutdown.clone(),
        );
        let task = tokio::spawn(actor);
        let mut fixture = Self {
            controller,
            demand,
            environment,
            core,
            layout,
            signals,
            task,
            daemon,
            reports,
            shutdown,
        };
        assert_eq!(fixture.next_report().await, Report::Focus(None));
        assert_eq!(fixture.next_report().await, Report::Presence(false));
        fixture
    }

    async fn stop(self) {
        self.shutdown.cancel();
        self.task.await.unwrap();
        drop(self.core);
    }

    async fn next_report(&mut self) -> Report {
        tokio::time::timeout(Duration::from_secs(60), self.reports.recv())
            .await
            .expect("the Host daemon receives a report")
            .expect("the fake daemon is alive")
    }
}

/// Scripted system signals behind [`PresenceSources`].
struct Signals {
    sample: Arc<Mutex<PresenceSample>>,
    lock: watch::Sender<Option<ScreenLockEvent>>,
    power: PowerEvents,
}

impl Signals {
    fn new(sample: PresenceSample) -> (Self, PresenceSources) {
        let sample = Arc::new(Mutex::new(sample));
        let (lock, screen_lock) = watch::channel(None);
        let power = PowerEvents::new();
        let read = Arc::clone(&sample);
        let sources = PresenceSources {
            sample: Box::new(move || *read.lock().unwrap()),
            screen_lock,
            power: power.subscribe(),
        };
        let signals = Self {
            sample,
            lock,
            power,
        };
        (signals, sources)
    }

    fn set_sample(&self, sample: PresenceSample) {
        *self.sample.lock().unwrap() = sample;
    }
}

fn terminal(id: &str) -> HandoffTarget {
    HandoffTarget {
        core_id: CoreId::from_static("c1"),
        terminal_id: id.parse().unwrap(),
        title: String::from("handoff-probe"),
    }
}

#[tokio::test]
async fn replacing_a_host_abandons_its_pending_reply_before_replaying() {
    let mut fixture = Fixture::connected().await;
    fixture.daemon.pause_reply.send_replace(true);
    fixture.demand.set_open(true);
    fixture.layout.send_replace(Some(terminal("t7")));
    let focus = Report::Focus(Some("t7".into()));
    assert_eq!(fixture.next_report().await, focus);

    let mut replacement = fixture.daemon.clone();
    replacement.pause_reply = watch::channel(false).0;
    fixture
        .environment
        .send_replace(Some(connect(replacement).await));
    assert_eq!(fixture.next_report().await, focus);
    assert_eq!(fixture.next_report().await, Report::Presence(false));
    let mut snapshots = fixture.controller.subscribe();
    let state = snapshots
        .wait_for(|state| state.presence_reports_sent == 2)
        .await
        .unwrap()
        .clone();
    assert_eq!(
        state.focus_reports_sent, 2,
        "only the initial and replacement reports count"
    );
    fixture.stop().await;
}

#[tokio::test]
async fn replacing_the_host_replays_the_latest_focus_before_presence() {
    let mut fixture = Fixture::connected().await;
    fixture.demand.set_open(true);
    fixture.layout.send_replace(Some(terminal("t7")));
    let focus = Report::Focus(Some("t7".into()));
    assert_eq!(fixture.next_report().await, focus);
    let replacement = connect(fixture.daemon.clone()).await;
    fixture.environment.send_replace(Some(replacement));
    assert_eq!(fixture.next_report().await, focus);
    assert_eq!(fixture.next_report().await, Report::Presence(false));
    fixture.stop().await;
}

#[tokio::test]
async fn handoff_closing_the_window_clears_focus_so_a_later_lock_surfaces_nothing() {
    let mut fixture = Fixture::connected().await;
    let demand = fixture.demand.clone();
    demand.set_open(true);
    // The watch has seen the open window once it holds its work lease.
    while demand.snapshot().active_work.is_empty() {
        tokio::task::yield_now().await;
    }
    let dwelt_since = current_unix_ms() - HANDOFF_DWELL_MS - 1_000;
    let focused = fixture
        .controller
        .report_focus_async(Some(terminal("t7")), Some(dwelt_since))
        .await;
    assert_eq!(
        fixture.next_report().await,
        Report::Focus(Some(String::from("t7")))
    );

    demand.set_open(false);
    assert_eq!(fixture.next_report().await, Report::Focus(None));

    let locked = fixture.controller.lock_screen_async(None).await;
    assert_eq!(locked.focus_reports_sent, focused.focus_reports_sent + 1);
    assert!(locked.phase.is_away());
    assert!(locked.phase.entry().is_none());
    fixture.stop().await;
}

#[tokio::test(start_paused = true)]
async fn handoff_presence_watch_reports_each_flip_of_the_system_signals() {
    let mut fixture = Fixture::connected().await;
    // The window is closed: presence still has to reach the Host daemon.
    fixture
        .signals
        .lock
        .send_replace(Some(ScreenLockEvent::Locked));
    assert_eq!(fixture.next_report().await, Report::Presence(true));
    fixture
        .signals
        .lock
        .send_replace(Some(ScreenLockEvent::Unlocked));
    assert_eq!(fixture.next_report().await, Report::Presence(false));

    fixture.signals.power.publish(CorePowerEvent::Suspend);
    assert_eq!(fixture.next_report().await, Report::Presence(true));
    fixture.signals.power.publish(CorePowerEvent::Resume);
    assert_eq!(fixture.next_report().await, Report::Presence(false));

    fixture.signals.set_sample(PresenceSample::Idle);
    let changed_at = Instant::now();
    assert_eq!(fixture.next_report().await, Report::Presence(true));
    assert!(changed_at.elapsed() <= PRESENCE_POLL);
    fixture.signals.set_sample(PresenceSample::Active);
    assert_eq!(fixture.next_report().await, Report::Presence(false));

    fixture.stop().await;
}

#[tokio::test(start_paused = true)]
async fn handoff_restarted_daemon_learns_focus_then_away_again() {
    let mut fixture = Fixture::connected().await;
    let dwelt_since = current_unix_ms() - HANDOFF_DWELL_MS - 1_000;
    let _ = fixture
        .controller
        .report_focus_async(Some(terminal("t7")), Some(dwelt_since))
        .await;
    let focus = Report::Focus(Some(String::from("t7")));
    assert_eq!(fixture.next_report().await, focus);
    fixture
        .signals
        .lock
        .send_replace(Some(ScreenLockEvent::Locked));
    assert_eq!(fixture.next_report().await, Report::Presence(true));

    fixture
        .daemon
        .restart
        .send_modify(|restarts| *restarts += 1);
    assert_eq!(fixture.next_report().await, focus);
    assert_eq!(fixture.next_report().await, Report::Presence(true));
    assert!(fixture.controller.snapshot().phase.entry().is_some());

    fixture.stop().await;
}

#[tokio::test]
async fn handoff_controller_enforces_dwell_lock_unlock_and_remote_clear() {
    let fixture = Fixture::connected().await;
    let controller = &fixture.controller;
    let target = HandoffTarget {
        core_id: CoreId::from_static("c1"),
        terminal_id: TerminalId::from_static("t7"),
        title: String::from("handoff-probe"),
    };

    // Brief glance (2s < 30s) -> no handoff on lock.
    let _ = controller
        .report_focus_async(Some(target.clone()), Some(10_000))
        .await;
    let locked_brief = controller.lock_screen_async(Some(12_000)).await;
    assert!(locked_brief.phase.is_away());
    assert!(locked_brief.phase.entry().is_none());

    // Unlock, clear focus, reopen, dwell 31s -> handoff surfaces.
    let _ = controller.unlock_screen_async(Some(13_000)).await;
    let _ = controller.report_focus_async(None, Some(14_000)).await;
    let _ = controller
        .report_focus_async(Some(target), Some(20_000))
        .await;
    let surfaced = controller
        .lock_screen_async(Some(20_000 + HANDOFF_DWELL_MS + 1_000))
        .await;
    let entry = surfaced.phase.entry().unwrap();
    assert_eq!(entry.terminal_id.as_str(), "t7");
    assert_eq!(entry.expires_at_ms - entry.left_at_ms, HANDOFF_TTL_MS);

    // Unlock clears handoff.
    let unlocked = controller.unlock_screen_async(Some(55_000)).await;
    assert!(unlocked.phase.entry().is_none());
    assert!(!unlocked.phase.is_away());

    // Relock resurfaces; remote open clears it.
    let relocked = controller.lock_screen_async(Some(56_000)).await;
    assert!(relocked.phase.entry().is_some());
    let cleared = controller
        .report_remote_opened(&CoreId::from_static("c1"), &TerminalId::from_static("t7"))
        .await;
    assert!(cleared.phase.entry().is_none());
    assert!(cleared.phase.is_away());
    fixture.stop().await;
}
