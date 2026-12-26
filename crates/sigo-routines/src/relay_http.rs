//! Signed Service/Relay webhook HTTP adapter for the Runtime.

use std::sync::Arc;
use std::time::Duration;

use sigo_service_client::runtime_relay::{RuntimeRelay, RuntimeRelayClient};
use sigo_service_client::webhooks::{RegisterWebhookRouteRequest, SealedWebhookDeliveryJson};
use sigo_types::id::{BotId, EnvironmentId, WebhookDeliveryId, WebhookRouteId};

use crate::crypto::build_webhook_hooks_origin;

const HTTP_TIMEOUT: Duration = Duration::from_secs(8);

/// Each webhook operation resolves the current link through the Host.
#[derive(Clone)]
pub(crate) struct RelayWebhookHttpClient {
    relay: Arc<dyn RuntimeRelay>,
}

impl RelayWebhookHttpClient {
    pub(crate) fn new(relay: Arc<dyn RuntimeRelay>) -> Self {
        Self { relay }
    }

    async fn linked(&self) -> Option<RuntimeRelayClient<'_>> {
        RuntimeRelayClient::linked(self.relay.as_ref(), HTTP_TIMEOUT)
            .await
            .ok()
            .flatten()
    }

    /// Resolves the default `hooks.<service>` origin from the linked Service origin (or
    /// `SIGO_SERVICE_ORIGIN` env fallback).
    pub(crate) async fn default_hooks_origin(&self) -> String {
        let linked = self
            .relay
            .linked_identity()
            .await
            .ok()
            .flatten()
            .map(|c| c.service_origin.as_str().to_owned());
        let env_origin = std::env::var("SIGO_SERVICE_ORIGIN")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let origin = linked.or(env_origin);
        build_webhook_hooks_origin(origin.as_deref())
    }

    /// Registers a sealed webhook route on the linked Service (`POST /v1/webhooks/routes`).
    pub(crate) async fn register_route(
        &self,
        route_id: WebhookRouteId,
        bot_id: BotId,
        environment_id: EnvironmentId,
        ingress_public_key: String,
        token_hash: String,
    ) -> bool {
        let Some(client) = self.linked().await else {
            return false;
        };
        let req = RegisterWebhookRouteRequest {
            route_id,
            bot_id,
            environment_id,
            ingress_public_key,
            token_hash,
        };
        client.register_webhook_route(&req).await.unwrap_or(false)
    }

    /// Lists pending sealed webhook deliveries from the linked Service HTTP fallback mailbox.
    pub(crate) async fn list_pending_mailbox(&self) -> Vec<SealedWebhookDeliveryJson> {
        let Some(client) = self.linked().await else {
            return Vec::new();
        };
        client
            .list_pending_webhooks()
            .await
            .map(|r| r.deliveries)
            .unwrap_or_default()
    }

    /// Acknowledges a sealed webhook delivery via the signed HTTP fallback endpoint.
    pub(crate) async fn ack_delivery(&self, delivery_id: &WebhookDeliveryId) -> bool {
        let Some(client) = self.linked().await else {
            return false;
        };
        client
            .ack_webhook_delivery(delivery_id)
            .await
            .unwrap_or(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_service_client::runtime_relay::{RelayIdentity, RelayOperation};
    use sigo_service_client::{ServiceError, ServiceResult};
    use sigo_types::{BoxFuture, secret::SecretString};

    struct Host(ServiceResult<Option<RelayIdentity>>);

    impl RuntimeRelay for Host {
        fn linked_identity(&self) -> BoxFuture<'_, ServiceResult<Option<RelayIdentity>>> {
            Box::pin(async {
                self.0
                    .as_ref()
                    .cloned()
                    .map_err(|_| ServiceError::Protocol("Host unavailable".into()))
            })
        }

        fn authorize(
            &self,
            _: RelayIdentity,
            _: RelayOperation,
            _: [u8; 32],
        ) -> BoxFuture<'_, ServiceResult<SecretString>> {
            Box::pin(async { Err(ServiceError::Unauthorized) })
        }
    }

    #[tokio::test]
    async fn unavailable_links_and_denied_authorization_leave_webhooks_pending() {
        for link in [
            Ok(None),
            Err(ServiceError::Protocol("Host unavailable".into())),
            Ok(Some(RelayIdentity {
                environment_id: "env-1".parse().unwrap(),
                service_origin: sigo_service_client::ServiceOrigin::parse(
                    "https://api.example.test",
                )
                .unwrap(),
            })),
        ] {
            let linked = link.as_ref().is_ok_and(Option::is_some);
            let client = RelayWebhookHttpClient::new(Arc::new(Host(link)));
            if linked {
                assert_eq!(
                    client.default_hooks_origin().await,
                    "https://hooks.example.test"
                );
            }
            assert!(
                !client
                    .register_route(
                        "route-1".parse().unwrap(),
                        "bot-1".parse().unwrap(),
                        "env-1".parse().unwrap(),
                        "public".into(),
                        "hash".into(),
                    )
                    .await
            );
            assert!(client.list_pending_mailbox().await.is_empty());
            assert!(!client.ack_delivery(&"delivery-1".parse().unwrap()).await);
        }
    }
}
