//! Constructor-injected configuration and narrow ports (ADR-0082 section 3).

use std::any::Any;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::terminals::v1::{
    ExecProgramRequest, ExecProgramResponse, SendInputRequest, SendInputResponse,
};
use sigo_rpc::Trailer;
use tokio::sync::watch;

use crate::TerminalStreams;

/// Configuration for [`TerminalStreams`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    /// Owner-only state directory (`environment.sqlite` and local environment id live here).
    pub state_dir: PathBuf,
}

impl Config {
    pub fn new(state_dir: impl Into<PathBuf>) -> Self {
        Self {
            state_dir: state_dir.into(),
        }
    }
}

/// Suspend/resume signal published by the host's core manager.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PowerSignal {
    pub suspended: bool,
    pub revision: u64,
}

/// Narrow port for the host's `herdr-core` directory, power state, and lifecycle log/projection.
///
/// The host daemon injects an adapter over its `CoreManager` and `EnvironmentProjectionHub`; this
/// crate never depends on those types.
pub trait CoreHostPort: Send + Sync {
    fn resolved_sockets(&self) -> Vec<PathBuf>;
    fn is_suspended(&self) -> bool;
    fn subscribe_power(&self) -> watch::Receiver<PowerSignal>;
    fn log_connected(&self, sockets: &[PathBuf]);
    fn log_unreachable(
        &self,
        sockets: &[PathBuf],
        stage: &'static str,
        code: &str,
        elapsed_ms: Option<u32>,
    );
    fn notify_core_lost(&self, stage: &str, code: &str);
}

/// A `LocalOwnerCtx` capability that can hand its peer identity to the approval port.
///
/// The concrete peer type stays in the host daemon; the terminal streams service passes it back
/// unchanged to [`TerminalApprovalPort`].
pub trait TerminalOwnerCall {
    fn terminal_peer(&self) -> Arc<dyn Any + Send + Sync>;
}

/// Narrow port for cross-Computer write approval (`OperationApprovals` in the host daemon).
pub trait TerminalApprovalPort: Send + Sync {
    fn allow_remote_writes(&self) -> bool;

    fn admit_send_input(
        &self,
        peer: Arc<dyn Any + Send + Sync>,
        streams: TerminalStreams,
        request: SendInputRequest,
    ) -> Pin<Box<dyn std::future::Future<Output = Result<SendInputResponse, Trailer>> + Send>>;

    fn admit_exec_program(
        &self,
        peer: Arc<dyn Any + Send + Sync>,
        streams: TerminalStreams,
        request: ExecProgramRequest,
    ) -> Pin<Box<dyn std::future::Future<Output = Result<ExecProgramResponse, Trailer>> + Send>>;
}

/// Default keepalive/probe timing used by the core connection pool.
pub(crate) fn core_session_timing() -> (Duration, Duration) {
    let idle_heartbeat_ms = std::env::var("SIGO_CORE_IDLE_HEARTBEAT_MS")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(15_000);
    let probe_timeout_ms = std::env::var("SIGO_CORE_PROBE_TIMEOUT_MS")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(2_000);
    (
        Duration::from_millis(idle_heartbeat_ms),
        Duration::from_millis(probe_timeout_ms),
    )
}

/// Reads or creates the stable local environment identifier for `state_dir`.
pub fn resolve_local_environment_id(state_dir: &Path) -> String {
    use sigo_host_core::EnvironmentStore;

    let store = EnvironmentStore::new(state_dir);
    if let Ok(Some(id)) = store.read_environment_id()
        && !id.is_empty()
    {
        return id;
    }
    if let Ok(Some(snapshot)) = store.read_link_snapshot()
        && !snapshot.environment_id.is_empty()
    {
        return snapshot.environment_id;
    }
    let path = state_dir.join("local-environment-id");
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let trimmed = existing.trim();
        if uuid::Uuid::parse_str(trimmed).is_ok() {
            return trimmed.to_ascii_lowercase();
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    let _ = std::fs::create_dir_all(state_dir);
    let _ = std::fs::write(&path, &id);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    id
}
