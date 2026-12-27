//! Cached outbound peer connection handle, scope keys, and prepare outcomes.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use crate::model::RemoteStatus;
use sigo_channel::session::MuxSession;
use sigo_rpc::{RpcClient, RpcError};
use sigo_types::id::{AccountId, EnvironmentId};
use sigo_types::sync::MutexExt;

pub(crate) const MAX_CACHED_PEERS: usize = 32;

/// How long a call that broke off waits for its channel to report its own close.
const CLOSE_SETTLE: Duration = Duration::from_millis(500);

/// Cached session identity: `(service_origin, account, linked_at, source_gen, target_env,
/// target_gen, target_public_key)`.
pub(crate) type PeerScopeKey = (
    String,
    AccountId,
    i64,
    String,
    EnvironmentId,
    String,
    String,
);

/// Serialization key for prepare: `(service_origin, target_environment_id)`.
pub(crate) type PeerLockKey = (String, EnvironmentId);

/// A cached outbound Noise NK Relay session and its RPC client.
pub(crate) struct CachedRemotePeer {
    pub(crate) session: MuxSession,
    pub(crate) rpc: RpcClient,
    pending: StdMutex<Option<(String, i64)>>,
    closed: AtomicBool,
}

impl CachedRemotePeer {
    pub(crate) fn new(session: MuxSession, pending: Option<(String, i64)>) -> Self {
        let rpc = RpcClient::new(session.clone());
        Self {
            session,
            rpc,
            pending: StdMutex::new(pending),
            closed: AtomicBool::new(false),
        }
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }

    pub(crate) fn mark_closed(&self) {
        self.closed.store(true, Ordering::Release);
    }

    pub(crate) fn close(&self, reason: &str) {
        self.mark_closed();
        self.session.close(reason);
    }

    /// Whether the Secure channel itself ended under a call that failed with `err`.
    pub(crate) async fn ended_under(&self, err: &RpcError) -> bool {
        match err {
            RpcError::Mux(_) => tokio::time::timeout(CLOSE_SETTLE, self.session.closed())
                .await
                .is_ok(),
            RpcError::DeadlineExceeded => !self.answers().await,
            RpcError::Status { .. }
            | RpcError::Cancelled
            | RpcError::Protocol(_)
            | RpcError::Decode(_) => self.is_closed(),
        }
    }

    pub(crate) fn pending_snapshot(&self) -> Option<(String, i64)> {
        self.pending.lock_unpoisoned().clone()
    }

    pub(crate) fn set_pending(&self, next: Option<(String, i64)>) {
        *self.pending.lock_unpoisoned() = next;
    }
}

pub(crate) struct ReadyRemotePeer {
    pub(crate) scope: PeerScopeKey,
    pub(crate) peer: Arc<CachedRemotePeer>,
    pub(crate) status: RemoteStatus,
    pub(crate) source_id: EnvironmentId,
    pub(crate) source_generation: String,
    pub(crate) target_generation: String,
}

pub(crate) enum PrepareOutcome {
    Ready(Box<ReadyRemotePeer>),
    Pending { code: String, expires_at_ms: i64 },
    Error(PrepareFailure),
}

/// Failures keep their underlying cause until a peer outcome is projected at the RPC boundary.
#[derive(Debug, thiserror::Error)]
pub(crate) enum PrepareFailure {
    #[error("Could not prepare the remote Computer.")]
    Failed,
    #[error("Invalid remote Computer target.")]
    InvalidTarget(#[source] sigo_types::id::IdError),
    #[error("The Computers are linked to different accounts.")]
    AccountMismatch,
    #[error("Sign in to the Service again.")]
    SignInRequired,
    #[error("The Computer's account link changed.")]
    LinkChanged,
    #[error("The remote Computer revoked this device.")]
    DeviceRevoked,
    #[error("The remote Computer is offline.")]
    Offline,
    #[error("The Computers use different protocol versions.")]
    Protocol(&'static str),
    #[error("Could not verify the account link.")]
    Service(#[source] sigo_service_client::ServiceError),
    #[error("Could not establish a Relay connection.")]
    Relay(#[source] sigo_relay_initiator::RelayInitiatorError),
    #[error("Could not check the pending approval.")]
    Approval(#[source] sigo_relay_initiator::RelayInitiatorError),
    #[error("Could not read the remote Computer's status.")]
    Status(#[source] RpcError),
}

impl PrepareFailure {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::Failed | Self::InvalidTarget(_) | Self::Service(_) | Self::Approval(_) => {
                "failed"
            }
            Self::AccountMismatch => "account_mismatch",
            Self::SignInRequired => "sign_in_required",
            Self::LinkChanged => "link_changed",
            Self::DeviceRevoked => "device_revoked",
            Self::Offline => "computer_offline",
            Self::Protocol(code) => code,
            Self::Relay(err) => err.wire_code(),
            Self::Status(err) => crate::prepare::status_refusal(err).unwrap_or("computer_offline"),
        }
    }
}
