//! RPC boundary for encrypted Bot snapshots and migration.

use std::str::FromStr;
use std::sync::Arc;

use sigo_protocol::bots::v1::{
    BotSnapshotsService, ExportMigrationRequest, ExportMigrationResponse, GetSnapshotKeyRequest,
    GetSnapshotKeyResponse, ImportMigrationRequest, ImportMigrationResponse, LocalTaskState,
    PublishSnapshotsRequest, PublishSnapshotsResponse, RepointWebhookRouteTarget, RunningLocalTask,
    TaskAttemptState,
};
use sigo_rpc::{RpcAuthorizer, Trailer, WorkbenchCall};
use sigo_types::error::IntoDomainError;
use sigo_types::id::{BotId, IdError, TaskId};
use sigo_types::secret::SecretString;

use crate::attempts::{Attempts, AttemptsError};
use crate::bots_service::BotsServiceState;
use crate::local_tasks::LocalTaskWork;
use crate::presets::is_valid_runtime_target;

use super::crypto::is_valid_snapshot_key;
use super::migration::{
    ActiveTaskMode, ExportMigration, ExportResult, ImportMigration, ImportResult, MigrationError,
    export_bot_migration, import_bot_migration, require_migration_available,
};
use super::migration_helpers::{is_valid_sha256_hex, is_valid_uuid};
use super::moved_work::{RunningTask, WorkUnderWay};
use super::service::BotSnapshotsServiceState;

const MAX_MIGRATION_CIPHERTEXT_BYTES: usize = 16 * 1024 * 1024;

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
            let key = self.state.publisher.key();
            Ok(GetSnapshotKeyResponse {
                environment_id: self.state.bots.environment_id.to_string(),
                key_id: key.key_id.into_inner(),
                key_base64_url: key.key_base64_url.expose_secret().to_owned(),
            })
        })
    }

    async fn publish_snapshots(
        &self,
        _caller: A::WorkbenchCtx,
        _request: PublishSnapshotsRequest,
    ) -> Result<PublishSnapshotsResponse, Trailer> {
        let _lease = self.state.bots.core.activity.acquire_lease();
        let result = self.state.publisher.publish_all_now().await;
        Ok(PublishSnapshotsResponse {
            published: result.published,
            has_presence_seq: result.presence_seq.is_some(),
            presence_seq: result.presence_seq.unwrap_or_default(),
            bots_published: result.bots_published,
        })
    }

    async fn export_migration(
        &self,
        _caller: A::WorkbenchCtx,
        request: ExportMigrationRequest,
    ) -> Result<ExportMigrationResponse, Trailer> {
        let _lease = self.state.bots.core.activity.acquire_lease();
        export_migration(&self.state.bots, request).await
    }

    async fn import_migration(
        &self,
        _caller: A::WorkbenchCtx,
        request: ImportMigrationRequest,
    ) -> Result<ImportMigrationResponse, Trailer> {
        let _lease = self.state.bots.core.activity.acquire_lease();
        let resp = import_migration(&self.state.bots, request).await?;
        self.state.publisher.schedule_publish();
        Ok(resp)
    }
}

impl LocalTaskWork {
    /// The Tasks of `bot` as a client sees them now.
    pub(super) async fn under_way(&self, bot: &BotId) -> Result<WorkUnderWay, AttemptsError> {
        let (work, bot) = (self.clone(), bot.clone());
        let read = self.attempts.snapshot(move |_, conn| {
            let mut under_way = WorkUnderWay::default();
            for id in Attempts::tasks_of(conn, &bot)? {
                let task = work.show(conn, &id)?;
                under_way.for_owner += u32::from(task.state() == LocalTaskState::NeedsYou);
                let unfinished =
                    |state| matches!(state, TaskAttemptState::Queued | TaskAttemptState::Running);
                let mut attempts = task.attempts.iter();
                if attempts.any(|attempt| unfinished(attempt.state())) {
                    under_way.active.push(RunningTask {
                        task: id,
                        title: task.title,
                    });
                }
            }
            Ok(under_way)
        });
        read.await
    }
}

fn parse_id<T: FromStr<Err = IdError>>(
    value: &str,
    message: &'static str,
) -> Result<T, MigrationError> {
    value
        .parse()
        .map_err(|source| MigrationError::InvalidId { message, source })
}

fn trailer(err: MigrationError) -> Trailer {
    err.into_domain_error().into()
}

pub(super) async fn export_migration(
    bots: &Arc<BotsServiceState>,
    request: ExportMigrationRequest,
) -> Result<ExportMigrationResponse, Trailer> {
    require_migration_available(bots).map_err(trailer)?;
    let input = ExportMigration::try_from(request).map_err(trailer)?;
    let result = export_bot_migration(bots, input).await.map_err(trailer)?;
    Ok(result.into())
}

pub(super) async fn import_migration(
    bots: &Arc<BotsServiceState>,
    request: ImportMigrationRequest,
) -> Result<ImportMigrationResponse, Trailer> {
    require_migration_available(bots).map_err(trailer)?;
    let input = ImportMigration::try_from(request).map_err(trailer)?;
    let result = import_bot_migration(bots, input).await.map_err(trailer)?;
    Ok(result.into())
}

impl TryFrom<ExportMigrationRequest> for ExportMigration {
    type Error = MigrationError;

    fn try_from(req: ExportMigrationRequest) -> Result<Self, Self::Error> {
        let bot_id = parse_id(req.bot_id.trim(), "Invalid botId.")?;
        let target = req.target_environment_id.trim();
        if target.is_empty()
            || target.len() > 128
            || !is_valid_runtime_target(req.target_runtime.trim())
        {
            return Err(MigrationError::Invalid("Invalid ExportMigrationRequest."));
        }
        let target_environment_id = parse_id(target, "Invalid targetEnvironmentId.")?;
        let mode = match req.active_task_mode.as_str() {
            "" | "wait" => ActiveTaskMode::Wait,
            "interrupt" => ActiveTaskMode::Interrupt,
            _ => return Err(MigrationError::Invalid("Invalid activeTaskMode.")),
        };
        let migration_id = if req.migration_id.is_empty() {
            None
        } else {
            if !is_valid_uuid(&req.migration_id) {
                return Err(MigrationError::Invalid("Invalid migrationId."));
            }
            Some(parse_id(&req.migration_id, "Invalid migrationId.")?)
        };
        let encryption_key = if req.encryption_key_base64_url.is_empty() {
            None
        } else {
            if !is_valid_snapshot_key(&req.encryption_key_base64_url) {
                return Err(MigrationError::Invalid("Invalid encryptionKeyBase64Url."));
            }
            Some(SecretString::new(req.encryption_key_base64_url))
        };
        Ok(Self {
            bot_id,
            target_environment_id,
            mode: if req.check_only {
                ActiveTaskMode::CheckOnly
            } else {
                mode
            },
            migration_id,
            encryption_key,
        })
    }
}

impl TryFrom<ImportMigrationRequest> for ImportMigration {
    type Error = MigrationError;

    fn try_from(req: ImportMigrationRequest) -> Result<Self, Self::Error> {
        let bot_id = parse_id(req.bot_id.trim(), "Invalid botId.")?;
        let migration = req.migration_id.trim();
        let source_env = req.source_environment_id.trim();
        let target_runtime = req.target_runtime.trim();
        if migration.is_empty()
            || migration.len() > 128
            || source_env.is_empty()
            || source_env.len() > 128
            || !is_valid_runtime_target(target_runtime)
            || req.ciphertext.len() < 16
            || req.ciphertext.len() > MAX_MIGRATION_CIPHERTEXT_BYTES
            || !is_valid_sha256_hex(&req.content_hash)
            || !is_valid_snapshot_key(&req.key_base64_url)
        {
            return Err(MigrationError::Invalid("Invalid ImportMigrationRequest."));
        }
        Ok(Self {
            bot_id,
            migration_id: parse_id(migration, "Invalid migrationId.")?,
            source_environment_id: parse_id(source_env, "Invalid sourceEnvironmentId.")?,
            target_runtime: target_runtime.to_owned(),
            ciphertext: req.ciphertext,
            content_hash: req.content_hash,
            key: SecretString::new(req.key_base64_url),
        })
    }
}

impl From<ExportResult> for ExportMigrationResponse {
    fn from(result: ExportResult) -> Self {
        match result {
            ExportResult::ActiveTasks(waiting) => Self {
                status: "active_tasks_running".to_owned(),
                active_tasks: waiting
                    .active
                    .into_iter()
                    .map(|running| RunningLocalTask {
                        task_id: running.task.into_inner(),
                        title: running.title,
                    })
                    .collect(),
                pending_acceptance_count: waiting.for_owner,
                ..Self::default()
            },
            ExportResult::Ready {
                migration_id,
                bot_id,
                source_environment_id,
                source_environment_name,
                ciphertext,
                content_hash,
                key,
                interrupted_task_ids,
                pending_acceptance_preserved_count,
            } => Self {
                status: "ready".to_owned(),
                migration_id: migration_id.into_inner(),
                bot_id: bot_id.into_inner(),
                source_environment_id: source_environment_id.into_inner(),
                source_environment_name,
                ciphertext,
                content_hash,
                key_base64_url: key.expose_secret().to_owned(),
                interrupted_task_ids: interrupted_task_ids
                    .into_iter()
                    .map(TaskId::into_inner)
                    .collect(),
                pending_acceptance_preserved_count,
                ..Self::default()
            },
        }
    }
}

impl From<ImportResult> for ImportMigrationResponse {
    fn from(result: ImportResult) -> Self {
        Self {
            bot: Some(result.bot.into()),
            webhook_routes_to_repoint: result
                .webhook_routes_to_repoint
                .into_iter()
                .map(|target| RepointWebhookRouteTarget {
                    route_id: target.route_id.into_inner(),
                    routine_id: target.routine_id.into_inner(),
                    bot_id: target.bot_id.into_inner(),
                    target_environment_id: target.target_environment_id.into_inner(),
                    target_ingress_public_key: target.target_ingress_public_key,
                })
                .collect(),
            imported_skills_count: result.imported_skills_count,
            imported_routines_count: result.imported_routines_count,
            imported_tasks_count: result.imported_tasks_count,
        }
    }
}
