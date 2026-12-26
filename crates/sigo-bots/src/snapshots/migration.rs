//! E2E-encrypted Bot migration export/import with atomic SQLite transaction and
//! destination X25519 webhook ingress key rotation (ADR-0030, ADR-0072, SIGO-867).
use sigo_types::id::{BotId, EnvironmentId, MigrationId, RoutineId, TaskId};

use std::collections::HashMap;
use std::sync::Arc;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sigo_protocol::bots::v1::{
    ExportMigrationRequest, ExportMigrationResponse, ImportMigrationRequest,
    ImportMigrationResponse, RepointWebhookRouteTarget,
};
use sigo_protocol::routines::v1::{RoutineSummary, routine_trigger::Trigger as TriggerOneof};
use sigo_rpc::{StatusCode, Trailer};
use sigo_store::StoreError;
use sigo_types::error::IntoDomainError;
use sigo_types::error::codes;
use sigo_types::secret::SecretString;
use sigo_types::time::UnixMs;
use uuid::Uuid;

use crate::bots_service::BotsServiceState;

use super::migration_helpers::{
    ImportDestination, export_skills_bundle, import_bot_core_tx, import_skills_tx, internal_err,
    invalid_request, is_valid_sha256_hex, is_valid_uuid, list_proofs_json_for_bot,
    routine_trigger_to_json,
};
use crate::presets::is_valid_runtime_target;
use crate::snapshots::crypto::{
    bot_migration_bundle_aad, decrypt_e2e_json, encrypt_e2e_json, generate_snapshot_key,
    is_valid_snapshot_key, sha256_hex_str,
};
use crate::turns::compaction::ConstraintLedgerEntry;
use crate::turns::store::{context_tainted_conn, query_compaction_mirror};
use crate::turns::{bot_item_to_json, bot_summary_to_json};
use sigo_routines::{
    BotRoutinesMigrationBundle, PreparedWebhookKeys, RoutineMigrationEntry,
    WebhookRouteMigrationRecord, generate_webhook_crypto_material,
};

/// Version 2 leaves the webhook secrets behind and says what the model context holds (SIGO-1265,
/// SIGO-1230).
const BUNDLE_VERSION: u32 = 2;
const MAX_MIGRATION_CIPHERTEXT_BYTES: usize = 16 * 1024 * 1024;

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

fn require_migration_available(bots: &BotsServiceState) -> Result<(), Trailer> {
    match &bots.migration_blocked {
        Some(reason) => Err(reason.clone().into()),
        None => Ok(()),
    }
}

/// Builds a complete plaintext [`BotMigrationBundle`] for `bot_id` (used both by explicit
/// `ExportMigration` RPC and by background `migration-snapshot` publishing).
pub(crate) async fn build_migration_bundle(
    bots: &BotsServiceState,
    bot_id: &BotId,
    exported_at: i64,
) -> Result<Option<BotMigrationBundle>, Trailer> {
    require_migration_available(bots)?;
    let Some(bot) = bots
        .core
        .bot_store
        .get_bot(bot_id)
        .await
        .map_err(internal_err)?
    else {
        return Ok(None);
    };
    let items = bots
        .core
        .bot_store
        .list_items(bot_id)
        .await
        .map_err(internal_err)?;
    let soul = bots
        .core
        .files
        .read_document(bot_id, "soul")
        .await
        .map_err(internal_err)?
        .unwrap_or_default();
    let memory = bots
        .core
        .files
        .read_document(bot_id, "memory")
        .await
        .map_err(internal_err)?
        .unwrap_or_default();
    let tasks = bots
        .core
        .task_store
        .list_tasks(Some(bot_id))
        .await
        .map_err(internal_err)?;
    let cards = bots
        .core
        .turn_store
        .list_decision_cards(bot_id)
        .await
        .map_err(internal_err)?;
    let delegated = bots
        .core
        .task_store
        .list_delegated_answers(bot_id)
        .await
        .map_err(internal_err)?;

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
        .await
        .map_err(internal_err)?;

    let (notifications_muted, routine_entries) = if let Some(routines) = bots.routines.as_ref() {
        let routine_rows: Vec<RoutineSummary> = routines
            .list_routines_for_bot(bot_id)
            .await
            .map_err(internal_err)?;
        let notifications_muted = routines
            .is_bot_routine_muted(bot_id)
            .await
            .map_err(internal_err)?;
        let mut routine_entries = Vec::with_capacity(routine_rows.len());
        for rtn in routine_rows {
            let trigger_val = rtn
                .trigger
                .as_ref().map_or_else(|| json!({ "kind": "schedule", "scheduleKind": "interval", "intervalMs": 3_600_000 }), routine_trigger_to_json);
            let routine_id: RoutineId = rtn.id.parse().map_err(internal_err)?;
            let webhook_route = if matches!(
                rtn.trigger.as_ref().and_then(|t| t.trigger.as_ref()),
                Some(TriggerOneof::Webhook(_))
            ) {
                routines
                    .webhook_endpoint_for_routine(&routine_id)
                    .await
                    .map_err(internal_err)?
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
                id: routine_id,
                name: rtn.name,
                instructions: rtn.instructions,
                trigger: trigger_val,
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

/// Handles `BotSnapshotsService/ExportMigration`.
pub(crate) async fn export_bot_migration(
    bots: &Arc<BotsServiceState>,
    req: ExportMigrationRequest,
) -> Result<ExportMigrationResponse, Trailer> {
    require_migration_available(bots)?;
    let bot_id: BotId = req
        .bot_id
        .trim()
        .parse()
        .map_err(|_| invalid_request("Invalid botId."))?;
    let target_env_id = req.target_environment_id.trim().to_owned();
    let target_runtime = req.target_runtime.trim().to_owned();
    if target_env_id.is_empty()
        || target_env_id.len() > 128
        || !is_valid_runtime_target(&target_runtime)
    {
        return Err(invalid_request("Invalid ExportMigrationRequest."));
    }
    let target_env_id: EnvironmentId = target_env_id
        .parse()
        .map_err(|_| invalid_request("Invalid targetEnvironmentId."))?;
    let active_task_mode = if req.active_task_mode.is_empty() {
        "wait"
    } else {
        req.active_task_mode.as_str()
    };
    if !matches!(active_task_mode, "wait" | "interrupt") {
        return Err(invalid_request("Invalid activeTaskMode."));
    }
    if !req.migration_id.is_empty() && !is_valid_uuid(&req.migration_id) {
        return Err(invalid_request("Invalid migrationId."));
    }
    if !req.encryption_key_base64_url.is_empty()
        && !is_valid_snapshot_key(&req.encryption_key_base64_url)
    {
        return Err(invalid_request("Invalid encryptionKeyBase64Url."));
    }

    if bots
        .core
        .bot_store
        .get_bot(&bot_id)
        .await
        .map_err(internal_err)?
        .is_none()
    {
        return Err(Trailer::error(
            StatusCode::NotFound,
            codes::BOT_NOT_FOUND,
            "Bot not found.",
        ));
    }

    let all_tasks = bots
        .core
        .task_store
        .list_tasks(Some(&bot_id))
        .await
        .map_err(internal_err)?;
    let pending_acceptance_count =
        u32::try_from(all_tasks.iter().filter(|t| t.status == "needs_you").count())
            .unwrap_or(u32::MAX);
    let mut active_tasks: Vec<_> = all_tasks
        .into_iter()
        .filter(|t| t.status == "in_progress" || t.status == "waiting")
        .collect();

    if req.check_only && (!active_tasks.is_empty() || bots.turns.is_bot_busy(&bot_id)) {
        return Ok(ExportMigrationResponse {
            status: "active_tasks_running".to_owned(),
            active_tasks_json: active_tasks
                .iter()
                .filter_map(|t| serde_json::to_string(t).ok())
                .collect(),
            pending_acceptance_count,
            migration_id: String::new(),
            bot_id: String::new(),
            source_environment_id: String::new(),
            source_environment_name: String::new(),
            ciphertext: String::new(),
            content_hash: String::new(),
            key_base64_url: String::new(),
            interrupted_task_ids: Vec::new(),
            pending_acceptance_preserved_count: 0,
        });
    }

    let mut interrupted_task_ids: Vec<TaskId> = Vec::new();
    let mut pending_acceptance_preserved_count = pending_acceptance_count;

    if !active_tasks.is_empty() || bots.turns.is_bot_busy(&bot_id) {
        if active_task_mode == "wait" {
            bots.turns.wait_for_turn_idle(&bot_id).await;
            active_tasks = bots
                .core
                .task_store
                .list_tasks(Some(&bot_id))
                .await
                .map_err(internal_err)?
                .into_iter()
                .filter(|t| t.status == "in_progress" || t.status == "waiting")
                .collect();
            if !active_tasks.is_empty() {
                return Ok(ExportMigrationResponse {
                    status: "active_tasks_running".to_owned(),
                    active_tasks_json: active_tasks
                        .iter()
                        .filter_map(|t| serde_json::to_string(t).ok())
                        .collect(),
                    pending_acceptance_count,
                    migration_id: String::new(),
                    bot_id: String::new(),
                    source_environment_id: String::new(),
                    source_environment_name: String::new(),
                    ciphertext: String::new(),
                    content_hash: String::new(),
                    key_base64_url: String::new(),
                    interrupted_task_ids: Vec::new(),
                    pending_acceptance_preserved_count: 0,
                });
            }
        } else {
            bots.turns.cancel_active_turn_for_migration(&bot_id).await;
            let (interrupted, preserved) = bots
                .tasks
                .interrupt_active_tasks_for_migration(&bot_id)
                .await?;
            interrupted_task_ids = interrupted;
            pending_acceptance_preserved_count = preserved;
        }
    }

    let exported_at = bots.core.now_ms();

    let bundle = build_migration_bundle(bots, &bot_id, exported_at)
        .await?
        .ok_or_else(|| {
            Trailer::error(StatusCode::NotFound, codes::BOT_NOT_FOUND, "Bot not found.")
        })?;

    let migration_id: MigrationId = if req.migration_id.is_empty() {
        Uuid::new_v4().to_string()
    } else {
        req.migration_id
    }
    .parse()
    .map_err(|_| invalid_request("Invalid migrationId."))?;
    let key_base64_url = if req.encryption_key_base64_url.is_empty() {
        generate_snapshot_key()
            .map_err(|err| Trailer::from(err.into_domain_error()))?
            .key_base64_url
    } else {
        SecretString::new(req.encryption_key_base64_url)
    };

    let aad =
        bot_migration_bundle_aad(&migration_id, &bots.environment_id, &target_env_id, &bot_id);
    let ciphertext = encrypt_e2e_json(key_base64_url.expose_secret(), &aad, &bundle)
        .map_err(|err| Trailer::from(err.into_domain_error()))?;
    let content_hash = sha256_hex_str(&ciphertext);

    Ok(ExportMigrationResponse {
        status: "ready".to_owned(),
        active_tasks_json: Vec::new(),
        pending_acceptance_count: 0,
        migration_id: migration_id.into_inner(),
        bot_id: bot_id.into_inner(),
        source_environment_id: bots.environment_id.to_string(),
        source_environment_name: bundle.source_environment_name,
        ciphertext,
        content_hash,
        key_base64_url: key_base64_url.expose_secret().to_owned(),
        interrupted_task_ids: interrupted_task_ids
            .into_iter()
            .map(TaskId::into_inner)
            .collect(),
        pending_acceptance_preserved_count,
    })
}

/// Handles `BotSnapshotsService/ImportMigration`.
pub(crate) async fn import_bot_migration(
    bots: &Arc<BotsServiceState>,
    req: ImportMigrationRequest,
) -> Result<ImportMigrationResponse, Trailer> {
    require_migration_available(bots)?;
    let migration_id = req.migration_id.trim().to_owned();
    let bot_id: BotId = req
        .bot_id
        .trim()
        .parse()
        .map_err(|_| invalid_request("Invalid botId."))?;
    let source_env_id = req.source_environment_id.trim().to_owned();
    let target_runtime = req.target_runtime.trim().to_owned();
    if migration_id.is_empty()
        || migration_id.len() > 128
        || source_env_id.is_empty()
        || source_env_id.len() > 128
        || !is_valid_runtime_target(&target_runtime)
        || req.ciphertext.len() < 16
        || req.ciphertext.len() > MAX_MIGRATION_CIPHERTEXT_BYTES
        || !is_valid_sha256_hex(&req.content_hash)
        || !is_valid_snapshot_key(&req.key_base64_url)
    {
        return Err(invalid_request("Invalid ImportMigrationRequest."));
    }

    let migration_id: MigrationId = migration_id
        .parse()
        .map_err(|_| invalid_request("Invalid migrationId."))?;
    let source_env_id: EnvironmentId = source_env_id
        .parse()
        .map_err(|_| invalid_request("Invalid sourceEnvironmentId."))?;
    let computed_hash = sha256_hex_str(&req.ciphertext);
    if computed_hash != req.content_hash {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            codes::HASH_MISMATCH,
            "Migration ciphertext hash mismatch.",
        ));
    }

    let aad =
        bot_migration_bundle_aad(&migration_id, &source_env_id, &bots.environment_id, &bot_id);
    let decrypted = decrypt_e2e_json(&req.key_base64_url, &aad, &req.ciphertext).map_err(|_| {
        Trailer::error(
            StatusCode::InvalidArgument,
            codes::DECRYPTION_FAILED,
            "Failed to decrypt migration bundle.",
        )
    })?;

    let bundle: BotMigrationBundle = serde_json::from_value(decrypted).map_err(|_| {
        Trailer::error(
            StatusCode::InvalidArgument,
            codes::INVALID_BUNDLE,
            "Invalid migration bundle payload.",
        )
    })?;
    let bundle_bot_id = bundle
        .core
        .bot
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if !(1..=BUNDLE_VERSION).contains(&bundle.version) || bundle_bot_id != bot_id.as_str() {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            codes::INVALID_BUNDLE,
            "Migration bundle version or botId mismatch.",
        ));
    }

    // Pre-generate fresh destination X25519 key pairs outside the SQLite transaction.
    let mut prepared_keys: HashMap<RoutineId, PreparedWebhookKeys> = HashMap::new();
    for entry in &bundle.routines.routines {
        if entry.webhook_route.is_some() {
            let mat = generate_webhook_crypto_material()
                .map_err(|err| Trailer::from(err.into_domain_error()))?;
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
        .await
        .map_err(internal_err)?;
    bots.core
        .files
        .write_document(&bot_id, "memory", &bundle.core.memory)
        .await
        .map_err(internal_err)?;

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
                    environment_id: &env_id,
                    environment_name: env_name.as_deref(),
                    runtime: &target_runtime,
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
            let repoint_targets: Vec<RepointWebhookRouteTarget> = match routines_for_import.as_ref()
            {
                Some(routines) => routines
                    .import_migration_routines_tx(
                        &tx,
                        &env_id,
                        &target_bot_id,
                        &bundle.routines,
                        &prepared_keys,
                        timestamp,
                    )?
                    .into_iter()
                    .map(|target| RepointWebhookRouteTarget {
                        route_id: target.route_id.into_inner(),
                        routine_id: target.routine_id.into_inner(),
                        bot_id: target.bot_id.into_inner(),
                        target_environment_id: target.target_environment_id.into_inner(),
                        target_ingress_public_key: target.target_ingress_public_key,
                    })
                    .collect(),
                None => Vec::new(),
            };
            tx.commit()?;
            Ok((bot, repoint_targets, skills_count))
        })
        .await
        .map_err(internal_err)?;

    bots.turns.auto_assign_ready_coding_plan(&bot_id).await;
    bots.core.emit_bots_updated().await;
    if let Some(routines) = bots.routines.as_ref() {
        routines.refresh_next_wake().await;
    }

    Ok(ImportMigrationResponse {
        bot: Some(imported_bot.into()),
        webhook_routes_to_repoint,
        imported_skills_count,
        imported_routines_count,
        imported_tasks_count,
    })
}
