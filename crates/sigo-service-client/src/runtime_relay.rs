//! The Runtime asks its Host to authorize only these Relay requests.

use std::time::Duration;

use http::{
    HeaderValue, Method,
    header::{AUTHORIZATION, CONTENT_TYPE},
};
use sha2::{Digest, Sha256};
use sigo_types::BoxFuture;
use sigo_types::id::{ArchivePageId, BotId, DecisionCardId, EnvironmentId, WebhookDeliveryId};
use sigo_types::page_address::{Page, build_page_address};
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

/// Resolve the public Web destination for a decision on the currently linked computer.
/// Never fall back to a different service, or authorize discovery with the Host key.
pub async fn decision_link(
    relay: &dyn RuntimeRelay,
    bot: &BotId,
    card: &DecisionCardId,
) -> Option<String> {
    let mut link = bot_page(relay, bot).await?;
    link.query_pairs_mut()
        .append_pair("decision", card.as_str());
    Some(link.into())
}

/// The page of a Bot, for a link that needs no decision.
pub async fn bot_link(relay: &dyn RuntimeRelay, bot: &BotId) -> Option<String> {
    Some(bot_page(relay, bot).await?.into())
}

async fn bot_page(relay: &dyn RuntimeRelay, bot: &BotId) -> Option<url::Url> {
    let identity = relay.linked_identity().await.ok()??;
    let environment = identity.environment_id.as_str();
    if !crate::is_relay_id(environment) {
        return None;
    }
    let client = ServiceClient::new(identity.service_origin.clone()).ok()?;
    let web = client.discover().await.ok()?.web?;
    let origin = ServiceOrigin::parse(&web).ok()?;
    if origin.url().scheme() != "https" || (web != origin.as_str() && web != origin.url().as_str())
    {
        return None;
    }
    if relay.linked_identity().await.ok()?? != identity {
        return None;
    }
    let page = Page::Bot {
        environment_id: environment.try_into().ok()?,
        bot_id: bot.as_str().try_into().ok()?,
        conversation: None,
        outside: None,
        decision: None,
        task: None,
        message: None,
        connectors: None,
    };
    origin.join(&build_page_address(&page.into(), None)).ok()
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

    pub(crate) fn send(
        &self,
        operation: RelayOperation,
        body: Vec<u8>,
    ) -> BoxFuture<'_, ServiceResult<reqwest::Response>> {
        Box::pin(async move {
            let (method, path) = operation.target(self.environment_id())?;
            let url = self.client.endpoint(&path)?;
            let digest = Sha256::digest(&body).into();
            let secret = self
                .relay
                .authorize(self.identity.clone(), operation, digest)
                .await?;
            let mut auth = HeaderValue::from_str(secret.expose_secret())
                .map_err(|err| ServiceError::invalid_payload("invalid Relay authorization", err))?;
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
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Linked(Option<RelayIdentity>);

    impl RuntimeRelay for Linked {
        fn linked_identity(&self) -> BoxFuture<'_, ServiceResult<Option<RelayIdentity>>> {
            Box::pin(async { Ok(self.0.clone()) })
        }

        fn authorize(
            &self,
            _: RelayIdentity,
            _: RelayOperation,
            _: [u8; 32],
        ) -> BoxFuture<'_, ServiceResult<SecretString>> {
            panic!("discovery is public")
        }
    }

    #[tokio::test]
    async fn decision_link_uses_only_the_linked_service_web_origin_and_ids() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let bot = BotId::from_static("iris");
        let card = "task:t1:request:Q +&#/雪".parse().unwrap();
        assert!(decision_link(&Linked(None), &bot, &card).await.is_none());
        for web in [
            "https://bots.example.org:8443",
            "https://user@bots.example.org",
            "https://bots.example.org/path",
            "http://bots.example.org",
            "",
        ] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin =
                ServiceOrigin::parse(&format!("http://{}", listener.local_addr().unwrap()))
                    .unwrap();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buffer = [0; 1024];
                let count = socket.read(&mut buffer).await.unwrap();
                assert!(buffer[..count].starts_with(b"GET /.well-known/sigo HTTP/1.1"));
                let body = serde_json::json!({
                    "service": "sigo", "version": 2, "providers": [], "jwks": format!("http://{}/keys",listener.local_addr().unwrap()),
                    "relay": "https://relay.example.org", "web": web
                }).to_string();
                socket
                    .write_all(
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                            body.len()
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
            });
            let linked = Linked(Some(RelayIdentity {
                environment_id: EnvironmentId::from_static("01234567-89ab-cdef-0123-456789abcdef"),
                service_origin: origin,
            }));
            let link = decision_link(&linked, &bot, &card).await;
            server.await.unwrap();
            if web == "https://bots.example.org:8443" {
                assert_eq!(
                    link.as_deref(),
                    Some(
                        "https://bots.example.org:8443/computers/01234567-89ab-cdef-0123-456789abcdef/bots/iris?decision=task%3At1%3Arequest%3AQ+%2B%26%23%2F%E9%9B%AA"
                    )
                );
            } else {
                assert!(link.is_none());
            }
        }
    }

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
