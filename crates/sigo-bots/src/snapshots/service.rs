//! Protobuf `sigo.bots.v1.BotSnapshotsService` RPC handlers inside `sigo-bots` (SIGO-867).

use std::sync::Arc;

use sigo_protocol::bots::v1::{
    BotSnapshotsService, ExportMigrationRequest, ExportMigrationResponse, GetSnapshotKeyRequest,
    GetSnapshotKeyResponse, ImportMigrationRequest, ImportMigrationResponse,
    PublishSnapshotsRequest, PublishSnapshotsResponse,
};
use sigo_rpc::{RpcAuthorizer, Trailer, WorkbenchCall};

use crate::bots_service::BotsServiceState;
use crate::snapshots::migration::{export_bot_migration, import_bot_migration};
use crate::snapshots::publisher::BotSnapshotPublisher;

/// Shared state backing `sigo.bots.v1.BotSnapshotsService`.
#[derive(Clone)]
pub struct BotSnapshotsServiceState {
    pub bots: Arc<BotsServiceState>,
    pub publisher: BotSnapshotPublisher,
}

impl BotSnapshotsServiceState {
    pub fn new(bots: Arc<BotsServiceState>, publisher: BotSnapshotPublisher) -> Self {
        Self { bots, publisher }
    }

    pub fn get_snapshot_key(&self) -> GetSnapshotKeyResponse {
        let key = self.publisher.key();
        GetSnapshotKeyResponse {
            environment_id: self.bots.environment_id.to_string(),
            key_id: key.key_id.into_inner(),
            key_base64_url: key.key_base64_url.expose_secret().to_owned(),
        }
    }
}

/// Generated RPC service adapter for `sigo.bots.v1.BotSnapshotsService`.
pub struct BotSnapshotsRpc {
    state: Arc<BotSnapshotsServiceState>,
}

impl BotSnapshotsRpc {
    pub fn new(state: Arc<BotSnapshotsServiceState>) -> Self {
        Self { state }
    }
}

impl<A: RpcAuthorizer> BotSnapshotsService<A> for BotSnapshotsRpc
where
    A::WorkbenchCtx: WorkbenchCall,
{
    fn get_snapshot_key(
        &self,
        _caller: A::WorkbenchCtx,
        _request: GetSnapshotKeyRequest,
    ) -> impl Future<Output = Result<GetSnapshotKeyResponse, Trailer>> + Send {
        std::future::ready({
            let _lease = self.state.bots.core.activity.acquire_lease();
            Ok(self.state.get_snapshot_key())
        })
    }

    async fn publish_snapshots(
        &self,
        _caller: A::WorkbenchCtx,
        _request: PublishSnapshotsRequest,
    ) -> Result<PublishSnapshotsResponse, Trailer> {
        let _lease = self.state.bots.core.activity.acquire_lease();
        Ok(self.state.publisher.publish_all_now().await)
    }

    async fn export_migration(
        &self,
        _caller: A::WorkbenchCtx,
        request: ExportMigrationRequest,
    ) -> Result<ExportMigrationResponse, Trailer> {
        let _lease = self.state.bots.core.activity.acquire_lease();
        export_bot_migration(&self.state.bots, request).await
    }

    async fn import_migration(
        &self,
        _caller: A::WorkbenchCtx,
        request: ImportMigrationRequest,
    ) -> Result<ImportMigrationResponse, Trailer> {
        let _lease = self.state.bots.core.activity.acquire_lease();
        let resp = import_bot_migration(&self.state.bots, request).await?;
        self.state.publisher.schedule_publish();
        Ok(resp)
    }
}
