//! Channel RPC integration tests for the Antigravity (`agy`) native-TUI adapter
//! (ADR-0086, SIGO-1033).
//!
//! Exercises the real `ConversationsService/Channel` seam with a mock `herdr-core`, real OS child
//! processes holding `presence/<conversation>.lock` file descriptors, and the recorded agy 1.5.32
//! `transcript_full.jsonl` fixture.

use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader as StdBufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};
use sigo_channel::rpc::{RpcCallOptions, RpcClient, RpcServer};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_daemon::access::{AccessManager, SessionCaller};
use sigo_daemon::agents::projection::AgentProjectionManager;
use sigo_daemon::conversations::adapter::ChatAdapterRegistry;
use sigo_daemon::conversations::agy::AgyAdapter;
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
    ChannelRequest, ChannelResponse, CloseConversation, ConversationTerminalRef, ImageSlice,
    LoadOlder, MessageKind, OpenConversation, SendFailureReason, SendMessage, StopTurn, ToolKind,
    ToolResultStatus, UnavailableReason, channel_request, channel_response, conversation_entry,
};
use sigo_protocol::environment::v1::CoreSourceKind;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::Mutex;
use uuid::Uuid;

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!("{prefix}-{}", Uuid::new_v4()));
    ensure_private_socket_dir(&dir).unwrap();
    dir
}

fn fixture_1_5_32_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/conversations/agy/1.5.32/transcript_full.jsonl")
}

/// Real child process whose open file descriptor 3 can be switched dynamically between lock files,
/// mirroring `agy`'s presence lock across startup, first prompt, `/clear`, and `/resume`.
struct LockHolder {
    child: Child,
    stdin: ChildStdin,
    stdout: StdBufReader<ChildStdout>,
}

impl LockHolder {
    fn spawn() -> Self {
        let mut child = Command::new("/bin/sh")
            .arg("-c")
            .arg(
                "while IFS= read -r target; do \
                   exec 3<&- 2>/dev/null || true; \
                   if [ -n \"$target\" ]; then exec 3<\"$target\"; fi; \
                   printf 'READY\\n'; \
                 done",
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn lock holder child");
        let stdin = child.stdin.take().unwrap();
        let stdout = StdBufReader::new(child.stdout.take().unwrap());
        Self {
            child,
            stdin,
            stdout,
        }
    }

    fn pid(&self) -> u32 {
        self.child.id()
    }

    fn hold_lock(&mut self, lock_path: &Path) {
        if !lock_path.exists() {
            File::create(lock_path).unwrap();
        }
        writeln!(self.stdin, "{}", lock_path.display()).unwrap();
        self.stdin.flush().unwrap();
        let mut ack = String::new();
        self.stdout.read_line(&mut ack).unwrap();
        assert_eq!(ack.trim(), "READY");
    }
}

impl Drop for LockHolder {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct MockCoreState {
    core_id: String,
    terminals: Mutex<Vec<Value>>,
    sent_texts: Mutex<Vec<String>>,
    sent_keys: Mutex<Vec<Vec<String>>>,
    screen_text: Mutex<String>,
    put_dir: PathBuf,
    put_bytes: Mutex<usize>,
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
                        "terminal.put_begin" => {
                            let transfer = params
                                .get("transfer")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned();
                            let bytes =
                                params.get("bytes").and_then(Value::as_u64).unwrap_or(0) as usize;
                            *st.put_bytes.lock().await = bytes;
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": { "transfer": transfer }
                            })
                        }
                        "terminal.put_chunk" => {
                            let bytes = *st.put_bytes.lock().await;
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": { "bytes": bytes }
                            })
                        }
                        "terminal.put_finish" => {
                            let saved = st.put_dir.join("sigo-chat.png");
                            let bytes = *st.put_bytes.lock().await;
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "bytes": bytes,
                                    "path": saved.to_string_lossy()
                                }
                            })
                        }
                        "terminal.put_abort" => {
                            json!({ "jsonrpc": "2.0", "id": id, "result": { "aborted": true } })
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
            "env-agy-test".to_owned(),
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
        "env-agy-test".to_owned(),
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
                RuntimeSupervisorConfig::from_env(state_dir, "env-agy-test".to_owned()),
                SupervisionRegistry::new(),
            ),
            chat_adapters: Arc::new(ChatAdapterRegistry::default()),
            restart_tx: None,
            allow_remote_writes: true,
        }
        .with_chat_adapters(Arc::new(registry)),
    )
}

async fn open_local_channel(
    rpc_state: Arc<DaemonRpcState>,
) -> (
    sigo_channel::rpc::RpcCallStream,
    tokio::task::JoinHandle<()>,
) {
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
        rpc_state,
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
    let call = client
        .open_call(METHOD_CONVERSATIONS_CHANNEL, RpcCallOptions::default())
        .unwrap();
    (call, dispatch)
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

fn agy_terminal_json(address: &str, pid: u32) -> Value {
    json!({
        "address": address,
        "state": "live",
        "pid": pid,
        "created_ms": 1700000000100u64,
        "cwd": "/work/demo",
        "cols": 100,
        "rows": 30,
        "screen": "exact",
        "argv": ["agy"],
        "labels": {},
        "foreground": { "pid": pid, "name": "agy", "cwd": "/work/demo" },
        "status": { "state": "idle", "app": "antigravity" }
    })
}

fn transcript_file_path(agy_home: &Path, conv_id: &str) -> PathBuf {
    agy_home
        .join("brain")
        .join(conv_id)
        .join(".system_generated")
        .join("logs")
        .join("transcript_full.jsonl")
}

const NORMAL_AGY_SCREEN: &str = "────────────────────────────────────────────────\n❯ \n────────────────────────────────────────────────\n  Gemini · Fast  ? for shortcuts\n";

#[tokio::test]
async fn agy_channel_not_started_fixture_live_tail_clear_resume_and_pagination() {
    let root = temp_dir("sigo-agy-lifecycle");
    let state_dir = root.join("state");
    let agy_home = root.join("agy-home");
    let presence_dir = agy_home.join("presence");
    fs::create_dir_all(&state_dir).unwrap();
    fs::create_dir_all(&presence_dir).unwrap();

    // Prepare fixture conversation (`conv-fixture`) using the recorded agy 1.5.32 fixture.
    let fixture_dest = transcript_file_path(&agy_home, "conv-fixture");
    fs::create_dir_all(fixture_dest.parent().unwrap()).unwrap();
    fs::copy(fixture_1_5_32_path(), &fixture_dest).unwrap();

    // Prepare a 205-entry conversation (`conv-resumed`) to verify `/resume` + `LoadOlder` paging.
    let resumed_dest = transcript_file_path(&agy_home, "conv-resumed");
    fs::create_dir_all(resumed_dest.parent().unwrap()).unwrap();
    {
        let mut f = File::create(&resumed_dest).unwrap();
        for i in 1..=205 {
            writeln!(
                f,
                "{{\"step_index\":{i},\"source\":\"MODEL\",\"type\":\"PLANNER_RESPONSE\",\"status\":\"DONE\",\"created_at\":\"2026-12-17T11:00:00Z\",\"content\":\"Resumed reply {i}\"}}"
            )
            .unwrap();
        }
    }

    let mut holder = LockHolder::spawn();
    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-agy-1".to_owned(),
        terminals: Mutex::new(vec![agy_terminal_json("t-agy-1", holder.pid())]),
        sent_texts: Mutex::new(Vec::new()),
        sent_keys: Mutex::new(Vec::new()),
        screen_text: Mutex::new(NORMAL_AGY_SCREEN.to_owned()),
        put_dir: root.clone(),
        put_bytes: Mutex::new(0),
    });
    let core_handle = spawn_mock_core(core_socket.clone(), Arc::clone(&mock_core)).await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    let registry = ChatAdapterRegistry::with_builtin_adapters().with_adapter(Arc::new(
        AgyAdapter::for_test(agy_home.clone(), Some("1.5.32")),
    ));
    let rpc_state = build_rpc_state(state_dir, core_socket, registry);
    let env_id = rpc_state.environment_id();
    let (mut call, dispatch) = open_local_channel(rpc_state).await;

    // 1. No lock held yet -> NotStartedEvent, and composer Send still works on normal input screen.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(ConversationTerminalRef {
                environment_id: env_id.clone(),
                core_id: "core-agy-1".to_owned(),
                address: "t-agy-1".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();

    let not_started = recv_response(&mut call).await.unwrap();
    assert_eq!(not_started.id, 1);
    assert!(matches!(
        not_started.payload,
        Some(channel_response::Payload::NotStarted(_))
    ));

    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 1,
            text: "first prompt".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    let sent = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        sent.payload,
        Some(channel_response::Payload::Sent(s)) if s.seq == 1
    ));
    assert_eq!(
        mock_core.sent_texts.lock().await.as_slice(),
        ["first prompt"]
    );

    // 2. Process acquires `conv-fixture.lock` -> OpenedEvent with recorded 1.5.32 entries and zero ThinkingEntry.
    holder.hold_lock(&presence_dir.join("conv-fixture.lock"));
    let opened = recv_response(&mut call).await.unwrap();
    assert_eq!(opened.id, 1);
    let opened_config_follows = match opened.payload {
        Some(channel_response::Payload::Opened(ev)) => {
            assert_eq!(ev.conversation_id, "conv-fixture");
            assert_eq!(ev.entries.len(), 13);
            assert!(!ev.more);
            assert!(
                ev.entries
                    .iter()
                    .all(|e| !matches!(e.kind, Some(conversation_entry::Kind::Thinking(_))))
            );
            assert!(matches!(
                ev.entries[0].kind.as_ref(),
                Some(conversation_entry::Kind::Message(m))
                    if m.kind == MessageKind::User as i32
                        && m.text == "List files in this directory and check README.md"
            ));
            assert!(matches!(
                ev.entries[2].kind.as_ref(),
                Some(conversation_entry::Kind::ToolCall(tc))
                    if tc.tool == ToolKind::Command as i32 && tc.text == "ls -la"
            ));
            assert!(matches!(
                ev.entries[4].kind.as_ref(),
                Some(conversation_entry::Kind::ToolResult(tr))
                    if tr.status == ToolResultStatus::Done as i32
                        && tr.exit_code == Some(0)
                        && tr.text == "README.md\nsrc"
            ));
            ev.config_follows
        }
        other => panic!("expected Opened for conv-fixture, got {other:?}"),
    };
    if opened_config_follows {
        let cfg = recv_response(&mut call).await.unwrap();
        assert!(matches!(
            cfg.payload,
            Some(channel_response::Payload::Config(_))
        ));
    }

    // 3. Appending to `transcript_full.jsonl` streams live EntriesEvent via OS file watcher.
    {
        let mut f = OpenOptions::new().append(true).open(&fixture_dest).unwrap();
        writeln!(
            f,
            "{{\"step_index\":10,\"source\":\"MODEL\",\"type\":\"PLANNER_RESPONSE\",\"status\":\"DONE\",\"created_at\":\"2026-12-17T10:00:10Z\",\"content\":\"Live appended reply\"}}"
        )
        .unwrap();
        f.flush().unwrap();
    }
    let appended = recv_response(&mut call).await.unwrap();
    match appended.payload {
        Some(channel_response::Payload::Entries(ev)) => {
            assert_eq!(ev.entries.len(), 1);
            assert!(matches!(
                ev.entries[0].kind.as_ref(),
                Some(conversation_entry::Kind::Message(m)) if m.text == "Live appended reply"
            ));
        }
        other => panic!("expected live Entries, got {other:?}"),
    }

    // 4. `/clear` moves the SAME PID to a brand-new lock (`conv-cleared.lock`) whose `brain/<new>/`
    //    does not exist yet -> immediately switches via OpenedEvent with empty entries, then streams
    //    entries once `transcript_full.jsonl` is created.
    holder.hold_lock(&presence_dir.join("conv-cleared.lock"));
    let cleared = recv_response(&mut call).await.unwrap();
    let cleared_config_follows = match cleared.payload {
        Some(channel_response::Payload::Opened(ev)) => {
            assert_eq!(ev.conversation_id, "conv-cleared");
            assert!(ev.entries.is_empty());
            assert!(!ev.more);
            ev.config_follows
        }
        other => panic!("expected Opened for conv-cleared, got {other:?}"),
    };
    if cleared_config_follows {
        let cfg = recv_response(&mut call).await.unwrap();
        assert!(matches!(
            cfg.payload,
            Some(channel_response::Payload::Config(_))
        ));
    }

    let cleared_transcript = transcript_file_path(&agy_home, "conv-cleared");
    fs::create_dir_all(cleared_transcript.parent().unwrap()).unwrap();
    fs::write(
        &cleared_transcript,
        "{\"step_index\":0,\"source\":\"USER_EXPLICIT\",\"type\":\"USER_INPUT\",\"status\":\"DONE\",\"created_at\":\"2026-12-17T10:01:00Z\",\"content\":\"<USER_REQUEST>\\nFresh start\\n</USER_REQUEST>\"}\n",
    )
    .unwrap();
    let cleared_entry = recv_response(&mut call).await.unwrap();
    match cleared_entry.payload {
        Some(channel_response::Payload::Entries(ev)) => {
            assert_eq!(ev.entries.len(), 1);
            assert!(matches!(
                ev.entries[0].kind.as_ref(),
                Some(conversation_entry::Kind::Message(m))
                    if m.kind == MessageKind::User as i32 && m.text == "Fresh start"
            ));
        }
        other => panic!("expected live entry in conv-cleared, got {other:?}"),
    }

    // 5. `/resume` moves the SAME PID to `conv-resumed.lock` -> switches immediately and supports `LoadOlder`.
    holder.hold_lock(&presence_dir.join("conv-resumed.lock"));
    let resumed = recv_response(&mut call).await.unwrap();
    let resumed_config_follows = match resumed.payload {
        Some(channel_response::Payload::Opened(ev)) => {
            assert_eq!(ev.conversation_id, "conv-resumed");
            assert_eq!(ev.entries.len(), 200);
            assert!(ev.more);
            ev.config_follows
        }
        other => panic!("expected Opened for conv-resumed, got {other:?}"),
    };
    if resumed_config_follows {
        let cfg = recv_response(&mut call).await.unwrap();
        assert!(matches!(
            cfg.payload,
            Some(channel_response::Payload::Config(_))
        ));
    }

    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Older(LoadOlder { seq: 2 })),
    })
    .await
    .unwrap();
    let older = recv_response(&mut call).await.unwrap();
    match older.payload {
        Some(channel_response::Payload::Older(ev)) => {
            assert_eq!(ev.seq, 2);
            assert_eq!(ev.entries.len(), 5);
            assert!(!ev.more);
        }
        other => panic!("expected Older for conv-resumed, got {other:?}"),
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

#[tokio::test]
async fn agy_channel_two_concurrent_processes_resolve_distinct_conversations() {
    let root = temp_dir("sigo-agy-two-procs");
    let state_dir = root.join("state");
    let agy_home = root.join("agy-home");
    let presence_dir = agy_home.join("presence");
    fs::create_dir_all(&state_dir).unwrap();
    fs::create_dir_all(&presence_dir).unwrap();

    let alpha_path = transcript_file_path(&agy_home, "conv-alpha");
    let beta_path = transcript_file_path(&agy_home, "conv-beta");
    fs::create_dir_all(alpha_path.parent().unwrap()).unwrap();
    fs::create_dir_all(beta_path.parent().unwrap()).unwrap();
    fs::write(
        &alpha_path,
        "{\"step_index\":0,\"source\":\"MODEL\",\"type\":\"PLANNER_RESPONSE\",\"status\":\"DONE\",\"content\":\"Alpha only\"}\n",
    )
    .unwrap();
    fs::write(
        &beta_path,
        "{\"step_index\":0,\"source\":\"MODEL\",\"type\":\"PLANNER_RESPONSE\",\"status\":\"DONE\",\"content\":\"Beta only\"}\n",
    )
    .unwrap();

    let mut holder_a = LockHolder::spawn();
    let mut holder_b = LockHolder::spawn();
    holder_a.hold_lock(&presence_dir.join("conv-alpha.lock"));
    holder_b.hold_lock(&presence_dir.join("conv-beta.lock"));

    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-agy-2".to_owned(),
        terminals: Mutex::new(vec![
            agy_terminal_json("t-alpha", holder_a.pid()),
            agy_terminal_json("t-beta", holder_b.pid()),
        ]),
        sent_texts: Mutex::new(Vec::new()),
        sent_keys: Mutex::new(Vec::new()),
        screen_text: Mutex::new(NORMAL_AGY_SCREEN.to_owned()),
        put_dir: root.clone(),
        put_bytes: Mutex::new(0),
    });
    let core_handle = spawn_mock_core(core_socket.clone(), Arc::clone(&mock_core)).await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    let registry = ChatAdapterRegistry::with_builtin_adapters().with_adapter(Arc::new(
        AgyAdapter::for_test(agy_home.clone(), Some("1.5.32")),
    ));
    let rpc_state = build_rpc_state(state_dir, core_socket, registry);
    let env_id = rpc_state.environment_id();
    let (mut call, dispatch) = open_local_channel(rpc_state).await;

    for (sub_id, addr) in [(1, "t-alpha"), (2, "t-beta")] {
        call.send_request(&ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::Open(OpenConversation {
                reference: Some(ConversationTerminalRef {
                    environment_id: env_id.clone(),
                    core_id: "core-agy-2".to_owned(),
                    address: addr.to_owned(),
                }),
                resume: None,
            })),
        })
        .await
        .unwrap();
    }

    let mut seen_alpha = false;
    let mut seen_beta = false;
    for _ in 0..2 {
        let resp = recv_response(&mut call).await.unwrap();
        match (resp.id, resp.payload) {
            (1, Some(channel_response::Payload::Opened(ev))) => {
                assert_eq!(ev.conversation_id, "conv-alpha");
                assert!(matches!(
                    ev.entries[0].kind.as_ref(),
                    Some(conversation_entry::Kind::Message(m)) if m.text == "Alpha only"
                ));
                seen_alpha = true;
            }
            (2, Some(channel_response::Payload::Opened(ev))) => {
                assert_eq!(ev.conversation_id, "conv-beta");
                assert!(matches!(
                    ev.entries[0].kind.as_ref(),
                    Some(conversation_entry::Kind::Message(m)) if m.text == "Beta only"
                ));
                seen_beta = true;
            }
            other => panic!("unexpected response: {other:?}"),
        }
    }
    assert!(seen_alpha && seen_beta);

    // Appending to beta delivers only to subscription 2.
    {
        let mut f = OpenOptions::new().append(true).open(&beta_path).unwrap();
        writeln!(
            f,
            "{{\"step_index\":1,\"source\":\"MODEL\",\"type\":\"PLANNER_RESPONSE\",\"status\":\"DONE\",\"content\":\"Beta update\"}}"
        )
        .unwrap();
        f.flush().unwrap();
    }
    let update = recv_response(&mut call).await.unwrap();
    assert_eq!(update.id, 2);
    assert!(matches!(
        update.payload,
        Some(channel_response::Payload::Entries(ev))
            if matches!(
                ev.entries[0].kind.as_ref(),
                Some(conversation_entry::Kind::Message(m)) if m.text == "Beta update"
            )
    ));

    call.close_requests();
    dispatch.abort();
    core_handle.abort();
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn agy_channel_send_screen_guard_attachment_and_esc_stop() {
    let root = temp_dir("sigo-agy-actions");
    let state_dir = root.join("state");
    let agy_home = root.join("agy-home");
    let presence_dir = agy_home.join("presence");
    fs::create_dir_all(&state_dir).unwrap();
    fs::create_dir_all(&presence_dir).unwrap();

    let mut holder = LockHolder::spawn();
    holder.hold_lock(&presence_dir.join("conv-actions.lock"));

    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-agy-3".to_owned(),
        terminals: Mutex::new(vec![agy_terminal_json("t-agy-act", holder.pid())]),
        sent_texts: Mutex::new(Vec::new()),
        sent_keys: Mutex::new(Vec::new()),
        screen_text: Mutex::new(NORMAL_AGY_SCREEN.to_owned()),
        put_dir: root.clone(),
        put_bytes: Mutex::new(0),
    });
    let core_handle = spawn_mock_core(core_socket.clone(), Arc::clone(&mock_core)).await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    let registry = ChatAdapterRegistry::with_builtin_adapters().with_adapter(Arc::new(
        AgyAdapter::for_test(agy_home.clone(), Some("1.5.32")),
    ));
    let rpc_state = build_rpc_state(state_dir, core_socket, registry);
    let env_id = rpc_state.environment_id();
    let (mut call, dispatch) = open_local_channel(rpc_state).await;

    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(ConversationTerminalRef {
                environment_id: env_id.clone(),
                core_id: "core-agy-3".to_owned(),
                address: "t-agy-act".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();
    let opened = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        opened.payload,
        Some(channel_response::Payload::Opened(ev)) if ev.conversation_id == "conv-actions"
    ));

    // 1. Normal input screen -> Send succeeds.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 1,
            text: "hello agy".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    let sent = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        sent.payload,
        Some(channel_response::Payload::Sent(s)) if s.seq == 1
    ));
    assert_eq!(mock_core.sent_texts.lock().await.as_slice(), ["hello agy"]);

    // 2. Non-normal screen (permission prompt) -> Send rejected with Blocked, zero keys/text sent!
    *mock_core.screen_text.lock().await =
        "Requesting permission for:\n   touch probe.txt\n\nRun this command?\n> 1. Yes, run command\n  4. No, cancel\nesc to cancel\n"
            .to_owned();
    let keys_before = mock_core.sent_keys.lock().await.len();
    let texts_before = mock_core.sent_texts.lock().await.len();

    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 2,
            text: "do not blind type".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    // Both `NeedsTerminalEvent` (screen guard transition) and `SendFailed(Blocked)` may arrive.
    let mut saw_blocked = false;
    for _ in 0..4 {
        let frame = recv_response(&mut call).await.unwrap();
        match frame.payload {
            Some(channel_response::Payload::SendFailed(ev))
                if ev.seq == 2 && ev.reason == SendFailureReason::Blocked as i32 =>
            {
                saw_blocked = true;
                break;
            }
            Some(channel_response::Payload::NeedsTerminal(_)) => continue,
            other => panic!("expected SendFailed(Blocked) or NeedsTerminal, got {other:?}"),
        }
    }
    assert!(saw_blocked);
    assert_eq!(mock_core.sent_keys.lock().await.len(), keys_before);
    assert_eq!(mock_core.sent_texts.lock().await.len(), texts_before);

    // 3. Image attachment delivered as a file path via `put_terminal_file`.
    // Valid 1x1 transparent PNG with intact IHDR/IDAT/IEND CRCs.
    let png_bytes: Vec<u8> = vec![
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
        0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0x64,
        0x60, 0xf8, 0x5f, 0x0f, 0x00, 0x02, 0x87, 0x01, 0x80, 0xeb, 0x47, 0xba, 0x92, 0x00, 0x00,
        0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Image(ImageSlice {
            seq: 3,
            media_type: "image/png".to_owned(),
            total: png_bytes.len() as u32,
            offset: 0,
            data: png_bytes,
            last: true,
        })),
    })
    .await
    .unwrap();
    let mut saw_saved = false;
    for _ in 0..4 {
        let frame = recv_response(&mut call).await.unwrap();
        match frame.payload {
            Some(channel_response::Payload::ImageSaved(ev)) => {
                assert_eq!(ev.seq, 3);
                assert!(ev.path.contains("sigo-chat.png"));
                saw_saved = true;
                break;
            }
            Some(channel_response::Payload::NeedsTerminal(_)) => continue,
            other => panic!("expected ImageSaved or NeedsTerminal, got {other:?}"),
        }
    }
    assert!(saw_saved);

    // 4. Stop sends agy's own stop key (`esc`).
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Stop(StopTurn { seq: 4 })),
    })
    .await
    .unwrap();
    let stopped = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        stopped.payload,
        Some(channel_response::Payload::Stopped(ev)) if ev.seq == 4
    ));
    assert_eq!(
        mock_core.sent_keys.lock().await.last().cloned(),
        Some(vec!["esc".to_owned()])
    );

    call.close_requests();
    dispatch.abort();
    core_handle.abort();
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn agy_channel_accepts_1_6_0_fixture_and_ignores_thinking() {
    let root = temp_dir("sigo-agy-160");
    let state_dir = root.join("state");
    let agy_home = root.join("agy-home");
    let presence_dir = agy_home.join("presence");
    let conv_id = "conv-agy-160";
    let transcript = agy_home
        .join("brain")
        .join(conv_id)
        .join(".system_generated")
        .join("logs")
        .join("transcript_full.jsonl");
    fs::create_dir_all(&state_dir).unwrap();
    fs::create_dir_all(&presence_dir).unwrap();
    fs::create_dir_all(transcript.parent().unwrap()).unwrap();
    let fixture_root =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/conversations/agy/1.6.0");
    fs::copy(fixture_root.join("transcript_full.jsonl"), &transcript).unwrap();
    let normal_screen = fs::read_to_string(fixture_root.join("screens/normal.txt")).unwrap();

    let mut holder = LockHolder::spawn();
    holder.hold_lock(&presence_dir.join(format!("{conv_id}.lock")));

    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-agy-160".to_owned(),
        terminals: Mutex::new(vec![agy_terminal_json("t-agy-160", holder.pid())]),
        sent_texts: Mutex::new(Vec::new()),
        sent_keys: Mutex::new(Vec::new()),
        screen_text: Mutex::new(normal_screen),
        put_dir: root.clone(),
        put_bytes: Mutex::new(0),
    });
    let core_handle = spawn_mock_core(core_socket.clone(), Arc::clone(&mock_core)).await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    let registry = ChatAdapterRegistry::with_builtin_adapters().with_adapter(Arc::new(
        AgyAdapter::for_test(agy_home.clone(), Some("1.6.0")),
    ));
    let rpc_state = build_rpc_state(state_dir, core_socket, registry);
    let env_id = rpc_state.environment_id();
    let (mut call, dispatch) = open_local_channel(rpc_state).await;

    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(ConversationTerminalRef {
                environment_id: env_id,
                core_id: "core-agy-160".to_owned(),
                address: "t-agy-160".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();

    let opened = match recv_response(&mut call).await.unwrap().payload {
        Some(channel_response::Payload::Opened(ev)) => ev,
        other => panic!("expected Opened for agy 1.6.0, got {other:?}"),
    };
    assert_eq!(opened.conversation_id, conv_id);
    assert!(
        !opened
            .entries
            .iter()
            .any(|e| matches!(e.kind, Some(conversation_entry::Kind::Thinking(_)))),
        "agy 1.6.0 must not emit ThinkingEntry"
    );
    assert!(
        opened.entries.iter().any(|e| matches!(
            &e.kind,
            Some(conversation_entry::Kind::Message(m))
                if m.text.contains("The folder contains `README.md`.")
        )),
        "expected final assistant reply from agy 1.6.0 fixture"
    );

    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 1,
            text: "follow up".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    let sent = loop {
        let resp = recv_response(&mut call).await.unwrap();
        match resp.payload {
            Some(channel_response::Payload::Config(_)) => continue,
            other => break other,
        }
    };
    assert!(
        matches!(sent, Some(channel_response::Payload::Sent(ev)) if ev.seq == 1),
        "expected Sent(seq=1) for agy 1.6.0, got {sent:?}"
    );
    assert_eq!(
        mock_core.sent_texts.lock().await.as_slice(),
        &["follow up".to_owned()]
    );

    call.close_requests();
    dispatch.abort();
    core_handle.abort();
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn agy_channel_rejects_out_of_range_and_missing_versions() {
    for bad_version in [Some("1.5.31"), Some("1.7.0"), None] {
        let root = temp_dir("sigo-agy-bad-ver");
        let state_dir = root.join("state");
        let agy_home = root.join("agy-home");
        let presence_dir = agy_home.join("presence");
        fs::create_dir_all(&state_dir).unwrap();
        fs::create_dir_all(&presence_dir).unwrap();

        let mut holder = LockHolder::spawn();
        holder.hold_lock(&presence_dir.join("conv-ver.lock"));

        let core_socket = root.join("mock-core.sock");
        let mock_core = Arc::new(MockCoreState {
            core_id: "core-agy-ver".to_owned(),
            terminals: Mutex::new(vec![agy_terminal_json("t-agy-ver", holder.pid())]),
            sent_texts: Mutex::new(Vec::new()),
            sent_keys: Mutex::new(Vec::new()),
            screen_text: Mutex::new(NORMAL_AGY_SCREEN.to_owned()),
            put_dir: root.clone(),
            put_bytes: Mutex::new(0),
        });
        let core_handle = spawn_mock_core(core_socket.clone(), Arc::clone(&mock_core)).await;
        tokio::time::sleep(Duration::from_millis(50)).await;

        let registry = ChatAdapterRegistry::with_builtin_adapters().with_adapter(Arc::new(
            AgyAdapter::for_test(agy_home.clone(), bad_version),
        ));
        let rpc_state = build_rpc_state(state_dir, core_socket, registry);
        let env_id = rpc_state.environment_id();
        let (mut call, dispatch) = open_local_channel(rpc_state).await;

        call.send_request(&ChannelRequest {
            id: 1,
            payload: Some(channel_request::Payload::Open(OpenConversation {
                reference: Some(ConversationTerminalRef {
                    environment_id: env_id,
                    core_id: "core-agy-ver".to_owned(),
                    address: "t-agy-ver".to_owned(),
                }),
                resume: None,
            })),
        })
        .await
        .unwrap();

        let resp = recv_response(&mut call).await.unwrap();
        assert!(
            matches!(
                resp.payload,
                Some(channel_response::Payload::Unavailable(ev))
                    if ev.reason == UnavailableReason::UnsupportedAgentVersion as i32
            ),
            "expected UnsupportedAgentVersion for {bad_version:?}, got {:?}",
            resp.payload
        );

        call.close_requests();
        dispatch.abort();
        core_handle.abort();
        let _ = fs::remove_dir_all(&root);
    }
}
