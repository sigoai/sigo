//! Push delivery transport: routes sealed Expo messages, receipt checks, gateway registration
//! sync, official push credentials, and Live Activity reports via `sigo-service-client::push`
//! (ADR-0007, SIGO-80, SIGO-81, SIGO-82, SIGO-83, SIGO-862).

use crate::paths::sha256_hex;
use sigo_types::secret::SecretString;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use zeroize::Zeroizing;

use serde_json::{Map, Value, json};
use sigo_service_client::push::{
    DEFAULT_EXPO_ORIGIN, GatewayHttpReply, HttpMethod, PushHttpClient, push_credential_path,
    push_gateway_path, validate_expo_origin, validate_gateway_origin,
};
use sigo_service_client::signing::EnvironmentSigner;
use url::Url;

use crate::agents::inbox::{InboxEntry, InboxGroup, compare_inbox_entries};
use crate::notifications::crypto::{
    LiveActivityBotSummary, LiveActivityFront, MAX_FRONT_PLAINTEXT_BYTES, PUSH_TTL_SECONDS,
    PushContent, build_push_message, done_turn_key, fit_live_activity_front,
    format_bot_live_activity_text, live_activity_associated_data, seal_push_content, seal_with,
};
use crate::notifications::store::{DeliveryState, NotificationsStore, Recipient};
use crate::relay_link::read_environment_snapshot;

pub const CREDENTIAL_VIA_PREFIX: &str = "credential ";
pub const RECEIPT_MIN_WAIT_MS: u64 = 1_000;
pub const RECEIPT_RETRY_MS: u64 = 60_000;
pub const LIVE_ACTIVITY_HEARTBEAT_MS: u64 = 10 * 60 * 1000;
pub const MAX_LIVE_ACTIVITY_INSTALLATIONS: usize = 6;
const UNSUPPORTED_RETRY_MS: u64 = 60 * 60 * 1000;

/// Aggregated Bot task counts for iOS Live Activity (`IOSLockScreen` `scene=bots`, Decision 0053).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BotLiveActivitySummary {
    pub running: u32,
    pub waiting: u32,
    pub front_title: Option<String>,
    pub front_message: Option<String>,
    pub front_since: Option<u64>,
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
}

/// Local calendar date `"YYYY-M-D"` matching JS `localDay(now)`.
pub fn local_day(now_ms: u64) -> String {
    #[cfg(unix)]
    {
        #[allow(deprecated)] // libc::localtime_r requires *const libc::time_t across unix targets.
        let secs = (now_ms / 1000) as libc::time_t;
        // SAFETY: `libc::tm` is a plain C struct where all-zero bytes is valid initial state.
        let mut tm: libc::tm = unsafe { std::mem::zeroed() };
        // SAFETY: `localtime_r` writes into our stack-allocated `tm`.
        let ptr = unsafe { libc::localtime_r(&secs, &mut tm) };
        if !ptr.is_null() {
            return format!("{}-{}-{}", tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday);
        }
    }
    let days = now_ms / 86_400_000;
    format!("utc-{days}")
}

/// Next local midnight in UNIX milliseconds matching JS `nextMidnight(now)`.
pub fn next_midnight_ms(now_ms: u64) -> u64 {
    #[cfg(unix)]
    {
        #[allow(deprecated)] // libc::localtime_r requires *const libc::time_t across unix targets.
        let secs = (now_ms / 1000) as libc::time_t;
        // SAFETY: `libc::tm` is a plain C struct where all-zero bytes is valid initial state.
        let mut tm: libc::tm = unsafe { std::mem::zeroed() };
        // SAFETY: `localtime_r` writes into our stack-allocated `tm`.
        let ptr = unsafe { libc::localtime_r(&secs, &mut tm) };
        if !ptr.is_null() {
            tm.tm_mday += 1;
            tm.tm_hour = 0;
            tm.tm_min = 0;
            tm.tm_sec = 0;
            tm.tm_isdst = -1;
            // SAFETY: `tm` was populated by `localtime_r` and modified with valid calendar fields.
            let next_secs = unsafe { libc::mktime(&mut tm) };
            if next_secs > 0 {
                return (next_secs as u64).saturating_mul(1000);
            }
        }
    }
    let day_ms = 86_400_000u64;
    ((now_ms / day_ms) + 1).saturating_mul(day_ms)
}

#[derive(Debug, Clone)]
struct LinkedGateway {
    environment_id: String,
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

pub struct PushTransportConfig {
    pub state_dir: PathBuf,
    pub expo_origin: Url,
    pub expo_access_token: Option<SecretString>,
    /// True when `SIGO_EXPO_PUSH_ORIGIN` or `SIGO_EXPO_ACCESS_TOKEN` explicitly forces direct Expo.
    pub direct_expo: bool,
}

impl PushTransportConfig {
    pub fn from_env(state_dir: PathBuf) -> Self {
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
            .unwrap_or_else(|| {
                Url::parse(DEFAULT_EXPO_ORIGIN).expect("default Expo origin is valid")
            });
        Self {
            state_dir,
            expo_origin,
            expo_access_token: env_token,
            direct_expo,
        }
    }
}

pub struct PushTransport {
    config: PushTransportConfig,
    http: PushHttpClient,
    store: Arc<NotificationsStore>,
    memory: Mutex<TransportMemory>,
}

impl PushTransport {
    pub fn new(
        config: PushTransportConfig,
        store: Arc<NotificationsStore>,
    ) -> Result<Self, String> {
        let http = PushHttpClient::new().map_err(|err| err.to_string())?;
        Ok(Self {
            config,
            http,
            store,
            memory: Mutex::new(TransportMemory::default()),
        })
    }

    pub fn gateway_credentials_enabled(&self) -> bool {
        !self.config.direct_expo
    }

    pub fn has_reported_live_activity(&self) -> bool {
        let mem = self.memory.lock().expect("transport memory lock");
        mem.live_activity_reported.is_some() || !mem.credential_live_activity.is_empty()
    }

    fn supports_origin(&self, origin: &str) -> bool {
        let mem = self.memory.lock().expect("transport memory lock");
        mem.unsupported
            .get(origin)
            .is_none_or(|&until| until <= now_unix_ms())
    }

    fn mark_unsupported(&self, origin: &str) {
        let mut mem = self.memory.lock().expect("transport memory lock");
        mem.unsupported.insert(
            origin.to_owned(),
            now_unix_ms().saturating_add(UNSUPPORTED_RETRY_MS),
        );
    }

    fn linked_gateway(&self) -> Option<LinkedGateway> {
        if self.config.direct_expo {
            return None;
        }
        let snapshot = read_environment_snapshot(&self.config.state_dir).ok()??;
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

    fn active_linked_gateway(&self) -> Option<LinkedGateway> {
        let gw = self.linked_gateway()?;
        let origin = gw.service.origin().ascii_serialization();
        self.supports_origin(&origin).then_some(gw)
    }

    fn credential_route(&self, device: &str, registration: &str) -> Option<(Url, SecretString)> {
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
    ) -> Result<GatewayHttpReply, String> {
        let body_str = body
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| e.to_string())?;
        let reply = self
            .http
            .request_gateway_credential(
                gateway,
                credential,
                method,
                path,
                body_str.as_deref(),
                timeout,
            )
            .await
            .map_err(|err| err.to_string())?;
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
    ) -> Result<GatewayHttpReply, String> {
        let target = service_override.unwrap_or(&gw.service);
        let body_str = body
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| e.to_string())?;
        let reply = self
            .http
            .request_gateway_signed(
                target,
                &gw.signer,
                method,
                path,
                body_str.as_deref(),
                timeout,
            )
            .await
            .map_err(|err| err.to_string())?;
        if matches!(reply, GatewayHttpReply::Unsupported) {
            self.mark_unsupported(&target.origin().ascii_serialization());
        }
        Ok(reply)
    }

    fn forget_credential(&self, credential: &str) {
        self.store.delete_gateway_credential(credential);
        let mut mem = self.memory.lock().expect("transport memory lock");
        mem.credential_live_activity
            .remove(&sha256_hex(credential.as_bytes()));
    }

    /// Syncs trusted device push tokens to the linked Service push gateway and deletes revoked or
    /// invalidated devices.
    pub async fn sync_gateway(&self, trusted: &HashSet<String>) {
        if self.config.direct_expo || !self.store.db_exists() {
            return;
        }
        let Some(gw) = self.linked_gateway() else {
            return;
        };
        let active_service = self.active_linked_gateway().map(|g| g.service);
        let active_origin = active_service
            .as_ref()
            .map(|u| u.origin().ascii_serialization());

        let desired: HashMap<String, (SecretString, crate::notifications::crypto::PushPlatform)> =
            self.store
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
                let path = push_gateway_path(&gw.environment_id, &["registrations", &row.device]);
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
                        GatewayHttpReply::Ok(_) | GatewayHttpReply::Unsupported => true,
                        GatewayHttpReply::Error { status: 401, .. } => true,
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
            let path = push_gateway_path(&gw.environment_id, &["registrations", &device]);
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
    pub async fn sync_credentials(&self, trusted: &HashSet<String>) {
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
            if row.current && active_reg.as_deref() == Some(row.registration.as_str()) {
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
    pub async fn deliver(
        &self,
        recipient: &Recipient,
        message: &Value,
        forward_id: &str,
    ) -> Result<(Value, String, bool), String> {
        let mut sealed = match message {
            Value::Object(map) => map.clone(),
            _ => return Err("invalid push message".to_owned()),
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
                    return Err(format!("Push gateway request failed ({code})."));
                }
                GatewayHttpReply::Error {
                    error: None,
                    status,
                } => {
                    return Err(format!("Push gateway request failed ({status})."));
                }
                _ => {}
            }
        }

        // 2. Linked Service push gateway if synced.
        if let Some(gw) = self.active_linked_gateway() {
            let service_origin = gw.service.origin().ascii_serialization();
            if self.store.is_gateway_synced(
                &recipient.device,
                &service_origin,
                recipient.token.expose_secret(),
            ) {
                let path = push_gateway_path(&gw.environment_id, &["send"]);
                let body = json!({
                    "id": forward_id,
                    "device": recipient.device,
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
                            "device_not_registered".to_owned()
                        } else {
                            "Push gateway request failed.".to_owned()
                        });
                    }
                    GatewayHttpReply::Unsupported => {}
                }
            }
        }

        // 3. Direct Expo Push.
        let body_str = serde_json::to_string(message).map_err(|e| e.to_string())?;
        let resp = self
            .http
            .post_expo(
                &self.config.expo_origin,
                self.config
                    .expo_access_token
                    .as_ref()
                    .map(SecretString::expose_secret),
                "send",
                &body_str,
            )
            .await
            .map_err(|err| err.to_string())?;
        Ok((resp, String::new(), false))
    }

    /// Seals and sends a single push alert and updates its delivery row (`submitted` / `failed` /
    /// `unknown`). Returns `true` if the loop should wake to re-sync gateway registrations.
    pub async fn send_alert(
        &self,
        recipient: &Recipient,
        delivery_id: &str,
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
        match self.deliver(recipient, &message, delivery_id).await {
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
                        Some(tid),
                        Some(now_unix_ms()),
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
                err == "device_not_registered"
            }
        }
    }

    /// Checks Expo Push / Gateway delivery receipts for `submitted` deliveries whose `receipt_due`
    /// has arrived.
    pub async fn check_receipts(&self) {
        if !self.store.db_exists() {
            return;
        }
        let now = now_unix_ms();
        let cutoff = now.saturating_sub(PUSH_TTL_SECONDS * 1000);
        let due = self.store.list_due_receipts(cutoff, now);
        if due.is_empty() {
            return;
        }
        let ids: Vec<String> = due.iter().map(|d| d.id.clone()).collect();
        self.store
            .postpone_receipts(&ids, now.saturating_add(RECEIPT_RETRY_MS));

        let mut routes: HashMap<String, Vec<crate::notifications::store::DueReceipt>> =
            HashMap::new();
        for item in due {
            let key = if item.via.starts_with(CREDENTIAL_VIA_PREFIX) {
                format!("{}\n{}", item.via, item.device)
            } else {
                item.via.clone()
            };
            routes.entry(key).or_default().push(item);
        }

        for (route_key, group) in routes {
            let ticket_ids: Vec<&str> = group.iter().map(|d| d.ticket.as_str()).collect();
            let body = if route_key.starts_with(CREDENTIAL_VIA_PREFIX) {
                let via_prefix = route_key.split('\n').next().unwrap_or("");
                let device = group.first().map(|d| d.device.as_str()).unwrap_or("");
                self.credential_receipts(via_prefix, device, &ticket_ids)
                    .await
            } else if !route_key.is_empty() {
                self.gateway_receipts(&route_key, &ticket_ids).await
            } else {
                let payload = json!({ "ids": ticket_ids }).to_string();
                self.http
                    .post_expo(
                        &self.config.expo_origin,
                        self.config
                            .expo_access_token
                            .as_ref()
                            .map(SecretString::expose_secret),
                        "getReceipts",
                        &payload,
                    )
                    .await
                    .ok()
            };
            let Some(resp) = body else {
                continue;
            };
            let Some(data) = resp.get("data").and_then(Value::as_object) else {
                continue;
            };
            for item in group {
                let Some(receipt) = data.get(&item.ticket) else {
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
        device: &str,
        ticket_ids: &[&str],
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

    async fn gateway_receipts(&self, via: &str, ticket_ids: &[&str]) -> Option<Value> {
        let gw = self.active_linked_gateway()?;
        if gw.service.origin().ascii_serialization() != via {
            return None;
        }
        let path = push_gateway_path(&gw.environment_id, &["receipts"]);
        let body = json!({ "ids": ticket_ids });
        match self
            .call_gateway(&gw, None, HttpMethod::POST, &path, Some(&body), None)
            .await
        {
            Ok(GatewayHttpReply::Ok(val)) => Some(val),
            _ => None,
        }
    }

    /// Reports Live Activity counts and per-installation sealed front items to the linked gateway
    /// and/or credentialed official gateways. Unchanged payloads only re-report on heartbeat.
    pub async fn report_live_activity(
        &self,
        entries: &[InboxEntry],
        trusted: &HashSet<String>,
        bot_summary: Option<&BotLiveActivitySummary>,
    ) {
        if self.config.direct_expo || !self.store.db_exists() {
            return;
        }
        let linked = self.linked_gateway();
        let active_gw = self.active_linked_gateway();
        if linked.is_none() {
            return;
        }

        let now = now_unix_ms();
        let visible: Vec<&InboxEntry> = entries.iter().filter(|e| !e.mark.muted).collect();
        let today = local_day(now);
        let done_keys: Vec<String> = visible
            .iter()
            .filter(|e| e.state == Some(crate::agents::inbox::AgentState::Done))
            .map(|e| done_turn_key(&e.reference, e.created_at, e.turn))
            .collect();
        let done_today = self.store.record_done_turns_and_count(&today, &done_keys);

        let mut waiting: Vec<&InboxEntry> = visible
            .iter()
            .copied()
            .filter(|e| e.group == InboxGroup::Attention && e.mark.snoozed_until.is_none())
            .collect();
        waiting.sort_by(|a, b| compare_inbox_entries(a, b));

        let bot_running = bot_summary.map_or(0, |b| b.running);
        let bot_waiting = bot_summary.map_or(0, |b| b.waiting);
        let has_bots = bot_running > 0 || bot_waiting > 0;
        let working_count = visible
            .iter()
            .filter(|e| e.group == InboxGroup::Active)
            .count() as u32;

        let counts = json!({
            "waiting": (waiting.len() as u32).saturating_add(bot_waiting).min(9999),
            "working": working_count.saturating_add(bot_running).min(9999),
            "doneToday": done_today.min(9999),
        });

        let first = waiting.first().copied();
        let base_front = if let Some(entry) = first {
            Some(LiveActivityFront {
                title: entry.title.clone(),
                message: entry.message.clone(),
                bots: has_bots.then_some(LiveActivityBotSummary {
                    running: bot_running,
                    waiting: bot_waiting,
                }),
            })
        } else if has_bots {
            Some(LiveActivityFront {
                title: bot_summary
                    .and_then(|b| b.front_title.clone())
                    .unwrap_or_else(|| "Bots".to_owned()),
                message: Some(
                    bot_summary
                        .and_then(|b| b.front_message.clone())
                        .unwrap_or_else(|| format_bot_live_activity_text(bot_running, bot_waiting)),
                ),
                bots: Some(LiveActivityBotSummary {
                    running: bot_running,
                    waiting: bot_waiting,
                }),
            })
        } else {
            None
        };
        let front = base_front.map(|f| fit_live_activity_front(f, MAX_FRONT_PLAINTEXT_BYTES));
        let front_since = first
            .and_then(|e| e.since)
            .or_else(|| bot_summary.and_then(|b| b.front_since))
            .unwrap_or(if has_bots { now } else { 0 });

        let keys = self
            .store
            .list_live_activity_keys(trusted, MAX_LIVE_ACTIVITY_INSTALLATIONS);

        let build_report = |only_installation: Option<&str>| -> Value {
            let front_val = match &front {
                Some(f) => {
                    let front_json = serde_json::to_string(f).unwrap_or_default();
                    let mut sealed_map = Map::new();
                    for row in &keys {
                        if let Some(only) = only_installation
                            && row.installation != only
                        {
                            continue;
                        }
                        if let Ok(ct) = seal_with(
                            row.key.expose_secret(),
                            &live_activity_associated_data(&row.installation),
                            &front_json,
                        ) {
                            sealed_map.insert(row.installation.clone(), Value::String(ct));
                        }
                    }
                    json!({ "since": front_since, "sealed": Value::Object(sealed_map) })
                }
                None => Value::Null,
            };
            json!({ "counts": counts, "front": front_val })
        };

        let base_sig =
            serde_json::to_string(&json!([counts, front_since, front])).unwrap_or_default();

        // Credentialed Live Activity reports (one per credentialed phone).
        for row in &keys {
            let Some((gateway, credential)) = self.credential_route(&row.device, &row.registration)
            else {
                continue;
            };
            let gw_origin = gateway.origin().ascii_serialization();
            let credential_digest = sha256_hex(credential.expose_secret().as_bytes());
            let own_sig = format!("{base_sig}\n{}", row.installation);
            let skip = {
                let mem = self.memory.lock().expect("transport memory lock");
                mem.credential_live_activity
                    .get(&credential_digest)
                    .map(|report| &report.state)
                    .is_some_and(|r| {
                        r.origin == gw_origin
                            && r.signature == own_sig
                            && now.saturating_sub(r.at) < LIVE_ACTIVITY_HEARTBEAT_MS
                    })
            };
            if skip {
                continue;
            }
            let body = build_report(Some(&row.installation));
            let path = push_credential_path(Some("live-activity"));
            let ok = matches!(
                self.call_credential(
                    &gateway,
                    credential.expose_secret(),
                    HttpMethod::PUT,
                    &path,
                    Some(&body),
                    None
                )
                .await,
                Ok(GatewayHttpReply::Ok(_))
            );
            let mut mem = self.memory.lock().expect("transport memory lock");
            if ok {
                mem.credential_live_activity.insert(
                    credential_digest,
                    CredentialReport {
                        credential,
                        state: ReportedState {
                            origin: gw_origin,
                            signature: own_sig,
                            at: now,
                        },
                    },
                );
            } else {
                mem.credential_live_activity.remove(&credential_digest);
            }
        }

        // Linked Service gateway Live Activity report.
        let Some(gw) = active_gw else {
            return;
        };
        let service_origin = gw.service.origin().ascii_serialization();
        let keys_sig: Vec<(&str, &str, &str, &str)> = keys
            .iter()
            .map(|k| {
                (
                    k.device.as_str(),
                    k.installation.as_str(),
                    k.key.expose_secret(),
                    k.registration.as_str(),
                )
            })
            .collect();
        // Keep only a digest, because the signature input includes the display keys.
        let full_sig = sha256_hex(
            Zeroizing::new(
                serde_json::to_string(&(&counts, front_since, &front, &keys_sig))
                    .unwrap_or_default(),
            )
            .as_bytes(),
        );
        let skip = {
            let mem = self.memory.lock().expect("transport memory lock");
            mem.live_activity_reported.as_ref().is_some_and(|r| {
                r.origin == service_origin
                    && r.signature == full_sig
                    && now.saturating_sub(r.at) < LIVE_ACTIVITY_HEARTBEAT_MS
            })
        };
        if skip {
            return;
        }
        let body = build_report(None);
        let path = push_gateway_path(&gw.environment_id, &["live-activity"]);
        let ok = matches!(
            self.call_gateway(&gw, None, HttpMethod::PUT, &path, Some(&body), None)
                .await,
            Ok(GatewayHttpReply::Ok(_))
        );
        let mut mem = self.memory.lock().expect("transport memory lock");
        mem.live_activity_reported = ok.then_some(ReportedState {
            origin: service_origin,
            signature: full_sig,
            at: now,
        });
    }

    /// Earliest Live Activity heartbeat timestamp (if any Live Activity report is active).
    pub fn next_live_activity_wake_ms(&self) -> Option<u64> {
        let mem = self.memory.lock().expect("transport memory lock");
        let mut next: Option<u64> = None;
        if let Some(ref reported) = mem.live_activity_reported {
            let at = reported.at.saturating_add(LIVE_ACTIVITY_HEARTBEAT_MS);
            next = Some(next.map_or(at, |prev| prev.min(at)));
        }
        for reported in mem.credential_live_activity.values() {
            let at = reported.state.at.saturating_add(LIVE_ACTIVITY_HEARTBEAT_MS);
            next = Some(next.map_or(at, |prev| prev.min(at)));
        }
        next.map(|heartbeat| heartbeat.min(next_midnight_ms(now_unix_ms())))
    }

    /// Clears Live Activity reports from gateways on daemon shutdown (best-effort, 2 s timeout).
    pub async fn retire_live_activity(&self) {
        let (service_reported, cred_reported) = {
            let mut mem = self.memory.lock().expect("transport memory lock");
            (
                mem.live_activity_reported.take(),
                std::mem::take(&mut mem.credential_live_activity),
            )
        };
        let timeout = Some(Duration::from_secs(2));
        for CredentialReport { credential, state } in cred_reported.into_values() {
            if let Ok(gateway) = Url::parse(&state.origin) {
                let path = push_credential_path(Some("live-activity"));
                let _ = self
                    .http
                    .request_gateway_credential(
                        &gateway,
                        credential.expose_secret(),
                        HttpMethod::DELETE,
                        &path,
                        None,
                        timeout,
                    )
                    .await;
            }
        }
        if let Some(state) = service_reported
            && let Some(gw) = self.linked_gateway()
            && let Ok(service_url) = Url::parse(&state.origin)
        {
            let path = push_gateway_path(&gw.environment_id, &["live-activity"]);
            let _ = self
                .call_gateway(
                    &gw,
                    Some(&service_url),
                    HttpMethod::DELETE,
                    &path,
                    None,
                    timeout,
                )
                .await;
        }
    }
}
