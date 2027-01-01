//! Background outbox delivery loop sending persisted Workspace mutations over HTTP
//! (`POST /v1/workspaces/:id/sync/rpc/mutate`) without opening live WebSocket subscriptions.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::Instant;

use sigo_service_client::{GUEST_REFUSAL_MESSAGE, WorkspaceMutateInput};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::delivery::DELIVER_TASK_MUTATION;
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use crate::error::SyncContractMismatch;
use crate::mutations::MutationOutcome;
use crate::report_files::ReportFiles;
use crate::store::WorkspaceReplicaStore;
use crate::sync::ReplicaCredential;

const MUTATE_REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const INITIAL_RETRY_MS: u64 = 250;
const MAX_RETRY_MS: u64 = 8_000;

fn classify_rejection(err: &ServiceError) -> Option<MutationOutcome> {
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
            } else {
                // Only the Service knows which Task closes a circle or was deleted meanwhile.
                message
                    .as_deref()
                    .map(|m| m.chars().take(512).collect::<String>())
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
    files: ReportFiles,
    can_send: F,
) -> Result<(), SyncContractMismatch>
where
    F: AsyncFn() -> bool + Send + Sync,
{
    let Ok(origin) = ServiceOrigin::parse(&credential.scope.service) else {
        return Ok(());
    };
    let Ok(client) = ServiceClient::with_timeout(origin.clone(), MUTATE_REQUEST_TIMEOUT) else {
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

        // The files come first, so that no revision ever names one that is not there.
        let uploaded = tokio::select! {
            uploaded = files.upload(&origin, credential.bearer.expose_secret(), entry) => uploaded,
            () = cancel.cancelled() => return Ok(()),
        };
        match uploaded {
            Ok(()) => {}
            Err(None) => continue,
            Err(Some(refused)) => {
                let _ = store
                    .finish_mutation(&credential.scope, entry, refused)
                    .await;
                retries.remove(&entry.workspace_id);
                continue;
            }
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
                    let confirmed = store
                        .finish_mutation(
                            &credential.scope,
                            entry,
                            MutationOutcome::Confirmed {
                                seq: ack.seq,
                                result: ack.result,
                            },
                        )
                        .await;
                    if confirmed.is_ok() {
                        files.forget(entry).await;
                    }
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
                // A report waits for the person to sign in again. Nobody can write it a second time.
                if matches!(err, ServiceError::Unauthorized)
                    && entry.mutation.mutation_type == DELIVER_TASK_MUTATION
                {
                    continue;
                }
                if let Some(rejected) = classify_rejection(&err) {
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
    fn a_refused_write_says_why_the_service_refused_it() {
        let message = "PAY-1 already waits for PAY-3, so PAY-3 cannot wait for it.";
        let conflict = ServiceError::Status {
            status: 409,
            code: Some("CONFLICT".to_owned()),
            message: Some(message.to_owned()),
        };
        assert_eq!(
            classify_rejection(&conflict),
            Some(MutationOutcome::Rejected {
                code: "usage".to_owned(),
                message: Some(message.to_owned()),
            })
        );
    }
}
