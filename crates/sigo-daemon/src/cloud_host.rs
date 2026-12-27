use sigo_relay_host::{CloudHostConfig, CloudHostReporter, QuotaFlushHook};
use sigo_runtime_supervisor::RuntimeSupervisor;
use sigo_service_client::EnvironmentSigner;
use sigo_types::time::{Clock, SystemClock};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;
    use std::sync::atomic::AtomicUsize;

    use sigo_protocol::runtime::v1::{
        RuntimeBot, RuntimeDemand, RuntimeRoutine, RuntimeStateSnapshot,
    };
    use sigo_protocol::runtime_state::write_runtime_state;
    use sigo_types::time::{FakeClock, UnixMs};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use sigo_host_state::SupervisionRegistry;
    use sigo_host_state::ensure_private_socket_dir;
    use sigo_runtime_supervisor::RuntimeSupervisorConfig;

    fn temp_state_dir(prefix: &str) -> PathBuf {
        let dir = PathBuf::from("/tmp").join(format!(
            "{prefix}-{}-{}",
            std::process::id(),
            Uuid::new_v4()
        ));
        ensure_private_socket_dir(&dir).unwrap();
        dir
    }

    async fn seed_linked_environment(
        state_dir: &Path,
        service_origin: &str,
    ) -> sigo_types::id::EnvironmentId {
        let env_id = Uuid::new_v4().to_string().parse().unwrap();
        let signer = EnvironmentSigner::generate().unwrap();
        let env_store = sigo_environment_store::EnvironmentStore::new(state_dir);
        env_store.set_environment_id(&env_id).await.unwrap();
        env_store
            .save_account_link_at(
                service_origin,
                &"acc-1".parse().unwrap(),
                1_700_000_000_000,
                None,
                None,
            )
            .await
            .unwrap();
        env_store.save_relay_identity(&signer).await.unwrap();
        env_id
    }

    fn seed_future_routine(state_dir: &Path, next_run_at_ms: i64) {
        let snapshot = RuntimeStateSnapshot {
            revision: 1,
            has_configured_work: true,
            has_webhook_endpoints: false,
            demand: Some(RuntimeDemand {
                wake_now: false,
                next_wake_at_ms: Some(next_run_at_ms),
            }),
            bots: vec![RuntimeBot {
                id: "bot-1".to_owned(),
                name: "Bot".to_owned(),
                status: "active".to_owned(),
                notifications_muted: false,
            }],
            routines: vec![RuntimeRoutine {
                id: "rt-1".to_owned(),
                bot_id: "bot-1".to_owned(),
                name: "Routine".to_owned(),
                enabled: true,
                trigger_kind: "schedule".to_owned(),
                next_run_at_ms: Some(next_run_at_ms),
            }],
            ..Default::default()
        };
        write_runtime_state(state_dir, &snapshot, None).unwrap();
    }

    #[derive(Debug, Clone)]
    struct RecordedCall {
        method: String,
        path: String,
        auth: Option<String>,
        body: serde_json::Value,
    }

    async fn spawn_cloud_stub(
        events: Arc<Mutex<Vec<String>>>,
        calls: Arc<Mutex<Vec<RecordedCall>>>,
        heartbeat_reply: &'static str,
    ) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                let events = Arc::clone(&events);
                let calls = Arc::clone(&calls);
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
                    let req_line = lines.next().unwrap_or("");
                    let mut parts = req_line.split_whitespace();
                    let method = parts.next().unwrap_or("").to_owned();
                    let path = parts.next().unwrap_or("").to_owned();
                    let mut content_len = 0usize;
                    let mut auth = None;
                    for line in lines {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.eq_ignore_ascii_case("content-length") {
                                content_len = v.trim().parse().unwrap_or(0);
                            } else if k.eq_ignore_ascii_case("authorization") {
                                auth = Some(v.trim().to_owned());
                            }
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
                    let raw =
                        &buf[header_end..header_end.saturating_add(content_len).min(buf.len())];
                    let body: serde_json::Value =
                        serde_json::from_slice(raw).unwrap_or(serde_json::Value::Null);
                    let tag = if path.ends_with("/heartbeat") {
                        "http:heartbeat"
                    } else if path.ends_with("/hibernate") {
                        "http:hibernate"
                    } else {
                        "http:other"
                    };
                    events.lock().unwrap().push(tag.to_owned());
                    calls.lock().unwrap().push(RecordedCall {
                        method,
                        path: path.clone(),
                        auth,
                        body,
                    });
                    let reply_body = if path.ends_with("/heartbeat") {
                        heartbeat_reply
                    } else {
                        r#"{"ok":true}"#
                    };
                    let reply = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply_body}",
                        reply_body.len()
                    );
                    let _ = sock.write_all(reply.as_bytes()).await;
                    let _ = sock.shutdown().await;
                });
            }
        });
        format!("http://127.0.0.1:{port}")
    }

    #[tokio::test]
    async fn dormant_cloud_host_performs_zero_requests_and_zero_runtime_spawns() {
        let state = temp_state_dir("sigo-cloud-dormant");
        let events = Arc::new(Mutex::new(Vec::new()));
        let calls = Arc::new(Mutex::new(Vec::new()));
        let origin = spawn_cloud_stub(
            Arc::clone(&events),
            Arc::clone(&calls),
            r#"{"warning80":false,"quotaExhausted":false}"#,
        )
        .await;
        let _env_id = seed_linked_environment(&state, &origin).await;

        let runtime = RuntimeSupervisor::new(
            RuntimeSupervisorConfig {
                state_dir: state.clone(),
                fallback_environment_id: "env-dormant".parse().unwrap(),
                executable: Some(state.join("nonexistent-runtime")),
                idle_timeout: Duration::from_secs(60),
                retry_base_ms: 500,
                retry_max_ms: 5_000,
            },
            SupervisionRegistry::new(),
        );
        let reporter = CloudHostReporter::new(
            sigo_environment_store::EnvironmentStore::new(&state),
            runtime.clone(),
            CloudHostConfig {
                enabled: false,
                heartbeat_interval: Duration::from_millis(100),
                idle_hibernate_after: None,
                service_origin_override: None,
                on_quota_exhausted: None,
                clock: Arc::new(SystemClock),
            },
            &CancellationToken::new(),
        );
        reporter.spawn();
        tokio::time::sleep(Duration::from_millis(220)).await;

        assert!(!reporter.is_enabled());
        assert!(!reporter.report_heartbeat_now(Some(10)).await.sent);
        assert!(!reporter.report_hibernate_now().await);
        assert!(calls.lock().unwrap().is_empty());
        assert_eq!(runtime.active_pid(), None);
        assert!(!state.join("bots.sqlite").exists());

        let _ = fs::remove_dir_all(&state);
    }

    #[tokio::test]
    async fn quota_exhausted_flushes_before_hibernate_reports_next_wake_without_waking_runtime_and_stops()
     {
        let state = temp_state_dir("sigo-cloud-quota");
        let events = Arc::new(Mutex::new(Vec::new()));
        let calls = Arc::new(Mutex::new(Vec::new()));
        let origin = spawn_cloud_stub(
            Arc::clone(&events),
            Arc::clone(&calls),
            r#"{"warning80":true,"quotaExhausted":true}"#,
        )
        .await;
        let env_id = seed_linked_environment(&state, &origin).await;
        let future_wake = SystemClock.now().0 + 3_600_000;
        seed_future_routine(&state, future_wake);

        // Point runtime executable at a missing path so ANY accidental spawn fails/degrades loudly!
        let supervision = SupervisionRegistry::new();
        let runtime = RuntimeSupervisor::new(
            RuntimeSupervisorConfig {
                state_dir: state.clone(),
                fallback_environment_id: env_id.clone(),
                executable: Some(state.join("must-never-spawn-runtime")),
                idle_timeout: Duration::from_secs(60),
                retry_base_ms: 500,
                retry_max_ms: 5_000,
            },
            supervision.clone(),
        );

        let hook_events = Arc::clone(&events);
        let hook_count = Arc::new(AtomicUsize::new(0));
        let hook_count_clone = Arc::clone(&hook_count);
        let hook: QuotaFlushHook = Arc::new(move || {
            let hook_events = Arc::clone(&hook_events);
            let hook_count_clone = Arc::clone(&hook_count_clone);
            Box::pin(async move {
                hook_count_clone.fetch_add(1, Ordering::SeqCst);
                hook_events.lock().unwrap().push("flush:quota".to_owned());
            })
        });

        let reporter = CloudHostReporter::new(
            sigo_environment_store::EnvironmentStore::new(&state),
            runtime.clone(),
            CloudHostConfig {
                enabled: true,
                heartbeat_interval: Duration::from_secs(60),
                idle_hibernate_after: None,
                service_origin_override: None,
                on_quota_exhausted: Some(hook),
                clock: Arc::new(SystemClock),
            },
            &CancellationToken::new(),
        );

        let report = reporter.report_heartbeat_now(Some(45)).await;
        assert!(report.sent);
        assert!(report.warning80);
        assert!(report.quota_exhausted);
        assert!(reporter.is_hibernated());
        assert_eq!(hook_count.load(Ordering::SeqCst), 1);
        // The stop request must reach a subscriber that arrives after it.
        assert!(reporter.subscribe_stop().is_cancelled());

        // Strict ordering proof: heartbeat -> flush -> hibernate!
        assert_eq!(
            *events.lock().unwrap(),
            vec!["http:heartbeat", "flush:quota", "http:hibernate"]
        );

        // Verify signed payloads and exact nextWakeAt reported without waking Runtime!
        {
            let recorded = calls.lock().unwrap();
            assert_eq!(recorded.len(), 2);
            assert_eq!(recorded[0].method, "POST");
            assert_eq!(
                recorded[0].path,
                format!("/v1/cloud/environments/{env_id}/heartbeat")
            );
            assert!(
                recorded[0]
                    .auth
                    .as_deref()
                    .is_some_and(|a| a.starts_with("Sigo-Environment "))
            );
            assert_eq!(recorded[0].body["runtimeSecondsDelta"], 45);
            assert_eq!(recorded[0].body["nextWakeAt"], future_wake);

            assert_eq!(
                recorded[1].path,
                format!("/v1/cloud/environments/{env_id}/hibernate")
            );
            assert_eq!(recorded[1].body["nextWakeAt"], future_wake);
        }

        // ZERO Runtime wakeups occurred and supervision stayed completely healthy!
        assert_eq!(runtime.active_pid(), None);
        assert_eq!(
            supervision.snapshot(),
            Vec::<sigo_host_state::DegradedCapability>::new()
        );

        // Subsequent hibernate call is idempotent (no duplicate HTTP request).
        assert!(reporter.report_hibernate_now().await);
        assert_eq!(calls.lock().unwrap().len(), 2);

        let _ = fs::remove_dir_all(&state);
    }

    #[tokio::test]
    async fn idle_hibernation_reports_hibernate_and_triggers_clean_stop() {
        let state = temp_state_dir("sigo-cloud-idle");
        let events = Arc::new(Mutex::new(Vec::new()));
        let calls = Arc::new(Mutex::new(Vec::new()));
        let origin = spawn_cloud_stub(
            Arc::clone(&events),
            Arc::clone(&calls),
            r#"{"warning80":false,"quotaExhausted":false}"#,
        )
        .await;
        let _env_id = seed_linked_environment(&state, &origin).await;

        let clock = Arc::new(FakeClock::new(UnixMs(1_700_000_000_000)));
        let runtime = RuntimeSupervisor::new(
            RuntimeSupervisorConfig {
                state_dir: state.clone(),
                fallback_environment_id: "env-idle".parse().unwrap(),
                executable: Some(state.join("must-never-spawn")),
                idle_timeout: Duration::from_secs(60),
                retry_base_ms: 500,
                retry_max_ms: 5_000,
            },
            SupervisionRegistry::new(),
        );
        let reporter = CloudHostReporter::new(
            sigo_environment_store::EnvironmentStore::new(&state),
            runtime.clone(),
            CloudHostConfig {
                enabled: true,
                heartbeat_interval: Duration::from_millis(100),
                idle_hibernate_after: Some(Duration::from_secs(30)),
                service_origin_override: None,
                on_quota_exhausted: None,
                clock: Arc::<FakeClock>::clone(&clock),
            },
            &CancellationToken::new(),
        );

        reporter.spawn();

        // Advance virtual clock beyond the 30s idle window so the next tick triggers hibernation.
        clock.advance(Duration::from_secs(35));
        tokio::time::timeout(Duration::from_secs(2), reporter.wait_stop())
            .await
            .expect("idle hibernation should trigger clean stop");

        assert!(reporter.is_hibernated());
        assert_eq!(runtime.active_pid(), None);
        let recorded_events = events.lock().unwrap().clone();
        assert!(recorded_events.contains(&"http:heartbeat".to_owned()));
        assert_eq!(
            recorded_events.last().map(String::as_str),
            Some("http:hibernate")
        );

        reporter.subscribe_stop().cancel();
        let _ = fs::remove_dir_all(&state);
    }
}
