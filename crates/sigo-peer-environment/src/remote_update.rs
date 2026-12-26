//! Per-Host admission for authenticated remote runtime updates.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use sigo_types::RemoteUpdateCallback;
use tokio_util::task::TaskTracker;

/// Advertised only when this Host has a signed update callback.
pub const REMOTE_RUNTIME_UPDATE_FEATURE: &str = "remote-runtime-update";

/// A Host and its cloned PeerEnvironment services share a single in-flight update.
#[derive(Clone)]
pub struct RemoteUpdater {
    callback: RemoteUpdateCallback,
    in_flight: Arc<AtomicBool>,
}

impl std::fmt::Debug for RemoteUpdater {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RemoteUpdater(<callback>)")
    }
}

impl RemoteUpdater {
    #[must_use]
    pub fn new(callback: RemoteUpdateCallback) -> Self {
        Self {
            callback,
            in_flight: Arc::new(AtomicBool::new(false)),
        }
    }

    pub(crate) fn start(&self, tasks: &TaskTracker, port: Option<u16>) {
        if self.in_flight.swap(true, Ordering::AcqRel) {
            return;
        }
        let guard = InFlight(Arc::clone(&self.in_flight));
        let callback = Arc::clone(&self.callback);
        drop(tasks.spawn(async move {
            let _guard = guard;
            if let Err(err) = callback(port).await {
                tracing::warn!(error = %err, "signed remote runtime update failed");
            }
        }));
    }
}

/// Reset admission on completion, failure or cancellation, including before the first poll.
struct InFlight(Arc<AtomicBool>);

impl Drop for InFlight {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}
