//! Constructor-injected configuration and narrow ports (ADR-0082 section 3).

use sigo_types::id::EnvironmentId;
use std::path::{Path, PathBuf};
use std::time::Duration;

use sigo_protocol::terminals::v1::{
    ExecProgramRequest, ExecProgramResponse, SendInputRequest, SendInputResponse,
};
pub use sigo_rpc::TerminalOwnerCall;
use sigo_rpc::Trailer;
use sigo_types::BoxFuture;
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

/// Narrow port for cross-Computer write approval (`OperationApprovals` in the host daemon).
pub trait TerminalApprovalPort: Send + Sync {
    fn allow_remote_writes(&self) -> bool;

    fn admit_send_input(
        &self,
        peer: sigo_types::peer::PeerCredentials,
        streams: TerminalStreams,
        request: SendInputRequest,
    ) -> BoxFuture<'static, Result<SendInputResponse, Trailer>>;

    fn admit_exec_program(
        &self,
        peer: sigo_types::peer::PeerCredentials,
        streams: TerminalStreams,
        request: ExecProgramRequest,
    ) -> BoxFuture<'static, Result<ExecProgramResponse, Trailer>>;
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
pub async fn resolve_local_environment_id(state_dir: &Path) -> EnvironmentId {
    use sigo_host_core::EnvironmentStore;

    let store = EnvironmentStore::new(state_dir);
    // The SQLite `environment.id` is canonical; load or create it atomically so concurrent
    // startup callers never mint different IDs before the database row exists.
    if let Ok(id) = store.load_or_create_environment_id().await
        && let Ok(id) = id.as_str().parse()
    {
        return id;
    }
    if let Ok(Some(id)) = store.read_environment_id().await
        && let Ok(id) = id.as_str().parse()
    {
        return id;
    }
    if let Ok(Some(snapshot)) = store.read_link_snapshot().await
        && let Ok(id) = snapshot.environment_id.as_str().parse()
    {
        return id;
    }
    store
        .fallback_environment_id()
        .await
        .as_str()
        .parse()
        .expect("valid fallback environment ID")
}
