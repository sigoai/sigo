//! Cached outbound peer connection handle, scope keys, and prepare outcomes.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use sigo_channel::error::MuxError;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, MuxStream};
use sigo_protocol::METHOD_PEER_ENVIRONMENT_TARGET_TERMINAL_RECORDS;
use sigo_protocol::environment::v1::{
    EnvironmentServiceClient, GetRemoteStatusResponse, PingRequest,
};
use sigo_rpc::{OpenHeader, RpcCallOptions, RpcClient, RpcError, encode_open_header, new_trace_id};
use sigo_types::id::{AccountId, EnvironmentId};
use sigo_types::sync::MutexExt;

pub(crate) const MAX_CACHED_PEERS: usize = 32;

/// How long a call that broke off waits for its channel to report its own close.
const CLOSE_SETTLE: Duration = Duration::from_millis(500);

/// How long a Computer that left a call without an answer has to answer a ping.
const PING_TIMEOUT_MS: u64 = 5_000;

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

    /// Whether the other Computer still answers on this channel. An error is an answer too.
    pub(crate) async fn answers(&self) -> bool {
        let opts = RpcCallOptions {
            deadline_ms: PING_TIMEOUT_MS,
            ..Default::default()
        };
        !matches!(
            EnvironmentServiceClient::new(self.rpc.clone())
                .ping(&PingRequest {}, opts)
                .await,
            Err(RpcError::DeadlineExceeded | RpcError::Mux(_))
        )
    }

    pub(crate) fn pending_snapshot(&self) -> Option<(String, i64)> {
        self.pending.lock_unpoisoned().clone()
    }

    pub(crate) fn set_pending(&self, next: Option<(String, i64)>) {
        *self.pending.lock_unpoisoned() = next;
    }

    pub(crate) fn open_target_terminal_records_stream(&self) -> Result<MuxStream, MuxError> {
        let header = OpenHeader {
            method: METHOD_PEER_ENVIRONMENT_TARGET_TERMINAL_RECORDS.to_owned(),
            deadline_ms: 0,
            trace_id: new_trace_id().to_string(),
        };
        let metadata = encode_open_header(&header);
        self.session.open_stream(
            &StreamOptions::new(StreamPriority::InteractiveTerminal)
                .with_compressible(false)
                .with_metadata(metadata),
        )
    }
}

pub(crate) struct ReadyRemotePeer {
    pub(crate) scope: PeerScopeKey,
    pub(crate) peer: Arc<CachedRemotePeer>,
    pub(crate) status: GetRemoteStatusResponse,
    pub(crate) source_id: EnvironmentId,
    pub(crate) source_generation: String,
    pub(crate) target_generation: String,
}

pub(crate) enum PrepareOutcome {
    Ready(Box<ReadyRemotePeer>),
    Pending { code: String, expires_at_ms: i64 },
    Error(&'static str),
}
