//! Generated `sigo.access.v1` service implementations for the Host daemon.

mod device;
mod owner;

pub use device::DeviceAccess;
pub use owner::OwnerAccess;

use std::collections::HashSet;

use sigo_protocol::access::v1::{
    DeviceLabel, PendingApproval as ProtoPendingApproval, RevokedDevice as ProtoRevokedDevice,
    TrustedDevice as ProtoTrustedDevice,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::{DomainError, codes};
use sigo_types::id::DeviceId;

use crate::grant::{ValidatedDeviceLabel, is_valid_token, validate_device_label};
use crate::manager::AccessManager;
use crate::model::{AccessError, AccessPolicy, PendingApproval, RevokedDevice, TrustedDevice};

fn invalid_request(message: impl Into<String>) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, message)
}

fn internal(error: AccessError) -> Trailer {
    DomainError::from(error).into()
}

/// [`internal`] for a caller that may be untrusted. A store error can name files on this computer,
/// so its text and details go to the log only.
fn internal_for_untrusted(error: AccessError) -> Trailer {
    tracing::warn!(error = %error, "Access call of an untrusted device failed");
    let mut trailer = internal(error);
    "The computer could not handle this request. Try again.".clone_into(&mut trailer.message);
    trailer.details.clear();
    trailer
}

fn device_revoked(message: &str) -> Trailer {
    Trailer::error(StatusCode::PermissionDenied, codes::DEVICE_REVOKED, message)
}

fn invalid_ticket(message: &str) -> Trailer {
    Trailer::error(StatusCode::PermissionDenied, codes::INVALID_TICKET, message)
}

fn not_found(domain_code: &str, message: &str) -> Trailer {
    Trailer::error(StatusCode::NotFound, domain_code, message)
}

fn require_device_id(device_id: &str) -> Result<DeviceId, Trailer> {
    DeviceId::try_from(device_id.to_owned()).map_err(|_| invalid_request("Invalid device ID."))
}

fn require_policy(policy: &str) -> Result<AccessPolicy, Trailer> {
    AccessPolicy::parse(policy)
        .ok_or_else(|| invalid_request("Policy must be 'trust' or 'approve'."))
}

fn require_ticket(code: &str) -> Result<(), Trailer> {
    if is_valid_token(code) {
        Ok(())
    } else {
        Err(invalid_request("Invalid AddDevice ticket."))
    }
}

fn parse_optional_label(
    label: Option<DeviceLabel>,
) -> Result<Option<ValidatedDeviceLabel>, Trailer> {
    let Some(label) = label else {
        return Ok(None);
    };
    if label.name.is_empty() && label.kind.is_empty() {
        return Ok(None);
    }
    validate_device_label(&label.name, &label.kind)
        .map(Some)
        .ok_or_else(|| invalid_request("Invalid device label."))
}

fn device_target_label(access: &AccessManager, device_id: &DeviceId) -> String {
    let store = access.store();
    let name = store
        .list_devices()
        .into_iter()
        .find(|d| &d.id == device_id)
        .and_then(|d| d.name)
        .or_else(|| {
            store
                .pending_approvals()
                .into_iter()
                .find(|p| &p.device_id == device_id)
                .and_then(|p| p.name)
        });
    match name.filter(|n| !n.is_empty()) {
        Some(n) => {
            let id = device_id.as_str();
            format!("{n} ({})", &id[..id.len().min(8)])
        }
        None => device_id.to_string(),
    }
}

fn map_device(device: TrustedDevice, online: &HashSet<DeviceId>) -> ProtoTrustedDevice {
    let is_online = online.contains(&device.id);
    ProtoTrustedDevice {
        id: device.id.into_inner(),
        has_name: device.name.is_some(),
        name: device.name.unwrap_or_default(),
        has_kind: device.kind.is_some(),
        kind: device.kind.unwrap_or_default(),
        added_via: device.added_via,
        has_added_at: device.added_at.is_some(),
        added_at_ms: device.added_at.map_or(0, |t| t.0),
        has_last_active_at: device.last_active_at.is_some(),
        last_active_at_ms: device.last_active_at.map_or(0, |t| t.0),
        online: is_online,
        confirmed: device.confirmed,
    }
}

fn map_pending(approval: PendingApproval) -> ProtoPendingApproval {
    ProtoPendingApproval {
        device_id: approval.device_id.into_inner(),
        has_name: approval.name.is_some(),
        name: approval.name.unwrap_or_default(),
        has_kind: approval.kind.is_some(),
        kind: approval.kind.unwrap_or_default(),
        code: approval.code,
        expires_at_ms: approval.expires_at.0,
    }
}

fn map_revoked(revoked: RevokedDevice) -> ProtoRevokedDevice {
    ProtoRevokedDevice {
        id: revoked.id.into_inner(),
        revoked_at_ms: revoked.revoked_at.0,
    }
}

fn trusted_devices(access: &AccessManager) -> Vec<ProtoTrustedDevice> {
    let online = access.online_device_ids();
    access
        .list_trusted_devices()
        .into_iter()
        .map(|device| map_device(device, &online))
        .collect()
}

fn pending_approvals(access: &AccessManager) -> Vec<ProtoPendingApproval> {
    access
        .store()
        .pending_approvals()
        .into_iter()
        .map(map_pending)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_untrusted_caller_gets_the_error_code_without_local_paths() {
        let corrupt = || {
            AccessError::Store(sigo_store::StoreError::Corrupt {
                path: "/Users/ada/.sigo/access.sqlite".into(),
                detail: "malformed".to_owned(),
            })
        };
        assert!(internal(corrupt()).message.contains("/Users/ada"));

        let public = internal_for_untrusted(corrupt());
        assert_eq!(public.domain_code, codes::STORE_CORRUPT);
        assert!(!public.message.contains("/Users/ada"));
        assert!(public.details.is_empty());

        let drift = AccessError::Store(
            Box::new(sigo_store::MigrationDrift {
                namespace: "access".to_owned(),
                path: "/Users/ada/.sigo/access.sqlite".into(),
                version: 1,
                mismatch: sigo_store::LedgerMismatch::NotApplied {
                    expected: "initial".to_owned(),
                },
            })
            .into(),
        );
        let public = internal_for_untrusted(drift);
        assert_eq!(public.domain_code, codes::STORE_MIGRATION_DRIFT);
        assert!(!public.message.contains("/Users/ada"));
        assert!(public.details.is_empty());
    }
}
