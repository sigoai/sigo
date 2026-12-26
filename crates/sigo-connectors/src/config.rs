//! Constructor-injected narrow ports, configuration, and authorization capability contract.

use std::path::PathBuf;
use std::sync::Arc;

use sigo_rpc::RpcCapability;
use sigo_types::id::EnvironmentId;
use sigo_types::time::{Clock, SystemClock};
use tokio_util::task::TaskTracker;

use crate::catalog::{self, CatalogEntry};

/// Opaque lease guard keeping the Runtime process alive while a long-running handler runs.
pub struct ActivityLease {
    _inner: Box<dyn Send + Sync>,
}

impl ActivityLease {
    pub fn new<T: Send + Sync + 'static>(inner: T) -> Self {
        Self {
            _inner: Box::new(inner),
        }
    }
}

/// Narrow port for Runtime activity leases.
pub trait ActivityPort: Send + Sync {
    fn acquire_lease(&self) -> ActivityLease;
}

/// Authorization capability used by the generated `ConnectorsService` implementation.
pub trait WorkbenchCall: RpcCapability + Sync {}

/// Construction-time configuration for the Connectors service.
#[derive(Clone)]
pub struct Config {
    pub state_dir: PathBuf,
    pub environment_id: EnvironmentId,
    pub clock: Arc<dyn Clock>,
    pub tasks: TaskTracker,
    pub catalog: Vec<CatalogEntry>,
}

impl Config {
    pub fn new(environment_id: EnvironmentId, state_dir: PathBuf, tasks: TaskTracker) -> Self {
        Self {
            state_dir,
            environment_id,
            clock: Arc::new(SystemClock),
            tasks,
            catalog: catalog::bundled(),
        }
    }

    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }

    /// Replaces the catalog of this release, so a test can point it at a fake service.
    pub fn with_catalog(mut self, catalog: Vec<CatalogEntry>) -> Self {
        self.catalog = catalog;
        self
    }
}
