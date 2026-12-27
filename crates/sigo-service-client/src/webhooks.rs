//! Signed `Sigo-Environment` HTTP client methods for Relay sealed webhook route registration,
//! mailbox polling fallback, and delivery acknowledgement (SIGO-850).

use serde::{Deserialize, Serialize};
use sigo_types::id::{BotId, EnvironmentId, WebhookDeliveryId, WebhookRouteId};

use crate::error::{ServiceError, ServiceResult};
use crate::runtime_relay::{RelayOperation, RuntimeRelayClient};

pub(crate) const WEBHOOK_ROUTES_PATH: &str = "/v1/webhooks/routes";

pub const RELAY_WEBHOOK_DELIVER: &str = "webhook:deliver ";
pub const RELAY_WEBHOOK_ACK: &str = "webhook:ack ";
pub const RELAY_WEBHOOK_DRAIN: &str = "webhook:drain";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterWebhookRouteRequest {
    pub route_id: WebhookRouteId,
    pub bot_id: BotId,
    pub environment_id: EnvironmentId,
    pub ingress_public_key: String,
    pub token_hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SealedWebhookBoxJson {
    pub version: u32,
    pub epk: String,
    pub ciphertext: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SealedWebhookDeliveryJson {
    pub delivery_id: WebhookDeliveryId,
    pub route_id: WebhookRouteId,
    pub bot_id: BotId,
    pub received_at: i64,
    #[serde(rename = "box")]
    pub sealed_box: SealedWebhookBoxJson,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebhookMailboxResponse {
    pub queued_count: u32,
    pub deliveries: Vec<SealedWebhookDeliveryJson>,
}

pub(crate) fn environment_webhook_mailbox_path(environment_id: &EnvironmentId) -> String {
    format!("/v1/environments/{environment_id}/webhooks")
}

pub(crate) fn environment_webhook_ack_path(
    environment_id: &EnvironmentId,
    delivery_id: &WebhookDeliveryId,
) -> String {
    format!("/v1/environments/{environment_id}/webhooks/{delivery_id}/ack")
}

impl RuntimeRelayClient<'_> {
    /// Registers a sealed webhook route (`POST /v1/webhooks/routes`) authenticated with
    /// `Sigo-Environment` request signing.
    pub async fn register_webhook_route(
        &self,
        req: &RegisterWebhookRouteRequest,
    ) -> ServiceResult<bool> {
        if &req.environment_id != self.environment_id() {
            return Err(ServiceError::Unauthorized);
        }
        let body = serde_json::to_vec(req).map_err(|e| ServiceError::ProtocolJson {
            context: "",
            source: e,
        })?;
        let response = self.send(RelayOperation::RegisterWebhook, body).await?;
        Ok(response.status().is_success())
    }

    /// Lists pending sealed webhook deliveries from the Environment mailbox
    /// (`GET /v1/environments/:id/webhooks`).
    pub async fn list_pending_webhooks(&self) -> ServiceResult<WebhookMailboxResponse> {
        let response = self
            .send(RelayOperation::WebhookMailbox, Vec::new())
            .await?;
        let status = response.status().as_u16();
        if status != 200 {
            return Err(ServiceError::Status {
                status,
                code: None,
                message: None,
            });
        }
        Ok(response.json::<WebhookMailboxResponse>().await?)
    }

    /// Acknowledges a sealed webhook delivery via signed HTTP fallback
    /// (`POST /v1/environments/:id/webhooks/:deliveryId/ack`).
    pub async fn ack_webhook_delivery(
        &self,
        delivery_id: &WebhookDeliveryId,
    ) -> ServiceResult<bool> {
        let response = self
            .send(RelayOperation::AckWebhook(delivery_id.clone()), Vec::new())
            .await?;
        Ok(response.status().is_success())
    }
}
