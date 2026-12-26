//! What `desktop.log` says about Secure channels and connection generations (ADR-0093).

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use prost::Message;
use sigo_environment_client::{
    ChannelClose, ChannelError, EnvironmentClient, EnvironmentClientError,
    EnvironmentClientOptions, EnvironmentConnectionPort, EnvironmentConnector, TransportTarget,
};
use sigo_logging::{LogRotationConfig, build_desktop_subscriber, desktop_log_path};
use sigo_protocol::environment::v1::{
    DaemonDescriptor, HelloRequest, HelloResponse, environment_service,
};
use sigo_types::BoxFuture;
use sigo_types::time::{FakeClock, UnixMs};
use tokio::sync::watch;

const BEARER: &str = "sentinel-bearer";
const CLOSE_REASON: &str = "peer reset; Authorization: Bearer sentinel-bearer";

struct FakeConnection {
    peer_closed: Arc<watch::Sender<bool>>,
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
            let request = HelloRequest::decode(request.as_slice()).unwrap();
            assert_eq!(
                request.protocol_versions,
                sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS
            );
            Ok(HelloResponse {
                protocol_version: 1,
                app_version: request.app_version,
                features: request.features,
                daemon: Some(DaemonDescriptor {
                    environment_id: "env-fake".into(),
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

    fn close(&self) {}

    fn wait_closed(&self) -> BoxFuture<'_, Option<ChannelClose>> {
        let mut peer_closed = self.peer_closed.subscribe();
        Box::pin(async move {
            let _ = peer_closed.wait_for(|closed| *closed).await;
            Some(ChannelClose::Lost(CLOSE_REASON.to_owned()))
        })
    }
}

#[derive(Default)]
struct FakeConnector(Mutex<Option<Arc<watch::Sender<bool>>>>);

impl FakeConnector {
    fn close_channel(&self) {
        let current = self.0.lock().unwrap();
        current.as_ref().unwrap().send_replace(true);
    }
}

impl EnvironmentConnector for FakeConnector {
    fn connect<'a>(
        &'a self,
        _target: &'a TransportTarget,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, ChannelError>> {
        let peer_closed = Arc::new(watch::Sender::new(false));
        *self.0.lock().unwrap() = Some(Arc::clone(&peer_closed));
        let connection: Box<dyn EnvironmentConnectionPort> =
            Box::new(FakeConnection { peer_closed });
        Box::pin(async move { Ok(connection) })
    }
}

/// Goes through `generations` connection generations `pause` apart and returns `desktop.log`.
async fn log_of_generations(name: &str, generations: u64, pause: Duration) -> String {
    let state = std::env::temp_dir().join(format!("sigo-{name}-{}", std::process::id()));
    let config = LogRotationConfig::for_desktop(&state);
    let (subscriber, log_guard) =
        build_desktop_subscriber(config, Some("trace"), |_, _, _| {}).unwrap();
    let guard = tracing::subscriber::set_default(subscriber);

    let connector = Arc::new(FakeConnector::default());
    let clock = Arc::new(FakeClock::new(UnixMs(10_000)));
    let client = EnvironmentClient::connect_with_ports(
        TransportTarget::Local {
            state_dir: PathBuf::from("/tmp/fake-sigo-log"),
        },
        Arc::<FakeConnector>::clone(&connector),
        Arc::<FakeClock>::clone(&clock),
        EnvironmentClientOptions::default(),
    )
    .await
    .unwrap();
    let mut snapshots = client.subscribe();
    for generation in 2..=generations {
        clock.advance(pause);
        connector.close_channel();
        snapshots
            .wait_for(|snap| snap.connected && snap.generation == generation)
            .await
            .unwrap();
    }
    client.shutdown().await;

    drop(guard);
    drop(log_guard);
    let log = std::fs::read_to_string(desktop_log_path(&state)).unwrap();
    let _ = std::fs::remove_dir_all(&state);
    log
}

fn lines<'a>(log: &'a str, needle: &str) -> Vec<&'a str> {
    log.lines().filter(|line| line.contains(needle)).collect()
}

#[tokio::test(start_paused = true)]
async fn each_secure_channel_logs_its_generation_and_why_it_closed() {
    let log = log_of_generations("channel-log", 2, Duration::ZERO).await;

    let established = lines(&log, "Secure channel established");
    assert_eq!(established.len(), 2, "{log}");
    assert!(established[0].contains("generation=1"), "{log}");
    assert!(established[1].contains("generation=2"), "{log}");

    let closed = lines(&log, "Secure channel closed");
    assert_eq!(closed.len(), 2, "{log}");
    assert!(closed[0].contains("WARN") && closed[0].contains("generation=1"));
    assert!(closed[0].contains("reason=TransportClosed"), "{log}");
    assert!(closed[0].contains("peer reset"), "{log}");
    assert!(closed[1].contains("INFO") && closed[1].contains("generation=2"));
    assert!(closed[1].contains("reason=Manual"), "{log}");

    assert!(!log.contains(BEARER), "{log}");
}

#[tokio::test(start_paused = true)]
async fn a_dev_build_reports_more_than_three_generations_a_minute_with_the_reason() {
    let log = log_of_generations("churn-log", 4, Duration::from_secs(5)).await;
    let errors = lines(&log, "ERROR");
    assert_eq!(errors.len(), 1, "{log}");
    assert!(errors[0].contains("generation=4"), "{log}");
    assert!(errors[0].contains("peer reset"), "{log}");
    assert!(!log.contains(BEARER), "{log}");

    let calm = log_of_generations("calm-log", 6, Duration::from_secs(25)).await;
    assert!(lines(&calm, "ERROR").is_empty(), "{calm}");
}
