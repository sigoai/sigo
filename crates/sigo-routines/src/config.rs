//! Construction-time configuration and narrow constructor-injected Ports for `sigo-routines`.

use sigo_types::id::{BotId, EnvironmentId};

use std::path::PathBuf;
use std::sync::Arc;

use sigo_service_client::RuntimeRelay;
use sigo_store::SqliteStore;
use sigo_types::error::DomainError;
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

/// A first turn in a new private owner conversation. Both IDs are reserved before dispatch.
pub struct RoutineTurn {
    pub operation_id: sigo_types::id::OperationId,
    pub bot_id: BotId,
    pub turn_id: sigo_types::id::TurnId,
    pub conversation_id: sigo_types::id::ConversationId,
    pub instructions: String,
    pub context: String,
    pub webhook: Option<WebhookCall>,
}

/// Verification belongs to this accepted call, independent of future Routine edits.
pub struct WebhookCall {
    pub payload: String,
    pub verified: bool,
}

pub trait RoutineTurnPort: Send + Sync {
    /// Called on the SQLite writer before committing a new hit.
    fn require_recovery(&self) -> std::io::Result<()>;
    /// Read the original assistant item in the same snapshot as the reported hit.
    fn report_text(
        &self,
        db: &rusqlite::Connection,
        bot: &BotId,
        conversation: &sigo_types::id::ConversationId,
        turn: &sigo_types::id::TurnId,
    ) -> Result<String, sigo_store::StoreError>;

    fn awaits_decision(
        &self,
        db: &rusqlite::Connection,
        bot: &BotId,
        turn: &sigo_types::id::TurnId,
    ) -> Result<bool, sigo_store::StoreError>;
    /// Return false to preserve a conversation with owner participation or pending decisions.
    fn remove_conversation_tx(
        &self,
        tx: &rusqlite::Transaction<'_>,
        conversation: &sigo_types::id::ConversationId,
        deleting: bool,
    ) -> Result<bool, sigo_store::StoreError>;
    /// After the commit that deleted the conversations of a Routine: what they had on the disk goes.
    fn conversations_removed(&self) -> sigo_types::BoxFuture<'_, ()>;
    fn start(&self, turn: RoutineTurn) -> sigo_types::BoxFuture<'_, Result<(), DomainError>>;
}

/// Immutable dependencies and configuration for `RoutinesServiceState`.
#[derive(Clone)]
pub struct Config {
    pub state_dir: PathBuf,
    pub environment_id: EnvironmentId,
    pub sqlite: SqliteStore,
    pub clock: Arc<dyn Clock>,
    pub activity: Arc<dyn RoutineActivityPort>,
    pub bots: Arc<dyn BotDirectoryPort>,
    pub relay: Arc<dyn RuntimeRelay>,
}

impl Config {
    pub fn new(
        state_dir: impl Into<PathBuf>,
        environment_id: EnvironmentId,
        sqlite: SqliteStore,
        activity: Arc<dyn RoutineActivityPort>,
        bots: Arc<dyn BotDirectoryPort>,
        relay: Arc<dyn RuntimeRelay>,
    ) -> Self {
        Self {
            state_dir: state_dir.into(),
            environment_id,
            sqlite,
            clock: Arc::new(SystemClock),
            activity,
            bots,
            relay,
        }
    }

    #[must_use]
    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }
}
