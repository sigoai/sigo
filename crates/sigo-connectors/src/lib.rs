//! Connectors domain crate (ADR-0082 Layer 3, ADR-0031, ADR-0072).
//!
//! Owns the catalog of remote MCP servers, the owner's connections and the grants of each Bot
//! (ADR-0110), the tool policy, the encrypted credential vault, and the frozen manifests of servers
//! that the owner added. The generated
//! `ConnectorsService` implementation receives narrow ports at construction and the Runtime
//! process shell keeps only wiring adapters.

mod catalog;
mod config;
mod conversion;
mod error;
mod http;
mod inspect;
mod mcp_manifest;
mod migration;
mod oauth;
mod policy;
mod service;
mod store;
mod tool_match;
mod vault;

#[cfg(feature = "test-support")]
pub mod test_support;

pub use catalog::{AccountTool, CatalogEntry, catalog_ids, catalog_name};
pub use config::{
    AccountService, AccountServicePort, ActivityLease, ActivityPort, AddedServerPlan, Config,
    PlanPort, WorkbenchCall,
};
pub use error::ConnectorsError;
pub use http::ConnectorHttpError;
pub use inspect::ConnectorDegradation;
pub use mcp_manifest::{McpManifestDiff, McpToolDriftItem};
pub use migration::{ConnectionKind, ConnectorMigrationGrant};
pub use policy::ConversationKind;
pub use service::{
    AccessStanding, AccessStep, CalledService, ConnectorApproval, ConnectorChangeHook,
    ConnectorFailureKind, ConnectorToolFailure, ConnectorToolInput, ConnectorToolResult,
    ConnectorsRpc, ConnectorsServiceState, MissingAccess, ProposalGrant, ProposalGrantResult,
    ProposalRequest, ToolSearch, WantedAccess, finish_proposal_grant_tx, remove_proposal_grants,
};

/// Copy-rehearsed schema migration plan for the `connectors` namespace inside `bots.sqlite`.
pub fn schema_plan() -> sigo_store::SchemaPlan {
    store::CONNECTORS_SCHEMA_PLAN
}
