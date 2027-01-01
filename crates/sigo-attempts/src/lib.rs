//! Attempts on this computer (ADR-0114).

pub mod attempt_machine;
pub use attempt_machine::*;

pub mod agent_status;
pub mod attempts;
pub mod evidence;
pub mod intake;
pub mod lender;
pub mod messenger;
pub mod options;
pub mod record;
pub mod terminals;
pub mod watcher;
pub use attempts::*;

pub const SCHEMA: &str = concat!(
    include_str!("schema_25.sql"),
    include_str!("terminal_records.sql"),
    include_str!("workspace.sql"),
    include_str!("workspace_cancellation.sql"),
    include_str!("workspace_start_receipt.sql"),
    include_str!("workspace_recovery.sql"),
    include_str!("answer_reason.sql"),
    include_str!("outside.sql"),
    include_str!("published.sql"),
    include_str!("attempt_conversations.sql")
);

/// RAII lease guard keeping the owning Runtime process from idle-exiting during Attempt work.
pub type ActivityLease = Box<dyn Send + Sync + 'static>;

/// Narrow port for Runtime activity leases.
pub trait ActivityPort: Send + Sync + 'static {
    fn acquire_lease(&self) -> ActivityLease;
}

/// The information needed to launch an agent and read its conversation.
pub struct Profile {
    pub name: String,
    pub agent_driver: String,
}

pub trait SupervisorProfile: Send + Sync {
    fn profile<'a>(
        &'a self,
        id: &'a sigo_types::id::BotId,
    ) -> sigo_types::BoxFuture<'a, Result<Option<Profile>, sigo_store::StoreError>>;
}

pub mod core_sessions {
    use herdr_client::session::CoreSession;
    use sigo_types::{BoxFuture, id::CoreId};

    pub const CORE_RPC_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);

    pub trait TerminalSessions: Send + Sync {
        fn first(&self) -> BoxFuture<'_, Option<CoreSession>>;
        fn with_id<'a>(&'a self, id: &'a CoreId) -> BoxFuture<'a, Option<CoreSession>>;
    }
}
