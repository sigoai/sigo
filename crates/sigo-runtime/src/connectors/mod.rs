//! Connectors & remote MCP subsystem hosted inside `sigo-runtime` (SIGO-851, ADR-0031, ADR-0072).

pub mod catalog;
pub mod http;
pub mod mcp_manifest;
pub mod policy;
pub mod service;
pub mod store;
pub mod vault;

pub use http::ConnectorHttpClient;
pub use service::{ConnectorsServiceState, register_connectors_handlers};
pub use store::{CONNECTORS_SCHEMA_PLAN, ConnectorStore, UNREADABLE_CREDENTIAL};
pub use vault::{ConnectorVault, EncryptedSecretEnvelope, VAULT_KEY_FILE, build_aad};
