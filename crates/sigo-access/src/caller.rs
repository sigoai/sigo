//! Authenticated caller identity and live per-connection Relay device state.

use std::any::Any;
use std::sync::{Arc, Mutex};

use sigo_channel::limits::POINT_SIZE;
use sigo_types::error::{DomainError, ErrorKind, codes};
use sigo_types::id::{DeviceId, WorkbenchSession};
use sigo_types::peer::PeerCredentials;
use sigo_types::secret::SecretString;
use sigo_types::sync::MutexExt;
use sigo_types::time::UnixMs;
use tokio::sync::watch;

use crate::manager::AccessManager;
use crate::model::ApprovalPollStatus;
use crate::store::EnrollmentStamp;
use crate::watch::DeviceSessionWatch;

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

/// Trust lifecycle of one Relay device channel; `LoggedOut` is terminal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DeviceTrust {
    Untrusted,
    Trusted,
    LoggedOut,
}

struct RelayDeviceMutable {
    trust: DeviceTrust,
    enrollment_added_at: Option<EnrollmentStamp>,
    challenge: Option<String>,
    commitment: Option<String>,
    enrollment_running: bool,
    pending_receipt: Option<SecretString>,
    approval_granted: bool,
    session_watch: Option<DeviceSessionWatch>,
    closing_reply: Option<sigo_channel::session::CloseReceipt>,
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
        let (trust, enrollment_added_at, session_watch) = match initial_watch {
            Some((watch, added_at)) => (
                DeviceTrust::Trusted,
                Some(EnrollmentStamp(added_at)),
                Some(watch),
            ),
            None => (DeviceTrust::Untrusted, None, None),
        };
        let ctx = Arc::new(Self {
            device_id,
            public_key,
            environment_key_b64u,
            state: Mutex::new(RelayDeviceMutable {
                trust,
                enrollment_added_at,
                challenge,
                commitment,
                enrollment_running: false,
                pending_receipt: None,
                approval_granted: false,
                session_watch,
                closing_reply: None,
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
            if guard.trust != DeviceTrust::Trusted {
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
    pub fn require_trusted(&self, access: &AccessManager) -> Result<(), DomainError> {
        if self.is_active_trusted(access) {
            return Ok(());
        }
        Err(DomainError::new(
            ErrorKind::Unauthenticated,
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
            if guard.trust != DeviceTrust::Trusted {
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
            if guard.trust == DeviceTrust::LoggedOut {
                return false;
            }
            guard.trust = DeviceTrust::Trusted;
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
        if guard.trust != DeviceTrust::Untrusted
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
        if guard.trust == DeviceTrust::LoggedOut
            || guard.enrollment_running
            || guard.pending_receipt.is_some()
        {
            return false;
        }
        guard.enrollment_running = true;
        true
    }

    pub fn poll_approval_status(&self, access: &AccessManager) -> ApprovalPollStatus {
        let receipt = {
            let guard = self.state.lock_unpoisoned();
            if guard.approval_granted {
                drop(guard);
                return if self.is_active_trusted(access) {
                    ApprovalPollStatus::Approved
                } else {
                    ApprovalPollStatus::Expired
                };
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
                    let _ = access.store().clear_approval_receipt(token.expose_secret());
                }
            }
        }
        if status == ApprovalPollStatus::Approved && !self.is_active_trusted(access) {
            return ApprovalPollStatus::Expired;
        }
        status
    }

    /// The reply that ends this session, if it was initiated by this device.
    pub fn closing_reply(&self) -> Option<sigo_channel::session::CloseReceipt> {
        self.state.lock_unpoisoned().closing_reply.clone()
    }

    pub(crate) fn preserve_sign_out_reply(&self, reply: sigo_channel::session::CloseReceipt) {
        self.state.lock_unpoisoned().closing_reply = Some(reply);
    }

    pub fn logout(
        &self,
        access: &AccessManager,
        reply: Option<sigo_channel::session::CloseReceipt>,
    ) -> bool {
        let is_trusted = self.is_active_trusted(access);
        if is_trusted {
            {
                let mut guard = self.state.lock_unpoisoned();
                if guard.trust != DeviceTrust::Trusted {
                    return false;
                }
                guard.trust = DeviceTrust::LoggedOut;
                guard.closing_reply = reply;
                guard.session_watch = None;
            }
            let _ = self.logout_tx.send(true);
            return true;
        }
        let pending = {
            let mut guard = self.state.lock_unpoisoned();
            if guard.trust == DeviceTrust::LoggedOut {
                None
            } else {
                guard.pending_receipt.take()
            }
        };
        if let Some(receipt) = pending {
            if access
                .store()
                .clear_approval_receipt(receipt.expose_secret())
                .is_ok()
            {
                return true;
            }
            self.state.lock_unpoisoned().pending_receipt = Some(receipt);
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
    /// The authenticated owner of Workbench state, independent of client-supplied identifiers.
    pub fn workbench_session(&self) -> WorkbenchSession {
        match self {
            Self::Relay(relay) => WorkbenchSession::Relay(relay.device_id.clone()),
            Self::Local(_) => WorkbenchSession::Local,
        }
    }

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

    pub fn require_owner_access(&self) -> Result<(), DomainError> {
        self.require_owner_peer().map(|_| ())
    }

    pub fn require_owner_peer(&self) -> Result<&PeerCredentials, DomainError> {
        match self {
            Self::Local(peer) if peer.is_local_owner => Ok(peer),
            Self::Local(_) | Self::Relay(_) => Err(DomainError::new(
                ErrorKind::PermissionDenied,
                codes::OWNER_ONLY,
                "Only the local owner may call this procedure.",
            )),
        }
    }

    pub fn require_relay_device(&self) -> Result<&Arc<RelayDeviceContext>, DomainError> {
        match self {
            Self::Relay(ctx) => Ok(ctx),
            Self::Local(_) => Err(DomainError::new(
                ErrorKind::PermissionDenied,
                codes::DEVICE_ONLY,
                "Only a remote device over a Secure channel may call this procedure.",
            )),
        }
    }

    pub fn require_trusted_relay_device(
        &self,
        access: &AccessManager,
    ) -> Result<&Arc<RelayDeviceContext>, DomainError> {
        let ctx = self.require_relay_device()?;
        ctx.require_trusted(access)?;
        Ok(ctx)
    }

    pub fn require_workbench_access(&self, access: &AccessManager) -> Result<(), DomainError> {
        match self {
            Self::Local(_) => self.require_owner_access(),
            Self::Relay(ctx) => ctx.require_trusted(access),
        }
    }
}
