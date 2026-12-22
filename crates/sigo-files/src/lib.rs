//! Files domain crate (ADR-0082 Layer 3, ADR-0038, ADR-0039, ADR-0072).
//!
//! Owns Files root handles and security boundaries, local and remote-machine readers, Git diff and
//! status, path search, file watching, and server-side agent-write attribution.

#![forbid(unsafe_code)]

mod agent_write;
mod classification;
mod config;
mod diff;
mod error;
mod git_changes;
mod git_run;
mod local_source;
mod manager;
mod paths;
mod remote_machine;
mod remote_poller;
mod roots;
mod rpc;
mod search;
mod terminal_resolve;
mod watch;

pub use agent_write::{AgentWriteSubscription, FilesAgentWriteTracker};
pub use config::{
    ActiveAgentTerminal, AgentActivityPort, Config, CoreSessionRef, TerminalRootPort, WorkbenchCall,
};
pub use error::FilesError;
pub use local_source::{
    LocalDirListResult, LocalFileBody, LocalFileReadPrepared, ResolvedLocalRoot,
    ResolvedLocalRootPath, resolve_local_root, resolve_local_root_path,
};
pub use manager::{
    FilesManager, ManagedFilesRoot, OperationGuard, TerminalResolveOutput,
    UnifiedChangesSubscription, WatchSubscription,
};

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
