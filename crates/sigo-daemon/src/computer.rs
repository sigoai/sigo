//! `ComputerService` daemon RPC handlers: `MutateComputer` (rename/unlink),
//! `RefreshLink` (wakes Relay supervisor), and `ListLocalDevices` (read-only `access.sqlite` snapshot).

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use rusqlite::{Connection, params};
use sigo_protocol::DOMAIN_CODE_REMOTE_WRITE_DISABLED;
use sigo_protocol::environment::v1::{
    ComputerMutationAction, ComputerMutationOutcome, ComputerService, ListLocalDevicesRequest,
    ListLocalDevicesResponse, LocalPendingApproval, LocalRevokedDevice, LocalTrustedDevice,
    MutateComputerRequest, MutateComputerResponse, RefreshLinkRequest, RefreshLinkResponse,
};
use sigo_rpc::Trailer;
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_store::open_query_only_existing;
use sigo_types::time::{Clock, SystemClock};

use crate::environment_store::{EnvironmentStoreError, acquire_account_link_lock};
use crate::operation_approvals::{ApprovalExecutionOutcome, OperationApprovalFacts};
use crate::relay_link::{RelayState, read_environment_snapshot};
use crate::rpc_auth::{DaemonAuthorizer, LocalOwnerCtx};
use crate::rpc_server::DaemonRpcState;

const ENVIRONMENT_DB_FILE: &str = "environment.sqlite";
const ACCESS_DB_FILE: &str = "access.sqlite";

fn error_response(code: &str) -> MutateComputerResponse {
    MutateComputerResponse {
        outcome: ComputerMutationOutcome::Error as i32,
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
    let updated = conn
        .execute(
            "UPDATE account_link SET unlinked_at = ?1
             WHERE singleton = 1 AND service = ?2 AND account_id = ?3 AND linked_at = ?4 AND unlinked_at IS NULL",
            params![unlinked_at_ms, service, account_id, linked_at],
        )?;
    Ok(updated > 0)
}

/// Executes `ComputerService/MutateComputer` (matching TS `cli-computer-mutation.ts` +
/// `daemon-native-operations.ts` remote-write gating).
pub async fn handle_mutate_computer(
    state_dir: &Path,
    allow_remote_writes: bool,
    relay_state: &RelayState,
    req: MutateComputerRequest,
) -> MutateComputerResponse {
    let action = match ComputerMutationAction::try_from(req.action) {
        Ok(ComputerMutationAction::Rename) => ComputerMutationAction::Rename,
        Ok(ComputerMutationAction::Unlink) => ComputerMutationAction::Unlink,
        _ => return error_response("failed"),
    };

    let Some(link) = read_environment_snapshot(state_dir).ok().flatten() else {
        return error_response("account_mismatch");
    };
    if link.unlinked_at.is_some() || link.service_origin != req.service_origin {
        return error_response("account_mismatch");
    }

    let is_local = req.computer_id == link.environment_id;
    if !is_local && !allow_remote_writes {
        return error_response("remote_write_disabled");
    }

    let Ok(origin) = ServiceOrigin::parse(&req.service_origin) else {
        return error_response("failed");
    };
    let Ok(client) = ServiceClient::with_timeout(origin, Duration::from_secs(12)) else {
        return error_response("failed");
    };

    // Verify caller's bearer token belongs to the same Account linked to this Computer.
    match client.get_session(&req.bearer).await {
        Ok(Some(session)) => {
            if session.user.id != link.account_id {
                return error_response("account_mismatch");
            }
        }
        Ok(None) | Err(ServiceError::Unauthorized) => return error_response("sign_in_required"),
        Err(_) => return error_response("failed"),
    }

    // Acquire account-link.lock on a blocking worker thread so we never stall Tokio workers.
    let lock_dir = state_dir.to_path_buf();
    let Ok(Ok(_lock)) =
        tokio::task::spawn_blocking(move || acquire_account_link_lock(&lock_dir)).await
    else {
        return error_response("failed");
    };

    // Re-check local account link under lock (CAS fence).
    let Some(current) = read_environment_snapshot(state_dir).ok().flatten() else {
        return error_response("link_changed");
    };
    if current.unlinked_at.is_some()
        || current.service_origin != link.service_origin
        || current.account_id != link.account_id
        || current.linked_at != link.linked_at
    {
        return error_response("link_changed");
    }

    match action {
        ComputerMutationAction::Rename => {
            match client
                .rename_environment(&req.bearer, &req.computer_id, &req.generation, &req.name)
                .await
            {
                Ok(()) => MutateComputerResponse {
                    outcome: ComputerMutationOutcome::Renamed as i32,
                    error_code: String::new(),
                },
                Err(ServiceError::Unauthorized) => error_response("sign_in_required"),
                Err(ServiceError::PreconditionFailed) => error_response("link_changed"),
                Err(ServiceError::Status {
                    code: Some(code), ..
                }) if code == "link_changed" => error_response("link_changed"),
                Err(_) => error_response("unconfirmed"),
            }
        }
        ComputerMutationAction::Unlink => {
            match client
                .unlink_environment(&req.bearer, &req.computer_id, &req.generation)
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
                    MutateComputerResponse {
                        outcome: ComputerMutationOutcome::Unlinked as i32,
                        error_code: String::new(),
                    }
                }
                Err(ServiceError::Unauthorized) => error_response("sign_in_required"),
                Err(ServiceError::PreconditionFailed) => error_response("link_changed"),
                Err(ServiceError::Status {
                    code: Some(code), ..
                }) if code == "link_changed" || code == "unlink_pending" => error_response(&code),
                Err(_) => error_response("unconfirmed"),
            }
        }
        ComputerMutationAction::Unspecified => error_response("failed"),
    }
}

/// Executes `ComputerService/RefreshLink`: wakes the Relay supervisor to re-read `environment.sqlite`.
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
/// `access.sqlite` without creating or mutating any database files.
pub fn read_local_devices_snapshot(state_dir: &Path) -> ListLocalDevicesResponse {
    let db_path = state_dir.join(ACCESS_DB_FILE);
    if !db_path.exists() {
        return ListLocalDevicesResponse {
            policy: "trust".to_owned(),
            devices: Vec::new(),
            approvals: Vec::new(),
            revoked: Vec::new(),
        };
    }
    let Ok(conn) = open_query_only_existing(&db_path, -1024, Duration::from_millis(500)) else {
        return ListLocalDevicesResponse {
            policy: "trust".to_owned(),
            devices: Vec::new(),
            approvals: Vec::new(),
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
        let added_at: Option<i64> = row.get(4)?;
        let last_active_at: Option<i64> = row.get(5)?;
        let confirmed: i64 = row.get(6)?;
        Ok(LocalTrustedDevice {
            id: row.get(0)?,
            name: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
            kind: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
            added_via: row
                .get::<_, Option<String>>(3)?
                .unwrap_or_else(|| "grant".to_owned()),
            added_at_ms: added_at.unwrap_or(0),
            has_added_at: added_at.is_some(),
            last_active_at_ms: last_active_at.unwrap_or(0),
            has_last_active_at: last_active_at.is_some(),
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
        Ok(LocalPendingApproval {
            device_id: row.get(0)?,
            name: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
            kind: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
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
            Ok(LocalRevokedDevice {
                id: row.get(0)?,
                revoked_at_ms: row.get(1)?,
            })
        })
    {
        for item in rows.flatten() {
            revoked.push(item);
        }
    }

    ListLocalDevicesResponse {
        policy,
        devices,
        approvals,
        revoked,
    }
}

/// Generated `sigo.environment.v1.ComputerService` implementation mounted on `DaemonRouter`.
pub struct Computer {
    state: Arc<DaemonRpcState>,
}

impl Computer {
    pub fn new(state: Arc<DaemonRpcState>) -> Self {
        Self { state }
    }
}

impl ComputerService<DaemonAuthorizer> for Computer {
    async fn mutate_computer(
        &self,
        caller: LocalOwnerCtx,
        request: MutateComputerRequest,
    ) -> Result<MutateComputerResponse, Trailer> {
        let state = &self.state;
        let action = ComputerMutationAction::try_from(request.action)
            .unwrap_or(ComputerMutationAction::Unspecified);
        let is_local = request.computer_id == state.environment_id();
        if is_local && action == ComputerMutationAction::Rename {
            return Ok(handle_mutate_computer(
                &state.state_dir,
                state.allow_remote_writes,
                &state.relay_state,
                request,
            )
            .await);
        }
        if !is_local && !state.allow_remote_writes {
            return Ok(MutateComputerResponse {
                outcome: ComputerMutationOutcome::Error as i32,
                error_code: DOMAIN_CODE_REMOTE_WRITE_DISABLED.to_owned(),
            });
        }
        if matches!(
            action,
            ComputerMutationAction::Rename | ComputerMutationAction::Unlink
        ) {
            let action_label = if action == ComputerMutationAction::Rename {
                format!("Rename Computer to {}", request.name)
            } else {
                "Unlink Computer".to_owned()
            };
            let facts = OperationApprovalFacts {
                action: action_label,
                target: request.computer_id.clone(),
            };
            let immediate_state = Arc::clone(state);
            let immediate_req = request.clone();
            let deferred_state = Arc::clone(state);
            let deferred_req = request;
            return state
                .operation_approvals
                .admit(
                    caller.peer(),
                    facts,
                    move || async move {
                        handle_mutate_computer(
                            &immediate_state.state_dir,
                            immediate_state.allow_remote_writes,
                            &immediate_state.relay_state,
                            immediate_req,
                        )
                        .await
                    },
                    move || async move {
                        let res = handle_mutate_computer(
                            &deferred_state.state_dir,
                            deferred_state.allow_remote_writes,
                            &deferred_state.relay_state,
                            deferred_req,
                        )
                        .await;
                        let outcome = ComputerMutationOutcome::try_from(res.outcome)
                            .unwrap_or(ComputerMutationOutcome::Unspecified);
                        if matches!(
                            outcome,
                            ComputerMutationOutcome::Renamed | ComputerMutationOutcome::Unlinked
                        ) {
                            ApprovalExecutionOutcome::Succeeded
                        } else if res.error_code == "unconfirmed" {
                            ApprovalExecutionOutcome::OutcomeUnknown
                        } else {
                            ApprovalExecutionOutcome::Unavailable
                        }
                    },
                )
                .await
                .map_err(|err| err.into_trailer());
        }
        Ok(handle_mutate_computer(
            &state.state_dir,
            state.allow_remote_writes,
            &state.relay_state,
            request,
        )
        .await)
    }

    async fn refresh_link(
        &self,
        _caller: LocalOwnerCtx,
        _request: RefreshLinkRequest,
    ) -> Result<RefreshLinkResponse, Trailer> {
        Ok(handle_refresh_link(
            &self.state.state_dir,
            &self.state.relay_state,
        ))
    }

    async fn list_local_devices(
        &self,
        _caller: LocalOwnerCtx,
        _request: ListLocalDevicesRequest,
    ) -> Result<ListLocalDevicesResponse, Trailer> {
        Ok(read_local_devices_snapshot(&self.state.state_dir))
    }
}
