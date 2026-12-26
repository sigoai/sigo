//! Wakes the Runtime after a revocation, so it replaces the snapshot key that the revoked device holds
//! and uploads the Bot snapshots again under the new one.

use std::path::PathBuf;
use tokio_util::sync::CancellationToken;

use sigo_access::{AccessEvent, AccessManager};
use tokio::sync::broadcast;

use crate::has_configured_work;
use crate::{RuntimeSupervisor, RuntimeWakeSource};

/// Runs until `shutdown`. A revocation that this loop misses, for example one made while the daemon
/// was stopped, takes effect when the Runtime starts next and before it uploads anything.
pub async fn rotate_snapshot_keys(
    access: AccessManager,
    runtime: RuntimeSupervisor,
    state_dir: PathBuf,
    shutdown: CancellationToken,
) {
    let mut events = access.subscribe_events();
    loop {
        let event = tokio::select! {
            biased;
            () = shutdown.cancelled() => return,
            event = events.recv() => event,
        };
        match event {
            Ok(AccessEvent::DeviceRevoked(_)) | Err(broadcast::error::RecvError::Lagged(_)) => {}
            Err(broadcast::error::RecvError::Closed) => return,
        }
        // Without a Bot there is no snapshot to protect.
        if !has_configured_work(&state_dir) {
            continue;
        }
        if let Err(error) = runtime.wake(RuntimeWakeSource::Request, None).await {
            tracing::warn!(
                %error,
                "The Runtime did not start to replace the Bot snapshot key"
            );
        }
    }
}
