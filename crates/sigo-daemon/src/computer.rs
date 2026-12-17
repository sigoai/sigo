//! Environment mutation (`MutateEnvironment`), Relay link refresh (`RefreshLink`), and read-only
//! offline `access.sqlite` snapshot helpers.

use std::path::Path;
use std::time::Duration;

use sigo_protocol::access::v1::{
    ListOwnerDevicesResponse, PendingApproval, RevokedDevice, TrustedDevice,
};
use sigo_protocol::environment::v1::{
    EnvironmentMutationAction, EnvironmentMutationOutcome, MutateEnvironmentRequest,
    MutateEnvironmentResponse, RefreshLinkResponse,
};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::error::codes;
use sigo_types::time::{Clock, SystemClock};

use crate::relay_link::{RelayState, read_environment_snapshot};
use sigo_host_core::{EnvironmentStore, EnvironmentStoreError};

const ACCOUNT_LINK_LOCK_TIMEOUT: Duration = Duration::from_secs(12);

fn error_response(code: &str) -> MutateEnvironmentResponse {
    MutateEnvironmentResponse {
        outcome: EnvironmentMutationOutcome::Error as i32,
        error_code: code.to_owned(),
    }
}

/// Marks the active local `account_link` row as unlinked using CAS semantics on
/// `(service, account_id, linked_at)`.
pub fn mark_account_link_unlinked_cas(
    state_dir: &Path,
    service: &str,
    account_id: &str,
    linked_at: i64,
    unlinked_at_ms: i64,
) -> Result<bool, EnvironmentStoreError> {
    EnvironmentStore::new(state_dir).mark_account_link_unlinked_cas(
        service,
        account_id,
        linked_at,
        unlinked_at_ms,
    )
}

/// Executes `EnvironmentService/MutateEnvironment` (rename/unlink with remote-write gating).
pub async fn handle_mutate_environment(
    state_dir: &Path,
    allow_remote_writes: bool,
    relay_state: &RelayState,
    req: MutateEnvironmentRequest,
) -> MutateEnvironmentResponse {
    let action = match EnvironmentMutationAction::try_from(req.action) {
        Ok(EnvironmentMutationAction::Rename) => EnvironmentMutationAction::Rename,
        Ok(EnvironmentMutationAction::Unlink) => EnvironmentMutationAction::Unlink,
        _ => return error_response(codes::FAILED),
    };

    let Some(link) = read_environment_snapshot(state_dir).ok().flatten() else {
        return error_response(codes::ACCOUNT_MISMATCH);
    };
    if link.unlinked_at.is_some() || link.service_origin != req.service_origin {
        return error_response(codes::ACCOUNT_MISMATCH);
    }

    let is_local = req.environment_id == link.environment_id;
    if !is_local && !allow_remote_writes {
        return error_response(codes::REMOTE_WRITE_DISABLED);
    }

    let Ok(origin) = ServiceOrigin::parse(&req.service_origin) else {
        return error_response(codes::FAILED);
    };
    let Ok(client) = ServiceClient::with_timeout(origin, Duration::from_secs(12)) else {
        return error_response(codes::FAILED);
    };

    // Verify caller's bearer token belongs to the same Account linked to this Computer.
    match client.get_session(&req.bearer).await {
        Ok(Some(session)) => {
            if session.user.id != link.account_id {
                return error_response(codes::ACCOUNT_MISMATCH);
            }
        }
        Ok(None) | Err(ServiceError::Unauthorized) => {
            return error_response(codes::SIGN_IN_REQUIRED);
        }
        Err(_) => return error_response(codes::FAILED),
    }

    // Acquire account-link.lock on a blocking worker thread so we never stall Tokio workers.
    let lock_store = EnvironmentStore::new(state_dir);
    let Ok(Ok(_lock)) = tokio::task::spawn_blocking(move || {
        lock_store.acquire_account_link_lock(ACCOUNT_LINK_LOCK_TIMEOUT)
    })
    .await
    else {
        return error_response(codes::FAILED);
    };

    // Re-check local account link under lock (CAS fence).
    let Some(current) = read_environment_snapshot(state_dir).ok().flatten() else {
        return error_response(codes::LINK_CHANGED);
    };
    if current.unlinked_at.is_some()
        || current.service_origin != link.service_origin
        || current.account_id != link.account_id
        || current.linked_at != link.linked_at
    {
        return error_response(codes::LINK_CHANGED);
    }

    match action {
        EnvironmentMutationAction::Rename => {
            match client
                .rename_environment(&req.bearer, &req.environment_id, &req.generation, &req.name)
                .await
            {
                Ok(()) => MutateEnvironmentResponse {
                    outcome: EnvironmentMutationOutcome::Renamed as i32,
                    error_code: String::new(),
                },
                Err(ServiceError::Unauthorized) => error_response(codes::SIGN_IN_REQUIRED),
                Err(ServiceError::PreconditionFailed) => error_response(codes::LINK_CHANGED),
                Err(ServiceError::Status {
                    code: Some(code), ..
                }) if code == codes::LINK_CHANGED => error_response(codes::LINK_CHANGED),
                Err(_) => error_response(codes::UNCONFIRMED),
            }
        }
        EnvironmentMutationAction::Unlink => {
            match client
                .unlink_environment(&req.bearer, &req.environment_id, &req.generation)
                .await
            {
                Ok(()) => {
                    if is_local {
                        let _ = mark_account_link_unlinked_cas(
                            state_dir,
                            &current.service_origin,
                            &current.account_id,
                            current.linked_at,
                            SystemClock.now().0,
                        );
                        relay_state.notify_link_changed();
                    }
                    MutateEnvironmentResponse {
                        outcome: EnvironmentMutationOutcome::Unlinked as i32,
                        error_code: String::new(),
                    }
                }
                Err(ServiceError::Unauthorized) => error_response(codes::SIGN_IN_REQUIRED),
                Err(ServiceError::PreconditionFailed) => error_response(codes::LINK_CHANGED),
                Err(ServiceError::Status {
                    code: Some(code), ..
                }) if code == codes::LINK_CHANGED || code == codes::UNLINK_PENDING => {
                    error_response(&code)
                }
                Err(_) => error_response(codes::UNCONFIRMED),
            }
        }
        EnvironmentMutationAction::Unspecified => error_response(codes::FAILED),
    }
}

/// Executes `EnvironmentService/RefreshLink`: wakes the Relay supervisor to re-read `environment.sqlite`.
pub fn handle_refresh_link(state_dir: &Path, relay_state: &RelayState) -> RefreshLinkResponse {
    relay_state.notify_link_changed();
    match read_environment_snapshot(state_dir).ok().flatten() {
        None => RefreshLinkResponse {
            link_state: "not_linked".to_owned(),
            environment_id: String::new(),
            service_origin: String::new(),
        },
        Some(snap) if snap.unlinked_at.is_some() => RefreshLinkResponse {
            link_state: "unlinked".to_owned(),
            environment_id: snap.environment_id,
            service_origin: snap.service_origin,
        },
        Some(snap) => RefreshLinkResponse {
            link_state: "linked".to_owned(),
            environment_id: snap.environment_id,
            service_origin: snap.service_origin,
        },
    }
}

/// Reads a snapshot of local trusted devices, pending approvals, and revoked devices from
/// `access.sqlite` without creating or mutating any database files (used as offline CLI fallback).
pub fn read_owner_devices_snapshot(state_dir: &Path) -> ListOwnerDevicesResponse {
    let snapshot =
        sigo_access::OfflineAccess::new(sigo_access::Config::new(state_dir)).owner_devices();
    let mut devices: Vec<TrustedDevice> = snapshot
        .devices
        .into_iter()
        .map(|d| TrustedDevice {
            id: d.id.into_inner(),
            has_name: d.name.is_some(),
            name: d.name.unwrap_or_default(),
            has_kind: d.kind.is_some(),
            kind: d.kind.unwrap_or_default(),
            added_via: d.added_via,
            added_at_ms: d.added_at.map(|t| t.0).unwrap_or(0),
            has_added_at: d.added_at.is_some(),
            last_active_at_ms: d.last_active_at.map(|t| t.0).unwrap_or(0),
            has_last_active_at: d.last_active_at.is_some(),
            online: false,
            confirmed: d.confirmed,
        })
        .collect();
    devices.sort_by(|a, b| {
        let at = a.has_added_at.then_some(a.added_at_ms);
        let bt = b.has_added_at.then_some(b.added_at_ms);
        bt.cmp(&at)
    });
    let approvals = snapshot
        .approvals
        .into_iter()
        .map(|p| PendingApproval {
            device_id: p.device_id.into_inner(),
            has_name: p.name.is_some(),
            name: p.name.unwrap_or_default(),
            has_kind: p.kind.is_some(),
            kind: p.kind.unwrap_or_default(),
            code: p.code,
            expires_at_ms: p.expires_at.0,
        })
        .collect();
    let revoked = snapshot
        .revoked
        .into_iter()
        .map(|r| RevokedDevice {
            id: r.id.into_inner(),
            revoked_at_ms: r.revoked_at.0,
        })
        .collect();
    ListOwnerDevicesResponse {
        policy: snapshot.policy.as_str().to_owned(),
        approvals,
        devices,
        revoked,
    }
}
