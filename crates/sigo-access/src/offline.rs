//! Offline device-management facade used by the CLI when the Host daemon is not running.
//!
//! Exposes only public DTOs and operations; storage types and SQL never leave `sigo-access`.

use sigo_types::id::DeviceId;
use sigo_types::time::UnixMs;

use crate::config::Config;
use crate::model::{
    AccessError, AccessPolicy, DeviceTrust, OwnerDevicesSnapshot, PendingApproval, RevokedDevice,
    TrustedDevice,
};
use crate::store::AccessStore;

/// Encapsulated offline facade over `access.sqlite`.
#[derive(Clone)]
pub struct OfflineAccess {
    store: AccessStore,
}

impl OfflineAccess {
    pub fn new(config: Config) -> Self {
        Self {
            store: AccessStore::new(config.state_dir, config.clock),
        }
    }

    /// Canonical `sigo-store` schema plan for `access.sqlite`.
    pub const fn schema_plan() -> &'static sigo_store::SchemaPlan {
        crate::store::schema_plan()
    }

    /// Cleans up legacy local-pairing tables on startup without creating a fresh database.
    pub fn migrate_legacy_if_existing(&self) {
        self.store.migrate_legacy_if_existing();
    }

    pub fn policy(&self) -> AccessPolicy {
        self.store.policy()
    }

    pub fn set_policy(&self, policy: AccessPolicy) -> Result<(), AccessError> {
        self.store.set_policy(policy)
    }

    pub fn list_devices(&self) -> Vec<TrustedDevice> {
        self.store.list_devices()
    }

    pub fn pending_approvals(&self) -> Vec<PendingApproval> {
        self.store.pending_approvals()
    }

    pub fn revoked_devices(&self) -> Vec<RevokedDevice> {
        self.store.revoked_devices()
    }

    /// Advances with every revocation; a secret shared with Trusted devices is stale when it differs.
    pub fn revocation_epoch(&self) -> Result<i64, AccessError> {
        self.store.revocation_epoch()
    }

    /// Reads the same epoch for Runtime snapshot publication without blocking its executor.
    pub async fn revocation_epoch_async(&self) -> Result<i64, AccessError> {
        self.store.revocation_epoch_async().await
    }

    pub async fn trusted_device_count(&self) -> u32 {
        let store = self.store.clone();
        sigo_store::store::run_sqlite_async(move || store.trusted_device_count())
            .await
            .unwrap_or_default()
    }

    pub fn check_device_trust(&self, device_id: &DeviceId) -> DeviceTrust {
        self.store.check_device_trust(device_id)
    }

    pub fn is_trusted(&self, device_id: &DeviceId) -> bool {
        self.store.is_trusted(device_id)
    }

    /// Complete owner-visible snapshot for offline CLI listing.
    pub fn owner_devices(&self) -> Result<OwnerDevicesSnapshot, AccessError> {
        self.store.require_readable()?;
        Ok(OwnerDevicesSnapshot {
            policy: self.policy(),
            devices: self.list_devices(),
            approvals: self.pending_approvals(),
            revoked: self.revoked_devices(),
        })
    }

    /// Approves a pending device, optionally bounded to the approval the owner saw.
    pub fn approve_device(
        &self,
        device_id: &DeviceId,
        expected: Option<(&str, UnixMs)>,
    ) -> Result<bool, AccessError> {
        let Some(pending) = self.store.pending_approval_link(device_id) else {
            return Ok(false);
        };
        // The running daemon verifies that QR enrollment still targets the linked Account.
        if pending.from_ticket {
            return Ok(false);
        }
        if expected
            .is_some_and(|(code, expiry)| code != pending.code || expiry != pending.expires_at)
        {
            return Ok(false);
        }
        self.store.approve(device_id, Some(&pending.receipt_digest))
    }

    pub fn deny_device(&self, device_id: &DeviceId) -> Result<bool, AccessError> {
        self.store.deny(device_id)
    }

    pub fn confirm_device(&self, device_id: &DeviceId) -> Result<bool, AccessError> {
        self.store.confirm_device(device_id)
    }

    pub fn revoke_known_device(&self, device_id: &DeviceId) -> Result<bool, AccessError> {
        self.store.revoke_known_device(device_id)
    }

    pub fn restore_device(&self, device_id: &DeviceId) -> Result<bool, AccessError> {
        self.store.restore_device(device_id)
    }
}
