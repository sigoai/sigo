//! Constructor-injected narrow ports, configuration, and authorization capability contract.

use std::path::PathBuf;
use std::sync::Arc;

use sigo_rpc::RpcCapability;
use sigo_types::error::DomainError;
use sigo_types::id::{BotId, EnvironmentId};
use sigo_types::time::{Clock, SystemClock, UnixMs};
use tokio_util::task::TaskTracker;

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

/// Narrow port for Runtime activity leases and quota wake scheduling.
pub trait ActivityPort: Send + Sync {
    fn acquire_lease(&self) -> ActivityLease;
    fn set_next_wake_at_ms(&self, wake_at: Option<UnixMs>);
}

/// Narrow port for checking whether a Bot still exists in the Runtime Bots domain.
pub trait BotExistsPort: Send + Sync {
    fn bot_exists<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> sigo_types::BoxFuture<'a, Result<bool, DomainError>>;
}

/// Authorization capability used by the generated `ModelAccessService` implementation.
pub trait WorkbenchCall: RpcCapability + Sync {}

/// Whether the adapter of a coding plan gives images to its model, with the CLI version that was
/// detected (ADR-0124).
pub type CliSeesImages = fn(adapter: &str, version: Option<[u32; 3]>) -> bool;

/// Construction-time configuration for the Model Access service.
#[derive(Clone)]
pub struct Config {
    pub state_dir: PathBuf,
    pub environment_id: EnvironmentId,
    pub tasks: TaskTracker,
    pub clock: Arc<dyn Clock>,
    pub cli_sees_images: CliSeesImages,
}

impl Config {
    pub fn new(
        environment_id: EnvironmentId,
        state_dir: PathBuf,
        tasks: TaskTracker,
        cli_sees_images: CliSeesImages,
    ) -> Self {
        Self {
            state_dir,
            environment_id,
            tasks,
            clock: Arc::new(SystemClock),
            cli_sees_images,
        }
    }

    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }
}
