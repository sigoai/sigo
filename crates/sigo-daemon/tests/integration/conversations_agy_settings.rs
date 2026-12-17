//! Channel RPC integration tests for Antigravity (`agy`) Agent settings (Decision 0114, SIGO-1038).
//!
//! Exercises the real `ConversationsService/Channel` seam with a mock `herdr-core`, real OS child
//! processes holding `presence/<conversation>.lock` and `log/cli-*.log` file descriptors, and
//! recorded/sanitized agy 1.5.32 settings & log fixtures.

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
    ChannelRequest, ChannelResponse, CloseConversation, ConfigFailureReason, ConfigOption,
    ConversationTerminalRef, NeedsTerminalReason, OpenConversation, SetConfig, channel_request,
    channel_response,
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

fn fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/conversations/agy/1.5.32")
}

fn screen_fixture(name: &str) -> String {
    fs::read_to_string(fixture_dir().join("screens").join(name)).unwrap()
}

/// Real child process that dynamically holds a presence lock on fd 3 and an optional per-process
/// `log/cli-*.log` file on fd 4, matching `agy`'s live open file descriptors.
struct AgyProcHolder {
    child: Child,
    stdin: ChildStdin,
    stdout: StdBufReader<ChildStdout>,
}

impl AgyProcHolder {
    fn spawn() -> Self {
        let mut child = Command::new("/bin/sh")
            .arg("-c")
            .arg(
                "while IFS= read -r line; do \
                   op=${line%%:*}; target=${line#*:}; \
                   if [ \"$op\" = \"lock\" ]; then \
                     exec 3<&- 2>/dev/null || true; \
                     if [ -n \"$target\" ]; then exec 3<\"$target\"; fi; \
                   elif [ \"$op\" = \"log\" ]; then \
                     exec 4<&- 2>/dev/null || true; \
                     if [ -n \"$target\" ]; then exec 4<\"$target\"; fi; \
                   fi; \
                   printf 'READY\\n'; \
                 done",
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn agy process holder");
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
        writeln!(self.stdin, "lock:{}", lock_path.display()).unwrap();
        self.stdin.flush().unwrap();
        let mut ack = String::new();
        self.stdout.read_line(&mut ack).unwrap();
        assert_eq!(ack.trim(), "READY");
    }

    fn hold_log(&mut self, log_path: &Path) {
        if !log_path.exists() {
            File::create(log_path).unwrap();
        }
        writeln!(self.stdin, "log:{}", log_path.display()).unwrap();
        self.stdin.flush().unwrap();
        let mut ack = String::new();
        self.stdout.read_line(&mut ack).unwrap();
        assert_eq!(ack.trim(), "READY");
    }
}

impl Drop for AgyProcHolder {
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
            "env-agy-settings-test".to_owned(),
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
        "env-agy-settings-test".to_owned(),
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
                RuntimeSupervisorConfig::from_env(state_dir, "env-agy-settings-test".to_owned()),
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

fn option_by_id<'a>(options: &'a [ConfigOption], id: &str) -> Option<&'a ConfigOption> {
    options.iter().find(|opt| opt.id == id)
}

#[tokio::test]
async fn agy_settings_not_started_and_open_emit_initial_config_from_fixtures() {
    let root = temp_dir("sigo-agy-settings-init");
    let state_dir = root.join("state");
    let agy_home = root.join("agy-home");
    let presence_dir = agy_home.join("presence");
    let log_dir = agy_home.join("log");
    fs::create_dir_all(&state_dir).unwrap();
    fs::create_dir_all(&presence_dir).unwrap();
    fs::create_dir_all(&log_dir).unwrap();

    fs::copy(
        fixture_dir().join("settings.json"),
        agy_home.join("settings.json"),
    )
    .unwrap();
    let proc_log = log_dir.join("cli-20261218_023842.log");
    fs::copy(fixture_dir().join("cli.log"), &proc_log).unwrap();

    let conv_transcript = transcript_file_path(&agy_home, "conv-settings-init");
    fs::create_dir_all(conv_transcript.parent().unwrap()).unwrap();
    fs::write(
        &conv_transcript,
        "{\"step_index\":0,\"source\":\"MODEL\",\"type\":\"PLANNER_RESPONSE\",\"status\":\"DONE\",\"created_at\":\"2026-12-17T10:00:02Z\",\"model\":\"claude-sonnet-5-5-medium\",\"content\":\"Hello\"}\n",
    )
    .unwrap();

    let mut holder = AgyProcHolder::spawn();
    holder.hold_log(&proc_log);

    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-agy-cfg-1".to_owned(),
        terminals: Mutex::new(vec![agy_terminal_json("t-agy-cfg", holder.pid())]),
        sent_texts: Mutex::new(Vec::new()),
        sent_keys: Mutex::new(Vec::new()),
        screen_text: Mutex::new(screen_fixture("normal.txt")),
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
                environment_id: env_id,
                core_id: "core-agy-cfg-1".to_owned(),
                address: "t-agy-cfg".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();

    // 1. NotStarted emits model & effort read from settings.json + per-process cli.log.
    let not_started = recv_response(&mut call).await.unwrap();
    match not_started.payload {
        Some(channel_response::Payload::NotStarted(ev)) => {
            let model = option_by_id(&ev.config, "model").expect("model option on NotStarted");
            assert_eq!(model.name, "Model");
            assert_eq!(model.category.as_deref(), Some("model"));
            assert_eq!(model.value, "gemini-4-neon-high");
            assert!(model.more.as_ref().is_some_and(|m| m.command == "model"));
            assert!(
                model
                    .choices
                    .iter()
                    .any(|c| c.value == "gemini-4-neon-high" && c.name == "Gemini 4 Neon (High)")
            );

            let effort = option_by_id(&ev.config, "effort").expect("effort option on NotStarted");
            assert_eq!(effort.name, "Effort");
            assert_eq!(effort.category.as_deref(), Some("thought_level"));
            assert_eq!(effort.value, "high");
        }
        other => panic!("expected NotStarted with initial config, got {other:?}"),
    }

    // 2. Acquiring lock opens the conversation with `config_follows = true` + immediate `ConfigEvent`
    //    reflecting the transcript's active model (`claude-sonnet-5-5-medium`) & effort (`medium`).
    holder.hold_lock(&presence_dir.join("conv-settings-init.lock"));
    let opened = recv_response(&mut call).await.unwrap();
    match opened.payload {
        Some(channel_response::Payload::Opened(ev)) => {
            assert_eq!(ev.conversation_id, "conv-settings-init");
            assert!(ev.config_follows, "OpenedEvent must set config_follows");
        }
        other => panic!("expected Opened, got {other:?}"),
    }
    let config_ev = recv_response(&mut call).await.unwrap();
    match config_ev.payload {
        Some(channel_response::Payload::Config(ev)) => {
            let model = option_by_id(&ev.options, "model").expect("model option after Open");
            assert_eq!(model.value, "claude-sonnet-5-5-medium");
            let effort = option_by_id(&ev.options, "effort").expect("effort option after Open");
            assert_eq!(effort.value, "medium");
        }
        other => panic!("expected Config immediately after Opened, got {other:?}"),
    }

    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Close(CloseConversation {})),
    })
    .await
    .unwrap();
    call.close_requests();
    dispatch.abort();
    core_handle.abort();
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn agy_settings_live_updates_from_transcript_log_and_settings_json() {
    let root = temp_dir("sigo-agy-settings-live");
    let state_dir = root.join("state");
    let agy_home = root.join("agy-home");
    let presence_dir = agy_home.join("presence");
    let log_dir = agy_home.join("log");
    fs::create_dir_all(&state_dir).unwrap();
    fs::create_dir_all(&presence_dir).unwrap();
    fs::create_dir_all(&log_dir).unwrap();

    let settings_path = agy_home.join("settings.json");
    fs::copy(fixture_dir().join("settings.json"), &settings_path).unwrap();
    let proc_log = log_dir.join("cli-20261218_023842.log");
    fs::copy(fixture_dir().join("cli.log"), &proc_log).unwrap();

    let conv_transcript = transcript_file_path(&agy_home, "conv-live");
    fs::create_dir_all(conv_transcript.parent().unwrap()).unwrap();
    fs::write(
        &conv_transcript,
        "{\"step_index\":0,\"source\":\"USER_EXPLICIT\",\"type\":\"USER_INPUT\",\"status\":\"DONE\",\"created_at\":\"2026-12-17T10:00:00Z\",\"content\":\"<USER_REQUEST>\\nhi\\n</USER_REQUEST>\"}\n",
    )
    .unwrap();

    let mut holder = AgyProcHolder::spawn();
    holder.hold_log(&proc_log);
    holder.hold_lock(&presence_dir.join("conv-live.lock"));

    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-agy-cfg-2".to_owned(),
        terminals: Mutex::new(vec![agy_terminal_json("t-agy-live", holder.pid())]),
        sent_texts: Mutex::new(Vec::new()),
        sent_keys: Mutex::new(Vec::new()),
        screen_text: Mutex::new(screen_fixture("normal.txt")),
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
                environment_id: env_id,
                core_id: "core-agy-cfg-2".to_owned(),
                address: "t-agy-live".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();

    let opened = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        opened.payload,
        Some(channel_response::Payload::Opened(ev)) if ev.config_follows
    ));
    let initial_cfg = recv_response(&mut call).await.unwrap();
    match initial_cfg.payload {
        Some(channel_response::Payload::Config(ev)) => {
            assert_eq!(
                option_by_id(&ev.options, "model").map(|o| o.value.as_str()),
                Some("gemini-4-neon-high")
            );
            assert_eq!(
                option_by_id(&ev.options, "effort").map(|o| o.value.as_str()),
                Some("high")
            );
        }
        other => panic!("expected initial Config, got {other:?}"),
    }

    // 1. Transcript appends a PLANNER_RESPONSE using a different model -> live ConfigEvent.
    {
        let mut f = OpenOptions::new()
            .append(true)
            .open(&conv_transcript)
            .unwrap();
        writeln!(
            f,
            "{{\"step_index\":1,\"source\":\"MODEL\",\"type\":\"PLANNER_RESPONSE\",\"status\":\"DONE\",\"created_at\":\"2026-12-17T10:00:05Z\",\"model\":\"claude-sonnet-5-5-high\",\"content\":\"Switched\"}}"
        )
        .unwrap();
        f.flush().unwrap();
    }
    let mut saw_transcript_cfg = false;
    for _ in 0..4 {
        let ev = recv_response(&mut call).await.unwrap();
        match ev.payload {
            Some(channel_response::Payload::Entries(_)) => continue,
            Some(channel_response::Payload::Config(cfg)) => {
                assert_eq!(
                    option_by_id(&cfg.options, "model").map(|o| o.value.as_str()),
                    Some("claude-sonnet-5-5-high")
                );
                assert_eq!(
                    option_by_id(&cfg.options, "effort").map(|o| o.value.as_str()),
                    Some("high")
                );
                saw_transcript_cfg = true;
                break;
            }
            other => panic!("unexpected frame after transcript update: {other:?}"),
        }
    }
    assert!(saw_transcript_cfg);

    // 2. Per-process cli-*.log appends a model override line -> live ConfigEvent immediately.
    {
        let mut f = OpenOptions::new().append(true).open(&proc_log).unwrap();
        writeln!(
            f,
            "I1218 02:40:00.123456       1 model_config_manager.go:410] Propagating selected model override to backend: label=\"Gemini 4 Neon (Medium)\""
        )
        .unwrap();
        f.flush().unwrap();
    }
    let log_cfg = recv_response(&mut call).await.unwrap();
    match log_cfg.payload {
        Some(channel_response::Payload::Config(cfg)) => {
            assert_eq!(
                option_by_id(&cfg.options, "model").map(|o| o.value.as_str()),
                Some("gemini-4-neon-medium")
            );
            assert_eq!(
                option_by_id(&cfg.options, "effort").map(|o| o.value.as_str()),
                Some("medium")
            );
        }
        other => panic!("expected Config after cli.log update, got {other:?}"),
    }

    // 3. settings.json changes to an Orchestrator model (no effort tiers) -> live ConfigEvent omits effort.
    fs::write(
        &settings_path,
        "{\n  \"agentMode\": \"accept-edits\",\n  \"model\": \"Orchestrator (Neon)\"\n}\n",
    )
    .unwrap();
    let settings_cfg = recv_response(&mut call).await.unwrap();
    match settings_cfg.payload {
        Some(channel_response::Payload::Config(cfg)) => {
            assert_eq!(
                option_by_id(&cfg.options, "model").map(|o| o.value.as_str()),
                Some("gemini-pro-orchestrator-neon")
            );
            assert!(
                option_by_id(&cfg.options, "effort").is_none(),
                "effort should be omitted for models without effort variants"
            );
        }
        other => panic!("expected Config after settings.json update, got {other:?}"),
    }

    // 4. `/clear` switches to a fresh conversation lock -> Reopened sets config_follows and keeps active model.
    holder.hold_lock(&presence_dir.join("conv-live-cleared.lock"));
    let reopened = recv_response(&mut call).await.unwrap();
    match reopened.payload {
        Some(channel_response::Payload::Opened(ev)) => {
            assert_eq!(ev.conversation_id, "conv-live-cleared");
            assert!(ev.config_follows);
        }
        other => panic!("expected Opened on /clear, got {other:?}"),
    }
    let reopened_cfg = recv_response(&mut call).await.unwrap();
    match reopened_cfg.payload {
        Some(channel_response::Payload::Config(cfg)) => {
            assert_eq!(
                option_by_id(&cfg.options, "model").map(|o| o.value.as_str()),
                Some("gemini-pro-orchestrator-neon")
            );
        }
        other => panic!("expected Config after /clear Opened, got {other:?}"),
    }

    call.close_requests();
    dispatch.abort();
    core_handle.abort();
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn agy_settings_set_config_sends_slash_commands_and_leaves_settings_json_untouched() {
    let root = temp_dir("sigo-agy-settings-set");
    let state_dir = root.join("state");
    let agy_home = root.join("agy-home");
    let presence_dir = agy_home.join("presence");
    fs::create_dir_all(&state_dir).unwrap();
    fs::create_dir_all(&presence_dir).unwrap();

    let settings_path = agy_home.join("settings.json");
    fs::copy(fixture_dir().join("settings.json"), &settings_path).unwrap();
    let original_bytes = fs::read(&settings_path).unwrap();
    let original_mtime = fs::metadata(&settings_path).unwrap().modified().unwrap();

    let mut holder = AgyProcHolder::spawn();

    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-agy-cfg-3".to_owned(),
        terminals: Mutex::new(vec![agy_terminal_json("t-agy-set", holder.pid())]),
        sent_texts: Mutex::new(Vec::new()),
        sent_keys: Mutex::new(Vec::new()),
        screen_text: Mutex::new(screen_fixture("normal.txt")),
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
                environment_id: env_id,
                core_id: "core-agy-cfg-3".to_owned(),
                address: "t-agy-set".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();
    let _not_started = recv_response(&mut call).await.unwrap();

    // 1. SetConfig in NotStarted while screen is Ready -> sends `/model <slug>`.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::SetConfig(SetConfig {
            seq: 1,
            config_id: "model".to_owned(),
            value: "claude-sonnet-5-5-medium".to_owned(),
        })),
    })
    .await
    .unwrap();
    let res1 = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        res1.payload,
        Some(channel_response::Payload::ConfigSet(ev)) if ev.seq == 1
    ));
    assert_eq!(
        mock_core.sent_texts.lock().await.as_slice(),
        ["/model claude-sonnet-5-5-medium"]
    );

    // 2. Acquire lock (`Open`) and SetConfig effort -> sends `/effort <level>`.
    holder.hold_lock(&presence_dir.join("conv-set.lock"));
    let opened = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        opened.payload,
        Some(channel_response::Payload::Opened(ev)) if ev.config_follows
    ));
    let _cfg = recv_response(&mut call).await.unwrap();

    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::SetConfig(SetConfig {
            seq: 2,
            config_id: "effort".to_owned(),
            value: "low".to_owned(),
        })),
    })
    .await
    .unwrap();
    let res2 = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        res2.payload,
        Some(channel_response::Payload::ConfigSet(ev)) if ev.seq == 2
    ));
    assert_eq!(
        mock_core.sent_texts.lock().await.as_slice(),
        ["/model claude-sonnet-5-5-medium", "/effort low"]
    );

    // 3. Invalid config_id or unsafe value -> ConfigFailed(Failed) with zero input sent.
    let texts_before = mock_core.sent_texts.lock().await.len();
    for (seq, config_id, value) in [
        (3, "mode", "plan"),
        (4, "model", "bad model\nrm -rf /"),
        (5, "effort", "ultra"),
    ] {
        call.send_request(&ChannelRequest {
            id: 1,
            payload: Some(channel_request::Payload::SetConfig(SetConfig {
                seq,
                config_id: config_id.to_owned(),
                value: value.to_owned(),
            })),
        })
        .await
        .unwrap();
        let failed = recv_response(&mut call).await.unwrap();
        assert!(
            matches!(
                failed.payload,
                Some(channel_response::Payload::ConfigFailed(ev))
                    if ev.seq == seq && ev.reason == ConfigFailureReason::Failed as i32
            ),
            "expected ConfigFailed(Failed) for ({config_id}, {value}), got {:?}",
            failed.payload
        );
    }
    assert_eq!(mock_core.sent_texts.lock().await.len(), texts_before);
    assert!(mock_core.sent_keys.lock().await.is_empty());

    // 4. Sigo NEVER modifies agy's settings.json.
    assert_eq!(fs::read(&settings_path).unwrap(), original_bytes);
    assert_eq!(
        fs::metadata(&settings_path).unwrap().modified().unwrap(),
        original_mtime
    );

    call.close_requests();
    dispatch.abort();
    core_handle.abort();
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn agy_settings_set_config_blocked_when_screen_not_ready() {
    for (screen_file, expected_reason) in [
        ("trust_dialog.txt", NeedsTerminalReason::TrustDialog),
        ("picker.txt", NeedsTerminalReason::Picker),
    ] {
        let root = temp_dir("sigo-agy-settings-guard");
        let state_dir = root.join("state");
        let agy_home = root.join("agy-home");
        let presence_dir = agy_home.join("presence");
        fs::create_dir_all(&state_dir).unwrap();
        fs::create_dir_all(&presence_dir).unwrap();
        fs::copy(
            fixture_dir().join("settings.json"),
            agy_home.join("settings.json"),
        )
        .unwrap();

        let mut holder = AgyProcHolder::spawn();
        holder.hold_lock(&presence_dir.join("conv-guard.lock"));

        let core_socket = root.join("mock-core.sock");
        let mock_core = Arc::new(MockCoreState {
            core_id: "core-agy-cfg-4".to_owned(),
            terminals: Mutex::new(vec![agy_terminal_json("t-agy-guard", holder.pid())]),
            sent_texts: Mutex::new(Vec::new()),
            sent_keys: Mutex::new(Vec::new()),
            screen_text: Mutex::new(screen_fixture(screen_file)),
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
                    environment_id: env_id,
                    core_id: "core-agy-cfg-4".to_owned(),
                    address: "t-agy-guard".to_owned(),
                }),
                resume: None,
            })),
        })
        .await
        .unwrap();

        let opened = recv_response(&mut call).await.unwrap();
        assert!(matches!(
            opened.payload,
            Some(channel_response::Payload::Opened(_))
        ));
        let _cfg = recv_response(&mut call).await.unwrap();

        call.send_request(&ChannelRequest {
            id: 1,
            payload: Some(channel_request::Payload::SetConfig(SetConfig {
                seq: 10,
                config_id: "model".to_owned(),
                value: "claude-sonnet-5-5-high".to_owned(),
            })),
        })
        .await
        .unwrap();

        let mut saw_needs_terminal = false;
        let mut saw_config_failed = false;
        for _ in 0..4 {
            let ev = recv_response(&mut call).await.unwrap();
            match ev.payload {
                Some(channel_response::Payload::NeedsTerminal(nt))
                    if nt.active && nt.reason == Some(expected_reason as i32) =>
                {
                    saw_needs_terminal = true;
                }
                Some(channel_response::Payload::ConfigFailed(cf))
                    if cf.seq == 10 && cf.reason == ConfigFailureReason::Unavailable as i32 =>
                {
                    saw_config_failed = true;
                }
                other => panic!("unexpected frame on blocked SetConfig ({screen_file}): {other:?}"),
            }
            if saw_needs_terminal && saw_config_failed {
                break;
            }
        }
        assert!(
            saw_needs_terminal && saw_config_failed,
            "expected both NeedsTerminal({expected_reason:?}) and ConfigFailed(Unavailable) for {screen_file}"
        );
        assert!(
            mock_core.sent_texts.lock().await.is_empty(),
            "zero text may be sent when screen is not ready"
        );
        assert!(
            mock_core.sent_keys.lock().await.is_empty(),
            "zero keys may be sent when screen is not ready"
        );

        call.close_requests();
        dispatch.abort();
        core_handle.abort();
        let _ = fs::remove_dir_all(&root);
    }
}

#[tokio::test]
async fn agy_settings_missing_or_malformed_files_emit_empty_config_without_error() {
    for (case, raw_settings) in [
        ("missing", None),
        ("malformed", Some("{not valid json")),
        ("empty_object", Some("{}")),
    ] {
        let root = temp_dir(&format!("sigo-agy-settings-{case}"));
        let state_dir = root.join("state");
        let agy_home = root.join("agy-home");
        let presence_dir = agy_home.join("presence");
        fs::create_dir_all(&state_dir).unwrap();
        fs::create_dir_all(&presence_dir).unwrap();

        if let Some(content) = raw_settings {
            fs::write(agy_home.join("settings.json"), content).unwrap();
        }

        let mut holder = AgyProcHolder::spawn();
        let core_socket = root.join("mock-core.sock");
        let mock_core = Arc::new(MockCoreState {
            core_id: "core-agy-cfg-5".to_owned(),
            terminals: Mutex::new(vec![agy_terminal_json("t-agy-empty", holder.pid())]),
            sent_texts: Mutex::new(Vec::new()),
            sent_keys: Mutex::new(Vec::new()),
            screen_text: Mutex::new(screen_fixture("normal.txt")),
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
                    environment_id: env_id,
                    core_id: "core-agy-cfg-5".to_owned(),
                    address: "t-agy-empty".to_owned(),
                }),
                resume: None,
            })),
        })
        .await
        .unwrap();

        let not_started = recv_response(&mut call).await.unwrap();
        match not_started.payload {
            Some(channel_response::Payload::NotStarted(ev)) => {
                assert!(
                    ev.config.is_empty(),
                    "expected empty config on NotStarted for {case}, got {:?}",
                    ev.config
                );
            }
            other => panic!("expected NotStarted for {case}, got {other:?}"),
        }

        // Open conversation with no model field in transcript -> config_follows = false, no error.
        let transcript = transcript_file_path(&agy_home, "conv-empty");
        fs::create_dir_all(transcript.parent().unwrap()).unwrap();
        fs::write(
            &transcript,
            "{\"step_index\":0,\"source\":\"MODEL\",\"type\":\"PLANNER_RESPONSE\",\"status\":\"DONE\",\"content\":\"No model\"}\n",
        )
        .unwrap();
        holder.hold_lock(&presence_dir.join("conv-empty.lock"));

        let opened = recv_response(&mut call).await.unwrap();
        match opened.payload {
            Some(channel_response::Payload::Opened(ev)) => {
                assert_eq!(ev.conversation_id, "conv-empty");
                assert!(
                    !ev.config_follows,
                    "expected config_follows = false when no settings are readable ({case})"
                );
            }
            other => panic!("expected Opened for {case}, got {other:?}"),
        }

        call.close_requests();
        dispatch.abort();
        core_handle.abort();
        let _ = fs::remove_dir_all(&root);
    }
}

#[tokio::test]
async fn agy_settings_set_config_refuses_when_terminal_has_active_draft() {
    let root = temp_dir("sigo-agy-settings-draft");
    let state_dir = root.join("state");
    let agy_home = root.join("agy-home");
    let presence_dir = agy_home.join("presence");
    fs::create_dir_all(&state_dir).unwrap();
    fs::create_dir_all(&presence_dir).unwrap();
    fs::copy(
        fixture_dir().join("settings.json"),
        agy_home.join("settings.json"),
    )
    .unwrap();

    let mut holder = AgyProcHolder::spawn();
    holder.hold_lock(&presence_dir.join("conv-draft.lock"));

    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-agy-cfg-draft".to_owned(),
        terminals: Mutex::new(vec![agy_terminal_json("t-agy-draft", holder.pid())]),
        sent_texts: Mutex::new(Vec::new()),
        sent_keys: Mutex::new(Vec::new()),
        screen_text: Mutex::new(screen_fixture("draft.txt")),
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
                environment_id: env_id,
                core_id: "core-agy-cfg-draft".to_owned(),
                address: "t-agy-draft".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();

    let opened = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        opened.payload,
        Some(channel_response::Payload::Opened(_))
    ));
    let _cfg = recv_response(&mut call).await.unwrap();

    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::SetConfig(SetConfig {
            seq: 20,
            config_id: "model".to_owned(),
            value: "claude-sonnet-5-5-high".to_owned(),
        })),
    })
    .await
    .unwrap();

    let failed = recv_response(&mut call).await.unwrap();
    assert!(
        matches!(
            failed.payload,
            Some(channel_response::Payload::ConfigFailed(cf))
                if cf.seq == 20 && cf.reason == ConfigFailureReason::Unavailable as i32
        ),
        "expected ConfigFailed(Unavailable) when terminal has active draft, got {:?}",
        failed.payload
    );
    assert!(
        mock_core.sent_texts.lock().await.is_empty(),
        "SetConfig must not send slash commands on top of an active user draft"
    );
    assert!(
        mock_core.sent_keys.lock().await.is_empty(),
        "SetConfig must not send any keys when terminal has an active draft"
    );

    call.close_requests();
    dispatch.abort();
    core_handle.abort();
    let _ = fs::remove_dir_all(&root);
}
