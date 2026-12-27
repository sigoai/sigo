//! Connectors domain crate (ADR-0082 Layer 3, ADR-0031, ADR-0072).
//!
//! Owns external HTTP/MCP Connectors, the first-party connector catalog, authorization policy,
//! the encrypted credential vault, and the frozen MCP manifest loader. The generated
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
mod policy;
mod service;
mod store;
mod vault;

pub use config::{ActivityLease, ActivityPort, Config, WorkbenchCall};
pub use error::ConnectorsError;
pub use http::ConnectorHttpError;
pub use inspect::ConnectorDegradation;
pub use mcp_manifest::{McpManifestDiff, McpToolDriftItem};
pub use migration::ConnectorMigrationGrant;
pub use service::{
    BotConnectorTool, BotConnectorToolRoute, BotConnectorTools, ConnectorApproval,
    ConnectorChangeHook, ConnectorFailureKind, ConnectorToolFailure, ConnectorToolInput,
    ConnectorToolResult, ConnectorsRpc, ConnectorsServiceState,
};

/// Copy-rehearsed schema migration plan for the `connectors` namespace inside `bots.sqlite`.
pub fn schema_plan() -> sigo_store::SchemaPlan {
    store::CONNECTORS_SCHEMA_PLAN
}
