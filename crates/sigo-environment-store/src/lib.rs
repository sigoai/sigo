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

/// Reads or creates the stable local environment identifier for `state_dir`.
pub async fn resolve_local_environment_id(
    state_dir: &std::path::Path,
) -> sigo_types::id::EnvironmentId {
    use environment_store::EnvironmentStore;

    let store = EnvironmentStore::new(state_dir);
    // The SQLite `environment.id` is canonical; load or create it atomically so concurrent
    // startup callers never mint different IDs before the database row exists.
    if let Ok(id) = store.load_or_create_environment_id().await {
        return id;
    }
    if let Ok(Some(id)) = store.read_environment_id().await {
        return id;
    }
    if let Ok(Some(snapshot)) = store.read_link_snapshot().await {
        return snapshot.environment_id;
    }
    store.fallback_environment_id().await
}

/// Apply this store's migrations to the updater's isolated copy.
pub fn rehearse_store(copy_dir: &std::path::Path) -> Result<(), sigo_store::StoreError> {
    sigo_store::maintenance::Database::Environment.rehearse(copy_dir, &ENVIRONMENT_SCHEMA_PLAN)
}

/// Computes the account-link scope string used to fence pending Operation Approvals across
/// unlink/re-link transitions (mirrors `daemon-workbench-services.ts`).
impl EnvironmentStore {
    pub async fn account_link_scope(&self) -> String {
        match self.read_link_snapshot().await {
            Ok(Some(snap)) => format!(
                "{}\0{}\0{}\0{:?}",
                snap.service_origin,
                snap.account_id,
                snap.linked_at,
                snap.ended.map(|ended| ended.at)
            ),
            _ => String::new(),
        }
    }
}
