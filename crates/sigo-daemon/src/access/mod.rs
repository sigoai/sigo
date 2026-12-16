//! Device trust, BootstrapGrant enrollment, approval workflow, AddDeviceTicket management,
//! and immediate session revocation watch (ADR-0002, ADR-0014, ADR-0066, ADR-0072).

pub mod grant;
pub mod rpc;
pub mod store;
pub mod watch;

use sigo_types::secret::{SecretBytes, SecretString};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_channel::limits::POINT_SIZE;
use sigo_channel::rpc::{StatusCode, Trailer};
use sigo_protocol::{
    DOMAIN_CODE_DEVICE_ONLY, DOMAIN_CODE_OWNER_ONLY, DOMAIN_CODE_PERMISSION_DENIED,
    DOMAIN_CODE_SESSION_REQUIRED,
};
use sigo_service_client::environments::EnvironmentLinkStatusRequest;
use sigo_service_client::signing::EnvironmentSigner;
use sigo_service_client::{ServiceClient, ServiceOrigin};
use tokio::sync::watch as tokio_watch;

use crate::access::grant::{
    GrantExpectation, ServiceJwksCache, ValidatedDeviceLabel, device_jwk_from_point,
    opens_commitment, parse_grant_kid, verification_code, verify_bootstrap_grant,
};
use crate::access::store::{
    AccessStore, ApprovalPollStatus, GrantLink, GrantRedemptionOutcome, StoredDeviceTrust,
    StoredPendingApproval, TicketRedemptionOutcome,
};
use crate::access::watch::{AccessRevocationWatch, DeviceSessionWatch};
use crate::health::now_unix_ms;
use crate::peer::PeerCredentials;
use crate::relay_link::read_environment_snapshot;

const LINK_CHECK_TIMEOUT: Duration = Duration::from_secs(10);

/// Parameters for redeeming a BootstrapGrant JWT on an authenticated Relay channel.
pub struct ChannelGrantRedemption<'a> {
    pub device_id: &'a str,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalDecisionResult {
    Decided,
    InvalidProof,
    UnknownRequest,
    ServiceUnavailable,
}

/// Central Access authority held on `DaemonRpcState`.
///
/// Combines SQLite persistence (`access.sqlite`), cached Service JWKS verification, and the
/// in-memory `AccessRevocationWatch` registry so device revocation immediately tears down all
/// active Relay sessions and child streams.
#[derive(Clone)]
pub struct AccessManager {
    store: AccessStore,
    watch: AccessRevocationWatch,
    jwks: ServiceJwksCache,
    revocation_tx: Arc<tokio_watch::Sender<u64>>,
}

impl AccessManager {
    pub fn new(state_dir: PathBuf) -> Self {
        let (revocation_tx, _) = tokio_watch::channel(0u64);
        Self {
            store: AccessStore::new(state_dir),
            watch: AccessRevocationWatch::new(),
            jwks: ServiceJwksCache::new(),
            revocation_tx: Arc::new(revocation_tx),
        }
    }

    /// Subscribes to monotonic device-revocation ticks so downstream modules (push gateway sync)
    /// wake immediately without polling.
    pub fn subscribe_revocations(&self) -> tokio_watch::Receiver<u64> {
        self.revocation_tx.subscribe()
    }

    /// Returns currently trusted device IDs from `access.sqlite` without creating the database.
    pub fn trusted_device_ids(&self) -> Vec<String> {
        self.store
            .list_devices()
            .into_iter()
            .map(|d| d.id)
            .collect()
    }

    pub fn store(&self) -> &AccessStore {
        &self.store
    }

    pub fn watch(&self) -> &AccessRevocationWatch {
        &self.watch
    }

    /// Subscribes a live session or stream for `device_id` to immediate revocation notifications.
    ///
    /// If `device_id` is not currently trusted in `access.sqlite`, returns a pre-triggered watch
    /// whose `is_revoked()` is immediately `true`.
    pub fn watch_device(&self, device_id: &str) -> DeviceSessionWatch {
        if !self.store.is_trusted(device_id) {
            return self.watch.already_revoked(device_id);
        }
        let guard = self.watch.watch_device(device_id);
        // Re-check after registering so a concurrent revocation between check and insert cannot be missed.
        if !self.store.is_trusted(device_id) {
            self.watch.notify_revoked(device_id);
        }
        guard
    }

    pub fn check_device_trust(&self, device_id: &str) -> StoredDeviceTrust {
        self.store.check_device_trust(device_id)
    }

    /// Revokes `device_id` (trusted or not) and immediately tears down all active sessions/streams.
    pub fn revoke_device(&self, device_id: &str) -> Result<bool, String> {
        let removed = self.store.revoke_device(device_id)?;
        self.watch.notify_revoked(device_id);
        let next = self.revocation_tx.borrow().wrapping_add(1);
        let _ = self.revocation_tx.send(next);
        Ok(removed)
    }

    /// Revokes `device_id` ONLY if it is currently a trusted device (Local owner semantics),
    /// immediately tearing down all active sessions/streams on success.
    pub fn revoke_known_device(&self, device_id: &str) -> Result<bool, String> {
        let removed = self.store.revoke_known_device(device_id)?;
        if removed {
            self.watch.notify_revoked(device_id);
            let next = self.revocation_tx.borrow().wrapping_add(1);
            let _ = self.revocation_tx.send(next);
        }
        Ok(removed)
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
        let Some(linked) = read_environment_snapshot(self.store.state_dir())
            .ok()
            .flatten()
            .filter(|s| s.unlinked_at.is_none())
        else {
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
        let now_secs = now_unix_ms() / 1000;
        let expected = GrantExpectation {
            issuer: &linked.service_origin,
            account_id: &linked.account_id,
            environment_id: &linked.environment_id,
            now_secs,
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

        if accepted.expires_at_ms <= now_unix_ms()
            || !self.matches_linked_account(&link.service, &link.account_id)
        {
            return ChannelGrantResult::InvalidGrant;
        }

        match self
            .store
            .redeem_grant(&accepted, &link, device_id, label, &code)
        {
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
                    expires_at_ms: request.expires_at_ms,
                }
            }
            Ok(GrantRedemptionOutcome::Replayed) => ChannelGrantResult::InvalidGrant,
            Ok(GrantRedemptionOutcome::Revoked) => ChannelGrantResult::DeviceRevoked,
            Err(_) => ChannelGrantResult::InvalidGrant,
        }
    }

    /// Redeems an AddDeviceTicket on an authenticated Relay channel.
    pub fn redeem_channel_ticket(
        &self,
        device_id: &str,
        ticket: &str,
        label: Option<&ValidatedDeviceLabel>,
    ) -> TicketRedemptionOutcome {
        self.store
            .redeem_ticket(ticket, device_id, label)
            .unwrap_or(TicketRedemptionOutcome::Invalid)
    }

    /// Trusted-device approval or denial of a pending approval request.
    pub async fn decide_channel_approval(
        &self,
        acting_device_id: &str,
        target_device_id: &str,
        approve: bool,
    ) -> ApprovalDecisionResult {
        if !self.store.is_trusted(acting_device_id) {
            return ApprovalDecisionResult::InvalidProof;
        }
        if !approve {
            return match self.store.deny(target_device_id) {
                Ok(true) => ApprovalDecisionResult::Decided,
                _ => ApprovalDecisionResult::UnknownRequest,
            };
        }
        let Some(pending) = self.store.pending_approval_link(target_device_id) else {
            return ApprovalDecisionResult::UnknownRequest;
        };
        let Some(linked) = read_environment_snapshot(self.store.state_dir())
            .ok()
            .flatten()
            .filter(|s| s.unlinked_at.is_none())
        else {
            return ApprovalDecisionResult::UnknownRequest;
        };
        let link = pending.link.unwrap_or_else(|| GrantLink {
            service: linked.service_origin.clone(),
            account_id: linked.account_id.clone(),
            generation: None,
        });
        if !self.matches_linked_account(&link.service, &link.account_id) {
            return ApprovalDecisionResult::UnknownRequest;
        }
        match self.check_grant_link(&linked.environment_id, &link).await {
            Ok(true) => {}
            Ok(false) => return ApprovalDecisionResult::UnknownRequest,
            Err(()) => return ApprovalDecisionResult::ServiceUnavailable,
        }
        if !self.matches_linked_account(&link.service, &link.account_id) {
            return ApprovalDecisionResult::UnknownRequest;
        }
        if !self.store.is_trusted(acting_device_id) {
            return ApprovalDecisionResult::InvalidProof;
        }
        match self
            .store
            .approve(target_device_id, Some(&pending.receipt_digest))
        {
            Ok(true) => ApprovalDecisionResult::Decided,
            _ => ApprovalDecisionResult::UnknownRequest,
        }
    }

    /// Reads the Environment identity public key (87-char base64url) from `environment.sqlite`.
    ///
    /// Reads `relay_identity.public` directly (without requiring an `account_link` row or
    /// initializing `aws-lc-rs`), falling back to deriving from `relay_identity.secret` if needed.
    pub fn environment_public_key_b64u(&self) -> Option<String> {
        use base64::Engine as _;
        use base64::engine::general_purpose::URL_SAFE_NO_PAD;
        use sigo_store::open_query_only_existing;

        let db_path = self.store.state_dir().join("environment.sqlite");
        if db_path.exists()
            && let Ok(conn) = open_query_only_existing(&db_path, -1024, Duration::from_secs(2))
            && let Ok((public, secret)) = conn.query_row(
                "SELECT public, secret FROM relay_identity WHERE singleton = 1",
                [],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<Vec<u8>>>(1)?.map(SecretBytes::new),
                    ))
                },
            )
        {
            if let Some(pin) = public.filter(|p| !p.is_empty())
                && URL_SAFE_NO_PAD
                    .decode(pin.as_bytes())
                    .is_ok_and(|raw| raw.len() == POINT_SIZE && raw[0] == 0x04)
            {
                return Some(pin);
            }
            if let Some(pkcs8) = secret
                && let Ok(signer) = EnvironmentSigner::from_pkcs8(pkcs8.expose_secret())
            {
                return Some(signer.public_key_b64u().to_owned());
            }
        }
        None
    }

    /// Computes the canonical 43-char base64url Environment public key fingerprint matching
    /// TS `environmentKeyFingerprint(identity.publicKey, sha256)`.
    pub fn environment_key_fingerprint_b64u(&self, fallback_environment_id: &str) -> String {
        use base64::Engine;
        use base64::engine::general_purpose::URL_SAFE_NO_PAD;
        use sha2::{Digest, Sha256};

        let digest = if let Some(pin) = self.environment_public_key_b64u() {
            let raw = URL_SAFE_NO_PAD
                .decode(pin.as_bytes())
                .unwrap_or_else(|_| pin.into_bytes());
            Sha256::digest(&raw)
        } else {
            Sha256::digest(fallback_environment_id.as_bytes())
        };
        URL_SAFE_NO_PAD.encode(digest)
    }

    fn matches_linked_account(&self, service: &str, account_id: &str) -> bool {
        read_environment_snapshot(self.store.state_dir())
            .ok()
            .flatten()
            .filter(|s| s.unlinked_at.is_none())
            .is_some_and(|s| s.service_origin == service && s.account_id == account_id)
    }

    async fn check_grant_link(&self, environment_id: &str, link: &GrantLink) -> Result<bool, ()> {
        let origin = ServiceOrigin::parse(&link.service).map_err(|_| ())?;
        let client = ServiceClient::with_timeout(origin, LINK_CHECK_TIMEOUT).map_err(|_| ())?;
        let req = EnvironmentLinkStatusRequest {
            environment_id: environment_id.to_owned(),
            account_id: link.account_id.clone(),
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
}

struct RelayDeviceMutable {
    trusted: bool,
    logged_out: bool,
    enrollment_added_at: Option<Option<i64>>,
    challenge: Option<String>,
    commitment: Option<String>,
    enrollment_running: bool,
    pending_receipt: Option<SecretString>,
    approval_granted: bool,
    session_watch: Option<DeviceSessionWatch>,
}

/// Live per-connection state for a remote device authenticated over a Relay Noise NK channel.
pub struct RelayDeviceContext {
    pub device_id: String,
    pub public_key: [u8; POINT_SIZE],
    pub environment_key_b64u: String,
    state: Mutex<RelayDeviceMutable>,
    logout_tx: tokio_watch::Sender<bool>,
    revocation_rx_tx: tokio_watch::Sender<Option<tokio_watch::Receiver<bool>>>,
}

impl RelayDeviceContext {
    pub fn new(
        device_id: String,
        public_key: [u8; POINT_SIZE],
        environment_key_b64u: String,
        challenge: Option<String>,
        commitment: Option<String>,
        initial_watch: Option<(DeviceSessionWatch, Option<i64>)>,
    ) -> (
        Arc<Self>,
        tokio_watch::Receiver<bool>,
        tokio_watch::Receiver<Option<tokio_watch::Receiver<bool>>>,
    ) {
        let (logout_tx, logout_rx) = tokio_watch::channel(false);
        let initial_rev_rx = initial_watch.as_ref().map(|(w, _)| w.receiver());
        let (revocation_rx_tx, revocation_rx_rx) = tokio_watch::channel(initial_rev_rx);
        let (trusted, enrollment_added_at, session_watch) = match initial_watch {
            Some((watch, added_at)) => (true, Some(added_at), Some(watch)),
            None => (false, None, None),
        };
        let ctx = Arc::new(Self {
            device_id,
            public_key,
            environment_key_b64u,
            state: Mutex::new(RelayDeviceMutable {
                trusted,
                logged_out: false,
                enrollment_added_at,
                challenge,
                commitment,
                enrollment_running: false,
                pending_receipt: None,
                approval_granted: false,
                session_watch,
            }),
            logout_tx,
            revocation_rx_tx,
        });
        (ctx, logout_rx, revocation_rx_rx)
    }

    /// Returns `true` when this Relay channel is actively trusted, not revoked, not logged out,
    /// and still matches its admitted enrollment row in `access.sqlite`.
    pub fn is_active_trusted(&self, access: &AccessManager) -> bool {
        let expected_enrollment = {
            let guard = self.state.lock().expect("relay device state lock poisoned");
            if !guard.trusted || guard.logged_out {
                return false;
            }
            if guard
                .session_watch
                .as_ref()
                .is_none_or(DeviceSessionWatch::is_revoked)
            {
                return false;
            }
            guard.enrollment_added_at
        };
        expected_enrollment.is_some()
            && access.store().device_enrollment(&self.device_id) == expected_enrollment
    }

    /// Clones a `watch::Receiver<bool>` for the active revocation channel (for child streams).
    pub fn revocation_receiver(&self) -> Option<tokio_watch::Receiver<bool>> {
        let guard = self.state.lock().expect("relay device state lock poisoned");
        guard
            .session_watch
            .as_ref()
            .map(DeviceSessionWatch::receiver)
    }

    /// Records device activity (at 1-minute resolution) if this session is actively trusted.
    pub fn record_activity(&self, access: &AccessManager) {
        let enrollment = {
            let guard = self.state.lock().expect("relay device state lock poisoned");
            if !guard.trusted || guard.logged_out {
                return;
            }
            guard.enrollment_added_at
        };
        if let Some(added_at) = enrollment {
            access.store().touch_device(&self.device_id, Some(added_at));
        }
    }

    /// Upgrades an untrusted channel to trusted in place and binds a live `DeviceSessionWatch`.
    pub fn upgrade_to_trusted(&self, access: &AccessManager) -> bool {
        let watch = access.watch_device(&self.device_id);
        let enrollment = access.store().device_enrollment(&self.device_id);
        let Some(added_at) = enrollment else {
            return false;
        };
        if watch.is_revoked() {
            return false;
        }
        let rx = watch.receiver();
        {
            let mut guard = self.state.lock().expect("relay device state lock poisoned");
            if guard.logged_out {
                return false;
            }
            guard.trusted = true;
            guard.enrollment_added_at = Some(added_at);
            guard.session_watch = Some(watch);
        }
        let _ = self.revocation_rx_tx.send(Some(rx));
        access.store().touch_device(&self.device_id, Some(added_at));
        true
    }

    /// Begins a single-flight grant redemption, consuming the handshake challenge.
    pub fn begin_grant_redemption(&self) -> Option<(String, String)> {
        let mut guard = self.state.lock().expect("relay device state lock poisoned");
        if guard.trusted
            || guard.logged_out
            || guard.enrollment_running
            || guard.pending_receipt.is_some()
        {
            return None;
        }
        let challenge = guard.challenge.take()?;
        let commitment = guard.commitment.clone()?;
        guard.enrollment_running = true;
        Some((challenge, commitment))
    }

    pub fn finish_grant_redemption(&self, pending_receipt: Option<SecretString>) {
        let mut guard = self.state.lock().expect("relay device state lock poisoned");
        guard.enrollment_running = false;
        if let Some(receipt) = pending_receipt {
            guard.pending_receipt = Some(receipt);
        }
    }

    pub fn begin_ticket_redemption(&self) -> bool {
        let mut guard = self.state.lock().expect("relay device state lock poisoned");
        if guard.logged_out || guard.enrollment_running || guard.pending_receipt.is_some() {
            return false;
        }
        guard.enrollment_running = true;
        true
    }

    pub fn finish_ticket_redemption(&self) {
        let mut guard = self.state.lock().expect("relay device state lock poisoned");
        guard.enrollment_running = false;
    }

    pub fn poll_approval_status(&self, access: &AccessManager) -> ApprovalPollStatus {
        let receipt = {
            let guard = self.state.lock().expect("relay device state lock poisoned");
            if guard.approval_granted {
                return ApprovalPollStatus::Approved;
            }
            let Some(ref receipt) = guard.pending_receipt else {
                return ApprovalPollStatus::Expired;
            };
            receipt.clone()
        };
        let status = access.store().approval_status(receipt.expose_secret());
        if status == ApprovalPollStatus::Approved {
            let upgraded = self.upgrade_to_trusted(access);
            if upgraded {
                let consumed = {
                    let mut guard = self.state.lock().expect("relay device state lock poisoned");
                    guard.approval_granted = true;
                    guard.pending_receipt.take()
                };
                if let Some(token) = consumed {
                    access.store().clear_approval_receipt(token.expose_secret());
                }
            }
        }
        status
    }

    /// Handles `DeviceAccessService/Logout`:
    /// - If trusted: marks logged out, drops active watch, schedules session disconnect, returns `true`.
    /// - If pending approval: clears receipt and returns `true`.
    /// - Otherwise: returns `false` (`session_required`).
    pub fn logout(&self, access: &AccessManager) -> bool {
        let is_trusted = self.is_active_trusted(access);
        if is_trusted {
            {
                let mut guard = self.state.lock().expect("relay device state lock poisoned");
                guard.trusted = false;
                guard.logged_out = true;
                guard.session_watch = None;
            }
            let logout_tx = self.logout_tx.clone();
            tokio::spawn(async move {
                // Allow the LogoutResponse RPC frame to flush cleanly before closing the mux session.
                tokio::time::sleep(Duration::from_millis(15)).await;
                let _ = logout_tx.send(true);
            });
            return true;
        }
        let pending = {
            let mut guard = self.state.lock().expect("relay device state lock poisoned");
            if guard.logged_out {
                None
            } else {
                guard.pending_receipt.take()
            }
        };
        if let Some(receipt) = pending {
            access
                .store()
                .clear_approval_receipt(receipt.expose_secret());
            return true;
        }
        false
    }
}

/// Authenticated caller identity attached to a mux RPC session.
///
/// Strictly separates Local owner callers (Unix socket / loopback `/api/channel/local`) from
/// remote Relay Noise NK devices so `device_only` and `owner_only` boundaries can never be
/// confused.
#[derive(Clone)]
pub enum SessionCaller {
    Local(PeerCredentials),
    Relay(Arc<RelayDeviceContext>),
}

impl SessionCaller {
    pub fn is_local_owner(&self) -> bool {
        matches!(self, Self::Local(peer) if peer.is_local_owner)
    }

    pub fn relay_context(&self) -> Option<&Arc<RelayDeviceContext>> {
        match self {
            Self::Relay(ctx) => Some(ctx),
            Self::Local(_) => None,
        }
    }

    pub fn is_authorized_workbench_caller(&self, access: &AccessManager) -> bool {
        match self {
            Self::Local(peer) => peer.is_local_owner,
            Self::Relay(ctx) => ctx.is_active_trusted(access),
        }
    }

    /// Requires Local owner credentials for `OwnerAccessService/*` (returns `owner_only` to Relay devices).
    pub fn require_owner_access(&self) -> Result<(), Trailer> {
        self.require_owner_peer().map(|_| ())
    }

    /// Requires Local owner credentials and returns the underlying `PeerCredentials`.
    pub fn require_owner_peer(&self) -> Result<&PeerCredentials, Trailer> {
        match self {
            Self::Local(peer) if peer.is_local_owner => Ok(peer),
            Self::Relay(_) => Err(Trailer::error(
                StatusCode::PermissionDenied,
                DOMAIN_CODE_OWNER_ONLY,
                "Only the local owner may call this procedure.",
            )),
            Self::Local(_) => Err(Trailer::error(
                StatusCode::PermissionDenied,
                DOMAIN_CODE_PERMISSION_DENIED,
                "Only the local owner may call this procedure.",
            )),
        }
    }

    /// Requires a remote Relay device channel for `DeviceAccessService/*` (returns `device_only` to Local owner).
    pub fn require_relay_device(&self) -> Result<&Arc<RelayDeviceContext>, Trailer> {
        match self {
            Self::Relay(ctx) => Ok(ctx),
            Self::Local(peer) if peer.is_local_owner => Err(Trailer::error(
                StatusCode::PermissionDenied,
                DOMAIN_CODE_DEVICE_ONLY,
                "Only a remote device over a Secure channel may call this procedure.",
            )),
            Self::Local(_) => Err(Trailer::error(
                StatusCode::PermissionDenied,
                DOMAIN_CODE_PERMISSION_DENIED,
                "Only a remote device over a Secure channel may call this procedure.",
            )),
        }
    }

    /// Requires an actively trusted remote Relay device (`device_only` to Local owner, `session_required` if untrusted).
    pub fn require_trusted_relay_device(
        &self,
        access: &AccessManager,
    ) -> Result<&Arc<RelayDeviceContext>, Trailer> {
        let ctx = self.require_relay_device()?;
        if !ctx.is_active_trusted(access) {
            return Err(Trailer::error(
                StatusCode::Unauthenticated,
                DOMAIN_CODE_SESSION_REQUIRED,
                "Trusted device session required.",
            ));
        }
        Ok(ctx)
    }

    /// Allows either Local owner OR an actively trusted Relay device (for shared workbench/terminal RPCs).
    pub fn require_workbench_access(&self, access: &AccessManager) -> Result<(), Trailer> {
        match self {
            Self::Local(peer) if peer.is_local_owner => Ok(()),
            Self::Relay(ctx) if ctx.is_active_trusted(access) => Ok(()),
            Self::Relay(_) => Err(Trailer::error(
                StatusCode::Unauthenticated,
                DOMAIN_CODE_SESSION_REQUIRED,
                "Trusted device session required.",
            )),
            Self::Local(_) => Err(Trailer::error(
                StatusCode::PermissionDenied,
                DOMAIN_CODE_PERMISSION_DENIED,
                "Only the local owner or a trusted device may call this procedure.",
            )),
        }
    }
}

const NOTICE_SHORT_ID_LEN: usize = 12;

fn emit_stdout_notice(notice: &str) {
    use std::io::Write;
    let mut out = std::io::stdout();
    let _ = writeln!(out, "{notice}");
    let _ = out.flush();
}

fn notice_short_id(device_id: &str) -> &str {
    &device_id[..device_id.len().min(NOTICE_SHORT_ID_LEN)]
}

fn notice_kind_label(kind: Option<&str>) -> &str {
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
pub fn approval_request_notice(request: &StoredPendingApproval) -> String {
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
pub fn new_device_notice(device_id: &str, label: Option<&ValidatedDeviceLabel>) -> String {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_approval_and_new_device_notices_matching_host_daemon_copy() {
        let pending = StoredPendingApproval {
            device_id: "abcdef1234567890".repeat(4),
            name: Some("Pixel 8".to_owned()),
            kind: Some("phone".to_owned()),
            code: "ABCD-2345".to_owned(),
            expires_at_ms: 0,
        };
        let approval = approval_request_notice(&pending);
        assert!(approval.contains(
            "Pixel 8 (phone) is requesting access to this computer. Verification code: ABCD-2345 (valid for 10 min)."
        ));
        assert!(approval.contains(
            "If the code matches the device, run sigo devices approve abcdef123456; otherwise run sigo devices deny abcdef123456."
        ));

        let unnamed = StoredPendingApproval {
            device_id: "0123456789abcdef".repeat(4),
            name: None,
            kind: None,
            code: "WXYZ-6789".to_owned(),
            expires_at_ms: 0,
        };
        assert!(approval_request_notice(&unnamed).contains(
            "An unnamed device is requesting access to this computer. Verification code: WXYZ-6789 (valid for 10 min)."
        ));

        let label = ValidatedDeviceLabel {
            name: "iPad Air".to_owned(),
            kind: "tablet".to_owned(),
        };
        let connected = new_device_notice(&pending.device_id, Some(&label));
        assert!(connected.contains(
            "New device connected: iPad Air (tablet) just connected to this computer through your account."
        ));
        assert!(connected.contains(
            "If that's you, run sigo devices confirm abcdef123456; if not, run sigo devices revoke abcdef123456 immediately."
        ));
    }

    #[test]
    fn environment_key_fingerprint_reads_relay_identity_even_without_account_link() {
        use base64::Engine as _;
        use base64::engine::general_purpose::URL_SAFE_NO_PAD;
        use rusqlite::{Connection, params};
        use sha2::{Digest, Sha256};

        let dir = PathBuf::from("/tmp").join(format!(
            "sigo-access-fp-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let signer = EnvironmentSigner::generate().unwrap();
        let expected_fp = URL_SAFE_NO_PAD.encode(Sha256::digest(signer.public_key_bytes()));

        let conn = Connection::open(dir.join("environment.sqlite")).unwrap();
        conn.execute_batch(
            "CREATE TABLE relay_identity (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), secret BLOB NOT NULL, public TEXT NOT NULL);",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO relay_identity (singleton, secret, public) VALUES (1, ?1, ?2)",
            params![signer.pkcs8_der().expose_secret(), signer.public_key_b64u()],
        )
        .unwrap();
        drop(conn);

        let manager = AccessManager::new(dir.clone());
        assert_eq!(
            manager.environment_public_key_b64u().as_deref(),
            Some(signer.public_key_b64u())
        );
        assert_eq!(
            manager.environment_key_fingerprint_b64u("env-fallback"),
            expected_fp
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
