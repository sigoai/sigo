//! Integration tests proving that registering a brand-new [`ChatAdapter`] works end-to-end over
//! `sigo.conversations.v1.ConversationsService/Channel` with zero changes to Channel dispatch, and
//! that [`VersionRange`] enforcement rejects out-of-range agent versions with
//! `UnavailableReason::UnsupportedAgentVersion` (ADR-0086, SIGO-1032).

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use serde_json::{Value, json};
use sigo_channel::rpc::{RpcCallOptions, RpcClient, RpcServer};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_daemon::access::{AccessManager, SessionCaller};
use sigo_daemon::agents::projection::AgentProjectionManager;
use sigo_daemon::conversations::adapter::{
    AdapterPaths, BoxFuture, ChatAdapter, ChatAdapterRegistry, FeedEvent, OpenFeed,
    ReadFeedRequest, ResolvedConversation, ResolvedSession, StopAction, TerminalFacts,
    VersionRange,
};
use sigo_daemon::conversations::register_conversations_handlers_for_caller;
use sigo_daemon::core_probe::CoreConfig;
use sigo_daemon::layout::LayoutManager;
use sigo_daemon::paths::ensure_private_socket_dir;
use sigo_daemon::peer::{PeerCredentials, PeerOrigin};
use sigo_daemon::relay_link::RelayState;
use sigo_daemon::rpc_server::DaemonRpcState;
use sigo_daemon::runtime_supervisor::{RuntimeSupervisor, RuntimeSupervisorConfig};
use sigo_daemon::streams::TerminalStreamManager;
use sigo_daemon::supervisor::SupervisionRegistry;
use sigo_daemon::workspace_replica::WorkspaceReplicaManager;
use sigo_daemon::worktree::WorktreeManager;
use sigo_protocol::METHOD_CONVERSATIONS_CHANNEL;
use sigo_protocol::conversations::v1::{
    AnswerQuestion, ChannelRequest, ChannelResponse, CloseConversation, ConfigFailureReason,
    ConversationAsk, ConversationCommand, ConversationEntry, ConversationTerminalRef, ListCommands,
    LoadOlder, MessageEntry, MessageKind, OpenConversation, ReadSuggestion, SendMessage, SetConfig,
    StopTurn, UnavailableReason, channel_request, channel_response, conversation_entry,
};
use sigo_protocol::environment::v1::CoreSourceKind;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::{Mutex, mpsc, watch};
use uuid::Uuid;

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!("{prefix}-{}", Uuid::new_v4()));
    ensure_private_socket_dir(&dir).unwrap();
    dir
}

struct MockCoreState {
    core_id: String,
    terminals: Mutex<Vec<Value>>,
    sent_texts: Mutex<Vec<String>>,
    sent_keys: Mutex<Vec<Vec<String>>>,
    screen_text: Mutex<String>,
}

async fn spawn_mock_core(
    socket_path: PathBuf,
    state: Arc<MockCoreState>,
) -> tokio::task::JoinHandle<()> {
    let _ = fs::remove_file(&socket_path);
    let listener = UnixListener::bind(&socket_path).expect("bind mock core");
    tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                break;
            };
            let st = Arc::clone(&state);
            tokio::spawn(async move {
                let (read_half, mut write_half) = stream.into_split();
                let mut reader = BufReader::new(read_half);
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line).await {
                    if n == 0 {
                        break;
                    }
                    let req: Value = match serde_json::from_str(&line) {
                        Ok(v) => v,
                        Err(_) => {
                            line.clear();
                            continue;
                        }
                    };
                    line.clear();
                    let id = req.get("id").cloned().unwrap_or(json!(1));
                    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
                    let params = req.get("params").cloned().unwrap_or(json!({}));

                    let reply = match method {
                        "hello" => json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {
                                "protocol": 1,
                                "generation": 1,
                                "framed": false,
                                "core": { "id": st.core_id, "name": "mock-core", "version": "0.1.23" }
                            }
                        }),
                        "terminal.get" => {
                            let addr = params.get("terminal").and_then(Value::as_str).unwrap_or("");
                            let found = st
                                .terminals
                                .lock()
                                .await
                                .iter()
                                .find(|t| t.get("address").and_then(Value::as_str) == Some(addr))
                                .cloned();
                            match found {
                                Some(term) => json!({ "jsonrpc": "2.0", "id": id, "result": term }),
                                None => json!({
                                    "jsonrpc": "2.0",
                                    "id": id,
                                    "error": { "code": -32004, "message": "not found", "data": { "kind": "not_found" } }
                                }),
                            }
                        }
                        "terminal.list" => {
                            let terms = st.terminals.lock().await.clone();
                            json!({ "jsonrpc": "2.0", "id": id, "result": { "terminals": terms } })
                        }
                        "machine.list" => {
                            json!({ "jsonrpc": "2.0", "id": id, "result": { "machines": [] } })
                        }
                        "terminal.keys" => {
                            let keys: Vec<String> = params
                                .get("keys")
                                .and_then(Value::as_array)
                                .map(|a| {
                                    a.iter()
                                        .filter_map(|v| v.as_str().map(ToOwned::to_owned))
                                        .collect()
                                })
                                .unwrap_or_default();
                            st.sent_keys.lock().await.push(keys);
                            json!({ "jsonrpc": "2.0", "id": id, "result": { "turn": 1 } })
                        }
                        "terminal.send" => {
                            let text = params
                                .get("text")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned();
                            st.sent_texts.lock().await.push(text);
                            json!({ "jsonrpc": "2.0", "id": id, "result": { "turn": 2 } })
                        }
                        "terminal.read" => {
                            let text = st.screen_text.lock().await.clone();
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": { "complete": true, "how": "screen", "text": text }
                            })
                        }
                        _ => json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "error": { "code": -32601, "message": "method not found", "data": { "kind": "unsupported" } }
                        }),
                    };
                    let mut out = serde_json::to_string(&reply).unwrap();
                    out.push('\n');
                    if write_half.write_all(out.as_bytes()).await.is_err() {
                        break;
                    }
                }
            });
        }
    })
}

fn build_rpc_state(
    state_dir: PathBuf,
    core_socket: PathBuf,
    registry: ChatAdapterRegistry,
) -> Arc<DaemonRpcState> {
    let core_config = CoreConfig {
        source: CoreSourceKind::Explicit,
        sockets: vec![core_socket],
    };
    let streams = TerminalStreamManager::new(state_dir.clone(), core_config.clone());
    let agents =
        AgentProjectionManager::new(state_dir.clone(), core_config.clone(), streams.clone());
    let inbox = sigo_daemon::agents::inbox_service::InboxService::new(
        agents.clone(),
        sigo_daemon::agents::inbox_store::InboxMarksStore::new(
            &state_dir,
            "env-adapter-test".to_owned(),
            SupervisionRegistry::new(),
        ),
    );
    let layout = LayoutManager::new(streams.clone(), agents.clone());
    let terminal_directory = sigo_daemon::terminal_directory::TerminalDirectoryManager::new(
        streams.clone(),
        layout.clone(),
    );
    let worktree = WorktreeManager::new(
        state_dir.clone(),
        streams.clone(),
        agents.clone(),
        layout.clone(),
    );
    let access = AccessManager::new(state_dir.clone());
    let handoff = sigo_daemon::notifications::handoff::DesktopHandoffTracker::new(
        "env-adapter-test".to_owned(),
        agents.clone(),
        streams.clone(),
    );
    let notifications = sigo_daemon::notifications::NotificationsManager::new(
        state_dir.clone(),
        agents.clone(),
        inbox.marks().clone(),
        access.clone(),
        streams.clone(),
        handoff,
    );
    Arc::new(
        DaemonRpcState {
            state_dir: state_dir.clone(),
            app_version: "0.1.0-test".to_owned(),
            host: "test".to_owned(),
            pid: u64::from(std::process::id()),
            started_at_ms: 1000,
            features: vec!["conversations".to_owned()],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            core_config,
            relay_state: RelayState::new(),
            supervision: SupervisionRegistry::new(),
            access,
            files: sigo_daemon::files::FilesManager::new(),
            streams: streams.clone(),
            agents,
            inbox,
            operation_approvals: sigo_daemon::operation_approvals::OperationApprovals::new(
                state_dir.to_path_buf(),
                streams,
                tokio::sync::watch::channel(false).1,
            ),
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica: WorkspaceReplicaManager::new(state_dir.clone(), None),
            runtime: RuntimeSupervisor::new(
                RuntimeSupervisorConfig::from_env(state_dir, "env-adapter-test".to_owned()),
                SupervisionRegistry::new(),
            ),
            chat_adapters: Arc::new(ChatAdapterRegistry::default()),
            restart_tx: None,
            allow_remote_writes: true,
        }
        .with_chat_adapters(Arc::new(registry)),
    )
}

async fn recv_response(stream: &mut sigo_channel::rpc::RpcCallStream) -> Option<ChannelResponse> {
    tokio::time::timeout(
        Duration::from_secs(5),
        stream.recv_response::<ChannelResponse>(),
    )
    .await
    .expect("timed out waiting for ChannelResponse")
    .expect("rpc stream error")
}

/// Minimal test-only [`ChatAdapter`] completely unknown to `conversations/rpc.rs`.
struct MockAgentAdapter {
    app: &'static str,
    version_range: VersionRange,
    ready: Arc<AtomicBool>,
    live_tx_slot: Arc<StdMutex<Option<mpsc::UnboundedSender<FeedEvent>>>>,
}

impl MockAgentAdapter {
    fn new(
        app: &'static str,
        version_range: VersionRange,
        ready: Arc<AtomicBool>,
        live_tx_slot: Arc<StdMutex<Option<mpsc::UnboundedSender<FeedEvent>>>>,
    ) -> Self {
        Self {
            app,
            version_range,
            ready,
            live_tx_slot,
        }
    }
}

fn assistant_entry(id: &str, text: &str, ask: Option<ConversationAsk>) -> ConversationEntry {
    ConversationEntry {
        kind: Some(conversation_entry::Kind::Message(MessageEntry {
            id: id.to_owned(),
            kind: MessageKind::Assistant as i32,
            text: text.to_owned(),
            at: Some("2026-12-17T12:00:00.000Z".to_owned()),
            usage: None,
            continues: false,
            ask,
        })),
    }
}

impl ChatAdapter for MockAgentAdapter {
    fn app(&self) -> &str {
        self.app
    }

    fn version_range(&self) -> VersionRange {
        self.version_range
    }

    fn resolve<'a>(
        &'a self,
        terminal: &'a TerminalFacts,
        _paths: &'a AdapterPaths,
    ) -> BoxFuture<'a, ResolvedConversation> {
        let ready = self.ready.load(Ordering::SeqCst);
        let version = terminal.label("mock.version").map(ToOwned::to_owned);
        Box::pin(async move {
            if !ready {
                return ResolvedConversation::NotStarted;
            }
            ResolvedConversation::Open(ResolvedSession::new("mock-conv-42").with_version(version))
        })
    }

    fn read<'a>(
        &'a self,
        request: ReadFeedRequest,
    ) -> BoxFuture<'a, Result<OpenFeed, UnavailableReason>> {
        let slot = Arc::clone(&self.live_tx_slot);
        Box::pin(async move {
            if let Ok(mut guard) = slot.lock() {
                *guard = Some(request.event_tx);
            }
            // 205 initial entries so initial open sends 200 (`more = true`) and `older` returns 5.
            let history: Vec<ConversationEntry> = (1..=205)
                .map(|i| assistant_entry(&format!("m-{i}"), &format!("Mock reply {i}"), None))
                .collect();
            let (stop_tx, _stop_rx) = watch::channel(false);
            Ok(OpenFeed::from_history_with_tasks(
                request.resolved.conversation_id,
                history,
                request.latest_count,
                stop_tx,
                Vec::new(),
            ))
        })
    }

    fn commands<'a>(
        &'a self,
        _terminal: &'a TerminalFacts,
        _paths: &'a AdapterPaths,
    ) -> BoxFuture<'a, Vec<ConversationCommand>> {
        Box::pin(async {
            vec![ConversationCommand {
                name: "mock-help".to_owned(),
                description: "Show mock adapter help".to_owned(),
                hint: None,
                terminal: false,
            }]
        })
    }

    fn supports_suggestion(&self) -> bool {
        true
    }

    fn suggestion(&self, screen_text: &str) -> Option<String> {
        screen_text
            .strip_prefix("MOCK_SUGGEST:")
            .map(|s| s.trim().to_owned())
    }

    fn stop_action(&self) -> StopAction {
        StopAction::Keys(vec!["esc".to_owned()])
    }
}

#[tokio::test]
async fn custom_adapter_works_end_to_end_and_enforces_version_range() {
    let root = temp_dir("sigo-conv-adapter");
    let state_dir = root.join("state");
    fs::create_dir_all(&state_dir).unwrap();

    let ready = Arc::new(AtomicBool::new(false));
    let live_tx_slot: Arc<StdMutex<Option<mpsc::UnboundedSender<FeedEvent>>>> =
        Arc::new(StdMutex::new(None));

    let registry =
        ChatAdapterRegistry::with_builtin_adapters().with_adapter(Arc::new(MockAgentAdapter::new(
            "mock-agent",
            VersionRange::new([1, 2, 0], [1, 3, 0]),
            Arc::clone(&ready),
            Arc::clone(&live_tx_slot),
        )));

    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-adapter-1".to_owned(),
        terminals: Mutex::new(vec![
            json!({
                "address": "t-mock-good",
                "state": "live",
                "pid": 9001,
                "created_ms": 1700000000100u64,
                "cwd": "/work/mock",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["mock-agent"],
                "labels": { "mock.version": "1.2.5" },
                "foreground": { "pid": 9001, "name": "mock-agent", "cwd": "/work/mock" },
                "status": { "state": "working", "app": "mock-agent" }
            }),
            json!({
                "address": "t-mock-too-old",
                "state": "live",
                "pid": 9002,
                "created_ms": 1700000000101u64,
                "cwd": "/work/mock",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["mock-agent"],
                "labels": { "mock.version": "1.1.9" },
                "foreground": { "pid": 9002, "name": "mock-agent", "cwd": "/work/mock" },
                "status": { "state": "idle", "app": "mock-agent" }
            }),
            json!({
                "address": "t-mock-too-new",
                "state": "live",
                "pid": 9003,
                "created_ms": 1700000000102u64,
                "cwd": "/work/mock",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["mock-agent"],
                "labels": { "mock.version": "1.3.0" },
                "foreground": { "pid": 9003, "name": "mock-agent", "cwd": "/work/mock" },
                "status": { "state": "idle", "app": "mock-agent" }
            }),
        ]),
        sent_texts: Mutex::new(Vec::new()),
        sent_keys: Mutex::new(Vec::new()),
        screen_text: Mutex::new("MOCK_SUGGEST: run cargo check\n".to_owned()),
    });
    let core_handle = spawn_mock_core(core_socket.clone(), Arc::clone(&mock_core)).await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    let rpc_state = build_rpc_state(state_dir.clone(), core_socket, registry);
    let env_id = rpc_state.environment_id();

    let (server_sock, client_sock) = UnixStream::pair().unwrap();
    let server_session = MuxSession::open_local_unix(
        server_sock,
        SessionRole::Responder,
        SessionOptions::default(),
    )
    .unwrap();
    let client_session = MuxSession::open_local_unix(
        client_sock,
        SessionRole::Initiator,
        SessionOptions::default(),
    )
    .unwrap();
    let server = RpcServer::new(server_session);
    register_conversations_handlers_for_caller(
        &server,
        Arc::clone(&rpc_state),
        SessionCaller::Local(PeerCredentials {
            uid: 501,
            pid: 1,
            start_time_us: 1,
            is_local_owner: true,
            origin: PeerOrigin::UnixSocket,
        }),
    );
    let dispatch = server.spawn_dispatch();
    let client = RpcClient::new(client_session);
    let mut call = client
        .open_call(METHOD_CONVERSATIONS_CHANNEL, RpcCallOptions::default())
        .unwrap();

    // 1. Opening before a session exists emits NotStarted, then transitions to Opened once ready.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(ConversationTerminalRef {
                environment_id: env_id.clone(),
                core_id: "core-adapter-1".to_owned(),
                address: "t-mock-good".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();

    let first = recv_response(&mut call).await.unwrap();
    assert_eq!(first.id, 1);
    assert!(matches!(
        first.payload,
        Some(channel_response::Payload::NotStarted(_))
    ));

    ready.store(true, Ordering::SeqCst);
    let opened = recv_response(&mut call).await.unwrap();
    assert_eq!(opened.id, 1);
    match opened.payload {
        Some(channel_response::Payload::Opened(ev)) => {
            assert_eq!(ev.conversation_id, "mock-conv-42");
            assert_eq!(ev.entries.len(), 200);
            assert!(ev.more);
        }
        other => panic!("expected Opened, got {other:?}"),
    }

    // 2. LoadOlder returns the remaining 5 entries with `more = false`.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Older(LoadOlder { seq: 1 })),
    })
    .await
    .unwrap();
    let older = recv_response(&mut call).await.unwrap();
    match older.payload {
        Some(channel_response::Payload::Older(ev)) => {
            assert_eq!(ev.seq, 1);
            assert_eq!(ev.entries.len(), 5);
            assert!(!ev.more);
        }
        other => panic!("expected Older, got {other:?}"),
    }

    // 3. Live streamed entry carrying a pending question is delivered and tracked by `detect`.
    {
        let tx = live_tx_slot
            .lock()
            .unwrap()
            .as_ref()
            .expect("adapter stored event_tx")
            .clone();
        tx.send(FeedEvent::Entries(vec![assistant_entry(
            "ask-1",
            "Pick an option",
            Some(ConversationAsk {
                question: "Pick an option".to_owned(),
                ..Default::default()
            }),
        )]))
        .unwrap();
    }
    let live = recv_response(&mut call).await.unwrap();
    match live.payload {
        Some(channel_response::Payload::Entries(ev)) => {
            assert_eq!(ev.entries.len(), 1);
        }
        other => panic!("expected Entries, got {other:?}"),
    }

    // 4. Answer routes through the adapter and sends each key to mock core.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Answer(AnswerQuestion {
            seq: 2,
            entry: "ask-1".to_owned(),
            keys: vec!["2".to_owned(), "enter".to_owned()],
        })),
    })
    .await
    .unwrap();
    let answered = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        answered.payload,
        Some(channel_response::Payload::Answered(a)) if a.seq == 2
    ));
    assert_eq!(
        mock_core.sent_keys.lock().await.as_slice(),
        [vec!["2".to_owned()], vec!["enter".to_owned()]]
    );

    // 5. Send delivers text to mock core.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 3,
            text: "hello mock adapter".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    let sent = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        sent.payload,
        Some(channel_response::Payload::Sent(s)) if s.seq == 3
    ));
    assert_eq!(
        mock_core.sent_texts.lock().await.as_slice(),
        ["hello mock adapter"]
    );

    // 6. Commands dispatches to the adapter.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Commands(ListCommands { seq: 4 })),
    })
    .await
    .unwrap();
    let cmds = recv_response(&mut call).await.unwrap();
    match cmds.payload {
        Some(channel_response::Payload::Commands(ev)) => {
            assert_eq!(ev.seq, 4);
            assert_eq!(ev.commands.len(), 1);
            assert_eq!(ev.commands[0].name, "mock-help");
        }
        other => panic!("expected Commands, got {other:?}"),
    }

    // 7. Suggestion reads screen text and extracts suggestion via the adapter.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Suggestion(ReadSuggestion {
            seq: 5,
        })),
    })
    .await
    .unwrap();
    let sugg = recv_response(&mut call).await.unwrap();
    match sugg.payload {
        Some(channel_response::Payload::Suggestion(ev)) => {
            assert_eq!(ev.seq, 5);
            assert_eq!(ev.text.as_deref(), Some("run cargo check"));
        }
        other => panic!("expected Suggestion, got {other:?}"),
    }

    // 8. Stop uses the adapter's custom `StopAction::Keys(["esc"])`.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Stop(StopTurn { seq: 6 })),
    })
    .await
    .unwrap();
    let stopped = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        stopped.payload,
        Some(channel_response::Payload::Stopped(s)) if s.seq == 6
    ));
    assert_eq!(
        mock_core.sent_keys.lock().await.last().cloned(),
        Some(vec!["esc".to_owned()])
    );

    // 9. SetConfig defaults to `ConfigFailureReason::Unavailable`.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::SetConfig(SetConfig {
            seq: 7,
            config_id: "model".to_owned(),
            value: "fast".to_owned(),
        })),
    })
    .await
    .unwrap();
    let cfg_failed = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        cfg_failed.payload,
        Some(channel_response::Payload::ConfigFailed(ev))
            if ev.seq == 7 && ev.reason == ConfigFailureReason::Unavailable as i32
    ));

    // 10. Out-of-range versions (`< from` and `>= below`) return UnsupportedAgentVersion.
    for (sub_id, addr) in [(2, "t-mock-too-old"), (3, "t-mock-too-new")] {
        call.send_request(&ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::Open(OpenConversation {
                reference: Some(ConversationTerminalRef {
                    environment_id: env_id.clone(),
                    core_id: "core-adapter-1".to_owned(),
                    address: addr.to_owned(),
                }),
                resume: None,
            })),
        })
        .await
        .unwrap();
        let unavail = recv_response(&mut call).await.unwrap();
        assert_eq!(unavail.id, sub_id);
        assert!(
            matches!(
                unavail.payload,
                Some(channel_response::Payload::Unavailable(ev))
                    if ev.reason == UnavailableReason::UnsupportedAgentVersion as i32
            ),
            "expected UnsupportedAgentVersion for {addr}, got {:?}",
            unavail.payload
        );
    }

    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Close(CloseConversation {})),
    })
    .await
    .unwrap();
    call.close_requests();
    assert!(recv_response(&mut call).await.is_none());
    dispatch.abort();
    core_handle.abort();
    let _ = fs::remove_dir_all(&root);
}
