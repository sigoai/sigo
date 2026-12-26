//! Broadcast events emitted by the core connection pool and terminal streams.

use std::path::PathBuf;

use sigo_types::id::{CoreId, StreamId};
use sigo_types::time::UnixMs;

/// Core/stream lifecycle event broadcast to host daemon subsystems without layout or inbox deps.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CoreStreamEvent {
    CoreConnected {
        core_id: CoreId,
        socket_path: PathBuf,
        at: UnixMs,
    },
    CoreLost {
        core_id: CoreId,
        stage: String,
        code: String,
        at: UnixMs,
    },
    StreamClosed {
        stream_id: StreamId,
        at: UnixMs,
    },
}
