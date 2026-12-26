//! How a Chat view gets its stream back (ADR-0093, SIGO-1160): the Environment client alone dials,
//! and the stream opens once for each connection generation.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_chat_client::{ChatConnect, ChatPort, ChatTarget, ChatTerminal};
use sigo_environment_client::transport::RpcResponseStreamPort;
use sigo_environment_client::{
    ChannelClose, ChannelError, CreateTerminalSpec, DaemonDescriptorInfo, DaemonDiagnostics,
    DaemonStatus, EnvironmentCatalog, EnvironmentClient, EnvironmentClientError,
    EnvironmentClientOptions, EnvironmentConnectionPort, EnvironmentConnector, HelloInfo,
    LayoutEditOutcome, LayoutSnapshot, RecordsStreamPort, TerminalStreamPriority, TransportTarget,
};
use sigo_types::BoxFuture;
use sigo_types::time::SystemClock;
use tokio::runtime::Handle;
use tokio::sync::watch;
use tokio::time::Instant;

#[derive(Clone, Copy, Default, PartialEq)]
enum Door {
    #[default]
    Open,
    Unreachable,
    Revoked,
}

#[derive(Default)]
struct HostState {
    door: Door,
    dials: Vec<Instant>,
    /// The connection and the time of each Chat stream that was asked for.
    streams: Vec<(usize, Instant)>,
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
                state_dir: PathBuf::from("/tmp/fake-sigo-chat-recovery"),
            },
            Arc::new(self.clone()),
            Arc::new(SystemClock),
            EnvironmentClientOptions::default(),
        )
        .await
        .unwrap()
    }

    /// The Secure channel goes away, and `door` is what the next connection finds.
    fn lose_channel(&self, door: Door) {
        self.with(|state| {
            state.door = door;
            if let Some(close) = state.close.take() {
                let _ = close.send(true);
            }
        });
    }

    fn streams(&self) -> Vec<usize> {
        self.with(|state| state.streams.iter().map(|(on, _)| *on).collect())
    }
}

fn unused<T>() -> BoxFuture<'static, Result<T, EnvironmentClientError>> {
    Box::pin(async { Err(EnvironmentClientError::Closed) })
}

/// A Chat stream that stays silent until its channel closes.
struct SilentStream(watch::Receiver<bool>);

impl RpcResponseStreamPort for SilentStream {
    fn recv(&mut self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
        Box::pin(async {
            let _ = self.0.wait_for(|closed| *closed).await;
            Err(ChannelError::Lost(String::from("broken pipe")).into())
        })
    }

    fn cancel(&self) {}
}

struct FakeConnection {
    host: Host,
    index: usize,
    closed: watch::Receiver<bool>,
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
                    environment_id: "env-fake".parse().unwrap(),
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
        unused()
    }

    fn diagnostics(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<DaemonDiagnostics, EnvironmentClientError>> {
        unused()
    }

    fn get_catalog(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<EnvironmentCatalog, EnvironmentClientError>> {
        unused()
    }

    fn read_layout<'a>(
        &'a self,
        _core_id: &'a sigo_types::id::CoreId,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutSnapshot, EnvironmentClientError>> {
        unused()
    }

    fn create_terminal<'a>(
        &'a self,
        _core_id: &'a sigo_types::id::CoreId,
        _expected_revision: u64,
        _spec: CreateTerminalSpec,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutEditOutcome, EnvironmentClientError>> {
        unused()
    }

    fn open_terminal_records_stream(
        &self,
        _priority: TerminalStreamPriority,
    ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
        Err(EnvironmentClientError::Closed)
    }

    fn open_server_stream_bytes<'a>(
        &'a self,
        _method: &'a str,
        _request: Vec<u8>,
    ) -> BoxFuture<'a, Result<Box<dyn RpcResponseStreamPort>, EnvironmentClientError>> {
        self.host
            .with(|state| state.streams.push((self.index, Instant::now())));
        let stream: Box<dyn RpcResponseStreamPort> = Box::new(SilentStream(self.closed.clone()));
        Box::pin(async { Ok(stream) })
    }

    fn close(&self) {}

    fn wait_closed(&self) -> BoxFuture<'_, Option<ChannelClose>> {
        let mut closed = self.closed.clone();
        Box::pin(async move {
            let _ = closed.wait_for(|closed| *closed).await;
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
            match state.door {
                Door::Open => {}
                Door::Unreachable => return Err(ChannelError::SocketRefused),
                Door::Revoked => return Err(ChannelError::DeviceRevoked),
            }
            let (close, closed) = watch::channel(false);
            state.close = Some(close);
            let connection: Box<dyn EnvironmentConnectionPort> = Box::new(FakeConnection {
                host: self.clone(),
                index: state.dials.len(),
                closed,
            });
            Ok(connection)
        });
        Box::pin(async move { connected })
    }
}

/// The computer in front of the app, which may become another one.
#[derive(Clone)]
struct Front(Arc<watch::Sender<Option<EnvironmentClient>>>);

impl Front {
    fn new(client: EnvironmentClient) -> Self {
        Self(Arc::new(watch::Sender::new(Some(client))))
    }
}

impl ChatConnect for Front {
    fn port(&self, _target: &ChatTarget) -> Option<Arc<dyn ChatPort>> {
        Some(Arc::new(self.0.borrow().clone()?))
    }

    fn changed(&self) -> BoxFuture<'static, ()> {
        let mut front = self.0.subscribe();
        Box::pin(async move {
            let _ = front.changed().await;
        })
    }
}

fn chat(front: &Front) -> ChatTerminal {
    let target = ChatTarget {
        environment_id: "env-fake".parse().unwrap(),
        core_id: "core".parse().unwrap(),
        terminal_id: "t1".parse().unwrap(),
    };
    ChatTerminal::new(target, String::from("MacBook Pro"), Arc::new(front.clone()))
}

fn connection(chat: &ChatTerminal) -> String {
    let view: serde_json::Value = serde_json::from_str(&chat.view().borrow()).unwrap();
    view["connection"].as_str().unwrap().to_owned()
}

#[tokio::test(start_paused = true)]
async fn an_open_chat_leaves_dialing_to_the_environment_client() {
    let host = Host::default();
    let front = Front::new(host.client().await);
    let chat = chat(&front);
    let _watch = chat.watch(&Handle::current());
    tokio::time::sleep(Duration::from_secs(1)).await;

    host.lose_channel(Door::Unreachable);
    // The client's pauses have reached their five seconds by then.
    tokio::time::sleep(Duration::from_secs(30)).await;
    host.with(|state| state.dials.clear());
    tokio::time::sleep(Duration::from_mins(2)).await;
    let gaps = host.with(|state| {
        let gaps = state.dials.windows(2).map(|pair| pair[1] - pair[0]);
        gaps.collect::<Vec<_>>()
    });
    assert!(gaps.len() > 10, "the client keeps dialing: {gaps:?}");
    assert!(
        gaps.iter().all(|gap| *gap >= Duration::from_secs(4)),
        "a dial came outside the client's pace: {gaps:?}"
    );
    assert_eq!(connection(&chat), "waiting");
    assert_eq!(host.streams(), [1]);
}

#[tokio::test(start_paused = true)]
async fn a_new_generation_brings_the_stream_back_once_and_at_once() {
    let host = Host::default();
    let front = Front::new(host.client().await);
    let chat = chat(&front);
    let _watch = chat.watch(&Handle::current());
    tokio::time::sleep(Duration::from_secs(1)).await;

    host.lose_channel(Door::Unreachable);
    tokio::time::sleep(Duration::from_secs(60)).await;
    host.with(|state| state.door = Door::Open);
    tokio::time::sleep(Duration::from_secs(60)).await;
    let (back, dialed, count) = host.with(|state| {
        let back = state.streams[1].1;
        (back, *state.dials.last().unwrap(), state.streams.len())
    });
    assert_eq!(count, 2);
    assert!(back - dialed < Duration::from_millis(50));
}

#[tokio::test(start_paused = true)]
async fn a_device_that_lost_its_access_while_away_ends_the_chat() {
    let host = Host::default();
    let front = Front::new(host.client().await);
    let chat = chat(&front);
    let _watch = chat.watch(&Handle::current());
    tokio::time::sleep(Duration::from_secs(1)).await;

    host.lose_channel(Door::Revoked);
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(connection(&chat), "ended");
}

#[tokio::test(start_paused = true)]
async fn a_chat_follows_the_connection_that_replaces_its_own() {
    let old = Host::default();
    let client = old.client().await;
    let front = Front::new(client.clone());
    let chat = chat(&front);
    let _watch = chat.watch(&Handle::current());
    tokio::time::sleep(Duration::from_secs(1)).await;

    front.0.send_replace(None);
    old.lose_channel(Door::Unreachable);
    client.shutdown().await;
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(connection(&chat), "waiting");

    let new = Host::default();
    front.0.send_replace(Some(new.client().await));
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(new.streams(), [1]);
}
