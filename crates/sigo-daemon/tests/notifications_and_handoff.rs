//! Black-box integration tests for SIGO-862: Push notifications (Expo, Service push gateway,
//! E2E AES-256-GCM sealing + tails, Remind-later expiry re-push, Done-when-away suppression,
//! BotPushSource hook for SIGO-867) and Desktop handoff (`ReportHandoffFocus`,
//! `ReportHandoffPresence`, dwell, return, device-open clear, caller ACLs).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_daemon::access::AccessManager;
use sigo_daemon::access::SessionCaller;
use sigo_daemon::agents::inbox_service::InboxService;
use sigo_daemon::agents::inbox_store::InboxMarksStore;
use sigo_daemon::agents::projection::AgentProjectionManager;
use sigo_daemon::core_probe::CoreConfig;
use sigo_daemon::notifications::crypto::{
    BotPushCategory, BotPushOption, PushPlatform, push_associated_data,
};
use sigo_daemon::notifications::handoff::{DesktopHandoffTracker, HANDOFF_DWELL_MS};
use sigo_daemon::notifications::store::{LiveActivityKeyInput, PushRegistrationInput};
use sigo_daemon::notifications::transport::{BotLiveActivitySummary, PushTransportConfig};
use sigo_daemon::notifications::{BotPushAlert, BotPushSource, NotificationsManager};
use sigo_daemon::peer::PeerCredentials;
use sigo_daemon::relay_link::RelayState;
use sigo_daemon::rpc_router::DaemonRouter;
use sigo_daemon::rpc_server::DaemonRpcState;
use sigo_daemon::streams::TerminalStreamManager;
use sigo_daemon::supervisor::SupervisionRegistry;
use sigo_protocol::environment::v1::CoreSourceKind;
use sigo_protocol::notifications::v1::{
    HandoffTerminalTarget, InboxOpenStatus, NotificationsServiceClient, OpenInboxFromPushRequest,
    PushDeliveryState, PushPlatform as ProtoPushPlatform, RegisterPushRequest,
    ReportHandoffFocusRequest, ReportHandoffPresenceRequest, open_inbox_from_push_request,
};
use sigo_protocol::terminals::v1::{
    AgentState as ProtoAgentState, AgentTerminalRef, GetInboxRequest, InboxEntryIdentity,
    InboxMarkAction, InboxServiceClient, MarkInboxRequest,
};
use sigo_protocol::{DOMAIN_CODE_DEVICE_ONLY, DOMAIN_CODE_OWNER_ONLY};
use sigo_rpc::{RpcClient, RpcServer, StatusCode};
use sigo_service_client::signing::EnvironmentSigner;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, UnixListener, UnixStream};
use tokio::sync::{broadcast, watch};
use url::Url;
use uuid::Uuid;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        Uuid::new_v4()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

struct MockCore {
    socket_path: PathBuf,
    state: Arc<Mutex<MockCoreState>>,
    event_tx: broadcast::Sender<String>,
    task: tokio::task::JoinHandle<()>,
}

struct MockCoreState {
    seq: u64,
    terminals: Vec<Value>,
    screen_text: String,
}

impl MockCore {
    async fn start(root: &Path, initial_terminals: Vec<Value>, screen_text: &str) -> Self {
        let socket_path = root.join("hc.sock");
        let listener = UnixListener::bind(&socket_path).unwrap();
        let state = Arc::new(Mutex::new(MockCoreState {
            seq: 1,
            terminals: initial_terminals,
            screen_text: screen_text.to_owned(),
        }));
        let (event_tx, _) = broadcast::channel::<String>(64);
        let state_clone = Arc::clone(&state);
        let tx_clone = event_tx.clone();
        let task = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let st = Arc::clone(&state_clone);
                let mut rx = tx_clone.subscribe();
                tokio::spawn(async move {
                    let (read_half, mut write_half) = stream.into_split();
                    let mut reader = BufReader::new(read_half);
                    let mut line = String::new();
                    let mut subscribed = false;
                    loop {
                        line.clear();
                        tokio::select! {
                            read_res = reader.read_line(&mut line) => {
                                match read_res {
                                    Ok(0) | Err(_) => break,
                                    Ok(_) => {
                                        let Ok(req) = serde_json::from_str::<Value>(&line) else {
                                            continue;
                                        };
                                        let id = req.get("id").cloned().unwrap_or(Value::Null);
                                        let method = req.get("method").and_then(Value::as_str).unwrap_or("");
                                        let result = match method {
                                            "hello" => json!({ "core": { "id": "core-1", "name": "local" }, "generation": 1 }),
                                            "events.subscribe" => {
                                                subscribed = true;
                                                let g = st.lock().unwrap();
                                                json!({ "channel": null, "seq": g.seq, "terminals": g.terminals })
                                            }
                                            "machine.list" => json!({ "machines": [] }),
                                            "doc.get" => json!({ "name": "herdr-app", "version": 0, "value": null }),
                                            "terminal.list" => {
                                                let g = st.lock().unwrap();
                                                json!({ "terminals": g.terminals })
                                            }
                                            "terminal.get" => {
                                                let addr = req.pointer("/params/terminal").and_then(Value::as_str).unwrap_or("");
                                                let g = st.lock().unwrap();
                                                g.terminals
                                                    .iter()
                                                    .find(|t| t.get("address").and_then(Value::as_str) == Some(addr))
                                                    .cloned()
                                                    .unwrap_or(Value::Null)
                                            }
                                            "terminal.read" => {
                                                let g = st.lock().unwrap();
                                                json!({ "complete": true, "how": "screen", "text": g.screen_text })
                                            }
                                            _ => json!({}),
                                        };
                                        let reply = format!("{}\n", json!({ "jsonrpc": "2.0", "id": id, "result": result }));
                                        if write_half.write_all(reply.as_bytes()).await.is_err() {
                                            break;
                                        }
                                    }
                                }
                            }
                            ev = rx.recv(), if subscribed => {
                                if let Ok(frame) = ev
                                    && write_half.write_all(frame.as_bytes()).await.is_err()
                                {
                                    break;
                                }
                            }
                        }
                    }
                });
            }
        });
        Self {
            socket_path,
            state,
            event_tx,
            task,
        }
    }

    fn emit_status_update(&self, terminal: Value) {
        let addr = terminal
            .get("address")
            .and_then(Value::as_str)
            .unwrap()
            .to_owned();
        let seq = {
            let mut g = self.state.lock().unwrap();
            g.seq += 1;
            if let Some(existing) = g
                .terminals
                .iter_mut()
                .find(|t| t.get("address").and_then(Value::as_str) == Some(&addr))
            {
                *existing = terminal.clone();
            } else {
                g.terminals.push(terminal.clone());
            }
            g.seq
        };
        let notif = json!({
            "jsonrpc": "2.0",
            "method": "event",
            "params": {
                "seq": seq,
                "type": "status",
                "terminal": addr,
                "data": terminal,
            }
        });
        let _ = self.event_tx.send(format!("{notif}\n"));
    }
}

impl Drop for MockCore {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[derive(Debug, Clone)]
struct RecordedHttpRequest {
    method: String,
    path: String,
    auth: Option<String>,
    body: String,
}

type MockHttpHandler = Arc<dyn Fn(&RecordedHttpRequest) -> (u16, String) + Send + Sync>;

async fn start_mock_http_server(
    handler: MockHttpHandler,
) -> (
    Url,
    Arc<Mutex<Vec<RecordedHttpRequest>>>,
    tokio::task::JoinHandle<()>,
) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let recorded = Arc::new(Mutex::new(Vec::new()));
    let rec_clone = Arc::clone(&recorded);
    let task = tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let rec = Arc::clone(&rec_clone);
            let h = Arc::clone(&handler);
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut tmp = [0u8; 4096];
                let mut header_end = None;
                let mut content_length = 0usize;
                loop {
                    let Ok(n) = stream.read(&mut tmp).await else {
                        return;
                    };
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                    if header_end.is_none()
                        && let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n")
                    {
                        header_end = Some(pos + 4);
                        let headers_str = String::from_utf8_lossy(&buf[..pos]);
                        for line in headers_str.lines() {
                            if let Some((k, v)) = line.split_once(':')
                                && k.trim().eq_ignore_ascii_case("content-length")
                            {
                                content_length = v.trim().parse().unwrap_or(0);
                            }
                        }
                    }
                    if let Some(end) = header_end
                        && buf.len() >= end + content_length
                    {
                        break;
                    }
                }
                let Some(end) = header_end else {
                    return;
                };
                let head = String::from_utf8_lossy(&buf[..end - 4]).into_owned();
                let body =
                    String::from_utf8_lossy(&buf[end..(end + content_length).min(buf.len())])
                        .into_owned();
                let mut lines = head.lines();
                let first = lines.next().unwrap_or("");
                let mut parts = first.split_whitespace();
                let method = parts.next().unwrap_or("").to_owned();
                let path = parts.next().unwrap_or("").to_owned();
                let mut auth = None;
                for line in lines {
                    if let Some((k, v)) = line.split_once(':')
                        && k.trim().eq_ignore_ascii_case("authorization")
                    {
                        auth = Some(v.trim().to_owned());
                    }
                }
                let req = RecordedHttpRequest {
                    method,
                    path,
                    auth,
                    body,
                };
                let (status, resp_body) = h(&req);
                rec.lock().unwrap().push(req);
                let resp = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                    resp_body.len()
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            });
        }
    });
    (
        Url::parse(&format!("http://127.0.0.1:{}", addr.port())).unwrap(),
        recorded,
        task,
    )
}

fn decrypt_sealed(key_bytes: &[u8; 32], registration: &str, sealed_b64: &str) -> Value {
    let packet = STANDARD.decode(sealed_b64).unwrap();
    let iv: [u8; 12] = packet[..12].try_into().unwrap();
    let mut ct_tag = packet[12..].to_vec();
    let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key_bytes).unwrap());
    let plain = key
        .open_in_place(
            Nonce::assume_unique_for_key(iv),
            Aad::from(push_associated_data(registration).as_bytes()),
            &mut ct_tag,
        )
        .unwrap();
    serde_json::from_slice(plain).unwrap()
}

fn seed_trusted_device(state_dir: &Path, device_id: &str) {
    let conn = Connection::open(state_dir.join("access.sqlite")).unwrap();
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS devices (
           id TEXT PRIMARY KEY,
           name TEXT,
           kind TEXT,
           added_via TEXT NOT NULL DEFAULT 'grant',
           added_at INTEGER,
           last_active_at INTEGER,
           confirmed INTEGER NOT NULL DEFAULT 1
         );",
    )
    .unwrap();
    conn.execute(
        "INSERT OR REPLACE INTO devices (id, name, kind, added_via, added_at, confirmed)
         VALUES (?1, 'Test Phone', 'phone', 'account', ?2, 1)",
        params![device_id, now_ms() as i64],
    )
    .unwrap();
}

fn seed_linked_environment(state_dir: &Path, env_id: &str, service_origin: &str) {
    let signer = EnvironmentSigner::generate().unwrap();
    let conn = Connection::open(state_dir.join("environment.sqlite")).unwrap();
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS environment (
           singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
           id TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS relay_identity (
           singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
           secret BLOB NOT NULL,
           public TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS account_link (
           singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
           service TEXT NOT NULL,
           account_id TEXT NOT NULL,
           account_name TEXT,
           linked_at INTEGER NOT NULL,
           unlinked_at INTEGER
         );",
    )
    .unwrap();
    conn.execute(
        "INSERT OR REPLACE INTO environment (singleton, id) VALUES (1, ?1)",
        params![env_id],
    )
    .unwrap();
    conn.execute(
        "INSERT OR REPLACE INTO relay_identity (singleton, secret, public) VALUES (1, ?1, ?2)",
        params![signer.pkcs8_der().expose_secret(), signer.public_key_b64u()],
    )
    .unwrap();
    conn.execute(
        "INSERT OR REPLACE INTO account_link (singleton, service, account_id, account_name, linked_at, unlinked_at)
         VALUES (1, ?1, 'acct-1', 'Ada', ?2, NULL)",
        params![service_origin, now_ms() as i64],
    )
    .unwrap();
}

fn build_rpc_state(
    state_dir: &Path,
    core_socket: PathBuf,
    transport_config: PushTransportConfig,
    snooze_ms: u64,
    dwell_ms: u64,
) -> Arc<DaemonRpcState> {
    let core_config = CoreConfig {
        source: CoreSourceKind::Explicit,
        sockets: vec![core_socket],
    };
    let supervision = SupervisionRegistry::new();
    let access = AccessManager::new(state_dir.to_path_buf());
    let streams = TerminalStreamManager::new(state_dir.to_path_buf(), core_config.clone());
    let env_id = streams.local_environment_id();
    let agents = AgentProjectionManager::new(
        state_dir.to_path_buf(),
        core_config.clone(),
        streams.clone(),
    );
    let marks = InboxMarksStore::with_options(
        state_dir,
        env_id.clone(),
        supervision.clone(),
        snooze_ms,
        Arc::new(sigo_types::time::SystemClock),
    );
    let handoff = DesktopHandoffTracker::new(env_id.clone(), agents.clone(), streams.clone());
    let _ = dwell_ms;
    let notifications = NotificationsManager::with_config(
        transport_config,
        state_dir.to_path_buf(),
        agents.clone(),
        marks.clone(),
        access.clone(),
        streams.clone(),
        handoff.clone(),
    );
    let inbox = InboxService::new(agents.clone(), marks);
    inbox.attach_handoff(handoff);
    inbox.attach_notifications(notifications.clone());
    let layout = sigo_daemon::layout::LayoutManager::new(streams.clone(), agents.clone());
    let terminal_directory = sigo_daemon::terminal_directory::TerminalDirectoryManager::new(
        streams.clone(),
        layout.clone(),
    );
    let worktree = sigo_daemon::worktree::WorktreeManager::new(
        state_dir.to_path_buf(),
        streams.clone(),
        agents.clone(),
        layout.clone(),
    );
    Arc::new(DaemonRpcState {
        state_dir: state_dir.to_path_buf(),
        app_version: "0.1.0".to_owned(),
        host: "cli".to_owned(),
        pid: 1,
        started_at_ms: 1000,
        features: vec!["inbox".to_owned(), "notifications".to_owned()],
        workbench_origin: "http://127.0.0.1:1".to_owned(),
        core_config,
        relay_state: RelayState::new(),
        supervision: supervision.clone(),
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
        workspace_replica: sigo_daemon::workspace_replica::WorkspaceReplicaManager::new(
            state_dir.to_path_buf(),
            None,
        ),
        runtime: sigo_daemon::runtime_supervisor::RuntimeSupervisor::new(
            sigo_daemon::runtime_supervisor::RuntimeSupervisorConfig::from_env(
                state_dir.to_path_buf(),
                env_id,
            ),
            supervision,
        ),
        restart_tx: None,
        allow_remote_writes: false,
        claude_home: sigo_daemon::conversations::rpc::resolve_claude_home(),
    })
}

async fn wait_for(timeout: Duration, mut pred: impl FnMut() -> bool) {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        if pred() {
            return;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for condition"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

#[tokio::test]
async fn direct_expo_push_remind_later_repush_and_handoff_lifecycle() {
    let root = temp_dir("sigo-notif-e2e");
    let state_dir = root.join("state");
    fs::create_dir_all(&state_dir).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&state_dir, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let device_id = "dev-phone-1";
    seed_trusted_device(&state_dir, device_id);

    let created_ms = now_ms().saturating_sub(60_000);
    let initial_working = json!({
        "address": "t1",
        "name": "private-agent",
        "state": "live",
        "reported": true,
        "created_ms": created_ms,
        "turn": 1,
        "status_ms": created_ms,
        "foreground": {},
        "status": { "state": "working", "title": "private-agent" }
    });
    let core = MockCore::start(
        &root,
        vec![initial_working],
        "screen-line: secret-diff +42\n",
    )
    .await;

    let ticket_counter = Arc::new(Mutex::new(0u64));
    let tc = Arc::clone(&ticket_counter);
    let (expo_origin, recorded, http_task) = start_mock_http_server(Arc::new(move |req| {
        if req.path.ends_with("/send") {
            let mut n = tc.lock().unwrap();
            *n += 1;
            (
                200,
                json!({ "data": { "status": "ok", "id": format!("tkt-{}", *n) } }).to_string(),
            )
        } else {
            (
                200,
                json!({
                    "data": {
                        "tkt-1": { "status": "ok" },
                        "tkt-2": { "status": "ok" }
                    }
                })
                .to_string(),
            )
        }
    }))
    .await;

    let rpc_state = build_rpc_state(
        &state_dir,
        core.socket_path.clone(),
        PushTransportConfig {
            state_dir: state_dir.clone(),
            expo_origin,
            expo_access_token: None,
            direct_expo: true,
        },
        250,
        HANDOFF_DWELL_MS,
    );

    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    rpc_state.agents.spawn(shutdown_rx.clone());
    let marks_task = rpc_state
        .inbox
        .marks()
        .spawn_loop(rpc_state.agents.clone(), shutdown_rx.clone());
    let notif_task = rpc_state.notifications.spawn_loop(shutdown_rx.clone());

    // Wait for initial snapshot from mock core.
    wait_for(Duration::from_secs(5), || {
        rpc_state.agents.current().is_some()
    })
    .await;
    // Lazy DB: notifications.sqlite must NOT exist before first push registration or mark!
    assert!(!state_dir.join("notifications.sqlite").exists());

    // Connect a Local owner RPC session.
    let (owner_srv_sock, owner_cli_sock) = UnixStream::pair().unwrap();
    let owner_srv_sess = MuxSession::open_local_unix(
        owner_srv_sock,
        SessionRole::Responder,
        SessionOptions::default(),
    )
    .unwrap();
    let owner_cli_sess = MuxSession::open_local_unix(
        owner_cli_sock,
        SessionRole::Initiator,
        SessionOptions::default(),
    )
    .unwrap();
    let owner_peer = PeerCredentials {
        uid: 501,
        pid: 100,
        start_time_us: 1,
        is_local_owner: true,
        origin: sigo_daemon::peer::PeerOrigin::UnixSocket,
    };
    let router = DaemonRouter::new(Arc::clone(&rpc_state));
    let owner_server = Arc::new(RpcServer::new(owner_srv_sess.clone()));
    let owner_caller = SessionCaller::Local(owner_peer);
    let owner_router = Arc::clone(&router);
    let owner_dispatch = tokio::spawn(async move {
        while let Some(stream) = owner_srv_sess.accept_stream().await {
            let (r, c, s) = (
                Arc::clone(&owner_router),
                owner_caller.clone(),
                Arc::clone(&owner_server),
            );
            tokio::spawn(async move {
                r.dispatch_stream(stream, &c, &s).await;
            });
        }
    });
    let owner_rpc = RpcClient::new(owner_cli_sess);
    let owner_notifications = NotificationsServiceClient::new(owner_rpc.clone());
    let owner_inbox = InboxServiceClient::new(owner_rpc);

    // Local owner calling RegisterPush must fail with device_only!
    let key_bytes = [9u8; 32];
    let key_b64 = STANDARD.encode(key_bytes);
    let reg_id = Uuid::new_v4().to_string();
    let err = owner_notifications
        .register_push(
            &RegisterPushRequest {
                registration: reg_id.clone(),
                encryption_key: key_b64.clone(),
                token: "ExpoPushToken[test-1]".to_owned(),
                platform: ProtoPushPlatform::Ios as i32,
                has_done_only_when_away: true,
                done_only_when_away: true,
                live_activity: None,
                gateway_credential: None,
            },
            Default::default(),
        )
        .await
        .unwrap_err();
    match err {
        sigo_rpc::RpcError::Status {
            status,
            domain_code,
            ..
        } => {
            assert_eq!(status, StatusCode::PermissionDenied as i32);
            assert_eq!(domain_code, DOMAIN_CODE_DEVICE_ONLY);
        }
        other => panic!("expected device_only, got {other:?}"),
    }

    // Register push as Trusted device directly through NotificationsManager (mirrors Relay caller).
    rpc_state
        .notifications
        .register_push(
            device_id,
            &PushRegistrationInput {
                registration: reg_id.clone(),
                encryption_key: key_b64.clone().into(),
                token: "ExpoPushToken[test-1]".to_owned().into(),
                platform: PushPlatform::Ios,
                done_only_when_away: true,
                live_activity: None,
                gateway_credential: None,
            },
        )
        .unwrap();

    // Emit live event transition to `blocked` with question & tail.
    let blocked_ms = now_ms();
    let env_id = rpc_state.agents.local_environment_id();
    core.emit_status_update(json!({
        "address": "t1",
        "name": "private-agent",
        "state": "live",
        "reported": true,
        "created_ms": created_ms,
        "turn": 1,
        "status_ms": blocked_ms,
        "foreground": {},
        "status": {
            "state": "blocked",
            "title": "private-agent",
            "kind": "question",
            "msg": "Force push secret-branch?"
        }
    }));

    // Wait for first encrypted push.
    wait_for(Duration::from_secs(5), || {
        recorded
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.path.ends_with("/send"))
            .count()
            >= 1
    })
    .await;

    let first_send = recorded
        .lock()
        .unwrap()
        .iter()
        .find(|r| r.path.ends_with("/send"))
        .unwrap()
        .body
        .clone();
    assert!(!first_send.contains("private-agent"));
    assert!(!first_send.contains("secret-branch"));
    assert!(!first_send.contains("secret-diff"));
    let first_json: Value = serde_json::from_str(&first_send).unwrap();
    assert_eq!(first_json["title"], "Sigo");
    assert_eq!(first_json["mutableContent"], true);
    assert_eq!(first_json["interruptionLevel"], "time-sensitive");
    assert_eq!(first_json["categoryId"], "sigo.request");
    let first_collapse = first_json["collapseId"].as_str().unwrap().to_owned();
    let decrypted = decrypt_sealed(
        &key_bytes,
        &reg_id,
        first_json["data"]["sealed"].as_str().unwrap(),
    );
    assert_eq!(decrypted["state"], "blocked");
    assert_eq!(decrypted["title"], "private-agent");
    assert_eq!(decrypted["message"], "Force push secret-branch?");
    assert_eq!(decrypted["tail"], json!(["screen-line: secret-diff +42"]));
    let delivery_id = decrypted["deliveryId"].as_str().unwrap().to_owned();

    // Wait for receipt check -> provider_accepted.
    wait_for(Duration::from_secs(5), || {
        recorded
            .lock()
            .unwrap()
            .iter()
            .any(|r| r.path.ends_with("/getReceipts"))
    })
    .await;

    // Snooze (Remind later) -> wait 250 ms expiry -> automatic follow-up push with SAME collapseId!
    let mark_resp = owner_inbox
        .mark_inbox(
            &MarkInboxRequest {
                action: InboxMarkAction::Snooze as i32,
                entry: Some(InboxEntryIdentity {
                    reference: Some(AgentTerminalRef {
                        environment_id: env_id.clone(),
                        core_id: "core-1".to_owned(),
                        address: "t1".to_owned(),
                    }),
                    has_created_at: true,
                    created_at: created_ms,
                    turn: 1,
                    state: ProtoAgentState::Blocked as i32,
                    has_since: true,
                    since: blocked_ms,
                }),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(mark_resp.marked);

    wait_for(Duration::from_secs(5), || {
        recorded
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.path.ends_with("/send"))
            .count()
            >= 2
    })
    .await;
    let second_send = recorded
        .lock()
        .unwrap()
        .iter()
        .filter(|r| r.path.ends_with("/send"))
        .nth(1)
        .unwrap()
        .body
        .clone();
    let second_json: Value = serde_json::from_str(&second_send).unwrap();
    assert_eq!(second_json["collapseId"], first_collapse);
    let second_decrypted = decrypt_sealed(
        &key_bytes,
        &reg_id,
        second_json["data"]["sealed"].as_str().unwrap(),
    );
    assert_ne!(second_decrypted["deliveryId"], delivery_id);

    // OpenInboxFromPush with deliveryId (device) -> CURRENT + provider_accepted + read_at set.
    let opened = rpc_state
        .notifications
        .open_inbox(Some(device_id), Some(&delivery_id), None)
        .await
        .unwrap();
    assert!(matches!(
        opened.resolution,
        sigo_daemon::agents::inbox::InboxResolution::Current(_)
    ));
    let del = opened.delivery.unwrap();
    assert_eq!(
        del.state,
        sigo_daemon::notifications::store::DeliveryState::ProviderAccepted
    );
    assert!(del.read_at.is_some());
    assert!(del.handled_at.is_none());

    // Local owner OpenInboxFromPush with terminal reference works via RPC.
    let owner_open = owner_notifications
        .open_inbox_from_push(
            &OpenInboxFromPushRequest {
                target: Some(open_inbox_from_push_request::Target::Terminal(
                    AgentTerminalRef {
                        environment_id: env_id.clone(),
                        core_id: "core-1".to_owned(),
                        address: "t1".to_owned(),
                    },
                )),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(owner_open.status, InboxOpenStatus::Current as i32);
    assert!(owner_open.delivery.is_none());

    // Desktop handoff: focus for > 30s then away -> handoff appears in GetInbox!
    let t_now = now_ms();
    let focus_resp = owner_notifications
        .report_handoff_focus(
            &ReportHandoffFocusRequest {
                terminal: Some(HandoffTerminalTarget {
                    core_id: "core-1".to_owned(),
                    address: "t1".to_owned(),
                }),
                since: t_now.saturating_sub(HANDOFF_DWELL_MS + 5_000),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(focus_resp.reported);
    let pres_resp = owner_notifications
        .report_handoff_presence(
            &ReportHandoffPresenceRequest {
                away: true,
                at: t_now,
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(pres_resp.reported);

    wait_for(Duration::from_secs(3), || {
        rpc_state.notifications.handoff().current().is_some()
    })
    .await;
    let inbox_resp = owner_inbox
        .get_inbox(&GetInboxRequest {}, Default::default())
        .await
        .unwrap();
    let handoff_proto = inbox_resp.inbox.unwrap().handoff.unwrap();
    assert_eq!(handoff_proto.title, "private-agent");
    assert_eq!(handoff_proto.reference.unwrap().address, "t1");

    // Returning to Desktop clears handoff AND suppresses `done` push for done_only_when_away=true.
    let _ = owner_notifications
        .report_handoff_presence(
            &ReportHandoffPresenceRequest {
                away: false,
                at: now_ms(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(rpc_state.notifications.handoff().current().is_none());
    let sends_before_done = recorded
        .lock()
        .unwrap()
        .iter()
        .filter(|r| r.path.ends_with("/send"))
        .count();
    core.emit_status_update(json!({
        "address": "t1",
        "name": "private-agent",
        "state": "live",
        "reported": true,
        "created_ms": created_ms,
        "turn": 1,
        "status_ms": now_ms(),
        "foreground": {},
        "status": { "state": "done", "title": "private-agent" }
    }));
    tokio::time::sleep(Duration::from_millis(250)).await;
    // The unread snooze-reminder alert may trigger a "Handled elsewhere" withdrawal,
    // but NO "done" alert may be sent while Desktop reports `away = false` (`done_only_when_away`).
    let sends_after_done: Vec<Value> = recorded
        .lock()
        .unwrap()
        .iter()
        .filter(|r| r.path.ends_with("/send"))
        .skip(sends_before_done)
        .map(|r| {
            let msg: Value = serde_json::from_str(&r.body).unwrap();
            decrypt_sealed(&key_bytes, &reg_id, msg["data"]["sealed"].as_str().unwrap())
        })
        .collect();
    assert!(
        !sends_after_done.iter().any(|c| c["state"] == "done"),
        "done_only_when_away must suppress Done push while user is active at Desktop: {sends_after_done:?}"
    );
    assert!(
        sends_after_done.iter().any(|c| c["state"] == "handled"),
        "transitioning out of blocked must withdraw unread reminder with state=handled"
    );
    let sends_before_bot = recorded
        .lock()
        .unwrap()
        .iter()
        .filter(|r| r.path.ends_with("/send"))
        .count();

    // Verify BotPushSource hook for Stage 9 (SIGO-867).
    struct StubBots {
        alerts: Mutex<Vec<BotPushAlert>>,
    }
    impl BotPushSource for StubBots {
        fn list_alerts(&self) -> Vec<BotPushAlert> {
            self.alerts.lock().unwrap().clone()
        }
        fn live_activity(&self) -> BotLiveActivitySummary {
            BotLiveActivitySummary {
                running: 1,
                waiting: 1,
                front_title: Some("Deploy Bot".to_owned()),
                front_message: Some("Approve deploy?".to_owned()),
                front_since: Some(now_ms()),
            }
        }
    }
    let stub_bots = Arc::new(StubBots {
        alerts: Mutex::new(vec![BotPushAlert {
            key: "bot:env:b1:c1:v1".to_owned(),
            category: BotPushCategory::Question,
            environment_id: env_id.clone(),
            bot_id: "b1".to_owned(),
            bot_name: "Deploy Bot".to_owned(),
            card_id: "c1".to_owned(),
            card_version: 1,
            task_id: None,
            task_number: None,
            title: "Deploy Bot".to_owned(),
            message: "Ship to staging?".to_owned(),
            tail: vec!["diff --stat".to_owned()],
            options: vec![BotPushOption {
                key: "1".to_owned(),
                label: "Yes".to_owned(),
            }],
            created_at: now_ms(),
            resolved: false,
        }]),
    });
    rpc_state
        .notifications
        .set_bot_push_source(Arc::clone(&stub_bots) as Arc<dyn BotPushSource>);
    rpc_state.notifications.notify_bots_changed();

    wait_for(Duration::from_secs(5), || {
        recorded
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.path.ends_with("/send"))
            .count()
            > sends_before_bot
    })
    .await;
    let bot_send = recorded
        .lock()
        .unwrap()
        .iter()
        .rfind(|r| r.path.ends_with("/send"))
        .unwrap()
        .body
        .clone();
    let bot_json: Value = serde_json::from_str(&bot_send).unwrap();
    assert_eq!(bot_json["categoryId"], "sigo.bot.question");
    let bot_plain = decrypt_sealed(
        &key_bytes,
        &reg_id,
        bot_json["data"]["sealed"].as_str().unwrap(),
    );
    assert_eq!(bot_plain["bot"]["botId"], "b1");
    assert_eq!(bot_plain["bot"]["category"], "question");

    // Verify DeliveryState proto enum mapping is exercised.
    assert_ne!(PushDeliveryState::ProviderAccepted as i32, 0);

    let _ = shutdown_tx.send(true);
    owner_dispatch.abort();
    http_task.abort();
    let _ = marks_task.await;
    let _ = notif_task.await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn service_push_gateway_sync_send_live_activity_and_revocation_cleanup() {
    let root = temp_dir("sigo-notif-gw");
    let state_dir = root.join("state");
    fs::create_dir_all(&state_dir).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&state_dir, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let env_id = "env-gw-1";
    let device_id = "dev-gw-1";
    seed_trusted_device(&state_dir, device_id);

    let (service_origin, recorded, http_task) = start_mock_http_server(Arc::new(|req| {
        if req.path.ends_with("/send") {
            (
                200,
                json!({ "data": { "status": "ok", "id": "gw-tkt-1" } }).to_string(),
            )
        } else if req.path.ends_with("/receipts") {
            (
                200,
                json!({ "data": { "gw-tkt-1": { "status": "ok" } } }).to_string(),
            )
        } else {
            (200, json!({ "ok": true }).to_string())
        }
    }))
    .await;
    seed_linked_environment(
        &state_dir,
        env_id,
        service_origin.origin().ascii_serialization().as_str(),
    );

    let created_ms = now_ms().saturating_sub(10_000);
    let core = MockCore::start(
        &root,
        vec![json!({
            "address": "t1",
            "name": "gw-agent",
            "state": "live",
            "reported": true,
            "created_ms": created_ms,
            "turn": 1,
            "status_ms": created_ms,
            "foreground": {},
            "status": { "state": "working", "title": "gw-agent" }
        })],
        "gw-tail-line\n",
    )
    .await;

    let rpc_state = build_rpc_state(
        &state_dir,
        core.socket_path.clone(),
        PushTransportConfig {
            state_dir: state_dir.clone(),
            expo_origin: Url::parse("https://exp.host").unwrap(),
            expo_access_token: None,
            direct_expo: false,
        },
        60_000,
        HANDOFF_DWELL_MS,
    );

    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    rpc_state.agents.spawn(shutdown_rx.clone());
    let notif_task = rpc_state.notifications.spawn_loop(shutdown_rx.clone());
    wait_for(Duration::from_secs(5), || {
        rpc_state.agents.current().is_some()
    })
    .await;

    let key_b64 = STANDARD.encode([3u8; 32]);
    let la_key_b64 = STANDARD.encode([4u8; 32]);
    let reg_id = Uuid::new_v4().to_string();
    let inst_id = Uuid::new_v4().to_string();
    rpc_state
        .notifications
        .register_push(
            device_id,
            &PushRegistrationInput {
                registration: reg_id,
                encryption_key: key_b64.into(),
                token: "ExpoPushToken[gw-token]".to_owned().into(),
                platform: PushPlatform::Ios,
                done_only_when_away: true,
                live_activity: Some(LiveActivityKeyInput {
                    installation: inst_id,
                    display_key: la_key_b64.into(),
                }),
                gateway_credential: None,
            },
        )
        .unwrap();

    // Expect signed PUT registration & PUT live-activity to Service gateway.
    wait_for(Duration::from_secs(5), || {
        let g = recorded.lock().unwrap();
        g.iter().any(|r| {
            r.method == "PUT"
                && r.path == format!("/v1/push/environments/{env_id}/registrations/{device_id}")
        }) && g.iter().any(|r| {
            r.method == "PUT" && r.path == format!("/v1/push/environments/{env_id}/live-activity")
        })
    })
    .await;

    // Verify Sigo-Environment header is attached.
    {
        let g = recorded.lock().unwrap();
        let reg_req = g
            .iter()
            .find(|r| r.path.contains("/registrations/"))
            .unwrap();
        assert!(
            reg_req
                .auth
                .as_deref()
                .is_some_and(|a| a.starts_with("Sigo-Environment "))
        );
    }

    // Trigger blocked event -> expect signed POST /send without `to` field!
    core.emit_status_update(json!({
        "address": "t1",
        "name": "gw-agent",
        "state": "live",
        "reported": true,
        "created_ms": created_ms,
        "turn": 1,
        "status_ms": now_ms(),
        "foreground": {},
        "status": { "state": "blocked", "title": "gw-agent", "msg": "Proceed?" }
    }));

    wait_for(Duration::from_secs(5), || {
        recorded
            .lock()
            .unwrap()
            .iter()
            .any(|r| r.method == "POST" && r.path == format!("/v1/push/environments/{env_id}/send"))
    })
    .await;
    {
        let g = recorded.lock().unwrap();
        let send_req = g.iter().find(|r| r.path.ends_with("/send")).unwrap();
        let body: Value = serde_json::from_str(&send_req.body).unwrap();
        assert_eq!(body["device"], device_id);
        assert!(body["message"].get("to").is_none());
    }

    // Revoking the device must immediately wake push loop and send DELETE registration to gateway!
    assert!(rpc_state.access.revoke_device(device_id).unwrap());
    wait_for(Duration::from_secs(5), || {
        recorded.lock().unwrap().iter().any(|r| {
            r.method == "DELETE"
                && r.path == format!("/v1/push/environments/{env_id}/registrations/{device_id}")
        })
    })
    .await;

    // Verify handoff caller ACL: non-owner peer receives PERMISSION_DENIED / domain_code = owner_only
    // (ADR-0081 section 4, SIGO-998).
    let (srv_sock, cli_sock) = UnixStream::pair().unwrap();
    let srv_sess =
        MuxSession::open_local_unix(srv_sock, SessionRole::Responder, SessionOptions::default())
            .unwrap();
    let cli_sess =
        MuxSession::open_local_unix(cli_sock, SessionRole::Initiator, SessionOptions::default())
            .unwrap();
    let empty_server = Arc::new(RpcServer::new(srv_sess.clone()));
    let non_owner_caller = SessionCaller::Local(PeerCredentials::non_owner());
    let non_owner_router = DaemonRouter::new(Arc::clone(&rpc_state));
    let dispatch = tokio::spawn(async move {
        while let Some(stream) = srv_sess.accept_stream().await {
            let (r, c, s) = (
                Arc::clone(&non_owner_router),
                non_owner_caller.clone(),
                Arc::clone(&empty_server),
            );
            tokio::spawn(async move {
                r.dispatch_stream(stream, &c, &s).await;
            });
        }
    });
    let non_owner_notifications = NotificationsServiceClient::new(RpcClient::new(cli_sess));
    for err in [
        non_owner_notifications
            .report_handoff_focus(
                &ReportHandoffFocusRequest {
                    terminal: None,
                    since: 0,
                },
                Default::default(),
            )
            .await
            .unwrap_err(),
        non_owner_notifications
            .report_handoff_presence(
                &ReportHandoffPresenceRequest { away: false, at: 0 },
                Default::default(),
            )
            .await
            .unwrap_err(),
    ] {
        match err {
            sigo_rpc::RpcError::Status {
                status,
                domain_code,
                ..
            } => {
                assert_eq!(status, StatusCode::PermissionDenied as i32);
                assert_eq!(domain_code, DOMAIN_CODE_OWNER_ONLY);
            }
            other => panic!("expected owner_only, got {other:?}"),
        }
    }

    let _ = shutdown_tx.send(true);
    dispatch.abort();
    let _ = notif_task.await;
    http_task.abort();
    let _ = fs::remove_dir_all(&root);
}
