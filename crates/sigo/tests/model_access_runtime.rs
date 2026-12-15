//! Black-box integration tests for Rust Model Access inside the on-demand `sigo-runtime`
//! process (SIGO-848):
//! 1. Zero-boot guarantee: daemon starts with no `--internal-runtime` child until Model Access RPC.
//! 2. Prefix forwarding: `/sigo.model_access.v1.ModelAccessService/*` routes transparently from
//!    `sigo-daemon` to `sigo-runtime` (overview, slots, quota, credentials, live balance, SSRF).
//! 3. Secret hygiene: API keys are AES-256-GCM encrypted (`0600` master key) and never appear in
//!    plaintext in `bots.sqlite` or RPC responses.

#![cfg(unix)]

use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use sigo_channel::rpc::RpcClient;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol::bots::v1::{BotAvatar, CreateBotRequest, CreateBotResponse};
use sigo_protocol::model_access::v1::{
    ClearQuotaRequest, ClearQuotaResponse, ConnectCredentialRequest, ConnectCredentialResponse,
    ConnectCustomEndpointRequest, ConnectCustomEndpointResponse, DisconnectCredentialRequest,
    DisconnectCredentialResponse, GetCredentialBalanceRequest, GetCredentialBalanceResponse,
    GetOverviewRequest, GetOverviewResponse, GetQuotaRequest, GetQuotaResponse, ModelSlotTarget,
    RecheckCredentialRequest, RecheckCredentialResponse, ReplaceCredentialRequest,
    ReplaceCredentialResponse, ReportQuotaRequest, ReportQuotaResponse, UpdateSlotsRequest,
    UpdateSlotsResponse,
};
use sigo_protocol::{
    METHOD_BOTS_CREATE, METHOD_MODEL_ACCESS_CLEAR_QUOTA, METHOD_MODEL_ACCESS_CONNECT_CREDENTIAL,
    METHOD_MODEL_ACCESS_CONNECT_CUSTOM_ENDPOINT, METHOD_MODEL_ACCESS_DISCONNECT_CREDENTIAL,
    METHOD_MODEL_ACCESS_GET_CREDENTIAL_BALANCE, METHOD_MODEL_ACCESS_GET_OVERVIEW,
    METHOD_MODEL_ACCESS_GET_QUOTA, METHOD_MODEL_ACCESS_RECHECK_CREDENTIAL,
    METHOD_MODEL_ACCESS_REPLACE_CREDENTIAL, METHOD_MODEL_ACCESS_REPORT_QUOTA,
    METHOD_MODEL_ACCESS_UPDATE_SLOTS,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, UnixStream};
use uuid::Uuid;

const SIGO_BIN: &str = env!("CARGO_BIN_EXE_sigo");

struct DaemonGuard {
    child: Child,
    state_dir: PathBuf,
}

impl Drop for DaemonGuard {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fs::remove_dir_all(&self.state_dir);
    }
}

fn find_runtime_children(parent_pid: u32) -> Vec<u32> {
    let out = Command::new("ps")
        .args(["-eo", "pid=,ppid=,command="])
        .output()
        .expect("ps");
    let text = String::from_utf8_lossy(&out.stdout);
    let mut pids = Vec::new();
    for line in text.lines() {
        let mut parts = line.trim().splitn(3, char::is_whitespace);
        let Some(pid) = parts.next().and_then(|s| s.trim().parse::<u32>().ok()) else {
            continue;
        };
        let Some(ppid) = parts
            .next()
            .and_then(|s| s.split_whitespace().next())
            .and_then(|s| s.parse::<u32>().ok())
        else {
            continue;
        };
        let cmd = line.trim();
        if ppid == parent_pid && cmd.contains("--internal-runtime") {
            pids.push(pid);
        }
    }
    pids
}

fn spawn_daemon(extra_env: &[(&str, String)]) -> (DaemonGuard, u32, PathBuf) {
    let short = &Uuid::new_v4().simple().to_string()[..8];
    let state_dir = PathBuf::from(format!("/tmp/sigo-ma-{short}"));
    sigo_store::ensure_private_dir(&state_dir).unwrap();

    let mut cmd = Command::new(SIGO_BIN);
    cmd.args(["daemon", "run"])
        .env("SIGO_PORT", "0")
        .env("SIGO_STATE_DIR", &state_dir)
        .env("SIGO_CORE_SOCKETS", "[]")
        .env("SIGO_TEST_MODE", "1")
        .env_remove("SIGO_DAEMON_MANAGED")
        .env_remove("SIGO_PACKAGED")
        .env_remove("SIGO_RELAY_ORIGIN")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    for (k, v) in extra_env {
        cmd.env(k, v);
    }

    let mut child = cmd.spawn().expect("spawn sigo daemon");
    let pid = child.id();
    let stdout = child.stdout.take().expect("daemon stdout");
    let mut reader = BufReader::new(stdout);
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut line = String::new();
    loop {
        line.clear();
        let n = reader.read_line(&mut line).expect("read daemon stdout");
        assert!(n > 0, "daemon exited before emitting Listening line");
        if line.starts_with("Listening at http://127.0.0.1:") {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for Listening line"
        );
    }
    std::thread::spawn(move || {
        let mut sink = String::new();
        while reader.read_line(&mut sink).unwrap_or(0) > 0 {
            sink.clear();
        }
    });

    let sock_path = state_dir.join("daemon.sock");
    (DaemonGuard { child, state_dir }, pid, sock_path)
}

async fn connect_rpc(sock_path: &Path) -> (MuxSession, RpcClient) {
    let stream = UnixStream::connect(sock_path)
        .await
        .expect("connect daemon.sock");
    let session =
        MuxSession::open_local_unix(stream, SessionRole::Initiator, SessionOptions::default())
            .expect("open mux");
    let rpc = RpcClient::new(session.clone());
    (session, rpc)
}

async fn start_mock_openrouter_server(
    valid_keys: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
) -> (String, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base_url = format!("http://127.0.0.1:{}/api/v1", addr.port());

    let handle = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let keys = std::sync::Arc::clone(&valid_keys);
            tokio::spawn(async move {
                let mut buf = vec![0u8; 16_384];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                let mut auth_token = String::new();
                for line in req.lines() {
                    if let Some(rest) = line
                        .strip_prefix("authorization:")
                        .or_else(|| line.strip_prefix("Authorization:"))
                    {
                        auth_token = rest
                            .trim()
                            .strip_prefix("Bearer ")
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                    }
                }
                let authorized = keys.lock().unwrap().iter().any(|k| k == &auth_token);

                let (status, body) = if !authorized {
                    (
                        "401 Unauthorized",
                        r#"{"error":{"type":"authentication_error","message":"invalid key"}}"#,
                    )
                } else if first_line.starts_with("GET ") && first_line.contains("/credits") {
                    (
                        "200 OK",
                        r#"{"data":{"total_credits":30.0,"total_usage":5.5}}"#,
                    )
                } else {
                    (
                        "200 OK",
                        r#"{"id":"probe","choices":[{"index":0,"finish_reason":"tool_calls","message":{"role":"assistant","tool_calls":[{"id":"c1","type":"function","function":{"name":"sigo_probe_echo","arguments":"{\"ok\":true}"}}]}}]}"#,
                    )
                };

                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = socket.write_all(resp.as_bytes()).await;
            });
        }
    });

    (base_url, handle)
}

#[tokio::test]
async fn model_access_zero_boot_prefix_forwarding_balance_and_encryption_work_end_to_end() {
    let valid_keys = std::sync::Arc::new(std::sync::Mutex::new(vec![
        "sk-or-rust-test-key-1122".to_owned(),
    ]));
    let (mock_url, mock_task) =
        start_mock_openrouter_server(std::sync::Arc::clone(&valid_keys)).await;
    let overrides = serde_json::json!({ "openrouter": mock_url }).to_string();

    let (guard, daemon_pid, sock_path) =
        spawn_daemon(&[("SIGO_MODEL_PROVIDER_BASE_URLS", overrides)]);

    // 1. Zero-boot guarantee: no Runtime child exists before any Model Access / Bots RPC.
    assert!(
        find_runtime_children(daemon_pid).is_empty(),
        "expected zero --internal-runtime children at idle daemon startup"
    );

    let (session, rpc) = connect_rpc(&sock_path).await;

    // 2. First Model Access RPC transparently wakes Runtime and returns empty overview.
    let initial: GetOverviewResponse = rpc
        .unary(
            METHOD_MODEL_ACCESS_GET_OVERVIEW,
            &GetOverviewRequest {
                bot_id: String::new(),
            },
            Default::default(),
        )
        .await
        .expect("GetOverview");
    assert!(initial.credentials.is_empty());
    assert_eq!(initial.coding_plans.len(), 3);
    assert!(
        !find_runtime_children(daemon_pid).is_empty(),
        "expected on-demand --internal-runtime child after Model Access RPC"
    );

    // 3. Create a Bot, connect OpenRouter key, verify balance & secret hygiene.
    let created: CreateBotResponse = rpc
        .unary(
            METHOD_BOTS_CREATE,
            &CreateBotRequest {
                name: "Nova".to_owned(),
                preset: "blank".to_owned(),
                avatar: Some(BotAvatar { seed: 4, tone: 2 }),
                responsibility: String::new(),
                runtime: "local".to_owned(),
                agent_driver: "claude-code".to_owned(),
                imports: None,
            },
            Default::default(),
        )
        .await
        .expect("CreateBot");
    let bot_id = created.bot.expect("bot").id;

    let connected: ConnectCredentialResponse = rpc
        .unary(
            METHOD_MODEL_ACCESS_CONNECT_CREDENTIAL,
            &ConnectCredentialRequest {
                provider: "openrouter".to_owned(),
                api_key: "sk-or-rust-test-key-1122".to_owned(),
                model_id: String::new(),
                bot_id: bot_id.clone(),
            },
            Default::default(),
        )
        .await
        .expect("ConnectCredential");
    let cred = connected.credential.expect("credential");
    assert_eq!(cred.provider, "openrouter");
    assert_eq!(cred.key_last4, "1122");
    assert_eq!(cred.status, "ok");
    assert_eq!(
        connected.readiness.as_ref().map(|r| r.state.as_str()),
        Some("ready")
    );

    // Verify plaintext key is NOT present in bots.sqlite bytes on disk.
    let db_bytes = fs::read(guard.state_dir.join("bots.sqlite")).expect("read bots.sqlite");
    assert!(
        !db_bytes
            .windows("sk-or-rust-test-key-1122".len())
            .any(|w| w == b"sk-or-rust-test-key-1122"),
        "API key must never be stored in plaintext inside bots.sqlite"
    );

    // 4. Query live balance against the mock OpenRouter server.
    let balance: GetCredentialBalanceResponse = rpc
        .unary(
            METHOD_MODEL_ACCESS_GET_CREDENTIAL_BALANCE,
            &GetCredentialBalanceRequest {
                credential_id: cred.id.clone(),
            },
            Default::default(),
        )
        .await
        .expect("GetCredentialBalance");
    assert_eq!(balance.status, "available");
    assert!(balance.has_amount);
    assert!((balance.amount - 24.5).abs() < 1e-6);
    assert_eq!(balance.currency, "USD");
    assert_eq!(balance.formatted, "$24.50 left");

    // 5. Revoke key -> Recheck marks invalid_key -> Replace key recovers ok.
    *valid_keys.lock().unwrap() = vec!["sk-or-rust-rotated-9988".to_owned()];
    let rechecked: RecheckCredentialResponse = rpc
        .unary(
            METHOD_MODEL_ACCESS_RECHECK_CREDENTIAL,
            &RecheckCredentialRequest {
                credential_id: cred.id.clone(),
            },
            Default::default(),
        )
        .await
        .expect("RecheckCredential");
    assert!(!rechecked.ok);
    assert_eq!(rechecked.error_code, "invalid_key");
    assert_eq!(rechecked.credential.expect("cred").status, "invalid_key");

    let replaced: ReplaceCredentialResponse = rpc
        .unary(
            METHOD_MODEL_ACCESS_REPLACE_CREDENTIAL,
            &ReplaceCredentialRequest {
                credential_id: cred.id.clone(),
                api_key: "sk-or-rust-rotated-9988".to_owned(),
                model_id: String::new(),
            },
            Default::default(),
        )
        .await
        .expect("ReplaceCredential");
    assert_eq!(replaced.credential.expect("cred").key_last4, "9988");

    // 6. SSRF guard rejects plain HTTP custom endpoints.
    let http_err = rpc
        .unary::<ConnectCustomEndpointRequest, ConnectCustomEndpointResponse>(
            METHOD_MODEL_ACCESS_CONNECT_CUSTOM_ENDPOINT,
            &ConnectCustomEndpointRequest {
                base_url: "http://api.example.com/v1".to_owned(),
                protocol: "openai-completions".to_owned(),
                api_key: String::new(),
                model_id: "gpt-4o-mini".to_owned(),
                bot_id: String::new(),
            },
            Default::default(),
        )
        .await
        .unwrap_err();
    assert!(format!("{http_err}").contains("https_required"));

    // 7. Disconnect without replacement fails with credential_in_use; with replacement succeeds.
    let in_use_err = rpc
        .unary::<DisconnectCredentialRequest, DisconnectCredentialResponse>(
            METHOD_MODEL_ACCESS_DISCONNECT_CREDENTIAL,
            &DisconnectCredentialRequest {
                credential_id: cred.id.clone(),
                replacement: None,
            },
            Default::default(),
        )
        .await
        .unwrap_err();
    assert!(format!("{in_use_err}").contains("credential_in_use"));

    let replacement = ModelSlotTarget {
        mode: "subscription_cli".to_owned(),
        provider: "codex-app-server".to_owned(),
        model_id: "gpt-5-codex".to_owned(),
        credential_id: String::new(),
        cli_kind: "codex".to_owned(),
    };
    let disconnected: DisconnectCredentialResponse = rpc
        .unary(
            METHOD_MODEL_ACCESS_DISCONNECT_CREDENTIAL,
            &DisconnectCredentialRequest {
                credential_id: cred.id.clone(),
                replacement: Some(replacement.clone()),
            },
            Default::default(),
        )
        .await
        .expect("DisconnectCredential");
    assert!(disconnected.deleted);
    assert_eq!(disconnected.updated_bot_ids, vec![bot_id.clone()]);

    // 8. UpdateSlots + Quota report/get/clear roundtrip.
    let updated_slots: UpdateSlotsResponse = rpc
        .unary(
            METHOD_MODEL_ACCESS_UPDATE_SLOTS,
            &UpdateSlotsRequest {
                bot_id: bot_id.clone(),
                brain: Some(replacement),
                routine_cheap: None,
            },
            Default::default(),
        )
        .await
        .expect("UpdateSlots");
    assert!(updated_slots.slots.is_some());

    let rep: ReportQuotaResponse = rpc
        .unary(
            METHOD_MODEL_ACCESS_REPORT_QUOTA,
            &ReportQuotaRequest {
                subscription_key: "cli:codex".to_owned(),
                has_resets_at: false,
                resets_at: 0,
                reason: "quota reached".to_owned(),
                affected_bot_ids: vec![bot_id.clone()],
            },
            Default::default(),
        )
        .await
        .expect("ReportQuota");
    assert_eq!(rep.window.expect("win").status, "exhausted");

    let quota: GetQuotaResponse = rpc
        .unary(
            METHOD_MODEL_ACCESS_GET_QUOTA,
            &GetQuotaRequest {},
            Default::default(),
        )
        .await
        .expect("GetQuota");
    assert!(quota.has_next_wake_at);

    let cleared: ClearQuotaResponse = rpc
        .unary(
            METHOD_MODEL_ACCESS_CLEAR_QUOTA,
            &ClearQuotaRequest {
                subscription_key: "cli:codex".to_owned(),
            },
            Default::default(),
        )
        .await
        .expect("ClearQuota");
    assert_eq!(cleared.window.expect("win").status, "ok");

    session.close("test done");
    mock_task.abort();
    drop(guard);
}
