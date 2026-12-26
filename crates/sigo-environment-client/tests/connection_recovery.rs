//! Event-driven connection lifecycle tests for `EnvironmentClient` (ADR-0093, SIGO-1142).

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use sigo_environment_client::{
    BackoffConfig, CallError, ChannelError, CorePowerEvent, DaemonDiagnostics, DaemonStatus,
    DisconnectReason, EnvironmentCatalog, EnvironmentClient, EnvironmentClientError,
    EnvironmentClientOptions, EnvironmentConnectionPort, EnvironmentConnector, HelloInfo,
    LayoutEditOutcome, LayoutSnapshot, RecordsStreamPort, RelayAccessInfo, TerminalStreamPriority,
    TransportTarget,
};
use sigo_types::BoxFuture;
use sigo_types::error::ErrorKind;
use sigo_types::time::{Clock, FakeClock, UnixMs};
use tokio::sync::watch;

const CHAT_SEND: &str = "/sigo.chat.v1.ChatService/Send";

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

struct FakeConnInner {
    pid: u64,
    closed_tx: watch::Sender<bool>,
    close_count: AtomicU64,
    rpc_gate: Option<Arc<watch::Receiver<bool>>>,
    answer: Option<Answer>,
    mismatch: Option<(bool, Option<String>)>,
}

/// What the Host answers to every feature call on a channel that stays open.
type Answer = fn() -> EnvironmentClientError;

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
            if let Some((update_desktop, daemon_version)) = mismatch {
                return Err(EnvironmentClientError::Channel(
                    ChannelError::VersionMismatch {
                        update_desktop,
                        daemon_version,
                    },
                ));
            }
            Ok(HelloInfo {
                protocol_version: 1,
                app_version,
                features,
                daemon: Some(sigo_environment_client::DaemonDescriptorInfo {
                    environment_id: sigo_types::id::EnvironmentId::from_static("env-fake"),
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
                    environment_id: sigo_types::id::EnvironmentId::from_static("env-fake"),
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
                activity: None,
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
                environment_id: sigo_types::id::EnvironmentId::from_static("env-fake"),
                name: String::from("This computer"),
                targets: vec![],
            })
        })
    }

    fn read_layout<'a>(
        &'a self,
        _core_id: &'a sigo_types::id::CoreId,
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
        _core_id: &'a sigo_types::id::CoreId,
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
        let answer = self.inner.answer;
        Box::pin(async move {
            if let Some(answer) = answer {
                return Err(answer());
            }
            if let Some(gate) = gate {
                let mut rx = (*gate).clone();
                let _ = rx.wait_for(|open| *open).await;
                return Err(EnvironmentClientError::Channel(ChannelError::Lost(
                    String::from("stale transport error"),
                )));
            }
            Ok(vec![1, 2, 3])
        })
    }

    fn close(&self) {
        self.inner.close_count.fetch_add(1, Ordering::AcqRel);
        let _ = self.inner.closed_tx.send_replace(true);
    }

    fn wait_closed(&self) -> BoxFuture<'_, Option<sigo_environment_client::ChannelClose>> {
        let mut rx = self.inner.closed_tx.subscribe();
        Box::pin(async move {
            let _ = rx.wait_for(|closed| *closed).await;
            Some(sigo_environment_client::ChannelClose::Lost(String::from(
                "transport closed",
            )))
        })
    }
}

/// What the next dials meet, in order. Without an entry a dial opens a channel.
#[derive(Clone, Copy)]
enum Dial {
    Refused,
    Hangs,
    OtherVersion,
}

struct FakeConnector {
    dials: Mutex<VecDeque<Dial>>,
    refusing: AtomicBool,
    dialed_at: Mutex<Vec<tokio::time::Instant>>,
    next_pid: AtomicU64,
    connect_calls: AtomicU64,
    active_connects: AtomicU64,
    max_active_connects: AtomicU64,
    gate: Mutex<Option<watch::Receiver<bool>>>,
    rpc_gate: Mutex<Option<Arc<watch::Receiver<bool>>>>,
    connections: Mutex<Vec<FakeConn>>,
    answer: Option<Answer>,
    hanging: bool,
    mismatch: Option<(bool, Option<String>)>,
}

impl FakeConnector {
    fn new() -> Self {
        Self {
            dials: Mutex::new(VecDeque::new()),
            refusing: AtomicBool::new(false),
            dialed_at: Mutex::new(Vec::new()),
            next_pid: AtomicU64::new(100),
            connect_calls: AtomicU64::new(0),
            active_connects: AtomicU64::new(0),
            max_active_connects: AtomicU64::new(0),
            gate: Mutex::new(None),
            rpc_gate: Mutex::new(None),
            connections: Mutex::new(Vec::new()),
            answer: None,
            hanging: false,
            mismatch: None,
        }
    }

    fn meeting(mut self, dials: impl IntoIterator<Item = Dial>) -> Self {
        self.dials = Mutex::new(dials.into_iter().collect());
        self
    }

    fn with_gate(mut self, rx: watch::Receiver<bool>) -> Self {
        self.gate = Mutex::new(Some(rx));
        self
    }

    fn with_rpc_gate(mut self, rx: Arc<watch::Receiver<bool>>) -> Self {
        self.rpc_gate = Mutex::new(Some(rx));
        self
    }

    fn answering(mut self, answer: Answer) -> Self {
        self.answer = Some(answer);
        self
    }

    fn hanging(mut self) -> Self {
        self.hanging = true;
        self
    }

    fn with_mismatch(mut self, update_desktop: bool, version: &str) -> Self {
        self.mismatch = Some((update_desktop, Some(version.to_owned())));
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
    ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, ChannelError>> {
        self.connect_calls.fetch_add(1, Ordering::AcqRel);
        self.dialed_at
            .lock()
            .unwrap()
            .push(tokio::time::Instant::now());
        let mut other_version = None;
        match self.dials.lock().unwrap().pop_front() {
            Some(Dial::Hangs) => return Box::pin(std::future::pending()),
            Some(Dial::Refused) => {
                return Box::pin(std::future::ready(Err(ChannelError::SocketRefused)));
            }
            Some(Dial::OtherVersion) => other_version = Some((true, None)),
            None => {}
        }
        if self.refusing.load(Ordering::Acquire) {
            return Box::pin(std::future::ready(Err(ChannelError::SocketRefused)));
        }
        if self.hanging {
            return Box::pin(std::future::pending());
        }
        let active = self.active_connects.fetch_add(1, Ordering::AcqRel) + 1;
        self.max_active_connects.fetch_max(active, Ordering::AcqRel);
        let pid = self.next_pid.fetch_add(1, Ordering::AcqRel);
        let gate = self.gate.lock().unwrap().clone();
        let rpc_gate = self.rpc_gate.lock().unwrap().clone();
        let mismatch = other_version.or_else(|| self.mismatch.clone());
        let answer = self.answer;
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
                    answer,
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
        Err(EnvironmentClientError::Channel(
            ChannelError::VersionMismatch {
                update_desktop: true,
                ..
            }
        ))
    ));
    let snap = client.snapshot();
    assert_eq!(snap.state_label, "failed");
    let mismatch = snap
        .version_mismatch
        .as_ref()
        .expect("snapshot carries protocol mismatch details");
    assert!(mismatch.update_desktop);
    assert_eq!(mismatch.daemon_version.as_deref(), Some("99.0.0"));
    // Failed protocol mismatch must not be retried periodically.
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert_eq!(connector.connect_calls(), 1);
    client.shutdown().await;
}

#[tokio::test(start_paused = true)]
async fn a_failed_chat_call_keeps_its_type_and_leaves_the_channel_open() {
    let answers: [(ErrorKind, Answer); 3] = [
        (ErrorKind::Internal, || {
            CallError::new(ErrorKind::Internal, "").into()
        }),
        (ErrorKind::Unavailable, || {
            CallError::new(ErrorKind::Unavailable, "").into()
        }),
        (ErrorKind::Unimplemented, || {
            CallError::new(ErrorKind::Unimplemented, "").into()
        }),
    ];
    for (kind, answer) in answers {
        let connector = Arc::new(FakeConnector::new().answering(answer));
        let client = EnvironmentClient::connect_with_ports(
            TransportTarget::Local {
                state_dir: PathBuf::from("/tmp/fake-sigo-chat"),
            },
            Arc::<FakeConnector>::clone(&connector),
            Arc::new(FakeClock::new(UnixMs(10_000))),
            options(500),
        )
        .await
        .unwrap();
        let before = client.snapshot();

        let sent = client
            .unary_rpc_bytes_once(CHAT_SEND, vec![], Duration::from_secs(20))
            .await
            .unwrap_err();
        assert_eq!(sent.as_call().unwrap().domain.kind, kind);
        // This connection does not offer streams at all.
        let watched = client
            .open_server_stream_bytes("/sigo.chat.v1.ChatService/Watch", vec![])
            .await
            .err()
            .unwrap();
        assert_eq!(watched.domain_code(), Some("unsupported"));

        assert_eq!(client.snapshot(), before, "{kind}");
        assert_eq!(connector.connect_calls(), 1, "{kind}");
        assert_eq!(connector.connections()[0].close_count(), 0, "{kind}");
        client.shutdown().await;
    }
}

#[tokio::test(start_paused = true)]
async fn an_access_verdict_stops_the_channel_until_the_user_asks_again() {
    // Reads, writes, and the Chat calls with a time limit of their own.
    for call in ["read", "write", "chat"] {
        let connector = Arc::new(
            FakeConnector::new()
                .answering(|| EnvironmentClientError::Channel(ChannelError::DeviceRevoked)),
        );
        let client = EnvironmentClient::connect_with_ports(
            TransportTarget::Local {
                state_dir: PathBuf::from("/tmp/fake-sigo-revoked"),
            },
            Arc::<FakeConnector>::clone(&connector),
            Arc::new(FakeClock::new(UnixMs(10_000))),
            options(500),
        )
        .await
        .unwrap();

        let refused = if call == "chat" {
            client
                .unary_rpc_bytes_once(CHAT_SEND, vec![], Duration::from_secs(20))
                .await
        } else {
            client
                .unary_rpc_bytes("/sigo.bots.v1.BotsService/ListBots", vec![], call == "read")
                .await
        };
        assert!(matches!(
            refused,
            Err(EnvironmentClientError::Channel(ChannelError::DeviceRevoked))
        ));
        let stopped = client.snapshot();
        assert_eq!(stopped.state_label, "failed");
        assert_eq!(stopped.relay_access, RelayAccessInfo::Revoked);
        assert_eq!(
            stopped.failure_reason,
            Some(DisconnectReason::PermissionDenied)
        );
        assert_eq!(connector.connections()[0].close_count(), 1);

        // Neither time, a wake, a background reconnect request nor another feature call dials.
        client.request_reconnect();
        client.apply_power_event(CorePowerEvent::Suspend).await;
        client.apply_power_event(CorePowerEvent::Resume).await;
        tokio::time::sleep(Duration::from_secs(600)).await;
        let again = client.status().await;
        assert!(matches!(
            again,
            Err(EnvironmentClientError::Channel(ChannelError::DeviceRevoked))
        ));
        assert_eq!(connector.connect_calls(), 1);

        // The Retry button is the recovery action.
        client.retry_connect().await.unwrap();
        assert!(client.snapshot().connected);
        assert_eq!(client.snapshot().generation, 2);
        client.shutdown().await;
    }
}

/// A client that starts with a refusal, so its supervisor has nothing left to retry.
async fn stopped_client(connector: &Arc<FakeConnector>) -> EnvironmentClient {
    let client = EnvironmentClient::start_with_ports(
        TransportTarget::Local {
            state_dir: PathBuf::from("/tmp/fake-stopped"),
        },
        Arc::<FakeConnector>::clone(connector),
        Arc::new(FakeClock::new(UnixMs(10_000))),
        options(500),
    );
    let refused = client.wait_connected(Duration::from_secs(1)).await;
    assert!(refused.is_err());
    assert_eq!(client.snapshot().state_label, "failed");
    client
}

#[tokio::test(start_paused = true)]
async fn a_dial_that_a_call_started_and_that_failed_is_retried_in_the_background() {
    let connector =
        Arc::new(FakeConnector::new().meeting([Dial::OtherVersion, Dial::Refused, Dial::Refused]));
    let client = stopped_client(&connector).await;

    assert!(client.status().await.is_err());
    // Nobody calls again.
    client.wait_connected(Duration::from_secs(5)).await.unwrap();
    client.shutdown().await;
}

#[tokio::test(start_paused = true)]
async fn a_dial_whose_call_was_dropped_is_taken_over_in_the_background() {
    let connector = Arc::new(FakeConnector::new().meeting([Dial::OtherVersion, Dial::Hangs]));
    let client = stopped_client(&connector).await;

    let dropped = tokio::time::timeout(Duration::from_millis(50), client.status()).await;
    assert!(dropped.is_err());
    client.wait_connected(Duration::from_secs(5)).await.unwrap();
    client.shutdown().await;
}

#[tokio::test(start_paused = true)]
async fn calls_wait_for_the_backoff_after_repeated_failures() {
    let connector = Arc::new(FakeConnector::new());
    let mut opts = options(3_000);
    opts.backoff = BackoffConfig {
        initial_ms: 500,
        max_ms: 2_000,
        max_jitter_percent: 0,
    };
    let client = EnvironmentClient::connect_with_ports(
        TransportTarget::Local {
            state_dir: PathBuf::from("/tmp/fake-backoff"),
        },
        Arc::<FakeConnector>::clone(&connector),
        Arc::new(FakeClock::new(UnixMs(10_000))),
        opts,
    )
    .await
    .unwrap();

    connector.refusing.store(true, Ordering::Release);
    connector.connections()[0].trigger_closed();
    let closed_at = tokio::time::Instant::now();
    // Several features ask again as soon as they get an answer.
    let callers: Vec<_> = (0..4)
        .map(|_| {
            let client = client.clone();
            tokio::spawn(async move { while client.status().await.is_err() {} })
        })
        .collect();
    tokio::time::sleep(Duration::from_secs(10)).await;

    let dials = connector.dialed_at.lock().unwrap()[1..].to_vec();
    let after_close = dials[0].duration_since(closed_at);
    assert!(
        after_close < Duration::from_millis(50),
        "the first dial must not wait: {after_close:?}"
    );
    let waits: Vec<_> = dials
        .windows(2)
        .map(|pair| pair[1].duration_since(pair[0]).as_millis())
        .collect();
    assert!(waits.iter().all(|wait| *wait >= 1_000), "{waits:?}");

    // A waiting call goes through on the next dial, and Retry dials at once.
    connector.refusing.store(false, Ordering::Release);
    client.retry_connect().await.unwrap();
    for caller in callers {
        tokio::time::timeout(Duration::from_millis(100), caller)
            .await
            .unwrap()
            .unwrap();
    }
    client.shutdown().await;
}
