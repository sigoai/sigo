//! Constructor-injected narrow ports, configuration, and authorization capability contract.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use herdr_client::session::CoreSession;
pub use sigo_rpc::WorkbenchCall;
use sigo_types::time::{Clock, SystemClock};
use tokio_util::task::TaskTracker;

/// One connected `herdr-core` session with its core identifier.
#[derive(Clone)]
pub struct CoreSessionRef {
    pub core_id: String,
    pub session: CoreSession,
}

/// Narrow port for terminal-root and remote-machine session lookup.
pub trait TerminalRootPort: Send + Sync {
    /// Lists the live core sessions, local and remote, in stable order.
    fn list_core_sessions(&self) -> Pin<Box<dyn Future<Output = Vec<CoreSessionRef>> + Send + '_>>;
}

/// One terminal currently executing an agent in `In progress` state.
#[derive(Debug, Clone)]
pub struct ActiveAgentTerminal {
    pub id: String,
    pub cwd: String,
    pub name: Option<String>,
}

/// Narrow port for authoritative terminal agent activity.
pub trait AgentActivityPort: Send + Sync {
    /// Returns local terminals whose agent is currently working.
    fn working_agents(&self)
    -> Pin<Box<dyn Future<Output = Vec<ActiveAgentTerminal>> + Send + '_>>;
}

/// Construction-time configuration for the Files service.
#[derive(Clone)]
pub struct Config {
    pub environment_id: String,
    pub tasks: TaskTracker,
    pub clock: Arc<dyn Clock>,
}

impl Config {
    pub fn new(environment_id: impl Into<String>, tasks: TaskTracker) -> Self {
        Self {
            environment_id: environment_id.into(),
            tasks,
            clock: Arc::new(SystemClock),
        }
    }

    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }
}
