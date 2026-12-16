//! Integration tests for `sigo.conversations.v1.ConversationsService/Channel`:
//! - Claude Code & Codex session discovery, transcript tailing, hooks, `older`, `send`, `stop`,
//!   `suggestion`, `image`, and `image_cancel` over real `sigo-daemon` + mock `herdr-core`.
//! - Live device revocation immediately tears down an active `ConversationsService/Channel` stream
//!   with `EndEvent { reason: AccessRevoked }`.

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use serde_json::{Value, json};
use sigo_channel::rpc::{RpcCallOptions, RpcClient, RpcServer};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_daemon::access::{AccessManager, RelayDeviceContext, SessionCaller};
use sigo_daemon::agents::projection::AgentProjectionManager;
use sigo_daemon::chat_bridge::{
    ChatBridgeOptions, bridge_agent_at, lookup_bridge_agent, run_chat_bridge,
};
use sigo_daemon::conversations::register_conversations_handlers_for_caller;
use sigo_daemon::core_probe::CoreConfig;
use sigo_daemon::layout::LayoutManager;
use sigo_daemon::paths::ensure_private_socket_dir;
use sigo_daemon::peer::{PeerCredentials, identify_unix_peer, read_process_identity};
use sigo_daemon::relay_link::RelayState;
use sigo_daemon::rpc_server::DaemonRpcState;
use sigo_daemon::runtime_supervisor::{RuntimeSupervisor, RuntimeSupervisorConfig};
use sigo_daemon::streams::TerminalStreamManager;
use sigo_daemon::supervisor::SupervisionRegistry;
use sigo_daemon::workspace_replica::WorkspaceReplicaManager;
use sigo_daemon::worktree::WorktreeManager;
use sigo_protocol::conversations::v1::{
    ChannelEndReason, ChannelRequest, ChannelResponse, CloseConversation, ConfigFailureReason,
    ConversationTerminalRef, GetCallerContextRequest, GetCallerContextResponse, ImageCancel,
    ImageSlice, ListCommands, LoadOlder, MessageKind, NoticeTone, OpenConversation, ReadSuggestion,
    SendMessage, SetConfig, StopTurn, UnavailableReason, channel_request, channel_response,
    conversation_entry,
};
use sigo_protocol::environment::v1::CoreSourceKind;
use sigo_protocol::{METHOD_CONVERSATIONS_CHANNEL, METHOD_CONVERSATIONS_GET_CALLER_CONTEXT};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::Mutex;
use uuid::Uuid;

const TINY_PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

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
    interrupt_outcome: Mutex<String>,
    screen_text: Mutex<String>,
    put_dir: PathBuf,
    put_buffers: Mutex<std::collections::HashMap<String, (String, Vec<u8>)>>,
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
                        "terminal.interrupt" => {
                            let outcome = st.interrupt_outcome.lock().await.clone();
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": { "key": "esc", "outcome": outcome }
                            })
                        }
                        "terminal.read" => {
                            let text = st.screen_text.lock().await.clone();
                            json!({ "jsonrpc": "2.0", "id": id, "result": { "complete": true, "how": "screen", "text": text } })
                        }
                        "terminal.put_begin" => {
                            let transfer = params
                                .get("transfer")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned();
                            let name = params
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("file.bin")
                                .to_owned();
                            st.put_buffers
                                .lock()
                                .await
                                .insert(transfer.clone(), (name, Vec::new()));
                            json!({ "jsonrpc": "2.0", "id": id, "result": { "transfer": transfer } })
                        }
                        "terminal.put_chunk" => {
                            let transfer =
                                params.get("transfer").and_then(Value::as_str).unwrap_or("");
                            let data_b64 = params.get("data").and_then(Value::as_str).unwrap_or("");
                            let decoded = BASE64_STANDARD.decode(data_b64).unwrap_or_default();
                            let mut bufs = st.put_buffers.lock().await;
                            let total = if let Some((_, buf)) = bufs.get_mut(transfer) {
                                buf.extend_from_slice(&decoded);
                                buf.len()
                            } else {
                                0
                            };
                            json!({ "jsonrpc": "2.0", "id": id, "result": { "bytes": total } })
                        }
                        "terminal.put_finish" => {
                            let transfer =
                                params.get("transfer").and_then(Value::as_str).unwrap_or("");
                            let removed = st.put_buffers.lock().await.remove(transfer);
                            if let Some((name, bytes)) = removed {
                                let dest = st.put_dir.join(format!("{transfer}-{name}"));
                                fs::write(&dest, &bytes).unwrap();
                                json!({
                                    "jsonrpc": "2.0",
                                    "id": id,
                                    "result": { "bytes": bytes.len(), "path": dest.to_string_lossy() }
                                })
                            } else {
                                json!({
                                    "jsonrpc": "2.0",
                                    "id": id,
                                    "error": { "code": -32000, "message": "missing transfer", "data": { "kind": "not_found" } }
                                })
                            }
                        }
                        "terminal.put_abort" => {
                            let transfer =
                                params.get("transfer").and_then(Value::as_str).unwrap_or("");
                            st.put_buffers.lock().await.remove(transfer);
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

fn build_rpc_state(state_dir: PathBuf, core_socket: PathBuf) -> Arc<DaemonRpcState> {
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
            "env-test".to_owned(),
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
        "env-test".to_owned(),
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
    Arc::new(DaemonRpcState {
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
            RuntimeSupervisorConfig::from_env(state_dir, "env-test".to_owned()),
            SupervisionRegistry::new(),
        ),
        restart_tx: None,
        allow_remote_writes: true,
    })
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

#[tokio::test]
async fn conversations_channel_supports_claude_codex_hooks_image_cancel_and_revocation() {
    let root = temp_dir("sigo-conv-int");
    let state_dir = root.join("state");
    let claude_home = root.join(".claude");
    let codex_reports = state_dir.join("codex-chat");
    let put_dir = root.join("staged");
    fs::create_dir_all(claude_home.join("sessions")).unwrap();
    fs::create_dir_all(claude_home.join("projects/-work-app")).unwrap();
    fs::create_dir_all(&codex_reports).unwrap();
    fs::create_dir_all(&put_dir).unwrap();

    // Point `SIGO_CLAUDE_HOME` to our isolated test directory.
    // SAFETY: Single integration test binary owns its process environment.
    unsafe {
        std::env::set_var("SIGO_CLAUDE_HOME", &claude_home);
    }

    // Seed Claude session (210 entries so `older` pagination is exercised) + PID file.
    let claude_session = "00000000-0000-4000-8000-000000000042";
    let claude_transcript = claude_home
        .join("projects/-work-app")
        .join(format!("{claude_session}.jsonl"));
    {
        let mut f = fs::File::create(&claude_transcript).unwrap();
        for i in 1..=210 {
            writeln!(
                f,
                "{}",
                json!({
                    "type": "assistant",
                    "uuid": format!("note-{i}"),
                    "isSidechain": false,
                    "message": { "role": "assistant", "content": [{ "type": "text", "text": format!("Note {i}") }] }
                })
            )
            .unwrap();
        }
    }
    fs::write(
        claude_home.join("sessions/4242.json"),
        serde_json::to_string(
            &json!({ "pid": 4242, "sessionId": claude_session, "cwd": "/work/app" }),
        )
        .unwrap(),
    )
    .unwrap();

    // Seed Codex rollout + SessionStart + PermissionRequest hooks.
    let codex_token = "019b0000-0000-7000-8000-000000000099";
    let codex_session = "019b0000-0000-7000-8000-0000000000aa";
    let codex_rollout = root.join("codex.rollout.jsonl");
    fs::write(
        &codex_rollout,
        format!(
            "{}\n{}\n",
            json!({ "type": "session_meta", "payload": { "id": codex_session, "cwd": "/work/app", "cli_version": "0.175.0" } }),
            json!({ "type": "event_msg", "payload": { "type": "item_completed", "item": { "type": "UserMessage", "id": "cu1", "content": [{ "type": "text", "text": "Fix bug" }] } } }),
        ),
    )
    .unwrap();
    fs::write(
        codex_reports.join(format!("{codex_token}.json")),
        serde_json::to_string(&json!({
            "session_id": codex_session,
            "transcript_path": codex_rollout.to_string_lossy(),
        }))
        .unwrap(),
    )
    .unwrap();
    fs::write(
        codex_reports.join(format!("{codex_token}.permission.json")),
        serde_json::to_string(&json!({
            "hook_event_name": "PermissionRequest",
            "session_id": codex_session,
            "tool_name": "Bash",
            "tool_input": { "command": "git push", "description": "Push changes" }
        }))
        .unwrap(),
    )
    .unwrap();

    // Spawn mock herdr-core with Claude, Codex, and Plain terminals.
    let core_socket = root.join("mock-core.sock");
    let rule = "─".repeat(40);
    let publisher = read_process_identity(std::process::id()).unwrap();
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-mock-1".to_owned(),
        terminals: Mutex::new(vec![
            json!({
                "address": "t-claude",
                "state": "live",
                "pid": 1001,
                "created_ms": 1700000000000u64,
                "cwd": "/work/app",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["claude"],
                "labels": {},
                "foreground": { "pid": 4242, "name": "claude", "cwd": "/work/app" },
                "status": { "state": "idle", "app": "claude-code" }
            }),
            json!({
                "address": "t-codex",
                "state": "live",
                "pid": 1002,
                "created_ms": 1700000000001u64,
                "cwd": "/work/app",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["codex"],
                "labels": { "sigo.codex-chat": codex_token },
                "foreground": { "pid": 5252, "name": "codex", "cwd": "/work/app" },
                "status": { "state": "working", "app": "codex" }
            }),
            json!({
                "address": "t-publisher",
                "state": "live",
                "pid": publisher.pid,
                "created_ms": publisher.started_at_ms,
                "cwd": "/work/app",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "reported": true,
                "labels": { "sigo.codex-chat": codex_token },
                "foreground": { "pid": publisher.pid, "name": "codex", "cwd": "/work/app" },
                "status": { "state": "working", "app": "codex" }
            }),
            json!({
                "address": "t-plain",
                "state": "live",
                "pid": 1003,
                "created_ms": 1700000000002u64,
                "cwd": "/work/app",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["zsh"],
                "labels": {},
                "foreground": { "pid": 6262, "name": "zsh", "cwd": "/work/app" }
            }),
        ]),
        sent_texts: Mutex::new(Vec::new()),
        sent_keys: Mutex::new(Vec::new()),
        interrupt_outcome: Mutex::new("stopped".to_owned()),
        screen_text: Mutex::new(format!("{rule}\n❯ run the tests\n{rule}\n")),
        put_dir: put_dir.clone(),
        put_buffers: Mutex::new(std::collections::HashMap::new()),
    });
    let core_handle = spawn_mock_core(core_socket.clone(), Arc::clone(&mock_core)).await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    let publisher_account = "publisher-test-account";
    let publisher_service = "https://publisher.test";
    sigo_daemon::account_link::load_or_create_environment_id(&state_dir).unwrap();
    let environment_db = rusqlite::Connection::open(state_dir.join("environment.sqlite")).unwrap();
    environment_db
        .execute_batch(
            "CREATE TABLE account_link (
            singleton INTEGER PRIMARY KEY, service TEXT NOT NULL, account_id TEXT NOT NULL,
            linked_at INTEGER NOT NULL, unlinked_at INTEGER
        );",
        )
        .unwrap();
    environment_db
        .execute(
            "INSERT INTO account_link VALUES (1, ?1, ?2, 1, NULL)",
            [publisher_service, publisher_account],
        )
        .unwrap();
    drop(environment_db);
    let rpc_state = build_rpc_state(state_dir.clone(), core_socket);
    let env_id = rpc_state.environment_id();

    // 1. Local owner channel test: open, append, older, send, suggestion, stop, image_cancel, image, codex hooks.
    let (server_sock, client_sock) = UnixStream::pair().unwrap();
    let peer = identify_unix_peer(&server_sock).unwrap();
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
        SessionCaller::Local(peer),
    );
    let dispatch = server.spawn_dispatch();
    let client = RpcClient::new(client_session);

    let context: GetCallerContextResponse = client
        .unary(
            METHOD_CONVERSATIONS_GET_CALLER_CONTEXT,
            &GetCallerContextRequest {},
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(context.environment_id, env_id);
    assert_eq!(context.account_id.as_deref(), Some(publisher_account));
    assert_eq!(context.service_origin.as_deref(), Some(publisher_service));
    let terminal = context
        .terminal
        .expect("native caller matches the reported pane");
    assert_eq!(terminal.address, "t-publisher");
    let conversation = context
        .conversation
        .expect("Codex report confirms the conversation");
    assert_eq!(conversation.agent, "codex");
    assert_eq!(conversation.id, codex_session);

    let mut call = client
        .open_call(METHOD_CONVERSATIONS_CHANNEL, RpcCallOptions::default())
        .unwrap();

    // Open Claude subscription (id=1).
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(ConversationTerminalRef {
                environment_id: env_id.clone(),
                core_id: "core-mock-1".to_owned(),
                address: "t-claude".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();

    let opened = recv_response(&mut call).await.unwrap();
    assert_eq!(opened.id, 1);
    match opened.payload {
        Some(channel_response::Payload::Opened(ev)) => {
            assert_eq!(ev.conversation_id, claude_session);
            assert_eq!(ev.entries.len(), 200);
            assert!(ev.more);
        }
        other => panic!("expected Opened, got {other:?}"),
    }

    // Request older page (remaining 10 entries).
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
            assert_eq!(ev.entries.len(), 10);
            assert!(!ev.more);
        }
        other => panic!("expected Older, got {other:?}"),
    }

    // Incremental append streams live without reopening.
    {
        let mut f = fs::OpenOptions::new()
            .append(true)
            .open(&claude_transcript)
            .unwrap();
        writeln!(
            f,
            "{}",
            json!({
                "type": "assistant",
                "uuid": "live-1",
                "isSidechain": false,
                "message": { "role": "assistant", "content": [{ "type": "text", "text": "live update" }] }
            })
        )
        .unwrap();
    }
    let live = recv_response(&mut call).await.unwrap();
    match live.payload {
        Some(channel_response::Payload::Entries(ev)) => {
            assert_eq!(ev.entries.len(), 1);
        }
        other => panic!("expected Entries, got {other:?}"),
    }

    // Send message -> clears input + pastes text.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 2,
            text: "hello agent".to_owned(),
        })),
    })
    .await
    .unwrap();
    let sent = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        sent.payload,
        Some(channel_response::Payload::Sent(s)) if s.seq == 2
    ));
    assert_eq!(
        mock_core.sent_texts.lock().await.as_slice(),
        ["hello agent"]
    );
    assert_eq!(mock_core.sent_keys.lock().await[0].len(), 64);

    // Suggestion reads screen text.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Suggestion(ReadSuggestion {
            seq: 3,
        })),
    })
    .await
    .unwrap();
    let sugg = recv_response(&mut call).await.unwrap();
    match sugg.payload {
        Some(channel_response::Payload::Suggestion(ev)) => {
            assert_eq!(ev.seq, 3);
            assert_eq!(ev.text.as_deref(), Some("run the tests"));
        }
        other => panic!("expected Suggestion, got {other:?}"),
    }

    // Stop calls terminal.interrupt.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Stop(StopTurn { seq: 4 })),
    })
    .await
    .unwrap();
    let stopped = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        stopped.payload,
        Some(channel_response::Payload::Stopped(s)) if s.seq == 4
    ));

    // Image upload followed by `image_cancel`: no staged file, channel stays open!
    let png = BASE64_STANDARD.decode(TINY_PNG_B64).unwrap();
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Image(ImageSlice {
            seq: 5,
            media_type: "image/png".to_owned(),
            total: png.len() as u32,
            offset: 0,
            data: png[..16].to_vec(),
            last: false,
        })),
    })
    .await
    .unwrap();
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::ImageCancel(ImageCancel {
            seq: 5,
        })),
    })
    .await
    .unwrap();
    // Send another valid image seq=6 to prove the channel remained open and healthy.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Image(ImageSlice {
            seq: 6,
            media_type: "image/png".to_owned(),
            total: png.len() as u32,
            offset: 0,
            data: png.clone(),
            last: true,
        })),
    })
    .await
    .unwrap();
    let saved = recv_response(&mut call).await.unwrap();
    match saved.payload {
        Some(channel_response::Payload::ImageSaved(ev)) => {
            assert_eq!(ev.seq, 6);
            assert!(ev.path.starts_with('\'') && ev.path.ends_with('\''));
        }
        other => panic!("expected ImageSaved for seq=6, got {other:?}"),
    }
    // Only 1 file landed in put_dir (seq=6, never seq=5).
    assert_eq!(fs::read_dir(&put_dir).unwrap().count(), 1);

    // Open Codex subscription (id=2): reads rollout + PermissionRequest hook report.
    call.send_request(&ChannelRequest {
        id: 2,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(ConversationTerminalRef {
                environment_id: env_id.clone(),
                core_id: "core-mock-1".to_owned(),
                address: "t-codex".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();
    let codex_opened = recv_response(&mut call).await.unwrap();
    assert_eq!(codex_opened.id, 2);
    match codex_opened.payload {
        Some(channel_response::Payload::Opened(ev)) => {
            assert_eq!(ev.conversation_id, codex_session);
            // 1 UserMessage + 1 pending PermissionRequest hook entry.
            assert_eq!(ev.entries.len(), 2);
            assert!(matches!(
                ev.entries[0].kind,
                Some(conversation_entry::Kind::Message(ref m)) if m.kind == MessageKind::User as i32
            ));
            assert!(matches!(
                ev.entries[1].kind,
                Some(conversation_entry::Kind::Permission(ref p)) if p.question == "Push changes"
            ));
        }
        other => panic!("expected Codex Opened, got {other:?}"),
    }

    // Codex turn_aborted appends Stopped notice live.
    {
        let mut f = fs::OpenOptions::new()
            .append(true)
            .open(&codex_rollout)
            .unwrap();
        writeln!(
            f,
            "{}",
            json!({ "type": "event_msg", "payload": { "type": "turn_aborted", "turn_id": "t99", "reason": "interrupted" } })
        )
        .unwrap();
    }
    let aborted = recv_response(&mut call).await.unwrap();
    assert_eq!(aborted.id, 2);
    match aborted.payload {
        Some(channel_response::Payload::Entries(ev)) => {
            assert!(matches!(
                ev.entries[0].kind,
                Some(conversation_entry::Kind::Notice(ref n)) if n.tone == NoticeTone::Stopped as i32
            ));
        }
        other => panic!("expected Codex Stopped notice, got {other:?}"),
    }

    // Plain terminal is refused with NotAgentTerminal.
    call.send_request(&ChannelRequest {
        id: 3,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(ConversationTerminalRef {
                environment_id: env_id.clone(),
                core_id: "core-mock-1".to_owned(),
                address: "t-plain".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();
    let plain = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        plain.payload,
        Some(channel_response::Payload::Unavailable(u))
            if u.reason == UnavailableReason::NotAgentTerminal as i32
    ));

    // Close subscriptions cleanly.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Close(CloseConversation {})),
    })
    .await
    .unwrap();
    call.send_request(&ChannelRequest {
        id: 2,
        payload: Some(channel_request::Payload::Close(CloseConversation {})),
    })
    .await
    .unwrap();
    call.close_requests();
    assert!(recv_response(&mut call).await.is_none());
    dispatch.abort();

    // 2. Live device revocation teardown test on a Relay device caller.
    let device_id = "revokable-device-hex-id";
    let (ticket, _) = rpc_state.access.store().issue_ticket().unwrap();
    let _ = rpc_state
        .access
        .redeem_channel_ticket(device_id, &ticket, None);
    let watch = rpc_state.access.watch_device(device_id);
    let added_at = rpc_state
        .access
        .store()
        .device_enrollment(device_id)
        .unwrap();
    let (relay_ctx, _logout_rx, _rev_rx_rx) = RelayDeviceContext::new(
        device_id.to_owned(),
        [4u8; 65],
        "env-pub-key".to_owned(),
        None,
        None,
        Some((watch, added_at)),
    );

    let (r_server_sock, r_client_sock) = UnixStream::pair().unwrap();
    let r_server_session = MuxSession::open_local_unix(
        r_server_sock,
        SessionRole::Responder,
        SessionOptions::default(),
    )
    .unwrap();
    let r_client_session = MuxSession::open_local_unix(
        r_client_sock,
        SessionRole::Initiator,
        SessionOptions::default(),
    )
    .unwrap();
    let r_server = RpcServer::new(r_server_session);
    register_conversations_handlers_for_caller(
        &r_server,
        Arc::clone(&rpc_state),
        SessionCaller::Relay(relay_ctx),
    );
    let r_dispatch = r_server.spawn_dispatch();
    let r_client = RpcClient::new(r_client_session);

    let mut r_call = r_client
        .open_call(METHOD_CONVERSATIONS_CHANNEL, RpcCallOptions::default())
        .unwrap();
    r_call
        .send_request(&ChannelRequest {
            id: 1,
            payload: Some(channel_request::Payload::Open(OpenConversation {
                reference: Some(ConversationTerminalRef {
                    environment_id: env_id,
                    core_id: "core-mock-1".to_owned(),
                    address: "t-claude".to_owned(),
                }),
                resume: None,
            })),
        })
        .await
        .unwrap();
    let first = recv_response(&mut r_call).await.unwrap();
    assert!(matches!(
        first.payload,
        Some(channel_response::Payload::Opened(_))
    ));

    // Revoke the device while the conversation stream is live!
    rpc_state.access.revoke_device(device_id).unwrap();

    // Must immediately emit EndEvent { reason: AccessRevoked } and close stream.
    let end = recv_response(&mut r_call).await.unwrap();
    assert_eq!(end.id, 0);
    assert!(matches!(
        end.payload,
        Some(channel_response::Payload::End(e))
            if e.reason == ChannelEndReason::AccessRevoked as i32
    ));
    assert!(recv_response(&mut r_call).await.is_none());

    r_dispatch.abort();
    core_handle.abort();
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn chat_bridge_channel_supports_commands_config_prompt_and_stop() {
    let root = temp_dir("sigo-conv-bridge");
    let state_dir = root.join("state");
    let bridges_dir = state_dir.join("chat-bridges");
    let bin_dir = root.join("bin");
    fs::create_dir_all(&bridges_dir).unwrap();
    fs::create_dir_all(&bin_dir).unwrap();

    let fake_agent = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../contexts/conversations/test/fixtures/fake-acp-agent.mjs");
    let shim = bin_dir.join("agy");
    fs::write(
        &shim,
        format!("#!/bin/sh\nexec node '{}' \"$@\"\n", fake_agent.display()),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        fs::set_permissions(&shim, fs::Permissions::from_mode(0o755)).unwrap();
    }

    let bridge_pid = 9191u32;
    let bridge_sock = bridges_dir.join(format!("{bridge_pid}.sock"));
    let conv_file = bridges_dir.join("conversations").join("c-test.json");
    let (stdin_tx, stdin_rx) = tokio::sync::mpsc::unbounded_channel::<Vec<u8>>();
    let agent = bridge_agent_at(
        lookup_bridge_agent("agy").expect("agy bridge agent"),
        &shim.to_string_lossy(),
    );
    let bridge_sock_bg = bridge_sock.clone();
    let root_bg = root.clone();
    let bridge_task = tokio::spawn(run_chat_bridge(ChatBridgeOptions {
        agent,
        socket_path: bridge_sock_bg,
        cwd: root_bg,
        conversation_file: Some(conv_file),
        output: Arc::new(|_| {}),
        stdin_rx: Some(stdin_rx),
        handle_signals: false,
    }));

    // Wait for bridge Unix socket to come up.
    for _ in 0..100 {
        if bridge_sock.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(bridge_sock.exists(), "bridge socket should be listening");

    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-bridge-1".to_owned(),
        terminals: Mutex::new(vec![json!({
            "address": "t-agy",
            "state": "live",
            "pid": bridge_pid,
            "created_ms": 1700000000010u64,
            "cwd": root.to_string_lossy(),
            "cols": 80,
            "rows": 24,
            "screen": "exact",
            "argv": ["sigo", "chat", "agy"],
            "labels": { "sigo.chat-bridge": "agy" },
            "foreground": { "pid": bridge_pid, "name": "sigo", "cwd": root.to_string_lossy() },
            "status": { "state": "idle", "app": "agy" }
        })]),
        sent_texts: Mutex::new(Vec::new()),
        sent_keys: Mutex::new(Vec::new()),
        interrupt_outcome: Mutex::new("stopped".to_owned()),
        screen_text: Mutex::new(String::new()),
        put_dir: root.clone(),
        put_buffers: Mutex::new(std::collections::HashMap::new()),
    });
    let core_handle = spawn_mock_core(core_socket.clone(), Arc::clone(&mock_core)).await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    let rpc_state = build_rpc_state(state_dir.clone(), core_socket);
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
            origin: sigo_daemon::peer::PeerOrigin::UnixSocket,
        }),
    );
    let dispatch = server.spawn_dispatch();
    let client = RpcClient::new(client_session);
    let mut call = client
        .open_call(METHOD_CONVERSATIONS_CHANNEL, RpcCallOptions::default())
        .unwrap();

    // Open bridge subscription.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(ConversationTerminalRef {
                environment_id: env_id.clone(),
                core_id: "core-bridge-1".to_owned(),
                address: "t-agy".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();

    // Expect Opened + Config (with model and mode).
    let mut saw_opened = false;
    let mut saw_config = false;
    for _ in 0..4 {
        let resp = recv_response(&mut call).await.unwrap();
        match resp.payload {
            Some(channel_response::Payload::Opened(ev)) => {
                assert!(!ev.conversation_id.is_empty());
                assert!(ev.refuses_images);
                saw_opened = true;
            }
            Some(channel_response::Payload::Config(ev)) => {
                assert_eq!(ev.options.len(), 2);
                assert_eq!(ev.options[0].id, "model");
                assert_eq!(ev.options[1].id, "mode");
                assert_eq!(ev.options[1].value, "default");
                saw_config = true;
            }
            _ => {}
        }
        if saw_opened && saw_config {
            break;
        }
    }
    assert!(
        saw_opened && saw_config,
        "expected Opened and Config events"
    );

    // Request slash commands -> deduplicated compact + review with hint.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Commands(ListCommands { seq: 1 })),
    })
    .await
    .unwrap();
    let cmds = recv_response(&mut call).await.unwrap();
    match cmds.payload {
        Some(channel_response::Payload::Commands(ev)) => {
            assert_eq!(ev.seq, 1);
            assert_eq!(ev.commands.len(), 2);
            assert_eq!(ev.commands[0].name, "compact");
            assert_eq!(ev.commands[1].name, "review");
            assert_eq!(ev.commands[1].hint.as_deref(), Some("what to review"));
        }
        other => panic!("expected Commands, got {other:?}"),
    }

    // SetConfig mode=plan -> receives updated ConfigEvent + ConfigSetEvent.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::SetConfig(SetConfig {
            seq: 2,
            config_id: "mode".to_owned(),
            value: "plan".to_owned(),
        })),
    })
    .await
    .unwrap();
    let mut saw_plan = false;
    let mut saw_set = false;
    for _ in 0..4 {
        let resp = recv_response(&mut call).await.unwrap();
        match resp.payload {
            Some(channel_response::Payload::Config(ev)) => {
                if ev
                    .options
                    .iter()
                    .any(|o| o.id == "mode" && o.value == "plan")
                {
                    saw_plan = true;
                }
            }
            Some(channel_response::Payload::ConfigSet(ev)) if ev.seq == 2 => {
                saw_set = true;
            }
            _ => {}
        }
        if saw_plan && saw_set {
            break;
        }
    }
    assert!(saw_plan && saw_set, "expected mode=plan Config + ConfigSet");

    // Invalid config value fails cleanly.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::SetConfig(SetConfig {
            seq: 3,
            config_id: "mode".to_owned(),
            value: "nonexistent".to_owned(),
        })),
    })
    .await
    .unwrap();
    let bad_cfg = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        bad_cfg.payload,
        Some(channel_response::Payload::ConfigFailed(ev))
            if ev.seq == 3 && ev.reason == ConfigFailureReason::Failed as i32
    ));

    // Send slow prompt and Stop it through ACP `session/cancel`.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 4,
            text: "answer slowly".to_owned(),
        })),
    })
    .await
    .unwrap();
    let mut saw_working = false;
    for _ in 0..10 {
        let resp = recv_response(&mut call).await.unwrap();
        if let Some(channel_response::Payload::Entries(ev)) = resp.payload
            && ev.entries.iter().any(|e| {
                matches!(
                    e.kind.as_ref(),
                    Some(conversation_entry::Kind::Message(m)) if m.text.contains("Working on it")
                )
            })
        {
            saw_working = true;
            break;
        }
    }
    assert!(saw_working, "expected partial Working on it message");

    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Stop(StopTurn { seq: 5 })),
    })
    .await
    .unwrap();
    let mut saw_stopped_ack = false;
    let mut saw_stopped_notice = false;
    for _ in 0..8 {
        let resp = recv_response(&mut call).await.unwrap();
        match resp.payload {
            Some(channel_response::Payload::Stopped(ev)) if ev.seq == 5 => {
                saw_stopped_ack = true;
            }
            Some(channel_response::Payload::Entries(ev))
                if ev.entries.iter().any(|e| {
                    matches!(
                        e.kind.as_ref(),
                        Some(conversation_entry::Kind::Notice(n))
                            if n.text == "Stopped" && n.tone == NoticeTone::Stopped as i32
                    )
                }) =>
            {
                saw_stopped_notice = true;
            }
            _ => {}
        }
        if saw_stopped_ack && saw_stopped_notice {
            break;
        }
    }
    assert!(
        saw_stopped_ack && saw_stopped_notice,
        "expected Stopped ack and Stopped notice"
    );

    call.close_requests();
    drop(stdin_tx);
    let _ = tokio::time::timeout(Duration::from_secs(5), bridge_task).await;
    dispatch.abort();
    core_handle.abort();
    let _ = fs::remove_dir_all(&root);
}
