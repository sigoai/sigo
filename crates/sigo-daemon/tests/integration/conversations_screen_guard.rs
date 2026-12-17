//! Channel RPC integration tests for ADR-0086 "Never type blind" & "Needs the terminal"
//! (SIGO-1035) across Claude Code, Codex, and Antigravity (`agy`).
//!
//! Exercises the real `ConversationsService/Channel` seam with a mock `herdr-core` returning
//! recorded screen fixtures for all three agents, asserting:
//! - Zero keys and zero text reach `herdr-core` on `SendMessage` and `AnswerQuestion` whenever
//!   the screen is in a blocking dialog (update prompt, trust dialog, picker, sign-in, unknown).
//! - `NeedsTerminalEvent { active: true, reason }` is pushed on entering a blocking state and
//!   `NeedsTerminalEvent { active: false }` is pushed automatically when the screen returns to
//!   normal input (for both `Open` and `NotStarted` subscriptions).

use std::fs::{self, File};
use std::io::{BufRead, BufReader as StdBufReader, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::Arc;
use std::time::Duration;

use prost::Message as _;
use serde_json::{Value, json};
use sigo_channel::rpc::{RpcCallOptions, RpcClient, RpcServer};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_daemon::access::{AccessManager, SessionCaller};
use sigo_daemon::agents::inbox_service::register_inbox_handlers_for_caller;
use sigo_daemon::agents::projection::AgentProjectionManager;
use sigo_daemon::conversations::adapter::ChatAdapterRegistry;
use sigo_daemon::conversations::agy::AgyAdapter;
use sigo_daemon::conversations::claude::ClaudeAdapter;
use sigo_daemon::conversations::codex::CodexAdapter;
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
use sigo_protocol::conversations::v1::{
    AnswerFailureReason, AnswerQuestion, ChannelRequest, ChannelResponse, CloseConversation,
    ConversationTerminalRef, NeedsTerminalEvent, NeedsTerminalReason, OpenConversation,
    SendFailureReason, SendMessage, channel_request, channel_response,
};
use sigo_protocol::environment::v1::CoreSourceKind;
use sigo_protocol::terminals::v1::{
    AgentRequest, AgentTerminalRef, InboxQuickReplyInput, InboxQuickReplyInputKind,
    InboxRequestStatus, ReplyInboxRequest, ReplyInboxResponse,
};
use sigo_protocol::{METHOD_CONVERSATIONS_CHANNEL, METHOD_INBOX_REPLY};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::Mutex;
use uuid::Uuid;

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!("{prefix}-{}", Uuid::new_v4()));
    ensure_private_socket_dir(&dir).unwrap();
    dir
}

fn screen_fixture(agent_ver: &str, name: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/conversations")
        .join(agent_ver)
        .join("screens")
        .join(name);
    fs::read_to_string(&path).unwrap_or_else(|e| panic!("read fixture {}: {e}", path.display()))
}

struct FileHolder {
    child: Child,
    stdin: ChildStdin,
    stdout: StdBufReader<ChildStdout>,
}

impl FileHolder {
    fn spawn() -> Self {
        let script = r#"
import sys
kept = []
print("READY", flush=True)
for raw in sys.stdin:
    path = raw.strip()
    if not path:
        continue
    kept.append(open(path, "rb"))
    print("OPENED", flush=True)
"#;
        let mut child = Command::new("python3")
            .args(["-u", "-c", script])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn python3 fd holder");
        let stdin = child.stdin.take().unwrap();
        let mut stdout = StdBufReader::new(child.stdout.take().unwrap());
        let mut line = String::new();
        stdout.read_line(&mut line).unwrap();
        assert_eq!(line.trim(), "READY");
        Self {
            child,
            stdin,
            stdout,
        }
    }

    fn pid(&self) -> u32 {
        self.child.id()
    }

    fn hold(&mut self, path: &Path) {
        if !path.exists() {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            File::create(path).unwrap();
        }
        writeln!(self.stdin, "{}", path.display()).unwrap();
        self.stdin.flush().unwrap();
        let mut line = String::new();
        self.stdout.read_line(&mut line).unwrap();
        assert_eq!(line.trim(), "OPENED");
    }
}

impl Drop for FileHolder {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct MockCoreState {
    core_id: String,
    terminals: Mutex<Vec<Value>>,
    screens: Mutex<std::collections::HashMap<String, String>>,
    sent_texts: Mutex<Vec<(String, String)>>,
    sent_keys: Mutex<Vec<(String, Vec<String>)>>,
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
                        "doc.get" => {
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "error": { "code": -32004, "message": "not found", "data": { "kind": "not_found" } }
                            })
                        }
                        "terminal.keys" => {
                            let addr = params
                                .get("terminal")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned();
                            let keys: Vec<String> = params
                                .get("keys")
                                .and_then(Value::as_array)
                                .map(|a| {
                                    a.iter()
                                        .filter_map(|v| v.as_str().map(ToOwned::to_owned))
                                        .collect()
                                })
                                .unwrap_or_default();
                            st.sent_keys.lock().await.push((addr, keys));
                            json!({ "jsonrpc": "2.0", "id": id, "result": { "turn": 1 } })
                        }
                        "terminal.send" => {
                            let addr = params
                                .get("terminal")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned();
                            let text = params
                                .get("text")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned();
                            st.sent_texts.lock().await.push((addr, text));
                            json!({ "jsonrpc": "2.0", "id": id, "result": { "turn": 2 } })
                        }
                        "terminal.read" => {
                            let addr = params.get("terminal").and_then(Value::as_str).unwrap_or("");
                            let text = st
                                .screens
                                .lock()
                                .await
                                .get(addr)
                                .cloned()
                                .unwrap_or_default();
                            json!({ "jsonrpc": "2.0", "id": id, "result": { "complete": true, "how": "screen", "text": text } })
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
    claude_home: PathBuf,
    codex_home: PathBuf,
    agy_home: PathBuf,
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
            "env-screen-guard".to_owned(),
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
        "env-screen-guard".to_owned(),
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
    let registry = ChatAdapterRegistry::with_builtin_adapters()
        .with_adapter(Arc::new(ClaudeAdapter::with_claude_home(claude_home)))
        .with_adapter(Arc::new(CodexAdapter::with_codex_home(codex_home)))
        .with_adapter(Arc::new(AgyAdapter::for_test(agy_home, Some("1.5.32"))));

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
                RuntimeSupervisorConfig::from_env(state_dir, "env-screen-guard".to_owned()),
                SupervisionRegistry::new(),
            ),
            chat_adapters: Arc::new(ChatAdapterRegistry::default()),
            restart_tx: None,
            allow_remote_writes: true,
        }
        .with_chat_adapters(Arc::new(registry)),
    )
}

async fn recv_response(call: &mut sigo_channel::rpc::RpcCallStream) -> Option<ChannelResponse> {
    tokio::time::timeout(
        Duration::from_secs(5),
        call.recv_response::<ChannelResponse>(),
    )
    .await
    .expect("channel response timed out")
    .expect("channel decode")
}

async fn recv_matching<F, T>(call: &mut sigo_channel::rpc::RpcCallStream, mut pred: F) -> T
where
    F: FnMut(ChannelResponse) -> Option<T>,
{
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        assert!(!remaining.is_zero(), "timed out waiting for expected frame");
        let resp = tokio::time::timeout(remaining, call.recv_response::<ChannelResponse>())
            .await
            .expect("channel response timed out")
            .expect("channel decode")
            .expect("channel closed before expected frame");
        if let Some(val) = pred(resp) {
            return val;
        }
    }
}

async fn recv_needs_terminal(
    call: &mut sigo_channel::rpc::RpcCallStream,
    sub_id: u64,
    expected_active: bool,
    expected_reason: Option<NeedsTerminalReason>,
) -> NeedsTerminalEvent {
    recv_matching(call, |resp| {
        if resp.id != sub_id {
            return None;
        }
        match resp.payload {
            Some(channel_response::Payload::NeedsTerminal(ev))
                if ev.active == expected_active
                    && ev.reason == expected_reason.map(|r| r as i32) =>
            {
                Some(ev)
            }
            _ => None,
        }
    })
    .await
}

fn write_claude_session_with_question(claude_home: &Path, pid: u32, session_id: &str) {
    let sessions_dir = claude_home.join("sessions");
    let projects_dir = claude_home.join("projects/-work-app");
    fs::create_dir_all(&sessions_dir).unwrap();
    fs::create_dir_all(&projects_dir).unwrap();
    fs::write(
        sessions_dir.join(format!("{pid}.json")),
        json!({
            "pid": pid,
            "sessionId": session_id,
            "cwd": "/work/app",
            "version": "2.1.345"
        })
        .to_string(),
    )
    .unwrap();
    let transcript = projects_dir.join(format!("{session_id}.jsonl"));
    let question_record = json!({
        "type": "assistant",
        "uuid": "ask-1",
        "isSidechain": false,
        "timestamp": "2026-12-17T10:00:00Z",
        "message": {
            "role": "assistant",
            "content": [
                {
                    "type": "tool_use",
                    "id": "toolu_ask_1",
                    "name": "AskUserQuestion",
                    "input": {
                        "questions": [{
                            "header": "Proceed",
                            "question": "Continue?",
                            "options": [
                                { "label": "Yes", "description": "Continue" },
                                { "label": "No", "description": "Cancel" }
                            ],
                            "multiSelect": false
                        }]
                    }
                }
            ]
        }
    });
    fs::write(transcript, format!("{question_record}\n")).unwrap();
}

fn write_codex_rollout(codex_home: &Path, session_id: &str) -> PathBuf {
    let rollout_path = codex_home
        .join("sessions/2026/12/17")
        .join(format!("rollout-2026-12-17T10-00-00-{session_id}.jsonl"));
    fs::create_dir_all(rollout_path.parent().unwrap()).unwrap();
    let lines = format!(
        "{}\n{}\n{}\n",
        json!({
            "type": "session_meta",
            "payload": {
                "id": session_id,
                "cwd": "/work/app",
                "cli_version": "0.177.4"
            }
        }),
        json!({
            "type": "event_msg",
            "payload": {
                "type": "item_completed",
                "item": {
                    "type": "UserMessage",
                    "id": "u-codex-1",
                    "content": [{ "type": "text", "text": "hello codex" }]
                }
            }
        }),
        json!({
            "type": "event_msg",
            "payload": {
                "type": "item_completed",
                "item": {
                    "type": "AgentMessage",
                    "id": "ask-codex-1",
                    "content": [{ "type": "Text", "text": "Continue?" }],
                    "questions": [{ "title": "Continue?", "options": ["Yes", "No"] }]
                }
            }
        }),
    );
    fs::write(&rollout_path, lines).unwrap();
    rollout_path
}

fn write_agy_transcript(agy_home: &Path, conv_id: &str) {
    let transcript = agy_home
        .join("brain")
        .join(conv_id)
        .join(".system_generated/logs/transcript_full.jsonl");
    fs::create_dir_all(transcript.parent().unwrap()).unwrap();
    let line = json!({
        "step_index": 1,
        "source": "USER_EXPLICIT",
        "type": "USER_INPUT",
        "status": "DONE",
        "created_at": "2026-12-17T10:00:00Z",
        "content": "<USER_REQUEST>\nhello agy\n</USER_REQUEST>"
    });
    fs::write(transcript, format!("{line}\n")).unwrap();
}

#[tokio::test]
async fn never_blind_types_and_emits_needs_terminal_for_claude_codex_and_agy() {
    let root = temp_dir("sigo-screen-guard");
    let state_dir = root.join("state");
    let claude_home = root.join("claude-home");
    let codex_home = root.join("codex-home");
    let agy_home = root.join("agy-home");
    fs::create_dir_all(&state_dir).unwrap();
    fs::create_dir_all(&claude_home).unwrap();
    fs::create_dir_all(&codex_home).unwrap();
    fs::create_dir_all(&agy_home).unwrap();

    // 1. Set up Claude Code session with an open AskUserQuestion entry.
    let claude_pid = 41001u32;
    let claude_sid = "11111111-1111-4111-8111-111111111111";
    write_claude_session_with_question(&claude_home, claude_pid, claude_sid);

    // 2. Set up Codex --no-daemon process holding an open rollout.
    let mut codex_holder = FileHolder::spawn();
    let codex_rollout = write_codex_rollout(&codex_home, "22222222-2222-4222-8222-222222222222");
    codex_holder.hold(&codex_rollout);

    // 3. Set up Antigravity process holding an open presence lock.
    let mut agy_holder = FileHolder::spawn();
    let agy_conv = "33333333-3333-4333-8333-333333333333";
    write_agy_transcript(&agy_home, agy_conv);
    let agy_lock = agy_home.join("presence").join(format!("{agy_conv}.lock"));
    agy_holder.hold(&agy_lock);

    // 4. Set up a fresh Antigravity process with NO lock yet (`NotStarted`) showing a trust dialog.
    let agy_fresh_holder = FileHolder::spawn();

    let mut initial_screens = std::collections::HashMap::new();
    initial_screens.insert(
        "t-claude".to_owned(),
        screen_fixture("claude/2.1.345", "normal.txt"),
    );
    initial_screens.insert(
        "t-codex".to_owned(),
        screen_fixture("codex/0.177.4", "update_prompt.txt"),
    );
    initial_screens.insert(
        "t-agy".to_owned(),
        screen_fixture("agy/1.5.32", "trust_dialog.txt"),
    );
    initial_screens.insert(
        "t-agy-fresh".to_owned(),
        screen_fixture("agy/1.5.32", "trust_dialog.txt"),
    );

    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-guard-1".to_owned(),
        terminals: Mutex::new(vec![
            json!({
                "address": "t-claude",
                "state": "live",
                "pid": claude_pid,
                "created_ms": 1700000000001u64,
                "cwd": "/work/app",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["claude"],
                "foreground": { "pid": claude_pid, "name": "claude", "cwd": "/work/app" },
                "status": { "state": "working", "app": "claude-code" }
            }),
            json!({
                "address": "t-codex",
                "state": "live",
                "pid": codex_holder.pid(),
                "created_ms": 1700000000002u64,
                "cwd": "/work/app",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["codex", "--no-daemon"],
                "foreground": { "pid": codex_holder.pid(), "name": "codex", "cwd": "/work/app", "argv": ["codex", "--no-daemon"] },
                "status": { "state": "working", "app": "codex" }
            }),
            json!({
                "address": "t-agy",
                "state": "live",
                "pid": agy_holder.pid(),
                "created_ms": 1700000000003u64,
                "cwd": "/work/app",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["agy"],
                "foreground": { "pid": agy_holder.pid(), "name": "agy", "cwd": "/work/app" },
                "status": { "state": "idle", "app": "antigravity" }
            }),
            json!({
                "address": "t-agy-fresh",
                "state": "live",
                "pid": agy_fresh_holder.pid(),
                "created_ms": 1700000000004u64,
                "cwd": "/work/app",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["agy"],
                "foreground": { "pid": agy_fresh_holder.pid(), "name": "agy", "cwd": "/work/app" },
                "status": { "state": "idle", "app": "antigravity" }
            }),
        ]),
        screens: Mutex::new(initial_screens),
        sent_texts: Mutex::new(Vec::new()),
        sent_keys: Mutex::new(Vec::new()),
    });
    let core_handle = spawn_mock_core(core_socket.clone(), Arc::clone(&mock_core)).await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    let rpc_state = build_rpc_state(state_dir, core_socket, claude_home, codex_home, agy_home);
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

    // --- Agent 1: Codex showing startup update prompt (`brew upgrade codex`) ---
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(ConversationTerminalRef {
                environment_id: env_id.clone(),
                core_id: "core-guard-1".to_owned(),
                address: "t-codex".to_owned(),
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
    recv_needs_terminal(&mut call, 1, true, Some(NeedsTerminalReason::UpdatePrompt)).await;

    // Attempting to send OR answer while Codex shows its update prompt must send ZERO keys/text.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 10,
            text: "do not confirm brew upgrade".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::SendFailed(ev))
            if resp.id == 1 && ev.seq == 10 && ev.reason == SendFailureReason::Blocked as i32 =>
        {
            Some(())
        }
        _ => None,
    })
    .await;
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Answer(AnswerQuestion {
            seq: 100,
            entry: "ask-codex-1".to_owned(),
            keys: vec!["1".to_owned()],
        })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::AnswerFailed(ev))
            if resp.id == 1 && ev.seq == 100 && ev.reason == AnswerFailureReason::Stale as i32 =>
        {
            Some(())
        }
        _ => None,
    })
    .await;
    assert!(mock_core.sent_keys.lock().await.is_empty());
    assert!(mock_core.sent_texts.lock().await.is_empty());

    // Transition Codex through trust dialog, picker, sign-in, then recognized prompt and normal input.
    for (fixture_name, expected_reason, seq) in [
        ("trust_dialog.txt", NeedsTerminalReason::TrustDialog, 11u64),
        ("picker.txt", NeedsTerminalReason::Picker, 12u64),
        ("sign_in.txt", NeedsTerminalReason::SignIn, 13u64),
    ] {
        mock_core.screens.lock().await.insert(
            "t-codex".to_owned(),
            screen_fixture("codex/0.177.4", fixture_name),
        );
        recv_needs_terminal(&mut call, 1, true, Some(expected_reason)).await;

        call.send_request(&ChannelRequest {
            id: 1,
            payload: Some(channel_request::Payload::Send(SendMessage {
                seq,
                text: "blocked".to_owned(),
                replace_draft: false,
            })),
        })
        .await
        .unwrap();
        recv_matching(&mut call, |resp| match resp.payload {
            Some(channel_response::Payload::SendFailed(ev))
                if resp.id == 1
                    && ev.seq == seq
                    && ev.reason == SendFailureReason::Blocked as i32 =>
            {
                Some(())
            }
            _ => None,
        })
        .await;

        call.send_request(&ChannelRequest {
            id: 1,
            payload: Some(channel_request::Payload::Answer(AnswerQuestion {
                seq: seq + 100,
                entry: "ask-codex-1".to_owned(),
                keys: vec!["1".to_owned()],
            })),
        })
        .await
        .unwrap();
        recv_matching(&mut call, |resp| match resp.payload {
            Some(channel_response::Payload::AnswerFailed(ev))
                if resp.id == 1
                    && ev.seq == seq + 100
                    && ev.reason == AnswerFailureReason::Stale as i32 =>
            {
                Some(())
            }
            _ => None,
        })
        .await;
    }
    assert!(mock_core.sent_keys.lock().await.is_empty());
    assert!(mock_core.sent_texts.lock().await.is_empty());

    // Recognized Codex prompt: NeedsTerminal clears, Send stays blocked, Answer succeeds!
    mock_core.screens.lock().await.insert(
        "t-codex".to_owned(),
        screen_fixture("codex/0.177.4", "permission_prompt.txt"),
    );
    recv_needs_terminal(&mut call, 1, false, None).await;

    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 114,
            text: "blocked on recognized prompt".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::SendFailed(ev))
            if resp.id == 1 && ev.seq == 114 && ev.reason == SendFailureReason::Blocked as i32 =>
        {
            Some(())
        }
        _ => None,
    })
    .await;
    assert!(mock_core.sent_keys.lock().await.is_empty());

    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Answer(AnswerQuestion {
            seq: 115,
            entry: "ask-codex-1".to_owned(),
            keys: vec!["1".to_owned()],
        })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::Answered(ev)) if resp.id == 1 && ev.seq == 115 => Some(()),
        _ => None,
    })
    .await;
    assert_eq!(
        mock_core.sent_keys.lock().await.as_slice(),
        [("t-codex".to_owned(), vec!["1".to_owned()])]
    );

    // Clear Codex back to normal input -> Send succeeds.
    mock_core.screens.lock().await.insert(
        "t-codex".to_owned(),
        screen_fixture("codex/0.177.4", "normal.txt"),
    );

    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 14,
            text: "safe codex message".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::Sent(ev)) if resp.id == 1 && ev.seq == 14 => Some(()),
        _ => None,
    })
    .await;
    assert_eq!(
        mock_core.sent_texts.lock().await.as_slice(),
        [("t-codex".to_owned(), "safe codex message".to_owned())]
    );

    // Close Codex subscription before testing Claude.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Close(CloseConversation {})),
    })
    .await
    .unwrap();

    // --- Agent 2: Claude Code SendMessage & AnswerQuestion screen guards ---
    mock_core.sent_keys.lock().await.clear();
    mock_core.sent_texts.lock().await.clear();

    call.send_request(&ChannelRequest {
        id: 2,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(ConversationTerminalRef {
                environment_id: env_id.clone(),
                core_id: "core-guard-1".to_owned(),
                address: "t-claude".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();
    let claude_opened = recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::Opened(ev)) if resp.id == 2 => Some(ev),
        _ => None,
    })
    .await;
    assert_eq!(claude_opened.conversation_id, claude_sid);

    // Move Claude onto each blocking dialog; assert BOTH SendMessage AND AnswerQuestion send ZERO keys!
    for (fixture_name, expected_reason, seq_base) in [
        (
            "update_prompt.txt",
            NeedsTerminalReason::UpdatePrompt,
            20u64,
        ),
        ("trust_dialog.txt", NeedsTerminalReason::TrustDialog, 22u64),
        ("picker.txt", NeedsTerminalReason::Picker, 24u64),
        ("sign_in.txt", NeedsTerminalReason::SignIn, 26u64),
    ] {
        mock_core.screens.lock().await.insert(
            "t-claude".to_owned(),
            screen_fixture("claude/2.1.345", fixture_name),
        );
        recv_needs_terminal(&mut call, 2, true, Some(expected_reason)).await;

        call.send_request(&ChannelRequest {
            id: 2,
            payload: Some(channel_request::Payload::Send(SendMessage {
                seq: seq_base,
                text: "blocked claude send".to_owned(),
                replace_draft: false,
            })),
        })
        .await
        .unwrap();
        recv_matching(&mut call, |resp| match resp.payload {
            Some(channel_response::Payload::SendFailed(ev))
                if resp.id == 2
                    && ev.seq == seq_base
                    && ev.reason == SendFailureReason::Blocked as i32 =>
            {
                Some(())
            }
            _ => None,
        })
        .await;

        call.send_request(&ChannelRequest {
            id: 2,
            payload: Some(channel_request::Payload::Answer(AnswerQuestion {
                seq: seq_base + 1,
                entry: "ask-1".to_owned(),
                keys: vec!["1".to_owned()],
            })),
        })
        .await
        .unwrap();
        recv_matching(&mut call, |resp| match resp.payload {
            Some(channel_response::Payload::AnswerFailed(ev))
                if resp.id == 2
                    && ev.seq == seq_base + 1
                    && ev.reason == AnswerFailureReason::Stale as i32 =>
            {
                Some(())
            }
            _ => None,
        })
        .await;
    }
    assert!(mock_core.sent_keys.lock().await.is_empty());
    assert!(mock_core.sent_texts.lock().await.is_empty());

    // Move Claude to a recognized permission/question prompt:
    // NeedsTerminal clears, SendMessage stays blocked (zero keys).
    mock_core.screens.lock().await.insert(
        "t-claude".to_owned(),
        screen_fixture("claude/2.1.345", "permission_prompt.txt"),
    );
    recv_needs_terminal(&mut call, 2, false, None).await;

    call.send_request(&ChannelRequest {
        id: 2,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 28,
            text: "cannot chat during prompt".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::SendFailed(ev))
            if resp.id == 2 && ev.seq == 28 && ev.reason == SendFailureReason::Blocked as i32 =>
        {
            Some(())
        }
        _ => None,
    })
    .await;
    assert!(mock_core.sent_keys.lock().await.is_empty());

    // Move Claude back to normal input -> SendMessage succeeds.
    mock_core.screens.lock().await.insert(
        "t-claude".to_owned(),
        screen_fixture("claude/2.1.345", "normal.txt"),
    );
    call.send_request(&ChannelRequest {
        id: 2,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 29,
            text: "safe claude message".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::Sent(ev)) if resp.id == 2 && ev.seq == 29 => Some(()),
        _ => None,
    })
    .await;
    assert_eq!(
        mock_core.sent_texts.lock().await.as_slice(),
        [("t-claude".to_owned(), "safe claude message".to_owned())]
    );

    call.send_request(&ChannelRequest {
        id: 2,
        payload: Some(channel_request::Payload::Close(CloseConversation {})),
    })
    .await
    .unwrap();

    // --- Agent 3: Antigravity (Open + NotStarted) screen guards & NeedsTerminal transitions ---
    mock_core.sent_keys.lock().await.clear();
    mock_core.sent_texts.lock().await.clear();

    call.send_request(&ChannelRequest {
        id: 3,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(ConversationTerminalRef {
                environment_id: env_id.clone(),
                core_id: "core-guard-1".to_owned(),
                address: "t-agy".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::Opened(ev))
            if resp.id == 3 && ev.conversation_id == agy_conv =>
        {
            Some(())
        }
        _ => None,
    })
    .await;
    recv_needs_terminal(&mut call, 3, true, Some(NeedsTerminalReason::TrustDialog)).await;

    for (fixture_name, expected_reason, seq) in [
        (
            "update_prompt.txt",
            NeedsTerminalReason::UpdatePrompt,
            30u64,
        ),
        ("picker.txt", NeedsTerminalReason::Picker, 31u64),
        ("sign_in.txt", NeedsTerminalReason::SignIn, 32u64),
        (
            "conversation_already_open.txt",
            NeedsTerminalReason::UnrecognizedPrompt,
            33u64,
        ),
    ] {
        mock_core.screens.lock().await.insert(
            "t-agy".to_owned(),
            screen_fixture("agy/1.5.32", fixture_name),
        );
        recv_needs_terminal(&mut call, 3, true, Some(expected_reason)).await;

        call.send_request(&ChannelRequest {
            id: 3,
            payload: Some(channel_request::Payload::Send(SendMessage {
                seq,
                text: "blocked agy send".to_owned(),
                replace_draft: false,
            })),
        })
        .await
        .unwrap();
        recv_matching(&mut call, |resp| match resp.payload {
            Some(channel_response::Payload::SendFailed(ev))
                if resp.id == 3
                    && ev.seq == seq
                    && ev.reason == SendFailureReason::Blocked as i32 =>
            {
                Some(())
            }
            _ => None,
        })
        .await;
    }
    assert!(mock_core.sent_keys.lock().await.is_empty());
    assert!(mock_core.sent_texts.lock().await.is_empty());

    mock_core.screens.lock().await.insert(
        "t-agy".to_owned(),
        screen_fixture("agy/1.5.32", "normal.txt"),
    );
    recv_needs_terminal(&mut call, 3, false, None).await;

    call.send_request(&ChannelRequest {
        id: 3,
        payload: Some(channel_request::Payload::Close(CloseConversation {})),
    })
    .await
    .unwrap();

    // --- NotStarted agy showing trust dialog -> emits NeedsTerminal, clears on normal prompt ---
    call.send_request(&ChannelRequest {
        id: 4,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(ConversationTerminalRef {
                environment_id: env_id.clone(),
                core_id: "core-guard-1".to_owned(),
                address: "t-agy-fresh".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::NotStarted(_)) if resp.id == 4 => Some(()),
        _ => None,
    })
    .await;
    recv_needs_terminal(&mut call, 4, true, Some(NeedsTerminalReason::TrustDialog)).await;

    // Sending before trust dialog is resolved sends zero keys/text.
    call.send_request(&ChannelRequest {
        id: 4,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 40,
            text: "first prompt blocked".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::SendFailed(ev))
            if resp.id == 4 && ev.seq == 40 && ev.reason == SendFailureReason::Blocked as i32 =>
        {
            Some(())
        }
        _ => None,
    })
    .await;
    assert!(mock_core.sent_keys.lock().await.is_empty());
    assert!(mock_core.sent_texts.lock().await.is_empty());

    // Trust dialog resolved -> NeedsTerminal clears and first message sends cleanly.
    mock_core.screens.lock().await.insert(
        "t-agy-fresh".to_owned(),
        screen_fixture("agy/1.5.32", "normal.txt"),
    );
    recv_needs_terminal(&mut call, 4, false, None).await;

    call.send_request(&ChannelRequest {
        id: 4,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 41,
            text: "first prompt allowed".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::Sent(ev)) if resp.id == 4 && ev.seq == 41 => Some(()),
        _ => None,
    })
    .await;
    assert_eq!(
        mock_core.sent_texts.lock().await.as_slice(),
        [("t-agy-fresh".to_owned(), "first prompt allowed".to_owned())]
    );

    call.send_request(&ChannelRequest {
        id: 4,
        payload: Some(channel_request::Payload::Close(CloseConversation {})),
    })
    .await
    .unwrap();

    drop(call);
    dispatch.abort();
    core_handle.abort();
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn reply_inbox_blocks_claude_and_codex_on_update_and_trust_dialogs() {
    let root = temp_dir("sigo-reply-inbox-guard");
    let state_dir = root.join("state");
    let claude_home = root.join("claude-home");
    let codex_home = root.join("codex-home");
    let agy_home = root.join("agy-home");
    fs::create_dir_all(&state_dir).unwrap();
    fs::create_dir_all(&claude_home).unwrap();
    fs::create_dir_all(&codex_home).unwrap();
    fs::create_dir_all(&agy_home).unwrap();

    let mut screens = std::collections::HashMap::new();
    screens.insert(
        "t-claude".to_owned(),
        screen_fixture("claude/2.1.345", "update_prompt.txt"),
    );
    screens.insert(
        "t-codex".to_owned(),
        screen_fixture("codex/0.177.4", "update_prompt.txt"),
    );

    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-reply-guard".to_owned(),
        terminals: Mutex::new(vec![
            json!({
                "address": "t-claude",
                "state": "live",
                "pid": 1001,
                "created_ms": 1700000000001u64,
                "cwd": "/work/app",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["claude"],
                "reported": true,
                "foreground": { "pid": 1001, "name": "claude", "cwd": "/work/app" },
                "status": { "state": "blocked", "app": "claude-code", "kind": "permission", "msg": "Run command?" },
                "status_ms": 1700000001000u64,
                "turn": 2
            }),
            json!({
                "address": "t-codex",
                "state": "live",
                "pid": 1002,
                "created_ms": 1700000000002u64,
                "cwd": "/work/app",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["codex", "--no-daemon"],
                "reported": true,
                "foreground": { "pid": 1002, "name": "codex", "cwd": "/work/app" },
                "status": { "state": "blocked", "app": "codex", "kind": "permission", "msg": "Run command?" },
                "status_ms": 1700000001000u64,
                "turn": 2
            }),
        ]),
        screens: Mutex::new(screens),
        sent_texts: Mutex::new(Vec::new()),
        sent_keys: Mutex::new(Vec::new()),
    });
    let core_handle = spawn_mock_core(core_socket.clone(), Arc::clone(&mock_core)).await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    let rpc_state = build_rpc_state(state_dir, core_socket, claude_home, codex_home, agy_home);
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
    register_inbox_handlers_for_caller(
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

    // 1. Update prompt and trust dialog on BOTH Claude Code and Codex must block ReplyInbox with ZERO keys!
    for (addr, created_at, agent_dir) in [
        ("t-claude", 1700000000001u64, "claude/2.1.345"),
        ("t-codex", 1700000000002u64, "codex/0.177.4"),
    ] {
        for fixture_name in ["update_prompt.txt", "trust_dialog.txt"] {
            mock_core
                .screens
                .lock()
                .await
                .insert(addr.to_owned(), screen_fixture(agent_dir, fixture_name));

            let raw = client
                .unary_bytes(
                    METHOD_INBOX_REPLY,
                    ReplyInboxRequest {
                        request: Some(AgentRequest {
                            reference: Some(AgentTerminalRef {
                                environment_id: env_id.clone(),
                                core_id: "core-reply-guard".to_owned(),
                                address: addr.to_owned(),
                            }),
                            created_at,
                            turn: 2,
                            blocked_at: 1700000001000,
                        }),
                        input: Some(InboxQuickReplyInput {
                            kind: InboxQuickReplyInputKind::Key as i32,
                            value: "1".to_owned(),
                            keys: Vec::new(),
                        }),
                    }
                    .encode_to_vec(),
                    RpcCallOptions::default(),
                )
                .await
                .unwrap();
            let resp = ReplyInboxResponse::decode(raw.as_slice()).unwrap();
            assert_eq!(
                resp.status,
                InboxRequestStatus::Unverifiable as i32,
                "ReplyInbox must block {addr} on {fixture_name} with Unverifiable"
            );
        }
    }
    assert!(
        mock_core.sent_keys.lock().await.is_empty(),
        "zero keys may reach herdr-core when Claude/Codex is on an update prompt or trust dialog"
    );
    assert!(mock_core.sent_texts.lock().await.is_empty());

    // 2. Once screen shows a recognized permission prompt, ReplyInbox succeeds and delivers the key.
    mock_core.screens.lock().await.insert(
        "t-codex".to_owned(),
        screen_fixture("codex/0.177.4", "permission_prompt.txt"),
    );
    let ok_raw = client
        .unary_bytes(
            METHOD_INBOX_REPLY,
            ReplyInboxRequest {
                request: Some(AgentRequest {
                    reference: Some(AgentTerminalRef {
                        environment_id: env_id,
                        core_id: "core-reply-guard".to_owned(),
                        address: "t-codex".to_owned(),
                    }),
                    created_at: 1700000000002,
                    turn: 2,
                    blocked_at: 1700000001000,
                }),
                input: Some(InboxQuickReplyInput {
                    kind: InboxQuickReplyInputKind::Key as i32,
                    value: "1".to_owned(),
                    keys: Vec::new(),
                }),
            }
            .encode_to_vec(),
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let ok_resp = ReplyInboxResponse::decode(ok_raw.as_slice()).unwrap();
    assert_eq!(ok_resp.status, InboxRequestStatus::Sent as i32);
    assert_eq!(
        mock_core.sent_keys.lock().await.as_slice(),
        [("t-codex".to_owned(), vec!["1".to_owned()])]
    );

    dispatch.abort();
    core_handle.abort();
    let _ = fs::remove_dir_all(&root);
}
