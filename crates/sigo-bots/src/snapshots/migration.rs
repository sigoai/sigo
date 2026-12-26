//! E2E-encrypted Bot migration export/import with atomic SQLite transaction and
//! destination X25519 webhook ingress key rotation (ADR-0030, ADR-0072, SIGO-867).
use sigo_types::id::{BotId, EnvironmentId, IdError, MigrationId, RoutineId, TaskId};

use std::collections::HashMap;
use std::sync::Arc;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_store::StoreError;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::secret::SecretString;
use sigo_types::time::UnixMs;
use thiserror::Error;
use uuid::Uuid;

use crate::bots_service::BotsServiceState;

use super::migration_helpers::{
    ImportDestination, export_skills_bundle, import_bot_core_tx, import_skills_tx,
    list_proofs_json_for_bot,
};
use crate::records::BotSummary;
use crate::snapshots::crypto::{
    SnapshotCryptoError, bot_migration_bundle_aad, decrypt_e2e_json, encrypt_e2e_json,
    generate_snapshot_key, sha256_hex_str,
};
use crate::tasks::store::BotTask;
use crate::turns::compaction::ConstraintLedgerEntry;
use crate::turns::store::{context_tainted_conn, query_compaction_mirror};
use crate::turns::{bot_item_to_json, bot_summary_to_json};
use sigo_routines::{
    BotRoutinesMigrationBundle, PreparedWebhookKeys, RepointedWebhookRoute, RoutineCryptoError,
    RoutineMigrationEntry, RoutineTrigger, WebhookRouteMigrationRecord,
    generate_webhook_crypto_material,
};

/// Version 2 leaves the webhook secrets behind and says what the model context holds (SIGO-1265,
/// SIGO-1230).
const BUNDLE_VERSION: u32 = 2;

#[derive(Debug, Error)]
pub(super) enum MigrationError {
    #[error("{0}")]
    Invalid(&'static str),
    #[error("{message}")]
    InvalidId {
        message: &'static str,
        #[source]
        source: IdError,
    },
    #[error("Bot not found.")]
    BotNotFound,
    #[error("Migration ciphertext hash mismatch.")]
    HashMismatch,
    #[error("Failed to decrypt migration bundle.")]
    Decryption(#[source] SnapshotCryptoError),
    #[error("Invalid migration bundle payload.")]
    InvalidBundle(#[source] serde_json::Error),
    #[error("Migration bundle version or botId mismatch.")]
    BundleMismatch,
    #[error("{0}")]
    Store(#[from] StoreError),
    #[error("{0}")]
    Document(#[from] std::io::Error),
    #[error("{0}")]
    RoutineRead(#[source] DomainError),
    #[error("{0}")]
    Crypto(#[from] SnapshotCryptoError),
    #[error("{0}")]
    WebhookCrypto(#[from] RoutineCryptoError),
    #[error("{0}")]
    Blocked(#[source] DomainError),
}

impl IntoDomainError for MigrationError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = match self {
            Self::Blocked(err) => return err,
            Self::Crypto(err) => return err.into_domain_error(),
            Self::WebhookCrypto(err) => return err.into_domain_error(),
            Self::Invalid(_) | Self::InvalidId { .. } => {
                (ErrorKind::InvalidArgument, codes::INVALID_REQUEST)
            }
            Self::BotNotFound => (ErrorKind::NotFound, codes::BOT_NOT_FOUND),
            Self::HashMismatch => (ErrorKind::InvalidArgument, codes::HASH_MISMATCH),
            Self::Decryption(_) => (ErrorKind::InvalidArgument, codes::DECRYPTION_FAILED),
            Self::InvalidBundle(_) | Self::BundleMismatch => {
                (ErrorKind::InvalidArgument, codes::INVALID_BUNDLE)
            }
            Self::Store(_) | Self::Document(_) | Self::RoutineRead(_) => (ErrorKind::Internal, ""),
        };
        DomainError::new(kind, code, self.to_string())
    }
}

pub(super) enum ActiveTaskMode {
    Wait,
    Interrupt,
    CheckOnly,
}

pub(super) struct ExportMigration {
    pub bot_id: BotId,
    pub target_environment_id: EnvironmentId,
    pub mode: ActiveTaskMode,
    pub migration_id: Option<MigrationId>,
    pub encryption_key: Option<SecretString>,
}

pub(super) enum ExportResult {
    ActiveTasks {
        tasks: Vec<BotTask>,
        pending_acceptance_count: u32,
    },
    Ready {
        migration_id: MigrationId,
        bot_id: BotId,
        source_environment_id: EnvironmentId,
        source_environment_name: String,
        ciphertext: String,
        content_hash: String,
        key: SecretString,
        interrupted_task_ids: Vec<TaskId>,
        pending_acceptance_preserved_count: u32,
    },
}

pub(super) struct ImportMigration {
    pub migration_id: MigrationId,
    pub bot_id: BotId,
    pub source_environment_id: EnvironmentId,
    pub target_runtime: String,
    pub ciphertext: String,
    pub content_hash: String,
    pub key: SecretString,
}

#[derive(Debug)]
pub(super) struct ImportResult {
    pub bot: BotSummary,
    pub webhook_routes_to_repoint: Vec<RepointedWebhookRoute>,
    pub imported_skills_count: u32,
    pub imported_routines_count: u32,
    pub imported_tasks_count: u32,
}

pub use sigo_connectors::ConnectorMigrationGrant as BotMigrationGrantRecord;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillsMigrationBinding {
    pub skill_ref: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillsMigrationBundle {
    pub format_version: u32,
    #[serde(default)]
    pub bundles: Vec<Value>,
    #[serde(default)]
    pub bindings: Vec<SkillsMigrationBinding>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotCoreMigrationData {
    pub bot: Value,
    pub next_task_number: u32,
    pub soul: String,
    pub memory: String,
    #[serde(default)]
    pub items: Vec<Value>,
    #[serde(default)]
    pub tasks: Vec<Value>,
    #[serde(default)]
    pub decision_cards: Vec<Value>,
    #[serde(default)]
    pub delegated_answers: Vec<Value>,
    #[serde(default)]
    pub proofs: Vec<Value>,
    /// A bundle of version 1 has none.
    #[serde(default)]
    pub context: Option<ContextMigrationData>,
}

/// What the model context holds of the conversation: `summary` and `constraints` in place of the
/// items up to `compacted_through_seq`, and every item after it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextMigrationData {
    pub compacted_through_seq: u32,
    pub summary: String,
    pub constraints: Vec<ConstraintLedgerEntry>,
    /// Whether it holds untrusted content. The turns that read it stay behind.
    pub tainted: bool,
}

impl ContextMigrationData {
    /// Nobody knows what the Bot forgot, so all of the conversation counts, as tainted.
    pub(super) fn unknown() -> Self {
        Self {
            compacted_through_seq: 0,
            summary: String::new(),
            constraints: Vec::new(),
            tainted: true,
        }
    }

    fn read(conn: &Connection, bot_id: &BotId) -> Result<Self, StoreError> {
        let tainted = context_tainted_conn(conn, bot_id)?;
        let checkpoint = query_compaction_mirror(conn, bot_id)?;
        let (compacted_through_seq, summary, constraints) =
            checkpoint.map_or_else(Default::default, |checkpoint| {
                (
                    checkpoint.compacted_through_seq,
                    checkpoint.summary,
                    checkpoint.constraints,
                )
            });
        Ok(Self {
            compacted_through_seq,
            summary,
            constraints,
            tainted,
        })
    }
}

/// Complete E2E-encrypted Bot migration bundle matching `botMigrationBundleSchema` in TS.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotMigrationBundle {
    pub version: u32,
    pub source_environment_id: EnvironmentId,
    pub source_environment_name: String,
    pub exported_at: i64,
    pub core: BotCoreMigrationData,
    pub skills: SkillsMigrationBundle,
    pub routines: BotRoutinesMigrationBundle,
    #[serde(default)]
    pub connector_grants: Vec<BotMigrationGrantRecord>,
}

pub(super) fn require_migration_available(bots: &BotsServiceState) -> Result<(), MigrationError> {
    match &bots.migration_blocked {
        Some(reason) => Err(MigrationError::Blocked(reason.clone())),
        None => Ok(()),
    }
}

/// Builds a complete plaintext [`BotMigrationBundle`] for `bot_id` (used both by explicit
/// `ExportMigration` RPC and by background `migration-snapshot` publishing).
pub(super) async fn build_migration_bundle(
    bots: &BotsServiceState,
    bot_id: &BotId,
    exported_at: i64,
) -> Result<Option<BotMigrationBundle>, MigrationError> {
    require_migration_available(bots)?;
    let Some(bot) = bots.core.bot_store.get_bot(bot_id).await? else {
        return Ok(None);
    };
    let items = bots.core.bot_store.list_items(bot_id).await?;
    let soul = bots
        .core
        .files
        .read_document(bot_id, "soul")
        .await?
        .unwrap_or_default();
    let memory = bots
        .core
        .files
        .read_document(bot_id, "memory")
        .await?
        .unwrap_or_default();
    let tasks = bots.core.task_store.list_tasks(Some(bot_id)).await?;
    let cards = bots.core.turn_store.list_decision_cards(bot_id).await?;
    let delegated = bots.core.task_store.list_delegated_answers(bot_id).await?;

    let bid = bot_id.to_owned();
    let (next_task_number, proofs, skills, connector_grants, context) = bots
        .core
        .store
        .sqlite()
        .read_async(move |conn| {
            let next_num: u32 = conn
                .query_row(
                    "SELECT next_task_number FROM bot_bots WHERE id = ?1",
                    params![bid.as_str()],
                    |r| r.get(0),
                )
                .unwrap_or(1)
                .max(1);
            let proofs = list_proofs_json_for_bot(conn, &bid)?;
            let skills = export_skills_bundle(conn, &bid)?;
            let grants = sigo_connectors::ConnectorsServiceState::export_bot_grants(conn, &bid)?;
            let context = ContextMigrationData::read(conn, &bid)?;
            Ok((next_num, proofs, skills, grants, context))
        })
        .await?;

    let (notifications_muted, routine_entries) = if let Some(routines) = bots.routines.as_ref() {
        let routine_rows = routines
            .list_routines_for_bot(bot_id)
            .await
            .map_err(MigrationError::RoutineRead)?;
        let notifications_muted = routines
            .is_bot_routine_muted(bot_id)
            .await
            .map_err(MigrationError::RoutineRead)?;
        let mut routine_entries = Vec::with_capacity(routine_rows.len());
        for rtn in routine_rows {
            let webhook_route = if matches!(rtn.trigger, RoutineTrigger::Webhook(_)) {
                routines
                    .webhook_endpoint_for_routine(&rtn.id)
                    .await
                    .map_err(MigrationError::RoutineRead)?
                    .map(|ep| WebhookRouteMigrationRecord {
                        route_id: ep.route_id,
                        token_hash: ep.token_hash,
                        url_origin: ep.url_origin,
                        hmac_header: ep.hmac_header,
                        hmac_algorithm: if ep.hmac_algorithm.is_empty() {
                            "sha256".to_owned()
                        } else {
                            ep.hmac_algorithm
                        },
                        hmac_secret: None,
                    })
            } else {
                None
            };
            routine_entries.push(RoutineMigrationEntry {
                id: rtn.id,
                name: rtn.name,
                instructions: rtn.instructions,
                trigger: rtn.trigger.migration_json(),
                model_slot: rtn.model_slot,
                enabled: rtn.enabled,
                cooldown_ms: rtn.cooldown_ms,
                webhook_route,
            });
        }
        (notifications_muted, routine_entries)
    } else {
        (false, Vec::new())
    };

    let source_environment_name = bots
        .environment_name
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("This computer")
        .to_owned();

    Ok(Some(BotMigrationBundle {
        version: BUNDLE_VERSION,
        source_environment_id: bots.environment_id.clone(),
        source_environment_name,
        exported_at,
        core: BotCoreMigrationData {
            bot: bot_summary_to_json(&bot),
            next_task_number,
            soul,
            memory,
            items: items.iter().map(bot_item_to_json).collect(),
            tasks: tasks
                .iter()
                .filter_map(|t| serde_json::to_value(t).ok())
                .collect(),
            decision_cards: cards
                .iter()
                .filter_map(|c| serde_json::to_value(c).ok())
                .collect(),
            delegated_answers: delegated
                .iter()
                .filter_map(|d| serde_json::to_value(d).ok())
                .collect(),
            proofs,
            context: Some(context),
        },
        skills,
        routines: BotRoutinesMigrationBundle {
            version: 1,
            bot_id: bot_id.clone(),
            notifications_muted,
            routines: routine_entries,
        },
        connector_grants,
    }))
}

pub(super) async fn export_bot_migration(
    bots: &Arc<BotsServiceState>,
    req: ExportMigration,
) -> Result<ExportResult, MigrationError> {
    let bot_id = req.bot_id;
    if bots.core.bot_store.get_bot(&bot_id).await?.is_none() {
        return Err(MigrationError::BotNotFound);
    }

    let all_tasks = bots.core.task_store.list_tasks(Some(&bot_id)).await?;
    let pending_acceptance_count =
        u32::try_from(all_tasks.iter().filter(|t| t.status == "needs_you").count())
            .unwrap_or(u32::MAX);
    let mut active_tasks: Vec<_> = all_tasks
        .into_iter()
        .filter(|t| t.status == "in_progress" || t.status == "waiting")
        .collect();

    let mut interrupted_task_ids = Vec::new();
    let mut pending_acceptance_preserved_count = pending_acceptance_count;
    if !active_tasks.is_empty() || bots.turns.is_bot_busy(&bot_id) {
        match req.mode {
            ActiveTaskMode::CheckOnly => {
                return Ok(ExportResult::ActiveTasks {
                    tasks: active_tasks,
                    pending_acceptance_count,
                });
            }
            ActiveTaskMode::Wait => {
                bots.turns.wait_for_turn_idle(&bot_id).await;
                active_tasks = bots
                    .core
                    .task_store
                    .list_tasks(Some(&bot_id))
                    .await?
                    .into_iter()
                    .filter(|t| t.status == "in_progress" || t.status == "waiting")
                    .collect();
                if !active_tasks.is_empty() {
                    return Ok(ExportResult::ActiveTasks {
                        tasks: active_tasks,
                        pending_acceptance_count,
                    });
                }
            }
            ActiveTaskMode::Interrupt => {
                bots.turns.cancel_active_turn_for_migration(&bot_id).await;
                let (interrupted, preserved) = bots
                    .tasks
                    .interrupt_active_tasks_for_migration(&bot_id)
                    .await?;
                interrupted_task_ids = interrupted;
                pending_acceptance_preserved_count = preserved;
            }
        }
    }

    let exported_at = bots.core.now_ms();

    let bundle = build_migration_bundle(bots, &bot_id, exported_at)
        .await?
        .ok_or(MigrationError::BotNotFound)?;
    let migration_id = match req.migration_id {
        Some(id) => id,
        None => Uuid::new_v4()
            .to_string()
            .parse()
            .map_err(|source| MigrationError::InvalidId {
                message: "Invalid migrationId.",
                source,
            })?,
    };
    let key = match req.encryption_key {
        Some(key) => key,
        None => generate_snapshot_key()?.key_base64_url,
    };
    let aad = bot_migration_bundle_aad(
        &migration_id,
        &bots.environment_id,
        &req.target_environment_id,
        &bot_id,
    );
    let ciphertext = encrypt_e2e_json(key.expose_secret(), &aad, &bundle)?;
    let content_hash = sha256_hex_str(&ciphertext);

    Ok(ExportResult::Ready {
        migration_id,
        bot_id,
        source_environment_id: bots.environment_id.clone(),
        source_environment_name: bundle.source_environment_name,
        ciphertext,
        content_hash,
        key,
        interrupted_task_ids,
        pending_acceptance_preserved_count,
    })
}

pub(super) async fn import_bot_migration(
    bots: &Arc<BotsServiceState>,
    req: ImportMigration,
) -> Result<ImportResult, MigrationError> {
    let bot_id = req.bot_id;
    if sha256_hex_str(&req.ciphertext) != req.content_hash {
        return Err(MigrationError::HashMismatch);
    }
    let aad = bot_migration_bundle_aad(
        &req.migration_id,
        &req.source_environment_id,
        &bots.environment_id,
        &bot_id,
    );
    let decrypted = decrypt_e2e_json(req.key.expose_secret(), &aad, &req.ciphertext)
        .map_err(MigrationError::Decryption)?;
    let bundle: BotMigrationBundle =
        serde_json::from_value(decrypted).map_err(MigrationError::InvalidBundle)?;
    let bundle_bot_id = bundle.core.bot.get("id").and_then(Value::as_str);
    if !(1..=BUNDLE_VERSION).contains(&bundle.version) || bundle_bot_id != Some(bot_id.as_str()) {
        return Err(MigrationError::BundleMismatch);
    }

    // Pre-generate fresh destination X25519 key pairs outside the SQLite transaction.
    let mut prepared_keys: HashMap<RoutineId, PreparedWebhookKeys> = HashMap::new();
    for entry in &bundle.routines.routines {
        if entry.webhook_route.is_some() {
            let mat = generate_webhook_crypto_material()?;
            prepared_keys.insert(
                entry.id.clone(),
                PreparedWebhookKeys {
                    ingress_public_key: mat.ingress_public_key,
                    ingress_private_key_pkcs8_b64: mat.ingress_private_key_pkcs8_b64,
                },
            );
        }
    }

    // Write Bot SOUL.md and MEMORY.md to disk first.
    bots.core
        .files
        .write_document(&bot_id, "soul", &bundle.core.soul)
        .await?;
    bots.core
        .files
        .write_document(&bot_id, "memory", &bundle.core.memory)
        .await?;

    let env_id = bots.environment_id.clone();
    let env_name = bots.environment_name.clone();
    let routines_for_import = bots.routines.clone();
    let sqlite = bots.core.bot_store.sqlite();
    let timestamp = bots.core.now_ms();
    let imported_tasks_count = u32::try_from(bundle.core.tasks.len()).unwrap_or(u32::MAX);
    let imported_routines_count = u32::try_from(bundle.routines.routines.len()).unwrap_or(u32::MAX);
    let target_bot_id = bot_id.clone();
    let webhook_secrets_needed: Vec<String> = bundle
        .routines
        .routines
        .iter()
        .filter(|routine| routine.needs_webhook_secret())
        .map(|routine| routine.name.clone())
        .collect();

    let (imported_bot, webhook_routes_to_repoint, imported_skills_count) = sqlite
        .write_async(move |conn| {
            let tx = conn.transaction()?;
            let bot = import_bot_core_tx(
                &tx,
                &ImportDestination {
                    bot_id: &target_bot_id,
                    environment_id: &env_id,
                    environment_name: env_name.as_deref(),
                    runtime: &req.target_runtime,
                },
                &bundle.source_environment_name,
                &bundle.core,
                &webhook_secrets_needed,
                timestamp,
            )?;
            let skills_count = import_skills_tx(&tx, &target_bot_id, &bundle.skills, timestamp)?;
            sigo_connectors::ConnectorsServiceState::import_bot_grants(
                &tx,
                &env_id,
                &target_bot_id,
                &bundle.connector_grants,
                UnixMs(timestamp),
            )?;
            let repoint_targets = match routines_for_import.as_ref() {
                Some(routines) => routines.import_migration_routines_tx(
                    &tx,
                    &env_id,
                    &target_bot_id,
                    &bundle.routines,
                    &prepared_keys,
                    timestamp,
                )?,
                None => Vec::new(),
            };
            tx.commit()?;
            Ok((bot, repoint_targets, skills_count))
        })
        .await?;

    bots.turns.auto_assign_ready_coding_plan(&bot_id).await;
    bots.core.emit_bots_updated().await;
    if let Some(routines) = bots.routines.as_ref() {
        routines.refresh_next_wake().await;
    }

    Ok(ImportResult {
        bot: imported_bot,
        webhook_routes_to_repoint,
        imported_skills_count,
        imported_routines_count,
        imported_tasks_count,
    })
}
