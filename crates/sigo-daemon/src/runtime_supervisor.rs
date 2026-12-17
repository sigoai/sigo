//! On-demand Runtime host process supervisor, wake scheduler, and transparent prefix RPC forwarder
//! (ADR-0068, ADR-0072).
//!
//! Guarantees:
//! - Zero-boot on Computers with no Bots or Routines (zero Runtime child process, zero idle timers).
//! - On-demand launch on first Runtime RPC or wake event (`request`, `schedule`, `webhook`,
//!   `condition_check`), exiting cleanly after an idle window (default 7 min, `SIGO_RUNTIME_IDLE_MS`).
//! - ADR-0068 exit classification and exponential backoff with degraded reporting in `Hello`/`doctor`.
//! - Strict process isolation: Runtime crashes fail only in-flight Runtime RPCs with structured
//!   `Trailer(Unavailable, "runtime_unavailable")` without disturbing resident daemon terminal streams.

use sigo_types::secret::SecretKey32;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use zeroize::Zeroizing;

#[cfg(unix)]
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};

use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use sigo_channel::mux_frames::StreamOptions;
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions, SessionRole};
use sigo_protocol::environment::v1::{DegradedCapability, DegradedCapabilityCode};
use sigo_protocol::{
    DOMAIN_CODE_RUNTIME_UNAVAILABLE, METHOD_RUNTIME_INTERNAL_BOT_EVENTS,
    METHOD_RUNTIME_INTERNAL_DRAIN, METHOD_RUNTIME_INTERNAL_FLUSH_SNAPSHOTS,
    METHOD_RUNTIME_INTERNAL_IDLE_CHECK, METHOD_RUNTIME_INTERNAL_PREPARE_PREVIEW,
    METHOD_RUNTIME_INTERNAL_RELAY_SYNC, METHOD_RUNTIME_INTERNAL_WAKE,
    METHOD_RUNTIME_INTERNAL_WEBHOOK_DELIVER,
};
use sigo_rpc::{
    FRAME_TRAILER, OpenHeader, RpcCallOptions, RpcClient, StatusCode, Trailer, encode_open_header,
    encode_trailer_frame, in_rpc_span, new_trace_id,
};
use sigo_store::open_query_only_existing;
use tokio::net::UnixStream;
use tokio::process::Command as TokioCommand;
use tokio::sync::{Mutex as AsyncMutex, oneshot};

#[cfg(unix)]
use crate::handoff::dup_inheritable_fd;
use crate::health::{
    DEFAULT_FIRST_RETRY_MS, DEFAULT_MAX_RETRY_MS, now_unix_ms, startup_retry_delay_ms_with_bounds,
};
use crate::live_preview::LivePreviewBroker;
use crate::relay_link::read_environment_snapshot;
use crate::supervisor::SupervisionRegistry;

/// Default Runtime idle exit window (7 minutes — within the ADR-0072 5..10 min range).
pub const DEFAULT_RUNTIME_IDLE_MS: u64 = 7 * 60 * 1000;

/// Environment variable overriding the Runtime idle exit timeout in milliseconds (for testing).
pub const ENV_RUNTIME_IDLE_MS: &str = "SIGO_RUNTIME_IDLE_MS";

/// Environment variable overriding the Runtime executable path (for crash/unavailability testing).
pub const ENV_RUNTIME_EXECUTABLE: &str = "SIGO_RUNTIME_EXECUTABLE";

/// Environment variables overriding ADR-0068 Runtime crash backoff bounds in milliseconds.
pub const ENV_RUNTIME_RETRY_BASE_MS: &str = "SIGO_RUNTIME_RETRY_BASE_MS";
pub const ENV_RUNTIME_RETRY_MAX_MS: &str = "SIGO_RUNTIME_RETRY_MAX_MS";

const BOTS_SQLITE_FILE: &str = "bots.sqlite";
const RUNTIME_MODULE_NAME: &str = "runtime_host";
const RUNTIME_BOOT_TIMEOUT: Duration = Duration::from_secs(10);
const RUNTIME_IDLE_CHECK_TIMEOUT: Duration = Duration::from_secs(5);
const RUNTIME_DRAIN_TIMEOUT: Duration = Duration::from_secs(3);

/// Trigger source for waking the on-demand Runtime process.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RuntimeWakeSource {
    Request,
    Schedule,
    Webhook,
    ConditionCheck,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct InternalWakeRequest {
    source: RuntimeWakeSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
}

/// Acknowledgement returned by a successful Runtime wake.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RuntimeWakeAck {
    pub accepted: bool,
    pub pid: u32,
    pub active_leases: usize,
    pub next_wake_at_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct InternalIdleCheckResponse {
    idle: bool,
    active_leases: usize,
    next_wake_at_ms: Option<i64>,
}

/// Acknowledgement returned by Runtime after ingesting a Relay `webhook:deliver` control frame.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RuntimeWebhookDeliverAck {
    pub ack: bool,
    pub outcome: String,
    pub delivery_id: String,
    pub next_wake_at_ms: Option<i64>,
}

/// Summary returned by Runtime after Relay-ready webhook route sync and mailbox drain.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RuntimeRelaySyncAck {
    pub routes_synced: usize,
    pub deliveries_processed: usize,
    pub next_wake_at_ms: Option<i64>,
}

/// Request sent from `sigo-daemon` to `sigo-runtime` before issuing a Live Preview grant.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InternalPreparePreviewRequest {
    bot_id: String,
    proof_id: String,
    wake: bool,
}

/// Response returned by `sigo-runtime` describing whether a Delivery Proof is previewable.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimePreparePreviewAck {
    pub ok: bool,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub proof_id: Option<String>,
    #[serde(default)]
    pub bot_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub target_url: Option<String>,
}

/// Classified Runtime child exit categories (ADR-0068).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeExitClass {
    /// Expected idle exit or planned daemon shutdown (exit code 0).
    CleanIdle,
    /// Invalid configuration or CLI usage (exit code 2): degrade without tight retry loops.
    FatalConfig,
    /// Unexpected crash, signal (`SIGKILL`), or non-zero failure: degrade and apply backoff.
    Crash,
}

/// Classifies a Runtime process exit under ADR-0068 rules.
pub fn classify_runtime_exit(expected_exit: bool, exit_code: Option<i32>) -> RuntimeExitClass {
    if expected_exit && exit_code == Some(0) {
        RuntimeExitClass::CleanIdle
    } else if exit_code == Some(2) {
        RuntimeExitClass::FatalConfig
    } else {
        RuntimeExitClass::Crash
    }
}

/// Snapshot of durable Runtime demand inspected from `bots.sqlite` without starting Runtime.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RuntimeDemand {
    pub wake_now: bool,
    pub next_wake_at_ms: Option<i64>,
}

/// Lightweight read-only inspection of `<state_dir>/bots.sqlite` (never creates the DB and never
/// starts the Runtime process).
pub fn inspect_runtime_demand(state_dir: &Path, now_ms: i64) -> RuntimeDemand {
    let db_path = state_dir.join(BOTS_SQLITE_FILE);
    if !db_path.exists() {
        return RuntimeDemand::default();
    }
    let Ok(conn) = open_query_only_existing(&db_path, -1024, Duration::from_millis(500)) else {
        // Corrupt or unreadable bots.sqlite is reported by `supervise_non_core_stores` and on
        // explicit Runtime requests; never tight-loop boot Runtime at idle startup.
        return RuntimeDemand::default();
    };

    let has_table = |name: &str| -> bool {
        conn.query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [name],
            |_| Ok(true),
        )
        .unwrap_or(false)
    };

    let mut wake_now = false;
    let mut next_wake_at_ms: Option<i64> = None;

    if has_table("bot_turns")
        && conn
            .query_row(
                "SELECT 1 FROM bot_turns WHERE status = 'running' LIMIT 1",
                [],
                |_| Ok(true),
            )
            .unwrap_or(false)
    {
        wake_now = true;
    }

    if !wake_now
        && has_table("bot_runs")
        && conn
            .query_row(
                "SELECT 1 FROM bot_runs WHERE status IN ('running', 'blocked') LIMIT 1",
                [],
                |_| Ok(true),
            )
            .unwrap_or(false)
    {
        wake_now = true;
    }

    if !wake_now
        && has_table("bot_engine_outbox")
        && conn
            .query_row(
                "SELECT 1 FROM bot_engine_outbox WHERE status = 'pending' LIMIT 1",
                [],
                |_| Ok(true),
            )
            .unwrap_or(false)
    {
        wake_now = true;
    }

    if has_table("routine_routines") {
        let has_bots = has_table("bot_bots");
        let due_sql = if has_bots {
            "SELECT 1 FROM routine_routines r
             LEFT JOIN bot_bots b ON b.id = r.bot_id
             WHERE r.enabled = 1
               AND (b.id IS NULL OR b.status <> 'paused')
               AND r.trigger_kind IN ('schedule', 'condition')
               AND (r.next_run_at IS NULL OR r.next_run_at <= ?1)
             LIMIT 1"
        } else {
            "SELECT 1 FROM routine_routines r
             WHERE r.enabled = 1
               AND r.trigger_kind IN ('schedule', 'condition')
               AND (r.next_run_at IS NULL OR r.next_run_at <= ?1)
             LIMIT 1"
        };
        if conn
            .query_row(due_sql, [now_ms], |_| Ok(true))
            .unwrap_or(false)
        {
            wake_now = true;
        }

        let future_sql = if has_bots {
            "SELECT MIN(r.next_run_at) FROM routine_routines r
             LEFT JOIN bot_bots b ON b.id = r.bot_id
             WHERE r.enabled = 1
               AND (b.id IS NULL OR b.status <> 'paused')
               AND r.trigger_kind IN ('schedule', 'condition')
               AND r.next_run_at IS NOT NULL
               AND r.next_run_at > ?1"
        } else {
            "SELECT MIN(r.next_run_at) FROM routine_routines r
             WHERE r.enabled = 1
               AND r.trigger_kind IN ('schedule', 'condition')
               AND r.next_run_at IS NOT NULL
               AND r.next_run_at > ?1"
        };
        if let Ok(Some(Some(next_at))) = conn
            .query_row(future_sql, [now_ms], |row| row.get::<_, Option<i64>>(0))
            .optional()
        {
            next_wake_at_ms = Some(next_wake_at_ms.map_or(next_at, |cur| cur.min(next_at)));
        }
    }

    RuntimeDemand {
        wake_now,
        next_wake_at_ms,
    }
}

/// Lightweight read-only check for whether `<state_dir>/bots.sqlite` has any persisted
/// Routine webhook endpoints (never creates the DB and never starts Runtime).
pub fn has_webhook_endpoints(state_dir: &Path) -> bool {
    let db_path = state_dir.join(BOTS_SQLITE_FILE);
    if !db_path.exists() {
        return false;
    }
    let Ok(conn) = open_query_only_existing(&db_path, -1024, Duration::from_millis(500)) else {
        return false;
    };
    let has_table = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'routine_webhook_endpoints'",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if !has_table {
        return false;
    }
    conn.query_row(
        "SELECT 1 FROM routine_webhook_endpoints LIMIT 1",
        [],
        |_| Ok(true),
    )
    .unwrap_or(false)
}

const CONNECTORS_VAULT_KEY_FILE: &str = "connectors-vault.key";

/// Read-only inspection of `<state_dir>/bots.sqlite` reporting per-Connector credential
/// degradation without ever creating `bots.sqlite` or spawning `sigo-runtime` (SIGO-851, ADR-0072).
///
/// If a single Connector's encrypted credential blob is tampered/undecryptable or marked
/// `reauth_required`, ONLY that Connector emits a `DegradedCapability` (`CredentialUnavailable`)
/// so `Hello` and `sigo doctor` surface its exact recovery action while every other Connector,
/// Bot, and daemon module stays healthy.
pub fn inspect_connector_degradations(state_dir: &Path) -> Vec<DegradedCapability> {
    let db_path = state_dir.join(BOTS_SQLITE_FILE);
    if !db_path.exists() {
        return Vec::new();
    }
    let Ok(conn) = open_query_only_existing(&db_path, -1024, Duration::from_millis(500)) else {
        return Vec::new();
    };
    let has_table = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'conn_connections'",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if !has_table {
        return Vec::new();
    }

    let Ok(mut stmt) = conn.prepare(
        "SELECT id, environment_id, connector_id, display_name, status, last_error,
                key_version, wrapped_dek, dek_iv, dek_tag,
                secret_ciphertext, secret_iv, secret_tag
         FROM conn_connections
         ORDER BY id ASC",
    ) else {
        return Vec::new();
    };

    type ConnHealthRow = (
        String,
        String,
        String,
        String,
        String,
        Option<String>,
        Option<i64>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    );

    let rows: Vec<ConnHealthRow> = match stmt.query_map([], |r| {
        Ok((
            r.get(0)?,
            r.get(1)?,
            r.get(2)?,
            r.get(3)?,
            r.get(4)?,
            r.get(5)?,
            r.get(6)?,
            r.get(7)?,
            r.get(8)?,
            r.get(9)?,
            r.get(10)?,
            r.get(11)?,
            r.get(12)?,
        ))
    }) {
        Ok(iter) => iter.filter_map(Result::ok).collect(),
        Err(_) => return Vec::new(),
    };

    let mut cached_master_key: Option<Option<SecretKey32>> = None;
    let mut degraded = Vec::new();

    for (
        id,
        environment_id,
        connector_id,
        display_name,
        status,
        last_error,
        key_version,
        wrapped_dek,
        dek_iv,
        dek_tag,
        secret_ciphertext,
        secret_iv,
        secret_tag,
    ) in rows
    {
        if status == "disconnected" {
            continue;
        }
        let recovery_action = format!("Reconnect {display_name} in Connected services (sigo open)");
        if status == "reauth_required" {
            let detail = last_error
                .as_deref()
                .filter(|s| !s.is_empty())
                .unwrap_or("Stored credential requires re-authorization.");
            degraded.push(DegradedCapability {
                module: format!("connector:{id}"),
                code: DegradedCapabilityCode::CredentialUnavailable as i32,
                message: format!(
                    "Connector '{display_name}' ({connector_id}) needs re-authorization: {detail}"
                ),
                recovery_action,
            });
            continue;
        }

        let any_secret = key_version.is_some()
            || wrapped_dek.is_some()
            || dek_iv.is_some()
            || dek_tag.is_some()
            || secret_ciphertext.is_some()
            || secret_iv.is_some()
            || secret_tag.is_some();
        if !any_secret {
            continue;
        }

        let master_key = cached_master_key
            .get_or_insert_with(|| read_connector_vault_key(state_dir))
            .as_ref();
        let readable = master_key.is_some_and(|key| {
            let aad = format!("sigo:conn:v1:{environment_id}:{id}:{connector_id}");
            verify_connector_secret_blob(
                key,
                &aad,
                key_version,
                wrapped_dek.as_deref(),
                dek_iv.as_deref(),
                dek_tag.as_deref(),
                secret_ciphertext.as_deref(),
                secret_iv.as_deref(),
                secret_tag.as_deref(),
            )
        });
        if !readable {
            degraded.push(DegradedCapability {
                module: format!("connector:{id}"),
                code: DegradedCapabilityCode::CredentialUnavailable as i32,
                message: format!(
                    "Connector '{display_name}' ({connector_id}) credential could not be decrypted and needs re-authorization."
                ),
                recovery_action,
            });
        }
    }

    degraded
}

fn read_connector_vault_key(state_dir: &Path) -> Option<SecretKey32> {
    let raw = std::fs::read_to_string(state_dir.join(CONNECTORS_VAULT_KEY_FILE))
        .map(Zeroizing::new)
        .ok()?;
    let trimmed = raw.trim();
    let key = URL_SAFE_NO_PAD
        .decode(trimmed)
        .map(Zeroizing::new)
        .ok()
        .and_then(|decoded| SecretKey32::try_from(decoded.as_slice()).ok())?;
    (*Zeroizing::new(URL_SAFE_NO_PAD.encode(key.expose_secret())) == trimmed).then_some(key)
}

#[allow(clippy::too_many_arguments)]
fn verify_connector_secret_blob(
    master_key: &SecretKey32,
    aad: &str,
    key_version: Option<i64>,
    wrapped_dek: Option<&str>,
    dek_iv: Option<&str>,
    dek_tag: Option<&str>,
    secret_ciphertext: Option<&str>,
    secret_iv: Option<&str>,
    secret_tag: Option<&str>,
) -> bool {
    if key_version != Some(1) {
        return false;
    }
    let (
        Some(wrapped_dek),
        Some(dek_iv),
        Some(dek_tag),
        Some(secret_ciphertext),
        Some(secret_iv),
        Some(secret_tag),
    ) = (
        wrapped_dek,
        dek_iv,
        dek_tag,
        secret_ciphertext,
        secret_iv,
        secret_tag,
    )
    else {
        return false;
    };

    let Ok(dek_bytes) = open_aes_256_gcm_b64(
        master_key.expose_secret(),
        dek_iv,
        aad.as_bytes(),
        wrapped_dek,
        dek_tag,
    ) else {
        return false;
    };
    let Ok(dek) = SecretKey32::try_from(dek_bytes.as_slice()) else {
        return false;
    };
    let plaintext = open_aes_256_gcm_b64(
        dek.expose_secret(),
        secret_iv,
        aad.as_bytes(),
        secret_ciphertext,
        secret_tag,
    );
    let Ok(bytes) = plaintext else {
        return false;
    };
    let Ok(text) = std::str::from_utf8(&bytes) else {
        return false;
    };
    serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .is_some_and(|v| v.is_object())
}

fn open_aes_256_gcm_b64(
    key_bytes: &[u8; 32],
    iv_b64: &str,
    aad: &[u8],
    ciphertext_b64: &str,
    tag_b64: &str,
) -> Result<Zeroizing<Vec<u8>>, ()> {
    let iv_vec = URL_SAFE_NO_PAD.decode(iv_b64).map_err(|_| ())?;
    let iv: [u8; 12] = iv_vec.try_into().map_err(|_| ())?;
    let tag_vec = URL_SAFE_NO_PAD.decode(tag_b64).map_err(|_| ())?;
    let tag: [u8; 16] = tag_vec.try_into().map_err(|_| ())?;
    let ct = URL_SAFE_NO_PAD.decode(ciphertext_b64).map_err(|_| ())?;

    let unbound = UnboundKey::new(&AES_256_GCM, key_bytes).map_err(|_| ())?;
    let key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(iv);
    let mut buf = Zeroizing::new(Vec::with_capacity(ct.len() + 16));
    buf.extend_from_slice(&ct);
    buf.extend_from_slice(&tag);
    let plaintext_len = key
        .open_in_place(nonce, Aad::from(aad), buf.as_mut_slice())
        .map_err(|_| ())?
        .len();
    buf.truncate(plaintext_len);
    Ok(buf)
}

/// Structured error returned when the Runtime process cannot be started or reached.
#[derive(Debug, Clone)]
pub struct RuntimeUnavailable {
    pub message: String,
    pub retry_after_ms: Option<u64>,
}

impl RuntimeUnavailable {
    pub fn into_trailer(self) -> Trailer {
        let mut trailer = Trailer::error(
            StatusCode::Unavailable,
            DOMAIN_CODE_RUNTIME_UNAVAILABLE,
            self.message,
        );
        if let Some(retry_ms) = self.retry_after_ms {
            let mut details = HashMap::new();
            details.insert("retry_after_ms".to_owned(), retry_ms.to_string());
            trailer = trailer.with_details(details);
        }
        trailer
    }
}

/// Configuration for [`RuntimeSupervisor`].
#[derive(Debug, Clone)]
pub struct RuntimeSupervisorConfig {
    pub state_dir: PathBuf,
    pub fallback_environment_id: String,
    pub executable: Option<PathBuf>,
    pub idle_timeout: Duration,
    pub retry_base_ms: u64,
    pub retry_max_ms: u64,
}

impl RuntimeSupervisorConfig {
    pub fn from_env(state_dir: PathBuf, fallback_environment_id: String) -> Self {
        let idle_ms = std::env::var(ENV_RUNTIME_IDLE_MS)
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(DEFAULT_RUNTIME_IDLE_MS)
            .max(50);
        let executable = std::env::var_os(ENV_RUNTIME_EXECUTABLE)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
        let retry_base_ms = std::env::var(ENV_RUNTIME_RETRY_BASE_MS)
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(DEFAULT_FIRST_RETRY_MS);
        let retry_max_ms = std::env::var(ENV_RUNTIME_RETRY_MAX_MS)
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| v >= retry_base_ms)
            .unwrap_or(DEFAULT_MAX_RETRY_MS.max(retry_base_ms));

        Self {
            state_dir,
            fallback_environment_id,
            executable,
            idle_timeout: Duration::from_millis(idle_ms),
            retry_base_ms,
            retry_max_ms,
        }
    }
}

struct ActiveRuntime {
    generation: u64,
    pid: u32,
    session: MuxSession,
    rpc: RpcClient,
    expected_exit: Arc<AtomicBool>,
    exit_rx: AsyncMutex<Option<oneshot::Receiver<RuntimeExitClass>>>,
}

struct SupervisorState {
    active: Option<Arc<ActiveRuntime>>,
    consecutive_failures: u32,
    retry_not_before_ms: Option<i64>,
    last_known_next_wake_at_ms: Option<i64>,
    idle_task: Option<tokio::task::JoinHandle<()>>,
    wake_task: Option<tokio::task::JoinHandle<()>>,
    shutting_down: bool,
}

/// Callback notified whenever Bot or Routine state changes inside `sigo-runtime`.
pub type BotsChangedHook = Arc<dyn Fn() + Send + Sync>;

struct SupervisorInner {
    config: RuntimeSupervisorConfig,
    supervision: SupervisionRegistry,
    live_preview: LivePreviewBroker,
    in_flight: AtomicUsize,
    next_generation: AtomicU64,
    lifecycle_lock: AsyncMutex<()>,
    state: Mutex<SupervisorState>,
    on_bots_changed: Mutex<Option<BotsChangedHook>>,
}

/// On-demand Runtime process supervisor shared by the Host daemon RPC and Relay servers.
#[derive(Clone)]
pub struct RuntimeSupervisor {
    inner: Arc<SupervisorInner>,
}

struct InFlightGuard {
    supervisor: RuntimeSupervisor,
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        let prev = self
            .supervisor
            .inner
            .in_flight
            .fetch_sub(1, Ordering::AcqRel);
        if prev == 1 {
            self.supervisor.arm_idle_timer_if_needed();
        }
    }
}

impl RuntimeSupervisor {
    pub fn new(config: RuntimeSupervisorConfig, supervision: SupervisionRegistry) -> Self {
        let probe_state_dir = config.state_dir.clone();
        supervision.register_probe(move || inspect_connector_degradations(&probe_state_dir));
        Self {
            inner: Arc::new(SupervisorInner {
                config,
                supervision,
                live_preview: LivePreviewBroker::new(),
                in_flight: AtomicUsize::new(0),
                next_generation: AtomicU64::new(1),
                lifecycle_lock: AsyncMutex::new(()),
                state: Mutex::new(SupervisorState {
                    active: None,
                    consecutive_failures: 0,
                    retry_not_before_ms: None,
                    last_known_next_wake_at_ms: None,
                    idle_task: None,
                    wake_task: None,
                    shutting_down: false,
                }),
                on_bots_changed: Mutex::new(None),
            }),
        }
    }

    /// Returns the Host daemon's lazily-started Live Preview broker.
    pub fn live_preview(&self) -> &LivePreviewBroker {
        &self.inner.live_preview
    }

    /// Registers a zero-poll callback invoked whenever Bot DecisionCards, Tasks, or Routines
    /// change in `sigo-runtime` (wired to `NotificationsManager::notify_bots_changed()`).
    pub fn set_on_bots_changed(&self, hook: BotsChangedHook) {
        *self
            .inner
            .on_bots_changed
            .lock()
            .expect("bots changed hook lock") = Some(hook);
    }

    fn notify_bots_changed(&self) {
        let hook = self
            .inner
            .on_bots_changed
            .lock()
            .expect("bots changed hook lock")
            .clone();
        if let Some(cb) = hook {
            cb();
        }
    }

    /// Flushes E2E-encrypted Bot snapshots if `sigo-runtime` is ALREADY running.
    /// Strictly a no-op when Runtime is dormant (NEVER spawns `sigo-runtime`).
    pub async fn flush_snapshots_if_active(&self) {
        let active = {
            let st = self.inner.state.lock().expect("runtime state lock");
            st.active.clone()
        };
        let Some(rt) = active else {
            return;
        };
        let _ = rt
            .rpc
            .unary_bytes(
                METHOD_RUNTIME_INTERNAL_FLUSH_SNAPSHOTS,
                Vec::new(),
                RpcCallOptions {
                    deadline_ms: 5_000,
                    ..Default::default()
                },
            )
            .await;
    }

    fn spawn_bot_events_watcher(&self, runtime: Arc<ActiveRuntime>) {
        let sup = self.clone();
        tokio::spawn(async move {
            let Ok(mut call) = runtime
                .rpc
                .server_stream_bytes(
                    METHOD_RUNTIME_INTERNAL_BOT_EVENTS,
                    Vec::new(),
                    RpcCallOptions {
                        deadline_ms: 0,
                        ..Default::default()
                    },
                )
                .await
            else {
                return;
            };
            while let Ok(Some(_)) = call.recv_response_bytes().await {
                sup.notify_bots_changed();
            }
        });
    }

    /// Reconciles durable Runtime demand at daemon startup without spawning Runtime when unused.
    pub fn reconcile_startup_demand(&self) {
        let demand = inspect_runtime_demand(&self.inner.config.state_dir, now_unix_ms());
        {
            let mut st = self.inner.state.lock().expect("runtime state lock");
            st.last_known_next_wake_at_ms = demand.next_wake_at_ms;
        }
        if demand.wake_now {
            let sup = self.clone();
            tokio::spawn(async move {
                let _ = sup.wake(RuntimeWakeSource::Schedule, None).await;
            });
        } else if let Some(wake_at) = demand.next_wake_at_ms {
            self.schedule_wake_at(Some(wake_at));
        }
    }

    /// Returns the PID of the currently running Runtime child process, or `None` when idle.
    pub fn active_pid(&self) -> Option<u32> {
        self.inner
            .state
            .lock()
            .expect("runtime state lock")
            .active
            .as_ref()
            .map(|rt| rt.pid)
    }

    /// Returns the earliest scheduled future wake timestamp (epoch ms) without spawning Runtime.
    pub fn next_wake_at(&self) -> Option<i64> {
        let cached = self
            .inner
            .state
            .lock()
            .expect("runtime state lock")
            .last_known_next_wake_at_ms;
        if cached.is_some() {
            return cached;
        }
        inspect_runtime_demand(&self.inner.config.state_dir, now_unix_ms()).next_wake_at_ms
    }

    /// Arms or cancels the single supervisor wake timer (never uses periodic polling).
    pub fn schedule_wake_at(&self, wake_at_ms: Option<i64>) {
        let mut st = self.inner.state.lock().expect("runtime state lock");
        st.last_known_next_wake_at_ms = wake_at_ms;
        if let Some(prev) = st.wake_task.take() {
            prev.abort();
        }
        if st.shutting_down {
            return;
        }
        let Some(target_ms) = wake_at_ms else {
            return;
        };
        let delay_ms = target_ms.saturating_sub(now_unix_ms()).max(0) as u64;
        let sup = self.clone();
        st.wake_task = Some(tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            let _ = sup.wake(RuntimeWakeSource::Schedule, None).await;
        }));
    }

    /// Public wake interface for requests, schedules, Relay webhooks, and condition checks.
    pub async fn wake(
        &self,
        source: RuntimeWakeSource,
        detail: Option<String>,
    ) -> Result<RuntimeWakeAck, RuntimeUnavailable> {
        let _guard = self.enter_in_flight();
        let active = self.ensure_active(source).await?;
        let payload = serde_json::to_vec(&InternalWakeRequest { source, detail }).map_err(|e| {
            RuntimeUnavailable {
                message: format!("Failed to encode Runtime wake request: {e}"),
                retry_after_ms: None,
            }
        })?;
        let raw = active
            .rpc
            .unary_bytes(
                METHOD_RUNTIME_INTERNAL_WAKE,
                payload,
                RpcCallOptions {
                    deadline_ms: 5_000,
                    ..Default::default()
                },
            )
            .await
            .map_err(|err| RuntimeUnavailable {
                message: format!("Runtime wake failed: {err}"),
                retry_after_ms: None,
            })?;
        let ack: RuntimeWakeAck =
            serde_json::from_slice(&raw).map_err(|err| RuntimeUnavailable {
                message: format!("Invalid Runtime wake response: {err}"),
                retry_after_ms: None,
            })?;
        self.schedule_wake_at(ack.next_wake_at_ms);
        self.notify_bots_changed();
        Ok(ack)
    }

    /// Wakes Runtime (if stopped) and delivers a Relay `webhook:deliver` JSON payload to
    /// `sigo-runtime`, returning the SQLite-committed acknowledgement before `webhook:ack` is sent.
    pub async fn deliver_relay_webhook(
        &self,
        delivery_json: &str,
    ) -> Result<RuntimeWebhookDeliverAck, RuntimeUnavailable> {
        let _guard = self.enter_in_flight();
        let active = self.ensure_active(RuntimeWakeSource::Webhook).await?;
        let raw = active
            .rpc
            .unary_bytes(
                METHOD_RUNTIME_INTERNAL_WEBHOOK_DELIVER,
                delivery_json.as_bytes().to_vec(),
                RpcCallOptions {
                    deadline_ms: 15_000,
                    ..Default::default()
                },
            )
            .await
            .map_err(|err| RuntimeUnavailable {
                message: format!("Runtime webhook delivery failed: {err}"),
                retry_after_ms: None,
            })?;
        let ack: RuntimeWebhookDeliverAck =
            serde_json::from_slice(&raw).map_err(|err| RuntimeUnavailable {
                message: format!("Invalid Runtime webhook delivery response: {err}"),
                retry_after_ms: None,
            })?;
        self.schedule_wake_at(ack.next_wake_at_ms);
        self.notify_bots_changed();
        Ok(ack)
    }

    /// Wakes Runtime (if stopped) on Relay reconnect to register any unsynced webhook routes and
    /// drain the signed HTTP fallback mailbox.
    pub async fn sync_relay_webhooks(&self) -> Result<RuntimeRelaySyncAck, RuntimeUnavailable> {
        let _guard = self.enter_in_flight();
        let active = self.ensure_active(RuntimeWakeSource::Webhook).await?;
        let raw = active
            .rpc
            .unary_bytes(
                METHOD_RUNTIME_INTERNAL_RELAY_SYNC,
                Vec::new(),
                RpcCallOptions {
                    deadline_ms: 15_000,
                    ..Default::default()
                },
            )
            .await
            .map_err(|err| RuntimeUnavailable {
                message: format!("Runtime relay webhook sync failed: {err}"),
                retry_after_ms: None,
            })?;
        let ack: RuntimeRelaySyncAck =
            serde_json::from_slice(&raw).map_err(|err| RuntimeUnavailable {
                message: format!("Invalid Runtime relay sync response: {err}"),
                retry_after_ms: None,
            })?;
        self.schedule_wake_at(ack.next_wake_at_ms);
        self.notify_bots_changed();
        Ok(ack)
    }

    /// Wakes Runtime (if stopped) to validate a Delivery Proof and optionally wake an `asleep`
    /// Live Preview before `LivePreviewBroker` issues a single-use grant.
    pub async fn prepare_live_preview(
        &self,
        bot_id: &str,
        proof_id: &str,
        wake: bool,
    ) -> Result<RuntimePreparePreviewAck, Trailer> {
        let _guard = self.enter_in_flight();
        let active = self
            .ensure_active(RuntimeWakeSource::Request)
            .await
            .map_err(|unavail| unavail.into_trailer())?;
        let payload = serde_json::to_vec(&InternalPreparePreviewRequest {
            bot_id: bot_id.to_owned(),
            proof_id: proof_id.to_owned(),
            wake,
        })
        .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))?;
        let raw = active
            .rpc
            .unary_bytes(
                METHOD_RUNTIME_INTERNAL_PREPARE_PREVIEW,
                payload,
                RpcCallOptions {
                    deadline_ms: 15_000,
                    ..Default::default()
                },
            )
            .await
            .map_err(|err| match err {
                sigo_rpc::RpcError::Status {
                    status,
                    domain_code,
                    message,
                    details,
                } => Trailer {
                    status,
                    domain_code,
                    message,
                    details,
                },
                other => Trailer::error(
                    StatusCode::Unavailable,
                    DOMAIN_CODE_RUNTIME_UNAVAILABLE,
                    format!("Runtime prepare_live_preview failed: {other}"),
                ),
            })?;
        serde_json::from_slice(&raw)
            .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))
    }

    /// Refreshes the supervisor wake timer from persisted `bots.sqlite` Routine schedules without
    /// spawning Runtime (zero-boot compliant).
    pub fn refresh_wake_schedule_from_db(&self) {
        let now = now_unix_ms();
        let demand = inspect_runtime_demand(&self.inner.config.state_dir, now);
        if demand.wake_now {
            self.schedule_wake_at(Some(now.saturating_add(50)));
        } else {
            self.schedule_wake_at(demand.next_wake_at_ms);
        }
    }

    /// Transparently forwards any Runtime-owned Protobuf RPC stream (unary or streaming) over the
    /// daemon <-> runtime mux, waking Runtime on demand and returning structured
    /// `Trailer(Unavailable, "runtime_unavailable")` if Runtime cannot serve the call.
    ///
    /// Runtime enforces the deadline. The call keeps its trace ID, or gets one here if it has none.
    pub async fn forward_rpc_stream(
        &self,
        incoming: MuxStream,
        mut header: OpenHeader,
        caller_kind: &'static str,
    ) {
        if header.trace_id.is_empty() {
            header.trace_id = new_trace_id();
        }
        let (method, trace_id) = (header.method.clone(), header.trace_id.clone());
        let stream_id = incoming.id();
        let call = self.forward_call(incoming, header);
        in_rpc_span(&method, stream_id, &trace_id, caller_kind, call).await;
    }

    async fn forward_call(&self, incoming: MuxStream, header: OpenHeader) {
        let _guard = self.enter_in_flight();
        let active = match self.ensure_active(RuntimeWakeSource::Request).await {
            Ok(active) => active,
            Err(unavail) => {
                send_trailer_and_close(&incoming, &unavail.into_trailer()).await;
                return;
            }
        };

        let opts = incoming.options();
        let upstream = match active.session.open_stream(
            StreamOptions::new(opts.priority)
                .with_compressible(opts.compressible)
                .with_metadata(encode_open_header(&header)),
        ) {
            Ok(stream) => Arc::new(stream),
            Err(err) => {
                let trailer = Trailer::error(
                    StatusCode::Unavailable,
                    DOMAIN_CODE_RUNTIME_UNAVAILABLE,
                    format!(
                        "Could not open upstream Runtime stream for {}: {err}",
                        header.method
                    ),
                );
                send_trailer_and_close(&incoming, &trailer).await;
                return;
            }
        };

        let incoming = Arc::new(incoming);

        // Client -> Runtime forwarding task.
        let c2r_in = Arc::clone(&incoming);
        let c2r_up = Arc::clone(&upstream);
        let c2r = tokio::spawn(async move {
            loop {
                match c2r_in.recv().await {
                    Ok(Some(frame)) => {
                        if c2r_up.send(frame).await.is_err() {
                            break;
                        }
                    }
                    Ok(None) => {
                        c2r_up.close();
                        break;
                    }
                    Err(_) => {
                        c2r_up.reset();
                        break;
                    }
                }
            }
        });

        // Runtime -> Client forwarding task.
        let r2c_in = Arc::clone(&incoming);
        let r2c_up = Arc::clone(&upstream);
        let r2c = tokio::spawn(async move {
            let mut saw_trailer = false;
            loop {
                let received = tokio::select! {
                    received = r2c_up.recv() => received,
                    // A unary caller half-closes at once, so the other task no longer sees a reset.
                    () = r2c_in.cancelled() => {
                        r2c_up.reset();
                        return;
                    }
                };
                match received {
                    Ok(Some(frame)) => {
                        if frame.first() == Some(&FRAME_TRAILER) {
                            saw_trailer = true;
                        }
                        if r2c_in.send(frame).await.is_err() {
                            r2c_up.reset();
                            return;
                        }
                    }
                    Ok(None) => {
                        if !saw_trailer {
                            send_trailer_and_close(
                                &r2c_in,
                                &Trailer::error(
                                    StatusCode::Unavailable,
                                    DOMAIN_CODE_RUNTIME_UNAVAILABLE,
                                    "Runtime process exited before completing the request.",
                                ),
                            )
                            .await;
                        } else {
                            r2c_in.close();
                        }
                        return;
                    }
                    Err(_) => {
                        if !saw_trailer {
                            send_trailer_and_close(
                                &r2c_in,
                                &Trailer::error(
                                    StatusCode::Unavailable,
                                    DOMAIN_CODE_RUNTIME_UNAVAILABLE,
                                    "Runtime process disconnected mid-request.",
                                ),
                            )
                            .await;
                        } else {
                            r2c_in.close();
                        }
                        return;
                    }
                }
            }
        });

        let _ = r2c.await;
        c2r.abort();
        if header.method.starts_with("/sigo.routines.v1.") {
            self.refresh_wake_schedule_from_db();
            self.notify_bots_changed();
        } else if header.method.starts_with("/sigo.bots.v1.") {
            self.notify_bots_changed();
        }
    }

    /// Gracefully drains and stops the active Runtime process (if any) and cancels timers.
    pub async fn shutdown(&self) {
        self.inner.live_preview.close().await;
        {
            let mut st = self.inner.state.lock().expect("runtime state lock");
            st.shutting_down = true;
            if let Some(t) = st.idle_task.take() {
                t.abort();
            }
            if let Some(t) = st.wake_task.take() {
                t.abort();
            }
        }
        let _lock = self.inner.lifecycle_lock.lock().await;
        let active = {
            let mut st = self.inner.state.lock().expect("runtime state lock");
            st.active.take()
        };
        if let Some(rt) = active {
            self.stop_runtime_gracefully(rt, "Host daemon shutting down")
                .await;
        }
    }

    fn enter_in_flight(&self) -> InFlightGuard {
        self.inner.in_flight.fetch_add(1, Ordering::AcqRel);
        self.cancel_idle_timer();
        InFlightGuard {
            supervisor: self.clone(),
        }
    }

    fn cancel_idle_timer(&self) {
        let mut st = self.inner.state.lock().expect("runtime state lock");
        if let Some(task) = st.idle_task.take() {
            task.abort();
        }
    }

    fn arm_idle_timer_if_needed(&self) {
        let mut st = self.inner.state.lock().expect("runtime state lock");
        if st.shutting_down
            || st.active.is_none()
            || self.inner.in_flight.load(Ordering::Acquire) > 0
        {
            return;
        }
        if st.idle_task.is_some() {
            return;
        }
        let delay = self.inner.config.idle_timeout;
        let sup = self.clone();
        st.idle_task = Some(tokio::spawn(async move {
            tokio::time::sleep(delay).await;
            sup.try_idle_exit().await;
        }));
    }

    async fn try_idle_exit(&self) {
        {
            let mut st = self.inner.state.lock().expect("runtime state lock");
            st.idle_task = None;
            if st.shutting_down
                || st.active.is_none()
                || self.inner.in_flight.load(Ordering::Acquire) > 0
            {
                return;
            }
        }

        let _lock = self.inner.lifecycle_lock.lock().await;
        if self.inner.in_flight.load(Ordering::Acquire) > 0 {
            return;
        }
        let target = {
            let st = self.inner.state.lock().expect("runtime state lock");
            if st.shutting_down {
                return;
            }
            st.active.clone()
        };
        let Some(target) = target else {
            return;
        };

        let check_res = target
            .rpc
            .unary_bytes(
                METHOD_RUNTIME_INTERNAL_IDLE_CHECK,
                Vec::new(),
                RpcCallOptions {
                    deadline_ms: RUNTIME_IDLE_CHECK_TIMEOUT.as_millis() as u64,
                    ..Default::default()
                },
            )
            .await;

        let check = check_res
            .ok()
            .and_then(|bytes| serde_json::from_slice::<InternalIdleCheckResponse>(&bytes).ok());

        if let Some(ref info) = check {
            self.schedule_wake_at(info.next_wake_at_ms);
            if !info.idle || self.inner.in_flight.load(Ordering::Acquire) > 0 {
                self.arm_idle_timer_if_needed();
                return;
            }
        }

        // Remove active handle under lock before draining so any concurrent request waits cleanly
        // on `lifecycle_lock` and starts a fresh Runtime afterwards.
        {
            let mut st = self.inner.state.lock().expect("runtime state lock");
            if st
                .active
                .as_ref()
                .is_some_and(|cur| cur.generation == target.generation)
            {
                st.active = None;
            }
        }

        let pid = target.pid;
        self.stop_runtime_gracefully(target, "idle exit").await;
        emit_runtime_lifecycle_notice(&format!("Runtime worker idle; stopped (pid {pid})."));
        tracing::info!(pid, "Runtime worker idle; stopped (pid {pid}).");
    }

    async fn stop_runtime_gracefully(&self, runtime: Arc<ActiveRuntime>, reason: &str) {
        runtime.expected_exit.store(true, Ordering::Release);
        let _ = runtime
            .rpc
            .unary_bytes(
                METHOD_RUNTIME_INTERNAL_DRAIN,
                Vec::new(),
                RpcCallOptions {
                    deadline_ms: RUNTIME_DRAIN_TIMEOUT.as_millis() as u64,
                    ..Default::default()
                },
            )
            .await;
        runtime.session.close(reason);

        if let Some(exit_rx) = runtime.exit_rx.lock().await.take() {
            let _ = tokio::time::timeout(RUNTIME_DRAIN_TIMEOUT, exit_rx).await;
        }
    }

    async fn ensure_active(
        &self,
        source: RuntimeWakeSource,
    ) -> Result<Arc<ActiveRuntime>, RuntimeUnavailable> {
        {
            let st = self.inner.state.lock().expect("runtime state lock");
            if st.shutting_down {
                return Err(RuntimeUnavailable {
                    message: "Host daemon is shutting down.".to_owned(),
                    retry_after_ms: None,
                });
            }
            if let Some(ref rt) = st.active {
                return Ok(Arc::clone(rt));
            }
        }

        let _lock = self.inner.lifecycle_lock.lock().await;
        {
            let st = self.inner.state.lock().expect("runtime state lock");
            if st.shutting_down {
                return Err(RuntimeUnavailable {
                    message: "Host daemon is shutting down.".to_owned(),
                    retry_after_ms: None,
                });
            }
            if let Some(ref rt) = st.active {
                return Ok(Arc::clone(rt));
            }
            let now = now_unix_ms();
            if let Some(not_before) = st.retry_not_before_ms
                && now < not_before
            {
                let remaining = (not_before - now) as u64;
                return Err(RuntimeUnavailable {
                    message: format!(
                        "Runtime is backing off after {} consecutive failure(s). Retry in {} ms.",
                        st.consecutive_failures, remaining
                    ),
                    retry_after_ms: Some(remaining),
                });
            }
        }

        self.spawn_runtime_locked(source).await
    }

    #[cfg(unix)]
    async fn spawn_runtime_locked(
        &self,
        source: RuntimeWakeSource,
    ) -> Result<Arc<ActiveRuntime>, RuntimeUnavailable> {
        let exe = match &self.inner.config.executable {
            Some(path) => path.clone(),
            None => std::env::current_exe().map_err(|err| {
                self.record_failure(format!("Could not locate sigo executable: {err}"), false)
            })?,
        };

        let (parent_std, child_std) = std::os::unix::net::UnixStream::pair().map_err(|err| {
            self.record_failure(format!("Could not create Runtime socketpair: {err}"), false)
        })?;
        parent_std.set_nonblocking(true).map_err(|err| {
            self.record_failure(format!("Could not configure Runtime socket: {err}"), false)
        })?;

        let inherited_fd = dup_inheritable_fd(child_std.as_raw_fd()).map_err(|err| {
            self.record_failure(
                format!("Could not prepare Runtime channel fd: {err}"),
                false,
            )
        })?;
        // SAFETY: `inherited_fd` is uniquely owned by this guard and dropped right after spawn.
        let inherited_guard = unsafe { OwnedFd::from_raw_fd(inherited_fd) };
        drop(child_std);

        let environment_id = read_environment_snapshot(&self.inner.config.state_dir)
            .ok()
            .flatten()
            .map(|s| s.environment_id)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| self.inner.config.fallback_environment_id.clone());

        let mut cmd = TokioCommand::new(&exe);
        cmd.arg("--internal-runtime")
            .arg("--state-dir")
            .arg(&self.inner.config.state_dir)
            .arg("--environment-id")
            .arg(&environment_id)
            .arg("--fd")
            .arg(inherited_fd.to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit());

        let spawn_res = cmd.spawn();
        // Close parent's copy of the child socket end immediately so child exit produces EOF.
        drop(inherited_guard);

        let mut child = spawn_res.map_err(|err| {
            self.record_failure(
                format!("Failed to spawn Runtime process '{}': {err}", exe.display()),
                false,
            )
        })?;

        let pid = child.id().unwrap_or(0);
        let parent_tokio = UnixStream::from_std(parent_std).map_err(|err| {
            let _ = child.start_kill();
            self.record_failure(format!("Could not attach Runtime socket: {err}"), false)
        })?;
        let session = MuxSession::open_local_unix(
            parent_tokio,
            SessionRole::Initiator,
            SessionOptions::default(),
        )
        .map_err(|err| {
            let _ = child.start_kill();
            self.record_failure(format!("Could not start Runtime mux: {err}"), false)
        })?;
        let rpc = RpcClient::new(session.clone());

        // Verify Runtime finishes booting and opens its SQLite store before admitting traffic.
        // Use `Request` for the readiness handshake so scheduled work runs once in the caller's
        // wake/RPC handler without delaying process readiness.
        let _ = source;
        let boot_payload = serde_json::to_vec(&InternalWakeRequest {
            source: RuntimeWakeSource::Request,
            detail: Some("boot".to_owned()),
        })
        .unwrap_or_default();

        let boot_res = tokio::time::timeout(
            RUNTIME_BOOT_TIMEOUT,
            rpc.unary_bytes(
                METHOD_RUNTIME_INTERNAL_WAKE,
                boot_payload,
                RpcCallOptions {
                    deadline_ms: RUNTIME_BOOT_TIMEOUT.as_millis() as u64,
                    ..Default::default()
                },
            ),
        )
        .await;

        let boot_ok = match boot_res {
            Ok(Ok(raw)) => serde_json::from_slice::<RuntimeWakeAck>(&raw).is_ok(),
            _ => false,
        };

        if !boot_ok {
            session.close("runtime boot failed");
            let _ = child.start_kill();
            let status = tokio::time::timeout(Duration::from_secs(2), child.wait())
                .await
                .ok()
                .and_then(Result::ok);
            let fatal = status.and_then(|s| s.code()) == Some(2);
            return Err(self.record_failure(
                format!(
                    "Runtime process (pid {pid}) failed to become ready (exit: {:?}).",
                    status.and_then(|s| s.code())
                ),
                fatal,
            ));
        }

        let generation = self.inner.next_generation.fetch_add(1, Ordering::AcqRel);
        let expected_exit = Arc::new(AtomicBool::new(false));
        let (exit_tx, exit_rx) = oneshot::channel();

        let runtime = Arc::new(ActiveRuntime {
            generation,
            pid,
            session: session.clone(),
            rpc,
            expected_exit: Arc::clone(&expected_exit),
            exit_rx: AsyncMutex::new(Some(exit_rx)),
        });

        {
            let mut st = self.inner.state.lock().expect("runtime state lock");
            st.active = Some(Arc::clone(&runtime));
            st.consecutive_failures = 0;
            st.retry_not_before_ms = None;
        }
        self.spawn_bot_events_watcher(Arc::clone(&runtime));
        self.inner.supervision.recover(RUNTIME_MODULE_NAME);
        emit_runtime_lifecycle_notice(&format!("Runtime process active (pid {pid})."));
        tracing::info!(pid, "Runtime process active (pid {pid}).");

        // Dedicated reaper task detects unexpected Runtime exits / SIGKILL immediately.
        let watcher_sup = self.clone();
        let watcher_session = session;
        let watcher_expected = expected_exit;
        tokio::spawn(async move {
            let status = child.wait().await.ok();
            let code = status.and_then(|s| s.code());
            let was_expected = watcher_expected.load(Ordering::Acquire);
            let exit_class = classify_runtime_exit(was_expected, code);
            watcher_session.close("runtime process exited");
            watcher_sup.handle_runtime_exit(generation, pid, exit_class, code);
            let _ = exit_tx.send(exit_class);
        });

        Ok(runtime)
    }

    #[cfg(not(unix))]
    async fn spawn_runtime_locked(
        &self,
        _source: RuntimeWakeSource,
    ) -> Result<Arc<ActiveRuntime>, RuntimeUnavailable> {
        Err(self.record_failure("On-demand Runtime requires Unix socketpairs.", true))
    }

    fn handle_runtime_exit(
        &self,
        generation: u64,
        pid: u32,
        exit_class: RuntimeExitClass,
        exit_code: Option<i32>,
    ) {
        let mut st = self.inner.state.lock().expect("runtime state lock");
        let was_active = st
            .active
            .as_ref()
            .is_some_and(|cur| cur.generation == generation);
        if was_active {
            st.active = None;
            if let Some(t) = st.idle_task.take() {
                t.abort();
            }
        }
        if st.shutting_down {
            return;
        }
        match exit_class {
            RuntimeExitClass::CleanIdle => {
                st.consecutive_failures = 0;
                st.retry_not_before_ms = None;
                drop(st);
                self.inner.supervision.recover(RUNTIME_MODULE_NAME);
            }
            RuntimeExitClass::FatalConfig => {
                st.consecutive_failures = st.consecutive_failures.saturating_add(1);
                let delay_ms = self.inner.config.retry_max_ms;
                st.retry_not_before_ms = Some(now_unix_ms().saturating_add(delay_ms as i64));
                drop(st);
                self.inner.supervision.degrade(
                    RUNTIME_MODULE_NAME,
                    DegradedCapabilityCode::RuntimeUnavailable,
                    format!(
                        "Runtime process (pid {pid}) exited with configuration error (code 2)."
                    ),
                    "sigo daemon logs",
                );
            }
            RuntimeExitClass::Crash => {
                st.consecutive_failures = st.consecutive_failures.saturating_add(1);
                let failures = st.consecutive_failures;
                let delay_ms = startup_retry_delay_ms_with_bounds(
                    failures,
                    self.inner.config.retry_base_ms,
                    self.inner.config.retry_max_ms,
                );
                st.retry_not_before_ms =
                    (delay_ms > 0).then(|| now_unix_ms().saturating_add(delay_ms as i64));
                drop(st);
                self.inner.supervision.degrade(
                    RUNTIME_MODULE_NAME,
                    DegradedCapabilityCode::RuntimeUnavailable,
                    format!(
                        "Runtime process (pid {pid}) exited unexpectedly (code: {exit_code:?}, consecutive failures: {failures})."
                    ),
                    "sigo doctor",
                );
                emit_runtime_lifecycle_notice(&format!("Runtime worker exited (pid {pid})."));
                tracing::warn!(
                    pid,
                    exit_code = ?exit_code,
                    consecutive_failures = failures,
                    retry_delay_ms = delay_ms,
                    "Runtime process crashed; resident daemon unaffected"
                );
            }
        }
    }

    fn record_failure(&self, message: String, fatal: bool) -> RuntimeUnavailable {
        let mut st = self.inner.state.lock().expect("runtime state lock");
        st.consecutive_failures = st.consecutive_failures.saturating_add(1);
        let failures = st.consecutive_failures;
        let delay_ms = if fatal {
            self.inner.config.retry_max_ms
        } else {
            startup_retry_delay_ms_with_bounds(
                failures,
                self.inner.config.retry_base_ms,
                self.inner.config.retry_max_ms,
            )
        };
        if delay_ms > 0 {
            st.retry_not_before_ms = Some(now_unix_ms().saturating_add(delay_ms as i64));
        }
        drop(st);

        self.inner.supervision.degrade(
            RUNTIME_MODULE_NAME,
            DegradedCapabilityCode::RuntimeUnavailable,
            message.clone(),
            "sigo daemon logs",
        );

        RuntimeUnavailable {
            message,
            retry_after_ms: (delay_ms > 0).then_some(delay_ms),
        }
    }
}

async fn send_trailer_and_close(stream: &MuxStream, trailer: &Trailer) {
    if stream.is_cancelled() {
        return;
    }
    let _ = stream.send(encode_trailer_frame(trailer)).await;
    stream.close();
}

/// Emits human-readable Runtime lifecycle notices to stdout when running foreground
/// `sigo daemon run` without `--json` (matching TS Host daemon stdout diagnostics).
///
/// Writes directly to fd 1 on Unix because `sigo::run_env()` holds Rust's reentrant
/// `std::io::stdout().lock()` on the main thread for the lifetime of `daemon run`.
fn emit_runtime_lifecycle_notice(line: &str) {
    let mut is_daemon_run = false;
    let mut is_json = false;
    for arg in std::env::args_os() {
        if arg == "run" || arg == "start" {
            is_daemon_run = true;
        } else if arg == "--json" {
            is_json = true;
        }
    }
    if is_daemon_run && !is_json {
        #[cfg(unix)]
        {
            let mut msg = String::with_capacity(line.len() + 1);
            msg.push_str(line);
            msg.push('\n');
            let bytes = msg.as_bytes();
            // SAFETY: writing a short (< PIPE_BUF) valid UTF-8 byte slice to `STDOUT_FILENO`.
            unsafe {
                let _ = libc::write(
                    libc::STDOUT_FILENO,
                    bytes.as_ptr().cast::<libc::c_void>(),
                    bytes.len(),
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use sigo_store::ensure_private_dir;
    use uuid::Uuid;

    use super::*;

    fn temp_state_dir(prefix: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
        ensure_private_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn exit_classification_matches_adr_0068() {
        assert_eq!(
            classify_runtime_exit(true, Some(0)),
            RuntimeExitClass::CleanIdle
        );
        assert_eq!(
            classify_runtime_exit(false, Some(0)),
            RuntimeExitClass::Crash
        );
        assert_eq!(
            classify_runtime_exit(false, Some(2)),
            RuntimeExitClass::FatalConfig
        );
        assert_eq!(classify_runtime_exit(false, None), RuntimeExitClass::Crash);
        assert_eq!(
            classify_runtime_exit(false, Some(1)),
            RuntimeExitClass::Crash
        );
    }

    #[test]
    fn empty_state_dir_has_zero_runtime_demand_and_creates_no_files() {
        let dir = temp_state_dir("sigo-rt-demand");
        let demand = inspect_runtime_demand(&dir, now_unix_ms());
        assert!(!demand.wake_now);
        assert_eq!(demand.next_wake_at_ms, None);
        assert!(!dir.join(BOTS_SQLITE_FILE).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn broken_runtime_executable_reports_degraded_and_backs_off() {
        let dir = temp_state_dir("sigo-rt-unavail");
        let supervision = SupervisionRegistry::new();
        let sup = RuntimeSupervisor::new(
            RuntimeSupervisorConfig {
                state_dir: dir.clone(),
                fallback_environment_id: "env-test".to_owned(),
                executable: Some(dir.join("missing-sigo-runtime-bin")),
                idle_timeout: Duration::from_secs(60),
                retry_base_ms: 500,
                retry_max_ms: 5_000,
            },
            supervision.clone(),
        );

        // Attempt 1 fails immediately (0 ms backoff per ADR-0068) and marks runtime degraded.
        let err1 = sup
            .wake(RuntimeWakeSource::Request, None)
            .await
            .unwrap_err();
        assert_eq!(err1.retry_after_ms, None);
        let degraded = supervision.snapshot();
        assert_eq!(degraded.len(), 1);
        assert_eq!(degraded[0].module, "runtime_host");
        assert_eq!(
            degraded[0].code,
            DegradedCapabilityCode::RuntimeUnavailable as i32
        );

        // Attempt 2 triggers exponential backoff (500 ms).
        let err2 = sup
            .wake(RuntimeWakeSource::Request, None)
            .await
            .unwrap_err();
        assert_eq!(err2.retry_after_ms, Some(500));

        // Attempt 3 while within backoff window fails fast with retry_after_ms.
        let err3 = sup
            .wake(RuntimeWakeSource::Request, None)
            .await
            .unwrap_err();
        assert!(err3.retry_after_ms.is_some());

        sup.shutdown().await;
        let _ = fs::remove_dir_all(&dir);
    }
}
