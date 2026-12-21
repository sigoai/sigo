//! Signed Service/Relay webhook HTTP adapter for `sigo-runtime` (reads `environment.sqlite` in
//! `query_only` mode without mutating daemon state).

use std::path::{Path, PathBuf};
use std::time::Duration;

use sigo_host_core::{EnvironmentStore, LinkedEnvironmentSigner};
use sigo_service_client::ServiceClient;
use sigo_service_client::webhooks::{RegisterWebhookRouteRequest, SealedWebhookDeliveryJson};

use crate::crypto::build_webhook_hooks_origin;

const HTTP_TIMEOUT: Duration = Duration::from_secs(8);

fn read_environment_credentials(state_dir: &Path) -> Option<LinkedEnvironmentSigner> {
    EnvironmentStore::new(state_dir)
        .read_linked_signer()
        .ok()
        .flatten()
}

/// Thin Relay webhook HTTP bridge reading environment link metadata on demand.
#[derive(Clone)]
pub(crate) struct RelayWebhookHttpClient {
    state_dir: PathBuf,
}

impl RelayWebhookHttpClient {
    pub(crate) fn new(state_dir: PathBuf) -> Self {
        Self { state_dir }
    }

    /// Resolves the default `hooks.<service>` origin from the linked Service origin (or
    /// `SIGO_SERVICE_ORIGIN` env fallback).
    pub(crate) fn default_hooks_origin(&self) -> String {
        let linked = read_environment_credentials(&self.state_dir)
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
        route_id: String,
        bot_id: String,
        environment_id: String,
        ingress_public_key: String,
        token_hash: String,
    ) -> bool {
        let state_dir = self.state_dir.clone();
        let creds = tokio::task::spawn_blocking(move || read_environment_credentials(&state_dir))
            .await
            .ok()
            .flatten();
        let Some(creds) = creds else {
            return false;
        };
        let Ok(client) = ServiceClient::with_timeout(creds.service_origin, HTTP_TIMEOUT) else {
            return false;
        };
        let req = RegisterWebhookRouteRequest {
            route_id,
            bot_id,
            environment_id: if environment_id.is_empty() {
                creds.environment_id
            } else {
                environment_id
            },
            ingress_public_key,
            token_hash,
        };
        client
            .register_webhook_route(&creds.signer, &req)
            .await
            .unwrap_or(false)
    }

    /// Lists pending sealed webhook deliveries from the linked Service HTTP fallback mailbox.
    pub(crate) async fn list_pending_mailbox(&self) -> Vec<SealedWebhookDeliveryJson> {
        let state_dir = self.state_dir.clone();
        let creds = tokio::task::spawn_blocking(move || read_environment_credentials(&state_dir))
            .await
            .ok()
            .flatten();
        let Some(creds) = creds else {
            return Vec::new();
        };
        let Ok(client) = ServiceClient::with_timeout(creds.service_origin, HTTP_TIMEOUT) else {
            return Vec::new();
        };
        client
            .list_pending_webhooks(&creds.signer, &creds.environment_id)
            .await
            .map(|r| r.deliveries)
            .unwrap_or_default()
    }

    /// Acknowledges a sealed webhook delivery via the signed HTTP fallback endpoint.
    pub(crate) async fn ack_delivery(&self, delivery_id: &str) -> bool {
        let state_dir = self.state_dir.clone();
        let creds = tokio::task::spawn_blocking(move || read_environment_credentials(&state_dir))
            .await
            .ok()
            .flatten();
        let Some(creds) = creds else {
            return false;
        };
        let Ok(client) = ServiceClient::with_timeout(creds.service_origin, HTTP_TIMEOUT) else {
            return false;
        };
        client
            .ack_webhook_delivery(&creds.signer, &creds.environment_id, delivery_id)
            .await
            .unwrap_or(false)
    }
}
