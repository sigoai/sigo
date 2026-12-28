use sigo_environment_store::EnvironmentStore;
use sigo_service_client::{RelayIdentity, RelayOperation, RuntimeRelay, sign_relay_request};
use sigo_service_client::{ServiceError, ServiceResult};
use sigo_types::BoxFuture;
use sigo_types::secret::SecretString;

pub(super) struct Host(
    pub EnvironmentStore,
    pub Option<std::sync::Arc<dyn crate::WorkspaceWorkPort>>,
);

impl RuntimeRelay for Host {
    fn linked_identity(&self) -> BoxFuture<'_, ServiceResult<Option<RelayIdentity>>> {
        Box::pin(async move {
            let linked = self
                .0
                .read_linked_signer()
                .await
                .map_err(|_| unavailable())?;
            Ok(linked.map(|link| RelayIdentity {
                environment_id: link.environment_id,
                service_origin: link.service_origin,
            }))
        })
    }

    fn authorize(
        &self,
        identity: RelayIdentity,
        operation: RelayOperation,
        digest: [u8; 32],
    ) -> BoxFuture<'_, ServiceResult<SecretString>> {
        Box::pin(async move {
            let link = self
                .0
                .read_linked_signer()
                .await
                .map_err(|_| unavailable())?
                .ok_or(ServiceError::Unauthorized)?;
            if link.environment_id != identity.environment_id
                || link.service_origin != identity.service_origin
            {
                return Err(ServiceError::Unauthorized);
            }
            sign_relay_request(&link.signer, &link.environment_id, &operation, digest)
        })
    }
}

fn unavailable() -> ServiceError {
    ServiceError::Protocol("The Host could not read the current Environment link.".into())
}
