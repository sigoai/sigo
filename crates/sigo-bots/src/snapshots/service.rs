use std::sync::Arc;

use crate::bots_service::BotsServiceState;
use crate::snapshots::publisher::BotSnapshotPublisher;

pub use super::rpc::BotSnapshotsRpc;

/// Shared state for Bot snapshots and migration.
#[derive(Clone)]
pub struct BotSnapshotsServiceState {
    pub bots: Arc<BotsServiceState>,
    pub publisher: BotSnapshotPublisher,
}

impl BotSnapshotsServiceState {
    pub fn new(bots: Arc<BotsServiceState>, publisher: BotSnapshotPublisher) -> Self {
        Self { bots, publisher }
    }
}
