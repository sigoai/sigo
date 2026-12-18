//! Channel integration tests for Codex process-based rollout discovery, newest-rollout selection,
//! `/new` rollout switching, `--no-daemon` pre-prompt `NotStarted`, and default daemon mode
//! `UnavailableReason::CodexDaemonMode` (ADR-0086, SIGO-1034).

use std::fs;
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
    ChannelRequest, ChannelResponse, CloseConversation, ConversationTerminalRef, MessageKind,
    OpenConversation, UnavailableReason, channel_request, channel_response, conversation_entry,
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

/// Real child process that holds open file descriptors to any rollout paths written on stdin,
/// keeping previously opened descriptors open to simulate Codex `--no-daemon` across `/new`.
struct RolloutHolder {
    child: Child,
    stdin: ChildStdin,
    stdout: StdBufReader<ChildStdout>,
}

impl RolloutHolder {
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
            .expect("spawn python3 rollout holder");
        let stdin = child.stdin.take().expect("holder stdin");
        let stdout_pipe = child.stdout.take().expect("holder stdout");
        let mut stdout = StdBufReader::new(stdout_pipe);
        let mut line = String::new();
        stdout.read_line(&mut line).expect("read READY");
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

    fn open_rollout(&mut self, path: &Path) {
        writeln!(self.stdin, "{}", path.display()).expect("write rollout path");
        self.stdin.flush().expect("flush rollout path");
        let mut line = String::new();
        self.stdout.read_line(&mut line).expect("read OPENED");
        assert_eq!(line.trim(), "OPENED");
    }
}

impl Drop for RolloutHolder {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn write_rollout(path: &Path, session_id: &str, cli_version: &str, user_text: &str) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(
        path,
        format!(
            "{}\n{}\n",
            json!({
                "type": "session_meta",
                "payload": {
                    "id": session_id,
                    "cwd": "/work/app",
                    "cli_version": cli_version
                }
            }),
            json!({
                "type": "event_msg",
                "payload": {
                    "type": "item_completed",
                    "item": {
                        "type": "UserMessage",
                        "id": format!("u-{session_id}"),
                        "content": [{ "type": "text", "text": user_text }]
                    }
                }
            }),
        ),
    )
    .unwrap();
}

struct MockCoreState {
    core_id: String,
    terminals: Mutex<Vec<Value>>,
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
    codex_home: PathBuf,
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
            "env-codex-test".to_owned(),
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
        "env-codex-test".to_owned(),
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
        .with_adapter(Arc::new(CodexAdapter::with_codex_home(codex_home)));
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
                RuntimeSupervisorConfig::from_env(state_dir, "env-codex-test".to_owned()),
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

#[tokio::test]
async fn codex_resolves_newest_open_rollout_tracks_new_and_reports_daemon_mode() {
    let root = temp_dir("sigo-conv-codex");
    let state_dir = root.join("state");
    let codex_home = root.join("codex-home");
    let sessions_day = codex_home.join("sessions/2026/12/17");
    let reports_dir = state_dir.join("codex-chat");
    fs::create_dir_all(&sessions_day).unwrap();
    fs::create_dir_all(&reports_dir).unwrap();

    // Seed three rollouts with distinct timestamps under CODEX_HOME/sessions.
    let session_old = "019b0000-0000-7000-8000-000000000001";
    let session_mid = "019b0000-0000-7000-8000-000000000002";
    let session_after_new = "019b0000-0000-7000-8000-000000000003";
    let session_unstarted = "019b0000-0000-7000-8000-000000000004";
    let session_old_version = "019b0000-0000-7000-8000-000000000005";

    let rollout_old = sessions_day.join(format!("rollout-2026-12-17T10-00-00-{session_old}.jsonl"));
    let rollout_mid = sessions_day.join(format!("rollout-2026-12-17T10-05-00-{session_mid}.jsonl"));
    let rollout_after_new = sessions_day.join(format!(
        "rollout-2026-12-17T10-10-00-{session_after_new}.jsonl"
    ));
    let rollout_unstarted = sessions_day.join(format!(
        "rollout-2026-12-17T10-15-00-{session_unstarted}.jsonl"
    ));
    let rollout_old_version = sessions_day.join(format!(
        "rollout-2026-12-17T10-20-00-{session_old_version}.jsonl"
    ));

    write_rollout(&rollout_old, session_old, "0.177.4", "Old prompt");
    write_rollout(&rollout_mid, session_mid, "0.177.4", "Current prompt");
    write_rollout(
        &rollout_after_new,
        session_after_new,
        "0.177.4",
        "After /new prompt",
    );
    write_rollout(
        &rollout_unstarted,
        session_unstarted,
        "0.177.4",
        "First prompt",
    );
    write_rollout(
        &rollout_old_version,
        session_old_version,
        "0.173.9",
        "Too old version",
    );

    // 1. Hand-typed `codex --no-daemon` holding BOTH old and mid rollouts open (no sigo.codex-chat label).
    let mut multi_holder = RolloutHolder::spawn();
    multi_holder.open_rollout(&rollout_old);
    multi_holder.open_rollout(&rollout_mid);

    // 2. Hand-typed `codex --no-daemon` before its first prompt (holds 0 rollouts initially).
    let mut pre_prompt_holder = RolloutHolder::spawn();

    // 3. Hand-typed default daemon-mode `codex` (holds 0 rollouts, argv lacks `--no-daemon`).
    let daemon_mode_holder = RolloutHolder::spawn();

    // 4. Sigo-launched Codex with `sigo.codex-chat` permission hook label + open rollout.
    let perm_token = "019b0000-0000-7000-8000-000000000099";
    fs::write(
        reports_dir.join(format!("{perm_token}.permission.json")),
        serde_json::to_string(&json!({
            "hook_event_name": "PermissionRequest",
            "session_id": session_mid,
            "tool_name": "Bash",
            "tool_input": { "command": "cargo test", "description": "Run tests" }
        }))
        .unwrap(),
    )
    .unwrap();

    // 5. Codex running an unsupported older version (`0.173.9`).
    let mut old_ver_holder = RolloutHolder::spawn();
    old_ver_holder.open_rollout(&rollout_old_version);

    let core_socket = root.join("mock-core.sock");
    let mock_core = Arc::new(MockCoreState {
        core_id: "core-codex-1".to_owned(),
        terminals: Mutex::new(vec![
            json!({
                "address": "t-multi",
                "state": "live",
                "pid": multi_holder.pid(),
                "created_ms": 1700000000100u64,
                "cwd": "/work/app",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["codex", "--no-daemon"],
                "labels": {},
                "foreground": {
                    "pid": multi_holder.pid(),
                    "name": "codex",
                    "argv": ["codex", "--no-daemon"],
                    "cwd": "/work/app"
                },
                "status": { "state": "idle", "app": "codex" }
            }),
            json!({
                "address": "t-pre-prompt",
                "state": "live",
                "pid": pre_prompt_holder.pid(),
                "created_ms": 1700000000101u64,
                "cwd": "/work/app",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["codex", "--no-daemon"],
                "labels": {},
                "foreground": {
                    "pid": pre_prompt_holder.pid(),
                    "name": "codex",
                    "argv": ["codex", "--no-daemon"],
                    "cwd": "/work/app"
                },
                "status": { "state": "idle", "app": "codex" }
            }),
            json!({
                "address": "t-daemon-mode",
                "state": "live",
                "pid": daemon_mode_holder.pid(),
                "created_ms": 1700000000102u64,
                "cwd": "/work/app",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["codex"],
                "labels": {},
                "foreground": {
                    "pid": daemon_mode_holder.pid(),
                    "name": "codex",
                    "argv": ["codex"],
                    "cwd": "/work/app"
                },
                "status": { "state": "idle", "app": "codex" }
            }),
            json!({
                "address": "t-hooked",
                "state": "live",
                "pid": multi_holder.pid(),
                "created_ms": 1700000000103u64,
                "cwd": "/work/app",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["codex", "--no-daemon", "-c", "check_for_update_on_startup=false"],
                "labels": { "sigo.codex-chat": perm_token },
                "foreground": {
                    "pid": multi_holder.pid(),
                    "name": "codex",
                    "argv": ["codex", "--no-daemon", "-c", "check_for_update_on_startup=false"],
                    "cwd": "/work/app"
                },
                "status": { "state": "blocked", "app": "codex" }
            }),
            json!({
                "address": "t-old-version",
                "state": "live",
                "pid": old_ver_holder.pid(),
                "created_ms": 1700000000104u64,
                "cwd": "/work/app",
                "cols": 80,
                "rows": 24,
                "screen": "exact",
                "argv": ["codex", "--no-daemon"],
                "labels": {},
                "foreground": {
                    "pid": old_ver_holder.pid(),
                    "name": "codex",
                    "argv": ["codex", "--no-daemon"],
                    "cwd": "/work/app"
                },
                "status": { "state": "idle", "app": "codex" }
            }),
        ]),
    });
    let core_handle = spawn_mock_core(core_socket.clone(), Arc::clone(&mock_core)).await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    let rpc_state = build_rpc_state(state_dir.clone(), core_socket, codex_home);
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

    let open_ref = |address: &str| ConversationTerminalRef {
        environment_id: env_id.clone(),
        core_id: "core-codex-1".to_owned(),
        address: address.to_owned(),
    };

    // Case 1: Multiple open rollouts -> picks the NEWEST rollout (`session_mid`), never `session_old`.
    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(open_ref("t-multi")),
            resume: None,
        })),
    })
    .await
    .unwrap();
    let opened = recv_response(&mut call).await.unwrap();
    assert_eq!(opened.id, 1);
    match opened.payload {
        Some(channel_response::Payload::Opened(ev)) => {
            assert_eq!(ev.conversation_id, session_mid);
            assert_eq!(ev.entries.len(), 1);
            assert!(matches!(
                ev.entries[0].kind,
                Some(conversation_entry::Kind::Message(ref m)) if m.text == "Current prompt"
            ));
        }
        other => panic!("expected Opened for newest rollout, got {other:?}"),
    }

    // Case 2: Sigo-launched Codex with `sigo.codex-chat` label still reads PermissionRequest hook.
    call.send_request(&ChannelRequest {
        id: 2,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(open_ref("t-hooked")),
            resume: None,
        })),
    })
    .await
    .unwrap();
    let hooked = recv_response(&mut call).await.unwrap();
    assert_eq!(hooked.id, 2);
    match hooked.payload {
        Some(channel_response::Payload::Opened(ev)) => {
            assert_eq!(ev.conversation_id, session_mid);
            assert_eq!(ev.entries.len(), 2);
            assert!(matches!(
                ev.entries[1].kind,
                Some(conversation_entry::Kind::Permission(ref p)) if p.question == "Run tests"
            ));
        }
        other => panic!("expected Opened with PermissionRequest hook, got {other:?}"),
    }
    call.send_request(&ChannelRequest {
        id: 2,
        payload: Some(channel_request::Payload::Close(CloseConversation {})),
    })
    .await
    .unwrap();

    // Case 3: `/new` opens a newer rollout in the same `--no-daemon` process (old fds stay open) ->
    // Channel emits `NewConversation` marker and streams entries from the new rollout!
    multi_holder.open_rollout(&rollout_after_new);
    let mut saw_new_conv = false;
    let mut saw_new_prompt = false;
    for _ in 0..4 {
        let ev = recv_response(&mut call).await.unwrap();
        assert_eq!(ev.id, 1);
        if let Some(channel_response::Payload::Entries(entries)) = ev.payload {
            for entry in entries.entries {
                if let Some(conversation_entry::Kind::Message(m)) = entry.kind {
                    if m.kind == MessageKind::NewConversation as i32 {
                        saw_new_conv = true;
                    } else if m.text == "After /new prompt" {
                        saw_new_prompt = true;
                    }
                }
            }
        }
        if saw_new_conv && saw_new_prompt {
            break;
        }
    }
    assert!(saw_new_conv, "expected NewConversation marker after /new");
    assert!(
        saw_new_prompt,
        "expected entries from newer rollout after /new"
    );

    // Case 4: `--no-daemon` before first prompt -> `NotStarted`, then opens once rollout is created.
    call.send_request(&ChannelRequest {
        id: 3,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(open_ref("t-pre-prompt")),
            resume: None,
        })),
    })
    .await
    .unwrap();
    let not_started = recv_response(&mut call).await.unwrap();
    assert_eq!(not_started.id, 3);
    assert!(
        matches!(
            not_started.payload,
            Some(channel_response::Payload::NotStarted(_))
        ),
        "expected NotStarted before first prompt, got {:?}",
        not_started.payload
    );

    pre_prompt_holder.open_rollout(&rollout_unstarted);
    let started = recv_response(&mut call).await.unwrap();
    assert_eq!(started.id, 3);
    match started.payload {
        Some(channel_response::Payload::Opened(ev)) => {
            assert_eq!(ev.conversation_id, session_unstarted);
            assert!(matches!(
                ev.entries[0].kind,
                Some(conversation_entry::Kind::Message(ref m)) if m.text == "First prompt"
            ));
        }
        other => panic!("expected Opened once first prompt rollout opened, got {other:?}"),
    }

    // Case 5: Default daemon mode (`argv: ["codex"]`, no open rollout) -> `CodexDaemonMode`, NEVER guesses.
    call.send_request(&ChannelRequest {
        id: 4,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(open_ref("t-daemon-mode")),
            resume: None,
        })),
    })
    .await
    .unwrap();
    let daemon_mode = recv_response(&mut call).await.unwrap();
    assert_eq!(daemon_mode.id, 4);
    assert!(
        matches!(
            daemon_mode.payload,
            Some(channel_response::Payload::Unavailable(ref u))
                if u.reason == UnavailableReason::CodexDaemonMode as i32
        ),
        "expected UnavailableReason::CodexDaemonMode, got {:?}",
        daemon_mode.payload
    );

    // Case 6: Out-of-range version -> `UnsupportedAgentVersion`.
    call.send_request(&ChannelRequest {
        id: 5,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(open_ref("t-old-version")),
            resume: None,
        })),
    })
    .await
    .unwrap();
    let old_ver = recv_response(&mut call).await.unwrap();
    assert_eq!(old_ver.id, 5);
    assert!(
        matches!(
            old_ver.payload,
            Some(channel_response::Payload::Unavailable(ref u))
                if u.reason == UnavailableReason::UnsupportedAgentVersion as i32
        ),
        "expected UnavailableReason::UnsupportedAgentVersion, got {:?}",
        old_ver.payload
    );

    call.send_request(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Close(CloseConversation {})),
    })
    .await
    .unwrap();
    call.send_request(&ChannelRequest {
        id: 3,
        payload: Some(channel_request::Payload::Close(CloseConversation {})),
    })
    .await
    .unwrap();
    call.close_requests();
    let _ = recv_response(&mut call).await;
    dispatch.abort();
    core_handle.abort();
    let _ = fs::remove_dir_all(&root);
}
