//! Host composition of the Relay service.

use std::sync::Arc;

use sigo_relay_host::RelayHost;

use crate::rpc_router::DaemonRouter;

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
