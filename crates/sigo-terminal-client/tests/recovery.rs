//! How a terminal session gets its streams back (ADR-0093, SIGO-1160): once for each connection
//! generation, with growing pauses while that fails, and with nothing at all to do while the
//! channel is healthy. Asserts what reaches a fake connector and a fake Host daemon.

use sigo_types::id::{CoreId, EnvironmentId};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_environment_client::{
    ChannelClose, ChannelError, CreateTerminalSpec, DaemonDescriptorInfo, DaemonDiagnostics,
    DaemonStatus, EnvironmentCatalog, EnvironmentClient, EnvironmentClientError,
    EnvironmentClientOptions, EnvironmentConnectionPort, EnvironmentConnector, HelloInfo,
    LayoutEditOutcome, LayoutSnapshot, RecordsStreamPort, TransportTarget,
};
use sigo_records::records::{
    ControlHolder, ControlOwner, DownstreamRecord, RecordDecoder, TERMINAL_RECORDS_VERSION,
    TakeResult, TerminalGrid, UnmountReason, UpstreamRecord, encode_downstream,
};
use sigo_terminal_client::{
    GridSize, TerminalAddress, TerminalPane, TerminalPaneConfig, TerminalSession,
    TerminalStreamPriority,
};
use sigo_types::BoxFuture;
use sigo_types::time::SystemClock;
use tokio::sync::{Mutex as AsyncMutex, mpsc, watch};
use tokio::time::Instant;

struct FakeStream {
    up: mpsc::UnboundedSender<Vec<u8>>,
    down: AsyncMutex<mpsc::UnboundedReceiver<Vec<u8>>>,
}

impl RecordsStreamPort for FakeStream {
    fn send(&self, bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
        let sent = self.up.send(bytes).is_ok();
        Box::pin(async move { sent.then_some(()).ok_or(EnvironmentClientError::Closed) })
    }

    fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
        Box::pin(async move { Ok(self.down.lock().await.recv().await) })
    }

    fn close(&self) {}
}

/// The Host daemon's end of one records stream.
struct Lane {
    connection: usize,
    priority: TerminalStreamPriority,
    opened_at: Instant,
    down: Option<mpsc::UnboundedSender<Vec<u8>>>,
    up: mpsc::UnboundedReceiver<Vec<u8>>,
    decoder: RecordDecoder<UpstreamRecord>,
}

impl Lane {
    fn send(&self, record: &DownstreamRecord) {
        let down = self.down.as_ref().expect("the lane is open");
        down.send(encode_downstream(record).unwrap()).unwrap();
    }

    fn control(&self, mount_id: u32, take_id: u32, take: TakeResult, owner: ControlOwner) {
        let taken = take == TakeResult::Taken;
        self.send(&DownstreamRecord::Control {
            mount_id,
            epoch: 3,
            take_id,
            take,
            grid: taken.then_some(TerminalGrid {
                cols: 100,
                rows: 30,
            }),
            owner,
            viewers: Vec::new(),
        });
    }

    /// Every record sent so far.
    fn sent(&mut self) -> Vec<UpstreamRecord> {
        let mut records = Vec::new();
        while let Ok(chunk) = self.up.try_recv() {
            records.extend(self.decoder.push(&chunk).unwrap());
        }
        records
    }
}

#[derive(Default)]
struct HostState {
    /// Whether a new connection is refused.
    refuse_connections: bool,
    /// Whether a new records stream ends before it says `Hello`.
    refuse_streams: bool,
    /// Whether a new records stream stays silent.
    hold_hello: bool,
    /// How long a new connection takes to open.
    connect_takes: Duration,
    dials: Vec<Instant>,
    lanes: Vec<Lane>,
    calls: usize,
    close: Option<watch::Sender<bool>>,
}

/// A fake computer: what its Host daemon saw, and what it does next.
#[derive(Clone, Default)]
struct Host(Arc<Mutex<HostState>>);

impl Host {
    fn with<T>(&self, use_state: impl FnOnce(&mut HostState) -> T) -> T {
        use_state(&mut self.0.lock().unwrap())
    }

    async fn client(&self) -> EnvironmentClient {
        EnvironmentClient::connect_with_ports(
            TransportTarget::Local {
                state_dir: PathBuf::from("/tmp/fake-sigo-terminal-recovery"),
            },
            Arc::new(self.clone()),
            Arc::new(SystemClock),
            EnvironmentClientOptions::default(),
        )
        .await
        .unwrap()
    }

    /// The Secure channel goes away, as a Host daemon restart or a lost network does it.
    fn lose_channel(&self) {
        self.with(|state| {
            for lane in &mut state.lanes {
                lane.down = None;
            }
            if let Some(close) = state.close.take() {
                let _ = close.send(true);
            }
        });
    }

    /// The records streams end on a channel that stays.
    fn end_lanes(&self) {
        self.with(|state| {
            for lane in &mut state.lanes {
                lane.down = None;
            }
        });
    }

    fn opened(&self) -> Vec<(usize, TerminalStreamPriority)> {
        self.with(|state| {
            state
                .lanes
                .iter()
                .map(|lane| (lane.connection, lane.priority))
                .collect()
        })
    }
}

fn unused<T>() -> BoxFuture<'static, Result<T, EnvironmentClientError>> {
    Box::pin(async { Err(EnvironmentClientError::Closed) })
}

struct FakeConnection {
    host: Host,
    index: usize,
    closed: watch::Receiver<bool>,
    watched: AtomicBool,
}

impl EnvironmentConnectionPort for FakeConnection {
    fn hello<'a>(
        &'a self,
        app_version: &'a str,
        _features: &'a [String],
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<HelloInfo, EnvironmentClientError>> {
        Box::pin(async move {
            Ok(HelloInfo {
                protocol_version: 1,
                app_version: app_version.to_owned(),
                features: vec![],
                daemon: Some(DaemonDescriptorInfo {
                    environment_id: EnvironmentId::from_static("env-fake"),
                    app_version: String::from("0.1.0"),
                    pid: 1000,
                    started_at_ms: 1_000,
                    host: String::from("cli"),
                }),
                degraded: vec![],
            })
        })
    }

    fn status(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<DaemonStatus, EnvironmentClientError>> {
        self.host.with(|state| state.calls += 1);
        unused()
    }

    fn diagnostics(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<DaemonDiagnostics, EnvironmentClientError>> {
        self.host.with(|state| state.calls += 1);
        unused()
    }

    fn get_catalog(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<EnvironmentCatalog, EnvironmentClientError>> {
        self.host.with(|state| state.calls += 1);
        unused()
    }

    fn read_layout<'a>(
        &'a self,
        _core_id: &'a CoreId,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutSnapshot, EnvironmentClientError>> {
        self.host.with(|state| state.calls += 1);
        unused()
    }

    fn create_terminal<'a>(
        &'a self,
        _core_id: &'a CoreId,
        _expected_revision: u64,
        _spec: CreateTerminalSpec,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutEditOutcome, EnvironmentClientError>> {
        self.host.with(|state| state.calls += 1);
        unused()
    }

    fn open_terminal_records_stream(
        &self,
        priority: TerminalStreamPriority,
    ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
        if *self.closed.borrow() {
            return Err(ChannelError::Lost(String::from("broken pipe")).into());
        }
        let (up_tx, up) = mpsc::unbounded_channel();
        let (down, down_rx) = mpsc::unbounded_channel();
        let mut lane = Lane {
            connection: self.index,
            priority,
            opened_at: Instant::now(),
            down: Some(down),
            up,
            decoder: RecordDecoder::upstream(),
        };
        self.host.with(|state| {
            if state.refuse_streams {
                lane.down = None;
            } else if !state.hold_hello {
                lane.send(&DownstreamRecord::Hello {
                    version: TERMINAL_RECORDS_VERSION,
                    max_record_bytes: 65_536,
                });
            }
            state.lanes.push(lane);
        });
        Ok(Box::new(FakeStream {
            up: up_tx,
            down: AsyncMutex::new(down_rx),
        }))
    }

    fn close(&self) {}

    fn wait_closed(&self) -> BoxFuture<'_, Option<ChannelClose>> {
        let mut closed = self.closed.clone();
        // The client's own watcher waits first. Here it is also the last to hear of the close.
        let watcher = !self.watched.swap(true, Ordering::Relaxed);
        Box::pin(async move {
            let _ = closed.wait_for(|closed| *closed).await;
            if watcher {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
            Some(ChannelClose::Lost(String::from("the computer went away")))
        })
    }
}

impl EnvironmentConnector for Host {
    fn connect<'a>(
        &'a self,
        _target: &'a TransportTarget,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, ChannelError>> {
        let connected = self.with(|state| {
            state.dials.push(Instant::now());
            if state.refuse_connections {
                return Err(ChannelError::SocketRefused);
            }
            let (close, closed) = watch::channel(false);
            state.close = Some(close);
            let connection: Box<dyn EnvironmentConnectionPort> = Box::new(FakeConnection {
                host: self.clone(),
                index: state.dials.len(),
                closed,
                watched: AtomicBool::new(false),
            });
            Ok(connection)
        });
        let takes = self.with(|state| state.connect_takes);
        Box::pin(async move {
            tokio::time::sleep(takes).await;
            connected
        })
    }
}

fn mount(
    session: &TerminalSession,
    terminal: &str,
    priority: TerminalStreamPriority,
    visible: bool,
) -> Arc<TerminalPane> {
    let address = TerminalAddress {
        environment_id: EnvironmentId::from_static("env-1"),
        core_id: CoreId::from_static("core-1"),
        terminal_id: terminal.parse().unwrap(),
    };
    let mut config =
        TerminalPaneConfig::new(terminal.parse().unwrap(), address, GridSize::new(100, 30));
    config.visible = visible;
    session.mount_pane(config, priority).unwrap()
}

fn gaps(times: &[Instant]) -> Vec<Duration> {
    times.windows(2).map(|pair| pair[1] - pair[0]).collect()
}

const BOTH: [TerminalStreamPriority; 2] = [
    TerminalStreamPriority::Interactive,
    TerminalStreamPriority::Background,
];

fn both_lanes_of(connection: usize) -> Vec<(usize, TerminalStreamPriority)> {
    BOTH.map(|priority| (connection, priority)).to_vec()
}

#[tokio::test(start_paused = true)]
async fn a_healthy_channel_sees_no_recovery_at_all() {
    let host = Host::default();
    let client = host.client().await;
    let session = TerminalSession::connect(&client).await.unwrap();
    let _pane = mount(&session, "t1", TerminalStreamPriority::Interactive, true);

    tokio::time::sleep(Duration::from_hours(1)).await;

    assert_eq!(
        host.opened(),
        both_lanes_of(1),
        "no stream was opened again"
    );
    host.with(|state| {
        assert_eq!(state.dials.len(), 1, "the channel was dialed once");
        assert_eq!(state.calls, 0, "nothing asked the Host for its health");
    });
    session.shutdown().await;
    client.shutdown().await;
}

#[tokio::test(start_paused = true)]
async fn a_new_generation_brings_the_streams_back_once() {
    let host = Host::default();
    let client = host.client().await;
    let session = TerminalSession::connect(&client).await.unwrap();
    let _pane = mount(&session, "t1", TerminalStreamPriority::Interactive, true);

    host.lose_channel();
    tokio::time::sleep(Duration::from_secs(60)).await;

    let expected = [both_lanes_of(1), both_lanes_of(2)].concat();
    assert_eq!(host.opened(), expected);
    session.shutdown().await;
    client.shutdown().await;
}

#[tokio::test(start_paused = true)]
async fn a_channel_that_keeps_failing_is_dialed_less_and_less_often() {
    let host = Host::default();
    let client = host.client().await;
    let session = TerminalSession::connect(&client).await.unwrap();
    let _pane = mount(&session, "t1", TerminalStreamPriority::Interactive, true);

    host.with(|state| state.refuse_connections = true);
    host.lose_channel();
    tokio::time::sleep(Duration::from_secs(60)).await;

    let dials = host.with(|state| state.dials.split_off(1));
    let pauses = gaps(&dials);
    // Exponential from 150 ms up to 5 s, with at most a fifth more: 300, 600, 1200, 2400, 4800.
    for (pause, floor_ms) in pauses.iter().zip([300, 600, 1_200, 2_400, 4_800]) {
        let floor = Duration::from_millis(floor_ms);
        assert!(*pause >= floor && *pause <= floor * 13 / 10, "{pauses:?}");
    }
    assert!(dials.len() < 20, "{} dials in one minute", dials.len());
    assert_eq!(
        host.opened(),
        both_lanes_of(1),
        "terminals wait for a channel"
    );

    host.with(|state| state.refuse_connections = false);
    tokio::time::sleep(Duration::from_secs(10)).await;
    let lanes = host.opened();
    assert_eq!(
        lanes.len(),
        4,
        "one recovery on the new generation: {lanes:?}"
    );
    session.shutdown().await;
    client.shutdown().await;
}

#[tokio::test(start_paused = true)]
async fn streams_that_keep_failing_on_one_channel_are_opened_less_and_less_often() {
    let host = Host::default();
    let client = host.client().await;
    let session = TerminalSession::connect(&client).await.unwrap();
    let _pane = mount(&session, "t1", TerminalStreamPriority::Interactive, true);
    tokio::time::sleep(Duration::from_secs(60)).await;

    host.with(|state| state.refuse_streams = true);
    host.end_lanes();
    tokio::time::sleep(Duration::from_secs(60)).await;

    let attempts: Vec<Instant> = host.with(|state| {
        state
            .lanes
            .iter()
            .skip(2)
            .filter(|lane| lane.priority == TerminalStreamPriority::Interactive)
            .map(|lane| lane.opened_at)
            .collect()
    });
    let pauses = gaps(&attempts);
    for (pause, floor_ms) in pauses.iter().zip([150, 300, 600, 1_200, 2_400, 4_800]) {
        let floor = Duration::from_millis(floor_ms);
        assert!(*pause >= floor && *pause <= floor * 13 / 10, "{pauses:?}");
    }
    assert!(
        (7..25).contains(&attempts.len()),
        "{} attempts in one minute",
        attempts.len()
    );
    host.with(|state| {
        assert_eq!(state.dials.len(), 1, "a failed stream leaves the channel");
        state.refuse_streams = false;
    });

    tokio::time::sleep(Duration::from_secs(10)).await;
    let opened = host.opened().len();
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(host.opened().len(), opened, "a working stream stays");
    session.shutdown().await;
    client.shutdown().await;
}

#[tokio::test(start_paused = true)]
async fn a_remount_keeps_visibility_lane_and_grid_and_only_the_holder_takes() {
    let host = Host::default();
    let client = host.client().await;
    let session = TerminalSession::connect(&client).await.unwrap();
    let holder = mount(
        &session,
        "holder",
        TerminalStreamPriority::Interactive,
        true,
    );
    let watcher = mount(
        &session,
        "watcher",
        TerminalStreamPriority::Interactive,
        true,
    );
    let hidden = mount(
        &session,
        "hidden",
        TerminalStreamPriority::Background,
        false,
    );
    holder.take_control();
    tokio::time::sleep(Duration::from_millis(50)).await;
    let phone = ControlOwner::Other {
        holder: ControlHolder::Device {
            name: Some(String::from("iPhone")),
        },
        same_device: false,
    };
    host.with(|state| {
        for mount_id in [1, 2] {
            state.lanes[0].send(&DownstreamRecord::Mounted { mount_id });
        }
        state.lanes[1].send(&DownstreamRecord::Mounted { mount_id: 3 });
        state.lanes[0].control(1, 1, TakeResult::Taken, ControlOwner::SelfOwned);
        state.lanes[0].control(2, 0, TakeResult::None, phone);
        state.lanes[1].control(3, 0, TakeResult::None, ControlOwner::None);
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(
        holder.view_model().control_state,
        sigo_terminal_client::ControlPhase::Controlled
    );

    host.lose_channel();
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(host.opened().len(), 4);
    host.with(|state| {
        for mount_id in [1, 2] {
            state.lanes[2].send(&DownstreamRecord::Mounted { mount_id });
            state.lanes[2].control(mount_id, 0, TakeResult::None, ControlOwner::None);
        }
        state.lanes[3].send(&DownstreamRecord::Mounted { mount_id: 3 });
        state.lanes[3].control(3, 0, TakeResult::None, ControlOwner::None);
    });
    tokio::time::sleep(Duration::from_secs(5)).await;

    let (mut interactive, background) =
        host.with(|state| (state.lanes[2].sent(), state.lanes[3].sent()));
    interactive.sort_by_key(|record| match record {
        UpstreamRecord::Mount { mount_id, .. } => (0, *mount_id),
        _ => (1, 0),
    });
    assert!(
        matches!(
            interactive.as_slice(),
            [
                UpstreamRecord::Mount {
                    mount_id: 1,
                    visible: true,
                    grid: TerminalGrid {
                        cols: 100,
                        rows: 30
                    },
                    ..
                },
                UpstreamRecord::Mount {
                    mount_id: 2,
                    visible: true,
                    ..
                },
                UpstreamRecord::Take {
                    mount_id: 1,
                    cols: 100,
                    rows: 30,
                    resume: true,
                    ..
                },
            ]
        ),
        "{interactive:?}"
    );
    assert!(
        matches!(
            background.as_slice(),
            [UpstreamRecord::Mount {
                mount_id: 3,
                visible: false,
                grid: TerminalGrid {
                    cols: 100,
                    rows: 30
                },
                ..
            }]
        ),
        "{background:?}"
    );
    for pane in [&holder, &watcher, &hidden] {
        let view = pane.view_model();
        assert_eq!((view.cols, view.rows), (100, 30), "{}", view.pane_id);
    }
    assert_eq!(
        watcher.view_model().control_state,
        sigo_terminal_client::ControlPhase::Observing
    );
    assert_eq!(
        hidden.view_model().control_state,
        sigo_terminal_client::ControlPhase::Observing
    );
    session.shutdown().await;
    client.shutdown().await;
}

#[tokio::test(start_paused = true)]
async fn requests_that_come_together_share_one_recovery() {
    let host = Host::default();
    let client = host.client().await;
    let session = TerminalSession::connect(&client).await.unwrap();
    let _pane = mount(&session, "t1", TerminalStreamPriority::Interactive, true);

    host.lose_channel();
    let (first, second, third) =
        tokio::join!(session.recover(), session.recover(), session.recover());
    // They may be told that there is no channel yet; the session still comes back by itself.
    drop((first, second, third));
    tokio::time::sleep(Duration::from_secs(5)).await;
    session.recover().await.unwrap();

    let expected = [both_lanes_of(1), both_lanes_of(2)].concat();
    assert_eq!(host.opened(), expected, "nothing was missing any more");

    session.remount().await.unwrap();
    assert_eq!(host.opened().len(), 6, "a remount replaces working streams");
    session.shutdown().await;
    client.shutdown().await;
}

#[tokio::test(start_paused = true)]
async fn a_closed_window_stays_closed_through_a_new_generation() {
    let host = Host::default();
    let client = host.client().await;
    let session = TerminalSession::connect(&client).await.unwrap();
    let _pane = mount(&session, "t1", TerminalStreamPriority::Interactive, true);

    session.close_streams();
    host.lose_channel();
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(host.opened(), both_lanes_of(1));

    session.recover().await.unwrap();
    let expected = [both_lanes_of(1), both_lanes_of(2)].concat();
    assert_eq!(host.opened(), expected);
    session.shutdown().await;
    client.shutdown().await;
}

#[tokio::test(start_paused = true)]
async fn a_pane_the_host_gave_up_with_its_core_returns_on_request() {
    let host = Host::default();
    let client = host.client().await;
    let session = TerminalSession::connect(&client).await.unwrap();
    let pane = mount(&session, "t1", TerminalStreamPriority::Interactive, true);
    host.with(|state| {
        state.lanes[0].send(&DownstreamRecord::Unmounted {
            mount_id: 1,
            reason: UnmountReason::CoreUnavailable,
        });
    });
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(host.opened(), both_lanes_of(1), "no polling for the core");
    assert!(pane.view_model().unmounted_reason.is_some());

    session.recover().await.unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    let mounted = host.with(|state| state.lanes[2].sent());
    assert!(
        matches!(mounted.as_slice(), [UpstreamRecord::Mount { .. }]),
        "{mounted:?}"
    );
    session.shutdown().await;
    client.shutdown().await;
}

#[tokio::test(start_paused = true)]
async fn a_generation_that_ends_during_its_recovery_changes_nothing() {
    let host = Host::default();
    let client = host.client().await;
    let session = TerminalSession::connect(&client).await.unwrap();
    let pane = mount(&session, "t1", TerminalStreamPriority::Interactive, true);

    host.with(|state| state.hold_hello = true);
    host.lose_channel();
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(host.opened(), [both_lanes_of(1), both_lanes_of(2)].concat());
    host.with(|state| state.hold_hello = false);
    host.lose_channel();
    tokio::time::sleep(Duration::from_secs(5)).await;

    let expected = [both_lanes_of(1), both_lanes_of(2), both_lanes_of(3)].concat();
    assert_eq!(host.opened(), expected);
    let (retired, live) = host.with(|state| (state.lanes[2].sent(), state.lanes[4].sent()));
    assert_eq!(
        retired,
        Vec::new(),
        "nothing mounts on the retired generation"
    );
    assert_eq!(live.len(), 1, "{live:?}");
    assert!(pane.view_model().unmounted_reason.is_none());
    session.shutdown().await;
    client.shutdown().await;
}

/// Opening a stream can be the first to notice that the channel is gone. Recovery must leave the
/// dialing to the client: an attempt it dropped halfway would leave nobody to finish it.
#[tokio::test(start_paused = true)]
async fn a_channel_that_recovery_finds_dead_still_comes_back() {
    let host = Host::default();
    let client = host.client().await;
    let session = TerminalSession::connect(&client).await.unwrap();
    let _pane = mount(&session, "t1", TerminalStreamPriority::Interactive, true);

    host.with(|state| state.connect_takes = Duration::from_millis(200));
    host.lose_channel();
    tokio::time::sleep(Duration::from_secs(60)).await;

    let expected = [both_lanes_of(1), both_lanes_of(2)].concat();
    assert_eq!(host.opened(), expected, "{:?}", client.snapshot());
    session.shutdown().await;
    client.shutdown().await;
}
