//! Cloud environment host lifecycle reporter (`CloudEnvironmentDO`, ADR-0030, ADR-0072).
//!
//! Guarantees:
//! - Completely dormant (zero tasks, zero timers, zero wakeups, zero `aws-lc-rs` / TLS init)
//!   unless `SIGO_CLOUD_ENVIRONMENT=1` (or explicitly enabled in `CloudHostConfig`).
//! - Computes `nextScheduledWakeAt` strictly via [`RuntimeSupervisor::next_wake_at()`]
//!   (cached `runtime-state.pb` snapshot demand) and NEVER spawns `sigo-runtime`.
//! - Periodically sends `Sigo-Environment`-signed `/v1/cloud/environments/:id/heartbeat` with
//!   elapsed runtime seconds, idempotent `settlementId`, and `nextWakeAt`.
//! - On `quotaExhausted: true`: flushes active Runtime state (without waking a dormant Runtime),
//!   reports signed `/v1/cloud/environments/:id/hibernate`, and signals the daemon to stop cleanly.
//! - On idle hibernation (when `SIGO_CLOUD_IDLE_HIBERNATE_MS` is configured) or graceful daemon
//!   shutdown: flushes and reports signed `/v1/cloud/environments/:id/hibernate` idempotently.

use sigo_environment_store::EnvironmentStore;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_service_client::EnvironmentSigner;
use sigo_service_client::{CloudHeartbeatRequest, CloudHibernateRequest};
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_types::BoxFuture;
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::watch;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

use crate::RelayRuntime;

/// Environment variable enabling Cloud environment host reporting (`"1"` enables).
const ENV_CLOUD_ENVIRONMENT: &str = "SIGO_CLOUD_ENVIRONMENT";

/// Optional heartbeat interval override in milliseconds (default 15_000, min 100).
const ENV_CLOUD_HEARTBEAT_INTERVAL_MS: &str = "SIGO_CLOUD_HEARTBEAT_INTERVAL_MS";

/// Optional idle hibernation threshold in milliseconds (`0` or unset disables local idle stop).
const ENV_CLOUD_IDLE_HIBERNATE_MS: &str = "SIGO_CLOUD_IDLE_HIBERNATE_MS";

/// Default keepalive heartbeat interval (15 seconds, matching TS `cloud-reporter.ts`).
const DEFAULT_CLOUD_HEARTBEAT_INTERVAL_MS: u64 = 15_000;

const MIN_HEARTBEAT_INTERVAL_MS: u64 = 100;
const CLOUD_HTTP_TIMEOUT: Duration = Duration::from_secs(5);

/// Optional async callback invoked before hibernation when daily Cloud quota hits 100%.
pub type QuotaFlushHook = Arc<dyn Fn() -> BoxFuture<'static, ()> + Send + Sync>;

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
    pub clock: Arc<dyn Clock>,
}

impl std::fmt::Debug for CloudHostConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CloudHostConfig")
            .field("enabled", &self.enabled)
            .field("heartbeat_interval", &self.heartbeat_interval)
            .field("idle_hibernate_after", &self.idle_hibernate_after)
            .field("service_origin_override", &self.service_origin_override)
            .finish_non_exhaustive()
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
            clock: Arc::new(SystemClock),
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
    store: EnvironmentStore,
    runtime: Arc<dyn RelayRuntime>,
    config: CloudHostConfig,
    last_reported_at_ms: AtomicI64,
    last_activity_at_ms: AtomicI64,
    hibernated: AtomicBool,
    in_flight_tick: AtomicBool,
    stop_tx: watch::Sender<bool>,
    cached_client: Mutex<Option<(String, ServiceClient)>>,
    tasks: TaskTracker,
}

/// Resident Cloud environment lifecycle reporter owned by the Host daemon.
#[derive(Clone)]
pub struct CloudHostReporter {
    inner: Arc<CloudHostInner>,
}

impl CloudHostReporter {
    pub fn new(
        store: EnvironmentStore,
        runtime: impl RelayRuntime,
        config: CloudHostConfig,
    ) -> Self {
        let now = config.clock.now().0;
        let (stop_tx, _) = watch::channel(false);
        Self {
            inner: Arc::new(CloudHostInner {
                store,
                runtime: Arc::new(runtime),
                config,
                last_reported_at_ms: AtomicI64::new(now),
                last_activity_at_ms: AtomicI64::new(now),
                hibernated: AtomicBool::new(false),
                in_flight_tick: AtomicBool::new(false),
                stop_tx,
                cached_client: Mutex::new(None),
                tasks: TaskTracker::new(),
            }),
        }
    }

    pub fn from_env(store: EnvironmentStore, runtime: impl RelayRuntime) -> Self {
        Self::new(store, runtime, CloudHostConfig::from_env())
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

    /// Spawns the periodic Cloud heartbeat & idle hibernation task.
    ///
    /// Strictly a no-op (zero tasks, zero timers, zero wakeups) when `is_enabled() == false`.
    pub fn spawn(&self, mut shutdown: watch::Receiver<bool>) {
        if !self.inner.config.enabled {
            return;
        }
        let reporter = self.clone();
        self.inner.tasks.spawn(async move {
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
                    () = async { let _ = shutdown.wait_for(|&v| v).await; } => false,
                    () = async { let _ = stop_rx.wait_for(|&v| v).await; } => false,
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
            .unwrap_or_else(|| u64::try_from(now.saturating_sub(prev)).unwrap_or(0) / 1_000);

        let Some((client, environment_id, signer)) = self.load_signed_client().await else {
            return CloudHeartbeatReport::default();
        };

        let Ok(settlement_id) = format!("hb-{environment_id}-{}", short_uuid()).parse() else {
            return CloudHeartbeatReport::default();
        };
        let req = CloudHeartbeatRequest {
            runtime_seconds_delta: delta_seconds,
            settlement_id,
            next_wake_at: self.inner.runtime.next_wake_at(),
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
        let elapsed_seconds = u64::try_from(now.saturating_sub(prev)).unwrap_or(0) / 1_000;

        let Some((client, environment_id, signer)) = self.load_signed_client().await else {
            return false;
        };

        let Ok(settlement_id) = format!("hib-{environment_id}-{}", short_uuid()).parse() else {
            return false;
        };
        let req = CloudHibernateRequest {
            next_wake_at: self.inner.runtime.next_wake_at(),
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
        if self.inner.runtime.active() {
            self.inner.runtime.flush_and_stop().await;
        }
        let _ = self.report_hibernate_now().await;
        self.inner.stop_tx.send_replace(true);
    }

    fn should_idle_hibernate(&self) -> bool {
        let Some(idle_after) = self.inner.config.idle_hibernate_after else {
            return false;
        };
        if self.inner.runtime.active() {
            // Active Runtime work counts as activity.
            self.note_activity();
            return false;
        }
        let elapsed_ms = self
            .now_ms()
            .saturating_sub(self.inner.last_activity_at_ms.load(Ordering::Acquire));
        u128::try_from(elapsed_ms).unwrap_or(0) >= idle_after.as_millis()
    }

    fn now_ms(&self) -> i64 {
        self.inner.config.clock.now().0
    }

    async fn load_signed_client(
        &self,
    ) -> Option<(
        ServiceClient,
        sigo_types::id::EnvironmentId,
        EnvironmentSigner,
    )> {
        let snapshot = self.inner.store.read_link_snapshot().await.ok()??;
        if snapshot.ended.is_some() {
            return None;
        }
        let pkcs8 = snapshot.identity_pkcs8?;
        let signer = EnvironmentSigner::from_pkcs8(pkcs8.expose_secret()).ok()?;
        let origin = self
            .inner
            .config
            .service_origin_override
            .as_deref()
            .unwrap_or(&snapshot.service_origin);
        let client = self.get_or_build_client(origin)?;
        Some((client, snapshot.environment_id, signer))
    }

    fn get_or_build_client(&self, origin_str: &str) -> Option<ServiceClient> {
        let mut cache = self.inner.cached_client.lock_unpoisoned();
        if let Some((cached_origin, client)) = cache.as_ref()
            && cached_origin == origin_str
        {
            return Some(client.clone());
        }
        let origin = ServiceOrigin::parse(origin_str).ok()?;
        let client = ServiceClient::with_timeout(origin, CLOUD_HTTP_TIMEOUT).ok()?;
        *cache = Some((origin_str.to_owned(), client.clone()));
        Some(client)
    }
}

fn short_uuid() -> String {
    let hex = Uuid::new_v4().simple().to_string();
    hex[..12].to_owned()
}
