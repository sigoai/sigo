//! Multi-source `herdr-core` discovery, persisted selection, structured connection log ring,
//! and power suspend/resume recovery for `CoreManagementService` (ADR-0072, SIGO-840).

use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, FileTypeExt};

use herdr_client::session::{CoreSession, CoreSessionOptions};
use herdr_client::types::TerminalListParams;
use prost::Message;
use rusqlite::{Connection, params};
use sigo_channel::rpc::{RpcServer, StatusCode, Trailer};
use sigo_protocol::environment::v1::{
    CoreCandidate, CoreDiagnostics, CoreHealthState, CoreLogEntry, CorePowerEventKind,
    CorePowerState, CoreReport, CoreSelectOutcome, CoreSource, CoreSourceKind,
    DegradedCapabilityCode, GetAccountLinkStatusRequest, GetCoreLogRequest, GetCoreLogResponse,
    GetCoreStateRequest, GetCoreStateResponse, GetHostDaemonStatusRequest,
    GetHostDaemonStatusResponse, GetLocalEnvironmentRequest, LinkAccountRequest,
    ReportCorePowerRequest, ReportCorePowerResponse, SelectCoreRequest, SelectCoreResponse,
};
use sigo_protocol::{
    DOMAIN_CODE_INVALID_REQUEST, DOMAIN_CODE_OWNER_ONLY, METHOD_CORE_GET_ACCOUNT_LINK_STATUS,
    METHOD_CORE_GET_CORE_LOG, METHOD_CORE_GET_CORE_STATE, METHOD_CORE_GET_HOST_DAEMON_STATUS,
    METHOD_CORE_GET_LOCAL_ENVIRONMENT, METHOD_CORE_LINK_ACCOUNT, METHOD_CORE_REPORT_CORE_POWER,
    METHOD_CORE_SELECT_CORE,
};
use sigo_store::open_query_only_existing;
use tokio::sync::watch;

use crate::access::SessionCaller;
use crate::account_link::AccountLinkError;
use crate::core_probe::CoreConfig;
use crate::rpc_server::DaemonRpcState;
use crate::supervisor::SupervisionRegistry;

const ENVIRONMENT_DB_FILE: &str = "environment.sqlite";
const MAX_CORE_SOCKET_PATH: usize = 4096;
const MAX_LOG_ENTRIES: usize = 200;
const MAX_LOG_SOCKET_LEN: usize = 256;
const MAX_LOG_DETAIL_LEN: usize = 512;
const CORE_CONNECT_TIMEOUT: Duration = Duration::from_millis(2_000);

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn is_sensitive_token(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    lower.contains("bearer")
        || lower.contains("token")
        || lower.contains("secret")
        || lower.contains("password")
        || lower.contains("cookie")
        || lower.contains("authorization")
        || lower.contains("private_key")
        || lower.contains("private-key")
        || lower.contains("privatekey")
}

fn has_control_char(raw: &str) -> bool {
    raw.bytes().any(|b| b <= 0x1f || b == 0x7f)
}

fn sanitize_code(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
        || is_sensitive_token(trimmed)
    {
        return "unknown_error".to_owned();
    }
    trimmed.to_owned()
}

fn sanitize_socket(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let cleaned = trimmed
        .split(['?', '#', ' ', '\t', '\r', '\n'])
        .next()
        .unwrap_or("");
    if cleaned.is_empty() || is_sensitive_token(cleaned) || has_control_char(cleaned) {
        return "<redacted>".to_owned();
    }
    if cleaned.len() > MAX_LOG_SOCKET_LEN {
        cleaned.chars().take(MAX_LOG_SOCKET_LEN).collect()
    } else {
        cleaned.to_owned()
    }
}

fn format_safe_detail(sockets: &[String]) -> String {
    let safe: Vec<String> = sockets
        .iter()
        .map(|s| sanitize_socket(s))
        .filter(|s| !s.is_empty())
        .collect();
    if safe.is_empty() {
        return String::new();
    }
    let joined = safe.join(", ");
    if joined.len() > MAX_LOG_DETAIL_LEN {
        joined.chars().take(MAX_LOG_DETAIL_LEN).collect()
    } else {
        joined
    }
}

/// Validates a user-provided core socket path (absolute POSIX path, no control characters).
pub fn validate_core_socket_path(socket: &str) -> Result<String, &'static str> {
    if socket.is_empty() || socket.len() > MAX_CORE_SOCKET_PATH || has_control_char(socket) {
        return Err("Invalid core socket path.");
    }
    if !Path::new(socket).is_absolute() {
        return Err("Core socket path must be absolute.");
    }
    Ok(socket.to_owned())
}

/// Scans local `herdr-core` Unix domain sockets matching `local-core-sockets.ts`:
/// - `$XDG_RUNTIME_DIR/herdr-core/*.sock` (plus `/run/user/<uid>/herdr-core` on Linux)
/// - `$XDG_STATE_HOME/herdr-core/<name>/<name>.sock` (or `~/.local/state/herdr-core/<name>/<name>.sock`)
///
/// Excludes `.holder.` sockets, honors `HC_SESSION`, deduplicates by canonical path keeping the
/// shortest path, and returns sorted paths.
pub fn scan_local_core_sockets() -> Vec<PathBuf> {
    let mut runtime_roots = Vec::new();
    if let Ok(xdg) = std::env::var("XDG_RUNTIME_DIR")
        && !xdg.is_empty()
        && Path::new(&xdg).is_absolute()
    {
        runtime_roots.push(PathBuf::from(xdg));
    }
    #[cfg(target_os = "linux")]
    {
        let run_user = PathBuf::from(format!("/run/user/{}", crate::paths::current_euid()));
        if !runtime_roots.contains(&run_user) {
            runtime_roots.push(run_user);
        }
    }

    let state_base = std::env::var("XDG_STATE_HOME")
        .ok()
        .filter(|v| !v.is_empty() && Path::new(v).is_absolute())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var("HOME")
                .ok()
                .filter(|v| !v.is_empty())
                .map(|home| PathBuf::from(home).join(".local").join("state"))
        });

    let mut raw_paths = Vec::new();

    for root in runtime_roots {
        let dir = root.join("herdr-core");
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if is_candidate_socket(&path) {
                    raw_paths.push(path);
                }
            }
        }
    }

    if let Some(base) = state_base {
        let state_dir = base.join("herdr-core");
        if let Ok(entries) = fs::read_dir(&state_dir) {
            for entry in entries.flatten() {
                let Ok(file_type) = entry.file_type() else {
                    continue;
                };
                if !file_type.is_dir() {
                    continue;
                }
                let name = entry.file_name();
                let Some(name_str) = name.to_str() else {
                    continue;
                };
                let candidate = entry.path().join(format!("{name_str}.sock"));
                if is_candidate_socket(&candidate) {
                    raw_paths.push(candidate);
                }
            }
        }
    }

    let session_filter = std::env::var("HC_SESSION")
        .ok()
        .filter(|v| !v.is_empty())
        .map(|s| format!("{s}.sock"));

    let mut by_canonical: BTreeMap<PathBuf, PathBuf> = BTreeMap::new();
    for path in raw_paths {
        if let Some(ref wanted) = session_filter
            && path.file_name().and_then(|n| n.to_str()) != Some(wanted.as_str())
        {
            continue;
        }
        let identity = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
        match by_canonical.get(&identity) {
            Some(existing) if existing.as_os_str().len() <= path.as_os_str().len() => {}
            _ => {
                by_canonical.insert(identity, path);
            }
        }
    }

    let mut sockets: Vec<PathBuf> = by_canonical.into_values().collect();
    sockets.sort();
    sockets
}

fn is_candidate_socket(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if !name.ends_with(".sock") || name.contains(".holder.") {
        return false;
    }
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        meta.file_type().is_socket()
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        false
    }
}

/// Reads the persisted core selection from `<state_dir>/environment.sqlite` without mutating disk.
pub fn read_saved_core_selection(state_dir: &Path) -> Option<PathBuf> {
    let db_path = state_dir.join(ENVIRONMENT_DB_FILE);
    if !db_path.exists() {
        return None;
    }
    let conn = open_query_only_existing(&db_path, -1024, Duration::from_secs(2)).ok()?;
    let has_table: bool = conn
        .query_row(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'core_selection'",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if !has_table {
        return None;
    }
    let socket: String = conn
        .query_row(
            "SELECT socket FROM core_selection WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .ok()?;
    validate_core_socket_path(&socket).ok().map(PathBuf::from)
}

/// Persists the selected core socket into `<state_dir>/environment.sqlite`.
pub fn save_core_selection(state_dir: &Path, socket: &str) -> Result<(), String> {
    let validated = validate_core_socket_path(socket).map_err(str::to_owned)?;
    if !state_dir.exists() {
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        builder.mode(0o700);
        builder
            .create(state_dir)
            .map_err(|err| format!("failed to create state directory: {err}"))?;
    }
    let conn = Connection::open(state_dir.join(ENVIRONMENT_DB_FILE))
        .map_err(|err| format!("failed to open environment.sqlite: {err}"))?;
    let _ = conn.busy_timeout(Duration::from_secs(5));
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS core_selection (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            socket TEXT NOT NULL,
            selected_at INTEGER NOT NULL
        );",
    )
    .map_err(|err| err.to_string())?;
    conn.execute(
        "INSERT OR REPLACE INTO core_selection (singleton, socket, selected_at) VALUES (1, ?1, ?2)",
        params![validated, now_unix_ms()],
    )
    .map_err(|err| err.to_string())?;
    Ok(())
}

/// Input for recording a structured core connection log entry.
#[derive(Debug, Clone)]
pub struct CoreLogRecord {
    pub kind: &'static str,
    pub scope: &'static str,
    pub stage: &'static str,
    pub code: String,
    pub outcome: &'static str,
    pub sockets: Vec<String>,
    pub duration_ms: Option<u32>,
    pub attempt: Option<u32>,
    pub generation: Option<u32>,
}

struct CoreLogInner {
    entries: VecDeque<CoreLogEntry>,
    had_failure: bool,
}

/// Bounded in-memory ring buffer of structured core connection log entries (max 200 entries).
#[derive(Clone)]
pub struct CoreLog {
    inner: Arc<Mutex<CoreLogInner>>,
}

impl Default for CoreLog {
    fn default() -> Self {
        Self::new()
    }
}

impl CoreLog {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(CoreLogInner {
                entries: VecDeque::with_capacity(64),
                had_failure: false,
            })),
        }
    }

    pub fn record(&self, input: CoreLogRecord) {
        let code = sanitize_code(&input.code);
        let detail = format_safe_detail(&input.sockets);
        let mut guard = self.inner.lock().expect("core log lock poisoned");

        if input.kind == "unreachable" || input.kind == "reconnecting" {
            guard.had_failure = true;
        } else if input.kind == "connected" {
            guard.had_failure = false;
        }

        if let Some(last) = guard.entries.back()
            && last.kind == input.kind
            && last.scope.as_deref() == Some(input.scope)
            && last.stage.as_deref() == Some(input.stage)
            && last.code.as_deref() == Some(code.as_str())
            && last.outcome.as_deref() == Some(input.outcome)
            && last.attempt == input.attempt
            && last.detail == detail
        {
            return;
        }

        let entry = CoreLogEntry {
            at_ms: now_unix_ms(),
            kind: input.kind.to_owned(),
            detail,
            scope: Some(input.scope.to_owned()),
            stage: Some(input.stage.to_owned()),
            code: Some(code),
            duration_ms: input.duration_ms,
            attempt: input.attempt,
            generation: input.generation,
            outcome: Some(input.outcome.to_owned()),
        };

        guard.entries.push_back(entry);
        while guard.entries.len() > MAX_LOG_ENTRIES {
            guard.entries.pop_front();
        }
    }

    pub fn record_connected(&self, sockets: &[PathBuf]) {
        let mut guard = self.inner.lock().expect("core log lock poisoned");
        if guard
            .entries
            .back()
            .is_some_and(|last| last.kind == "connected")
        {
            return;
        }
        let outcome = if guard.had_failure { "recovered" } else { "ok" };
        guard.had_failure = false;
        let detail = format_safe_detail(
            &sockets
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect::<Vec<_>>(),
        );
        let entry = CoreLogEntry {
            at_ms: now_unix_ms(),
            kind: "connected".to_owned(),
            detail,
            scope: Some("local_core".to_owned()),
            stage: Some("rpc".to_owned()),
            code: Some("ok".to_owned()),
            duration_ms: None,
            attempt: None,
            generation: None,
            outcome: Some(outcome.to_owned()),
        };
        guard.entries.push_back(entry);
        while guard.entries.len() > MAX_LOG_ENTRIES {
            guard.entries.pop_front();
        }
    }

    pub fn record_unreachable(
        &self,
        sockets: &[PathBuf],
        stage: &'static str,
        code: &str,
        duration_ms: Option<u32>,
    ) {
        let socket_strings: Vec<String> = sockets
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        let (resolved_stage, resolved_code) = if socket_strings.is_empty() {
            ("connect", "no_socket".to_owned())
        } else {
            (stage, code.to_owned())
        };
        let outcome = if resolved_stage == "identity" {
            "identity_changed"
        } else {
            "failed"
        };
        self.record(CoreLogRecord {
            kind: "unreachable",
            scope: "local_core",
            stage: resolved_stage,
            code: resolved_code,
            outcome,
            sockets: socket_strings,
            duration_ms,
            attempt: None,
            generation: None,
        });
    }

    pub fn record_selected(&self, socket: &str) {
        self.record(CoreLogRecord {
            kind: "selected",
            scope: "local_core",
            stage: "select",
            code: "selected".to_owned(),
            outcome: "selected",
            sockets: vec![socket.to_owned()],
            duration_ms: None,
            attempt: None,
            generation: None,
        });
    }

    pub fn entries(&self) -> Vec<CoreLogEntry> {
        let guard = self.inner.lock().expect("core log lock poisoned");
        guard.entries.iter().cloned().collect()
    }
}

/// Resolved core socket source with its precedence kind.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedCoreSource {
    pub kind: CoreSourceKind,
    pub sockets: Vec<PathBuf>,
}

impl ResolvedCoreSource {
    pub fn kind_str(&self) -> &'static str {
        match self.kind {
            CoreSourceKind::Explicit => "explicit",
            CoreSourceKind::Selected => "selected",
            CoreSourceKind::Scanned | CoreSourceKind::Unspecified => "scanned",
        }
    }

    pub fn socket_strings(&self) -> Vec<String> {
        self.sockets
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect()
    }
}

#[derive(Debug, Clone)]
pub enum SelectCoreError {
    InvalidRequest(String),
    Internal(String),
}

struct CoreManagerInner {
    state_dir: PathBuf,
    explicit_sockets: Option<Vec<PathBuf>>,
    supervision: SupervisionRegistry,
    log: CoreLog,
    suspended: AtomicBool,
    selection_gen: AtomicU64,
    selection_tx: watch::Sender<u64>,
    power_tx: watch::Sender<PowerSignal>,
    consecutive_failures: Mutex<u32>,
}

/// Broadcast signal for system suspend/resume transitions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PowerSignal {
    pub suspended: bool,
    pub revision: u64,
}

/// Manages local `herdr-core` discovery, selection, power suspend/resume, and connection logging.
#[derive(Clone)]
pub struct CoreManager {
    inner: Arc<CoreManagerInner>,
}

impl CoreManager {
    pub fn new(
        state_dir: PathBuf,
        core_config: &CoreConfig,
        supervision: SupervisionRegistry,
    ) -> Self {
        let explicit_sockets = if core_config.source == CoreSourceKind::Explicit {
            Some(core_config.sockets.clone())
        } else {
            None
        };
        let (selection_tx, _) = watch::channel(0u64);
        let (power_tx, _) = watch::channel(PowerSignal {
            suspended: false,
            revision: 0,
        });
        Self {
            inner: Arc::new(CoreManagerInner {
                state_dir,
                explicit_sockets,
                supervision,
                log: CoreLog::new(),
                suspended: AtomicBool::new(false),
                selection_gen: AtomicU64::new(0),
                selection_tx,
                power_tx,
                consecutive_failures: Mutex::new(0),
            }),
        }
    }

    pub fn log(&self) -> &CoreLog {
        &self.inner.log
    }

    pub fn is_suspended(&self) -> bool {
        self.inner.suspended.load(Ordering::Acquire)
    }

    pub fn subscribe_selection_changes(&self) -> watch::Receiver<u64> {
        self.inner.selection_tx.subscribe()
    }

    pub fn subscribe_power(&self) -> watch::Receiver<PowerSignal> {
        self.inner.power_tx.subscribe()
    }

    pub fn selection_generation(&self) -> u64 {
        self.inner.selection_gen.load(Ordering::Acquire)
    }

    /// Resolves the current core source in canonical precedence order:
    /// 1. Explicit (`HC_SOCKET` or startup args)
    /// 2. Persisted user selection (`core_selection` in `environment.sqlite`)
    /// 3. Local scan (`scan_local_core_sockets`)
    pub fn resolve_source(&self) -> ResolvedCoreSource {
        if let Some(ref explicit) = self.inner.explicit_sockets {
            return ResolvedCoreSource {
                kind: CoreSourceKind::Explicit,
                sockets: explicit.clone(),
            };
        }
        if let Some(selected) = read_saved_core_selection(&self.inner.state_dir) {
            return ResolvedCoreSource {
                kind: CoreSourceKind::Selected,
                sockets: vec![selected],
            };
        }
        ResolvedCoreSource {
            kind: CoreSourceKind::Scanned,
            sockets: scan_local_core_sockets(),
        }
    }

    /// Resolves the current core socket list.
    pub fn resolved_sockets(&self) -> Vec<PathBuf> {
        self.resolve_source().sockets
    }

    /// Probes the current source and all locally discovered candidates concurrently.
    pub async fn get_core_state(&self) -> GetCoreStateResponse {
        let source = self.resolve_source();
        let scanned_sockets = if source.kind == CoreSourceKind::Scanned {
            source.sockets.clone()
        } else {
            scan_local_core_sockets()
        };

        let (current, candidates) =
            tokio::join!(probe_report(&source), probe_candidates(&scanned_sockets));

        if current.state == "reachable" {
            self.inner.supervision.recover("core");
            self.inner.log.record_connected(&source.sockets);
        } else if !self.is_suspended() {
            self.inner.log.record_unreachable(
                &source.sockets,
                "connect",
                if source.sockets.is_empty() {
                    "no_socket"
                } else {
                    "connect_failed"
                },
                None,
            );
        }

        GetCoreStateResponse {
            current: Some(current),
            candidates,
        }
    }

    /// Saves a new core selection and bumps the selection generation so live sessions switch.
    pub async fn select_core(&self, socket: &str) -> Result<SelectCoreResponse, SelectCoreError> {
        let validated = validate_core_socket_path(socket)
            .map_err(|msg| SelectCoreError::InvalidRequest(msg.to_owned()))?;
        let source = self.resolve_source();
        if source.kind == CoreSourceKind::Explicit {
            return Ok(SelectCoreResponse {
                outcome: CoreSelectOutcome::Explicit as i32,
            });
        }

        let scanned = if source.kind == CoreSourceKind::Scanned {
            source.sockets
        } else {
            scan_local_core_sockets()
        };
        if !scanned
            .iter()
            .any(|candidate| candidate.to_string_lossy() == validated)
        {
            return Ok(SelectCoreResponse {
                outcome: CoreSelectOutcome::NotFound as i32,
            });
        }

        save_core_selection(&self.inner.state_dir, &validated)
            .map_err(SelectCoreError::Internal)?;
        self.inner.log.record_selected(&validated);
        let next = self.inner.selection_gen.fetch_add(1, Ordering::AcqRel) + 1;
        let _ = self.inner.selection_tx.send(next);
        Ok(SelectCoreResponse {
            outcome: CoreSelectOutcome::Selected as i32,
        })
    }

    /// Returns the chronological core connection log ring buffer.
    pub fn get_core_log(&self) -> GetCoreLogResponse {
        GetCoreLogResponse {
            entries: self.inner.log.entries(),
        }
    }

    /// Handles system suspend/resume power events from Desktop (`ReportCorePower`).
    pub async fn report_power(
        &self,
        event: CorePowerEventKind,
        _at_ms: i64,
    ) -> ReportCorePowerResponse {
        let source = self.resolve_source();
        let active_sockets = source.socket_strings();

        match event {
            CorePowerEventKind::Suspend => {
                self.inner.suspended.store(true, Ordering::Release);
                let rev = self.inner.power_tx.borrow().revision.saturating_add(1);
                let _ = self.inner.power_tx.send(PowerSignal {
                    suspended: true,
                    revision: rev,
                });
                if !active_sockets.is_empty() {
                    self.inner.log.record(CoreLogRecord {
                        kind: "degraded",
                        scope: "local_core",
                        stage: "heartbeat",
                        code: "power_suspend".to_owned(),
                        outcome: "suspended",
                        sockets: active_sockets,
                        duration_ms: None,
                        attempt: None,
                        generation: None,
                    });
                }
                ReportCorePowerResponse {
                    ok: true,
                    state: CorePowerState::Suspended as i32,
                }
            }
            CorePowerEventKind::Resume => {
                self.inner.suspended.store(false, Ordering::Release);
                if let Ok(mut guard) = self.inner.consecutive_failures.lock() {
                    *guard = 0;
                }
                let rev = self.inner.power_tx.borrow().revision.saturating_add(1);
                let _ = self.inner.power_tx.send(PowerSignal {
                    suspended: false,
                    revision: rev,
                });
                if active_sockets.is_empty() {
                    return ReportCorePowerResponse {
                        ok: true,
                        state: CorePowerState::Idle as i32,
                    };
                }
                self.inner.log.record(CoreLogRecord {
                    kind: "degraded",
                    scope: "local_core",
                    stage: "heartbeat",
                    code: "power_resume".to_owned(),
                    outcome: "probing",
                    sockets: active_sockets,
                    duration_ms: None,
                    attempt: None,
                    generation: None,
                });

                // Immediately probe active core sockets on wake.
                let started = Instant::now();
                let report = probe_report(&source).await;
                let elapsed = started.elapsed().as_millis().min(u128::from(u32::MAX)) as u32;
                if report.state == "reachable" {
                    self.inner.supervision.recover("core");
                    self.inner.log.record_connected(&source.sockets);
                } else {
                    self.inner.log.record_unreachable(
                        &source.sockets,
                        "heartbeat",
                        "probe_failed",
                        Some(elapsed),
                    );
                }
                ReportCorePowerResponse {
                    ok: true,
                    state: CorePowerState::Probing as i32,
                }
            }
            CorePowerEventKind::Unspecified => ReportCorePowerResponse {
                ok: true,
                state: CorePowerState::Idle as i32,
            },
        }
    }

    /// Probes the currently resolved source for `EnvironmentService/Diagnostics`.
    pub async fn probe_diagnostics(&self) -> CoreDiagnostics {
        let source = self.resolve_source();
        if source.sockets.is_empty() {
            self.inner.supervision.degrade(
                "core",
                DegradedCapabilityCode::CoreUnavailable,
                "No herdr-core socket was found.",
                "hc server start",
            );
            return CoreDiagnostics {
                state: CoreHealthState::NotFound as i32,
                source: source.kind as i32,
            };
        }
        let report = probe_report(&source).await;
        if report.state == "reachable" {
            self.inner.supervision.recover("core");
            self.inner.log.record_connected(&source.sockets);
            CoreDiagnostics {
                state: CoreHealthState::Reachable as i32,
                source: source.kind as i32,
            }
        } else {
            let recovery = match source.kind {
                CoreSourceKind::Explicit => "sigo daemon run",
                CoreSourceKind::Selected => "sigo open",
                _ => "hc server start",
            };
            self.inner.supervision.degrade(
                "core",
                DegradedCapabilityCode::CoreUnavailable,
                "Could not connect to herdr-core.",
                recovery,
            );
            if !self.is_suspended() {
                self.inner.log.record_unreachable(
                    &source.sockets,
                    "connect",
                    "connect_failed",
                    None,
                );
            }
            CoreDiagnostics {
                state: CoreHealthState::Unreachable as i32,
                source: source.kind as i32,
            }
        }
    }
}

async fn probe_single_candidate(socket: &Path) -> CoreCandidate {
    let socket_str = socket.to_string_lossy().into_owned();
    let opts = CoreSessionOptions {
        framed: true,
        idle_heartbeat: None,
        connect_timeout: CORE_CONNECT_TIMEOUT,
        ..Default::default()
    };
    let Ok(session) = CoreSession::connect(socket, opts).await else {
        return CoreCandidate {
            socket: socket_str,
            state: "unreachable".to_owned(),
            core_id: None,
            terminals: None,
        };
    };
    let core_id = session.core_id().to_owned();
    let terminals = match tokio::time::timeout(
        CORE_CONNECT_TIMEOUT,
        session.terminal_list(TerminalListParams {
            all: Some(true),
            labels: None,
        }),
    )
    .await
    {
        Ok(Ok(list)) => list.terminals.len().min(u32::MAX as usize) as u32,
        _ => 0,
    };
    session.close("core candidate probe");
    CoreCandidate {
        socket: socket_str,
        state: "reachable".to_owned(),
        core_id: Some(core_id),
        terminals: Some(terminals),
    }
}

async fn probe_candidates(sockets: &[PathBuf]) -> Vec<CoreCandidate> {
    let mut handles = Vec::with_capacity(sockets.len());
    for socket in sockets {
        let path = socket.clone();
        handles.push(tokio::spawn(
            async move { probe_single_candidate(&path).await },
        ));
    }
    let mut results = Vec::with_capacity(handles.len());
    for handle in handles {
        if let Ok(candidate) = handle.await {
            results.push(candidate);
        }
    }
    results
}

async fn probe_report(source: &ResolvedCoreSource) -> CoreReport {
    let proto_source = CoreSource {
        kind: source.kind_str().to_owned(),
        sockets: source.socket_strings(),
    };
    if source.sockets.is_empty() {
        return CoreReport {
            source: Some(proto_source),
            state: "unreachable".to_owned(),
            core_ids: Vec::new(),
        };
    }

    let candidates = probe_candidates(&source.sockets).await;
    let core_ids: Vec<String> = candidates
        .into_iter()
        .filter(|c| c.state == "reachable")
        .filter_map(|c| c.core_id)
        .collect();
    if core_ids.is_empty() {
        CoreReport {
            source: Some(proto_source),
            state: "unreachable".to_owned(),
            core_ids: Vec::new(),
        }
    } else {
        CoreReport {
            source: Some(proto_source),
            state: "reachable".to_owned(),
            core_ids,
        }
    }
}

fn require_strict_local_owner(caller: &SessionCaller) -> Result<(), Trailer> {
    // Only authenticated Local owner sessions (Unix socket or loopback WS) may call
    // CoreManagementService RPCs. Remote Relay Trusted devices (`SessionCaller::Relay`) and
    // foreign local UIDs must always be rejected with `owner_only` (ADR-0014, SIGO-840).
    match caller {
        SessionCaller::Local(peer) if peer.is_local_owner => Ok(()),
        _ => Err(Trailer::error(
            StatusCode::PermissionDenied,
            DOMAIN_CODE_OWNER_ONLY,
            "Only the local owner may call this procedure.",
        )),
    }
}

/// Registers all Local-owner-only `CoreManagementService` RPCs on `server`.
/// Refuses Trusted devices and foreign UIDs with `PermissionDenied` (`owner_only`).
pub fn register_core_management_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_CORE_GET_LOCAL_ENVIRONMENT, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                require_strict_local_owner(&caller)?;
                let _req = GetLocalEnvironmentRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid GetLocalEnvironmentRequest: {err}"),
                    )
                })?;
                Ok(state
                    .streams
                    .account_linker()
                    .local_environment()
                    .encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_CORE_GET_ACCOUNT_LINK_STATUS, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                require_strict_local_owner(&caller)?;
                let _req = GetAccountLinkStatusRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid GetAccountLinkStatusRequest: {err}"),
                    )
                })?;
                Ok(state.streams.account_linker().status().encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_CORE_LINK_ACCOUNT, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                require_strict_local_owner(&caller)?;
                let req = LinkAccountRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid LinkAccountRequest: {err}"),
                    )
                })?;
                let resp = state
                    .streams
                    .account_linker()
                    .link(&req.service, req.bearer.as_deref())
                    .await
                    .map_err(|err| match err {
                        AccountLinkError::InvalidRequest(msg) => Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            msg,
                        ),
                    })?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_CORE_GET_CORE_STATE, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                require_strict_local_owner(&caller)?;
                let _req = GetCoreStateRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid GetCoreStateRequest: {err}"),
                    )
                })?;
                Ok(state
                    .streams
                    .core_manager()
                    .get_core_state()
                    .await
                    .encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_CORE_SELECT_CORE, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                require_strict_local_owner(&caller)?;
                let req = SelectCoreRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid SelectCoreRequest: {err}"),
                    )
                })?;
                let resp = state
                    .streams
                    .core_manager()
                    .select_core(&req.socket)
                    .await
                    .map_err(|err| match err {
                        SelectCoreError::InvalidRequest(msg) => Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            msg,
                        ),
                        SelectCoreError::Internal(msg) => {
                            Trailer::error(StatusCode::Internal, "", msg)
                        }
                    })?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_CORE_GET_CORE_LOG, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                require_strict_local_owner(&caller)?;
                let _req = GetCoreLogRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid GetCoreLogRequest: {err}"),
                    )
                })?;
                Ok(state.streams.core_manager().get_core_log().encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_CORE_REPORT_CORE_POWER, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                require_strict_local_owner(&caller)?;
                let req = ReportCorePowerRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid ReportCorePowerRequest: {err}"),
                    )
                })?;
                let event = match CorePowerEventKind::try_from(req.event) {
                    Ok(CorePowerEventKind::Suspend) => CorePowerEventKind::Suspend,
                    Ok(CorePowerEventKind::Resume) => CorePowerEventKind::Resume,
                    _ => {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "Invalid power event kind.",
                        ));
                    }
                };
                if req.at_ms < 0 {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Invalid power event timestamp.",
                    ));
                }
                let resp = state
                    .streams
                    .core_manager()
                    .report_power(event, req.at_ms)
                    .await;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_CORE_GET_HOST_DAEMON_STATUS, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                require_strict_local_owner(&caller)?;
                let _req = GetHostDaemonStatusRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid GetHostDaemonStatusRequest: {err}"),
                    )
                })?;
                let resp = GetHostDaemonStatusResponse {
                    host: state.host.clone(),
                    pid: state.pid,
                    started_at_ms: state.started_at_ms,
                    app_version: state.app_version.clone(),
                };
                Ok(resp.encode_to_vec())
            }
        });
    }
}

/// Converts a `GetCoreStateResponse` into the canonical `/api/core` JSON payload.
pub fn core_state_to_json(resp: &GetCoreStateResponse) -> serde_json::Value {
    let current = match resp.current.as_ref() {
        Some(report) => {
            let src = report.source.as_ref();
            let source_json = serde_json::json!({
                "kind": src.map_or("scanned", |s| s.kind.as_str()),
                "sockets": src.map_or(&[][..], |s| s.sockets.as_slice()),
            });
            if report.state == "reachable" {
                serde_json::json!({
                    "source": source_json,
                    "state": "reachable",
                    "coreIds": report.core_ids,
                })
            } else {
                serde_json::json!({
                    "source": source_json,
                    "state": "unreachable",
                })
            }
        }
        None => serde_json::json!({
            "source": { "kind": "scanned", "sockets": [] },
            "state": "unreachable",
        }),
    };
    let candidates: Vec<serde_json::Value> = resp
        .candidates
        .iter()
        .map(|c| {
            if c.state == "reachable" {
                serde_json::json!({
                    "socket": c.socket,
                    "state": "reachable",
                    "coreId": c.core_id.as_deref().unwrap_or(""),
                    "terminals": c.terminals.unwrap_or(0),
                })
            } else {
                serde_json::json!({
                    "socket": c.socket,
                    "state": "unreachable",
                })
            }
        })
        .collect();
    serde_json::json!({
        "current": current,
        "candidates": candidates,
    })
}

/// Converts a `GetCoreLogResponse` into the canonical `/api/core/log` JSON payload.
pub fn core_log_to_json(resp: &GetCoreLogResponse) -> serde_json::Value {
    let entries: Vec<serde_json::Value> = resp
        .entries
        .iter()
        .map(|entry| {
            let mut obj = serde_json::Map::new();
            obj.insert("at".to_owned(), serde_json::json!(entry.at_ms));
            obj.insert("kind".to_owned(), serde_json::json!(entry.kind));
            obj.insert("detail".to_owned(), serde_json::json!(entry.detail));
            if let Some(ref scope) = entry.scope {
                obj.insert("scope".to_owned(), serde_json::json!(scope));
            }
            if let Some(ref stage) = entry.stage {
                obj.insert("stage".to_owned(), serde_json::json!(stage));
            }
            if let Some(ref code) = entry.code {
                obj.insert("code".to_owned(), serde_json::json!(code));
            }
            if let Some(duration_ms) = entry.duration_ms {
                obj.insert("durationMs".to_owned(), serde_json::json!(duration_ms));
            }
            if let Some(attempt) = entry.attempt {
                obj.insert("attempt".to_owned(), serde_json::json!(attempt));
            }
            if let Some(generation) = entry.generation {
                obj.insert("generation".to_owned(), serde_json::json!(generation));
            }
            if let Some(ref outcome) = entry.outcome {
                obj.insert("outcome".to_owned(), serde_json::json!(outcome));
            }
            serde_json::Value::Object(obj)
        })
        .collect();
    serde_json::json!({ "entries": entries })
}

/// Converts account link status fields into the canonical `/api/account/link{,/status}` JSON payload.
pub fn account_link_status_to_json(
    linked: Option<&sigo_protocol::environment::v1::LinkedAccountInfo>,
    login: Option<&sigo_protocol::environment::v1::AccountLinkLogin>,
) -> serde_json::Value {
    let linked_json = match linked {
        Some(info) => {
            let mut obj = serde_json::Map::new();
            obj.insert("service".to_owned(), serde_json::json!(info.service));
            obj.insert("accountId".to_owned(), serde_json::json!(info.account_id));
            if let Some(ref name) = info.account_name {
                obj.insert("accountName".to_owned(), serde_json::json!(name));
            }
            serde_json::Value::Object(obj)
        }
        None => serde_json::Value::Null,
    };
    let login_json = match login {
        Some(l) => {
            let mut obj = serde_json::Map::new();
            obj.insert("state".to_owned(), serde_json::json!(l.state));
            obj.insert("service".to_owned(), serde_json::json!(l.service));
            obj.insert("userCode".to_owned(), serde_json::json!(l.user_code));
            obj.insert(
                "verificationUri".to_owned(),
                serde_json::json!(l.verification_uri),
            );
            obj.insert("expiresAt".to_owned(), serde_json::json!(l.expires_at_ms));
            if let Some(quota) = l.quota {
                obj.insert("quota".to_owned(), serde_json::json!(quota));
            }
            if let Some(ref reason) = l.reason {
                obj.insert("reason".to_owned(), serde_json::json!(reason));
            }
            serde_json::Value::Object(obj)
        }
        None => serde_json::Value::Null,
    };
    serde_json::json!({
        "linked": linked_json,
        "login": login_json,
    })
}

#[cfg(test)]
mod tests {
    use std::os::unix::net::UnixListener;

    use uuid::Uuid;

    use super::*;
    use crate::paths::ensure_private_socket_dir;

    fn temp_dir(prefix: &str) -> PathBuf {
        let dir = PathBuf::from("/tmp").join(format!(
            "{prefix}-{}-{}",
            std::process::id(),
            Uuid::new_v4()
        ));
        ensure_private_socket_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn core_log_sanitizes_deduplicates_bounds_and_marks_recovery() {
        let log = CoreLog::new();
        let sock = PathBuf::from("/tmp/herdr-core/default.sock");
        log.record_connected(std::slice::from_ref(&sock));
        // Duplicate consecutive connected entry is ignored.
        log.record_connected(std::slice::from_ref(&sock));
        assert_eq!(log.entries().len(), 1);
        assert_eq!(log.entries()[0].outcome.as_deref(), Some("ok"));

        // Sensitive strings in socket or code are redacted.
        log.record(CoreLogRecord {
            kind: "unreachable",
            scope: "local_core",
            stage: "connect",
            code: "Bearer secret_token".to_owned(),
            outcome: "failed",
            sockets: vec!["/tmp/token=abc".to_owned()],
            duration_ms: Some(12),
            attempt: Some(1),
            generation: Some(1),
        });
        let entries = log.entries();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[1].code.as_deref(), Some("unknown_error"));
        assert_eq!(entries[1].detail, "<redacted>");

        // Next connected after failure has outcome="recovered".
        log.record_connected(std::slice::from_ref(&sock));
        let entries = log.entries();
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[2].outcome.as_deref(), Some("recovered"));

        // Ring buffer caps at MAX_LOG_ENTRIES.
        for i in 0..(MAX_LOG_ENTRIES + 25) {
            log.record(CoreLogRecord {
                kind: "reconnecting",
                scope: "local_core",
                stage: "connect",
                code: "retry".to_owned(),
                outcome: "reconnecting",
                sockets: vec![format!("/tmp/s-{i}.sock")],
                duration_ms: None,
                attempt: Some(i as u32),
                generation: None,
            });
        }
        assert_eq!(log.entries().len(), MAX_LOG_ENTRIES);
    }

    #[test]
    fn validate_core_socket_path_rejects_relative_and_control_chars() {
        assert!(validate_core_socket_path("relative.sock").is_err());
        assert!(validate_core_socket_path("").is_err());
        assert!(validate_core_socket_path("/tmp/bad\n.sock").is_err());
        assert_eq!(
            validate_core_socket_path("/tmp/herdr-core/default.sock").unwrap(),
            "/tmp/herdr-core/default.sock"
        );
    }

    #[test]
    fn core_selection_persists_in_environment_sqlite_and_explicit_takes_precedence() {
        let dir = temp_dir("sigo-core-sel");
        assert_eq!(read_saved_core_selection(&dir), None);

        save_core_selection(&dir, "/tmp/herdr-core/core-b.sock").unwrap();
        assert_eq!(
            read_saved_core_selection(&dir),
            Some(PathBuf::from("/tmp/herdr-core/core-b.sock"))
        );

        let scanned_mgr = CoreManager::new(
            dir.clone(),
            &CoreConfig {
                source: CoreSourceKind::Scanned,
                sockets: vec![],
            },
            SupervisionRegistry::new(),
        );
        let resolved = scanned_mgr.resolve_source();
        assert_eq!(resolved.kind, CoreSourceKind::Selected);
        assert_eq!(
            resolved.sockets,
            vec![PathBuf::from("/tmp/herdr-core/core-b.sock")]
        );

        let explicit_mgr = CoreManager::new(
            dir.clone(),
            &CoreConfig {
                source: CoreSourceKind::Explicit,
                sockets: vec![PathBuf::from("/tmp/pinned.sock")],
            },
            SupervisionRegistry::new(),
        );
        let resolved = explicit_mgr.resolve_source();
        assert_eq!(resolved.kind, CoreSourceKind::Explicit);
        assert_eq!(resolved.sockets, vec![PathBuf::from("/tmp/pinned.sock")]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn select_core_and_report_power_behave_as_specified() {
        let dir = temp_dir("sigo-core-power");
        let sock_dir = dir.join("herdr-core");
        ensure_private_socket_dir(&sock_dir).unwrap();
        let sock_path = sock_dir.join("test-core.sock");
        let _listener = UnixListener::bind(&sock_path).unwrap();

        let explicit_mgr = CoreManager::new(
            dir.clone(),
            &CoreConfig {
                source: CoreSourceKind::Explicit,
                sockets: vec![sock_path.clone()],
            },
            SupervisionRegistry::new(),
        );

        // Explicit source returns Explicit outcome without overwriting disk.
        let sel = explicit_mgr
            .select_core(&sock_path.to_string_lossy())
            .await
            .unwrap();
        assert_eq!(sel.outcome, CoreSelectOutcome::Explicit as i32);

        // Relative path returns InvalidRequest.
        let err = explicit_mgr.select_core("relative.sock").await.unwrap_err();
        assert!(matches!(err, SelectCoreError::InvalidRequest(_)));

        // Suspend pauses without counting failure; resume probes immediately.
        let suspended = explicit_mgr
            .report_power(CorePowerEventKind::Suspend, 1000)
            .await;
        assert_eq!(suspended.state, CorePowerState::Suspended as i32);
        assert!(explicit_mgr.is_suspended());

        let resumed = explicit_mgr
            .report_power(CorePowerEventKind::Resume, 2000)
            .await;
        assert_eq!(resumed.state, CorePowerState::Probing as i32);
        assert!(!explicit_mgr.is_suspended());

        let entries = explicit_mgr.get_core_log().entries;
        assert!(
            entries
                .iter()
                .any(|e| e.code.as_deref() == Some("power_suspend"))
        );
        assert!(
            entries
                .iter()
                .any(|e| e.code.as_deref() == Some("power_resume"))
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn core_management_rpcs_enforce_local_owner_and_reject_trusted_devices() {
        use sigo_channel::rpc::RpcClient;
        use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
        use tokio::net::UnixStream;

        let dir = temp_dir("sigo-core-rpc-acl");
        let core_config = CoreConfig {
            source: CoreSourceKind::Explicit,
            sockets: vec![dir.join("missing.sock")],
        };
        let supervision = SupervisionRegistry::new();
        let relay_state = crate::relay_link::RelayState::new();
        let (_tx, shutdown_rx) = watch::channel(false);
        let core_manager = CoreManager::new(dir.clone(), &core_config, supervision.clone());
        let account_linker =
            crate::account_link::AccountLinker::new(dir.clone(), relay_state.clone(), shutdown_rx);
        let streams = crate::streams::TerminalStreamManager::with_services(
            dir.clone(),
            core_config.clone(),
            core_manager,
            account_linker,
        );
        let agents = crate::agents::projection::AgentProjectionManager::new(
            dir.clone(),
            core_config.clone(),
            streams.clone(),
        );
        let layout = crate::layout::LayoutManager::new(streams.clone(), agents.clone());
        let terminal_directory = crate::terminal_directory::TerminalDirectoryManager::new(
            streams.clone(),
            layout.clone(),
        );
        let workspace_replica =
            crate::workspace_replica::WorkspaceReplicaManager::new(dir.clone(), None);
        let runtime = crate::runtime_supervisor::RuntimeSupervisor::new(
            crate::runtime_supervisor::RuntimeSupervisorConfig::from_env(
                dir.clone(),
                streams.local_environment_id(),
            ),
            supervision.clone(),
        );
        let worktree = crate::worktree::WorktreeManager::new(
            dir.clone(),
            streams.clone(),
            agents.clone(),
            layout.clone(),
        );
        let marks = crate::agents::inbox_store::InboxMarksStore::new(
            &dir,
            streams.local_environment_id(),
            supervision.clone(),
        );
        let inbox = crate::agents::inbox_service::InboxService::new(agents.clone(), marks.clone());
        let access = crate::access::AccessManager::new(dir.clone());
        let notifications = crate::notifications::NotificationsManager::new(
            dir.clone(),
            agents.clone(),
            marks,
            access.clone(),
            streams.clone(),
            crate::notifications::handoff::DesktopHandoffTracker::new(
                streams.local_environment_id(),
                agents.clone(),
                streams.clone(),
            ),
        );
        let state = Arc::new(DaemonRpcState {
            state_dir: dir.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 4242,
            started_at_ms: 1_700_000_000_000,
            features: vec![],
            workbench_origin: "http://127.0.0.1:0".to_owned(),
            core_config,
            relay_state,
            supervision,
            access,
            files: crate::files::FilesManager::new(),
            streams: streams.clone(),
            agents,
            inbox,
            operation_approvals: crate::operation_approvals::OperationApprovals::new(
                dir.clone(),
                streams,
                tokio::sync::watch::channel(false).1,
            ),
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica,
            runtime,
            chat_adapters: Arc::new(crate::conversations::adapter::ChatAdapterRegistry::default()),
            restart_tx: None,
            allow_remote_writes: false,
        });

        let all_methods: &[(&str, Vec<u8>)] = &[
            (
                METHOD_CORE_GET_LOCAL_ENVIRONMENT,
                GetLocalEnvironmentRequest {}.encode_to_vec(),
            ),
            (
                METHOD_CORE_GET_ACCOUNT_LINK_STATUS,
                GetAccountLinkStatusRequest {}.encode_to_vec(),
            ),
            (
                METHOD_CORE_LINK_ACCOUNT,
                LinkAccountRequest {
                    service: "http://127.0.0.1:9".to_owned(),
                    bearer: None,
                }
                .encode_to_vec(),
            ),
            (
                METHOD_CORE_GET_CORE_STATE,
                GetCoreStateRequest {}.encode_to_vec(),
            ),
            (
                METHOD_CORE_SELECT_CORE,
                SelectCoreRequest {
                    socket: "/tmp/test.sock".to_owned(),
                }
                .encode_to_vec(),
            ),
            (
                METHOD_CORE_GET_CORE_LOG,
                GetCoreLogRequest {}.encode_to_vec(),
            ),
            (
                METHOD_CORE_REPORT_CORE_POWER,
                ReportCorePowerRequest {
                    event: CorePowerEventKind::Suspend as i32,
                    at_ms: 1000,
                }
                .encode_to_vec(),
            ),
            (
                METHOD_CORE_GET_HOST_DAEMON_STATUS,
                GetHostDaemonStatusRequest {}.encode_to_vec(),
            ),
        ];

        // 1. Remote Trusted device (`SessionCaller::Relay`) must be rejected with
        //    PermissionDenied + domain_code `owner_only` on all 8 RPCs.
        {
            let (client_io, server_io) = UnixStream::pair().unwrap();
            let client_session = MuxSession::open_local(
                sigo_channel::carrier::unix_stream_carrier(client_io, 65_536).unwrap(),
                SessionRole::Initiator,
                SessionOptions::default(),
            );
            let server_session = MuxSession::open_local(
                sigo_channel::carrier::unix_stream_carrier(server_io, 65_536).unwrap(),
                SessionRole::Responder,
                SessionOptions::default(),
            );
            let server = RpcServer::new(server_session);
            let (relay_ctx, _logout_rx, _rev_rx) = crate::access::RelayDeviceContext::new(
                "trusted-device-1".to_owned(),
                [0x04; sigo_channel::limits::POINT_SIZE],
                "env-key".to_owned(),
                None,
                None,
                None,
            );
            register_core_management_handlers(
                &server,
                Arc::clone(&state),
                SessionCaller::Relay(relay_ctx),
            );
            let srv_task = server.spawn_dispatch();

            let rpc = RpcClient::new(client_session.clone());
            for (method, payload) in all_methods {
                let err = rpc
                    .unary_bytes(*method, payload.clone(), Default::default())
                    .await
                    .unwrap_err();
                match err {
                    sigo_channel::error::RpcError::Status {
                        status,
                        domain_code,
                        ..
                    } => {
                        assert_eq!(
                            status,
                            StatusCode::PermissionDenied as i32,
                            "method {method}"
                        );
                        assert_eq!(domain_code, DOMAIN_CODE_OWNER_ONLY, "method {method}");
                    }
                    other => panic!("expected PermissionDenied for {method}, got {other:?}"),
                }
            }
            client_session.close("done");
            srv_task.abort();
        }

        // 2. Local owner (`SessionCaller::Local` with `is_local_owner == true`) succeeds on local-only RPCs.
        {
            let (client_io, server_io) = UnixStream::pair().unwrap();
            let client_session = MuxSession::open_local(
                sigo_channel::carrier::unix_stream_carrier(client_io, 65_536).unwrap(),
                SessionRole::Initiator,
                SessionOptions::default(),
            );
            let server_session = MuxSession::open_local(
                sigo_channel::carrier::unix_stream_carrier(server_io, 65_536).unwrap(),
                SessionRole::Responder,
                SessionOptions::default(),
            );
            let server = RpcServer::new(server_session);
            let local_peer = crate::peer::PeerCredentials {
                uid: crate::paths::current_euid(),
                pid: std::process::id(),
                start_time_us: 1,
                is_local_owner: true,
                origin: crate::peer::PeerOrigin::UnixSocket,
            };
            register_core_management_handlers(
                &server,
                Arc::clone(&state),
                SessionCaller::Local(local_peer),
            );
            let srv_task = server.spawn_dispatch();

            let rpc = RpcClient::new(client_session.clone());
            let env_bytes = rpc
                .unary_bytes(
                    METHOD_CORE_GET_LOCAL_ENVIRONMENT,
                    GetLocalEnvironmentRequest {}.encode_to_vec(),
                    Default::default(),
                )
                .await
                .unwrap();
            let env_resp = sigo_protocol::environment::v1::GetLocalEnvironmentResponse::decode(
                env_bytes.as_slice(),
            )
            .unwrap();
            assert!(!env_resp.id.is_empty());

            let status_bytes = rpc
                .unary_bytes(
                    METHOD_CORE_GET_HOST_DAEMON_STATUS,
                    GetHostDaemonStatusRequest {}.encode_to_vec(),
                    Default::default(),
                )
                .await
                .unwrap();
            let status_resp = GetHostDaemonStatusResponse::decode(status_bytes.as_slice()).unwrap();
            assert_eq!(status_resp.pid, 4242);
            assert_eq!(status_resp.host, "cli");

            client_session.close("done");
            srv_task.abort();
        }

        let _ = fs::remove_dir_all(&dir);
    }
}
