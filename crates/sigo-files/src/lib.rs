//! Files domain crate (ADR-0082 Layer 3, ADR-0038, ADR-0039, ADR-0072).
//!
//! Owns Files root handles and security boundaries, local and remote-machine readers, Git diff and
//! status, path search, file watching, and server-side agent-write attribution.

// Integer overflow on untrusted lengths and offsets must be handled, not wrapped (ADR-0097
// section 5). Unit tests run with overflow checks, so an overflow there already fails the test.
#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

mod agent_write;
mod classification;
mod config;
mod diff;
mod error;
mod git_changes;
mod id;
mod local_source;
mod manager;
mod model;
mod numeric;
mod paths;
mod proto;
mod remote_machine;
mod remote_poller;
mod roots;
mod rpc;
mod scans;
mod search;
mod terminal_resolve;
mod watch;

pub use agent_write::{AgentWriteSubscription, FilesAgentWriteTracker};
pub use config::{
    ActiveAgentTerminal, AgentActivityPort, Config, CoreSessionRef, TerminalRootPort, WorkbenchCall,
};
pub use error::FilesError;
pub use id::{FilesOperationId, FilesSession, RootHandle};
pub use local_source::{
    LocalDirListResult, LocalFileBody, LocalFileReadPrepared, ResolvedLocalRoot,
};
pub use manager::{
    FilesManager, ManagedFilesRoot, OperationGuard, TerminalResolveOutput,
    UnifiedChangesSubscription, WatchSubscription,
};

pub use model::*;
pub use paths::is_sensitive_file_path;
pub use remote_poller::{RemoteChangesSubscription, RemoteWatchSubscription};
pub use rpc::Files as FilesRpc;
pub use watch::{LocalFilesWatcher, LocalWatchSubscription, WatchNotification};

/// Files owns no SQLite database; its empty plan keeps the workspace schema-plan aggregation uniform.
pub const fn schema_plan() -> sigo_store::SchemaPlan {
    sigo_store::SchemaPlan {
        namespace: "files",
        migrations: &[],
    }
}
