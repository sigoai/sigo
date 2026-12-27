//! Constructor-injected configuration and narrow Port traits (ADR-0082 sections 3 and 4).

use sigo_types::BoxFuture;
use sigo_types::id::{CoreId, EnvironmentId};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use sigo_types::time::{Clock, SystemClock};
use tokio::sync::{broadcast, watch};
use tokio_util::task::TaskTracker;

/// Local Owner Environment identity read through the host daemon.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalEnvironment {
    pub id: EnvironmentId,
    pub name: String,
}

/// Narrow port over the host daemon's CoreManager state needed by the projection and directory.
pub trait CoreStatePort: Send + Sync {
    fn selection_generation(&self) -> u64;
    fn is_suspended(&self) -> bool;
    fn subscribe_selection_changes(&self) -> watch::Receiver<u64>;
    /// Existing directories whose filesystem changes can create or remove a local
    /// `herdr-core` socket. Empty means filesystem discovery notifications are unavailable.
    fn source_roots(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}

/// Narrow port over the host daemon's local environment identity.
pub trait EnvironmentScopePort: Send + Sync {
    /// Local environment identity used by TerminalDirectory and Workbench catalog projection.
    fn local_environment(&self) -> BoxFuture<'_, LocalEnvironment>;
    /// Active environment ID used by RPC scope checks.
    fn environment_id(&self) -> BoxFuture<'_, EnvironmentId>;
}

/// Reason a shared core document was invalidated on the `events.subscribe` stream.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DocInvalidationReason {
    Event,
    Missed,
    Reconnect,
}

/// Document invalidation event fanned out from the shared per-core `events.subscribe` stream.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DocInvalidatedEvent {
    pub core_id: CoreId,
    pub doc_name: String,
    pub version: Option<u64>,
    pub reason: DocInvalidationReason,
}

/// Narrow port over the daemon's Agent projection bookkeeping.
pub trait AgentProjectionPort: Send + Sync {
    fn subscribe_doc_invalidations(&self) -> broadcast::Receiver<DocInvalidatedEvent>;
    fn terminal_cwds(&self, core_id: &CoreId) -> HashMap<String, String>;
}

/// Chat hook arguments and label returned by [`AgentLaunchHookPort`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentChatHook {
    pub args: Vec<String>,
    pub label_key: String,
    pub label_value: String,
}

/// Narrow port replacing the direct `sigo-conversations` dependency (ADR-0082 section 1).
pub trait AgentLaunchHookPort: Send + Sync {
    /// `cwd` is where the agent starts.
    fn prepare_agent_chat_hook(
        &self,
        agent: &str,
        state_dir: &Path,
        cwd: &Path,
    ) -> Option<AgentChatHook>;
    fn shell_quote(&self, arg: &str) -> String;
}

/// Construction-time Workbench configuration and constructor-injected ports.
#[derive(Clone)]
pub struct Config {
    pub state_dir: PathBuf,
    pub tasks: TaskTracker,
    pub clock: Arc<dyn Clock>,
    pub allow_remote_writes: bool,
    pub core_state: Arc<dyn CoreStatePort>,
    pub environment_scope: Arc<dyn EnvironmentScopePort>,
    pub agent_projection: Arc<dyn AgentProjectionPort>,
    pub agent_launch_hooks: Arc<dyn AgentLaunchHookPort>,
}

impl Config {
    pub fn new(
        state_dir: PathBuf,
        tasks: TaskTracker,
        core_state: Arc<dyn CoreStatePort>,
        environment_scope: Arc<dyn EnvironmentScopePort>,
        agent_projection: Arc<dyn AgentProjectionPort>,
        agent_launch_hooks: Arc<dyn AgentLaunchHookPort>,
    ) -> Self {
        Self {
            state_dir,
            tasks,
            clock: Arc::new(SystemClock),
            allow_remote_writes: false,
            core_state,
            environment_scope,
            agent_projection,
            agent_launch_hooks,
        }
    }

    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }

    pub fn with_allow_remote_writes(mut self, allow_remote_writes: bool) -> Self {
        self.allow_remote_writes = allow_remote_writes;
        self
    }
}
