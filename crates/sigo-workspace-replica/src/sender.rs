//! Background outbox delivery loop sending persisted Workspace mutations over HTTP
//! (`POST /v1/workspaces/:id/sync/rpc/mutate`) without opening live WebSocket subscriptions.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::Instant;

use sigo_service_client::{GUEST_REFUSAL_MESSAGE, WorkspaceMutateInput};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use crate::comments::POST_COMMENT_MUTATION;
use crate::error::SyncContractMismatch;
use crate::mutations::MutationOutcome;
use crate::store::WorkspaceReplicaStore;
use crate::sync::ReplicaCredential;
use crate::types::MOVE_TASK_MUTATION;

const MUTATE_REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const INITIAL_RETRY_MS: u64 = 250;
const MAX_RETRY_MS: u64 = 8_000;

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
                Some(GUEST_REFUSAL_MESSAGE.to_owned())
            } else if mutation_type.starts_with("projects.")
                || matches!(
                    mutation_type,
                    MOVE_TASK_MUTATION | POST_COMMENT_MUTATION | "tasks.startWork"
                )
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
    cancel: CancellationToken,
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

    let mut retries = HashMap::new();
    while !cancel.is_cancelled() && can_send().await {
        let Ok(entries) = store.pending_mutations(&credential.scope).await else {
            return Ok(());
        };
        let now = Instant::now();
        let Some(entry) = entries.iter().find(|entry| {
            retries
                .get(&entry.workspace_id)
                .is_none_or(|(until, _)| *until <= now)
        }) else {
            let Some(until) = entries
                .iter()
                .filter_map(|entry| retries.get(&entry.workspace_id))
                .map(|(until, _)| *until)
                .min()
            else {
                return Ok(());
            };
            tokio::select! {
                () = tokio::time::sleep_until(until) => {}
                () = wake.notified() => {}
                () = cancel.cancelled() => return Ok(()),
            }
            continue;
        };
        let retry_ms = retries
            .get(&entry.workspace_id)
            .map_or(INITIAL_RETRY_MS, |(_, delay)| *delay);
        retries.insert(
            entry.workspace_id.clone(),
            (
                now + Duration::from_millis(retry_ms),
                (retry_ms * 2).min(MAX_RETRY_MS),
            ),
        );

        let generation = tokio::select! {
            res = client.workspace_generation(credential.bearer.expose_secret(), &entry.workspace_id) => res,
            () = cancel.cancelled() => return Ok(()),
        };
        match generation {
            Ok(observed) if observed != entry.recovery_generation => {
                let _ = store
                    .observe_recovery(&credential.scope, &entry.workspace_id, observed)
                    .await;
                continue;
            }
            Ok(_) => {}
            Err(ServiceError::SyncContractMismatch { required_version }) => {
                return Err(SyncContractMismatch { required_version });
            }
            Err(ServiceError::NotFound | ServiceError::Forbidden { .. }) => {
                let _ = store
                    .remove_workspace(&credential.scope, &entry.workspace_id)
                    .await;
                continue;
            }
            Err(_) => continue,
        }
        match store.begin_attempt(&credential.scope, entry).await {
            Ok(true) => {}
            _ => continue,
        }

        let input = WorkspaceMutateInput {
            mutation_id: entry.mutation.mutation_id.clone(),
            mutation_type: entry.mutation.mutation_type.clone(),
            payload: entry.mutation.payload.clone(),
        };

        let response = tokio::select! {
            res = client.mutate_workspace_at(
                credential.bearer.expose_secret(),
                &entry.workspace_id,
                entry.recovery_generation,
                &input,
            ) => res,
            () = cancel.cancelled() => return Ok(()),
        };

        match response {
            Ok(ack) => {
                if ack.mutation_id != entry.mutation.mutation_id {
                    // Treat malformed acknowledgement as transient retryable failure.
                    continue;
                }
                if !cancel.is_cancelled() {
                    let _ = store
                        .finish_mutation(
                            &credential.scope,
                            entry,
                            MutationOutcome::Confirmed {
                                seq: ack.seq,
                                result: ack.result,
                            },
                        )
                        .await;
                }
                retries.remove(&entry.workspace_id);
            }
            Err(err) => {
                if cancel.is_cancelled() {
                    return Ok(());
                }
                if let ServiceError::SyncContractMismatch { required_version } = err {
                    return Err(SyncContractMismatch { required_version });
                }
                if let Some(rejected) = classify_rejection(&err, &entry.mutation.mutation_type) {
                    let _ = store
                        .finish_mutation(&credential.scope, entry, rejected)
                        .await;
                    retries.remove(&entry.workspace_id);
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refused_comment_says_why_the_service_refused_it() {
        let conflict = ServiceError::Status {
            status: 409,
            code: Some("CONFLICT".to_owned()),
            message: Some("PAY-1 was deleted by Bea".to_owned()),
        };
        let told = |mutation_type| match classify_rejection(&conflict, mutation_type) {
            Some(MutationOutcome::Rejected { message, .. }) => message,
            other => panic!("expected a rejection, not {other:?}"),
        };
        assert_eq!(
            told(POST_COMMENT_MUTATION).as_deref(),
            Some("PAY-1 was deleted by Bea")
        );
        assert_eq!(told("tasks.update"), None);
    }
}
