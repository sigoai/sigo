use std::path::PathBuf;

use sigo_bots::{SavedCoreSelectionPort, WorkspaceWorkStatus};
use sigo_channel::session::MuxSession;
use sigo_protocol::runtime::v1::{
    AuthorizeRelayRequestRequest, GetLinkedIdentityRequest, GetSavedCoreSocketRequest,
    RuntimeHostServiceClient, RuntimeRelayArchivePage, RuntimeRelayIdentity, RuntimeRelayPresence,
    RuntimeRelayRegisterWebhook, RuntimeRelayWebhookMailbox,
    authorize_relay_request_request::Operation,
};
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError};
use sigo_service_client::{RelayIdentity, RelayOperation, RuntimeRelay};
use sigo_service_client::{ServiceError, ServiceOrigin, ServiceResult};
use sigo_types::BoxFuture;
use sigo_types::secret::SecretString;

pub(crate) struct HostClient(RuntimeHostServiceClient);

impl HostClient {
    /// Replay across the two stores. The Host acknowledges only after its own
    /// outbox commits. A lost reply retries the same mutation ID and payload.
    pub(crate) async fn publish_workspace_work(
        self: std::sync::Arc<Self>,
        attempts: sigo_bots::Attempts,
        stop: tokio_util::sync::CancellationToken,
    ) {
        tokio::select! {
            () = stop.cancelled() => {}
            () = self.transfer_work(&attempts) => {}
            () = self.reconcile_work(&attempts) => {}
        }
    }

    async fn reconcile_work(&self, attempts: &sigo_bots::Attempts) {
        let mut changes = attempts.watch_changes();
        loop {
            let active = attempts
                .reconcile_workspace_work(self, None)
                .await
                .unwrap_or_else(|error| {
                    tracing::warn!(%error, "Workspace work will be checked again");
                    true
                });
            tokio::select! {
                _ = changes.changed() => {}
                () = tokio::time::sleep(std::time::Duration::from_secs(2)), if active => {}
            }
        }
    }

    async fn transfer_work(&self, attempts: &sigo_bots::Attempts) {
        let mut changes = attempts.watch_changes();
        loop {
            let pending = self
                .transfer_scope_heads(attempts)
                .await
                .unwrap_or_else(|error| {
                    tracing::warn!(%error, "Workspace work is still queued for the Host");
                    true
                });
            tokio::select! {
                _ = changes.changed() => {}
                () = tokio::time::sleep(std::time::Duration::from_secs(2)), if pending => {}
            }
        }
    }

    async fn transfer_scope_heads(
        &self,
        attempts: &sigo_bots::Attempts,
    ) -> Result<bool, sigo_bots::AttemptsError> {
        let writes = attempts.pending_workspace_writes().await?;
        let pending = !writes.is_empty();
        for write in writes {
            let request = sigo_protocol::runtime::v1::QueueWorkspaceWorkRequest {
                service: write.service,
                account_id: write.account.to_string(),
                workspace_id: write.workspace.to_string(),
                mutation_id: write.id.to_string(),
                mutation_type: write.mutation,
                payload_json: write.payload.to_string(),
                recovery_generation: write.recovery_generation,
                first_attempt_at: write.first_attempt_at,
            };
            if let Err(error) = self.0.queue_workspace_work(&request, options()).await {
                tracing::warn!(%error, "Workspace write will be retried");
                continue;
            }
            attempts.ack_workspace_write(write.id).await?;
        }
        Ok(pending)
    }

    pub(crate) fn new(session: MuxSession) -> Self {
        Self(RuntimeHostServiceClient::new(
            RpcClient::for_routed_session(session),
        ))
    }
}

fn options() -> RpcCallOptions {
    RpcCallOptions {
        deadline_ms: 3_000,
        ..Default::default()
    }
}

fn unavailable(_: RpcError) -> ServiceError {
    ServiceError::Protocol("The Host could not complete the Runtime request.".into())
}

impl sigo_bots::WorkspaceWorkObserver for HostClient {
    fn check<'a>(
        &'a self,
        item: &'a sigo_bots::ActiveWorkspaceWork,
    ) -> BoxFuture<'a, WorkspaceWorkStatus> {
        Box::pin(async move {
            let request = sigo_protocol::runtime::v1::CheckWorkspaceWorkRequest {
                service: item.service.clone(),
                account_id: item.account.to_string(),
                workspace_id: item.workspace.to_string(),
                task_id: item.task.to_string(),
                work_id: item.work.to_string(),
            };
            // An unavailable Host proves nothing about the work.
            let Ok(response) = self.0.check_workspace_work(&request, options()).await else {
                return WorkspaceWorkStatus::Pending;
            };
            match (response.start_accepted, response.cancellation_reason) {
                (false, None) => WorkspaceWorkStatus::Pending,
                (true, None) => WorkspaceWorkStatus::Active,
                (false, Some(reason)) => WorkspaceWorkStatus::Rejected(reason),
                (true, Some(reason)) => WorkspaceWorkStatus::Ended(reason),
            }
        })
    }
}

impl RuntimeRelay for HostClient {
    fn linked_identity(&self) -> BoxFuture<'_, ServiceResult<Option<RelayIdentity>>> {
        Box::pin(async move {
            let response = self
                .0
                .get_linked_identity(&GetLinkedIdentityRequest {}, options())
                .await
                .map_err(unavailable)?;
            response
                .identity
                .map(|identity| {
                    Ok(RelayIdentity {
                        environment_id: identity.environment_id.parse().map_err(|_| {
                            ServiceError::InvalidResponse("Invalid Environment ID.".into())
                        })?,
                        service_origin: ServiceOrigin::parse(&identity.service_origin)?,
                    })
                })
                .transpose()
        })
    }

    fn authorize(
        &self,
        identity: RelayIdentity,
        operation: RelayOperation,
        digest: [u8; 32],
    ) -> BoxFuture<'_, ServiceResult<SecretString>> {
        Box::pin(async move {
            let operation = match operation {
                RelayOperation::Presence => Operation::Presence(RuntimeRelayPresence {}),
                RelayOperation::Read(bot) => Operation::ReadBotId(bot.into_inner()),
                RelayOperation::ArchivePage(bot, page) => {
                    Operation::ArchivePage(RuntimeRelayArchivePage {
                        bot_id: bot.into_inner(),
                        page_id: page.into_inner(),
                    })
                }
                RelayOperation::Migration(bot) => Operation::MigrationBotId(bot.into_inner()),
                RelayOperation::RegisterWebhook => {
                    Operation::RegisterWebhook(RuntimeRelayRegisterWebhook {})
                }
                RelayOperation::WebhookMailbox => {
                    Operation::WebhookMailbox(RuntimeRelayWebhookMailbox {})
                }
                RelayOperation::AckWebhook(delivery) => {
                    Operation::AckDeliveryId(delivery.into_inner())
                }
            };
            let request = AuthorizeRelayRequestRequest {
                identity: Some(RuntimeRelayIdentity {
                    environment_id: identity.environment_id.into_inner(),
                    service_origin: identity.service_origin.as_str().to_owned(),
                }),
                body_sha256: digest.to_vec(),
                operation: Some(operation),
            };
            let response = self
                .0
                .authorize_relay_request(&request, options())
                .await
                .map_err(unavailable)?;
            Ok(SecretString::new(response.authorization))
        })
    }
}

impl SavedCoreSelectionPort for HostClient {
    fn saved_core_socket(&self) -> BoxFuture<'_, ServiceResult<Option<PathBuf>>> {
        Box::pin(async move {
            let response = self
                .0
                .get_saved_core_socket(&GetSavedCoreSocketRequest {}, options())
                .await
                .map_err(unavailable)?;
            Ok(response
                .socket
                .map(PathBuf::from)
                .filter(|path| path.is_absolute()))
        })
    }
}
