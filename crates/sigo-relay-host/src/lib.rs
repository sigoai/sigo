//! Relay host ownership, with the daemon supplying only dispatch and Runtime ports.

mod cloud_host;
mod relay_channel_keys;
mod relay_link;
mod relay_responder;

use sigo_environment_store::EnvironmentStore;
use std::sync::Arc;

use sigo_access::{AccessManager, RelayDeviceContext, SessionCaller};
use sigo_channel::session::{MuxSession, MuxStream};
use sigo_host_state::SupervisionRegistry;
use sigo_live_preview::LivePreviewBroker;
use sigo_types::BoxFuture;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

pub use cloud_host::{CloudHeartbeatReport, CloudHostConfig, CloudHostReporter, QuotaFlushHook};
pub use relay_channel_keys::{
    ChannelKeyError, ChannelKeySet, EnvironmentChannelKey, load_or_rotate_channel_keys,
};
pub use relay_link::{RelayHealth, RelayState, RelaySupervisor, follow_listed_name, report_origin};
pub use relay_responder::{accept_relay_channel_with_token, relay_data_channel_to_carrier};

/// Resume position from a trusted device's early Inbox subscription.
#[derive(Debug, PartialEq, Eq)]
pub struct InboxResume {
    pub id: sigo_types::id::InboxCursorId,
    pub seq: std::num::NonZeroU64,
}

/// The daemon owns RPC routing and the services behind its accepted sessions.
pub trait SessionDispatch: Send + Sync {
    fn attach(&self, device: Arc<RelayDeviceContext>) -> BoxFuture<'_, ()>;
    fn subscribe_inbox(
        &self,
        session: &MuxSession,
        resume: Option<InboxResume>,
        tracker: &TaskTracker,
        token: CancellationToken,
    );
    fn dispatch(
        &self,
        stream: MuxStream,
        caller: SessionCaller,
        token: CancellationToken,
    ) -> BoxFuture<'_, ()>;
}

/// Facts and operations used by the Relay and Cloud lifecycle without owning Runtime launch.
pub trait RelayRuntime: Send + Sync + 'static {
    fn active(&self) -> bool;
    fn next_wake_at(&self) -> Option<i64>;
    fn flush_and_stop(&self) -> BoxFuture<'_, ()>;
    fn has_webhooks(&self) -> bool;
    fn sync_webhooks(&self) -> BoxFuture<'_, ()>;
    fn deliver_webhook<'a>(&'a self, payload: &'a str) -> BoxFuture<'a, Option<String>>;
}

/// Shared handles for one Host. The supervisor owns the control link and its session tasks.
pub struct RelayHost {
    store: EnvironmentStore,
    relay_state: RelayState,
    supervision: SupervisionRegistry,
    access: AccessManager,
    live_preview: LivePreviewBroker,
    runtime: Arc<dyn RelayRuntime>,
    dispatch: Arc<dyn SessionDispatch>,
}

impl RelayHost {
    pub fn new(
        store: EnvironmentStore,
        relay_state: RelayState,
        supervision: SupervisionRegistry,
        access: AccessManager,
        live_preview: LivePreviewBroker,
        runtime: Arc<dyn RelayRuntime>,
        dispatch: Arc<dyn SessionDispatch>,
    ) -> Self {
        Self {
            store,
            relay_state,
            supervision,
            access,
            live_preview,
            runtime,
            dispatch,
        }
    }
}
