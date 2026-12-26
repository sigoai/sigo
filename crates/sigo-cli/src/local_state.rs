//! Local CLI state helpers delegating `environment.sqlite` access to `sigo-host-core`
//! and providing best-effort replica cleanup.

use std::path::{Path, PathBuf};
use std::time::Duration;

pub use sigo_host_core::{
    AccountLinkLock, AccountLinkRecord as LocalAccountLink,
    EnvironmentStoreError as LocalStateError,
    normalize_environment_name as normalize_computer_name,
};
use sigo_host_core::{EndedLink, EnvironmentStore};
use sigo_service_client::signing::{ChannelKeyCertificate, EnvironmentSigner};
use sigo_types::id::AccountId;
use sigo_types::time::{UnixMs, format_rfc3339_millis};
use sigo_workspace_replica::{WorkspaceReplicaScope, forget_stopped_workspace_replica};

const REPLICA_DB_FILE: &str = "workspace-replica.sqlite";
const CLI_ACCOUNT_LINK_LOCK_TIMEOUT: Duration = Duration::from_secs(15);

pub fn cli_state_dir() -> PathBuf {
    sigo_host_core::default_state_dir()
}

/// Formats a Unix epoch timestamp in milliseconds as an ISO-8601 UTC string (`YYYY-MM-DDTHH:MM:SS.sssZ`).
pub fn format_iso_utc_ms(ms: i64) -> String {
    format_rfc3339_millis(UnixMs(ms.max(0)))
}

/// Reads the local account link from `environment.sqlite` without creating the database.
pub async fn read_local_account_link(state_dir: &Path) -> Option<LocalAccountLink> {
    EnvironmentStore::new(state_dir)
        .read_account_link()
        .await
        .ok()
        .flatten()
}

/// Reads the local active (not unlinked) account link, if any.
pub async fn read_active_account_link(state_dir: &Path) -> Option<LocalAccountLink> {
    EnvironmentStore::new(state_dir)
        .read_active_account_link()
        .await
        .ok()
        .flatten()
}

pub async fn read_environment_id_if_exists(state_dir: &Path) -> Option<String> {
    EnvironmentStore::new(state_dir)
        .read_environment_id()
        .await
        .ok()
        .flatten()
}

pub async fn load_or_create_environment_id(state_dir: &Path) -> Result<String, LocalStateError> {
    EnvironmentStore::new(state_dir)
        .load_or_create_environment_id()
        .await
}

pub async fn load_or_create_relay_identity(
    state_dir: &Path,
) -> Result<EnvironmentSigner, LocalStateError> {
    EnvironmentStore::new(state_dir)
        .load_or_create_relay_identity()
        .await
}

pub async fn load_or_create_channel_key_certificate(
    state_dir: &Path,
    environment_id: &str,
    identity: &EnvironmentSigner,
) -> Result<ChannelKeyCertificate, LocalStateError> {
    EnvironmentStore::new(state_dir)
        .load_or_create_channel_key_certificate(environment_id, identity)
        .await
}

pub async fn save_local_account_link(
    state_dir: &Path,
    service: &str,
    account_id: &str,
    account_name: Option<&str>,
) -> Result<(), LocalStateError> {
    EnvironmentStore::new(state_dir)
        .save_account_link(service, account_id, account_name)
        .await
}

pub async fn mark_local_account_link_ended(
    state_dir: &Path,
    link: &LocalAccountLink,
    ended: EndedLink,
) -> Result<(), LocalStateError> {
    let _ = EnvironmentStore::new(state_dir)
        .mark_account_link_ended_cas(&link.service, &link.account_id, link.linked_at, ended)
        .await?;
    Ok(())
}

pub async fn acquire_account_link_lock(
    state_dir: &Path,
) -> Result<AccountLinkLock, LocalStateError> {
    EnvironmentStore::new(state_dir)
        .acquire_account_link_lock(CLI_ACCOUNT_LINK_LOCK_TIMEOUT)
        .await
}

/// Best-effort cleanup of local Workspace default selection and stopped replica revocation fence.
pub async fn forget_local_replica_best_effort(
    state_dir: &Path,
    service_origin: &str,
    account_id: &str,
    receipt_id: &str,
) {
    crate::workspace::forget_workspace_default(state_dir, service_origin, account_id);
    let replica_path = state_dir.join(REPLICA_DB_FILE);
    if !tokio::fs::try_exists(replica_path).await.unwrap_or(false) {
        return;
    }
    let (Ok(account_id), Ok(receipt_id)) = (AccountId::try_from(account_id), receipt_id.parse())
    else {
        return;
    };
    let scope = WorkspaceReplicaScope {
        service: service_origin.to_owned(),
        account_id,
        receipt_id: Some(receipt_id),
    };
    let _ = forget_stopped_workspace_replica(state_dir, &scope).await;
}
