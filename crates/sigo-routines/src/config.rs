//! Construction-time configuration and narrow constructor-injected Ports for `sigo-routines`.

use std::path::PathBuf;
use std::sync::Arc;

use sigo_store::SqliteStore;
use sigo_types::error::DomainError;
use sigo_types::id::BotId;
use sigo_types::time::{Clock, SystemClock, UnixMs};

/// RAII lease guard keeping the owning Runtime process from idle-exiting during routine work.
pub type ActivityLease = Box<dyn Send + Sync + 'static>;

/// Narrow port for Runtime activity leases and scheduled wake publication.
pub trait RoutineActivityPort: Send + Sync + 'static {
    fn acquire_lease(&self) -> ActivityLease;
    fn set_next_wake_at_ms(&self, wake_at: Option<UnixMs>);
}

/// Narrow port for checking whether a Bot is active (missing Bots count as active).
pub trait BotDirectoryPort: Send + Sync + 'static {
    fn is_bot_active<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> sigo_types::BoxFuture<'a, Result<bool, DomainError>>;
}

/// Immutable dependencies and configuration for `RoutinesServiceState`.
#[derive(Clone)]
pub struct Config {
    pub state_dir: PathBuf,
    pub environment_id: String,
    pub sqlite: SqliteStore,
    pub clock: Arc<dyn Clock>,
    pub activity: Arc<dyn RoutineActivityPort>,
    pub bots: Arc<dyn BotDirectoryPort>,
}

impl Config {
    pub fn new(
        state_dir: impl Into<PathBuf>,
        environment_id: impl Into<String>,
        sqlite: SqliteStore,
        activity: Arc<dyn RoutineActivityPort>,
        bots: Arc<dyn BotDirectoryPort>,
    ) -> Self {
        Self {
            state_dir: state_dir.into(),
            environment_id: environment_id.into(),
            sqlite,
            clock: Arc::new(SystemClock),
            activity,
            bots,
        }
    }

    #[must_use]
    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }
}
