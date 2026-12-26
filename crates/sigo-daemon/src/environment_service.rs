//! `sigo.environment.v1.EnvironmentService`: negotiation, keepalive, status, diagnostics,
//! restart handoff, Environment mutation, and link refresh.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::runtime_supervisor::HostActivity;
use tokio::sync::watch;

use crate::rpc_server::RestartRequest;
use crate::streams::TerminalStreamManager;
use sigo_environment_store::LinkEnd;
use sigo_host_state::SupervisionRegistry;
use sigo_inbox::{AgentProjectionManager, OperationApprovals};
use sigo_relay_host::RelayState;

mod rpc;
pub(crate) use rpc::relay_health;

/// Constructor-injected host dependencies of the `EnvironmentService` and
/// `EnvironmentStreamService` implementations.
pub(crate) struct EnvironmentDeps {
    pub state_dir: PathBuf,
    pub app_version: String,
    pub host: String,
    pub pid: u64,
    pub started_at_ms: i64,
    pub protocol_versions: &'static [u32],
    pub features: Vec<String>,
    pub workbench_origin: String,
    pub relay_state: RelayState,
    pub supervision: SupervisionRegistry,
    pub streams: TerminalStreamManager,
    pub operation_approvals: OperationApprovals,
    pub restart_tx: Option<tokio::sync::mpsc::Sender<RestartRequest>>,
    pub allow_remote_writes: bool,
    pub agents: AgentProjectionManager,
    pub activity: watch::Receiver<HostActivity>,
}

impl EnvironmentDeps {
    pub(crate) async fn environment_id(&self) -> sigo_types::id::EnvironmentId {
        self.streams.local_environment_id().await
    }
}

pub(crate) struct Environment {
    state: Arc<EnvironmentDeps>,
}

impl Environment {
    pub(crate) fn new(state: Arc<EnvironmentDeps>) -> Self {
        Self { state }
    }
}

pub(crate) struct EnvironmentStream {
    state: Arc<EnvironmentDeps>,
}

impl EnvironmentStream {
    pub(crate) fn new(state: Arc<EnvironmentDeps>) -> Self {
        Self { state }
    }
}

/// Whether the user has to take the place of this computer back (ADR-0100).
async fn is_superseded(state_dir: &Path) -> bool {
    let link = sigo_environment_store::EnvironmentStore::new(state_dir)
        .read_link_snapshot()
        .await
        .ok()
        .flatten();
    link.and_then(|link| link.ended)
        .is_some_and(|ended| ended.reason == LinkEnd::Superseded)
}
