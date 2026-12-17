//! Authenticated caller identity and live per-connection Relay device state.

use std::any::Any;
use std::sync::{Arc, Mutex};

use sigo_channel::limits::POINT_SIZE;
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::codes;
use sigo_types::id::DeviceId;
use sigo_types::secret::SecretString;
use sigo_types::sync::MutexExt;
use sigo_types::time::UnixMs;
use tokio::sync::watch;

use crate::manager::AccessManager;
use crate::model::ApprovalPollStatus;
use crate::watch::DeviceSessionWatch;

/// Transport origin for a local owner session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PeerOrigin {
    /// Authenticated via kernel peer credentials on the local Unix domain socket.
    UnixSocket,
    /// Authenticated via the HMAC-signed Local owner HTTP cookie on loopback `/api/channel/local`.
    LoopbackCookie,
}

impl PeerOrigin {
    /// Caller kind recorded in RPC tracing spans.
    pub fn caller_kind(self) -> &'static str {
        match self {
            Self::UnixSocket => "local",
            Self::LoopbackCookie => "loopback",
        }
    }
}

/// Verified identity of a peer connected over the local Unix domain socket or loopback workbench.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerCredentials {
    pub uid: u32,
    pub pid: u32,
    pub start_time_us: u64,
    pub is_local_owner: bool,
    pub origin: PeerOrigin,
}

impl PeerCredentials {
    /// Constructs credentials for a cookie-authenticated Local workbench session on loopback.
    pub fn loopback_owner(uid: u32) -> Self {
        Self {
            uid,
            pid: 0,
            start_time_us: 0,
            is_local_owner: true,
            origin: PeerOrigin::LoopbackCookie,
        }
    }

    /// Constructs non-owner placeholder credentials (e.g. to reject Relay callers on owner-only RPCs).
    pub fn non_owner() -> Self {
        Self {
            uid: 0,
            pid: 0,
            start_time_us: 0,
            is_local_owner: false,
            origin: PeerOrigin::UnixSocket,
        }
    }

    /// Returns `true` only for a cookie-authenticated Local workbench browser session.
    pub fn is_loopback_workbench(&self) -> bool {
        self.is_local_owner && self.origin == PeerOrigin::LoopbackCookie
    }
}

/// Opaque per-session attachment owned by bounded contexts built on the Access crate.
#[derive(Clone)]
pub struct SessionAttachment(Arc<dyn Any + Send + Sync>);

impl SessionAttachment {
    pub fn new<T: Send + Sync + 'static>(value: T) -> Self {
        Self(Arc::new(value))
    }

    pub fn cloned<T: Clone + Send + Sync + 'static>(&self) -> Option<T> {
        self.0.downcast_ref::<T>().cloned()
    }
}

struct RelayDeviceMutable {
    trusted: bool,
    logged_out: bool,
    enrollment_added_at: Option<Option<UnixMs>>,
    challenge: Option<String>,
    commitment: Option<String>,
    enrollment_running: bool,
    pending_receipt: Option<SecretString>,
    approval_granted: bool,
    session_watch: Option<DeviceSessionWatch>,
    session_attachment: Option<SessionAttachment>,
}

/// Live per-connection state for a remote device authenticated over a Relay Noise NK channel.
pub struct RelayDeviceContext {
    pub device_id: DeviceId,
    pub public_key: [u8; POINT_SIZE],
    pub environment_key_b64u: String,
    state: Mutex<RelayDeviceMutable>,
    logout_tx: watch::Sender<bool>,
    revocation_rx_tx: watch::Sender<Option<watch::Receiver<bool>>>,
}

impl RelayDeviceContext {
    pub fn new(
        device_id: DeviceId,
        public_key: [u8; POINT_SIZE],
        environment_key_b64u: String,
        challenge: Option<String>,
        commitment: Option<String>,
        initial_watch: Option<(DeviceSessionWatch, Option<UnixMs>)>,
    ) -> (
        Arc<Self>,
        watch::Receiver<bool>,
        watch::Receiver<Option<watch::Receiver<bool>>>,
    ) {
        let (logout_tx, logout_rx) = watch::channel(false);
        let initial_rev_rx = initial_watch.as_ref().map(|(w, _)| w.receiver());
        let (revocation_rx_tx, revocation_rx_rx) = watch::channel(initial_rev_rx);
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
                session_attachment: None,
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
            let guard = self.state.lock_unpoisoned();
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

    /// Rejects the call unless [`Self::is_active_trusted`] holds.
    pub fn require_trusted(&self, access: &AccessManager) -> Result<(), Trailer> {
        if self.is_active_trusted(access) {
            return Ok(());
        }
        Err(Trailer::error(
            StatusCode::Unauthenticated,
            codes::SESSION_REQUIRED,
            "Trusted device session required.",
        ))
    }

    /// Attaches context-owned data captured when this Relay session was established.
    pub fn set_session_attachment(&self, attachment: Option<SessionAttachment>) {
        self.state.lock_unpoisoned().session_attachment = attachment;
    }

    /// Returns a clone of the session attachment when it has type `T`.
    pub fn session_attachment<T: Clone + Send + Sync + 'static>(&self) -> Option<T> {
        let guard = self.state.lock_unpoisoned();
        guard
            .session_attachment
            .as_ref()
            .and_then(SessionAttachment::cloned::<T>)
    }

    /// Clones a `watch::Receiver<bool>` for the active revocation channel (for child streams).
    pub fn revocation_receiver(&self) -> Option<watch::Receiver<bool>> {
        let guard = self.state.lock_unpoisoned();
        guard
            .session_watch
            .as_ref()
            .map(DeviceSessionWatch::receiver)
    }

    /// Records device activity (at 1-minute resolution) if this session is actively trusted.
    pub fn record_activity(&self, access: &AccessManager) {
        let enrollment = {
            let guard = self.state.lock_unpoisoned();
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
            let mut guard = self.state.lock_unpoisoned();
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
        let mut guard = self.state.lock_unpoisoned();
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
        let mut guard = self.state.lock_unpoisoned();
        guard.enrollment_running = false;
        if let Some(receipt) = pending_receipt {
            guard.pending_receipt = Some(receipt);
        }
    }

    pub fn begin_ticket_redemption(&self) -> bool {
        let mut guard = self.state.lock_unpoisoned();
        if guard.logged_out || guard.enrollment_running || guard.pending_receipt.is_some() {
            return false;
        }
        guard.enrollment_running = true;
        true
    }

    pub fn finish_ticket_redemption(&self) {
        let mut guard = self.state.lock_unpoisoned();
        guard.enrollment_running = false;
    }

    pub fn poll_approval_status(&self, access: &AccessManager) -> ApprovalPollStatus {
        let receipt = {
            let guard = self.state.lock_unpoisoned();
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
                    let mut guard = self.state.lock_unpoisoned();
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

    pub fn logout(&self, access: &AccessManager) -> bool {
        let is_trusted = self.is_active_trusted(access);
        if is_trusted {
            {
                let mut guard = self.state.lock_unpoisoned();
                guard.trusted = false;
                guard.logged_out = true;
                guard.session_watch = None;
            }
            let _ = self.logout_tx.send(true);
            return true;
        }
        let pending = {
            let mut guard = self.state.lock_unpoisoned();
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

    pub const RELAY_KIND: &str = "relay";

    pub fn kind(&self) -> &'static str {
        match self {
            Self::Local(peer) => peer.origin.caller_kind(),
            Self::Relay(_) => Self::RELAY_KIND,
        }
    }

    pub fn require_owner_access(&self) -> Result<(), Trailer> {
        self.require_owner_peer().map(|_| ())
    }

    pub fn require_owner_peer(&self) -> Result<&PeerCredentials, Trailer> {
        match self {
            Self::Local(peer) if peer.is_local_owner => Ok(peer),
            Self::Local(_) | Self::Relay(_) => Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::OWNER_ONLY,
                "Only the local owner may call this procedure.",
            )),
        }
    }

    pub fn require_relay_device(&self) -> Result<&Arc<RelayDeviceContext>, Trailer> {
        match self {
            Self::Relay(ctx) => Ok(ctx),
            Self::Local(_) => Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::DEVICE_ONLY,
                "Only a remote device over a Secure channel may call this procedure.",
            )),
        }
    }

    pub fn require_trusted_relay_device(
        &self,
        access: &AccessManager,
    ) -> Result<&Arc<RelayDeviceContext>, Trailer> {
        let ctx = self.require_relay_device()?;
        ctx.require_trusted(access)?;
        Ok(ctx)
    }

    pub fn require_workbench_access(&self, access: &AccessManager) -> Result<(), Trailer> {
        match self {
            Self::Local(_) => self.require_owner_access(),
            Self::Relay(ctx) => ctx.require_trusted(access),
        }
    }
}
