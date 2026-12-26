//! Multi-source `herdr-core` discovery, persisted selection, structured connection log ring,
//! and power suspend/resume recovery for `CoreManagementService` (ADR-0072, SIGO-840).

#[cfg(any(test, target_os = "linux"))]
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use herdr_client::session::{CoreSession, CoreSessionOptions};
use herdr_client::types::TerminalListParams;
use sigo_environment_store::{EnvironmentStore, EnvironmentStoreError};
use sigo_host_state::SupervisionRegistry;
use sigo_host_state::{DegradedCode, scan_local_core_sockets};
#[cfg(test)]
use sigo_logging::MAX_LOG_ENTRIES;
use sigo_logging::{CoreLog, CoreLogRecord};
use sigo_types::error::codes;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use sigo_types::id::CoreId;
use sigo_types::sync::MutexExt;
use thiserror::Error;
use tokio::sync::watch;
use tokio::task::JoinSet;

use crate::core_probe::{CoreConfig, CoreDiagnostics, CoreHealth, CoreSourceKind};

mod rpc;

const MAX_CORE_SOCKET_PATH: usize = 4096;
const CORE_CONNECT_TIMEOUT: Duration = Duration::from_millis(2_000);

fn has_control_char(raw: &str) -> bool {
    raw.bytes().any(|b| b <= 0x1f || b == 0x7f)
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

/// Resolved core socket source with its precedence kind.
#[derive(Debug, Clone, PartialEq, Eq)]
struct ResolvedCoreSource {
    pub kind: CoreSourceKind,
    pub sockets: Vec<PathBuf>,
}

impl ResolvedCoreSource {
    fn socket_strings(&self) -> Vec<String> {
        self.sockets
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect()
    }
}

struct CoreState {
    source: ResolvedCoreSource,
    core_ids: Vec<CoreId>,
    candidates: Vec<CoreCandidate>,
}

struct CoreCandidate {
    socket: PathBuf,
    connection: Option<ConnectedCore>,
}

struct ConnectedCore {
    core_id: CoreId,
    terminals: u32,
}

#[derive(Debug, PartialEq, Eq)]
enum SelectOutcome {
    Selected,
    Explicit,
    NotFound,
}

enum PowerEvent {
    Suspend,
    Resume,
}

#[derive(Debug, PartialEq, Eq)]
enum PowerState {
    Suspended,
    Probing,
    Idle,
}

#[derive(Debug, Error)]
pub(crate) enum SelectCoreError {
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
        let explicit_sockets = if core_config.source_kind() == CoreSourceKind::Explicit {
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

    pub async fn restore_selection(&self) {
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
    fn resolve_source(&self) -> ResolvedCoreSource {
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

        for dir in sigo_host_state::local_core_directories() {
            push_dir(dir, &mut roots);
        }
        roots.into_iter().collect()
    }

    /// Probes the current source and all locally discovered candidates concurrently.
    async fn get_core_state(&self) -> CoreState {
        let source = self.resolve_source();
        let scanned_sockets = if source.kind == CoreSourceKind::Scanned {
            source.sockets.clone()
        } else {
            scan_local_core_sockets()
        };

        let (core_ids, candidates) = tokio::join!(
            probe_core_ids(&source.sockets),
            probe_candidates(&scanned_sockets)
        );

        if !core_ids.is_empty() {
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

        CoreState {
            source,
            core_ids,
            candidates,
        }
    }

    /// Saves a new core selection and bumps the selection generation so live sessions switch.
    async fn select_core(&self, socket: &str) -> Result<SelectOutcome, SelectCoreError> {
        let validated =
            validate_core_socket_path(socket).map_err(SelectCoreError::InvalidRequest)?;
        let source = self.resolve_source();
        if source.kind == CoreSourceKind::Explicit {
            return Ok(SelectOutcome::Explicit);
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
            return Ok(SelectOutcome::NotFound);
        }

        save_core_selection(&self.inner.state_dir, &validated).await?;
        *self.inner.selected_socket.lock_unpoisoned() = Some(PathBuf::from(&validated));
        self.inner.log.record_selected(&validated);
        let next = self.inner.selection_gen.fetch_add(1, Ordering::AcqRel) + 1;
        self.inner.selection_tx.send_replace(next);
        Ok(SelectOutcome::Selected)
    }

    /// Handles system suspend/resume power events from Desktop (`ReportCorePower`).
    async fn report_power(&self, event: PowerEvent) -> PowerState {
        let source = self.resolve_source();
        let suspended = matches!(event, PowerEvent::Suspend);
        self.inner.suspended.store(suspended, Ordering::Release);
        let revision = self.inner.power_tx.borrow().revision.saturating_add(1);
        self.inner.power_tx.send_replace(PowerSignal {
            suspended,
            revision,
        });
        let (code, outcome, state) = match event {
            PowerEvent::Suspend => ("power_suspend", "suspended", PowerState::Suspended),
            PowerEvent::Resume => ("power_resume", "probing", PowerState::Probing),
        };
        if source.sockets.is_empty() {
            return if suspended {
                PowerState::Suspended
            } else {
                PowerState::Idle
            };
        }
        self.inner.log.record(&CoreLogRecord {
            kind: "degraded",
            scope: "local_core",
            stage: "heartbeat",
            code: code.to_owned(),
            outcome,
            sockets: source.socket_strings(),
            duration_ms: None,
            attempt: None,
            generation: None,
        });
        if !suspended {
            self.probe_on_wake(&source).await;
        }
        state
    }

    async fn probe_on_wake(&self, source: &ResolvedCoreSource) {
        let started = Instant::now();
        let core_ids = probe_core_ids(&source.sockets).await;
        if core_ids.is_empty() {
            let elapsed = u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX);
            self.inner.log.record_unreachable(
                &source.sockets,
                "heartbeat",
                "probe_failed",
                Some(elapsed),
            );
        } else {
            self.inner.supervision.recover("core");
            self.inner.log.record_connected(&source.sockets);
        }
    }

    /// Probes the currently resolved source for `EnvironmentService/Diagnostics`.
    pub(crate) async fn probe_diagnostics(&self) -> CoreDiagnostics {
        let source = self.resolve_source();
        if source.sockets.is_empty() {
            self.inner.supervision.degrade(
                "core",
                DegradedCode::CoreUnavailable,
                "No herdr-core socket was found.",
                "hc server start",
            );
            return CoreDiagnostics {
                state: CoreHealth::NotFound,
                source: source.kind,
            };
        }
        let core_ids = probe_core_ids(&source.sockets).await;
        let state = if core_ids.is_empty() {
            let recovery = match source.kind {
                CoreSourceKind::Explicit => "sigo daemon run",
                CoreSourceKind::Selected => "sigo open",
                CoreSourceKind::Scanned => "hc server start",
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
            CoreHealth::Unreachable
        } else {
            self.inner.supervision.recover("core");
            self.inner.log.record_connected(&source.sockets);
            CoreHealth::Reachable
        };
        CoreDiagnostics {
            state,
            source: source.kind,
        }
    }
}

async fn probe_single_candidate(socket: &Path) -> CoreCandidate {
    let opts = CoreSessionOptions {
        framed: true,
        idle_heartbeat: None,
        connect_timeout: CORE_CONNECT_TIMEOUT,
        ..Default::default()
    };
    let Ok(session) = CoreSession::connect(socket, opts).await else {
        return CoreCandidate {
            socket: socket.to_path_buf(),
            connection: None,
        };
    };
    let core_id = session.core_id().clone();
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
        socket: socket.to_path_buf(),
        connection: Some(ConnectedCore { core_id, terminals }),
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

async fn probe_core_ids(sockets: &[PathBuf]) -> Vec<CoreId> {
    probe_candidates(sockets)
        .await
        .into_iter()
        .filter_map(|candidate| candidate.connection.map(|connected| connected.core_id))
        .collect()
}

/// Constructor-injected dependencies of the `CoreManagementService` implementation.
pub struct CoreManagementDeps {
    pub app_version: String,
    pub host: String,
    pub pid: u64,
    pub started_at_ms: i64,
    pub core_manager: CoreManager,
    pub account_linker: crate::AccountLinker,
}

/// Generated `sigo.environment.v1.CoreManagementService` implementation (ADR-0081).
pub struct CoreManagement {
    state: Arc<CoreManagementDeps>,
}

impl CoreManagement {
    pub fn new(state: Arc<CoreManagementDeps>) -> Self {
        Self { state }
    }
}

impl sigo_workbench::CoreStatePort for CoreManager {
    fn selection_generation(&self) -> u64 {
        self.selection_generation()
    }

    fn is_suspended(&self) -> bool {
        self.is_suspended()
    }

    fn subscribe_selection_changes(&self) -> watch::Receiver<u64> {
        self.subscribe_selection_changes()
    }

    fn source_roots(&self) -> Vec<PathBuf> {
        self.source_roots()
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::net::UnixListener;

    use uuid::Uuid;

    use super::*;
    use sigo_host_state::ensure_private_socket_dir;
    use sigo_protocol::environment::v1::CoreSourceKind as WireSourceKind;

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
                source: WireSourceKind::Scanned,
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
                source: WireSourceKind::Explicit,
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
                source: WireSourceKind::Explicit,
                sockets: vec![sock_path.clone()],
            },
            SupervisionRegistry::new(),
        );

        // Explicit source returns Explicit outcome without overwriting disk.
        let sel = explicit_mgr
            .select_core(&sock_path.to_string_lossy())
            .await
            .unwrap();
        assert_eq!(sel, SelectOutcome::Explicit);

        // Relative path returns InvalidRequest.
        let err = explicit_mgr.select_core("relative.sock").await.unwrap_err();
        assert!(matches!(err, SelectCoreError::InvalidRequest(_)));

        // Suspend pauses without counting failure; resume probes immediately.
        let suspended = explicit_mgr.report_power(PowerEvent::Suspend).await;
        assert_eq!(suspended, PowerState::Suspended);
        assert!(explicit_mgr.is_suspended());

        let resumed = explicit_mgr.report_power(PowerEvent::Resume).await;
        assert_eq!(resumed, PowerState::Probing);
        assert!(!explicit_mgr.is_suspended());

        let entries = explicit_mgr.log().entries();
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
                source: WireSourceKind::Explicit,
                sockets: vec![],
            },
            SupervisionRegistry::new(),
        );
        mgr.report_power(PowerEvent::Suspend).await;
        let signal = *mgr.subscribe_power().borrow();
        assert!(signal.suspended);
        assert_eq!(signal.revision, 1);
        let _ = fs::remove_dir_all(&dir);
    }
}
