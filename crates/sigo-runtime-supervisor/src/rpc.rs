mod auth;
mod operation;
mod preview;
pub use operation::{Call, Command, OperationCompletion};
mod client;
pub use client::{
    IdleStatus, PreviewError, PreviewResult, RuntimeClient, State, StateStream, StateUpdate,
    TerminalLoan, WakeResult, WebhookResult,
};
mod forward;
pub use forward::{
    RuntimeExitClass, RuntimeUnavailable, RuntimeWakeSource, classify_runtime_exit,
    forward_streams, send_trailer_and_close,
};
mod runtime_bot_push;
mod snapshot;
pub use snapshot::{has_configured_work, has_webhook_endpoints};
#[cfg(test)]
mod tests;

use std::path::PathBuf;
use std::sync::Arc;

use sigo_channel::session::MuxSession;
use sigo_environment_store::EnvironmentStore;
use sigo_protocol::runtime::v1::{
    AuthorizeRelayRequestRequest, AuthorizeRelayRequestResponse, GetLinkedIdentityRequest,
    GetLinkedIdentityResponse, GetSavedCoreSocketRequest, GetSavedCoreSocketResponse,
    RuntimeHostService, RuntimeHostServiceServer, RuntimeRelayIdentity,
    authorize_relay_request_request::Operation,
};
use sigo_rpc::{RpcRouter, StatusCode, Trailer};
use sigo_service_client::{RelayIdentity, RelayOperation, RuntimeRelay};
use sigo_service_client::{ServiceError, ServiceOrigin};
use sigo_types::error::codes;
use tokio_util::sync::CancellationToken;

use crate::host::Host;
use auth::RuntimePeer;
pub use runtime_bot_push::RuntimeStateBotPushSource;

/// The Host owns replica credentials and admits only scoped work writes.
pub trait WorkspaceWorkPort: Send + Sync {
    fn check(
        &self,
        request: sigo_protocol::runtime::v1::CheckWorkspaceWorkRequest,
    ) -> sigo_types::BoxFuture<'_, Result<Option<String>, Trailer>>;

    fn queue(
        &self,
        request: sigo_protocol::runtime::v1::QueueWorkspaceWorkRequest,
    ) -> sigo_types::BoxFuture<'_, Result<(), Trailer>>;
}

/// Serve reverse calls only on this child's inherited session, until the socket closes.
pub async fn serve_runtime_requests(
    session: MuxSession,
    state_dir: PathBuf,
    shutdown: CancellationToken,
    workspace: Option<Arc<dyn WorkspaceWorkPort>>,
) {
    let service = Host(EnvironmentStore::new(state_dir), workspace);
    let router =
        Arc::new(RpcRouter::new(RuntimePeer).with_service(RuntimeHostServiceServer::new(service)));
    router
        .serve_session(session, Arc::new(RuntimePeer), shutdown)
        .await;
}

fn invalid_request() -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        codes::INVALID_REQUEST,
        "Invalid Runtime Relay request.",
    )
}

fn unavailable() -> Trailer {
    Trailer::error(
        StatusCode::Unavailable,
        codes::RUNTIME_UNAVAILABLE,
        "The Host cannot read the current Environment. Retry the operation.",
    )
}

fn parse_operation(operation: Operation) -> Option<RelayOperation> {
    Some(match operation {
        Operation::Presence(_) => RelayOperation::Presence,
        Operation::ReadBotId(bot) => RelayOperation::Read(bot.parse().ok()?),
        Operation::ArchivePage(page) => {
            RelayOperation::ArchivePage(page.bot_id.parse().ok()?, page.page_id.parse().ok()?)
        }
        Operation::MigrationBotId(bot) => RelayOperation::Migration(bot.parse().ok()?),
        Operation::RegisterWebhook(_) => RelayOperation::RegisterWebhook,
        Operation::WebhookMailbox(_) => RelayOperation::WebhookMailbox,
        Operation::AckDeliveryId(delivery) => RelayOperation::AckWebhook(delivery.parse().ok()?),
    })
}

impl RuntimeHostService<RuntimePeer> for Host {
    async fn check_workspace_work(
        &self,
        _: RuntimePeer,
        request: sigo_protocol::runtime::v1::CheckWorkspaceWorkRequest,
    ) -> Result<sigo_protocol::runtime::v1::CheckWorkspaceWorkResponse, Trailer> {
        let cancellation_reason = self
            .1
            .as_ref()
            .ok_or_else(unavailable)?
            .check(request)
            .await?;
        Ok(sigo_protocol::runtime::v1::CheckWorkspaceWorkResponse {
            cancellation_reason,
        })
    }

    async fn queue_workspace_work(
        &self,
        _: RuntimePeer,
        request: sigo_protocol::runtime::v1::QueueWorkspaceWorkRequest,
    ) -> Result<sigo_protocol::runtime::v1::QueueWorkspaceWorkResponse, Trailer> {
        self.1
            .as_ref()
            .ok_or_else(unavailable)?
            .queue(request)
            .await?;
        Ok(sigo_protocol::runtime::v1::QueueWorkspaceWorkResponse {})
    }

    async fn get_linked_identity(
        &self,
        _: RuntimePeer,
        _: GetLinkedIdentityRequest,
    ) -> Result<GetLinkedIdentityResponse, Trailer> {
        let identity = self
            .linked_identity()
            .await
            .map_err(|_| unavailable())?
            .map(|link| RuntimeRelayIdentity {
                environment_id: link.environment_id.into_inner(),
                service_origin: link.service_origin.as_str().to_owned(),
            });
        Ok(GetLinkedIdentityResponse { identity })
    }

    async fn authorize_relay_request(
        &self,
        _: RuntimePeer,
        request: AuthorizeRelayRequestRequest,
    ) -> Result<AuthorizeRelayRequestResponse, Trailer> {
        let identity = request.identity.ok_or_else(invalid_request)?;
        let identity = RelayIdentity {
            environment_id: identity
                .environment_id
                .parse()
                .map_err(|_| invalid_request())?,
            service_origin: ServiceOrigin::parse(&identity.service_origin)
                .map_err(|_| invalid_request())?,
        };
        let operation = request
            .operation
            .and_then(parse_operation)
            .ok_or_else(invalid_request)?;
        let digest = request
            .body_sha256
            .try_into()
            .map_err(|_| invalid_request())?;
        let authorization = self
            .authorize(identity, operation, digest)
            .await
            .map_err(|error| {
                if matches!(error, ServiceError::Unauthorized) {
                    Trailer::error(
                        StatusCode::PermissionDenied,
                        codes::PERMISSION_DENIED,
                        "The Environment link changed. Refresh the link and retry.",
                    )
                } else {
                    invalid_request()
                }
            })?;
        Ok(AuthorizeRelayRequestResponse {
            authorization: authorization.expose_secret().to_owned(),
        })
    }

    async fn get_saved_core_socket(
        &self,
        _: RuntimePeer,
        _: GetSavedCoreSocketRequest,
    ) -> Result<GetSavedCoreSocketResponse, Trailer> {
        let socket = self
            .0
            .read_core_selection()
            .await
            .map_err(|_| unavailable())?;
        Ok(GetSavedCoreSocketResponse { socket })
    }
}
