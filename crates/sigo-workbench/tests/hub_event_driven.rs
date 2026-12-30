//! Event-driven Environment projection supervisor: no periodic core rescans while waiting for
//! a local `herdr-core` socket, and immediate rescan on filesystem change or selection update.

use sigo_types::BoxFuture;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use sigo_terminal_streams::{Config, CoreHostPort, PowerSignal, TerminalStreams};
use sigo_workbench::{
    CoreStatePort, EnvironmentProjectionHub, EnvironmentScopePort, LocalEnvironment,
};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixListener;
use tokio::sync::watch;
use uuid::Uuid;

struct CountingHost {
    resolved_calls: AtomicUsize,
}

impl CoreHostPort for CountingHost {
    fn resolved_sockets(&self) -> Vec<PathBuf> {
        self.resolved_calls.fetch_add(1, Ordering::SeqCst);
        Vec::new()
    }
    fn is_suspended(&self) -> bool {
        false
    }
    fn subscribe_power(&self) -> watch::Receiver<PowerSignal> {
        let (tx, _) = watch::channel(PowerSignal {
            suspended: false,
            revision: 0,
        });
        tx.subscribe()
    }
    fn log_connected(&self, _sockets: &[PathBuf]) {}
    fn log_unreachable(
        &self,
        _sockets: &[PathBuf],
        _stage: &'static str,
        _code: &str,
        _elapsed_ms: Option<u32>,
    ) {
    }
    fn notify_core_lost(&self, _stage: &str, _code: &str) {}
}

struct RootsCoreState {
    root: PathBuf,
    selection_tx: watch::Sender<u64>,
}

impl CoreStatePort for RootsCoreState {
    fn selection_generation(&self) -> u64 {
        *self.selection_tx.borrow()
    }
    fn is_suspended(&self) -> bool {
        false
    }
    fn subscribe_selection_changes(&self) -> watch::Receiver<u64> {
        self.selection_tx.subscribe()
    }
    fn source_roots(&self) -> Vec<PathBuf> {
        vec![self.root.clone()]
    }
}

struct TestScope;

impl EnvironmentScopePort for TestScope {
    fn local_environment(&self) -> BoxFuture<'_, LocalEnvironment> {
        Box::pin(async move {
            LocalEnvironment {
                id: "env-test".parse().unwrap(),
                name: "test-env".to_owned(),
            }
        })
    }
    fn environment_id(&self) -> BoxFuture<'_, sigo_types::id::EnvironmentId> {
        Box::pin(async move { "env-test".parse().unwrap() })
    }
}

fn temp_root(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("sigo-{label}-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn claude_terminal(app: Option<&str>) -> serde_json::Value {
    serde_json::json!({
        "address": "t1", "labels": {}, "argv": ["claude"], "cwd": "/tmp", "title": "Claude Code",
        "state": "live", "created_ms": 1, "screen": "exact", "cols": 80, "rows": 24,
        "status": app.map(|app| serde_json::json!({ "app": app, "state": "idle" })),
    })
}

/// A core with one machine that is in the next of `machine_states` each time the list is read, or
/// with no machine. It sends one heartbeat, then its Claude Code in `t1` says which agent it is.
fn mock_core(
    socket: PathBuf,
    machine_states: &'static [&'static str],
) -> tokio::task::JoinHandle<()> {
    mock_core_with_titles(socket, machine_states, &[], Arc::default())
}

fn mock_core_with_titles(
    socket: PathBuf,
    machine_states: &'static [&'static str],
    titles: &'static [&'static str],
    gets: Arc<AtomicUsize>,
) -> tokio::task::JoinHandle<()> {
    let reads = Arc::new(AtomicUsize::new(0));
    tokio::spawn(async move {
        let listener = UnixListener::bind(&socket).unwrap();
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                break;
            };
            let reads = Arc::clone(&reads);
            let gets = Arc::clone(&gets);
            tokio::spawn(async move {
                let (reader, mut writer) = stream.into_split();
                let mut lines = BufReader::new(reader).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let Ok(request) = serde_json::from_str::<serde_json::Value>(&line) else {
                        break;
                    };
                    let id = request["id"].clone();
                    let method = request["method"].as_str().unwrap_or_default();
                    let result = match method {
                        "hello" => serde_json::json!({
                            "generation": 1,
                            "version": "0.1.23",
                            "core": { "id": "core-healthy", "name": "healthy" },
                            "framed": false,
                            "features": [],
                            "methods": ["hello", "terminal.list", "terminal.get", "machine.list", "events.subscribe"]
                        }),
                        "terminal.list" => {
                            serde_json::json!({ "terminals": [], "hidden_finished": 0, "machines": [] })
                        }
                        "machine.list" => {
                            let read = reads.fetch_add(1, Ordering::SeqCst);
                            let state = machine_states.get(read).or(machine_states.last());
                            let machines: Vec<_> = state
                                .map(|state| {
                                    serde_json::json!({
                                        "name": "box", "target": "box", "id": "m1",
                                        "host": "box", "version": "0.1.23", "state": state,
                                    })
                                })
                                .into_iter()
                                .collect();
                            serde_json::json!({ "machines": machines })
                        }
                        "terminal.get" => {
                            gets.fetch_add(1, Ordering::SeqCst);
                            claude_terminal(Some("claude-code"))
                        }
                        "events.subscribe" => {
                            serde_json::json!({ "seq": 1, "terminals": [claude_terminal(None)] })
                        }
                        _ => serde_json::json!({}),
                    };
                    let reply = serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": result });
                    if writer
                        .write_all(format!("{reply}\n").as_bytes())
                        .await
                        .is_err()
                    {
                        break;
                    }
                    if method == "events.subscribe" {
                        let beat = r#"{"jsonrpc":"2.0","method":"heartbeat","params":{}}"#;
                        let status = serde_json::json!({
                            "jsonrpc": "2.0", "method": "event",
                            "params": {
                                "seq": 2, "terminal": "t1", "type": "status",
                                "data": { "status": { "app": "claude-code", "state": "idle" } },
                            },
                        });
                        let _ = writer
                            .write_all(format!("{beat}\n{status}\n").as_bytes())
                            .await;
                        for (index, title) in titles.iter().enumerate() {
                            let frame = serde_json::json!({
                                "jsonrpc": "2.0", "method": "event",
                                "params": {
                                    "seq": index + 3, "terminal": "t1", "type": "title",
                                    "data": { "title": title },
                                },
                            });
                            let _ = writer.write_all(format!("{frame}\n").as_bytes()).await;
                        }
                    }
                }
            });
        }
    })
}

struct LiveHostSocket {
    socket: PathBuf,
    resolved_calls: AtomicUsize,
}

impl CoreHostPort for LiveHostSocket {
    fn resolved_sockets(&self) -> Vec<PathBuf> {
        self.resolved_calls.fetch_add(1, Ordering::SeqCst);
        vec![self.socket.clone()]
    }
    fn is_suspended(&self) -> bool {
        false
    }
    fn subscribe_power(&self) -> watch::Receiver<PowerSignal> {
        let (tx, _) = watch::channel(PowerSignal {
            suspended: false,
            revision: 0,
        });
        tx.subscribe()
    }
    fn log_connected(&self, _sockets: &[PathBuf]) {}
    fn log_unreachable(
        &self,
        _sockets: &[PathBuf],
        _stage: &'static str,
        _code: &str,
        _elapsed_ms: Option<u32>,
    ) {
    }
    fn notify_core_lost(&self, _stage: &str, _code: &str) {}
}

#[tokio::test]
async fn supervisor_waits_event_driven_without_polling_and_rescans_on_socket_change() {
    let state_dir = temp_root("hub-event-state");
    let watched = temp_root("hub-event-root");
    let host = Arc::new(CountingHost {
        resolved_calls: AtomicUsize::new(0),
    });
    let host_port: Arc<dyn CoreHostPort> = Arc::<CountingHost>::clone(&host);
    let streams = TerminalStreams::new(Config::new(state_dir.clone()), host_port);
    let (selection_tx, _) = watch::channel(0u64);
    let core_state: Arc<dyn CoreStatePort> = Arc::new(RootsCoreState {
        root: watched.clone(),
        selection_tx,
    });
    let hub = EnvironmentProjectionHub::new(
        core_state,
        Arc::new(TestScope),
        &tokio_util::sync::CancellationToken::new(),
    );

    // No core is present, so subscribe returns None after starting the supervisor.
    let subscribed = hub
        .subscribe_with_resume(&streams, &"env-test".parse().unwrap(), None)
        .await;
    assert!(subscribed.is_none());

    // Give the supervisor a moment to park on the filesystem watcher.
    tokio::time::sleep(Duration::from_millis(150)).await;
    let baseline = host.resolved_calls.load(Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(
        host.resolved_calls.load(Ordering::SeqCst),
        baseline,
        "supervisor must not periodically rescan when waiting for a core"
    );

    // A new socket file in a watched root wakes discovery.
    std::fs::write(watched.join("core.sock"), b"").unwrap();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while tokio::time::Instant::now() < deadline {
        if host.resolved_calls.load(Ordering::SeqCst) > baseline {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(
        host.resolved_calls.load(Ordering::SeqCst) > baseline,
        "filesystem event must trigger a core source rescan"
    );

    hub.stop().await;
    streams.close_all().await;
    let _ = std::fs::remove_dir_all(&state_dir);
    let _ = std::fs::remove_dir_all(&watched);
}

#[tokio::test]
async fn supervisor_with_healthy_watcher_has_no_periodic_wakeups() {
    let state_dir = temp_root("hub-healthy-state");
    let watched = PathBuf::from(format!("/tmp/sigo-hub-healthy-{}", Uuid::new_v4().simple()));
    std::fs::create_dir_all(&watched).unwrap();
    let socket = watched.join("core.sock");
    let server = mock_core(socket.clone(), &[]);
    // Wait for the listener to bind before starting the supervisor.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    while !socket.exists() && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let host = Arc::new(LiveHostSocket {
        socket: socket.clone(),
        resolved_calls: AtomicUsize::new(0),
    });
    let host_port: Arc<dyn CoreHostPort> = Arc::<LiveHostSocket>::clone(&host);
    let streams = TerminalStreams::new(Config::new(state_dir.clone()), host_port);
    let (selection_tx, _) = watch::channel(0u64);
    let core_state: Arc<dyn CoreStatePort> = Arc::new(RootsCoreState {
        root: watched.clone(),
        selection_tx,
    });
    let hub = EnvironmentProjectionHub::new(
        core_state,
        Arc::new(TestScope),
        &tokio_util::sync::CancellationToken::new(),
    );

    let subscribed = hub
        .subscribe_with_resume(&streams, &"env-test".parse().unwrap(), None)
        .await;
    assert!(
        subscribed.is_some(),
        "healthy watcher should produce a snapshot"
    );
    // Allow the supervisor to enter its steady event wait with the core watcher installed.
    tokio::time::sleep(Duration::from_millis(150)).await;
    let baseline = host.resolved_calls.load(Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(700)).await;
    assert_eq!(
        host.resolved_calls.load(Ordering::SeqCst),
        baseline,
        "supervisor must not periodically wake or rescan while a healthy core watcher exists"
    );

    hub.stop().await;
    streams.close_all().await;
    server.abort();
    let _ = std::fs::remove_dir_all(&state_dir);
    let _ = std::fs::remove_dir_all(&watched);
}

async fn with_core(
    machine_states: &'static [&'static str],
    titles: &'static [&'static str],
    check: impl AsyncFnOnce(&EnvironmentProjectionHub, &TerminalStreams, &AtomicUsize),
) {
    let gets = Arc::new(AtomicUsize::new(0));
    let state_dir = temp_root("hub-hears-state");
    let watched = PathBuf::from(format!("/tmp/sigo-hub-hears-{}", Uuid::new_v4().simple()));
    std::fs::create_dir_all(&watched).unwrap();
    let socket = watched.join("core.sock");
    let server = mock_core_with_titles(socket.clone(), machine_states, titles, Arc::clone(&gets));
    let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    while !socket.exists() && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let host: Arc<dyn CoreHostPort> = Arc::new(LiveHostSocket {
        socket: socket.clone(),
        resolved_calls: AtomicUsize::new(0),
    });
    let streams = TerminalStreams::new(Config::new(state_dir.clone()), host);
    let (selection_tx, _) = watch::channel(0u64);
    let core_state: Arc<dyn CoreStatePort> = Arc::new(RootsCoreState {
        root: watched.clone(),
        selection_tx,
    });
    let hub = EnvironmentProjectionHub::new(
        core_state,
        Arc::new(TestScope),
        &tokio_util::sync::CancellationToken::new(),
    );

    check(&hub, &streams, &gets).await;
    hub.stop().await;
    streams.close_all().await;
    server.abort();
    let _ = std::fs::remove_dir_all(&state_dir);
    let _ = std::fs::remove_dir_all(&watched);
}

/// Waits until what a new subscriber of a hub on `mock_core` hears contains `expected`.
async fn hears(machine_states: &'static [&'static str], expected: &str) {
    with_core(machine_states, &[], async |hub, streams, _| {
        let (snapshot, _, _, mut updates) = hub
            .subscribe_with_resume(streams, &"env-test".parse().unwrap(), None)
            .await
            .expect("snapshot");
        let mut heard = format!("{snapshot:?}");
        tokio::time::timeout(Duration::from_secs(3), async {
            while !heard.contains(expected) {
                heard = format!("{:?}", updates.recv().await.unwrap());
            }
        })
        .await
        .unwrap_or_else(|_| panic!("never heard {expected}; the last update was {heard}"));
    })
    .await;
}

#[tokio::test]
async fn a_machine_that_goes_away_is_noticed_without_an_event() {
    hears(&["connected", "unreachable"], "\"unreachable\"").await;
}

/// Claude Code sets its title before it says which agent it is. Chat is offered for an agent only.
#[tokio::test]
async fn an_agent_that_names_itself_after_its_title_is_listed_as_an_agent() {
    hears(&[], "agent: true").await;
}

/// A core that starts again writes its files before it answers, all in one burst, and nothing after
/// it is ready says so.
#[tokio::test]
async fn a_core_that_answers_after_its_files_changed_is_found() {
    let state_dir = temp_root("hub-late-state");
    let watched = temp_root("hub-late-root");
    let socket = PathBuf::from(format!(
        "/tmp/sigo-hub-late-{}.sock",
        Uuid::new_v4().simple()
    ));
    let host = Arc::new(LiveHostSocket {
        socket: socket.clone(),
        resolved_calls: AtomicUsize::new(0),
    });
    let host_port: Arc<dyn CoreHostPort> = Arc::<LiveHostSocket>::clone(&host);
    let streams = TerminalStreams::new(Config::new(state_dir.clone()), host_port);
    let (selection_tx, _) = watch::channel(0u64);
    let core_state: Arc<dyn CoreStatePort> = Arc::new(RootsCoreState {
        root: watched.clone(),
        selection_tx,
    });
    let hub = EnvironmentProjectionHub::new(
        core_state,
        Arc::new(TestScope),
        &tokio_util::sync::CancellationToken::new(),
    );
    let mut feed = hub
        .subscribe_core_feed(&streams, "env-test".parse().unwrap())
        .await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    let before = host.resolved_calls.load(Ordering::SeqCst);

    std::fs::write(watched.join("core.sock"), b"").unwrap();
    tokio::time::timeout(Duration::from_secs(3), async {
        while host.resolved_calls.load(Ordering::SeqCst) == before {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("the change is looked at");
    let server = mock_core(socket.clone(), &[]);
    let found = tokio::time::timeout(Duration::from_secs(5), feed.recv()).await;

    hub.stop().await;
    streams.close_all().await;
    server.abort();
    let _ = std::fs::remove_dir_all(&state_dir);
    let _ = std::fs::remove_dir_all(&watched);
    let _ = std::fs::remove_file(&socket);
    assert!(
        matches!(found, Ok(Some(_))),
        "the core that answers now is found"
    );
}

#[tokio::test]
async fn spinner_frames_do_not_wake_inbox_or_advance_the_directory() {
    use sigo_workbench::SharedCoreFeedEvent;

    let titles = &[
        "\u{280b} Claude Code",
        "\u{2819} Claude Code",
        "Build",
        "\u{280b} Build",
        "Build \u{2819}",
        "Build",
        "[ ! ] Action Required",
        "[ . ] Action Required",
        "Deploy",
    ];
    with_core(&[], titles, async |hub, streams, gets| {
        let env = "env-test".parse::<sigo_types::id::EnvironmentId>().unwrap();
        let mut feed = hub.subscribe_core_feed(streams, env.clone()).await;
        let sequences = tokio::time::timeout(Duration::from_secs(5), async {
            let mut seen = Vec::new();
            loop {
                if let Some(SharedCoreFeedEvent::Event { seq, .. }) = feed.recv().await {
                    seen.push(seq);
                    if seq == 11 {
                        return seen;
                    }
                }
            }
        })
        .await
        .unwrap();
        let (_, revision, _, _) = hub
            .subscribe_with_resume(streams, &env, None)
            .await
            .unwrap();
        // The status and three distinct titles follow the initial snapshot.
        assert_eq!(sequences, [2, 5, 9, 11]);
        assert_eq!(gets.load(Ordering::SeqCst), 1, "only status needs a read");
        assert_eq!(revision, 5);
    })
    .await;
}
