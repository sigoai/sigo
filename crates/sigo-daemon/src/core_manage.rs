//! Multi-source `herdr-core` discovery, persisted selection, structured connection log ring,
//! and power suspend/resume recovery for `CoreManagementService` (ADR-0072, SIGO-840).

use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::fs::FileTypeExt;

use herdr_client::session::{CoreSession, CoreSessionOptions};
use herdr_client::types::TerminalListParams;
use sigo_environment_store::{EnvironmentStore, EnvironmentStoreError};
use sigo_host_state::DegradedCode;
use sigo_host_state::SupervisionRegistry;
use sigo_protocol::environment::v1::{
    CoreCandidate, CoreDiagnostics, CoreHealthState, CoreLogEntry, CoreManagementService,
    CorePowerEventKind, CorePowerState, CoreReport, CoreSelectOutcome, CoreSource, CoreSourceKind,
    GetAccountLinkStatusRequest, GetAccountLinkStatusResponse, GetCoreLogRequest,
    GetCoreLogResponse, GetCoreStateRequest, GetCoreStateResponse, GetHostDaemonStatusRequest,
    GetHostDaemonStatusResponse, GetLocalEnvironmentRequest, GetLocalEnvironmentResponse,
    LinkAccountRequest, LinkAccountResponse, ReportCorePowerRequest, ReportCorePowerResponse,
    SelectCoreRequest, SelectCoreResponse,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::codes;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};
use thiserror::Error;
use tokio::sync::watch;
use tokio::task::JoinSet;

use crate::account_link::AccountLinkError;
use crate::core_probe::CoreConfig;
use crate::rpc_auth::{DaemonAuthorizer, LocalOwnerCtx};
use crate::streams::TerminalStreamManager;

const MAX_CORE_SOCKET_PATH: usize = 4096;
const MAX_LOG_ENTRIES: usize = 200;
const MAX_LOG_SOCKET_LEN: usize = 256;
const MAX_LOG_DETAIL_LEN: usize = 512;
const CORE_CONNECT_TIMEOUT: Duration = Duration::from_millis(2_000);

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
pub(crate) fn validate_core_socket_path(socket: &str) -> Result<String, &'static str> {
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
pub(crate) fn scan_local_core_sockets() -> Vec<PathBuf> {
    let mut runtime_roots = Vec::new();
    if let Ok(xdg) = std::env::var("XDG_RUNTIME_DIR")
        && !xdg.is_empty()
        && Path::new(&xdg).is_absolute()
    {
        runtime_roots.push(PathBuf::from(xdg));
    }
    #[cfg(target_os = "linux")]
    {
        let run_user = PathBuf::from(format!(
            "/run/user/{}",
            sigo_platform::host::effective_user_id()
        ));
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
    let is_sock = path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("sock"));
    if !is_sock || name.contains(".holder.") {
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
pub(crate) async fn read_saved_core_selection(state_dir: &Path) -> Option<PathBuf> {
    let socket = EnvironmentStore::new(state_dir)
        .read_core_selection()
        .await
        .ok()
        .flatten()?;
    validate_core_socket_path(&socket).ok().map(PathBuf::from)
}

/// Persists the selected core socket into `<state_dir>/environment.sqlite`.
pub(crate) async fn save_core_selection(
    state_dir: &Path,
    socket: &str,
) -> Result<(), SelectCoreError> {
    let validated = validate_core_socket_path(socket).map_err(SelectCoreError::InvalidRequest)?;
    EnvironmentStore::new(state_dir)
        .save_core_selection(&validated)
        .await?;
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

    pub fn record(&self, input: &CoreLogRecord) {
        let code = sanitize_code(&input.code);
        let detail = format_safe_detail(&input.sockets);
        let mut guard = self.inner.lock_unpoisoned();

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
            at_ms: SystemClock.now().0,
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
        let mut guard = self.inner.lock_unpoisoned();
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
            at_ms: SystemClock.now().0,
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
        self.record(&CoreLogRecord {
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
        self.record(&CoreLogRecord {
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
        let guard = self.inner.lock_unpoisoned();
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

#[derive(Debug, Error)]
pub enum SelectCoreError {
    #[error("{0}")]
    InvalidRequest(&'static str),

    #[error(transparent)]
    Store(#[from] EnvironmentStoreError),
}

impl IntoDomainError for SelectCoreError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = match self {
            Self::InvalidRequest(_) => (ErrorKind::InvalidArgument, codes::INVALID_REQUEST),
            // Clients have always received this failure without a domain code.
            Self::Store(_) => (ErrorKind::Internal, ""),
        };
        DomainError::new(kind, code, self.to_string())
    }
}

struct CoreManagerInner {
    state_dir: PathBuf,
    explicit_sockets: Option<Vec<PathBuf>>,
    selected_socket: Mutex<Option<PathBuf>>,
    supervision: SupervisionRegistry,
    log: CoreLog,
    suspended: AtomicBool,
    selection_gen: AtomicU64,
    selection_tx: watch::Sender<u64>,
    power_tx: watch::Sender<PowerSignal>,
}

pub(crate) use sigo_terminal_streams::PowerSignal;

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
                selected_socket: Mutex::new(None),
                supervision,
                log: CoreLog::new(),
                suspended: AtomicBool::new(false),
                selection_gen: AtomicU64::new(0),
                selection_tx,
                power_tx,
            }),
        }
    }

    pub(crate) async fn restore_selection(&self) {
        if self.inner.explicit_sockets.is_none() {
            let selected = read_saved_core_selection(&self.inner.state_dir).await;
            *self.inner.selected_socket.lock_unpoisoned() = selected;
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
        if let Some(selected) = self.inner.selected_socket.lock_unpoisoned().clone() {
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

    /// Directories whose filesystem events can change local core discovery (explicit socket
    /// parents, persisted selection parent, or scanned runtime/state roots).
    ///
    /// Used by the Environment projection supervisor to wait for core socket creation/removal
    /// without periodic directory rescans.
    pub fn source_roots(&self) -> Vec<PathBuf> {
        use std::collections::BTreeSet;

        fn push_dir(dir: PathBuf, roots: &mut BTreeSet<PathBuf>) {
            if dir.is_dir() {
                #[cfg(target_os = "linux")]
                {
                    let scan_dir = dir.clone();
                    roots.insert(dir);
                    if let Ok(entries) = fs::read_dir(&scan_dir) {
                        for entry in entries.flatten() {
                            let path = entry.path();
                            if path.is_dir() {
                                roots.insert(path);
                            }
                        }
                    }
                }
                #[cfg(not(target_os = "linux"))]
                roots.insert(dir);
            } else if let Some(parent) = dir.parent().filter(|parent| parent.is_dir()) {
                roots.insert(parent.to_path_buf());
            }
        }

        let mut roots = BTreeSet::new();
        if let Some(explicit) = &self.inner.explicit_sockets {
            for socket in explicit {
                if let Some(parent) = socket.parent() {
                    push_dir(parent.to_path_buf(), &mut roots);
                }
            }
            return roots.into_iter().collect();
        }
        if let Some(selected) = self.inner.selected_socket.lock_unpoisoned().clone() {
            if let Some(parent) = selected.parent() {
                push_dir(parent.to_path_buf(), &mut roots);
            }
            return roots.into_iter().collect();
        }

        let mut runtime_roots = Vec::new();
        if let Ok(xdg) = std::env::var("XDG_RUNTIME_DIR")
            && !xdg.is_empty()
            && Path::new(&xdg).is_absolute()
        {
            runtime_roots.push(PathBuf::from(xdg));
        }
        #[cfg(target_os = "linux")]
        {
            let run_user = PathBuf::from(format!(
                "/run/user/{}",
                sigo_platform::host::effective_user_id()
            ));
            if !runtime_roots.contains(&run_user) {
                runtime_roots.push(run_user);
            }
        }
        for root in runtime_roots {
            push_dir(root.join("herdr-core"), &mut roots);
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
        if let Some(base) = state_base {
            push_dir(base.join("herdr-core"), &mut roots);
        }
        roots.into_iter().collect()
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
        let validated =
            validate_core_socket_path(socket).map_err(SelectCoreError::InvalidRequest)?;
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

        save_core_selection(&self.inner.state_dir, &validated).await?;
        *self.inner.selected_socket.lock_unpoisoned() = Some(PathBuf::from(&validated));
        self.inner.log.record_selected(&validated);
        let next = self.inner.selection_gen.fetch_add(1, Ordering::AcqRel) + 1;
        self.inner.selection_tx.send_replace(next);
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
                self.inner.power_tx.send_replace(PowerSignal {
                    suspended: true,
                    revision: rev,
                });
                if !active_sockets.is_empty() {
                    self.inner.log.record(&CoreLogRecord {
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
                let rev = self.inner.power_tx.borrow().revision.saturating_add(1);
                self.inner.power_tx.send_replace(PowerSignal {
                    suspended: false,
                    revision: rev,
                });
                if active_sockets.is_empty() {
                    return ReportCorePowerResponse {
                        ok: true,
                        state: CorePowerState::Idle as i32,
                    };
                }
                self.inner.log.record(&CoreLogRecord {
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
                let elapsed = u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX);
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
                DegradedCode::CoreUnavailable,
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
                DegradedCode::CoreUnavailable,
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
    let core_id = session.core_id().to_string();
    let terminals = match tokio::time::timeout(
        CORE_CONNECT_TIMEOUT,
        session.terminal_list(TerminalListParams {
            all: Some(true),
            labels: None,
        }),
    )
    .await
    {
        Ok(Ok(list)) => u32::try_from(list.terminals.len()).unwrap_or(u32::MAX),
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
    let mut tasks = JoinSet::new();
    for socket in sockets {
        let path = socket.clone();
        tasks.spawn(async move { probe_single_candidate(&path).await });
    }
    let mut results = Vec::with_capacity(sockets.len());
    while let Some(res) = tasks.join_next().await {
        if let Ok(candidate) = res {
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

/// Constructor-injected dependencies of the `CoreManagementService` implementation.
pub(crate) struct CoreManagementDeps {
    pub app_version: String,
    pub host: String,
    pub pid: u64,
    pub started_at_ms: i64,
    pub streams: TerminalStreamManager,
}

/// Generated `sigo.environment.v1.CoreManagementService` implementation (ADR-0081).
pub(crate) struct CoreManagement {
    state: Arc<CoreManagementDeps>,
}

impl CoreManagement {
    pub(crate) fn new(state: Arc<CoreManagementDeps>) -> Self {
        Self { state }
    }
}

impl CoreManagementService<DaemonAuthorizer> for CoreManagement {
    async fn get_local_environment(
        &self,
        _caller: LocalOwnerCtx,
        _request: GetLocalEnvironmentRequest,
    ) -> Result<GetLocalEnvironmentResponse, Trailer> {
        Ok(self
            .state
            .streams
            .account_linker()
            .local_environment()
            .await
            .into())
    }

    async fn get_account_link_status(
        &self,
        _caller: LocalOwnerCtx,
        _request: GetAccountLinkStatusRequest,
    ) -> Result<GetAccountLinkStatusResponse, Trailer> {
        Ok(self.state.streams.account_linker().status().await)
    }

    async fn link_account(
        &self,
        _caller: LocalOwnerCtx,
        request: LinkAccountRequest,
    ) -> Result<LinkAccountResponse, Trailer> {
        self.state
            .streams
            .account_linker()
            .link(
                &request.service,
                request.bearer.as_deref(),
                request.replaces.as_deref(),
            )
            .await
            .map_err(|err| match err {
                AccountLinkError::InvalidRequest(msg) => {
                    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, msg)
                }
            })
    }

    async fn get_core_state(
        &self,
        _caller: LocalOwnerCtx,
        _request: GetCoreStateRequest,
    ) -> Result<GetCoreStateResponse, Trailer> {
        Ok(self.state.streams.core_manager().get_core_state().await)
    }

    async fn select_core(
        &self,
        _caller: LocalOwnerCtx,
        request: SelectCoreRequest,
    ) -> Result<SelectCoreResponse, Trailer> {
        self.state
            .streams
            .core_manager()
            .select_core(&request.socket)
            .await
            .map_err(|err| Trailer::from(DomainError::from(err)))
    }

    fn get_core_log(
        &self,
        _caller: LocalOwnerCtx,
        _request: GetCoreLogRequest,
    ) -> impl Future<Output = Result<GetCoreLogResponse, Trailer>> + Send {
        std::future::ready(Ok(self.state.streams.core_manager().get_core_log()))
    }

    async fn report_core_power(
        &self,
        _caller: LocalOwnerCtx,
        request: ReportCorePowerRequest,
    ) -> Result<ReportCorePowerResponse, Trailer> {
        let event = match CorePowerEventKind::try_from(request.event) {
            Ok(CorePowerEventKind::Suspend) => CorePowerEventKind::Suspend,
            Ok(CorePowerEventKind::Resume) => CorePowerEventKind::Resume,
            _ => {
                return Err(Trailer::error(
                    StatusCode::InvalidArgument,
                    codes::INVALID_REQUEST,
                    "Invalid power event kind.",
                ));
            }
        };
        if request.at_ms < 0 {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Invalid power event timestamp.",
            ));
        }
        Ok(self
            .state
            .streams
            .core_manager()
            .report_power(event, request.at_ms)
            .await)
    }

    fn get_host_daemon_status(
        &self,
        _caller: LocalOwnerCtx,
        _request: GetHostDaemonStatusRequest,
    ) -> impl Future<Output = Result<GetHostDaemonStatusResponse, Trailer>> + Send {
        std::future::ready(Ok(GetHostDaemonStatusResponse {
            host: self.state.host.clone(),
            pid: self.state.pid,
            started_at_ms: self.state.started_at_ms,
            app_version: self.state.app_version.clone(),
        }))
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::net::UnixListener;

    use uuid::Uuid;

    use super::*;
    use sigo_host_state::ensure_private_socket_dir;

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
        log.record(&CoreLogRecord {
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
            log.record(&CoreLogRecord {
                kind: "reconnecting",
                scope: "local_core",
                stage: "connect",
                code: "retry".to_owned(),
                outcome: "reconnecting",
                sockets: vec![format!("/tmp/s-{i}.sock")],
                duration_ms: None,
                attempt: Some(u32::try_from(i).unwrap()),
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

    #[tokio::test]
    async fn core_selection_persists_in_environment_sqlite_and_explicit_takes_precedence() {
        let dir = temp_dir("sigo-core-sel");
        assert_eq!(read_saved_core_selection(&dir).await, None);

        save_core_selection(&dir, "/tmp/herdr-core/core-b.sock")
            .await
            .unwrap();
        assert_eq!(
            read_saved_core_selection(&dir).await,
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
        scanned_mgr.restore_selection().await;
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
    async fn power_report_reaches_a_later_subscriber() {
        let dir = temp_dir("sigo-core-power-late");
        let mgr = CoreManager::new(
            dir.clone(),
            &CoreConfig {
                source: CoreSourceKind::Explicit,
                sockets: vec![],
            },
            SupervisionRegistry::new(),
        );
        mgr.report_power(CorePowerEventKind::Suspend, 1).await;
        let signal = *mgr.subscribe_power().borrow();
        assert!(signal.suspended);
        assert_eq!(signal.revision, 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn core_management_rpcs_enforce_local_owner_and_reject_trusted_devices() {
        use prost::Message;
        use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
        use sigo_protocol::environment::v1::{
            CoreManagementServiceClient, core_management_service::methods as core_methods,
        };
        use sigo_rpc::{RpcCallOptions, RpcClient};
        use sigo_types::error::codes;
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
        let streams = TerminalStreamManager::with_services(
            dir.clone(),
            core_config.clone(),
            core_manager,
            account_linker,
        );
        let access = crate::access_ports::daemon_access(dir.clone());
        let inbox_stack = crate::inbox_wiring::wire_inbox_default(
            streams.local_environment_id().await,
            "This computer".to_owned(),
            &dir,
            &streams,
            supervision.clone(),
            sigo_inbox::DEFAULT_SNOOZE_MS,
            access.clone(),
            watch::channel(false).1,
            tokio_util::task::TaskTracker::new(),
        );
        let agents = inbox_stack.agents;
        let inbox = inbox_stack.inbox;
        let notifications = inbox_stack.notifications;
        let operation_approvals = inbox_stack.operation_approvals;
        let wb_config = crate::workbench_wiring::workbench_config(
            &dir,
            &streams,
            &agents,
            tokio_util::task::TaskTracker::new(),
            false,
        );
        let (layout, terminal_directory, worktree) =
            crate::workbench_wiring::build_managers(wb_config, &streams);
        let workspace_replica = crate::new_workspace_replica_manager(&dir, None);
        let runtime = crate::runtime_supervisor::RuntimeSupervisor::new(
            crate::runtime_supervisor::RuntimeSupervisorConfig::from_env(
                dir.clone(),
                streams.local_environment_id().await,
            ),
            supervision.clone(),
        );
        let state = Arc::new(crate::rpc_router::DaemonWiring {
            state_dir: dir.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 4242,
            started_at_ms: 1_700_000_000_000,
            protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS,
            features: vec![],
            workbench_origin: "http://127.0.0.1:0".to_owned(),
            relay_state,
            supervision,
            access,
            files: crate::files_wiring::new_files_manager(
                &streams,
                &agents,
                "env-test".parse().unwrap(),
                tokio_util::task::TaskTracker::new(),
            ),
            streams: streams.clone(),
            agents,
            inbox,
            operation_approvals,
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica,
            runtime,
            restart_tx: None,
            allow_remote_writes: false,
            remote_updater: None,
            claude_home: sigo_conversations::resolve_claude_home(),
            explainer_outbox: Arc::new(std::sync::OnceLock::new()),
            follow_ups_wake: Arc::new(tokio::sync::Notify::new()),
        });
        let router = crate::rpc_router::DaemonRouter::new(&state);

        let all_methods: &[(&str, Vec<u8>)] = &[
            (
                core_methods::GET_LOCAL_ENVIRONMENT,
                GetLocalEnvironmentRequest {}.encode_to_vec(),
            ),
            (
                core_methods::GET_ACCOUNT_LINK_STATUS,
                GetAccountLinkStatusRequest {}.encode_to_vec(),
            ),
            (
                core_methods::LINK_ACCOUNT,
                LinkAccountRequest {
                    service: "http://127.0.0.1:9".to_owned(),
                    bearer: None,
                    replaces: None,
                }
                .encode_to_vec(),
            ),
            (
                core_methods::GET_CORE_STATE,
                GetCoreStateRequest {}.encode_to_vec(),
            ),
            (
                core_methods::SELECT_CORE,
                SelectCoreRequest {
                    socket: "/tmp/test.sock".to_owned(),
                }
                .encode_to_vec(),
            ),
            (
                core_methods::GET_CORE_LOG,
                GetCoreLogRequest {}.encode_to_vec(),
            ),
            (
                core_methods::REPORT_CORE_POWER,
                ReportCorePowerRequest {
                    event: CorePowerEventKind::Suspend as i32,
                    at_ms: 1000,
                }
                .encode_to_vec(),
            ),
            (
                core_methods::GET_HOST_DAEMON_STATUS,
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
            let (relay_ctx, _logout_rx, _rev_rx) = sigo_access::RelayDeviceContext::new(
                "4444444444444444444444444444444444444444444444444444444444444444"
                    .parse()
                    .unwrap(),
                [0x04; sigo_channel::limits::POINT_SIZE],
                "env-key".to_owned(),
                None,
                None,
                None,
            );
            let caller = sigo_access::SessionCaller::Relay(relay_ctx);
            let r = Arc::clone(&router);
            let srv_task = tokio::spawn(async move {
                while let Some(stream) = server_session.accept_stream().await {
                    let (r, c) = (Arc::clone(&r), caller.clone());
                    tokio::spawn(async move {
                        r.dispatch_stream(stream, &c).await;
                    });
                }
            });

            let rpc = RpcClient::new(client_session.clone());
            for (method, payload) in all_methods {
                let err = rpc
                    .unary_bytes(*method, payload.clone(), RpcCallOptions::default())
                    .await
                    .unwrap_err();
                match err {
                    sigo_rpc::RpcError::Status {
                        status,
                        domain_code,
                        ..
                    } => {
                        assert_eq!(
                            status,
                            StatusCode::PermissionDenied as i32,
                            "method {method}"
                        );
                        assert_eq!(domain_code, codes::OWNER_ONLY, "method {method}");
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
            let local_peer = crate::peer::PeerCredentials {
                uid: sigo_platform::host::effective_user_id(),
                pid: std::process::id(),
                start_time_us: 1,
                is_local_owner: true,
                origin: crate::peer::PeerOrigin::UnixSocket,
            };
            let caller = sigo_access::SessionCaller::Local(local_peer);
            let r = Arc::clone(&router);
            let srv_task = tokio::spawn(async move {
                while let Some(stream) = server_session.accept_stream().await {
                    let (r, c) = (Arc::clone(&r), caller.clone());
                    tokio::spawn(async move {
                        r.dispatch_stream(stream, &c).await;
                    });
                }
            });

            let core_client =
                CoreManagementServiceClient::new(RpcClient::new(client_session.clone()));
            let env_resp = core_client
                .get_local_environment(&GetLocalEnvironmentRequest {}, RpcCallOptions::default())
                .await
                .unwrap();
            assert_ne!(env_resp.id, "");

            let status_resp = core_client
                .get_host_daemon_status(&GetHostDaemonStatusRequest {}, RpcCallOptions::default())
                .await
                .unwrap();
            assert_eq!(status_resp.pid, 4242);
            assert_eq!(status_resp.host, "cli");

            client_session.close("done");
            srv_task.abort();
        }

        let _ = fs::remove_dir_all(&dir);
    }
}
