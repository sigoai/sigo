//! Central Access authority handle: SQLite persistence, revocation watch/events, and grant flow.

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use sigo_channel::limits::POINT_SIZE;
use sigo_service_client::environments::EnvironmentLinkStatusRequest;
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_types::id::{AccountId, DeviceId, EnvironmentId};
use sigo_types::secret::SecretString;
use sigo_types::time::{Clock, SystemClock, UnixMs};
use tokio::sync::{broadcast, watch as tokio_watch};

use crate::config::Config;
use crate::grant::{
    GrantExpectation, ServiceJwksCache, ValidatedDeviceLabel, add_device_verification_code,
    device_jwk_from_point, opens_commitment, parse_grant_kid, verification_code,
    verify_bootstrap_grant,
};
use crate::model::{
    AccessError, AccessEvent, ApprovalPollStatus, DeviceTrust, GrantLink, GrantRedemptionOutcome,
    IssuedAddDeviceCode, TicketRedemptionOutcome, TrustedDevice,
};
use crate::ports::EnvironmentPort;
use crate::store::AccessStore;
use crate::watch::{AccessRevocationWatch, DeviceSessionWatch};

const LINK_CHECK_TIMEOUT: Duration = Duration::from_secs(10);
const NOTICE_SHORT_ID_LEN: usize = 12;

/// Parameters for redeeming a BootstrapGrant JWT on an authenticated Relay channel.
pub struct ChannelGrantRedemption<'a> {
    pub device_id: &'a DeviceId,
    pub device_public_key: &'a [u8; POINT_SIZE],
    pub environment_key_b64u: &'a str,
    pub challenge: &'a str,
    pub commitment: &'a str,
    pub grant_jwt: &'a str,
    pub nonce: &'a str,
    pub label: Option<&'a ValidatedDeviceLabel>,
}

#[derive(Debug, Clone)]
pub enum ChannelGrantResult {
    Trusted,
    Pending {
        receipt: SecretString,
        expires_at_ms: i64,
    },
    InvalidGrant,
    DeviceRevoked,
    ServiceUnavailable,
}

/// What a person decided about a device that waits for approval.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalDecision<'a> {
    /// Approves only the request whose code the person compared.
    Approve {
        code: &'a str,
        expires_at: UnixMs,
    },
    Deny,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalDecisionResult {
    Decided,
    SessionRequired,
    UnknownRequest,
    ServiceUnavailable,
}

/// Central Access authority. Cheap to clone; all state is shared behind `Arc`.
#[derive(Clone)]
pub struct AccessManager {
    store: AccessStore,
    watch: AccessRevocationWatch,
    jwks: ServiceJwksCache,
    revocation_tx: Arc<tokio_watch::Sender<u64>>,
    event_tx: broadcast::Sender<AccessEvent>,
    environment: Arc<dyn EnvironmentPort>,
}

impl AccessManager {
    pub fn new(config: Config, environment: Arc<dyn EnvironmentPort>) -> Self {
        let (revocation_tx, _) = tokio_watch::channel(0u64);
        let (event_tx, _) = broadcast::channel(64);
        Self {
            store: AccessStore::new(config.state_dir, config.clock),
            watch: AccessRevocationWatch::new(),
            jwks: ServiceJwksCache::new(),
            revocation_tx: Arc::new(revocation_tx),
            event_tx,
            environment,
        }
    }

    /// Canonical `sigo-store` schema plan for `access.sqlite`.
    pub const fn schema_plan() -> &'static sigo_store::SchemaPlan {
        crate::store::schema_plan()
    }

    /// Cleans up legacy local-pairing rows on startup without creating a fresh database.
    pub fn migrate_legacy_if_existing(&self) {
        self.store.migrate_legacy_if_existing();
    }

    pub(crate) fn store(&self) -> &AccessStore {
        &self.store
    }

    pub(crate) fn environment(&self) -> &Arc<dyn EnvironmentPort> {
        &self.environment
    }

    /// Subscribes to monotonic device-revocation ticks so downstream modules wake immediately.
    pub fn subscribe_revocations(&self) -> tokio_watch::Receiver<u64> {
        self.revocation_tx.subscribe()
    }

    /// Subscribes to cross-context Access events such as `DeviceRevoked`.
    pub fn subscribe_events(&self) -> broadcast::Receiver<AccessEvent> {
        self.event_tx.subscribe()
    }

    /// Returns currently trusted device IDs from `access.sqlite` without creating the database.
    pub async fn trusted_device_ids(&self) -> Vec<DeviceId> {
        let store = self.store.clone();
        sigo_store::store::run_sqlite_async(move || {
            store.list_devices().into_iter().map(|d| d.id).collect()
        })
        .await
        .unwrap_or_default()
    }

    /// Returns currently trusted devices from `access.sqlite` without creating the database.
    pub fn list_trusted_devices(&self) -> Vec<TrustedDevice> {
        self.store.list_devices()
    }

    pub fn is_trusted(&self, device_id: &DeviceId) -> bool {
        self.store.is_trusted(device_id)
    }

    pub async fn is_trusted_async(&self, device_id: &DeviceId) -> bool {
        let store = self.store.clone();
        let device_id = device_id.clone();
        sigo_store::store::run_sqlite_async(move || store.is_trusted(&device_id))
            .await
            .unwrap_or(false)
    }

    pub async fn device_name(&self, device_id: &DeviceId) -> Option<String> {
        let store = self.store.clone();
        let device_id = device_id.clone();
        sigo_store::store::run_sqlite_async(move || {
            store
                .list_devices()
                .into_iter()
                .find(|d| d.id == device_id)?
                .name
        })
        .await
        .ok()
        .flatten()
    }

    /// Subscribes a live session or stream for `device_id` to immediate revocation notifications.
    ///
    /// If `device_id` is not currently trusted in `access.sqlite`, returns a pre-triggered watch
    /// whose `is_revoked()` is immediately `true`.
    pub fn watch_device(&self, device_id: &DeviceId) -> DeviceSessionWatch {
        if !self.store.is_trusted(device_id) {
            return self.watch.already_revoked(device_id);
        }
        let guard = self.watch.watch_device(device_id);
        if !self.store.is_trusted(device_id) {
            self.watch.notify_revoked(device_id);
        }
        guard
    }

    pub async fn watch_device_async(
        &self,
        device_id: &DeviceId,
    ) -> Result<DeviceSessionWatch, AccessError> {
        let access = self.clone();
        let device_id = device_id.clone();
        Ok(sigo_store::store::run_sqlite_async(move || access.watch_device(&device_id)).await?)
    }

    pub fn online_device_ids(&self) -> HashSet<DeviceId> {
        self.watch.online_device_ids()
    }

    pub fn check_device_trust(&self, device_id: &DeviceId) -> DeviceTrust {
        self.store.check_device_trust(device_id)
    }

    /// Enrollment timestamp for a trusted device row (`None` if no row exists).
    pub async fn device_enrollment(&self, device_id: &DeviceId) -> Option<Option<UnixMs>> {
        let store = self.store.clone();
        let device_id = device_id.clone();
        sigo_store::store::run_sqlite_async(move || {
            store.device_enrollment(&device_id).map(|stamp| stamp.0)
        })
        .await
        .ok()
        .flatten()
    }

    /// Issues a fresh single-use Add-device code for this Environment.
    pub async fn issue_add_device_code(&self) -> Result<IssuedAddDeviceCode, AccessError> {
        let link = self.current_ticket_link().await;
        let store = self.store.clone();
        sigo_store::store::run_sqlite_async(move || store.issue_ticket(link.as_ref())).await?
    }

    pub async fn redeem_channel_ticket(
        &self,
        device_id: &DeviceId,
        code: &str,
        label: Option<&ValidatedDeviceLabel>,
    ) -> TicketRedemptionOutcome {
        let link = self.current_ticket_link().await;
        let store = self.store.clone();
        let device_id = device_id.clone();
        let code = code.to_owned();
        let label = label.cloned();
        sigo_store::store::run_sqlite_async(move || {
            store.redeem_ticket(&code, &device_id, label.as_ref(), link.as_ref(), None)
        })
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or(TicketRedemptionOutcome::Invalid)
    }

    async fn current_ticket_link(&self) -> Option<GrantLink> {
        self.environment
            .active_link()
            .await
            .map(|linked| GrantLink {
                service: linked.service_origin,
                account_id: linked.account_id,
                generation: None,
            })
    }

    pub(crate) async fn enroll_channel_ticket(
        &self,
        device_id: &DeviceId,
        public_key: &[u8; POINT_SIZE],
        environment_key: &str,
        ticket: &str,
        label: Option<&ValidatedDeviceLabel>,
    ) -> Result<TicketRedemptionOutcome, AccessError> {
        let Some(link) = self.current_ticket_link().await else {
            return Ok(TicketRedemptionOutcome::Invalid);
        };
        let code = add_device_verification_code(
            environment_key,
            &device_jwk_from_point(public_key),
            ticket,
        );
        let store = self.store.clone();
        let device_id = device_id.clone();
        let ticket = ticket.to_owned();
        let label = label.cloned();
        let outcome = sigo_store::store::run_sqlite_async(move || {
            store.redeem_ticket(
                &ticket,
                &device_id,
                label.as_ref(),
                Some(&link),
                Some(&code),
            )
        })
        .await??;
        if let TicketRedemptionOutcome::Pending {
            request,
            created: true,
        } = &outcome
        {
            emit_stdout_notice(&approval_request_notice(request));
        }
        Ok(outcome)
    }

    /// Revokes `device_id` (trusted or not), tears down active sessions/streams, and emits
    /// `DeviceRevoked` for other database owners.
    pub fn revoke_device(&self, device_id: &DeviceId) -> Result<bool, AccessError> {
        let removed = self.store.revoke_device(device_id)?;
        self.after_revoked(device_id);
        Ok(removed)
    }

    /// Ends the trust of a device that signs itself out, as `revoke_device` does, without keeping it
    /// out: adding it again needs what a new device needs.
    pub(crate) fn sign_out_device(&self, device_id: &DeviceId) -> Result<bool, AccessError> {
        let removed = self.store.sign_out_device(device_id)?;
        self.after_revoked(device_id);
        Ok(removed)
    }

    /// Revokes `device_id` ONLY if it is currently a trusted device (Local owner semantics).
    pub fn revoke_known_device(&self, device_id: &DeviceId) -> Result<bool, AccessError> {
        let removed = self.store.revoke_known_device(device_id)?;
        if removed {
            self.after_revoked(device_id);
        }
        Ok(removed)
    }

    fn after_revoked(&self, device_id: &DeviceId) {
        self.watch.notify_revoked(device_id);
        let next = self.revocation_tx.borrow().wrapping_add(1);
        let _ = self.revocation_tx.send(next);
        let _ = self
            .event_tx
            .send(AccessEvent::DeviceRevoked(device_id.clone()));
    }

    /// Redeems a BootstrapGrant JWT bound to an authenticated Relay channel's device key,
    /// Flight 1 commitment, and responder challenge.
    pub async fn redeem_channel_grant(
        &self,
        redemption: ChannelGrantRedemption<'_>,
    ) -> ChannelGrantResult {
        let ChannelGrantRedemption {
            device_id,
            device_public_key,
            environment_key_b64u,
            challenge,
            commitment,
            grant_jwt,
            nonce,
            label,
        } = redemption;
        let device_jwk = device_jwk_from_point(device_public_key);
        if !opens_commitment(commitment, &device_jwk, nonce) {
            return ChannelGrantResult::InvalidGrant;
        }
        let Some(linked) = self.environment.active_link().await else {
            return ChannelGrantResult::InvalidGrant;
        };
        let Some(kid) = parse_grant_kid(grant_jwt) else {
            return ChannelGrantResult::InvalidGrant;
        };
        let signing_key = match self.jwks.signing_key(&linked.service_origin, &kid).await {
            Ok(Some(key)) => key,
            Ok(None) => return ChannelGrantResult::InvalidGrant,
            Err(_) => return ChannelGrantResult::ServiceUnavailable,
        };
        let now = SystemClock.now().0;
        let expected = GrantExpectation {
            issuer: &linked.service_origin,
            account_id: &linked.account_id,
            environment_id: &linked.environment_id,
            now_secs: now / 1000,
        };
        let Some(accepted) =
            verify_bootstrap_grant(grant_jwt, &signing_key, &device_jwk, &expected)
        else {
            return ChannelGrantResult::InvalidGrant;
        };

        let code = verification_code(environment_key_b64u, &device_jwk, challenge, nonce);
        let link = GrantLink {
            service: linked.service_origin.clone(),
            account_id: linked.account_id.clone(),
            generation: accepted.generation.clone(),
        };

        match self.check_grant_link(&linked.environment_id, &link).await {
            Ok(true) => {}
            Ok(false) => return ChannelGrantResult::InvalidGrant,
            Err(()) => return ChannelGrantResult::ServiceUnavailable,
        }

        if accepted.expires_at.0 <= SystemClock.now().0
            || !self
                .matches_linked_account(&link.service, &link.account_id)
                .await
        {
            return ChannelGrantResult::InvalidGrant;
        }

        let store = self.store.clone();
        let device = device_id.clone();
        let stored_label = label.cloned();
        let Ok(outcome) = sigo_store::store::run_sqlite_async(move || {
            store.redeem_grant(&accepted, &link, &device, stored_label.as_ref(), &code)
        })
        .await
        else {
            return ChannelGrantResult::ServiceUnavailable;
        };
        match outcome {
            Ok(GrantRedemptionOutcome::Trusted { new_device }) => {
                if new_device {
                    emit_stdout_notice(&new_device_notice(device_id, label));
                }
                ChannelGrantResult::Trusted
            }
            Ok(GrantRedemptionOutcome::Pending { receipt, request }) => {
                emit_stdout_notice(&approval_request_notice(&request));
                ChannelGrantResult::Pending {
                    receipt,
                    expires_at_ms: request.expires_at.0,
                }
            }
            Ok(GrantRedemptionOutcome::Replayed) | Err(_) => ChannelGrantResult::InvalidGrant,
            Ok(GrantRedemptionOutcome::Revoked) => ChannelGrantResult::DeviceRevoked,
        }
    }

    /// Trusted-device approval or denial of a pending approval request.
    pub async fn decide_channel_approval(
        &self,
        acting_device_id: &DeviceId,
        target_device_id: &DeviceId,
        decision: ApprovalDecision<'_>,
    ) -> ApprovalDecisionResult {
        let store = self.store.clone();
        let target = target_device_id.clone();
        let ApprovalDecision::Approve { code, expires_at } = decision else {
            return match sigo_store::store::run_sqlite_async(move || store.deny(&target)).await {
                Ok(Ok(true)) => ApprovalDecisionResult::Decided,
                _ => ApprovalDecisionResult::UnknownRequest,
            };
        };
        let Ok(Some(pending)) =
            sigo_store::store::run_sqlite_async(move || store.pending_approval_link(&target)).await
        else {
            return ApprovalDecisionResult::UnknownRequest;
        };
        // The device may have asked again since the person compared its code.
        if pending.code != code || pending.expires_at != expires_at {
            return ApprovalDecisionResult::UnknownRequest;
        }
        let Some(linked) = self.environment.active_link().await else {
            return ApprovalDecisionResult::UnknownRequest;
        };
        let link = pending.link.unwrap_or_else(|| GrantLink {
            service: linked.service_origin.clone(),
            account_id: linked.account_id.clone(),
            generation: None,
        });
        if !self
            .matches_linked_account(&link.service, &link.account_id)
            .await
        {
            return ApprovalDecisionResult::UnknownRequest;
        }
        match self.check_grant_link(&linked.environment_id, &link).await {
            Ok(true) => {}
            Ok(false) => return ApprovalDecisionResult::UnknownRequest,
            Err(()) => return ApprovalDecisionResult::ServiceUnavailable,
        }
        if !self
            .matches_linked_account(&link.service, &link.account_id)
            .await
        {
            return ApprovalDecisionResult::UnknownRequest;
        }
        let store = self.store.clone();
        let acting = acting_device_id.clone();
        let target = target_device_id.clone();
        sigo_store::store::run_sqlite_async(move || {
            if !store.is_trusted(&acting) {
                return ApprovalDecisionResult::SessionRequired;
            }
            match store.approve(&target, Some(&pending.receipt_digest)) {
                Ok(true) => ApprovalDecisionResult::Decided,
                _ => ApprovalDecisionResult::UnknownRequest,
            }
        })
        .await
        .unwrap_or(ApprovalDecisionResult::ServiceUnavailable)
    }

    /// Reads the Environment identity public key (87-char base64url) through the environment port.
    pub async fn environment_public_key_b64u(&self) -> Option<String> {
        self.environment.environment_public_key_b64u().await
    }

    /// Computes the canonical 43-char base64url Environment public key fingerprint matching
    /// TS `environmentKeyFingerprint(identity.publicKey, sha256)`.
    pub async fn environment_key_fingerprint_b64u(
        &self,
        fallback_environment_id: &EnvironmentId,
    ) -> String {
        use base64::Engine;
        use base64::engine::general_purpose::URL_SAFE_NO_PAD;
        use sha2::{Digest, Sha256};

        let digest = if let Some(pin) = self.environment_public_key_b64u().await {
            let raw = URL_SAFE_NO_PAD
                .decode(pin.as_bytes())
                .unwrap_or_else(|_| pin.into_bytes());
            Sha256::digest(&raw)
        } else {
            Sha256::digest(fallback_environment_id.as_str().as_bytes())
        };
        URL_SAFE_NO_PAD.encode(digest)
    }

    pub(crate) async fn matches_linked_account(
        &self,
        service: &str,
        account_id: &AccountId,
    ) -> bool {
        self.environment
            .active_link()
            .await
            .is_some_and(|link| link.service_origin == service && &link.account_id == account_id)
    }

    pub(crate) async fn check_grant_link(
        &self,
        environment_id: &EnvironmentId,
        link: &GrantLink,
    ) -> Result<bool, ()> {
        let origin = ServiceOrigin::parse(&link.service).map_err(|_| ())?;
        let client = ServiceClient::with_timeout(origin, LINK_CHECK_TIMEOUT).map_err(|_| ())?;
        let req = EnvironmentLinkStatusRequest {
            environment_id: environment_id.to_string(),
            account_id: link.account_id.to_string(),
            include_active: Some(true),
            public_key: None,
        };
        let status = client.environment_link_status(&req).await.map_err(|_| ())?;
        if !status.linked {
            return Ok(false);
        }
        match status.active {
            None => Ok(link.generation.is_none()),
            Some(active) => {
                Ok(active && link.generation.is_some() && status.generation == link.generation)
            }
        }
    }

    /// Polls a pending approval receipt (used by tests through the facade).
    pub fn approval_status(&self, receipt: &str) -> ApprovalPollStatus {
        self.store.approval_status(receipt)
    }
}

fn emit_stdout_notice(notice: &str) {
    use std::io::Write;
    let mut out = std::io::stdout();
    let _ = writeln!(out, "{notice}");
    let _ = out.flush();
}

fn notice_short_id(device_id: &DeviceId) -> &str {
    let id = device_id.as_str();
    &id[..id.len().min(NOTICE_SHORT_ID_LEN)]
}

fn notice_kind_label(kind: Option<&str>) -> &'static str {
    match kind {
        Some("phone") => "phone",
        Some("tablet") => "tablet",
        Some("computer") => "computer",
        Some("browser") => "browser",
        _ => "device",
    }
}

/// Formats the local Host daemon notice printed when a device requests access under new-device
/// approval (matching `apps/host-daemon/src/notices.ts::approvalRequestNotice`).
pub fn approval_request_notice(request: &crate::model::PendingApproval) -> String {
    let short = notice_short_id(&request.device_id);
    let name = match request.name.as_deref() {
        Some(n) if !n.is_empty() => format!("{n} ({})", notice_kind_label(request.kind.as_deref())),
        _ => "An unnamed device".to_owned(),
    };
    format!(
        "{name} is requesting access to this computer. Verification code: {} (valid for 10 min).\nIf the code matches the device, run sigo devices approve {short}; otherwise run sigo devices deny {short}.",
        request.code
    )
}

/// Formats the local Host daemon notice printed when a new device first connects via the account
/// (matching `apps/host-daemon/src/notices.ts::newDeviceNotice`).
pub fn new_device_notice(device_id: &DeviceId, label: Option<&ValidatedDeviceLabel>) -> String {
    let short = notice_short_id(device_id);
    let name = match label {
        Some(l) if !l.name.is_empty() => {
            format!("{} ({})", l.name, notice_kind_label(Some(&l.kind)))
        }
        _ => "An unnamed device".to_owned(),
    };
    format!(
        "New device connected: {name} just connected to this computer through your account.\nIf that's you, run sigo devices confirm {short}; if not, run sigo devices revoke {short} immediately."
    )
}
