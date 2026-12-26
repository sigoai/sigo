//! Canonical Environment identity, Relay certificates, and account links.
//!
//! All access to environment.sqlite goes through this crate.

mod environment_origin;
mod environment_store;

pub use environment_origin::{
    OriginHost, account_state_dir, default_environment_name, default_environment_name_on,
    resolve_environment_origin, resolve_environment_origin_on,
};
pub use environment_store::{
    AccountLinkLock, AccountLinkRecord, ENVIRONMENT_DB_FILE, ENVIRONMENT_SCHEMA_PLAN, EndedLink,
    EnvironmentLinkSnapshot, EnvironmentStore, EnvironmentStoreError, LinkEnd,
    LinkedEnvironmentSigner, StoredChannelKey, StoredChannelKeyPair, StoredRelayIdentity,
    new_environment_id, normalize_environment_name,
};
