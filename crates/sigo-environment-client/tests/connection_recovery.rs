//! Event-driven connection lifecycle tests for `EnvironmentClient` (ADR-0093, SIGO-1142).

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use sigo_environment_client::{
    BackoffConfig, BoxFuture, CorePowerEvent, DaemonDiagnostics, DaemonStatus, EnvironmentCatalog,
    EnvironmentClient, EnvironmentClientError, EnvironmentClientOptions, EnvironmentConnectionPort,
    EnvironmentConnector, HelloInfo, LayoutEditOutcome, LayoutSnapshot, RecordsStreamPort,
    RelayAccessInfo, RelayTarget, TerminalStreamPriority, TransportTarget,
};
use sigo_types::time::{Clock, FakeClock, UnixMs};
use tokio::sync::watch;

struct NoopRecordsStream;

impl RecordsStreamPort for NoopRecordsStream {
    fn send(&self, _bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
        Box::pin(async { Ok(()) })
    }

    fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
        Box::pin(async { Ok(None) })
    }

    fn close(&self) {}
}

/// Builds the error a refused hello answers with; `EnvironmentClientError` is not `Clone`.
type HelloRefusal = Arc<dyn Fn() -> EnvironmentClientError + Send + Sync>;

struct FakeConnInner {
    pid: u64,
    closed_tx: watch::Sender<bool>,
    close_count: AtomicU64,
    rpc_gate: Option<Arc<watch::Receiver<bool>>>,
    mismatch: Option<HelloRefusal>,
}

#[derive(Clone)]
struct FakeConn {
    inner: Arc<FakeConnInner>,
}

impl FakeConn {
    fn trigger_closed(&self) {
        let _ = self.inner.closed_tx.send_replace(true);
    }

    fn close_count(&self) -> u64 {
        self.inner.close_count.load(Ordering::Acquire)
    }
}

impl EnvironmentConnectionPort for FakeConn {
    fn hello<'a>(
        &'a self,
        app_version: &'a str,
        features: &'a [String],
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<HelloInfo, EnvironmentClientError>> {
        let app_version = app_version.to_owned();
        let features = features.to_vec();
        let mismatch = self.inner.mismatch.clone();
        let pid = self.inner.pid;
        Box::pin(async move {
            if let Some(mismatch) = mismatch {
                return Err(mismatch());
            }
            Ok(HelloInfo {
                protocol_version: 1,
                app_version,
                features,
                daemon: Some(sigo_environment_client::DaemonDescriptorInfo {
                    environment_id: String::from("env-fake"),
                    app_version: String::from("0.1.0"),
                    pid,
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
        let pid = self.inner.pid;
        Box::pin(async move {
            Ok(DaemonStatus {
                daemon: Some(sigo_environment_client::DaemonDescriptorInfo {
                    environment_id: String::from("env-fake"),
                    app_version: String::from("0.1.0"),
                    pid,
                    started_at_ms: 1_000,
                    host: String::from("cli"),
                }),
                link_state: String::from("not_linked"),
                service_origin: String::new(),
                trusted_devices: 0,
                workbench_origin: String::new(),
                degraded: vec![],
            })
        })
    }

    fn diagnostics(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<DaemonDiagnostics, EnvironmentClientError>> {
        Box::pin(async {
            Ok(DaemonDiagnostics {
                daemon: None,
                core_health: sigo_environment_client::CoreHealth::Reachable,
                degraded: vec![],
            })
        })
    }

    fn get_catalog(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<EnvironmentCatalog, EnvironmentClientError>> {
        Box::pin(async {
            Ok(EnvironmentCatalog {
                environment_id: String::from("env-fake"),
                name: String::from("This computer"),
                targets: vec![],
            })
        })
    }

    fn read_layout<'a>(
        &'a self,
        _core_id: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutSnapshot, EnvironmentClientError>> {
        Box::pin(async {
            Ok(LayoutSnapshot {
                version: 1,
                value_json: None,
            })
        })
    }

    fn create_terminal<'a>(
        &'a self,
        _core_id: &'a str,
        _version: u64,
        _spec: sigo_environment_client::CreateTerminalSpec,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutEditOutcome, EnvironmentClientError>> {
        Box::pin(async {
            Ok(LayoutEditOutcome::Settled {
                version: 1,
                created_tab_id: None,
                created_pane_id: None,
                focused_pane_id: None,
            })
        })
    }

    fn open_terminal_records_stream(
        &self,
        _priority: TerminalStreamPriority,
    ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
        Ok(Box::new(NoopRecordsStream))
    }

    fn unary_rpc_bytes<'a>(
        &'a self,
        _method: &'a str,
        _request: Vec<u8>,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<Vec<u8>, EnvironmentClientError>> {
        let gate = self.inner.rpc_gate.clone();
        Box::pin(async move {
            if let Some(gate) = gate {
                let mut rx = (*gate).clone();
                let _ = rx.wait_for(|open| *open).await;
                return Err(EnvironmentClientError::Transport(String::from(
                    "stale transport error",
                )));
            }
            Ok(vec![1, 2, 3])
        })
    }

    fn close(&self) {
        self.inner.close_count.fetch_add(1, Ordering::AcqRel);
        let _ = self.inner.closed_tx.send_replace(true);
    }

    fn wait_closed(&self) -> BoxFuture<'_, Option<String>> {
        let mut rx = self.inner.closed_tx.subscribe();
        Box::pin(async move {
            let _ = rx.wait_for(|closed| *closed).await;
            Some(String::from("transport closed"))
        })
    }
}

struct FakeConnector {
    next_pid: AtomicU64,
    connect_calls: AtomicU64,
    active_connects: AtomicU64,
    max_active_connects: AtomicU64,
    gate: Mutex<Option<watch::Receiver<bool>>>,
    rpc_gate: Mutex<Option<Arc<watch::Receiver<bool>>>>,
    connections: Mutex<Vec<FakeConn>>,
    hanging: bool,
    mismatch: Option<HelloRefusal>,
}

impl FakeConnector {
    fn new() -> Self {
        Self {
            next_pid: AtomicU64::new(100),
            connect_calls: AtomicU64::new(0),
            active_connects: AtomicU64::new(0),
            max_active_connects: AtomicU64::new(0),
            gate: Mutex::new(None),
            rpc_gate: Mutex::new(None),
            connections: Mutex::new(Vec::new()),
            hanging: false,
            mismatch: None,
        }
    }

    fn with_gate(mut self, rx: watch::Receiver<bool>) -> Self {
        self.gate = Mutex::new(Some(rx));
        self
    }

    fn with_rpc_gate(mut self, rx: Arc<watch::Receiver<bool>>) -> Self {
        self.rpc_gate = Mutex::new(Some(rx));
        self
    }

    fn hanging(mut self) -> Self {
        self.hanging = true;
        self
    }

    fn with_mismatch(mut self, update_desktop: bool, version: &str) -> Self {
        let version = version.to_owned();
        self.mismatch = Some(Arc::new(move || {
            EnvironmentClientError::LocalProtocolMismatch {
                update_desktop,
                daemon_version: Some(version.clone()),
            }
        }));
        self
    }

    /// Refuses the hello with a domain code, as a Host daemon behind the Relay does.
    fn refusing_hello(mut self, code: &str) -> Self {
        let code = code.to_owned();
        self.mismatch = Some(Arc::new(move || EnvironmentClientError::Domain {
            code: code.clone(),
            message: String::from("refused"),
        }));
        self
    }

    fn connections(&self) -> Vec<FakeConn> {
        self.connections.lock().unwrap().clone()
    }

    fn connect_calls(&self) -> u64 {
        self.connect_calls.load(Ordering::Acquire)
    }

    fn max_active_connects(&self) -> u64 {
        self.max_active_connects.load(Ordering::Acquire)
    }
}

impl EnvironmentConnector for FakeConnector {
    fn connect<'a>(
        &'a self,
        _target: &'a TransportTarget,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, EnvironmentClientError>> {
        self.connect_calls.fetch_add(1, Ordering::AcqRel);
        if self.hanging {
            return Box::pin(std::future::pending());
        }
        let active = self.active_connects.fetch_add(1, Ordering::AcqRel) + 1;
        self.max_active_connects.fetch_max(active, Ordering::AcqRel);
        let pid = self.next_pid.fetch_add(1, Ordering::AcqRel);
        let gate = self.gate.lock().unwrap().clone();
        let rpc_gate = self.rpc_gate.lock().unwrap().clone();
        let mismatch = self.mismatch.clone();
        Box::pin(async move {
            if let Some(mut gate) = gate {
                let _ = gate.wait_for(|open| *open).await;
            }
            let (closed_tx, _) = watch::channel(false);
            let conn = FakeConn {
                inner: Arc::new(FakeConnInner {
                    pid,
                    closed_tx,
                    close_count: AtomicU64::new(0),
                    rpc_gate,
                    mismatch,
                }),
            };
            self.connections.lock().unwrap().push(conn.clone());
            self.active_connects.fetch_sub(1, Ordering::AcqRel);
            let conn: Box<dyn EnvironmentConnectionPort> = Box::new(conn);
            Ok(conn)
        })
    }
}

fn options(timeout_ms: u64) -> EnvironmentClientOptions {
    EnvironmentClientOptions {
        rpc_timeout: Duration::from_millis(timeout_ms),
        ..EnvironmentClientOptions::default()
    }
}

async fn wait_for_connected_generation(client: &EnvironmentClient, generation: u64) {
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        let snap = client.snapshot();
        if snap.connected && snap.generation == generation {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for generation {generation}; snapshot={snap:?}"
        );
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

#[tokio::test]
async fn local_close_event_drives_silent_reconnect_without_rpc_probes() {
    let connector = Arc::new(FakeConnector::new());
    let clock: Arc<dyn Clock> = Arc::new(FakeClock::new(UnixMs(1_000_000)));
    let client = EnvironmentClient::connect_with_ports(
        TransportTarget::Local {
            state_dir: PathBuf::from("/tmp/fake-local"),
        },
        Arc::<FakeConnector>::clone(&connector),
        clock,
        options(500),
    )
    .await
    .unwrap();
    assert_eq!(client.snapshot().generation, 1);
    assert_eq!(connector.connect_calls(), 1);

    let first = connector.connections()[0].clone();
    first.trigger_closed();

    wait_for_connected_generation(&client, 2).await;
    assert_eq!(client.snapshot().daemon_pid, 101);
    assert_eq!(connector.connect_calls(), 2);
    assert_eq!(connector.max_active_connects(), 1);

    client.shutdown().await;
}

#[tokio::test]
async fn stale_error_from_retired_generation_cannot_overwrite_current_connection() {
    let (rpc_gate_tx, rpc_gate_rx) = watch::channel(false);
    let connector = Arc::new(FakeConnector::new().with_rpc_gate(Arc::new(rpc_gate_rx)));
    let clock: Arc<dyn Clock> = Arc::new(FakeClock::new(UnixMs(2_000_000)));
    let client = EnvironmentClient::connect_with_ports(
        TransportTarget::Local {
            state_dir: PathBuf::from("/tmp/fake-stale"),
        },
        Arc::<FakeConnector>::clone(&connector),
        clock,
        options(500),
    )
    .await
    .unwrap();

    let stale_rpc = {
        let client = client.clone();
        tokio::spawn(async move { client.unary_rpc_bytes("/stale", Vec::new(), false).await })
    };
    tokio::time::sleep(Duration::from_millis(10)).await;

    connector.connections()[0].trigger_closed();
    wait_for_connected_generation(&client, 2).await;
    let second = connector.connections()[1].clone();

    let _ = rpc_gate_tx.send_replace(true);
    let stale_result = stale_rpc.await.unwrap();
    assert!(stale_result.is_err());

    // The retired generation's error must not close or transition generation 2.
    let snap = client.snapshot();
    assert!(snap.connected);
    assert_eq!(snap.generation, 2);
    assert_eq!(snap.daemon_pid, 101);
    assert_eq!(second.close_count(), 0);

    client.shutdown().await;
}

#[tokio::test]
async fn suspend_pauses_recovery_attempts_and_wake_reopens_transport() {
    let (gate_tx, gate_rx) = watch::channel(true);
    let connector = Arc::new(FakeConnector::new().with_gate(gate_rx));
    let clock: Arc<dyn Clock> = Arc::new(FakeClock::new(UnixMs(4_500_000)));
    let mut opts = options(500);
    opts.backoff = BackoffConfig {
        initial_ms: 500,
        max_ms: 1_000,
        max_jitter_percent: 0,
    };
    let client = EnvironmentClient::connect_with_ports(
        TransportTarget::Local {
            state_dir: PathBuf::from("/tmp/fake-suspend"),
        },
        Arc::<FakeConnector>::clone(&connector),
        clock,
        opts,
    )
    .await
    .unwrap();
    assert_eq!(connector.connect_calls(), 1);

    let _ = gate_tx.send_replace(false);
    connector.connections()[0].trigger_closed();
    let deadline = Instant::now() + Duration::from_secs(1);
    while client.snapshot().state_label != "reconnecting" {
        assert!(Instant::now() < deadline, "never entered reconnecting");
        tokio::time::sleep(Duration::from_millis(2)).await;
    }
    client.apply_power_event(CorePowerEvent::Suspend).await;
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert_eq!(
        connector.connect_calls(),
        1,
        "suspended system must not retry"
    );

    let _ = gate_tx.send_replace(true);
    client.apply_power_event(CorePowerEvent::Resume).await;
    wait_for_connected_generation(&client, 2).await;
    assert_eq!(connector.connect_calls(), 2);
    client.shutdown().await;
}

#[tokio::test]
async fn concurrent_recovery_requests_run_one_active_attempt_per_generation() {
    let (gate_tx, gate_rx) = watch::channel(true);
    let connector = Arc::new(FakeConnector::new().with_gate(gate_rx));
    let clock: Arc<dyn Clock> = Arc::new(FakeClock::new(UnixMs(3_000_000)));
    let client = Arc::new(
        EnvironmentClient::connect_with_ports(
            TransportTarget::Local {
                state_dir: PathBuf::from("/tmp/fake-concurrent"),
            },
            Arc::<FakeConnector>::clone(&connector),
            clock,
            options(500),
        )
        .await
        .unwrap(),
    );
    assert_eq!(connector.connect_calls(), 1);

    // Hold the next recovery attempt open while concurrent callers demand connection.
    let _ = gate_tx.send_replace(false);
    connector.connections()[0].trigger_closed();
    let deadline = Instant::now() + Duration::from_secs(2);
    while client.snapshot().state_label != "reconnecting" {
        assert!(Instant::now() < deadline, "never entered reconnecting");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }

    let mut callers = Vec::new();
    for _ in 0..5 {
        let client = Arc::clone(&client);
        callers.push(tokio::spawn(async move { client.status().await }));
    }
    // Let all callers reach the connect path before releasing the gate.
    tokio::time::sleep(Duration::from_millis(30)).await;
    assert_eq!(connector.connect_calls(), 2);
    assert_eq!(connector.max_active_connects(), 1);

    let _ = gate_tx.send_replace(true);
    for caller in callers {
        let result = tokio::time::timeout(Duration::from_secs(2), caller)
            .await
            .expect("caller did not complete")
            .expect("caller task panicked");
        assert!(result.is_ok(), "caller failed: {result:?}");
    }
    wait_for_connected_generation(&client, 2).await;
    assert_eq!(connector.connect_calls(), 2);
    assert_eq!(connector.max_active_connects(), 1);

    client.shutdown().await;
}

#[tokio::test]
async fn connection_attempt_timeout_and_shutdown_are_cancellable() {
    let connector = Arc::new(FakeConnector::new().hanging());
    let clock: Arc<dyn Clock> = Arc::new(FakeClock::new(UnixMs(4_000_000)));
    let started = Instant::now();
    let result = tokio::time::timeout(
        Duration::from_secs(1),
        EnvironmentClient::connect_with_ports(
            TransportTarget::Local {
                state_dir: PathBuf::from("/tmp/fake-timeout"),
            },
            Arc::<FakeConnector>::clone(&connector),
            clock,
            options(40),
        ),
    )
    .await
    .expect("connect must honor its attempt deadline");
    assert!(result.is_err());
    assert!(started.elapsed() < Duration::from_millis(800));

    let connector = Arc::new(FakeConnector::new().hanging());
    let clock: Arc<dyn Clock> = Arc::new(FakeClock::new(UnixMs(4_100_000)));
    let client = EnvironmentClient::start_with_ports(
        TransportTarget::Local {
            state_dir: PathBuf::from("/tmp/fake-shutdown"),
        },
        connector,
        clock,
        options(5_000),
    );
    tokio::time::sleep(Duration::from_millis(20)).await;
    let shutdown_started = Instant::now();
    tokio::time::timeout(Duration::from_secs(1), client.shutdown())
        .await
        .expect("shutdown must cancel an in-flight connection attempt");
    assert!(shutdown_started.elapsed() < Duration::from_millis(500));
}

#[tokio::test]
async fn protocol_mismatch_snapshot_is_typed_and_non_retryable() {
    let connector = Arc::new(FakeConnector::new().with_mismatch(true, "99.0.0"));
    let clock: Arc<dyn Clock> = Arc::new(FakeClock::new(UnixMs(5_000_000)));
    let client = EnvironmentClient::start_with_ports(
        TransportTarget::Local {
            state_dir: PathBuf::from("/tmp/fake-mismatch"),
        },
        Arc::<FakeConnector>::clone(&connector),
        clock,
        options(500),
    );
    let result = client.wait_connected(Duration::from_secs(1)).await;
    assert!(matches!(
        result,
        Err(EnvironmentClientError::LocalProtocolMismatch {
            update_desktop: true,
            ..
        })
    ));
    let snap = client.snapshot();
    assert_eq!(snap.state_label, "failed");
    let mismatch = snap
        .local_protocol_mismatch
        .as_ref()
        .expect("snapshot carries protocol mismatch details");
    assert!(mismatch.update_desktop);
    assert_eq!(mismatch.daemon_version.as_deref(), Some("99.0.0"));
    // Failed protocol mismatch must not be retried periodically.
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert_eq!(connector.connect_calls(), 1);
    client.shutdown().await;
}

#[tokio::test]
async fn a_remote_computer_on_another_protocol_version_asks_for_an_update() {
    for (code, update_desktop) in [("update_client", true), ("update_daemon", false)] {
        let connector = Arc::new(FakeConnector::new().refusing_hello(code));
        let clock: Arc<dyn Clock> = Arc::new(FakeClock::new(UnixMs(5_000_000)));
        let client = EnvironmentClient::start_with_ports(
            TransportTarget::Relay(Box::new(RelayTarget {
                environment_id: String::from("env-remote"),
                environment_name: String::from("Studio"),
                relay_origin: sigo_service_client::ServiceOrigin::parse(
                    "https://relay.example.test",
                )
                .unwrap(),
                public_key: String::new(),
                channel_key_certificate: None,
            })),
            connector,
            clock,
            options(500),
        );
        assert!(
            client
                .wait_connected(Duration::from_millis(300))
                .await
                .is_err()
        );
        assert_eq!(
            client.snapshot().relay_access,
            RelayAccessInfo::UpdateRequired { update_desktop }
        );
        client.shutdown().await;
    }
}
