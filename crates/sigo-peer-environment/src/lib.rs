//! Peer Environment domain crate (ADR-0082 Layer 3, ADR-0081).
//!
//! Owns the daemon-owned `PeerEnvironmentPool` actor, outbound Relay v2 + Noise NK connections,
//! enrollment, cross-Environment RPC forwarding, and the remote attach records tunnel. The public
//! facade exposes only service handles/constructors, [`Config`], narrow Port traits, public DTOs and
//! errors, [`schema_plan()`], and the generated service trait implementations.

mod actor;
mod attach;
mod config;
mod error;
mod initiator;
mod model;
mod operations;
mod peer;
mod pool;
mod ports;
mod prepare;
mod proto;
mod rpc;
mod target;
mod writes;

pub use config::Config;
pub use remote_update::{REMOTE_RUNTIME_UPDATE_FEATURE, RemoteUpdater};
mod remote_update;
pub use error::PeerEnvironmentError;
pub use initiator::PeerEnvironmentRpc;
pub use model::{
    AgentEntry, AgentEvent, AgentEventKind, AgentList, AgentReply, AgentRequest, AgentState,
    AgentStopped, CatalogPane, CatalogSpace, CatalogTab, CatalogTarget, CatalogTerminal,
    EnvironmentCatalog, ExecProgram, InboxGroup, InputSent, ProgramOutput, ReadScreen,
    RemoteResult, ReplyAgent, ReplyInput, SendInput, StopAgent, TerminalReference, WaitAgent,
};
pub use pool::PeerEnvironmentPool;
pub use ports::{
    AgentEventSink, ApprovalAdmissionError, ApprovalExecutionOutcome, ApprovalFacts,
    ApprovalGatePort, ApprovalResponse, LinkedEnvironment, LocalStreamBridgePort, PeerIdentityPort,
};
pub use sigo_records::ATTACH_NOTICE_SENTINEL;
pub use target::PeerEnvironmentTargetRpc;

/// The crate owns no SQLite database; its empty plan keeps schema-plan aggregation uniform.
pub const fn schema_plan() -> Option<&'static sigo_store::SchemaPlan> {
    None
}
