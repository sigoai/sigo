//! Push delivery transport: routes sealed Expo messages, receipt checks, gateway registration
//! sync, official push credentials, and Live Activity reports via `sigo-service-client::push`
//! (ADR-0007, SIGO-80, SIGO-81, SIGO-82, SIGO-83, SIGO-862).

mod live_activity;

use crate::ids::{DeliveryId, ForwardId, ProviderTicket, RegistrationId};
use sigo_host_core::sha256_hex;
use sigo_types::id::{DeviceId, EnvironmentId};
use sigo_types::secret::SecretString;
use sigo_types::sync::MutexExt;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde_json::{Value, json};
use sigo_service_client::push::{
    DEFAULT_EXPO_ORIGIN, GatewayHttpReply, HttpMethod, PushError, PushHttpClient,
    push_credential_path, push_gateway_path, validate_expo_origin, validate_gateway_origin,
};
use sigo_service_client::signing::EnvironmentSigner;
use url::Url;

use crate::crypto::{
    PUSH_TTL_SECONDS, PushContent, PushPlatform, build_push_message, seal_push_content,
};
use crate::ports::LinkedEnvironmentPort;
use crate::store::{DeliveryState, DueReceipt, NotificationsStore, Recipient};

pub(crate) const CREDENTIAL_VIA_PREFIX: &str = "credential ";
pub const RECEIPT_MIN_WAIT_MS: u64 = 1_000;
pub(crate) const RECEIPT_RETRY_MS: u64 = 60_000;
pub(crate) const LIVE_ACTIVITY_HEARTBEAT_MS: u64 = 10 * 60 * 1000;
pub(crate) const MAX_LIVE_ACTIVITY_INSTALLATIONS: usize = 6;
const UNSUPPORTED_RETRY_MS: u64 = 60 * 60 * 1000;

/// Aggregated Bot task counts for iOS Live Activity (`IOSLockScreen` `scene=bots`, Decision 0053).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BotLiveActivitySummary {
    pub running: u32,
    pub waiting: u32,
    pub front_title: Option<String>,
    pub front_message: Option<String>,
    pub front_since: Option<sigo_types::time::UnixMs>,
}

#[derive(Debug, Clone)]
struct LinkedGateway {
    environment_id: EnvironmentId,
    service: Url,
    signer: Arc<EnvironmentSigner>,
}

#[derive(Debug, Clone)]
struct ReportedState {
    origin: String,
    signature: String,
    at: u64,
}

struct CredentialReport {
    credential: SecretString,
    state: ReportedState,
}

#[derive(Default)]
struct TransportMemory {
    unsupported: HashMap<String, u64>,
    live_activity_reported: Option<ReportedState>,
    /// Keyed by the SHA-256 digest of the credential, so the map never holds it as a plain string.
    credential_live_activity: HashMap<String, CredentialReport>,
}

#[expect(
    clippy::expect_used,
    reason = "DEFAULT_EXPO_ORIGIN is a constant, and a unit test parses it"
)]
fn default_expo_origin() -> Url {
    Url::parse(DEFAULT_EXPO_ORIGIN).expect("default Expo origin is valid")
}

/// Why a push message was not accepted by its provider or gateway.
#[derive(Debug, thiserror::Error)]
pub enum PushDeliveryError {
    #[error("invalid push message")]
    InvalidMessage,

    #[error(transparent)]
    Encode(#[from] serde_json::Error),

    #[error(transparent)]
    Http(#[from] PushError),

    #[error("Push gateway request failed ({0}).")]
    GatewayCode(String),

    #[error("Push gateway request failed ({0}).")]
    GatewayStatus(u16),

    #[error("Push gateway request failed.")]
    Gateway,

    /// The gateway no longer knows the device, so the caller must register it again.
    #[error("device_not_registered")]
    DeviceNotRegistered,
}

#[derive(Clone)]
pub struct PushTransportConfig {
    pub expo_origin: Url,
    pub expo_access_token: Option<SecretString>,
    /// True when `SIGO_EXPO_PUSH_ORIGIN` or `SIGO_EXPO_ACCESS_TOKEN` explicitly forces direct Expo.
    pub direct_expo: bool,
}

impl PushTransportConfig {
    pub fn from_env() -> Self {
        let env_origin = std::env::var("SIGO_EXPO_PUSH_ORIGIN")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let env_token = std::env::var("SIGO_EXPO_ACCESS_TOKEN")
            .ok()
            .map(SecretString::new)
            .filter(|s| !s.expose_secret().trim().is_empty());
        let direct_expo = env_origin.is_some() || env_token.is_some();
        let expo_origin = env_origin
            .as_deref()
            .and_then(|raw| validate_expo_origin(raw).ok())
            .unwrap_or_else(default_expo_origin);
        Self {
            expo_origin,
            expo_access_token: env_token,
            direct_expo,
        }
    }
}

pub(crate) struct PushTransport {
    config: PushTransportConfig,
    http: OnceLock<PushHttpClient>,
    store: Arc<NotificationsStore>,
    link: Arc<dyn LinkedEnvironmentPort>,
    memory: Mutex<TransportMemory>,
}

impl PushTransport {
    pub(crate) fn new(
        config: PushTransportConfig,
        store: Arc<NotificationsStore>,
        link: Arc<dyn LinkedEnvironmentPort>,
    ) -> Self {
        Self {
            config,
            http: OnceLock::new(),
            store,
            link,
            memory: Mutex::new(TransportMemory::default()),
        }
    }

    /// Builds the HTTP client on first use. A failure is returned to the caller and retried on
    /// the next request, so a broken TLS setup disables push without stopping the daemon.
    fn http(&self) -> Result<&PushHttpClient, PushError> {
        if let Some(client) = self.http.get() {
            return Ok(client);
        }
        let client = PushHttpClient::new().inspect_err(|error| {
            tracing::warn!(%error, "could not initialize the push HTTP client");
        })?;
        Ok(self.http.get_or_init(|| client))
    }

    pub(crate) fn gateway_credentials_enabled(&self) -> bool {
        !self.config.direct_expo
    }

    pub(crate) fn has_reported_live_activity(&self) -> bool {
        let mem = self.memory.lock_unpoisoned();
        mem.live_activity_reported.is_some() || !mem.credential_live_activity.is_empty()
    }

    fn supports_origin(&self, origin: &str) -> bool {
        let mem = self.memory.lock_unpoisoned();
        mem.unsupported
            .get(origin)
            .is_none_or(|&until| until <= self.store.now_ms())
    }

    fn mark_unsupported(&self, origin: &str) {
        let mut mem = self.memory.lock_unpoisoned();
        mem.unsupported.insert(
            origin.to_owned(),
            self.store.now_ms().saturating_add(UNSUPPORTED_RETRY_MS),
        );
    }

    async fn linked_gateway(&self) -> Option<LinkedGateway> {
        if self.config.direct_expo {
            return None;
        }
        let snapshot = self.link.linked_environment().await?;
        if snapshot.unlinked_at.is_some() || snapshot.service_origin.is_empty() {
            return None;
        }
        let service = Url::parse(&snapshot.service_origin).ok()?;
        let pkcs8 = snapshot.identity_pkcs8?;
        let signer = EnvironmentSigner::from_pkcs8(pkcs8.expose_secret()).ok()?;
        Some(LinkedGateway {
            environment_id: snapshot.environment_id,
            service,
            signer: Arc::new(signer),
        })
    }

    async fn active_linked_gateway(&self) -> Option<LinkedGateway> {
        let gw = self.linked_gateway().await?;
        let origin = gw.service.origin().ascii_serialization();
        self.supports_origin(&origin).then_some(gw)
    }

    fn credential_route(
        &self,
        device: &DeviceId,
        registration: &RegistrationId,
    ) -> Option<(Url, SecretString)> {
        if !self.gateway_credentials_enabled() {
            return None;
        }
        let (gateway_raw, credential) = self.store.active_credential_route(device, registration)?;
        let gateway = validate_gateway_origin(&gateway_raw).ok()?;
        let origin = gateway.origin().ascii_serialization();
        self.supports_origin(&origin)
            .then_some((gateway, credential))
    }

    async fn call_credential(
        &self,
        gateway: &Url,
        credential: &str,
        method: HttpMethod,
        path: &str,
        body: Option<&Value>,
        timeout: Option<Duration>,
    ) -> Result<GatewayHttpReply, PushDeliveryError> {
        let body_str = body.map(serde_json::to_string).transpose()?;
        let reply = self
            .http()?
            .request_gateway_credential(
                gateway,
                credential,
                method,
                path,
                body_str.as_deref(),
                timeout,
            )
            .await?;
        match &reply {
            GatewayHttpReply::Unsupported => {
                self.mark_unsupported(&gateway.origin().ascii_serialization());
            }
            GatewayHttpReply::Error {
                error: Some(code), ..
            } if code == "invalid_credential" => {
                self.forget_credential(credential);
            }
            _ => {}
        }
        Ok(reply)
    }

    async fn call_gateway(
        &self,
        gw: &LinkedGateway,
        service_override: Option<&Url>,
        method: HttpMethod,
        path: &str,
        body: Option<&Value>,
        timeout: Option<Duration>,
    ) -> Result<GatewayHttpReply, PushDeliveryError> {
        let target = service_override.unwrap_or(&gw.service);
        let body_str = body.map(serde_json::to_string).transpose()?;
        let reply = self
            .http()?
            .request_gateway_signed(
                target,
                &gw.signer,
                method,
                path,
                body_str.as_deref(),
                timeout,
            )
            .await?;
        if matches!(reply, GatewayHttpReply::Unsupported) {
            self.mark_unsupported(&target.origin().ascii_serialization());
        }
        Ok(reply)
    }

    async fn post_expo(&self, path: &str, body: &str) -> Result<Value, PushError> {
        let token = self.config.expo_access_token.as_ref();
        self.http()?
            .post_expo(
                &self.config.expo_origin,
                token.map(SecretString::expose_secret),
                path,
                body,
            )
            .await
    }

    fn forget_credential(&self, credential: &str) {
        self.store.delete_gateway_credential(credential);
        let mut mem = self.memory.lock_unpoisoned();
        mem.credential_live_activity
            .remove(&sha256_hex(credential.as_bytes()));
    }

    /// Syncs trusted device push tokens to the linked Service push gateway and deletes revoked or
    /// invalidated devices.
    pub(crate) async fn sync_gateway(&self, trusted: &HashSet<DeviceId>) {
        if self.config.direct_expo || !self.store.db_exists() {
            return;
        }
        let Some(gw) = self.linked_gateway().await else {
            return;
        };
        let active_service = self.active_linked_gateway().await.map(|g| g.service);
        let active_origin = active_service
            .as_ref()
            .map(|u| u.origin().ascii_serialization());

        let desired: HashMap<DeviceId, (SecretString, PushPlatform)> = self
            .store
            .list_gateway_desired(trusted)
            .into_iter()
            .map(|(dev, tok, plat)| (dev, (tok, plat)))
            .collect();
        let synced = self.store.list_gateway_synced();
        let mut current = HashSet::new();

        for row in synced {
            if let Some((tok, plat)) = desired.get(&row.device)
                && active_origin.as_deref() == Some(row.service.as_str())
            {
                if tok.expose_secret() == row.token.expose_secret() && plat.as_str() == row.platform
                {
                    current.insert(row.device);
                }
                continue;
            }
            if let Ok(old_service) = Url::parse(&row.service) {
                let path = push_gateway_path(
                    gw.environment_id.as_str(),
                    &["registrations", row.device.as_str()],
                );
                if let Ok(reply) = self
                    .call_gateway(
                        &gw,
                        Some(&old_service),
                        HttpMethod::DELETE,
                        &path,
                        None,
                        None,
                    )
                    .await
                {
                    let should_forget = match reply {
                        GatewayHttpReply::Ok(_)
                        | GatewayHttpReply::Unsupported
                        | GatewayHttpReply::Error { status: 401, .. } => true,
                        GatewayHttpReply::Error { .. } => false,
                    };
                    if should_forget {
                        self.store.delete_gateway_synced(&row.device);
                    }
                }
            }
        }

        let Some(service_origin) = active_origin else {
            return;
        };
        for (device, (token, platform)) in desired {
            if current.contains(&device) {
                continue;
            }
            let path = push_gateway_path(
                gw.environment_id.as_str(),
                &["registrations", device.as_str()],
            );
            let body = json!({ "token": token.expose_secret(), "platform": platform.as_str() });
            match self
                .call_gateway(&gw, None, HttpMethod::PUT, &path, Some(&body), None)
                .await
            {
                Ok(GatewayHttpReply::Ok(_)) => {
                    self.store.upsert_gateway_synced(
                        &device,
                        &service_origin,
                        token.expose_secret(),
                        platform,
                    );
                }
                Ok(GatewayHttpReply::Unsupported) => return,
                _ => {}
            }
        }
    }

    /// Invalidates stale or revoked push credentials at their issuing official gateway.
    pub(crate) async fn sync_credentials(&self, trusted: &HashSet<DeviceId>) {
        if !self.gateway_credentials_enabled() || !self.store.db_exists() {
            return;
        }
        let rows = self.store.list_gateway_credentials();
        for row in rows {
            let active_reg = if trusted.contains(&row.device) {
                self.store.registration_with_token(&row.device)
            } else {
                None
            };
            if row.current && active_reg.as_ref() == Some(&row.registration) {
                continue;
            }
            let Ok(gateway) = validate_gateway_origin(&row.gateway) else {
                self.forget_credential(row.credential.expose_secret());
                continue;
            };
            let path = push_credential_path(None);
            if let Ok(reply) = self
                .call_credential(
                    &gateway,
                    row.credential.expose_secret(),
                    HttpMethod::DELETE,
                    &path,
                    None,
                    None,
                )
                .await
                && matches!(
                    reply,
                    GatewayHttpReply::Ok(_) | GatewayHttpReply::Unsupported
                )
            {
                self.forget_credential(row.credential.expose_secret());
            }
        }
    }

    /// Delivers a sealed push message via credential gateway, linked Service gateway, or direct Expo.
    /// Returns `(response_body, via_route, should_wake)`.
    pub(crate) async fn deliver(
        &self,
        recipient: &Recipient,
        message: &Value,
        forward_id: &ForwardId,
    ) -> Result<(Value, String, bool), PushDeliveryError> {
        let mut sealed = match message {
            Value::Object(map) => map.clone(),
            _ => return Err(PushDeliveryError::InvalidMessage),
        };
        sealed.remove("to");
        let sealed_val = Value::Object(sealed);

        // 1. Official push credential attached by official app on self-hosted service.
        if let Some((gateway, credential)) =
            self.credential_route(&recipient.device, &recipient.registration)
        {
            let path = push_credential_path(Some("send"));
            let body = json!({ "id": forward_id, "message": sealed_val });
            let reply = self
                .call_credential(
                    &gateway,
                    credential.expose_secret(),
                    HttpMethod::POST,
                    &path,
                    Some(&body),
                    None,
                )
                .await?;
            match reply {
                GatewayHttpReply::Ok(resp) => {
                    return Ok((
                        resp,
                        format!(
                            "{CREDENTIAL_VIA_PREFIX}{}",
                            gateway.origin().ascii_serialization()
                        ),
                        false,
                    ));
                }
                GatewayHttpReply::Error {
                    error: Some(code), ..
                } if code != "invalid_credential" => {
                    return Err(PushDeliveryError::GatewayCode(code));
                }
                GatewayHttpReply::Error {
                    error: None,
                    status,
                } => {
                    return Err(PushDeliveryError::GatewayStatus(status));
                }
                _ => {}
            }
        }

        // 2. Linked Service push gateway if synced.
        if let Some(gw) = self.active_linked_gateway().await {
            let service_origin = gw.service.origin().ascii_serialization();
            if self.store.is_gateway_synced(
                &recipient.device,
                &service_origin,
                recipient.token.expose_secret(),
            ) {
                let path = push_gateway_path(gw.environment_id.as_str(), &["send"]);
                let body = json!({
                    "id": forward_id,
                    "device": &recipient.device,
                    "message": sealed_val,
                });
                let reply = self
                    .call_gateway(&gw, None, HttpMethod::POST, &path, Some(&body), None)
                    .await?;
                match reply {
                    GatewayHttpReply::Ok(resp) => return Ok((resp, service_origin, false)),
                    GatewayHttpReply::Error { error, .. } => {
                        let re_sync = error.as_deref() == Some("device_not_registered");
                        if re_sync {
                            self.store.delete_gateway_synced(&recipient.device);
                        }
                        return Err(if re_sync {
                            PushDeliveryError::DeviceNotRegistered
                        } else {
                            PushDeliveryError::Gateway
                        });
                    }
                    GatewayHttpReply::Unsupported => {}
                }
            }
        }

        // 3. Direct Expo Push.
        let body_str = serde_json::to_string(message)?;
        let resp = self.post_expo("send", &body_str).await?;
        Ok((resp, String::new(), false))
    }

    /// Seals and sends a single push alert and updates its delivery row (`submitted` / `failed` /
    /// `unknown`). Returns `true` if the loop should wake to re-sync gateway registrations.
    pub(crate) async fn send_alert(
        &self,
        recipient: &Recipient,
        delivery_id: &DeliveryId,
        content: &PushContent,
        badge: u32,
    ) -> bool {
        let Ok(envelope) = seal_push_content(
            &recipient.registration,
            recipient.encryption_key.expose_secret(),
            content,
        ) else {
            self.store
                .update_delivery_sent(delivery_id, DeliveryState::Failed, None, None, "");
            return false;
        };
        let message = build_push_message(
            recipient.token.expose_secret(),
            recipient.platform,
            &envelope,
            content,
            badge,
        );
        match self
            .deliver(recipient, &message, &ForwardId::for_delivery(delivery_id))
            .await
        {
            Ok((body, via, _)) => {
                let data = body.get("data");
                let status = data.and_then(|d| d.get("status")).and_then(Value::as_str);
                let ticket_id = data.and_then(|d| d.get("id")).and_then(Value::as_str);
                let detail_err = data
                    .and_then(|d| d.get("details"))
                    .and_then(|d| d.get("error"))
                    .and_then(Value::as_str);
                if status == Some("ok")
                    && let Some(tid) = ticket_id
                {
                    self.store.update_delivery_sent(
                        delivery_id,
                        DeliveryState::Submitted,
                        Some(&ProviderTicket(tid.to_owned())),
                        Some(self.store.now_ms()),
                        &via,
                    );
                } else {
                    self.store.update_delivery_sent(
                        delivery_id,
                        DeliveryState::Failed,
                        None,
                        None,
                        &via,
                    );
                    if detail_err == Some("DeviceNotRegistered") {
                        self.store
                            .remove_token(&recipient.device, recipient.token.expose_secret());
                    }
                }
                false
            }
            Err(err) => {
                self.store.update_delivery_sent(
                    delivery_id,
                    DeliveryState::Unknown,
                    None,
                    None,
                    "",
                );
                matches!(err, PushDeliveryError::DeviceNotRegistered)
            }
        }
    }

    /// Checks Expo Push / Gateway delivery receipts for `submitted` deliveries whose `receipt_due`
    /// has arrived.
    pub(crate) async fn check_receipts(&self) {
        if !self.store.db_exists() {
            return;
        }
        let now = self.store.now_ms();
        let cutoff = now.saturating_sub(PUSH_TTL_SECONDS * 1000);
        let due = self.store.list_due_receipts(cutoff, now);
        if due.is_empty() {
            return;
        }
        let ids: Vec<DeliveryId> = due.iter().map(|d| d.id.clone()).collect();
        self.store
            .postpone_receipts(&ids, now.saturating_add(RECEIPT_RETRY_MS));

        let mut routes: HashMap<(String, Option<DeviceId>), Vec<DueReceipt>> = HashMap::new();
        for item in due {
            let device = item
                .via
                .starts_with(CREDENTIAL_VIA_PREFIX)
                .then(|| item.device.clone());
            let key = (item.via.clone(), device);
            routes.entry(key).or_default().push(item);
        }

        for ((route_key, device), group) in routes {
            let ticket_ids: Vec<&ProviderTicket> = group.iter().map(|d| &d.ticket).collect();
            let body = if let Some(device) = device {
                self.credential_receipts(&route_key, &device, &ticket_ids)
                    .await
            } else if !route_key.is_empty() {
                self.gateway_receipts(&route_key, &ticket_ids).await
            } else {
                let payload = json!({ "ids": ticket_ids }).to_string();
                self.post_expo("getReceipts", &payload).await.ok()
            };
            let Some(resp) = body else {
                continue;
            };
            let Some(data) = resp.get("data").and_then(Value::as_object) else {
                continue;
            };
            for item in group {
                let Some(receipt) = data.get(&item.ticket.0) else {
                    continue;
                };
                let status = receipt.get("status").and_then(Value::as_str);
                let next_state = if status == Some("ok") {
                    DeliveryState::ProviderAccepted
                } else {
                    DeliveryState::Failed
                };
                self.store.update_delivery_state(&item.id, next_state);
                let detail_err = receipt
                    .get("details")
                    .and_then(|d| d.get("error"))
                    .and_then(Value::as_str);
                if detail_err == Some("DeviceNotRegistered") {
                    self.store
                        .remove_token(&item.device, item.token.expose_secret());
                }
            }
        }
    }

    async fn credential_receipts(
        &self,
        via_prefix: &str,
        device: &DeviceId,
        ticket_ids: &[&ProviderTicket],
    ) -> Option<Value> {
        let reg = self.store.registration_any(device)?;
        let (gateway, credential) = self.credential_route(device, &reg)?;
        let expected_via = format!(
            "{CREDENTIAL_VIA_PREFIX}{}",
            gateway.origin().ascii_serialization()
        );
        if expected_via != via_prefix {
            return None;
        }
        let path = push_credential_path(Some("receipts"));
        let body = json!({ "ids": ticket_ids });
        match self
            .call_credential(
                &gateway,
                credential.expose_secret(),
                HttpMethod::POST,
                &path,
                Some(&body),
                None,
            )
            .await
        {
            Ok(GatewayHttpReply::Ok(val)) => Some(val),
            _ => None,
        }
    }

    async fn gateway_receipts(&self, via: &str, ticket_ids: &[&ProviderTicket]) -> Option<Value> {
        let gw = self.active_linked_gateway().await?;
        if gw.service.origin().ascii_serialization() != via {
            return None;
        }
        let path = push_gateway_path(gw.environment_id.as_str(), &["receipts"]);
        let body = json!({ "ids": ticket_ids });
        match self
            .call_gateway(&gw, None, HttpMethod::POST, &path, Some(&body), None)
            .await
        {
            Ok(GatewayHttpReply::Ok(val)) => Some(val),
            _ => None,
        }
    }
}
