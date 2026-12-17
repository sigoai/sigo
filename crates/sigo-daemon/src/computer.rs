//! Environment mutation (`MutateEnvironment`), Relay link refresh (`RefreshLink`), and read-only
//! offline `access.sqlite` snapshot helpers.

use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, params};
use sigo_protocol::access::v1::{
    ListOwnerDevicesResponse, PendingApproval, RevokedDevice, TrustedDevice,
};
use sigo_protocol::environment::v1::{
    EnvironmentMutationAction, EnvironmentMutationOutcome, MutateEnvironmentRequest,
    MutateEnvironmentResponse, RefreshLinkResponse,
};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_store::open_query_only_existing;
use sigo_types::error::codes;
use sigo_types::time::{Clock, SystemClock};

use crate::environment_store::{EnvironmentStoreError, acquire_account_link_lock};
use crate::relay_link::{RelayState, read_environment_snapshot};

const ENVIRONMENT_DB_FILE: &str = "environment.sqlite";
const ACCESS_DB_FILE: &str = "access.sqlite";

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
    let db_path = state_dir.join(ENVIRONMENT_DB_FILE);
    if !db_path.exists() {
        return Ok(false);
    }
    let conn = Connection::open(&db_path)?;
    let _ = conn.busy_timeout(Duration::from_secs(5));
    let updated = conn.execute(
        "UPDATE account_link SET unlinked_at = ?1
         WHERE singleton = 1 AND service = ?2 AND account_id = ?3 AND linked_at = ?4 AND unlinked_at IS NULL",
        params![unlinked_at_ms, service, account_id, linked_at],
    )?;
    Ok(updated > 0)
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
    let lock_dir = state_dir.to_path_buf();
    let Ok(Ok(_lock)) =
        tokio::task::spawn_blocking(move || acquire_account_link_lock(&lock_dir)).await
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
    let db_path = state_dir.join(ACCESS_DB_FILE);
    if !db_path.exists() {
        return ListOwnerDevicesResponse {
            policy: "trust".to_owned(),
            approvals: Vec::new(),
            devices: Vec::new(),
            revoked: Vec::new(),
        };
    }
    let Ok(conn) = open_query_only_existing(&db_path, -1024, Duration::from_millis(500)) else {
        return ListOwnerDevicesResponse {
            policy: "trust".to_owned(),
            approvals: Vec::new(),
            devices: Vec::new(),
            revoked: Vec::new(),
        };
    };

    let policy: String = conn
        .query_row(
            "SELECT policy FROM access_policy WHERE singleton = 1",
            [],
            |r| r.get(0),
        )
        .unwrap_or_else(|_| "trust".to_owned());

    let mut devices = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, name, kind, added_via, added_at, last_active_at, confirmed FROM devices ORDER BY added_at DESC",
    ) && let Ok(rows) = stmt.query_map([], |row| {
        let name: Option<String> = row.get(1)?;
        let kind: Option<String> = row.get(2)?;
        let added_at: Option<i64> = row.get(4)?;
        let last_active_at: Option<i64> = row.get(5)?;
        let confirmed: i64 = row.get(6)?;
        Ok(TrustedDevice {
            id: row.get(0)?,
            has_name: name.is_some(),
            name: name.unwrap_or_default(),
            has_kind: kind.is_some(),
            kind: kind.unwrap_or_default(),
            added_via: row
                .get::<_, Option<String>>(3)?
                .unwrap_or_else(|| "grant".to_owned()),
            added_at_ms: added_at.unwrap_or(0),
            has_added_at: added_at.is_some(),
            last_active_at_ms: last_active_at.unwrap_or(0),
            has_last_active_at: last_active_at.is_some(),
            online: false,
            confirmed: confirmed != 0,
        })
    }) {
        for item in rows.flatten() {
            devices.push(item);
        }
    }

    let now = SystemClock.now().0;
    let mut approvals = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT device_id, name, kind, code, expires_at FROM pending_approvals WHERE expires_at > ?1 ORDER BY expires_at ASC",
    ) && let Ok(rows) = stmt.query_map(params![now], |row| {
        let name: Option<String> = row.get(1)?;
        let kind: Option<String> = row.get(2)?;
        Ok(PendingApproval {
            device_id: row.get(0)?,
            has_name: name.is_some(),
            name: name.unwrap_or_default(),
            has_kind: kind.is_some(),
            kind: kind.unwrap_or_default(),
            code: row.get(3)?,
            expires_at_ms: row.get(4)?,
        })
    }) {
        for item in rows.flatten() {
            approvals.push(item);
        }
    }

    let mut revoked = Vec::new();
    if let Ok(mut stmt) =
        conn.prepare("SELECT id, revoked_at FROM revoked_devices ORDER BY revoked_at DESC")
        && let Ok(rows) = stmt.query_map([], |row| {
            Ok(RevokedDevice {
                id: row.get(0)?,
                revoked_at_ms: row.get(1)?,
            })
        })
    {
        for item in rows.flatten() {
            revoked.push(item);
        }
    }

    ListOwnerDevicesResponse {
        policy,
        approvals,
        devices,
        revoked,
    }
}
