//! The Runtime asks its Host to authorize only these Relay requests.

use std::time::Duration;

use http::{
    HeaderValue, Method,
    header::{AUTHORIZATION, CONTENT_TYPE},
};
use sha2::{Digest, Sha256};
use sigo_types::BoxFuture;
use sigo_types::id::{ArchivePageId, BotId, EnvironmentId, WebhookDeliveryId};
use sigo_types::secret::SecretString;
use sigo_types::time::{Clock, SystemClock};

use crate::cloud::{
    bot_migration_snapshot_path, bot_presence_snapshot_path, bot_read_archive_page_path,
    bot_read_snapshot_path,
};
use crate::signing::{EnvironmentSigner, format_environment_auth_digest};
use crate::webhooks::{
    WEBHOOK_ROUTES_PATH, environment_webhook_ack_path, environment_webhook_mailbox_path,
};
use crate::{ServiceClient, ServiceError, ServiceOrigin, ServiceResult};

#[derive(Clone, PartialEq, Eq)]
pub struct RelayIdentity {
    pub environment_id: EnvironmentId,
    pub service_origin: ServiceOrigin,
}

#[derive(Clone, PartialEq, Eq)]
pub enum RelayOperation {
    Presence,
    Read(BotId),
    ArchivePage(BotId, ArchivePageId),
    Migration(BotId),
    RegisterWebhook,
    WebhookMailbox,
    AckWebhook(WebhookDeliveryId),
}

pub trait RuntimeRelay: Send + Sync {
    fn linked_identity(&self) -> BoxFuture<'_, ServiceResult<Option<RelayIdentity>>>;

    /// The Host must recheck both identity fields against the current link for each request.
    fn authorize(
        &self,
        identity: RelayIdentity,
        operation: RelayOperation,
        digest: [u8; 32],
    ) -> BoxFuture<'_, ServiceResult<SecretString>>;
}

impl RelayOperation {
    fn target(&self, environment: &EnvironmentId) -> ServiceResult<(Method, String)> {
        // Opaque IDs may contain delimiters. Keep each ID within a single literal path segment.
        let check_segment = |id: &str| {
            if matches!(id, "." | "..") || id.contains(['/', '\\', '%', '?', '#']) {
                return Err(ServiceError::Protocol(
                    "invalid Relay route identifier".into(),
                ));
            }
            Ok(())
        };
        check_segment(environment.as_str())?;
        Ok(match self {
            Self::Presence => (Method::PUT, bot_presence_snapshot_path(environment)),
            Self::Read(bot) => (Method::PUT, bot_read_snapshot_path(environment, bot)),
            Self::ArchivePage(bot, page) => {
                check_segment(page.as_str())?;
                (
                    Method::PUT,
                    bot_read_archive_page_path(environment, bot, page),
                )
            }
            Self::Migration(bot) => (Method::PUT, bot_migration_snapshot_path(environment, bot)),
            Self::RegisterWebhook => (Method::POST, WEBHOOK_ROUTES_PATH.to_owned()),
            Self::WebhookMailbox => (Method::GET, environment_webhook_mailbox_path(environment)),
            Self::AckWebhook(delivery) => {
                check_segment(delivery.as_str())?;
                (
                    Method::POST,
                    environment_webhook_ack_path(environment, delivery),
                )
            }
        })
    }
}

/// Signs on the Host using its clock and the current linked Environment's key.
pub fn sign_relay_request(
    signer: &EnvironmentSigner,
    environment_id: &EnvironmentId,
    operation: &RelayOperation,
    digest: [u8; 32],
) -> ServiceResult<SecretString> {
    let (method, path) = operation.target(environment_id)?;
    format_environment_auth_digest(signer, method.as_str(), &path, digest, SystemClock.now().0)
        .map(SecretString::new)
}

/// One linked identity and HTTP destination for a batch. Each request needs fresh authorization.
pub struct RuntimeRelayClient<'a> {
    relay: &'a dyn RuntimeRelay,
    identity: RelayIdentity,
    client: ServiceClient,
}

impl<'a> RuntimeRelayClient<'a> {
    pub async fn linked(
        relay: &'a dyn RuntimeRelay,
        timeout: Duration,
    ) -> ServiceResult<Option<Self>> {
        let Some(identity) = relay.linked_identity().await? else {
            return Ok(None);
        };
        let client = ServiceClient::with_timeout(identity.service_origin.clone(), timeout)?;
        Ok(Some(Self {
            relay,
            identity,
            client,
        }))
    }

    pub fn environment_id(&self) -> &EnvironmentId {
        &self.identity.environment_id
    }

    pub(crate) async fn send(
        &self,
        operation: RelayOperation,
        body: Vec<u8>,
    ) -> ServiceResult<reqwest::Response> {
        let (method, path) = operation.target(self.environment_id())?;
        let url = self.client.endpoint(&path)?;
        let digest = Sha256::digest(&body).into();
        let secret = self
            .relay
            .authorize(self.identity.clone(), operation, digest)
            .await?;
        let mut auth = HeaderValue::from_str(secret.expose_secret())
            .map_err(|_| ServiceError::InvalidResponse("invalid Relay authorization".into()))?;
        auth.set_sensitive(true);
        let mut request = self
            .client
            .http()
            .request(method, url)
            .header(AUTHORIZATION, auth);
        if !body.is_empty() {
            request = request.header(CONTENT_TYPE, "application/json").body(body);
        }
        Ok(request.send().await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opaque_ids_cannot_change_the_signed_route() {
        let signer = EnvironmentSigner::generate().unwrap();
        let environment = "env-1".parse().unwrap();
        for id in [
            "../admin",
            "%2fadmin",
            "id?query",
            "id#fragment",
            "id\\admin",
        ] {
            let operation = RelayOperation::AckWebhook(id.parse().unwrap());
            assert!(sign_relay_request(&signer, &environment, &operation, [0; 32]).is_err());
        }
    }
}
