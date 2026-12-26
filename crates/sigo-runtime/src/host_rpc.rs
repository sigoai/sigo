use std::path::PathBuf;

use sigo_bots::SavedCoreSelectionPort;
use sigo_channel::session::MuxSession;
use sigo_protocol::runtime::v1::{
    AuthorizeRelayRequestInput, GetLinkedIdentityRequest, GetSavedCoreSocketRequest,
    RuntimeHostServiceClient, RuntimeRelayArchivePage, RuntimeRelayIdentity, RuntimeRelayPresence,
    RuntimeRelayRegisterWebhook, RuntimeRelayWebhookMailbox,
    authorize_relay_request_input::Operation,
};
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError};
use sigo_service_client::runtime_relay::{RelayIdentity, RelayOperation, RuntimeRelay};
use sigo_service_client::{ServiceError, ServiceOrigin, ServiceResult};
use sigo_types::BoxFuture;
use sigo_types::secret::SecretString;

pub(crate) struct HostClient(RuntimeHostServiceClient);

impl HostClient {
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
            let request = AuthorizeRelayRequestInput {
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
