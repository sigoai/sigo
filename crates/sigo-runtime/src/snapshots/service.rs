//! Protobuf `sigo.bots.v1.BotSnapshotsService` RPC handlers inside `sigo-runtime` (SIGO-867).

use std::sync::Arc;

use sigo_protocol::bots::v1::{
    BotSnapshotsService, ExportMigrationRequest, ExportMigrationResponse, GetSnapshotKeyRequest,
    GetSnapshotKeyResponse, ImportMigrationRequest, ImportMigrationResponse,
    PublishSnapshotsRequest, PublishSnapshotsResponse,
};
use sigo_rpc::Trailer;

use crate::bots_service::BotsServiceState;
use crate::routines::RoutinesServiceState;
use crate::rpc_auth::{RuntimeAuthorizer, WorkbenchCtx};
use crate::snapshots::migration::{export_bot_migration, import_bot_migration};
use crate::snapshots::publisher::BotSnapshotPublisher;

/// Shared state backing `sigo.bots.v1.BotSnapshotsService`.
#[derive(Clone)]
pub struct BotSnapshotsServiceState {
    pub bots: Arc<BotsServiceState>,
    pub routines: Arc<RoutinesServiceState>,
    pub publisher: BotSnapshotPublisher,
}

impl BotSnapshotsServiceState {
    pub fn new(
        bots: Arc<BotsServiceState>,
        routines: Arc<RoutinesServiceState>,
        publisher: BotSnapshotPublisher,
    ) -> Self {
        Self {
            bots,
            routines,
            publisher,
        }
    }

    pub fn get_snapshot_key(&self) -> GetSnapshotKeyResponse {
        let key = self.publisher.key();
        GetSnapshotKeyResponse {
            environment_id: self.bots.environment_id.clone(),
            key_id: key.key_id.clone(),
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

impl BotSnapshotsService<RuntimeAuthorizer> for BotSnapshotsRpc {
    async fn get_snapshot_key(
        &self,
        _caller: WorkbenchCtx,
        _request: GetSnapshotKeyRequest,
    ) -> Result<GetSnapshotKeyResponse, Trailer> {
        let _lease = self.state.bots.activity.acquire_lease();
        Ok(self.state.get_snapshot_key())
    }

    async fn publish_snapshots(
        &self,
        _caller: WorkbenchCtx,
        _request: PublishSnapshotsRequest,
    ) -> Result<PublishSnapshotsResponse, Trailer> {
        let _lease = self.state.bots.activity.acquire_lease();
        Ok(self.state.publisher.publish_all_now().await)
    }

    async fn export_migration(
        &self,
        _caller: WorkbenchCtx,
        request: ExportMigrationRequest,
    ) -> Result<ExportMigrationResponse, Trailer> {
        let _lease = self.state.bots.activity.acquire_lease();
        export_bot_migration(&self.state.bots, &self.state.routines, request).await
    }

    async fn import_migration(
        &self,
        _caller: WorkbenchCtx,
        request: ImportMigrationRequest,
    ) -> Result<ImportMigrationResponse, Trailer> {
        let _lease = self.state.bots.activity.acquire_lease();
        let resp = import_bot_migration(&self.state.bots, &self.state.routines, request).await?;
        self.state.publisher.schedule_publish();
        Ok(resp)
    }
}
