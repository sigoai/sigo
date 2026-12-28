//! Host daemon wiring and Port adapters for the Layer 3 `sigo-workspace-replica` crate.

mod rpc;
pub(crate) use rpc::{WorkspaceTasks, WorkspaceWork};

use std::path::Path;
use std::sync::Arc;

use sigo_environment_store::EnvironmentStore;
use sigo_inbox::AgentContext;
use sigo_types::id::EnvironmentId;
use sigo_types::peer::PeerCredentials;
use sigo_types::time::SystemClock;
use sigo_workspace_replica::{
    ActiveAccountLink, ActiveAccountLinkPort, CallerAgentPort, Config, ReplicaCredentialPort,
    WorkspaceReplicaManager,
};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::streams::TerminalStreamManager;

struct EnvironmentAccountLinkPort {
    state_dir: std::path::PathBuf,
}

impl ActiveAccountLinkPort for EnvironmentAccountLinkPort {
    fn active_account_link(&self) -> sigo_types::BoxFuture<'_, Option<ActiveAccountLink>> {
        Box::pin(async move {
            let link = EnvironmentStore::new(&self.state_dir)
                .read_active_account_link()
                .await
                .ok()
                .flatten()?;

            Some(ActiveAccountLink {
                service: link.service,
                account_id: link.account_id,
            })
        })
    }
}

/// Names the coding agent whose terminal a local caller runs in.
pub(crate) struct CallerAgent {
    pub(crate) streams: TerminalStreamManager,
    pub(crate) environment_id: EnvironmentId,
}

impl CallerAgentPort for CallerAgent {
    fn agent_name(&self, caller: PeerCredentials) -> sigo_types::BoxFuture<'_, Option<String>> {
        Box::pin(async move {
            let context =
                crate::inbox_wiring::classify_caller(&caller, &self.streams, &self.environment_id)
                    .await;
            let AgentContext::Agent(pane) = context else {
                return None;
            };
            let app = pane.agent?;
            Some(sigo_conversations::agent_name(&app).map_or(app, ToOwned::to_owned))
        })
    }
}

/// Builds the workspace replica manager with its own owned `TaskTracker` and host Port adapters.
pub(crate) fn new_workspace_replica_manager(
    state_dir: &Path,
    credential_port: Option<Arc<dyn ReplicaCredentialPort>>,
    parent: &CancellationToken,
) -> WorkspaceReplicaManager {
    let mut config = Config::new(state_dir.to_path_buf(), TaskTracker::new())
        .with_clock(Arc::new(SystemClock))
        .with_account_link_port(Arc::new(EnvironmentAccountLinkPort {
            state_dir: state_dir.to_path_buf(),
        }));
    config.shutdown = parent.child_token();
    if let Some(port) = credential_port {
        config = config.with_credential_port(port);
    }
    WorkspaceReplicaManager::new(config)
}
