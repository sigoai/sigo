//! Channel RPC integration tests for ADR-0086 draft protection (SIGO-1037, revised decision 0119 §8)
//! across Claude Code, Codex, and Antigravity (`agy`).
//!
//! Exercises the real `ConversationsService/Channel` seam with a mock `herdr-core` returning
//! recorded `draft.txt` and `normal.txt` screen fixtures for all three agents, asserting:
//! - User-typed draft in terminal -> `SendMessage` returns `SendFailureReason::HasDraft` with the
//!   draft text and sends ZERO keys and ZERO text to `herdr-core`.
//! - `SendMessage { replace_draft: true }` -> clears the draft and sends the new message.
//! - After `StopTurn` on a `hands_back` agent (Claude Code), resending clears the returned message
//!   without prompting (and consumes the one-shot match; terminal edits still prompt).
//! - Empty input line (`normal.txt`) -> sends directly with ZERO `ctrl+u` clear keys.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader as StdBufReader, Write as _};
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
use sigo_protocol::METHOD_CONVERSATIONS_CHANNEL;
use sigo_protocol::conversations::v1::{
    ChannelRequest, ChannelResponse, CloseConversation, ConversationTerminalRef, OpenConversation,
    SendFailureReason, SendMessage, StopTurn, channel_request, channel_response,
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
    screens: Mutex<HashMap<String, String>>,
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
                        "terminal.interrupt" => {
                            json!({ "jsonrpc": "2.0", "id": id, "result": { "key": "esc", "outcome": "stopped" } })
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
            "env-draft-guard".to_owned(),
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
        "env-draft-guard".to_owned(),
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
                RuntimeSupervisorConfig::from_env(state_dir, "env-draft-guard".to_owned()),
                SupervisionRegistry::new(),
            ),
            chat_adapters: Arc::new(ChatAdapterRegistry::default()),
            restart_tx: None,
            allow_remote_writes: true,
        }
        .with_chat_adapters(Arc::new(registry)),
    )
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

fn write_claude_session(claude_home: &Path, pid: u32, session_id: &str, last_user_text: &str) {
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
    let user_record = json!({
        "type": "user",
        "uuid": "u-pending-1",
        "isSidechain": false,
        "timestamp": "2026-12-17T10:00:00Z",
        "message": {
            "role": "user",
            "content": last_user_text
        }
    });
    fs::write(transcript, format!("{user_record}\n")).unwrap();
}

fn write_codex_rollout(codex_home: &Path, session_id: &str, last_user_text: &str) -> PathBuf {
    let rollout_path = codex_home
        .join("sessions/2026/12/17")
        .join(format!("rollout-2026-12-17T10-00-00-{session_id}.jsonl"));
    fs::create_dir_all(rollout_path.parent().unwrap()).unwrap();
    let lines = format!(
        "{}\n{}\n",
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
                    "content": [{ "type": "text", "text": last_user_text }]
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
async fn draft_guard_protects_terminal_drafts_allows_replace_and_auto_clears_stop_handback() {
    let root = temp_dir("sigo-draft-guard");
    let state_dir = root.join("state");
    let claude_home = root.join("claude-home");
    let codex_home = root.join("codex-home");
    let agy_home = root.join("agy-home");
    fs::create_dir_all(&state_dir).unwrap();
    fs::create_dir_all(&claude_home).unwrap();
    fs::create_dir_all(&codex_home).unwrap();
    fs::create_dir_all(&agy_home).unwrap();

    // 1. Claude Code (hands_back = true), ending with an unanswered user message matching draft.txt.
    let claude_pid = 42001u32;
    let claude_sid = "11111111-1111-4111-8111-222222222221";
    let claude_draft = "fix the flaky retry test before";
    write_claude_session(&claude_home, claude_pid, claude_sid, claude_draft);

    // 2. Codex --no-daemon (hands_back = false).
    let mut codex_holder = FileHolder::spawn();
    let codex_draft = "check the rollout parser edge case";
    let codex_rollout = write_codex_rollout(
        &codex_home,
        "22222222-2222-4222-8222-222222222222",
        codex_draft,
    );
    codex_holder.hold(&codex_rollout);

    // 3. Antigravity (hands_back = false).
    let mut agy_holder = FileHolder::spawn();
    let agy_conv = "33333333-3333-4333-8333-222222222223";
    let agy_draft = "refactor the lock watcher before";
    write_agy_transcript(&agy_home, agy_conv);
    let agy_lock = agy_home.join("presence").join(format!("{agy_conv}.lock"));
    agy_holder.hold(&agy_lock);

    let mut initial_screens = HashMap::new();
    initial_screens.insert(
        "t-claude".to_owned(),
        screen_fixture("claude/2.1.345", "draft.txt"),
    );
    initial_screens.insert(
        "t-codex".to_owned(),
        screen_fixture("codex/0.177.4", "draft.txt"),
    );
    initial_screens.insert(
        "t-agy".to_owned(),
        screen_fixture("agy/1.5.32", "draft.txt"),
    );

    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-draft-1".to_owned(),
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
                "status": { "state": "idle", "app": "claude-code" }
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
                "status": { "state": "idle", "app": "codex" }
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

    // Open all 3 subscriptions.
    for (sub_id, addr) in [(1u64, "t-claude"), (2, "t-codex"), (3, "t-agy")] {
        call.send_request(&ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::Open(OpenConversation {
                reference: Some(ConversationTerminalRef {
                    environment_id: env_id.clone(),
                    core_id: "core-draft-1".to_owned(),
                    address: addr.to_owned(),
                }),
                resume: None,
            })),
        })
        .await
        .unwrap();
        recv_matching(&mut call, |resp| match resp.payload {
            Some(channel_response::Payload::Opened(_)) if resp.id == sub_id => Some(()),
            _ => None,
        })
        .await;
    }

    // --- 1. User-typed draft in terminal: SendMessage returns HasDraft with draft text & ZERO keys ---
    for (sub_id, seq, expected_draft) in [
        (1u64, 10u64, claude_draft),
        (2, 11, codex_draft),
        (3, 12, agy_draft),
    ] {
        call.send_request(&ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::Send(SendMessage {
                seq,
                text: "new chat message".to_owned(),
                replace_draft: false,
            })),
        })
        .await
        .unwrap();
        let reported_draft = recv_matching(&mut call, |resp| match resp.payload {
            Some(channel_response::Payload::SendFailed(ev))
                if resp.id == sub_id
                    && ev.seq == seq
                    && ev.reason == SendFailureReason::HasDraft as i32 =>
            {
                Some(ev.draft)
            }
            _ => None,
        })
        .await;
        assert_eq!(reported_draft.as_deref(), Some(expected_draft));
    }
    assert!(
        mock_core.sent_keys.lock().await.is_empty(),
        "HasDraft must send zero keys"
    );
    assert!(
        mock_core.sent_texts.lock().await.is_empty(),
        "HasDraft must send zero text"
    );

    // --- 2. replace_draft: true clears the draft and sends the new message across all 3 agents ---
    for (sub_id, seq, addr, text) in [
        (1u64, 20u64, "t-claude", "replaced claude"),
        (2, 21, "t-codex", "replaced codex"),
        (3, 22, "t-agy", "replaced agy"),
    ] {
        mock_core.sent_keys.lock().await.clear();
        mock_core.sent_texts.lock().await.clear();
        call.send_request(&ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::Send(SendMessage {
                seq,
                text: text.to_owned(),
                replace_draft: true,
            })),
        })
        .await
        .unwrap();
        recv_matching(&mut call, |resp| match resp.payload {
            Some(channel_response::Payload::Sent(ev)) if resp.id == sub_id && ev.seq == seq => {
                Some(())
            }
            _ => None,
        })
        .await;
        let keys = mock_core.sent_keys.lock().await.clone();
        assert_eq!(
            keys.len(),
            1,
            "{addr} replace_draft must send one clear batch"
        );
        assert_eq!(keys[0].0, addr);
        assert!(
            keys[0].1.iter().all(|k| k == "ctrl+u") && !keys[0].1.is_empty(),
            "{addr} replace_draft must clear with ctrl+u, got {:?}",
            keys[0].1
        );
        assert_eq!(
            mock_core.sent_texts.lock().await.as_slice(),
            &[(addr.to_owned(), text.to_owned())]
        );
    }

    // --- 3. Empty input line (normal.txt): sends directly with ZERO ctrl+u clear keys ---
    mock_core.screens.lock().await.insert(
        "t-claude".to_owned(),
        screen_fixture("claude/2.1.345", "normal.txt"),
    );
    mock_core.screens.lock().await.insert(
        "t-codex".to_owned(),
        screen_fixture("codex/0.177.4", "normal.txt"),
    );
    mock_core.screens.lock().await.insert(
        "t-agy".to_owned(),
        screen_fixture("agy/1.5.32", "normal.txt"),
    );
    for (sub_id, seq, addr, text) in [
        (1u64, 30u64, "t-claude", "clean claude"),
        (2, 31, "t-codex", "clean codex"),
        (3, 32, "t-agy", "clean agy"),
    ] {
        mock_core.sent_keys.lock().await.clear();
        mock_core.sent_texts.lock().await.clear();
        call.send_request(&ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::Send(SendMessage {
                seq,
                text: text.to_owned(),
                replace_draft: false,
            })),
        })
        .await
        .unwrap();
        recv_matching(&mut call, |resp| match resp.payload {
            Some(channel_response::Payload::Sent(ev)) if resp.id == sub_id && ev.seq == seq => {
                Some(())
            }
            _ => None,
        })
        .await;
        assert!(
            mock_core.sent_keys.lock().await.is_empty(),
            "{addr} empty input must send ZERO clear keys"
        );
        assert_eq!(
            mock_core.sent_texts.lock().await.as_slice(),
            &[(addr.to_owned(), text.to_owned())]
        );
    }

    // --- 4. Stop-returned message on hands_back agent (Claude Code) clears without prompting ---
    // Put the unanswered user message back on Claude's terminal screen (simulating Claude hand-back).
    mock_core.screens.lock().await.insert(
        "t-claude".to_owned(),
        screen_fixture("claude/2.1.345", "draft.txt"),
    );
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Stop(StopTurn { seq: 40 })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::Stopped(ev)) if resp.id == 1 && ev.seq == 40 => Some(()),
        _ => None,
    })
    .await;

    mock_core.sent_keys.lock().await.clear();
    mock_core.sent_texts.lock().await.clear();
    // Resending with replace_draft = false succeeds immediately (clears the returned draft without asking).
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 41,
            text: "fix the flaky retry test before shipping".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::Sent(ev)) if resp.id == 1 && ev.seq == 41 => Some(()),
        _ => None,
    })
    .await;
    assert_eq!(mock_core.sent_keys.lock().await.len(), 1);
    assert_eq!(
        mock_core.sent_texts.lock().await.as_slice(),
        &[(
            "t-claude".to_owned(),
            "fix the flaky retry test before shipping".to_owned()
        )]
    );

    // Once consumed, a subsequent SendMessage while draft.txt is still on screen DOES prompt again!
    mock_core.sent_keys.lock().await.clear();
    mock_core.sent_texts.lock().await.clear();
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 42,
            text: "another message".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    let second_draft = recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::SendFailed(ev))
            if resp.id == 1 && ev.seq == 42 && ev.reason == SendFailureReason::HasDraft as i32 =>
        {
            Some(ev.draft)
        }
        _ => None,
    })
    .await;
    assert_eq!(second_draft.as_deref(), Some(claude_draft));
    assert!(mock_core.sent_keys.lock().await.is_empty());
    assert!(mock_core.sent_texts.lock().await.is_empty());

    // After another Stop on Claude, if the user edited the returned draft in the terminal,
    // SendMessage MUST still return HasDraft and never drop the terminal edit!
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Stop(StopTurn { seq: 43 })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::Stopped(ev)) if resp.id == 1 && ev.seq == 43 => Some(()),
        _ => None,
    })
    .await;
    let edited_draft = "fix the flaky retry test before and deploy";
    let rule = "─".repeat(40);
    mock_core.screens.lock().await.insert(
        "t-claude".to_owned(),
        format!("{rule}\n❯ {edited_draft}\n{rule}\n"),
    );
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 44,
            text: "chat message".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    let edited_reported = recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::SendFailed(ev))
            if resp.id == 1 && ev.seq == 44 && ev.reason == SendFailureReason::HasDraft as i32 =>
        {
            Some(ev.draft)
        }
        _ => None,
    })
    .await;
    assert_eq!(edited_reported.as_deref(), Some(edited_draft));
    assert!(mock_core.sent_keys.lock().await.is_empty());
    assert!(mock_core.sent_texts.lock().await.is_empty());

    // --- 5. Stop on non-hands_back agent (Codex) NEVER auto-clears a terminal draft ---
    mock_core.screens.lock().await.insert(
        "t-codex".to_owned(),
        screen_fixture("codex/0.177.4", "draft.txt"),
    );
    call.send_request(&ChannelRequest {
        id: 2,
        payload: Some(channel_request::Payload::Stop(StopTurn { seq: 50 })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::Stopped(ev)) if resp.id == 2 && ev.seq == 50 => Some(()),
        _ => None,
    })
    .await;

    mock_core.sent_keys.lock().await.clear();
    mock_core.sent_texts.lock().await.clear();
    call.send_request(&ChannelRequest {
        id: 2,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 51,
            text: "should prompt on codex".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    let codex_reported = recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::SendFailed(ev))
            if resp.id == 2 && ev.seq == 51 && ev.reason == SendFailureReason::HasDraft as i32 =>
        {
            Some(ev.draft)
        }
        _ => None,
    })
    .await;
    assert_eq!(codex_reported.as_deref(), Some(codex_draft));
    assert!(mock_core.sent_keys.lock().await.is_empty());
    assert!(mock_core.sent_texts.lock().await.is_empty());

    // Clean close.
    for sub_id in [1u64, 2, 3] {
        call.send_request(&ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::Close(CloseConversation {})),
        })
        .await
        .unwrap();
    }
    drop(call);
    dispatch.abort();
    core_handle.abort();
    let _ = fs::remove_dir_all(&root);
}
