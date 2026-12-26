//! Host composition of the Relay service.

use std::sync::Arc;

use sigo_relay_host::{RelayHost, RelayRuntime};
use sigo_types::BoxFuture;

use crate::rpc_router::DaemonRouter;
use crate::runtime_supervisor::RuntimeSupervisor;

mod rpc;

/// A dormant, unlinked computer must not start the projection task or open the Access store.
pub(crate) async fn has_linked_devices(state_dir: &std::path::Path) -> bool {
    let linked = sigo_environment_store::EnvironmentStore::new(state_dir)
        .read_link_snapshot()
        .await
        .ok()
        .flatten()
        .is_some_and(|link| link.ended.is_none());
    linked
        && sigo_access::OfflineAccess::new(sigo_access::Config::new(state_dir))
            .trusted_device_count()
            .await
            > 0
}

pub(crate) fn host(router: Arc<DaemonRouter>) -> Arc<RelayHost> {
    let state = router.host();
    Arc::new(RelayHost::new(
        sigo_environment_store::EnvironmentStore::new(&state.state_dir),
        state.relay_state.clone(),
        state.supervision.clone(),
        state.access.clone(),
        state.runtime.live_preview().clone(),
        Arc::new(state.runtime.clone()),
        router,
    ))
}

impl RelayRuntime for RuntimeSupervisor {
    fn active(&self) -> bool {
        self.active_pid().is_some()
    }

    fn next_wake_at(&self) -> Option<i64> {
        self.next_wake_at()
    }

    fn flush_and_stop(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            self.flush_snapshots_if_active().await;
            self.shutdown().await;
        })
    }

    fn has_webhooks(&self) -> bool {
        sigo_runtime_supervisor::has_webhook_endpoints(self.state_dir())
    }

    fn sync_webhooks(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            let _ = self.sync_relay_webhooks().await;
        })
    }

    fn deliver_webhook<'a>(&'a self, payload: &'a str) -> BoxFuture<'a, Option<String>> {
        Box::pin(async move {
            match self.deliver_relay_webhook(payload).await {
                Ok(result) => result.ack.then_some(result.delivery_id),
                Err(err) => {
                    tracing::warn!(error = %err, "Relay webhook delivery deferred; leaving unacked for retry");
                    None
                }
            }
        })
    }
}
