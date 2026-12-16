//! Signed Service/Relay webhook HTTP adapter for `sigo-runtime` (reads `environment.sqlite` in
//! `query_only` mode without mutating daemon state).

use std::path::{Path, PathBuf};
use std::time::Duration;

use sigo_service_client::signing::EnvironmentSigner;
use sigo_service_client::webhooks::{RegisterWebhookRouteRequest, SealedWebhookDeliveryJson};
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_store::open_query_only_existing;
use sigo_types::secret::SecretBytes;

use crate::routines::crypto::build_webhook_hooks_origin;

const ENVIRONMENT_DB_FILE: &str = "environment.sqlite";
const HTTP_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, Clone)]
struct EnvironmentLinkCredentials {
    environment_id: String,
    service_origin: ServiceOrigin,
    signer: std::sync::Arc<EnvironmentSigner>,
}

fn read_environment_credentials(state_dir: &Path) -> Option<EnvironmentLinkCredentials> {
    let db_path = state_dir.join(ENVIRONMENT_DB_FILE);
    if !db_path.exists() {
        return None;
    }
    let conn = open_query_only_existing(&db_path, -1024, Duration::from_millis(500)).ok()?;

    let environment_id: String = conn
        .query_row("SELECT id FROM environment WHERE singleton = 1", [], |r| {
            r.get(0)
        })
        .ok()?;
    let (service_origin_str, unlinked_at): (String, Option<i64>) = conn
        .query_row(
            "SELECT service, unlinked_at FROM account_link WHERE singleton = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok()?;
    if unlinked_at.is_some() {
        return None;
    }
    let pkcs8 = conn
        .query_row(
            "SELECT secret FROM relay_identity WHERE singleton = 1",
            [],
            |r| r.get(0).map(SecretBytes::new),
        )
        .ok()?;

    let service_origin = ServiceOrigin::parse(&service_origin_str).ok()?;
    let signer = EnvironmentSigner::from_pkcs8(pkcs8.expose_secret()).ok()?;

    Some(EnvironmentLinkCredentials {
        environment_id,
        service_origin,
        signer: std::sync::Arc::new(signer),
    })
}

/// Thin Relay webhook HTTP bridge reading environment link metadata on demand.
#[derive(Clone)]
pub struct RelayWebhookHttpClient {
    state_dir: PathBuf,
}

impl RelayWebhookHttpClient {
    pub fn new(state_dir: PathBuf) -> Self {
        Self { state_dir }
    }

    /// Resolves the default `hooks.<service>` origin from the linked Service origin (or
    /// `SIGO_SERVICE_ORIGIN` env fallback).
    pub fn default_hooks_origin(&self) -> String {
        let linked = read_environment_credentials(&self.state_dir)
            .map(|c| c.service_origin.as_str().to_owned());
        let env_origin = std::env::var("SIGO_SERVICE_ORIGIN")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let origin = linked.or(env_origin);
        build_webhook_hooks_origin(origin.as_deref())
    }

    /// Registers a sealed webhook route on the linked Service (`POST /v1/webhooks/routes`).
    pub async fn register_route(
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
    pub async fn list_pending_mailbox(&self) -> Vec<SealedWebhookDeliveryJson> {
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
    pub async fn ack_delivery(&self, delivery_id: &str) -> bool {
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
