//! Cached outbound peer connection handle, scope keys, and prepare outcomes.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

use sigo_channel::error::MuxError;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, MuxStream};
use sigo_protocol::METHOD_PEER_ENVIRONMENT_TARGET_TERMINAL_RECORDS;
use sigo_protocol::environment::v1::GetRemoteStatusResponse;
use sigo_rpc::{OpenHeader, RpcClient, encode_open_header, new_trace_id};
use sigo_service_client::ServiceError;
use sigo_types::sync::MutexExt;

pub(crate) const DESKTOP_WORKBENCH_ORIGIN: &str = "sigo-local://workbench";
pub(crate) const CHANNEL_ENROLLMENT_INTENT: &str = "access.enroll";
pub(crate) const MAX_CACHED_PEERS: usize = 32;

/// Cached session identity: `(service_origin, account, linked_at, source_gen, target_env,
/// target_gen, target_public_key)`.
pub(crate) type PeerScopeKey = (String, String, i64, String, String, String, String);

/// Serialization key for prepare: `(service_origin, target_environment_id)`.
pub(crate) type PeerLockKey = (String, String);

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
            trace_id: new_trace_id(),
        };
        let metadata = encode_open_header(&header);
        self.session.open_stream(
            StreamOptions::new(StreamPriority::InteractiveTerminal)
                .with_compressible(false)
                .with_metadata(metadata),
        )
    }
}

pub(crate) struct ReadyRemotePeer {
    pub(crate) scope: PeerScopeKey,
    pub(crate) peer: Arc<CachedRemotePeer>,
    pub(crate) status: GetRemoteStatusResponse,
    pub(crate) source_id: String,
    pub(crate) source_generation: String,
    pub(crate) target_generation: String,
}

pub(crate) enum PrepareOutcome {
    Ready(Box<ReadyRemotePeer>),
    Pending { code: String, expires_at_ms: i64 },
    Error(&'static str),
}

pub(crate) fn classify_relay_service_error(err: &ServiceError) -> &'static str {
    match err {
        ServiceError::WebSocket(msg) => classify_relay_close_reason(msg),
        ServiceError::Unauthorized => "sign_in_required",
        _ => "failed",
    }
}

pub(crate) fn classify_relay_close_reason(reason: &str) -> &'static str {
    if reason.contains("4406")
        || reason.contains("environment_update_required")
        || reason.contains("4426")
    {
        "update_daemon"
    } else {
        "computer_offline"
    }
}

#[cfg(test)]
mod tests {
    use super::classify_relay_close_reason;

    #[test]
    fn classify_relay_close_maps_4406_and_legacy_reason_to_update_daemon() {
        assert_eq!(
            classify_relay_close_reason("relay closed (4406): environment_update_required"),
            "update_daemon"
        );
        assert_eq!(
            classify_relay_close_reason("environment_update_required"),
            "update_daemon"
        );
        assert_eq!(classify_relay_close_reason("4426"), "update_daemon");
        assert_eq!(
            classify_relay_close_reason("relay closed (4404): environment_offline"),
            "computer_offline"
        );
    }
}
