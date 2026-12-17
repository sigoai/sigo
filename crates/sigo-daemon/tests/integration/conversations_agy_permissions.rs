//! Channel & Inbox RPC integration tests for Antigravity (`agy`) screen-detected permission
//! request cards (ADR-0086, decision 0131, SIGO-1036).
//!
//! Exercises the real `ConversationsService/Channel` and `InboxService` seams against a mock
//! `herdr-core` returning recorded `agy` 1.5.32 screen fixtures:
//! 1. Recognized permission box emits a deduplicated `PermissionEntry` with exact command,
//!    question, 4 numbered options, and escape action while keeping `NeedsTerminal` inactive.
//! 2. Answering each option (`1`, `2`, `3`, `4`, `esc`) sends the exact single key to `herdr-core`
//!    without an extra Enter; a duplicate answer for the same prompt returns `Stale` (zero keys).
//! 3. Answering after the prompt closes or changes to another command returns `Stale` (zero keys).
//! 4. View-only callers (`SessionCaller::Relay` with `allow_remote_writes: false`) can read the
//!    request card but are rejected (`Forbidden` / `control_denied`) with zero keys on both
//!    `AnswerQuestion` and `ReplyInbox`.
//! 5. Unrecognized confirmation boxes transition to `NeedsTerminal { reason: UnrecognizedPrompt }`
//!    instead of emitting a broken request card.
//! 6. `InboxService/GetInbox` projects the blocked `agy` terminal; `InboxService/ReplyInbox`
//!    re-reads the screen before sending keys, enforces first-answer-wins, and rejects closed
//!    prompts with zero keys.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader as StdBufReader, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::Arc;
use std::time::Duration;

use prost::Message as _;
use serde_json::{Value, json};
use sigo_channel::error::RpcError;
use sigo_channel::rpc::{RpcCallOptions, RpcClient, RpcServer, StatusCode};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_daemon::access::{AccessManager, RelayDeviceContext, SessionCaller};
use sigo_daemon::agents::inbox_service::{InboxService, register_inbox_handlers_for_caller};
use sigo_daemon::agents::inbox_store::InboxMarksStore;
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
use sigo_protocol::conversations::v1::{
    AnswerFailureReason, AnswerQuestion, ChannelRequest, ChannelResponse, CloseConversation,
    ConversationTerminalRef, NeedsTerminalReason, OpenConversation, PermissionEntry,
    SendFailureReason, SendMessage, channel_request, channel_response, conversation_entry,
};
use sigo_protocol::environment::v1::CoreSourceKind;
use sigo_protocol::terminals::v1::{
    AgentRequest, AgentTerminalRef, GetInboxRequest, GetInboxResponse, InboxQuickReplyInput,
    InboxQuickReplyInputKind, InboxRequestStatus, PreviewInboxRequest, PreviewInboxResponse,
    ReplyInboxRequest, ReplyInboxResponse,
};
use sigo_protocol::{
    DOMAIN_CODE_CONTROL_DENIED, METHOD_CONVERSATIONS_CHANNEL, METHOD_INBOX_GET,
    METHOD_INBOX_PREVIEW, METHOD_INBOX_REPLY,
};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::Mutex;
use uuid::Uuid;

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!("{prefix}-{}", Uuid::new_v4()));
    ensure_private_socket_dir(&dir).unwrap();
    dir
}

fn agy_screen_fixture(name: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/conversations/agy/1.5.32/screens")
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
    agy_home: PathBuf,
    allow_remote_writes: bool,
) -> Arc<DaemonRpcState> {
    let core_config = CoreConfig {
        source: CoreSourceKind::Explicit,
        sockets: vec![core_socket],
    };
    let streams = TerminalStreamManager::new(state_dir.clone(), core_config.clone());
    let agents =
        AgentProjectionManager::new(state_dir.clone(), core_config.clone(), streams.clone());
    let inbox = InboxService::new(
        agents.clone(),
        InboxMarksStore::new(
            &state_dir,
            "env-agy-perm".to_owned(),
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
        "env-agy-perm".to_owned(),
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
        .with_adapter(Arc::new(AgyAdapter::for_test(agy_home, Some("1.5.32"))));

    Arc::new(
        DaemonRpcState {
            state_dir: state_dir.clone(),
            app_version: "0.1.0-test".to_owned(),
            host: "test".to_owned(),
            pid: u64::from(std::process::id()),
            started_at_ms: 1000,
            features: vec!["conversations".to_owned(), "inbox".to_owned()],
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
                RuntimeSupervisorConfig::from_env(state_dir, "env-agy-perm".to_owned()),
                SupervisionRegistry::new(),
            ),
            chat_adapters: Arc::new(ChatAdapterRegistry::default()),
            restart_tx: None,
            allow_remote_writes,
        }
        .with_chat_adapters(Arc::new(registry)),
    )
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
        "content": "<USER_REQUEST>\ncreate probe.txt\n</USER_REQUEST>"
    });
    fs::write(transcript, format!("{line}\n")).unwrap();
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

async fn recv_permission_entry(
    call: &mut sigo_channel::rpc::RpcCallStream,
    sub_id: u64,
) -> PermissionEntry {
    recv_matching(call, |resp| {
        if resp.id != sub_id {
            return None;
        }
        match resp.payload {
            Some(channel_response::Payload::Entries(ev)) => {
                ev.entries.into_iter().find_map(|entry| match entry.kind {
                    Some(conversation_entry::Kind::Permission(perm)) => Some(perm),
                    _ => None,
                })
            }
            _ => None,
        }
    })
    .await
}

fn spawn_rpc_pair(
    rpc_state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) -> (RpcClient, tokio::task::JoinHandle<()>) {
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
    register_conversations_handlers_for_caller(&server, Arc::clone(&rpc_state), caller.clone());
    register_inbox_handlers_for_caller(&server, rpc_state, caller);
    let dispatch = server.spawn_dispatch();
    (RpcClient::new(client_session), dispatch)
}

fn local_owner_caller() -> SessionCaller {
    SessionCaller::Local(PeerCredentials {
        uid: 501,
        pid: 1,
        start_time_us: 1,
        is_local_owner: true,
        origin: PeerOrigin::UnixSocket,
    })
}

fn trusted_relay_caller(access: &AccessManager, device_id: &str) -> SessionCaller {
    let (ticket, _) = access.store().issue_ticket().unwrap();
    let _ = access.redeem_channel_ticket(device_id, &ticket, None);
    let watch = access.watch_device(device_id);
    let added_at = access.store().device_enrollment(device_id).unwrap();
    let (ctx, _logout_rx, _rev_rx_rx) = RelayDeviceContext::new(
        device_id.to_owned(),
        [7u8; 65],
        "env-pub-key".to_owned(),
        None,
        None,
        Some((watch, added_at)),
    );
    SessionCaller::Relay(ctx)
}

#[tokio::test]
async fn agy_permission_screen_emits_card_answers_each_key_and_rejects_stale_and_unrecognized() {
    let root = temp_dir("sigo-agy-perm");
    let state_dir = root.join("state");
    let agy_home = root.join("agy-home");
    fs::create_dir_all(&state_dir).unwrap();
    fs::create_dir_all(&agy_home).unwrap();

    let mut holder = FileHolder::spawn();
    let conv_id = "aaaa1111-1111-4111-8111-111111111111";
    write_agy_transcript(&agy_home, conv_id);
    holder.hold(&agy_home.join("presence").join(format!("{conv_id}.lock")));

    let mut screens = HashMap::new();
    screens.insert(
        "t-agy".to_owned(),
        agy_screen_fixture("permission_command.txt"),
    );

    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-agy-perm-1".to_owned(),
        terminals: Mutex::new(vec![json!({
            "address": "t-agy",
            "state": "live",
            "pid": holder.pid(),
            "created_ms": 1700000000001u64,
            "cwd": "/work/app",
            "cols": 80,
            "rows": 24,
            "screen": "exact",
            "argv": ["agy"],
            "reported": true,
            "foreground": { "pid": holder.pid(), "name": "agy", "cwd": "/work/app" },
            "status": { "state": "blocked", "app": "antigravity" },
            "status_ms": 1700000001000u64,
            "turn": 2
        })]),
        screens: Mutex::new(screens),
        sent_texts: Mutex::new(Vec::new()),
        sent_keys: Mutex::new(Vec::new()),
    });
    let core_handle = spawn_mock_core(core_socket.clone(), Arc::clone(&mock_core)).await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    let rpc_state = build_rpc_state(state_dir, core_socket, agy_home, true);
    let env_id = rpc_state.environment_id();
    let (client, dispatch) = spawn_rpc_pair(Arc::clone(&rpc_state), local_owner_caller());
    let mut call = client
        .open_call(METHOD_CONVERSATIONS_CHANNEL, RpcCallOptions::default())
        .unwrap();

    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(ConversationTerminalRef {
                environment_id: env_id.clone(),
                core_id: "core-agy-perm-1".to_owned(),
                address: "t-agy".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();

    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::Opened(ev))
            if resp.id == 1 && ev.conversation_id == conv_id =>
        {
            Some(())
        }
        _ => None,
    })
    .await;

    // 1. Permission screen emits canonical PermissionEntry with exact command and all 4 options.
    let perm = recv_permission_entry(&mut call, 1).await;
    assert_eq!(perm.question, "Run this command?");
    assert_eq!(perm.command.as_deref(), Some("touch probe.txt"));
    assert_eq!(perm.escape.as_deref(), Some("Cancel"));
    assert!(!perm.id.is_empty());
    assert_eq!(perm.tool_use_id, perm.id);
    assert!(perm.at.is_some());
    let option_pairs: Vec<(&str, &str)> = perm
        .options
        .iter()
        .map(|o| (o.key.as_str(), o.text.as_str()))
        .collect();
    assert_eq!(
        option_pairs,
        vec![
            ("1", "Yes, run command"),
            (
                "2",
                "Yes, and always allow in this conversation for commands that start with 'touch'"
            ),
            (
                "3",
                "Yes, and always allow for commands that start with 'touch' (Persist to settings.json)"
            ),
            ("4", "No, cancel"),
        ]
    );

    // Deduplication: wait across another screen monitor tick (>350ms) while the same prompt stays
    // open, then trigger a deterministic response (AnswerQuestion) and assert the VERY NEXT frame
    // is Answered (proving zero duplicate PermissionEntry or NeedsTerminal frames were queued).
    tokio::time::sleep(Duration::from_millis(450)).await;

    // 2. Answering each option (1, 2, 3, 4, esc) sends exact single key (no extra Enter).
    let mut active_entry_id = perm.id;
    let mut seq = 10u64;
    for (idx, key) in ["1", "2", "3", "4", "esc"].into_iter().enumerate() {
        mock_core.sent_keys.lock().await.clear();

        call.send_request(&ChannelRequest {
            id: 1,
            payload: Some(channel_request::Payload::Answer(AnswerQuestion {
                seq,
                entry: active_entry_id.clone(),
                keys: vec![key.to_owned()],
            })),
        })
        .await
        .unwrap();
        if idx == 0 {
            let next_frame = tokio::time::timeout(
                Duration::from_secs(5),
                call.recv_response::<ChannelResponse>(),
            )
            .await
            .expect("answered frame timed out")
            .expect("channel decode")
            .expect("channel closed");
            assert!(
                matches!(
                    next_frame.payload,
                    Some(channel_response::Payload::Answered(ev)) if next_frame.id == 1 && ev.seq == seq
                ),
                "expected immediate Answered without duplicate PermissionEntry/NeedsTerminal, got {next_frame:?}"
            );
        } else {
            recv_matching(&mut call, |resp| match resp.payload {
                Some(channel_response::Payload::Answered(ev)) if resp.id == 1 && ev.seq == seq => {
                    Some(())
                }
                _ => None,
            })
            .await;
        }
        assert_eq!(
            mock_core.sent_keys.lock().await.as_slice(),
            [("t-agy".to_owned(), vec![key.to_owned()])],
            "expected exact single key {key:?} without extra Enter"
        );

        // First answer wins: a second answer for the same entry_id returns Stale and sends ZERO keys.
        seq += 1;
        call.send_request(&ChannelRequest {
            id: 1,
            payload: Some(channel_request::Payload::Answer(AnswerQuestion {
                seq,
                entry: active_entry_id.clone(),
                keys: vec!["1".to_owned()],
            })),
        })
        .await
        .unwrap();
        recv_matching(&mut call, |resp| match resp.payload {
            Some(channel_response::Payload::AnswerFailed(ev))
                if resp.id == 1
                    && ev.seq == seq
                    && ev.reason == AnswerFailureReason::Stale as i32 =>
            {
                Some(())
            }
            _ => None,
        })
        .await;
        assert_eq!(mock_core.sent_keys.lock().await.len(), 1);

        // Cycle screen through normal -> permission_command so a fresh prompt appears for next key.
        mock_core
            .screens
            .lock()
            .await
            .insert("t-agy".to_owned(), agy_screen_fixture("normal.txt"));
        tokio::time::sleep(Duration::from_millis(380)).await;
        mock_core.screens.lock().await.insert(
            "t-agy".to_owned(),
            agy_screen_fixture("permission_command.txt"),
        );
        let next_perm = recv_permission_entry(&mut call, 1).await;
        assert_ne!(next_perm.id, active_entry_id);
        active_entry_id = next_perm.id;
        seq += 1;
    }

    // 3a. Answering after prompt closes returns Stale and sends ZERO keys.
    mock_core.sent_keys.lock().await.clear();
    mock_core
        .screens
        .lock()
        .await
        .insert("t-agy".to_owned(), agy_screen_fixture("normal.txt"));
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Answer(AnswerQuestion {
            seq: 100,
            entry: active_entry_id.clone(),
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

    // 3b. Answering after prompt silently changed to a different command returns Stale (zero keys).
    tokio::time::sleep(Duration::from_millis(380)).await;
    mock_core.screens.lock().await.insert(
        "t-agy".to_owned(),
        agy_screen_fixture("permission_command.txt"),
    );
    let orig_perm = recv_permission_entry(&mut call, 1).await;
    let different_prompt = agy_screen_fixture("permission_command.txt")
        .replace("touch probe.txt", "rm -rf /important");
    mock_core
        .screens
        .lock()
        .await
        .insert("t-agy".to_owned(), different_prompt);
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Answer(AnswerQuestion {
            seq: 101,
            entry: orig_perm.id,
            keys: vec!["1".to_owned()],
        })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::AnswerFailed(ev))
            if resp.id == 1 && ev.seq == 101 && ev.reason == AnswerFailureReason::Stale as i32 =>
        {
            Some(())
        }
        _ => None,
    })
    .await;
    assert!(mock_core.sent_keys.lock().await.is_empty());

    // 5. Unrecognized confirmation box transitions to NeedsTerminal { UnrecognizedPrompt } instead
    //    of emitting a PermissionEntry, and blocks SendMessage with zero keys.
    mock_core.screens.lock().await.insert(
        "t-agy".to_owned(),
        agy_screen_fixture("permission_unrecognized.txt"),
    );
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::NeedsTerminal(ev))
            if resp.id == 1
                && ev.active
                && ev.reason == Some(NeedsTerminalReason::UnrecognizedPrompt as i32) =>
        {
            Some(())
        }
        _ => None,
    })
    .await;
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 102,
            text: "do not blind type".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::SendFailed(ev))
            if resp.id == 1 && ev.seq == 102 && ev.reason == SendFailureReason::Blocked as i32 =>
        {
            Some(())
        }
        _ => None,
    })
    .await;
    assert!(mock_core.sent_keys.lock().await.is_empty());
    assert!(mock_core.sent_texts.lock().await.is_empty());

    call.send_request(&ChannelRequest {
        id: 1,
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
async fn agy_permission_view_only_caller_rejected_with_zero_keys_on_channel_and_inbox() {
    let root = temp_dir("sigo-agy-perm-viewonly");
    let state_dir = root.join("state");
    let agy_home = root.join("agy-home");
    fs::create_dir_all(&state_dir).unwrap();
    fs::create_dir_all(&agy_home).unwrap();

    let mut holder = FileHolder::spawn();
    let conv_id = "bbbb2222-2222-4222-8222-222222222222";
    write_agy_transcript(&agy_home, conv_id);
    holder.hold(&agy_home.join("presence").join(format!("{conv_id}.lock")));

    let mut screens = HashMap::new();
    screens.insert(
        "t-agy".to_owned(),
        agy_screen_fixture("permission_command.txt"),
    );

    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-agy-ro".to_owned(),
        terminals: Mutex::new(vec![json!({
            "address": "t-agy",
            "state": "live",
            "pid": holder.pid(),
            "created_ms": 1700000000001u64,
            "cwd": "/work/app",
            "cols": 80,
            "rows": 24,
            "screen": "exact",
            "argv": ["agy"],
            "reported": true,
            "foreground": { "pid": holder.pid(), "name": "agy", "cwd": "/work/app" },
            "status": { "state": "blocked", "app": "antigravity" },
            "status_ms": 1700000001000u64,
            "turn": 2
        })]),
        screens: Mutex::new(screens),
        sent_texts: Mutex::new(Vec::new()),
        sent_keys: Mutex::new(Vec::new()),
    });
    let core_handle = spawn_mock_core(core_socket.clone(), Arc::clone(&mock_core)).await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    // Daemon disallows remote writes -> trusted Relay device is view-only.
    let rpc_state = build_rpc_state(state_dir, core_socket, agy_home, false);
    let env_id = rpc_state.environment_id();
    let relay_caller = trusted_relay_caller(&rpc_state.access, "view-only-phone");
    let (client, dispatch) = spawn_rpc_pair(Arc::clone(&rpc_state), relay_caller);

    // View-only device can open Channel and read the emitted PermissionEntry.
    let mut call = client
        .open_call(METHOD_CONVERSATIONS_CHANNEL, RpcCallOptions::default())
        .unwrap();
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(ConversationTerminalRef {
                environment_id: env_id.clone(),
                core_id: "core-agy-ro".to_owned(),
                address: "t-agy".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::Opened(_)) if resp.id == 1 => Some(()),
        _ => None,
    })
    .await;
    let perm = recv_permission_entry(&mut call, 1).await;
    assert_eq!(perm.question, "Run this command?");

    // AnswerQuestion is rejected with Forbidden and sends ZERO keys.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Answer(AnswerQuestion {
            seq: 1,
            entry: perm.id,
            keys: vec!["1".to_owned()],
        })),
    })
    .await
    .unwrap();
    recv_matching(&mut call, |resp| match resp.payload {
        Some(channel_response::Payload::AnswerFailed(ev))
            if resp.id == 1
                && ev.seq == 1
                && ev.reason == AnswerFailureReason::Forbidden as i32 =>
        {
            Some(())
        }
        _ => None,
    })
    .await;

    // InboxService/ReplyInbox is also rejected with PermissionDenied (control_denied), ZERO keys.
    let reply_req = ReplyInboxRequest {
        request: Some(AgentRequest {
            reference: Some(AgentTerminalRef {
                environment_id: env_id,
                core_id: "core-agy-ro".to_owned(),
                address: "t-agy".to_owned(),
            }),
            created_at: 1700000000001,
            turn: 2,
            blocked_at: 1700000001000,
        }),
        input: Some(InboxQuickReplyInput {
            kind: InboxQuickReplyInputKind::Key as i32,
            value: "1".to_owned(),
            keys: Vec::new(),
        }),
    };
    let err = client
        .unary_bytes(
            METHOD_INBOX_REPLY,
            reply_req.encode_to_vec(),
            RpcCallOptions::default(),
        )
        .await
        .expect_err("view-only Relay caller must be refused on ReplyInbox");
    match err {
        RpcError::Status {
            status,
            domain_code,
            ..
        } => {
            assert_eq!(status, StatusCode::PermissionDenied as i32);
            assert_eq!(domain_code, DOMAIN_CODE_CONTROL_DENIED);
        }
        other => panic!("expected RpcError::Status, got {other:?}"),
    }
    assert!(mock_core.sent_keys.lock().await.is_empty());

    drop(call);
    dispatch.abort();
    core_handle.abort();
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn agy_inbox_reply_verifies_screen_enforces_first_answer_wins_and_rejects_closed_prompt() {
    let root = temp_dir("sigo-agy-perm-inbox");
    let state_dir = root.join("state");
    let agy_home = root.join("agy-home");
    fs::create_dir_all(&state_dir).unwrap();
    fs::create_dir_all(&agy_home).unwrap();

    let mut holder = FileHolder::spawn();
    let conv_id = "cccc3333-3333-4333-8333-333333333333";
    write_agy_transcript(&agy_home, conv_id);
    holder.hold(&agy_home.join("presence").join(format!("{conv_id}.lock")));

    let mut screens = HashMap::new();
    screens.insert(
        "t-agy".to_owned(),
        agy_screen_fixture("permission_command.txt"),
    );

    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-agy-inbox".to_owned(),
        terminals: Mutex::new(vec![json!({
            "address": "t-agy",
            "state": "live",
            "pid": holder.pid(),
            "created_ms": 1700000000001u64,
            "cwd": "/work/app",
            "cols": 80,
            "rows": 24,
            "screen": "exact",
            "argv": ["agy"],
            "reported": true,
            "foreground": { "pid": holder.pid(), "name": "agy", "cwd": "/work/app" },
            "status": { "state": "blocked", "app": "antigravity" },
            "status_ms": 1700000001000u64,
            "turn": 2
        })]),
        screens: Mutex::new(screens),
        sent_texts: Mutex::new(Vec::new()),
        sent_keys: Mutex::new(Vec::new()),
    });
    let core_handle = spawn_mock_core(core_socket.clone(), Arc::clone(&mock_core)).await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    let rpc_state = build_rpc_state(state_dir, core_socket, agy_home, true);
    let env_id = rpc_state.environment_id();
    let (client, dispatch) = spawn_rpc_pair(Arc::clone(&rpc_state), local_owner_caller());

    // 1. GetInbox projects the blocked agy terminal with its screen-parsed permission command,
    //    numbered options, and active InboxRequest (SIGO-1036).
    let raw_inbox = client
        .unary_bytes(
            METHOD_INBOX_GET,
            GetInboxRequest {}.encode_to_vec(),
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let inbox_resp = GetInboxResponse::decode(raw_inbox.as_slice()).unwrap();
    let inbox = inbox_resp.inbox.expect("inbox snapshot");
    let agy_entry = inbox
        .entries
        .iter()
        .find(|e| e.reference.as_ref().is_some_and(|r| r.address == "t-agy"))
        .expect("agy inbox entry");
    assert_eq!(agy_entry.agent, "antigravity");
    assert_eq!(agy_entry.kind, "permission");
    assert!(agy_entry.has_message);
    assert_eq!(agy_entry.message, "Run this command?");
    let inbox_perm = agy_entry
        .permission
        .as_ref()
        .expect("agy inbox entry must include parsed permission prompt");
    assert_eq!(inbox_perm.question, "Run this command?");
    assert_eq!(inbox_perm.command.as_deref(), Some("touch probe.txt"));
    assert_eq!(inbox_perm.escape.as_deref(), Some("Cancel"));
    let inbox_opts: Vec<(&str, &str)> = inbox_perm
        .options
        .iter()
        .map(|o| (o.key.as_str(), o.text.as_str()))
        .collect();
    assert_eq!(
        inbox_opts,
        vec![
            ("1", "Yes, run command"),
            (
                "2",
                "Yes, and always allow in this conversation for commands that start with 'touch'"
            ),
            (
                "3",
                "Yes, and always allow for commands that start with 'touch' (Persist to settings.json)"
            ),
            ("4", "No, cancel"),
        ]
    );
    let req = agy_entry.request.clone().expect("blocked request");
    assert_eq!(req.turn, 2);
    assert_eq!(req.blocked_at, 1700000001000);

    // 1b. PreviewInbox also returns the parsed permission command and options.
    let raw_preview = client
        .unary_bytes(
            METHOD_INBOX_PREVIEW,
            PreviewInboxRequest {
                request: Some(req.clone()),
            }
            .encode_to_vec(),
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let preview_resp = PreviewInboxResponse::decode(raw_preview.as_slice()).unwrap();
    assert_eq!(preview_resp.status, InboxRequestStatus::Current as i32);
    let preview_perm = preview_resp
        .permission
        .as_ref()
        .expect("PreviewInbox must include parsed agy permission prompt");
    assert_eq!(preview_perm.command.as_deref(), Some("touch probe.txt"));
    assert_eq!(preview_perm.options.len(), 4);

    // 2. ReplyInbox sends exact digit key `"4"` while the permission box is open on screen.
    let reply_bytes = client
        .unary_bytes(
            METHOD_INBOX_REPLY,
            ReplyInboxRequest {
                request: Some(req.clone()),
                input: Some(InboxQuickReplyInput {
                    kind: InboxQuickReplyInputKind::Key as i32,
                    value: "4".to_owned(),
                    keys: Vec::new(),
                }),
            }
            .encode_to_vec(),
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let reply_resp = ReplyInboxResponse::decode(reply_bytes.as_slice()).unwrap();
    assert_eq!(reply_resp.status, InboxRequestStatus::Sent as i32);
    assert_eq!(
        mock_core.sent_keys.lock().await.as_slice(),
        [("t-agy".to_owned(), vec!["4".to_owned()])]
    );

    // 3. First answer wins: a second ReplyInbox for the same request returns Handled (zero keys).
    let second_bytes = client
        .unary_bytes(
            METHOD_INBOX_REPLY,
            ReplyInboxRequest {
                request: Some(req),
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
    let second_resp = ReplyInboxResponse::decode(second_bytes.as_slice()).unwrap();
    assert_eq!(second_resp.status, InboxRequestStatus::Handled as i32);
    assert!(second_resp.handler.is_some());
    assert_eq!(mock_core.sent_keys.lock().await.len(), 1);

    // 4. For a new blocked request whose screen already closed (`normal.txt`), ReplyInbox re-reads
    //    the screen and rejects cleanly with Handled and ZERO keys.
    mock_core.sent_keys.lock().await.clear();
    mock_core.terminals.lock().await[0]["turn"] = json!(3);
    mock_core.terminals.lock().await[0]["status_ms"] = json!(1700000002000u64);
    mock_core
        .screens
        .lock()
        .await
        .insert("t-agy".to_owned(), agy_screen_fixture("normal.txt"));

    let closed_bytes = client
        .unary_bytes(
            METHOD_INBOX_REPLY,
            ReplyInboxRequest {
                request: Some(AgentRequest {
                    reference: Some(AgentTerminalRef {
                        environment_id: env_id,
                        core_id: "core-agy-inbox".to_owned(),
                        address: "t-agy".to_owned(),
                    }),
                    created_at: 1700000000001,
                    turn: 3,
                    blocked_at: 1700000002000,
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
    let closed_resp = ReplyInboxResponse::decode(closed_bytes.as_slice()).unwrap();
    assert_eq!(closed_resp.status, InboxRequestStatus::Handled as i32);
    assert!(mock_core.sent_keys.lock().await.is_empty());

    dispatch.abort();
    core_handle.abort();
    let _ = fs::remove_dir_all(&root);
}
