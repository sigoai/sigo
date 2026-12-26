//! Background outbox delivery loop sending persisted Workspace mutations over HTTP
//! (`POST /v1/workspaces/:id/sync/rpc/mutate`) without opening live WebSocket subscriptions.

use std::sync::Arc;
use std::time::Duration;

use sigo_service_client::workspaces::WorkspaceMutateInput;
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::{Notify, watch};

use crate::error::SyncContractMismatch;
use crate::mutations::MutationOutcome;
use crate::store::WorkspaceReplicaStore;
use crate::sync::ReplicaCredential;
use crate::types::{MOVE_TASK_MUTATION, WORKSPACE_MUTATION_RETENTION_MS};

const MUTATE_REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const INITIAL_RETRY_MS: u64 = 250;
const MAX_RETRY_MS: u64 = 8_000;
const RETENTION_MARGIN_MS: i64 = 60_000;

fn classify_rejection(err: &ServiceError, mutation_type: &str) -> Option<MutationOutcome> {
    match err {
        ServiceError::Unauthorized => Some(MutationOutcome::Rejected {
            code: "sign_in_required".to_owned(),
            message: None,
        }),
        ServiceError::NotFound | ServiceError::Forbidden { .. } => {
            Some(MutationOutcome::Rejected {
                code: "usage".to_owned(),
                message: None,
            })
        }
        ServiceError::Status {
            status,
            code,
            message,
        } => {
            let code_str = code.as_deref().unwrap_or("");
            let is_permanent = matches!(
                code_str,
                "BAD_REQUEST"
                    | "NOT_FOUND"
                    | "FORBIDDEN"
                    | "GUEST_READ_ONLY"
                    | "INVALID_MUTATION"
                    | "CONFLICT"
            ) || matches!(*status, 400 | 403 | 404 | 409);
            if !is_permanent {
                return None;
            }
            let detail = if code_str == "GUEST_READ_ONLY" {
                Some("Guests can only view this Workspace.".to_owned())
            } else if mutation_type.starts_with("projects.") || mutation_type == MOVE_TASK_MUTATION
            {
                message
                    .as_deref()
                    .map(|m| m.chars().take(512).collect::<String>())
            } else {
                None
            };
            Some(MutationOutcome::Rejected {
                code: "usage".to_owned(),
                message: detail,
            })
        }
        _ => None,
    }
}

/// Drains all pending outbox mutations for one scope and exits cleanly once empty. `Err` means the
/// Service refused this build's contract version: the queued mutations stay in the outbox.
pub(crate) async fn run_workspace_outbox<F>(
    store: WorkspaceReplicaStore,
    credential: ReplicaCredential,
    mut cancel: watch::Receiver<bool>,
    wake: Arc<Notify>,
    can_send: F,
) -> Result<(), SyncContractMismatch>
where
    F: AsyncFn() -> bool + Send + Sync,
{
    let Ok(origin) = ServiceOrigin::parse(&credential.scope.service) else {
        return Ok(());
    };
    let Ok(client) = ServiceClient::with_timeout(origin, MUTATE_REQUEST_TIMEOUT) else {
        return Ok(());
    };

    let mut retry_ms = INITIAL_RETRY_MS;
    while !*cancel.borrow() && can_send().await {
        let Ok(Some(entry)) = store.next_mutation(&credential.scope).await else {
            return Ok(());
        };

        if let Some(first_attempt_at) = entry.first_attempt_at
            && SystemClock.now().0 - first_attempt_at
                >= WORKSPACE_MUTATION_RETENTION_MS - RETENTION_MARGIN_MS
        {
            let _ = store
                .finish_mutation(
                    &credential.scope,
                    &entry,
                    MutationOutcome::Rejected {
                        code: "unconfirmed".to_owned(),
                        message: None,
                    },
                )
                .await;
            continue;
        }

        match store.begin_attempt(&credential.scope, &entry).await {
            Ok(true) => {}
            _ => continue,
        }

        let input = WorkspaceMutateInput {
            mutation_id: entry.mutation.mutation_id.to_string(),
            mutation_type: entry.mutation.mutation_type.clone(),
            payload: entry.mutation.payload.clone(),
        };

        let response = tokio::select! {
            res = client.mutate_workspace(credential.bearer.expose_secret(), entry.workspace_id.as_str(), &input) => res,
            _ = cancel.wait_for(|&v| v) => return Ok(()),
        };

        match response {
            Ok(ack) => {
                if ack.mutation_id != entry.mutation.mutation_id.as_str() {
                    // Treat malformed acknowledgement as transient retryable failure.
                    tokio::select! {
                        () = tokio::time::sleep(Duration::from_millis(retry_ms)) => {}
                        () = wake.notified() => {}
                        _ = cancel.wait_for(|&v| v) => return Ok(()),
                    }
                    retry_ms = (retry_ms * 2).min(MAX_RETRY_MS);
                    continue;
                }
                if !*cancel.borrow() {
                    let _ = store
                        .finish_mutation(
                            &credential.scope,
                            &entry,
                            MutationOutcome::Confirmed {
                                seq: ack.seq,
                                result: ack.result,
                            },
                        )
                        .await;
                }
                retry_ms = INITIAL_RETRY_MS;
            }
            Err(err) => {
                if *cancel.borrow() {
                    return Ok(());
                }
                if let ServiceError::SyncContractMismatch { required_version } = err {
                    return Err(SyncContractMismatch { required_version });
                }
                if let Some(rejected) = classify_rejection(&err, &entry.mutation.mutation_type) {
                    let _ = store
                        .finish_mutation(&credential.scope, &entry, rejected)
                        .await;
                    retry_ms = INITIAL_RETRY_MS;
                    continue;
                }
                tokio::select! {
                    () = tokio::time::sleep(Duration::from_millis(retry_ms)) => {}
                    () = wake.notified() => {}
                    _ = cancel.wait_for(|&v| v) => return Ok(()),
                }
                retry_ms = (retry_ms * 2).min(MAX_RETRY_MS);
            }
        }
    }
    Ok(())
}
