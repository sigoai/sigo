//! Cloud environment host lifecycle reporter (`CloudEnvironmentDO`, ADR-0030, ADR-0072).
//!
//! Guarantees:
//! - Completely dormant (zero tasks, zero timers, zero wakeups, zero `aws-lc-rs` / TLS init)
//!   unless `SIGO_CLOUD_ENVIRONMENT=1` (or explicitly enabled in `CloudHostConfig`).
//! - Computes `nextScheduledWakeAt` strictly via [`RuntimeSupervisor::next_wake_at()`]
//!   (cached / `query_only` `bots.sqlite` read) and NEVER spawns `sigo-runtime`.
//! - Periodically sends `Sigo-Environment`-signed `/v1/cloud/environments/:id/heartbeat` with
//!   elapsed runtime seconds, idempotent `settlementId`, and `nextWakeAt`.
//! - On `quotaExhausted: true`: flushes active Runtime state (without waking a dormant Runtime),
//!   reports signed `/v1/cloud/environments/:id/hibernate`, and signals the daemon to stop cleanly.
//! - On idle hibernation (when `SIGO_CLOUD_IDLE_HIBERNATE_MS` is configured) or graceful daemon
//!   shutdown: flushes and reports signed `/v1/cloud/environments/:id/hibernate` idempotently.

use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_service_client::cloud::{CloudHeartbeatRequest, CloudHibernateRequest};
use sigo_service_client::signing::EnvironmentSigner;
use sigo_service_client::{ServiceClient, ServiceOrigin};
use tokio::sync::watch;
use uuid::Uuid;

use crate::health::now_unix_ms;
use crate::relay_link::read_environment_snapshot;
use crate::runtime_supervisor::RuntimeSupervisor;

/// Environment variable enabling Cloud environment host reporting (`"1"` enables).
pub const ENV_CLOUD_ENVIRONMENT: &str = "SIGO_CLOUD_ENVIRONMENT";

/// Optional heartbeat interval override in milliseconds (default 15_000, min 100).
pub const ENV_CLOUD_HEARTBEAT_INTERVAL_MS: &str = "SIGO_CLOUD_HEARTBEAT_INTERVAL_MS";

/// Optional idle hibernation threshold in milliseconds (`0` or unset disables local idle stop).
pub const ENV_CLOUD_IDLE_HIBERNATE_MS: &str = "SIGO_CLOUD_IDLE_HIBERNATE_MS";

/// Default keepalive heartbeat interval (15 seconds, matching TS `cloud-reporter.ts`).
pub const DEFAULT_CLOUD_HEARTBEAT_INTERVAL_MS: u64 = 15_000;

const MIN_HEARTBEAT_INTERVAL_MS: u64 = 100;
const CLOUD_HTTP_TIMEOUT: Duration = Duration::from_secs(5);

/// Optional async callback invoked before hibernation when daily Cloud quota hits 100%.
pub type QuotaFlushHook = Arc<dyn Fn() -> Pin<Box<dyn Future<Output = ()> + Send>> + Send + Sync>;

/// Optional clock function for deterministic unit tests.
pub type ClockFn = Arc<dyn Fn() -> i64 + Send + Sync>;

/// Configuration for [`CloudHostReporter`].
#[derive(Clone)]
pub struct CloudHostConfig {
    pub enabled: bool,
    pub heartbeat_interval: Duration,
    pub idle_hibernate_after: Option<Duration>,
    /// Optional explicit Service origin override (for tests without a linked `environment.sqlite`).
    pub service_origin_override: Option<String>,
    /// Optional hook run during quota exhaustion flush BEFORE `/hibernate` is posted.
    pub on_quota_exhausted: Option<QuotaFlushHook>,
    /// Optional custom clock (defaults to wall-clock `now_unix_ms`).
    pub clock: Option<ClockFn>,
}

impl std::fmt::Debug for CloudHostConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CloudHostConfig")
            .field("enabled", &self.enabled)
            .field("heartbeat_interval", &self.heartbeat_interval)
            .field("idle_hibernate_after", &self.idle_hibernate_after)
            .field("service_origin_override", &self.service_origin_override)
            .finish()
    }
}

impl CloudHostConfig {
    /// Reads Cloud host configuration from environment variables.
    ///
    /// Dormant (`enabled: false`) unless `SIGO_CLOUD_ENVIRONMENT=1`.
    pub fn from_env() -> Self {
        let enabled = std::env::var(ENV_CLOUD_ENVIRONMENT).as_deref() == Ok("1");
        let interval_ms = std::env::var(ENV_CLOUD_HEARTBEAT_INTERVAL_MS)
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(DEFAULT_CLOUD_HEARTBEAT_INTERVAL_MS)
            .max(MIN_HEARTBEAT_INTERVAL_MS);
        let idle_hibernate_after = std::env::var(ENV_CLOUD_IDLE_HIBERNATE_MS)
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| v > 0)
            .map(Duration::from_millis);
        Self {
            enabled,
            heartbeat_interval: Duration::from_millis(interval_ms),
            idle_hibernate_after,
            service_origin_override: None,
            on_quota_exhausted: None,
            clock: None,
        }
    }
}

/// Outcome of a single Cloud keepalive heartbeat report.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CloudHeartbeatReport {
    pub sent: bool,
    pub warning80: bool,
    pub quota_exhausted: bool,
}

struct CloudHostInner {
    state_dir: PathBuf,
    runtime: RuntimeSupervisor,
    config: CloudHostConfig,
    last_reported_at_ms: AtomicI64,
    last_activity_at_ms: AtomicI64,
    hibernated: AtomicBool,
    in_flight_tick: AtomicBool,
    stop_tx: watch::Sender<bool>,
    cached_client: Mutex<Option<(String, ServiceClient)>>,
}

/// Resident Cloud environment lifecycle reporter owned by the Host daemon.
#[derive(Clone)]
pub struct CloudHostReporter {
    inner: Arc<CloudHostInner>,
}

impl CloudHostReporter {
    pub fn new(state_dir: PathBuf, runtime: RuntimeSupervisor, config: CloudHostConfig) -> Self {
        let now = config.clock.as_ref().map_or_else(now_unix_ms, |c| c());
        let (stop_tx, _) = watch::channel(false);
        Self {
            inner: Arc::new(CloudHostInner {
                state_dir,
                runtime,
                config,
                last_reported_at_ms: AtomicI64::new(now),
                last_activity_at_ms: AtomicI64::new(now),
                hibernated: AtomicBool::new(false),
                in_flight_tick: AtomicBool::new(false),
                stop_tx,
                cached_client: Mutex::new(None),
            }),
        }
    }

    pub fn from_env(state_dir: PathBuf, runtime: RuntimeSupervisor) -> Self {
        Self::new(state_dir, runtime, CloudHostConfig::from_env())
    }

    /// Returns `true` when Cloud environment host mode is active (`SIGO_CLOUD_ENVIRONMENT=1`).
    pub fn is_enabled(&self) -> bool {
        self.inner.config.enabled
    }

    /// Returns `true` after a hibernation report has been accepted by `CloudEnvironmentDO`.
    pub fn is_hibernated(&self) -> bool {
        self.inner.hibernated.load(Ordering::Acquire)
    }

    /// Records interactive/runtime activity to postpone idle hibernation when enabled.
    pub fn note_activity(&self) {
        if self.inner.config.enabled {
            self.inner
                .last_activity_at_ms
                .store(self.now_ms(), Ordering::Release);
        }
    }

    /// Subscribes to Cloud-initiated daemon stop events (quota exhaustion or idle hibernation).
    pub fn subscribe_stop(&self) -> watch::Receiver<bool> {
        self.inner.stop_tx.subscribe()
    }

    /// Waits until Cloud host mode requests a clean daemon stop (never resolves when dormant).
    pub async fn wait_stop(&self) {
        if !self.inner.config.enabled {
            std::future::pending::<()>().await;
            return;
        }
        let mut rx = self.subscribe_stop();
        let _ = rx.wait_for(|&stopped| stopped).await;
    }

    /// Reads the next scheduled Runtime wake timestamp (epoch ms) WITHOUT ever spawning Runtime.
    pub fn next_scheduled_wake_at(&self) -> Option<i64> {
        self.inner.runtime.next_wake_at()
    }

    /// Spawns the periodic Cloud heartbeat & idle hibernation task.
    ///
    /// Strictly a no-op (zero tasks, zero timers, zero wakeups) when `is_enabled() == false`.
    pub fn spawn(&self, mut shutdown: watch::Receiver<bool>) {
        if !self.inner.config.enabled {
            return;
        }
        let reporter = self.clone();
        tokio::spawn(async move {
            let interval_dur = reporter.inner.config.heartbeat_interval;
            let mut interval = tokio::time::interval(interval_dur);
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            // Skip immediate t=0 tick so we wait one full interval before first periodic heartbeat
            // (matching TS `setInterval`).
            interval.tick().await;

            let mut stop_rx = reporter.subscribe_stop();
            loop {
                let should_tick = tokio::select! {
                    biased;
                    _ = async { let _ = shutdown.wait_for(|&v| v).await; } => false,
                    _ = async { let _ = stop_rx.wait_for(|&v| v).await; } => false,
                    _ = interval.tick() => true,
                };
                if !should_tick || reporter.is_hibernated() {
                    break;
                }
                if reporter
                    .inner
                    .in_flight_tick
                    .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                    .is_err()
                {
                    continue;
                }
                let report = reporter.report_heartbeat_now(None).await;
                reporter
                    .inner
                    .in_flight_tick
                    .store(false, Ordering::Release);
                if report.quota_exhausted || reporter.is_hibernated() {
                    break;
                }
                if reporter.should_idle_hibernate() {
                    reporter.flush_and_hibernate_then_stop("idle").await;
                    break;
                }
            }
        });
    }

    /// Sends one signed heartbeat immediately.
    ///
    /// If `CloudEnvironmentDO` replies `quotaExhausted: true`, flushes active state FIRST,
    /// sends signed `/hibernate`, and signals the daemon to stop cleanly.
    pub async fn report_heartbeat_now(
        &self,
        explicit_delta_seconds: Option<u64>,
    ) -> CloudHeartbeatReport {
        if !self.inner.config.enabled || self.is_hibernated() {
            return CloudHeartbeatReport::default();
        }
        let now = self.now_ms();
        let prev = self.inner.last_reported_at_ms.swap(now, Ordering::AcqRel);
        let delta_seconds = explicit_delta_seconds
            .unwrap_or_else(|| now.saturating_sub(prev).max(0) as u64 / 1_000);
        let next_wake_at = self.next_scheduled_wake_at();

        let Some((client, environment_id, signer)) = self.load_signed_client() else {
            return CloudHeartbeatReport::default();
        };

        let settlement_id = format!("hb-{environment_id}-{}", short_uuid());
        let req = CloudHeartbeatRequest {
            runtime_seconds_delta: delta_seconds,
            settlement_id,
            next_wake_at,
        };

        match client
            .report_cloud_heartbeat(&signer, &environment_id, &req)
            .await
        {
            Ok(resp) => {
                if resp.quota_exhausted {
                    tracing::info!(
                        environment_id = %environment_id,
                        "Cloud daily runtime quota exhausted; flushing state and hibernating"
                    );
                    self.flush_and_hibernate_then_stop("quota_exhausted").await;
                }
                CloudHeartbeatReport {
                    sent: true,
                    warning80: resp.warning80,
                    quota_exhausted: resp.quota_exhausted,
                }
            }
            Err(err) => {
                tracing::debug!(error = %err, "Cloud heartbeat report failed");
                CloudHeartbeatReport::default()
            }
        }
    }

    /// Sends a signed hibernation report idempotently (`POST /v1/cloud/environments/:id/hibernate`).
    ///
    /// Returns `true` if hibernation was accepted (or was already reported).
    pub async fn report_hibernate_now(&self) -> bool {
        if !self.inner.config.enabled {
            return false;
        }
        if self.is_hibernated() {
            return true;
        }
        let now = self.now_ms();
        let prev = self.inner.last_reported_at_ms.swap(now, Ordering::AcqRel);
        let elapsed_seconds = now.saturating_sub(prev).max(0) as u64 / 1_000;
        let next_wake_at = self.next_scheduled_wake_at();

        let Some((client, environment_id, signer)) = self.load_signed_client() else {
            return false;
        };

        let settlement_id = format!("hib-{environment_id}-{}", short_uuid());
        let req = CloudHibernateRequest {
            next_wake_at,
            runtime_seconds_delta: elapsed_seconds,
            settlement_id,
        };

        match client
            .report_cloud_hibernate(&signer, &environment_id, &req)
            .await
        {
            Ok(_) => {
                self.inner.hibernated.store(true, Ordering::Release);
                true
            }
            Err(err) => {
                tracing::debug!(error = %err, "Cloud hibernate report failed");
                false
            }
        }
    }

    async fn flush_and_hibernate_then_stop(&self, reason: &str) {
        if reason == "quota_exhausted"
            && let Some(ref hook) = self.inner.config.on_quota_exhausted
        {
            hook().await;
        }
        // Only flush & drain Runtime if it is ALREADY running — NEVER wake a dormant Runtime!
        if self.inner.runtime.active_pid().is_some() {
            self.inner.runtime.flush_snapshots_if_active().await;
            self.inner.runtime.shutdown().await;
        }
        let _ = self.report_hibernate_now().await;
        let _ = self.inner.stop_tx.send(true);
    }

    fn should_idle_hibernate(&self) -> bool {
        let Some(idle_after) = self.inner.config.idle_hibernate_after else {
            return false;
        };
        if self.inner.runtime.active_pid().is_some() {
            // Active Runtime work counts as activity.
            self.note_activity();
            return false;
        }
        let elapsed_ms = self
            .now_ms()
            .saturating_sub(self.inner.last_activity_at_ms.load(Ordering::Acquire))
            .max(0) as u64;
        elapsed_ms >= idle_after.as_millis() as u64
    }

    fn now_ms(&self) -> i64 {
        self.inner
            .config
            .clock
            .as_ref()
            .map_or_else(now_unix_ms, |c| c())
    }

    fn load_signed_client(&self) -> Option<(ServiceClient, String, EnvironmentSigner)> {
        let snapshot = read_environment_snapshot(&self.inner.state_dir)
            .ok()
            .flatten()
            .filter(|s| s.unlinked_at.is_none())?;
        let pkcs8 = snapshot.identity_pkcs8?;
        let signer = EnvironmentSigner::from_pkcs8(pkcs8.expose_secret()).ok()?;
        let origin_str = self
            .inner
            .config
            .service_origin_override
            .clone()
            .unwrap_or(snapshot.service_origin);
        let client = self.get_or_build_client(&origin_str)?;
        Some((client, snapshot.environment_id, signer))
    }

    fn get_or_build_client(&self, origin_str: &str) -> Option<ServiceClient> {
        {
            let guard = self
                .inner
                .cached_client
                .lock()
                .expect("cloud client lock poisoned");
            if let Some((ref cached_origin, ref client)) = *guard
                && cached_origin == origin_str
            {
                return Some(client.clone());
            }
        }
        let origin = ServiceOrigin::parse(origin_str).ok()?;
        let client = ServiceClient::with_timeout(origin, CLOUD_HTTP_TIMEOUT).ok()?;
        let mut guard = self
            .inner
            .cached_client
            .lock()
            .expect("cloud client lock poisoned");
        *guard = Some((origin_str.to_owned(), client.clone()));
        Some(client)
    }
}

fn short_uuid() -> String {
    let hex = Uuid::new_v4().simple().to_string();
    hex[..12].to_owned()
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;
    use std::sync::atomic::AtomicUsize;

    use rusqlite::{Connection, params};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use crate::paths::ensure_private_socket_dir;
    use crate::runtime_supervisor::RuntimeSupervisorConfig;
    use crate::supervisor::SupervisionRegistry;

    fn temp_state_dir(prefix: &str) -> PathBuf {
        let dir = PathBuf::from("/tmp").join(format!(
            "{prefix}-{}-{}",
            std::process::id(),
            Uuid::new_v4()
        ));
        ensure_private_socket_dir(&dir).unwrap();
        dir
    }

    fn seed_linked_environment(state_dir: &Path, service_origin: &str) -> String {
        let env_id = Uuid::new_v4().to_string();
        let signer = EnvironmentSigner::generate().unwrap();
        let conn = Connection::open(state_dir.join("environment.sqlite")).unwrap();
        conn.execute_batch(
            "CREATE TABLE environment (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), id TEXT NOT NULL);
             CREATE TABLE account_link (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), service TEXT NOT NULL, account_id TEXT NOT NULL, linked_at INTEGER NOT NULL, unlinked_at INTEGER);
             CREATE TABLE relay_identity (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), secret BLOB NOT NULL, public TEXT NOT NULL);",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO environment (singleton, id) VALUES (1, ?1)",
            params![env_id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO account_link (singleton, service, account_id, linked_at, unlinked_at) VALUES (1, ?1, 'acc-1', 1700000000000, NULL)",
            params![service_origin],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO relay_identity (singleton, secret, public) VALUES (1, ?1, ?2)",
            params![signer.pkcs8_der().expose_secret(), signer.public_key_b64u()],
        )
        .unwrap();
        env_id
    }

    fn seed_future_routine(state_dir: &Path, next_run_at_ms: i64) {
        let conn = Connection::open(state_dir.join("bots.sqlite")).unwrap();
        conn.execute_batch(
            "CREATE TABLE bot_bots (id TEXT PRIMARY KEY, status TEXT NOT NULL);
             CREATE TABLE routine_routines (
                 id TEXT PRIMARY KEY,
                 bot_id TEXT NOT NULL,
                 enabled INTEGER NOT NULL,
                 trigger_kind TEXT NOT NULL,
                 next_run_at INTEGER
             );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bot_bots (id, status) VALUES ('bot-1', 'active')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO routine_routines (id, bot_id, enabled, trigger_kind, next_run_at)
             VALUES ('rt-1', 'bot-1', 1, 'schedule', ?1)",
            params![next_run_at_ms],
        )
        .unwrap();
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
        let _env_id = seed_linked_environment(&state, &origin);

        let runtime = RuntimeSupervisor::new(
            RuntimeSupervisorConfig {
                state_dir: state.clone(),
                fallback_environment_id: "env-dormant".to_owned(),
                executable: Some(state.join("nonexistent-runtime")),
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
                enabled: false,
                heartbeat_interval: Duration::from_millis(100),
                idle_hibernate_after: None,
                service_origin_override: None,
                on_quota_exhausted: None,
                clock: None,
            },
        );
        let (_tx, rx) = watch::channel(false);
        reporter.spawn(rx);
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
        let env_id = seed_linked_environment(&state, &origin);
        let future_wake = now_unix_ms() + 3_600_000;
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
            state.clone(),
            runtime.clone(),
            CloudHostConfig {
                enabled: true,
                heartbeat_interval: Duration::from_secs(60),
                idle_hibernate_after: None,
                service_origin_override: None,
                on_quota_exhausted: Some(hook),
                clock: None,
            },
        );

        let mut stop_rx = reporter.subscribe_stop();
        let report = reporter.report_heartbeat_now(Some(45)).await;
        assert!(report.sent);
        assert!(report.warning80);
        assert!(report.quota_exhausted);
        assert!(reporter.is_hibernated());
        assert_eq!(hook_count.load(Ordering::SeqCst), 1);
        assert!(*stop_rx.borrow_and_update());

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
        assert!(supervision.snapshot().is_empty());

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
        let _env_id = seed_linked_environment(&state, &origin);

        let clock_ms = Arc::new(AtomicI64::new(1_700_000_000_000));
        let clock_ref = Arc::clone(&clock_ms);
        let runtime = RuntimeSupervisor::new(
            RuntimeSupervisorConfig {
                state_dir: state.clone(),
                fallback_environment_id: "env-idle".to_owned(),
                executable: Some(state.join("must-never-spawn")),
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
                heartbeat_interval: Duration::from_millis(100),
                idle_hibernate_after: Some(Duration::from_secs(30)),
                service_origin_override: None,
                on_quota_exhausted: None,
                clock: Some(Arc::new(move || clock_ref.load(Ordering::Acquire))),
            },
        );

        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        reporter.spawn(shutdown_rx);

        // Advance virtual clock beyond the 30s idle window so the next tick triggers hibernation.
        clock_ms.fetch_add(35_000, Ordering::AcqRel);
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

        let _ = shutdown_tx.send(true);
        let _ = fs::remove_dir_all(&state);
    }
}
