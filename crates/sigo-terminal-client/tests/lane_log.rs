//! What `desktop.log` says about terminal lanes, and that it never holds terminal bytes or
//! credentials, even with every level on.

use sigo_types::id::{CoreId, EnvironmentId, PaneId, TerminalId};
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use prost::Message;
use sigo_environment_client::{
    ChannelError, EnvironmentClient, EnvironmentClientError, EnvironmentClientOptions,
    EnvironmentConnectionPort, EnvironmentConnector, RecordsStreamPort, TransportTarget,
};
use sigo_logging::{LogRotationConfig, build_desktop_subscriber, desktop_log_path};
use sigo_protocol::environment::v1::{
    DaemonDescriptor, HelloRequest, HelloResponse, environment_service,
};
use sigo_records::records::{
    ControlOwner, DownstreamRecord, TERMINAL_RECORDS_VERSION, TakeResult, TerminalGrid,
    encode_downstream,
};
use sigo_terminal_client::{
    GridSize, TerminalAddress, TerminalPaneConfig, TerminalSession, TerminalStreamPriority,
};
use sigo_types::BoxFuture;
use sigo_types::time::SystemClock;
use tokio::sync::{Mutex as AsyncMutex, mpsc};

const SCREEN: &str = "sentinel-screen-text";
const TYPED: &str = "sentinel-typed-text";
const PASTED: &str = "sentinel-pasted-text";
const BEARER: &str = "sentinel-bearer";

type Downstream = Result<Option<Vec<u8>>, EnvironmentClientError>;

struct FakeStream(AsyncMutex<mpsc::UnboundedReceiver<Downstream>>);

impl RecordsStreamPort for FakeStream {
    fn send(&self, _bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
        Box::pin(async { Ok(()) })
    }

    fn recv(&self) -> BoxFuture<'_, Downstream> {
        Box::pin(async move { self.0.lock().await.recv().await.unwrap_or(Ok(None)) })
    }

    fn close(&self) {}
}

type Streams = Arc<Mutex<VecDeque<Box<dyn RecordsStreamPort>>>>;

struct FakeConnection {
    streams: Streams,
}

impl EnvironmentConnectionPort for FakeConnection {
    fn unary_rpc_bytes<'a>(
        &'a self,
        method: &'a str,
        request: Vec<u8>,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<Vec<u8>, EnvironmentClientError>> {
        Box::pin(async move {
            assert_eq!(method, environment_service::methods::HELLO);
            let req = HelloRequest::decode(request.as_slice()).unwrap();
            Ok(HelloResponse {
                protocol_version: 1,
                app_version: req.app_version,
                features: req.features,
                daemon: Some(DaemonDescriptor {
                    environment_id: "env-fake".to_owned(),
                    app_version: "0.1.0".into(),
                    pid: 1000,
                    started_at_ms: 1_000,
                    host: "cli".into(),
                    ..Default::default()
                }),
                degraded: vec![],
            }
            .encode_to_vec())
        })
    }

    fn open_terminal_records_stream(
        &self,
        _priority: TerminalStreamPriority,
    ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
        let stream = self.streams.lock().unwrap().pop_front();
        stream.ok_or(EnvironmentClientError::Closed)
    }

    fn close(&self) {}
}

struct FakeConnector(Streams);

impl EnvironmentConnector for FakeConnector {
    fn connect<'a>(
        &'a self,
        _target: &'a TransportTarget,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, ChannelError>> {
        let connection: Box<dyn EnvironmentConnectionPort> = Box::new(FakeConnection {
            streams: Arc::clone(&self.0),
        });
        Box::pin(async move { Ok(connection) })
    }
}

fn record(record: &DownstreamRecord) -> Vec<u8> {
    encode_downstream(record).unwrap()
}

/// Uses a terminal whose interactive lane then receives `last`, and returns `desktop.log`.
async fn log_of_lane(name: &str, filter: &str, last: Downstream) -> String {
    let state = std::env::temp_dir().join(format!("sigo-lane-{name}-{}", std::process::id()));
    let config = LogRotationConfig::for_desktop(&state);
    let (subscriber, log_guard) =
        build_desktop_subscriber(config, Some(filter), |_, _, _| {}).unwrap();
    let guard = tracing::subscriber::set_default(subscriber);

    let streams = Streams::default();
    let mut lanes = Vec::new();
    for _ in 0..2 {
        let (tx, rx) = mpsc::unbounded_channel();
        tx.send(Ok(Some(record(&DownstreamRecord::Hello {
            version: TERMINAL_RECORDS_VERSION,
            max_record_bytes: 65_536,
        }))))
        .unwrap();
        let stream: Box<dyn RecordsStreamPort> = Box::new(FakeStream(AsyncMutex::new(rx)));
        streams.lock().unwrap().push_back(stream);
        lanes.push(tx);
    }
    let client = EnvironmentClient::connect_with_ports(
        TransportTarget::Local {
            state_dir: PathBuf::from("/tmp/fake-sigo-lane-log"),
        },
        Arc::new(FakeConnector(streams)),
        Arc::new(SystemClock),
        EnvironmentClientOptions::default(),
    )
    .await
    .unwrap();
    let session = TerminalSession::connect(&client).await.unwrap();
    let address = TerminalAddress {
        environment_id: EnvironmentId::from_static("env-1"),
        core_id: CoreId::from_static("core-1"),
        terminal_id: TerminalId::from_static("t7"),
    };
    let pane = session
        .mount_pane(
            TerminalPaneConfig::new(
                PaneId::from_static("pane-0"),
                address,
                Some(GridSize::new(80, 24)),
            ),
            TerminalStreamPriority::Interactive,
        )
        .unwrap();
    let interactive = &lanes[0];
    for downstream in [
        DownstreamRecord::Mounted { mount_id: 1 },
        DownstreamRecord::Control {
            mount_id: 1,
            epoch: 1,
            take_id: 1,
            take: TakeResult::Taken,
            grid: Some(TerminalGrid { cols: 80, rows: 24 }),
            owner: ControlOwner::SelfOwned,
            viewers: vec![],
        },
        DownstreamRecord::Output {
            mount_id: 1,
            data: format!("\x1b]0;{SCREEN}\x07{SCREEN}").into_bytes(),
        },
    ] {
        interactive.send(Ok(Some(record(&downstream)))).unwrap();
    }
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(pane.grid_text().unwrap().text.contains(SCREEN));
    pane.send_text(TYPED);
    pane.paste_text(PASTED);
    interactive.send(last).unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    session.shutdown().await;
    client.shutdown().await;

    drop(guard);
    drop(log_guard);
    let log = std::fs::read_to_string(desktop_log_path(&state)).unwrap();
    let _ = std::fs::remove_dir_all(&state);
    for secret in [SCREEN, TYPED, PASTED, BEARER] {
        assert!(!log.contains(secret), "{secret} reached the log:\n{log}");
    }
    log
}

#[tokio::test(start_paused = true)]
async fn a_lane_logs_why_it_ended_and_no_terminal_bytes_or_credentials() {
    let lost = ChannelError::Lost(format!("Authorization: Bearer {BEARER}"));
    let cases: [(&str, Downstream, &str); 3] = [
        ("closed", Ok(None), "stream closed"),
        (
            "lost",
            Err(lost.into()),
            "connection to the computer was lost",
        ),
        (
            "garbage",
            Ok(Some(SCREEN.as_bytes().to_vec())),
            "Terminal record",
        ),
    ];
    for (name, last, reason) in cases {
        for filter in ["sigo_terminal_client=debug", "trace"] {
            let last = match &last {
                Ok(bytes) => Ok(bytes.clone()),
                Err(err) => Err(ChannelError::Lost(err.to_string()).into()),
            };
            let log = log_of_lane(name, filter, last).await;
            let ended: Vec<&str> = log
                .lines()
                .filter(|line| line.contains("terminal lane ended"))
                .collect();
            let interactive = ended
                .iter()
                .find(|line| line.contains("lane=\"interactive\""))
                .unwrap_or_else(|| panic!("{name} under {filter}:\n{log}"));
            assert!(interactive.contains("generation=1"), "{log}");
            assert!(interactive.contains(reason), "{log}");
            let background = ended
                .iter()
                .find(|line| line.contains("lane=\"background\""))
                .unwrap_or_else(|| panic!("{name} under {filter}:\n{log}"));
            assert!(background.contains("closed by this client"), "{log}");
        }
    }
}
