//! Protobuf `sigo.bots.v1.BotSnapshotsService` RPC handlers inside `sigo-runtime` (SIGO-867).

use std::sync::Arc;

use prost::Message;
use sigo_protocol::bots::v1::{
    ExportMigrationRequest, GetSnapshotKeyRequest, GetSnapshotKeyResponse, ImportMigrationRequest,
    PublishSnapshotsRequest,
};
use sigo_protocol::{
    DOMAIN_CODE_INVALID_REQUEST, METHOD_BOT_SNAPSHOTS_EXPORT_MIGRATION,
    METHOD_BOT_SNAPSHOTS_GET_KEY, METHOD_BOT_SNAPSHOTS_IMPORT_MIGRATION,
    METHOD_BOT_SNAPSHOTS_PUBLISH,
};
use sigo_rpc::{RpcServer, StatusCode, Trailer};

use crate::bots_service::BotsServiceState;
use crate::routines::RoutinesServiceState;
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

/// Registers all 4 `sigo.bots.v1.BotSnapshotsService` Protobuf handlers on `server`.
pub fn register_bot_snapshots_handlers(server: &RpcServer, state: Arc<BotSnapshotsServiceState>) {
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_BOT_SNAPSHOTS_GET_KEY, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.bots.activity.acquire_lease();
                let _ = GetSnapshotKeyRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid GetSnapshotKeyRequest: {err}"),
                    )
                })?;
                Ok(state.get_snapshot_key().encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(METHOD_BOT_SNAPSHOTS_PUBLISH, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.bots.activity.acquire_lease();
                let _ = PublishSnapshotsRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid PublishSnapshotsRequest: {err}"),
                    )
                })?;
                let resp = state.publisher.publish_all_now().await;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(
            METHOD_BOT_SNAPSHOTS_EXPORT_MIGRATION,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let _lease = state.bots.activity.acquire_lease();
                    let req = ExportMigrationRequest::decode(body.as_slice()).map_err(|err| {
                        Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            format!("Invalid ExportMigrationRequest: {err}"),
                        )
                    })?;
                    let resp = export_bot_migration(&state.bots, &state.routines, req).await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(
            METHOD_BOT_SNAPSHOTS_IMPORT_MIGRATION,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let _lease = state.bots.activity.acquire_lease();
                    let req = ImportMigrationRequest::decode(body.as_slice()).map_err(|err| {
                        Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            format!("Invalid ImportMigrationRequest: {err}"),
                        )
                    })?;
                    let resp = import_bot_migration(&state.bots, &state.routines, req).await?;
                    state.publisher.schedule_publish();
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }
}
