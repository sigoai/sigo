//! Construction-time configuration for the cross-Environment domain crate.

use std::path::PathBuf;
use std::sync::Arc;

use sigo_types::time::{Clock, SystemClock};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

/// Default connect, RPC, and attach handshake budgets.
pub(crate) const PREPARE_TIMEOUT_MS: u64 = 14_000;
pub(crate) const RPC_TIMEOUT_MS: u64 = 12_000;
pub(crate) const ATTACH_HANDSHAKE_TIMEOUT_MS: u64 = 14_000;

/// Configuration injected by the Host daemon into the PeerEnvironment services and pool.
#[derive(Clone)]
pub struct Config {
    pub state_dir: PathBuf,
    pub app_version: String,
    pub features: Vec<String>,
    pub workbench_origin: String,
    pub allow_remote_writes: bool,
    pub(crate) remote_updater: Option<crate::RemoteUpdater>,
    pub tasks: TaskTracker,
    pub shutdown: CancellationToken,
    pub clock: Arc<dyn Clock>,
}

impl Config {
    pub fn new(state_dir: impl Into<PathBuf>, tasks: TaskTracker) -> Self {
        Self {
            state_dir: state_dir.into(),
            app_version: String::new(),
            features: Vec::new(),
            workbench_origin: String::new(),
            allow_remote_writes: false,
            remote_updater: None,
            tasks,
            shutdown: CancellationToken::new(),
            clock: Arc::new(SystemClock),
        }
    }

    pub fn with_app_version(mut self, app_version: impl Into<String>) -> Self {
        self.app_version = app_version.into();
        self
    }

    pub fn with_features(mut self, features: Vec<String>) -> Self {
        self.features = features;
        self
    }

    pub fn with_workbench_origin(mut self, origin: impl Into<String>) -> Self {
        self.workbench_origin = origin.into();
        self
    }

    pub fn with_allow_remote_writes(mut self, allow: bool) -> Self {
        self.allow_remote_writes = allow;
        self
    }

    pub fn with_remote_updater(mut self, updater: Option<crate::RemoteUpdater>) -> Self {
        self.remote_updater = updater;
        self
    }

    pub fn with_shutdown(mut self, shutdown: CancellationToken) -> Self {
        self.shutdown = shutdown;
        self
    }

    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }
}
