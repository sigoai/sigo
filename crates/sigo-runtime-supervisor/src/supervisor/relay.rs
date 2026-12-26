use sigo_relay_host::RelayRuntime;
use sigo_types::BoxFuture;

use super::RuntimeSupervisor;
use crate::has_webhook_endpoints;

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
        has_webhook_endpoints(self.state_dir())
    }

    fn sync_webhooks(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            let _ = self.sync_relay_webhooks().await;
        })
    }

    fn deliver_webhook<'a>(&'a self, payload: &'a str) -> BoxFuture<'a, Option<String>> {
        Box::pin(async move {
            match self.deliver_relay_webhook(payload).await {
                Ok(result) => result.ack.then(|| result.delivery_id.into_inner()),
                Err(err) => {
                    tracing::warn!(error = %err, "Relay webhook delivery deferred; leaving unacked for retry");
                    None
                }
            }
        })
    }
}
