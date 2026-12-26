//! Integration tests for the Rust Cloud environment host (`CloudHostReporter`, `CloudEnvironmentDO`,
//! signed heartbeats, `nextScheduledWakeAt` without waking Runtime, quota flush, hibernation,
//! and zero-wake reads in hibernated / quota-exhausted states).

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::cloud_host::{CloudHostConfig, CloudHostReporter, QuotaFlushHook};
use crate::runtime_supervisor::{RuntimeSupervisor, RuntimeSupervisorConfig};
use serde::Deserialize;
use sigo_environment_store::EnvironmentStore;
use sigo_host_state::{SupervisionRegistry, ensure_private_socket_dir};
use sigo_protocol::runtime::v1::{RuntimeBot, RuntimeDemand, RuntimeRoutine, RuntimeStateSnapshot};
use sigo_protocol::runtime_state::write_runtime_state;
use sigo_service_client::cloud::{CloudEnvironmentState, CloudWakeOutcome};
use sigo_service_client::environment_origin::{
    ReportedEnvironmentOrigin, environment_link_message,
};
use sigo_service_client::environments::{EnvironmentLinkOutcome, EnvironmentLinkRequest};
use sigo_service_client::signing::EnvironmentSigner;
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_types::time::{Clock, SystemClock};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::process::{Child, ChildStdin, Command};
use tokio::time::timeout;
use uuid::Uuid;

const TEST_CLOUD_ADMIN_SECRET: &str = "sigo-test-cloud-admin-secret-0123456789";

fn temp_state_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        Uuid::new_v4()
    ));
    ensure_private_socket_dir(&dir).unwrap();
    dir
}

async fn seed_environment_sqlite(
    state_dir: &Path,
    env_id: &str,
    service_origin: &str,
    account_id: &str,
    signer: &EnvironmentSigner,
) {
    let env_store = EnvironmentStore::new(state_dir);
    env_store
        .set_environment_id(&env_id.parse().unwrap())
        .await
        .unwrap();
    env_store
        .save_account_link_at(
            service_origin,
            &account_id.parse().unwrap(),
            SystemClock.now().0,
            None,
            None,
        )
        .await
        .unwrap();
    env_store.save_relay_identity(signer).await.unwrap();
}

fn seed_scheduled_routine(state_dir: &Path, next_run_at_ms: i64) {
    let snapshot = RuntimeStateSnapshot {
        revision: 1,
        has_configured_work: true,
        has_webhook_endpoints: false,
        demand: Some(RuntimeDemand {
            wake_now: false,
            next_wake_at_ms: Some(next_run_at_ms),
        }),
        bots: vec![RuntimeBot {
            id: "bot-cloud-1".to_owned(),
            name: "Cloud Bot".to_owned(),
            status: "active".to_owned(),
            notifications_muted: false,
        }],
        routines: vec![RuntimeRoutine {
            id: "rt-cloud-1".to_owned(),
            bot_id: "bot-cloud-1".to_owned(),
            name: "Cloud Routine".to_owned(),
            enabled: true,
            trigger_kind: "schedule".to_owned(),
            next_run_at_ms: Some(next_run_at_ms),
        }],
        ..Default::default()
    };
    write_runtime_state(state_dir, &snapshot, None).unwrap();
}

#[tokio::test]
async fn cloud_host_reports_periodic_heartbeat_next_wake_and_shutdown_hibernate_without_waking_runtime()
 {
    let state = temp_state_dir("sigo-cloud-int-mock");
    let requests: Arc<Mutex<Vec<(String, serde_json::Value)>>> = Arc::new(Mutex::new(Vec::new()));
    let store = Arc::clone(&requests);

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut sock, _)) = listener.accept().await {
            let store = Arc::clone(&store);
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut tmp = [0u8; 4096];
                let header_end;
                loop {
                    let Ok(n) = sock.read(&mut tmp).await else {
                        return;
                    };
                    if n == 0 {
                        return;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = pos + 4;
                        break;
                    }
                }
                let hdr = String::from_utf8_lossy(&buf[..header_end]).to_string();
                let mut lines = hdr.split("\r\n");
                let path = lines
                    .next()
                    .unwrap_or("")
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or("")
                    .to_owned();
                let mut content_len = 0usize;
                for line in lines {
                    if let Some((k, v)) = line.split_once(':')
                        && k.eq_ignore_ascii_case("content-length")
                    {
                        content_len = v.trim().parse().unwrap_or(0);
                    }
                }
                while buf.len() < header_end + content_len {
                    let Ok(n) = sock.read(&mut tmp).await else {
                        break;
                    };
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                }
                let raw = &buf[header_end..header_end.saturating_add(content_len).min(buf.len())];
                let json: serde_json::Value =
                    serde_json::from_slice(raw).unwrap_or(serde_json::Value::Null);
                store.lock().unwrap().push((path.clone(), json));
                let body = r#"{"warning80":false,"quotaExhausted":false}"#;
                let reply = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = sock.write_all(reply.as_bytes()).await;
                let _ = sock.shutdown().await;
            });
        }
    });

    let origin = format!("http://127.0.0.1:{port}");
    let env_id = Uuid::new_v4().to_string();
    let signer = EnvironmentSigner::generate().unwrap();
    seed_environment_sqlite(&state, &env_id, &origin, "acc-cloud", &signer).await;
    let wake_at = SystemClock.now().0 + 1_800_000;
    seed_scheduled_routine(&state, wake_at);

    let supervision = SupervisionRegistry::new();
    let runtime = RuntimeSupervisor::new(
        RuntimeSupervisorConfig {
            state_dir: state.clone(),
            fallback_environment_id: env_id.parse().unwrap(),
            executable: Some(state.join("must-never-spawn-runtime")),
            idle_timeout: Duration::from_secs(60),
            retry_base_ms: 500,
            retry_max_ms: 5_000,
        },
        supervision.clone(),
    );

    let reporter = CloudHostReporter::new(
        state.clone(),
        runtime.clone(),
        CloudHostConfig {
            enabled: true,
            heartbeat_interval: Duration::from_millis(120),
            idle_hibernate_after: None,
            service_origin_override: None,
            on_quota_exhausted: None,
            clock: Arc::new(SystemClock),
        },
    );
    let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
    reporter.spawn(shutdown_rx);

    // Wait for at least one periodic heartbeat tick.
    tokio::time::sleep(Duration::from_millis(260)).await;
    let _ = shutdown_tx.send(true);
    assert!(reporter.report_hibernate_now().await);

    let recorded = requests.lock().unwrap();
    assert!(
        recorded.iter().any(
            |(p, b)| p == &format!("/v1/cloud/environments/{env_id}/heartbeat")
                && b["nextWakeAt"] == wake_at
        ),
        "expected periodic heartbeat with nextWakeAt={wake_at}, got {recorded:?}"
    );
    assert!(
        recorded.iter().any(
            |(p, b)| p == &format!("/v1/cloud/environments/{env_id}/hibernate")
                && b["nextWakeAt"] == wake_at
        ),
        "expected shutdown hibernate with nextWakeAt={wake_at}, got {recorded:?}"
    );
    assert_eq!(runtime.active_pid(), None);
    assert_eq!(
        supervision.snapshot(),
        Vec::<sigo_protocol::environment::v1::DegradedCapability>::new()
    );

    let _ = fs::remove_dir_all(&state);
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TestServiceFixture {
    service_origin: String,
    account_id: String,
    session_token: String,
}

struct RunningWorker {
    fixture: TestServiceFixture,
    _stdin: ChildStdin,
    child: Child,
}

impl Drop for RunningWorker {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
    }
}

impl RunningWorker {
    async fn start() -> Self {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let workspace_root = manifest_dir
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root");
        let script =
            workspace_root.join("crates/sigo-service-client/tests/support/start-test-service.mjs");

        assert!(
            workspace_root.join("apps/server/dist/index.js").exists(),
            "apps/server/dist/index.js must be built"
        );
        assert!(
            workspace_root.join("apps/relay/dist/index.js").exists(),
            "apps/relay/dist/index.js must be built"
        );

        let mut child = Command::new("node")
            .arg("--conditions=@sigo/source")
            .arg(&script)
            .env("SIGO_CLOUD_ADMIN_SECRET", TEST_CLOUD_ADMIN_SECRET)
            .current_dir(workspace_root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("spawn Miniflare test service");

        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let mut lines = BufReader::new(stdout).lines();
        let line = timeout(Duration::from_secs(30), lines.next_line())
            .await
            .expect("worker startup timeout")
            .expect("worker stdout read")
            .expect("worker exited early");
        let fixture: TestServiceFixture = serde_json::from_str(&line).expect("parse fixture JSON");
        Self {
            fixture,
            _stdin: stdin,
            child,
        }
    }
}

async fn raw_http_json(
    origin: &ServiceOrigin,
    method: &str,
    path: &str,
    bearer: &str,
    extra_header: Option<(&str, &str)>,
    body: &serde_json::Value,
) -> u16 {
    let url = url::Url::parse(origin.as_str()).unwrap();
    let host = url.host_str().unwrap();
    let port = url.port_or_known_default().unwrap();
    let mut sock = TcpStream::connect((host, port)).await.unwrap();
    let payload = serde_json::to_string(body).unwrap();
    let extra = extra_header
        .map(|(k, v)| format!("{k}: {v}\r\n"))
        .unwrap_or_default();
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host}:{port}\r\nAuthorization: Bearer {bearer}\r\nContent-Type: application/json\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n{payload}",
        payload.len()
    );
    sock.write_all(req.as_bytes()).await.unwrap();
    let mut resp = Vec::new();
    sock.read_to_end(&mut resp).await.unwrap();
    let text = String::from_utf8_lossy(&resp);
    text.lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .unwrap_or(0)
}

/// Real Miniflare `CloudEnvironmentDO` end-to-end test:
/// Run with:
/// `cargo test --locked -p sigo-daemon --test integration cloud_host:: -- --ignored`
#[tokio::test]
#[ignore = "requires built apps/server/dist and apps/relay/dist for Miniflare CloudEnvironmentDO"]
async fn miniflare_cloud_environment_do_heartbeat_quota_flush_hibernate_and_zero_wake_reads() {
    let worker = RunningWorker::start().await;
    let state = temp_state_dir("sigo-cloud-do-e2e");
    let origin = ServiceOrigin::parse(&worker.fixture.service_origin).unwrap();
    let client = ServiceClient::new(origin.clone()).unwrap();

    // 1. Link Rust environment identity to real Miniflare Service.
    let env_id: sigo_types::id::EnvironmentId = Uuid::new_v4().to_string().parse().unwrap();
    let signer = EnvironmentSigner::generate().unwrap();
    let reported = ReportedEnvironmentOrigin::Installed {
        host_key: "h".repeat(43),
    };
    let link_msg = environment_link_message(
        origin.as_str(),
        &worker.fixture.account_id.parse().unwrap(),
        &env_id,
        &reported,
    );
    let proof = signer.sign_b64u(link_msg.as_bytes()).unwrap();
    let linked = client
        .link_environment(
            &worker.fixture.session_token,
            &EnvironmentLinkRequest {
                environment_id: env_id.clone(),
                public_key: signer.public_key_b64u().to_owned(),
                name: "Rust Cloud Box".to_owned(),
                proof,
                origin: reported,
                channel_key_certificate: None,
                replaces: None,
            },
        )
        .await
        .unwrap();
    assert!(matches!(linked, EnvironmentLinkOutcome::Linked { .. }));

    seed_environment_sqlite(
        &state,
        env_id.as_str(),
        origin.as_str(),
        &worker.fixture.account_id,
        &signer,
    )
    .await;
    let scheduled_wake_at = SystemClock.now().0 + 600_000;
    seed_scheduled_routine(&state, scheduled_wake_at);

    // 2. Upgrade plan to Pro (100s daily limit) and provision CloudEnvironmentDO.
    let plan_status = raw_http_json(
        &origin,
        "PUT",
        "/v1/cloud/plan",
        &worker.fixture.session_token,
        Some(("X-Sigo-Cloud-Admin-Secret", TEST_CLOUD_ADMIN_SECRET)),
        &serde_json::json!({ "plan": "pro", "dailyLimitSeconds": 100 }),
    )
    .await;
    assert_eq!(plan_status, 200);

    let create_status = raw_http_json(
        &origin,
        "POST",
        "/v1/cloud/environments",
        &worker.fixture.session_token,
        None,
        &serde_json::json!({ "environmentId": env_id, "name": "Rust Cloud Box" }),
    )
    .await;
    assert!((200..300).contains(&create_status));

    // 3. Zero-wake read while Hibernated MUST NOT wake the container!
    let status_hib = client
        .fetch_cloud_environment_status(&worker.fixture.session_token, &env_id)
        .await
        .unwrap();
    assert_eq!(status_hib.state, CloudEnvironmentState::Hibernated);
    assert!(status_hib.container_instance_id.is_none());
    let usage_hib = client
        .fetch_cloud_usage(&worker.fixture.session_token)
        .await
        .unwrap();
    assert!(!usage_hib.exhausted);
    let status_after_read = client
        .fetch_cloud_environment_status(&worker.fixture.session_token, &env_id)
        .await
        .unwrap();
    assert_eq!(status_after_read.state, CloudEnvironmentState::Hibernated);
    assert!(status_after_read.container_instance_id.is_none());

    // 4. Wake container explicitly -> Running!
    let woke = client
        .wake_cloud_environment(&worker.fixture.session_token, &env_id, Some("test"), None)
        .await
        .unwrap();
    assert!(matches!(
        woke,
        CloudWakeOutcome::Awake(ref s) if s.state == CloudEnvironmentState::Running
    ));

    // 5. Run Rust CloudHostReporter against real CloudEnvironmentDO with signed heartbeats!
    let flushed = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let flushed_flag = Arc::clone(&flushed);
    let hook: QuotaFlushHook = Arc::new(move || {
        let f = Arc::clone(&flushed_flag);
        Box::pin(async move {
            f.store(true, std::sync::atomic::Ordering::SeqCst);
        })
    });
    let runtime = RuntimeSupervisor::new(
        RuntimeSupervisorConfig {
            state_dir: state.clone(),
            fallback_environment_id: env_id.clone(),
            executable: Some(state.join("must-never-spawn-runtime")),
            idle_timeout: Duration::from_secs(60),
            retry_base_ms: 500,
            retry_max_ms: 5_000,
        },
        SupervisionRegistry::new(),
    );
    let reporter = CloudHostReporter::new(
        state.clone(),
        runtime.clone(),
        CloudHostConfig {
            enabled: true,
            heartbeat_interval: Duration::from_secs(60),
            idle_hibernate_after: None,
            service_origin_override: None,
            on_quota_exhausted: Some(hook),
            clock: Arc::new(SystemClock),
        },
    );

    // First heartbeat: 85s / 100s -> warning80=true, quotaExhausted=false, nextWakeAt persisted!
    let hb1 = reporter.report_heartbeat_now(Some(85)).await;
    assert!(hb1.sent);
    assert!(hb1.warning80);
    assert!(!hb1.quota_exhausted);
    assert!(!reporter.is_hibernated());
    assert_eq!(runtime.active_pid(), None);

    let st1 = client
        .fetch_cloud_environment_status(&worker.fixture.session_token, &env_id)
        .await
        .unwrap();
    assert_eq!(st1.state, CloudEnvironmentState::Running);
    assert_eq!(st1.next_wake_at, Some(scheduled_wake_at));
    assert!(st1.last_heartbeat_at.is_some());

    // Second heartbeat: +30s -> 115s >= 100s -> quotaExhausted=true -> flush -> hibernate -> stop!
    let mut stop_rx = reporter.subscribe_stop();
    let hb2 = reporter.report_heartbeat_now(Some(30)).await;
    assert!(hb2.sent);
    assert!(hb2.quota_exhausted);
    assert!(flushed.load(std::sync::atomic::Ordering::SeqCst));
    assert!(reporter.is_hibernated());
    assert!(*stop_rx.borrow_and_update());
    assert_eq!(runtime.active_pid(), None);

    // 6. Verify CloudEnvironmentDO transitioned to Hibernated + quotaExhausted + activeBackupKey,
    //    and read-only queries + wake attempts DO NOT wake the container!
    let st2 = client
        .fetch_cloud_environment_status(&worker.fixture.session_token, &env_id)
        .await
        .unwrap();
    assert_eq!(st2.state, CloudEnvironmentState::Hibernated);
    assert!(st2.quota_exhausted);
    assert!(st2.container_instance_id.is_none());
    assert!(st2.active_backup_key.is_some());

    let usage_exhausted = client
        .fetch_cloud_usage(&worker.fixture.session_token)
        .await
        .unwrap();
    assert!(usage_exhausted.exhausted);

    let wake_blocked = client
        .wake_cloud_environment(
            &worker.fixture.session_token,
            &env_id,
            Some("terminal_attach"),
            None,
        )
        .await
        .unwrap();
    assert_eq!(wake_blocked, CloudWakeOutcome::QuotaExhausted);

    let st3 = client
        .fetch_cloud_environment_status(&worker.fixture.session_token, &env_id)
        .await
        .unwrap();
    assert_eq!(st3.state, CloudEnvironmentState::Hibernated);
    assert!(st3.container_instance_id.is_none());

    let _ = fs::remove_dir_all(&state);
}
