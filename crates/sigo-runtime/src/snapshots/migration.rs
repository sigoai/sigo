//! E2E-encrypted Bot migration export/import with atomic SQLite transaction and
//! destination X25519 webhook ingress key rotation (ADR-0030, ADR-0072, SIGO-867).

use std::collections::HashMap;
use std::sync::Arc;

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{Value, json};
use sigo_protocol::bots::v1::{
    BotSummary, ExportMigrationRequest, ExportMigrationResponse, ImportMigrationRequest,
    ImportMigrationResponse, RepointWebhookRouteTarget,
};
use sigo_protocol::routines::v1::{
    ConditionSource, ConditionTrigger, RoutineSummary, RoutineTrigger, ScheduleTrigger,
    WebhookTrigger, routine_trigger::Trigger as TriggerOneof,
};
use sigo_protocol::{
    DOMAIN_CODE_BOT_NOT_FOUND, DOMAIN_CODE_DECRYPTION_FAILED, DOMAIN_CODE_HASH_MISMATCH,
    DOMAIN_CODE_INVALID_BUNDLE, DOMAIN_CODE_INVALID_REQUEST,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_store::StoreError;
use sigo_types::error::IntoDomainError;
use sigo_types::secret::SecretString;
use sigo_types::time::{Clock, SystemClock};
use thiserror::Error;
use uuid::Uuid;

use crate::bots_service::BotsServiceState;
use crate::presets::{
    count_memory_notes, is_valid_bot_id, is_valid_runtime_target, truncate_preview,
};
use crate::routines::RoutinesServiceState;
use crate::routines::condition::create_uninitialized_condition_state;
use crate::routines::crypto::{RoutineVault, generate_webhook_crypto_material};
use crate::routines::schedule::initial_next_run_at;
use crate::snapshots::crypto::{
    bot_migration_bundle_aad, decrypt_e2e_json, encrypt_e2e_json, generate_snapshot_key,
    is_valid_snapshot_key, sha256_hex_str,
};
use crate::store::query_bot_by_id;
use crate::tasks::store::sync_bot_task_counts_tx;
use crate::turns::{bot_item_to_json, bot_summary_to_json};

const MAX_MIGRATION_CIPHERTEXT_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotMigrationGrantRecord {
    pub connection_id: String,
    pub connector_id: String,
    pub kind: String,
    pub external_account_id: String,
    pub external_account_label: String,
    pub level: String,
    pub own_write_auto: bool,
}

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
pub struct WebhookRouteMigrationRecord {
    pub route_id: String,
    pub token_hash: String,
    pub url_origin: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hmac_header: Option<String>,
    pub hmac_algorithm: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "serialize_exposed_secret"
    )]
    pub hmac_secret: Option<SecretString>,
}

/// Writes the HMAC secret into the migration bundle, which leaves this process only encrypted.
fn serialize_exposed_secret<S: Serializer>(
    secret: &Option<SecretString>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    secret
        .as_ref()
        .map(SecretString::expose_secret)
        .serialize(serializer)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineMigrationEntry {
    pub id: String,
    pub name: String,
    pub instructions: String,
    pub trigger: Value,
    pub model_slot: String,
    pub enabled: bool,
    pub cooldown_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub webhook_route: Option<WebhookRouteMigrationRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotRoutinesMigrationBundle {
    pub version: u32,
    pub bot_id: String,
    pub notifications_muted: bool,
    #[serde(default)]
    pub routines: Vec<RoutineMigrationEntry>,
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
}

/// Complete E2E-encrypted Bot migration bundle matching `botMigrationBundleSchema` in TS.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotMigrationBundle {
    pub version: u32,
    pub source_environment_id: String,
    pub source_environment_name: String,
    pub exported_at: i64,
    pub core: BotCoreMigrationData,
    pub skills: SkillsMigrationBundle,
    pub routines: BotRoutinesMigrationBundle,
    #[serde(default)]
    pub connector_grants: Vec<BotMigrationGrantRecord>,
}

fn short_hex_12() -> String {
    let hex = Uuid::new_v4().simple().to_string();
    hex[..12].to_owned()
}

fn is_valid_uuid(raw: &str) -> bool {
    raw.len() == 36
        && raw.as_bytes()[8] == b'-'
        && raw.as_bytes()[13] == b'-'
        && raw.as_bytes()[18] == b'-'
        && raw.as_bytes()[23] == b'-'
        && Uuid::parse_str(raw).is_ok()
}

fn is_valid_sha256_hex(raw: &str) -> bool {
    raw.len() == 64 && raw.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn invalid_request(msg: impl Into<String>) -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        DOMAIN_CODE_INVALID_REQUEST,
        msg,
    )
}

fn internal_err(err: impl std::fmt::Display) -> Trailer {
    Trailer::error(StatusCode::Internal, "", err.to_string())
}

pub(crate) fn table_exists(conn: &Connection, table_name: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
        params![table_name],
        |_| Ok(true),
    )
    .unwrap_or(false)
}

/// Reads all delivery proofs for `bot_id` when `bot_delivery_proofs` exists in `bots.sqlite`.
pub(crate) fn list_proofs_json_for_bot(
    conn: &Connection,
    bot_id: &str,
) -> Result<Vec<Value>, StoreError> {
    if !table_exists(conn, "bot_delivery_proofs") {
        return Ok(Vec::new());
    }
    let mut stmt = conn.prepare(
        "SELECT id, bot_id, task_id, task_number, run_id, card_id, title, elapsed_ms,
                additions, deletions, summary_json, criteria_json, checks_json, media_json,
                preview_json, files_json, total_files, pr_url, pr_label,
                terminal_core_id, terminal_address, terminal_space_id, created_at, updated_at
         FROM bot_delivery_proofs
         WHERE bot_id = ?1
         ORDER BY created_at DESC",
    )?;
    let rows = stmt.query_map(params![bot_id], |row| {
        let id: String = row.get(0)?;
        let bid: String = row.get(1)?;
        let task_id: String = row.get(2)?;
        let task_number: u32 = row.get(3)?;
        let run_id: Option<String> = row.get(4)?;
        let card_id: Option<String> = row.get(5)?;
        let title: String = row.get(6)?;
        let elapsed_ms: i64 = row.get(7)?;
        let additions: i64 = row.get(8)?;
        let deletions: i64 = row.get(9)?;
        let summary_json: String = row.get(10)?;
        let criteria_json: String = row.get(11)?;
        let checks_json: String = row.get(12)?;
        let media_json: String = row.get(13)?;
        let preview_json: String = row.get(14)?;
        let files_json: String = row.get(15)?;
        let total_files: i64 = row.get(16)?;
        let pr_url: Option<String> = row.get(17)?;
        let pr_label: Option<String> = row.get(18)?;
        let created_at: i64 = row.get(22)?;
        let updated_at: i64 = row.get(23)?;

        let mut obj = json!({
            "id": id,
            "botId": bid,
            "taskId": task_id,
            "taskNumber": task_number,
            "title": title,
            "elapsedMs": elapsed_ms,
            "additions": additions,
            "deletions": deletions,
            "summary": serde_json::from_str::<Value>(&summary_json).unwrap_or_else(|_| json!([])),
            "criteria": serde_json::from_str::<Value>(&criteria_json).unwrap_or_else(|_| json!([])),
            "checks": serde_json::from_str::<Value>(&checks_json).unwrap_or_else(|_| json!([])),
            "media": serde_json::from_str::<Value>(&media_json).unwrap_or_else(|_| json!([])),
            "preview": serde_json::from_str::<Value>(&preview_json).unwrap_or(Value::Null),
            "files": serde_json::from_str::<Value>(&files_json).unwrap_or_else(|_| json!([])),
            "totalFiles": total_files,
            "createdAt": created_at,
            "updatedAt": updated_at,
        });
        if let Some(map) = obj.as_object_mut() {
            if let Some(v) = run_id {
                map.insert("runId".to_owned(), Value::String(v));
            }
            if let Some(v) = card_id {
                map.insert("cardId".to_owned(), Value::String(v));
            }
            if let Some(v) = pr_url {
                map.insert("prUrl".to_owned(), Value::String(v));
            }
            if let Some(v) = pr_label {
                map.insert("prLabel".to_owned(), Value::String(v));
            }
        }
        Ok(obj)
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

fn routine_trigger_to_json(trigger: &RoutineTrigger) -> Value {
    match trigger.trigger.as_ref() {
        Some(TriggerOneof::Schedule(s)) => {
            let mut obj = json!({
                "kind": "schedule",
                "scheduleKind": s.schedule_kind,
            });
            if let Some(m) = obj.as_object_mut() {
                if s.has_interval_ms {
                    m.insert("intervalMs".to_owned(), Value::from(s.interval_ms));
                }
                if !s.cron.is_empty() {
                    m.insert("cron".to_owned(), Value::String(s.cron.clone()));
                }
                if !s.timezone.is_empty() {
                    m.insert("timezone".to_owned(), Value::String(s.timezone.clone()));
                }
            }
            obj
        }
        Some(TriggerOneof::Condition(c)) => {
            let source = match c.source.as_ref() {
                Some(src) if src.source_kind == "connector" => {
                    let args =
                        serde_json::from_str::<Value>(&src.args_json).unwrap_or_else(|_| json!({}));
                    json!({
                        "sourceKind": "connector",
                        "connectionId": src.connection_id,
                        "toolName": src.tool_name,
                        "args": args,
                        "metric": src.metric,
                    })
                }
                Some(src) => json!({
                    "sourceKind": "repository",
                    "repoPath": src.repo_path,
                    "metric": src.metric,
                }),
                None => json!({ "sourceKind": "repository", "repoPath": "", "metric": "" }),
            };
            let mut obj = json!({
                "kind": "condition",
                "source": source,
                "operator": c.operator,
                "pollIntervalMs": c.poll_interval_ms,
            });
            if let Some(m) = obj.as_object_mut() {
                if c.has_threshold {
                    m.insert("threshold".to_owned(), Value::from(c.threshold));
                }
                if c.has_rearm_threshold {
                    m.insert("rearmThreshold".to_owned(), Value::from(c.rearm_threshold));
                }
            }
            obj
        }
        Some(TriggerOneof::Webhook(w)) => {
            let mut obj = json!({
                "kind": "webhook",
                "routeId": w.route_id,
                "maskedUrl": w.masked_url,
                "hmacAlgorithm": if w.hmac_algorithm.is_empty() { "sha256" } else { w.hmac_algorithm.as_str() },
                "hasHmacSecret": w.has_hmac_secret,
                "relayRegistered": w.relay_registered,
            });
            if let Some(m) = obj.as_object_mut()
                && !w.hmac_header.is_empty()
            {
                m.insert(
                    "hmacHeader".to_owned(),
                    Value::String(w.hmac_header.clone()),
                );
            }
            obj
        }
        None => json!({ "kind": "schedule", "scheduleKind": "interval", "intervalMs": 3_600_000 }),
    }
}

/// Reason a Routine trigger in a migration bundle cannot be imported.
#[derive(Debug, Error)]
enum TriggerImportError {
    #[error("routine trigger missing kind")]
    MissingKind,
    #[error("unsupported routine trigger kind: {0}")]
    UnsupportedKind(String),
}

fn parse_routine_trigger_from_json(
    value: &Value,
) -> Result<(&'static str, RoutineTrigger), TriggerImportError> {
    let kind = value
        .get("kind")
        .and_then(Value::as_str)
        .ok_or(TriggerImportError::MissingKind)?;
    match kind {
        "schedule" => {
            let schedule_kind = value
                .get("scheduleKind")
                .and_then(Value::as_str)
                .unwrap_or("interval")
                .to_owned();
            let interval_ms = value.get("intervalMs").and_then(Value::as_i64);
            let cron = value
                .get("cron")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let timezone = value
                .get("timezone")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            Ok((
                "schedule",
                RoutineTrigger {
                    trigger: Some(TriggerOneof::Schedule(ScheduleTrigger {
                        schedule_kind,
                        has_interval_ms: interval_ms.is_some(),
                        interval_ms: interval_ms.unwrap_or(0),
                        cron,
                        timezone,
                    })),
                },
            ))
        }
        "condition" => {
            let src = value.get("source").and_then(Value::as_object);
            let source_kind = src
                .and_then(|s| s.get("sourceKind"))
                .and_then(Value::as_str)
                .unwrap_or("repository")
                .to_owned();
            let args_json = src
                .and_then(|s| s.get("args"))
                .and_then(|v| serde_json::to_string(v).ok())
                .unwrap_or_else(|| "{}".to_owned());
            let source = ConditionSource {
                source_kind,
                repo_path: src
                    .and_then(|s| s.get("repoPath"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                metric: src
                    .and_then(|s| s.get("metric"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                connection_id: src
                    .and_then(|s| s.get("connectionId"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                tool_name: src
                    .and_then(|s| s.get("toolName"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                args_json,
            };
            let operator = value
                .get("operator")
                .and_then(Value::as_str)
                .unwrap_or("changed")
                .to_owned();
            let threshold = value.get("threshold").and_then(Value::as_f64);
            let rearm_threshold = value.get("rearmThreshold").and_then(Value::as_f64);
            let poll_interval_ms = value
                .get("pollIntervalMs")
                .and_then(Value::as_i64)
                .unwrap_or(300_000);
            Ok((
                "condition",
                RoutineTrigger {
                    trigger: Some(TriggerOneof::Condition(ConditionTrigger {
                        source: Some(source),
                        operator,
                        has_threshold: threshold.is_some(),
                        threshold: threshold.unwrap_or(0.0),
                        has_rearm_threshold: rearm_threshold.is_some(),
                        rearm_threshold: rearm_threshold.unwrap_or(0.0),
                        poll_interval_ms,
                    })),
                },
            ))
        }
        "webhook" => {
            let route_id = value
                .get("routeId")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let masked_url = value
                .get("maskedUrl")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let hmac_header = value
                .get("hmacHeader")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let hmac_algorithm = value
                .get("hmacAlgorithm")
                .and_then(Value::as_str)
                .unwrap_or("sha256")
                .to_owned();
            let has_hmac_secret = value
                .get("hasHmacSecret")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let relay_registered = value
                .get("relayRegistered")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            Ok((
                "webhook",
                RoutineTrigger {
                    trigger: Some(TriggerOneof::Webhook(WebhookTrigger {
                        route_id,
                        masked_url,
                        hmac_header,
                        hmac_algorithm,
                        has_hmac_secret,
                        relay_registered,
                    })),
                },
            ))
        }
        other => Err(TriggerImportError::UnsupportedKind(other.to_owned())),
    }
}

fn export_connector_grants(
    conn: &Connection,
    bot_id: &str,
) -> Result<Vec<BotMigrationGrantRecord>, StoreError> {
    if !table_exists(conn, "conn_grants") || !table_exists(conn, "conn_connections") {
        return Ok(Vec::new());
    }
    let mut stmt = conn.prepare(
        "SELECT g.connection_id, c.connector_id, c.kind, c.external_account_id,
                c.external_account_label, g.level, g.own_write_auto
         FROM conn_grants g
         INNER JOIN conn_connections c ON c.id = g.connection_id
         WHERE g.bot_id = ?1
         ORDER BY g.connection_id ASC",
    )?;
    let rows = stmt.query_map(params![bot_id], |row| {
        Ok(BotMigrationGrantRecord {
            connection_id: row.get(0)?,
            connector_id: row.get(1)?,
            kind: row.get(2)?,
            external_account_id: row.get(3)?,
            external_account_label: row.get(4)?,
            level: row.get(5)?,
            own_write_auto: row.get::<_, i64>(6)? != 0,
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

fn export_skills_bundle(
    conn: &Connection,
    bot_id: &str,
) -> Result<SkillsMigrationBundle, StoreError> {
    if !table_exists(conn, "skill_bot_bindings") {
        return Ok(SkillsMigrationBundle {
            format_version: 1,
            bundles: Vec::new(),
            bindings: Vec::new(),
        });
    }
    let mut stmt = conn.prepare(
        "SELECT skill_ref, enabled FROM skill_bot_bindings WHERE bot_id = ?1 ORDER BY skill_ref ASC",
    )?;
    let rows = stmt.query_map(params![bot_id], |row| {
        Ok(SkillsMigrationBinding {
            skill_ref: row.get(0)?,
            enabled: row.get::<_, i64>(1)? != 0,
        })
    })?;
    let mut bindings = Vec::new();
    for r in rows {
        bindings.push(r?);
    }
    Ok(SkillsMigrationBundle {
        format_version: 1,
        bundles: Vec::new(),
        bindings,
    })
}

/// Builds a complete plaintext [`BotMigrationBundle`] for `bot_id` (used both by explicit
/// `ExportMigration` RPC and by background `migration-snapshot` publishing).
pub fn build_migration_bundle(
    bots: &BotsServiceState,
    routines: &RoutinesServiceState,
    bot_id: &str,
    exported_at: i64,
) -> Result<Option<BotMigrationBundle>, Trailer> {
    let Some(bot) = bots.store.get_bot(bot_id).map_err(internal_err)? else {
        return Ok(None);
    };
    let items = bots.store.list_items(bot_id).map_err(internal_err)?;
    let soul = bots
        .files
        .read_document(bot_id, "soul")
        .map_err(internal_err)?
        .unwrap_or_default();
    let memory = bots
        .files
        .read_document(bot_id, "memory")
        .map_err(internal_err)?
        .unwrap_or_default();
    let tasks = bots
        .tasks
        .task_store()
        .list_tasks(Some(bot_id))
        .map_err(internal_err)?;
    let cards = bots
        .turns
        .turn_store()
        .list_decision_cards(bot_id)
        .map_err(internal_err)?;
    let delegated = bots
        .tasks
        .task_store()
        .list_delegated_answers(bot_id)
        .map_err(internal_err)?;

    let bid = bot_id.to_owned();
    let (next_task_number, proofs, skills, connector_grants) = bots
        .store
        .sqlite()
        .read(move |conn| {
            let next_num: u32 = conn
                .query_row(
                    "SELECT next_task_number FROM bot_bots WHERE id = ?1",
                    params![bid],
                    |r| r.get(0),
                )
                .unwrap_or(1)
                .max(1);
            let proofs = list_proofs_json_for_bot(conn, &bid)?;
            let skills = export_skills_bundle(conn, &bid)?;
            let grants = export_connector_grants(conn, &bid)?;
            Ok((next_num, proofs, skills, grants))
        })
        .map_err(internal_err)?;

    let routine_rows: Vec<RoutineSummary> = routines
        .store
        .list_routines(Some(bot_id))
        .map_err(internal_err)?;
    let notifications_muted = routines.store.is_bot_muted(bot_id).map_err(internal_err)?;
    let mut routine_entries = Vec::with_capacity(routine_rows.len());
    for rtn in routine_rows {
        let trigger_val = rtn
            .trigger
            .as_ref()
            .map(routine_trigger_to_json)
            .unwrap_or_else(|| json!({ "kind": "schedule", "scheduleKind": "interval", "intervalMs": 3_600_000 }));
        let webhook_route = if matches!(
            rtn.trigger.as_ref().and_then(|t| t.trigger.as_ref()),
            Some(TriggerOneof::Webhook(_))
        ) {
            routines
                .store
                .get_webhook_endpoint_by_routine_id(&rtn.id)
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
                    hmac_secret: ep.hmac_secret,
                })
        } else {
            None
        };
        routine_entries.push(RoutineMigrationEntry {
            id: rtn.id,
            name: rtn.name,
            instructions: rtn.instructions,
            trigger: trigger_val,
            model_slot: rtn.model_slot,
            enabled: rtn.enabled,
            cooldown_ms: rtn.cooldown_ms,
            webhook_route,
        });
    }

    let source_environment_name = bots
        .environment_name
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("This computer")
        .to_owned();

    Ok(Some(BotMigrationBundle {
        version: 1,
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
        },
        skills,
        routines: BotRoutinesMigrationBundle {
            version: 1,
            bot_id: bot_id.to_owned(),
            notifications_muted,
            routines: routine_entries,
        },
        connector_grants,
    }))
}

/// Handles `BotSnapshotsService/ExportMigration`.
pub async fn export_bot_migration(
    bots: &Arc<BotsServiceState>,
    routines: &Arc<RoutinesServiceState>,
    req: ExportMigrationRequest,
) -> Result<ExportMigrationResponse, Trailer> {
    let bot_id = req.bot_id.trim().to_owned();
    let target_env_id = req.target_environment_id.trim().to_owned();
    let target_runtime = req.target_runtime.trim().to_owned();
    if !is_valid_bot_id(&bot_id)
        || target_env_id.is_empty()
        || target_env_id.len() > 128
        || !is_valid_runtime_target(&target_runtime)
    {
        return Err(invalid_request("Invalid ExportMigrationRequest."));
    }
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

    if bots.store.get_bot(&bot_id).map_err(internal_err)?.is_none() {
        return Err(Trailer::error(
            StatusCode::NotFound,
            DOMAIN_CODE_BOT_NOT_FOUND,
            "Bot not found.",
        ));
    }

    let all_tasks = bots
        .tasks
        .task_store()
        .list_tasks(Some(&bot_id))
        .map_err(internal_err)?;
    let pending_acceptance_count =
        all_tasks.iter().filter(|t| t.status == "needs_you").count() as u32;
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

    let mut interrupted_task_ids: Vec<String> = Vec::new();
    let mut pending_acceptance_preserved_count = pending_acceptance_count;

    if !active_tasks.is_empty() || bots.turns.is_bot_busy(&bot_id) {
        if active_task_mode == "wait" {
            bots.turns.wait_for_turn_idle(&bot_id).await;
            active_tasks = bots
                .tasks
                .task_store()
                .list_tasks(Some(&bot_id))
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

    let exported_at = SystemClock.now().0;
    let bots_ref = Arc::clone(bots);
    let routines_ref = Arc::clone(routines);
    let bid_clone = bot_id.clone();
    let bundle = tokio::task::spawn_blocking(move || {
        build_migration_bundle(&bots_ref, &routines_ref, &bid_clone, exported_at)
    })
    .await
    .map_err(internal_err)??
    .ok_or_else(|| {
        Trailer::error(
            StatusCode::NotFound,
            DOMAIN_CODE_BOT_NOT_FOUND,
            "Bot not found.",
        )
    })?;

    let migration_id = if req.migration_id.is_empty() {
        Uuid::new_v4().to_string()
    } else {
        req.migration_id
    };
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
        migration_id,
        bot_id,
        source_environment_id: bots.environment_id.clone(),
        source_environment_name: bundle.source_environment_name,
        ciphertext,
        content_hash,
        key_base64_url: key_base64_url.expose_secret().to_owned(),
        interrupted_task_ids,
        pending_acceptance_preserved_count,
    })
}

struct PreparedWebhookKeys {
    ingress_public_key: String,
    ingress_private_key_pkcs8_b64: SecretString,
}

/// Handles `BotSnapshotsService/ImportMigration`.
pub async fn import_bot_migration(
    bots: &Arc<BotsServiceState>,
    routines: &Arc<RoutinesServiceState>,
    req: ImportMigrationRequest,
) -> Result<ImportMigrationResponse, Trailer> {
    let migration_id = req.migration_id.trim().to_owned();
    let bot_id = req.bot_id.trim().to_owned();
    let source_env_id = req.source_environment_id.trim().to_owned();
    let target_runtime = req.target_runtime.trim().to_owned();
    if migration_id.is_empty()
        || migration_id.len() > 128
        || !is_valid_bot_id(&bot_id)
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

    let computed_hash = sha256_hex_str(&req.ciphertext);
    if computed_hash != req.content_hash {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            DOMAIN_CODE_HASH_MISMATCH,
            "Migration ciphertext hash mismatch.",
        ));
    }

    let aad =
        bot_migration_bundle_aad(&migration_id, &source_env_id, &bots.environment_id, &bot_id);
    let decrypted = decrypt_e2e_json(&req.key_base64_url, &aad, &req.ciphertext).map_err(|_| {
        Trailer::error(
            StatusCode::InvalidArgument,
            DOMAIN_CODE_DECRYPTION_FAILED,
            "Failed to decrypt migration bundle.",
        )
    })?;

    let bundle: BotMigrationBundle = serde_json::from_value(decrypted).map_err(|_| {
        Trailer::error(
            StatusCode::InvalidArgument,
            DOMAIN_CODE_INVALID_BUNDLE,
            "Invalid migration bundle payload.",
        )
    })?;
    let bundle_bot_id = bundle
        .core
        .bot
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if bundle.version != 1 || bundle_bot_id != bot_id {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            DOMAIN_CODE_INVALID_BUNDLE,
            "Migration bundle version or botId mismatch.",
        ));
    }

    // Pre-generate fresh destination X25519 key pairs outside the SQLite transaction.
    let mut prepared_keys: HashMap<String, PreparedWebhookKeys> = HashMap::new();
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
    bots.files
        .write_document(&bot_id, "soul", &bundle.core.soul)
        .map_err(internal_err)?;
    bots.files
        .write_document(&bot_id, "memory", &bundle.core.memory)
        .map_err(internal_err)?;

    let env_id = bots.environment_id.clone();
    let env_name = bots.environment_name.clone();
    let vault = routines.store.vault().clone();
    let sqlite = bots.store.sqlite().clone();
    let timestamp = SystemClock.now().0;
    let imported_tasks_count = bundle.core.tasks.len() as u32;
    let imported_routines_count = bundle.routines.routines.len() as u32;
    let target_bot_id = bot_id.clone();

    let (imported_bot, webhook_routes_to_repoint, imported_skills_count) =
        tokio::task::spawn_blocking(move || {
            sqlite.write(move |conn| {
                let tx = conn.transaction()?;
                let bot = import_bot_core_tx(
                    &tx,
                    &env_id,
                    env_name.as_deref(),
                    &target_runtime,
                    &bundle.source_environment_name,
                    &bundle.core,
                    timestamp,
                )?;
                let skills_count =
                    import_skills_tx(&tx, &target_bot_id, &bundle.skills, timestamp)?;
                import_connector_grants_tx(
                    &tx,
                    &env_id,
                    &target_bot_id,
                    &bundle.connector_grants,
                    timestamp,
                )?;
                let repoint_targets = import_routines_tx(
                    &tx,
                    &env_id,
                    &target_bot_id,
                    &bundle.routines,
                    &prepared_keys,
                    &vault,
                    timestamp,
                )?;
                tx.commit()?;
                Ok((bot, repoint_targets, skills_count))
            })
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

    bots.turns.auto_assign_ready_coding_plan(&bot_id);
    bots.turns.emit_bots_updated();
    routines.refresh_next_wake();

    Ok(ImportMigrationResponse {
        bot: Some(imported_bot),
        webhook_routes_to_repoint,
        imported_skills_count,
        imported_routines_count,
        imported_tasks_count,
    })
}

fn json_str<'a>(obj: &'a Value, key: &str, default: &'a str) -> &'a str {
    obj.get(key).and_then(Value::as_str).unwrap_or(default)
}

fn json_i64(obj: &Value, key: &str, default: i64) -> i64 {
    obj.get(key).and_then(Value::as_i64).unwrap_or(default)
}

fn json_opt_str<'a>(obj: &'a Value, key: &str) -> Option<&'a str> {
    obj.get(key).and_then(Value::as_str)
}

fn json_opt_i64(obj: &Value, key: &str) -> Option<i64> {
    obj.get(key).and_then(Value::as_i64)
}

fn import_bot_core_tx(
    tx: &Connection,
    env_id: &str,
    env_name: Option<&str>,
    target_runtime: &str,
    source_env_name: &str,
    core: &BotCoreMigrationData,
    timestamp: i64,
) -> Result<BotSummary, StoreError> {
    let b = &core.bot;
    let bot_id = json_str(b, "id", "");
    let dest_label = if target_runtime == "cloud" {
        "cloud environment"
    } else {
        env_name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("this computer")
    };

    tx.execute("DELETE FROM bot_bots WHERE id = ?1", params![bot_id])?;
    tx.execute(
        "DELETE FROM bot_decision_cards WHERE scope_id = ?1",
        params![bot_id],
    )?;

    let raw_status = json_str(b, "status", "active");
    let effective_status = if raw_status == "quota_exhausted" {
        "active"
    } else {
        raw_status
    };
    let avatar_seed = b
        .get("avatar")
        .and_then(|a| a.get("seed"))
        .and_then(Value::as_i64)
        .unwrap_or(1);
    let avatar_tone = b
        .get("avatar")
        .and_then(|a| a.get("tone"))
        .and_then(Value::as_i64)
        .unwrap_or(1);
    let guardrails_json = b
        .get("guardrails")
        .and_then(|g| serde_json::to_string(g).ok())
        .unwrap_or_else(|| "[]".to_owned());
    let last_activity_at = json_i64(b, "lastActivityAt", timestamp).max(timestamp);

    tx.execute(
        "INSERT INTO bot_bots (
            id, environment_id, name, preset, avatar_seed, avatar_tone,
            responsibility, runtime, agent_driver, status,
            created_at, updated_at, last_activity_at, last_message_preview,
            last_message_seq, read_seq, needs_you_count, in_progress_count,
            paused_at, soul_updated_at, soul_updated_by,
            memory_updated_at, memory_updated_by, memory_note_count,
            autonomy_level, guardrails_json, next_task_number
         ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6,
            ?7, ?8, ?9, ?10,
            ?11, ?12, ?13, ?14,
            ?15, ?16, ?17, ?18,
            ?19, ?20, ?21,
            ?22, ?23, ?24,
            ?25, ?26, ?27
         )",
        params![
            bot_id,
            env_id,
            json_str(b, "name", "Bot"),
            json_str(b, "preset", "blank"),
            avatar_seed,
            avatar_tone,
            json_str(b, "responsibility", ""),
            target_runtime,
            json_str(b, "agentDriver", "claude-code"),
            effective_status,
            json_i64(b, "createdAt", timestamp),
            timestamp,
            last_activity_at,
            json_str(b, "lastMessagePreview", ""),
            json_i64(b, "lastMessageSeq", 0),
            json_i64(b, "readSeq", 0),
            json_i64(b, "needsYouCount", 0),
            json_i64(b, "inProgressCount", 0),
            json_opt_i64(b, "pausedAt"),
            json_i64(b, "soulUpdatedAt", timestamp),
            json_str(b, "soulUpdatedBy", "user"),
            json_i64(b, "memoryUpdatedAt", timestamp),
            json_str(b, "memoryUpdatedBy", "user"),
            count_memory_notes(&core.memory),
            json_str(b, "autonomyLevel", "routine_questions"),
            guardrails_json,
            core.next_task_number.max(1),
        ],
    )?;

    let mut max_seq: i64 = json_i64(b, "lastMessageSeq", 0);
    for item in &core.items {
        let seq = json_i64(item, "seq", 0);
        if seq > max_seq {
            max_seq = seq;
        }
        let item_id = json_str(item, "id", "");
        let kind = json_str(item, "kind", "system_notice");
        let turn_id = json_opt_str(item, "turnId");
        let created_at = json_i64(item, "createdAt", timestamp);
        // Normalize legacy assistant_message with top-level `text` into `parts` shape.
        let normalized_item = if kind == "assistant_message" && item.get("parts").is_none() {
            let mut cloned = item.clone();
            if let Some(map) = cloned.as_object_mut() {
                let text = map
                    .remove("text")
                    .and_then(|v| v.as_str().map(str::to_owned))
                    .unwrap_or_default();
                map.insert(
                    "parts".to_owned(),
                    json!([{ "id": "reply", "kind": "text", "text": text }]),
                );
            }
            cloned
        } else {
            item.clone()
        };
        let payload_json = serde_json::to_string(&normalized_item)
            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
        tx.execute(
            "INSERT INTO bot_conversation_items (bot_id, seq, id, kind, turn_id, payload_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![bot_id, seq, item_id, kind, turn_id, payload_json, created_at],
        )?;
    }

    for task in &core.tasks {
        let criteria_json = task
            .get("acceptanceCriteria")
            .and_then(|v| serde_json::to_string(v).ok())
            .unwrap_or_else(|| "[]".to_owned());
        let read_flag = i32::from(task.get("read").and_then(Value::as_bool).unwrap_or(false));
        tx.execute(
            "INSERT INTO bot_tasks (
                id, bot_id, number, title, source, acceptance_criteria_json,
                status, waiting_reason, attempt_count, retry_count, max_retries,
                active_core_id, active_terminal_address, active_space_id,
                pr_url, pr_label, read, created_at, updated_at, completed_at
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6,
                ?7, ?8, ?9, ?10, ?11,
                NULL, NULL, NULL,
                ?12, ?13, ?14, ?15, ?16, ?17
             )",
            params![
                json_str(task, "id", ""),
                bot_id,
                json_i64(task, "number", 1),
                json_str(task, "title", ""),
                json_str(task, "source", "conversation"),
                criteria_json,
                json_str(task, "status", "planned"),
                json_opt_str(task, "waitingReason"),
                json_i64(task, "attemptCount", 0),
                json_i64(task, "retryCount", 0),
                json_i64(task, "maxRetries", 2),
                json_opt_str(task, "prUrl"),
                json_opt_str(task, "prLabel"),
                read_flag,
                json_i64(task, "createdAt", timestamp),
                json_i64(task, "updatedAt", timestamp),
                json_opt_i64(task, "completedAt"),
            ],
        )?;
    }

    for card in &core.decision_cards {
        let card_id = json_str(card, "id", "");
        let payload_json = card
            .get("payload")
            .and_then(|v| serde_json::to_string(v).ok())
            .unwrap_or_else(|| "{}".to_owned());
        let answer_json = card
            .get("answer")
            .filter(|v| !v.is_null())
            .and_then(|v| serde_json::to_string(v).ok());
        tx.execute(
            "INSERT INTO bot_decision_cards (
                id, scope_id, kind, intent_hash, status, version,
                payload_json, answer_json, answered_by, superseded_by, stale_reason,
                created_at, updated_at, expires_at, settled_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, ?10, ?11, ?12, ?13, ?14)",
            params![
                card_id,
                bot_id,
                json_str(card, "kind", "question"),
                format!("migrated:{card_id}"),
                json_str(card, "status", "pending"),
                json_i64(card, "version", 1),
                payload_json,
                answer_json,
                json_opt_str(card, "answeredBy"),
                json_opt_str(card, "staleReason"),
                json_i64(card, "createdAt", timestamp),
                json_i64(card, "updatedAt", timestamp),
                json_opt_i64(card, "expiresAt"),
                json_opt_i64(card, "settledAt"),
            ],
        )?;
    }

    for delegated in &core.delegated_answers {
        let corrected = i32::from(
            delegated
                .get("corrected")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        );
        tx.execute(
            "INSERT INTO bot_delegated_answers (
                id, bot_id, task_id, task_number, run_id, question, answer, policy_reason,
                corrected, correction_text, corrected_at, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                json_str(delegated, "id", ""),
                bot_id,
                json_str(delegated, "taskId", ""),
                json_i64(delegated, "taskNumber", 1),
                json_opt_str(delegated, "runId"),
                json_str(delegated, "question", ""),
                json_str(delegated, "answer", ""),
                json_str(delegated, "policyReason", ""),
                corrected,
                json_opt_str(delegated, "correctionText"),
                json_opt_i64(delegated, "correctedAt"),
                json_i64(delegated, "createdAt", timestamp),
            ],
        )?;
    }

    if table_exists(tx, "bot_delivery_proofs") {
        for proof in &core.proofs {
            tx.execute(
                "INSERT INTO bot_delivery_proofs (
                    id, bot_id, task_id, task_number, run_id, card_id, title, elapsed_ms,
                    additions, deletions, summary_json, criteria_json, checks_json, media_json,
                    preview_json, files_json, total_files, pr_url, pr_label,
                    terminal_core_id, terminal_address, terminal_space_id, created_at, updated_at
                 ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
                    ?9, ?10, ?11, ?12, ?13, ?14,
                    ?15, ?16, ?17, ?18, ?19,
                    NULL, NULL, NULL, ?20, ?21
                 )",
                params![
                    json_str(proof, "id", ""),
                    bot_id,
                    json_str(proof, "taskId", ""),
                    json_i64(proof, "taskNumber", 1),
                    json_opt_str(proof, "runId"),
                    json_opt_str(proof, "cardId"),
                    json_str(proof, "title", ""),
                    json_i64(proof, "elapsedMs", 0),
                    json_i64(proof, "additions", 0),
                    json_i64(proof, "deletions", 0),
                    proof
                        .get("summary")
                        .and_then(|v| serde_json::to_string(v).ok())
                        .unwrap_or_else(|| "[]".to_owned()),
                    proof
                        .get("criteria")
                        .and_then(|v| serde_json::to_string(v).ok())
                        .unwrap_or_else(|| "[]".to_owned()),
                    proof
                        .get("checks")
                        .and_then(|v| serde_json::to_string(v).ok())
                        .unwrap_or_else(|| "[]".to_owned()),
                    proof
                        .get("media")
                        .and_then(|v| serde_json::to_string(v).ok())
                        .unwrap_or_else(|| "[]".to_owned()),
                    proof
                        .get("preview")
                        .and_then(|v| serde_json::to_string(v).ok())
                        .unwrap_or_else(|| "null".to_owned()),
                    proof
                        .get("files")
                        .and_then(|v| serde_json::to_string(v).ok())
                        .unwrap_or_else(|| "[]".to_owned()),
                    json_i64(proof, "totalFiles", 0),
                    json_opt_str(proof, "prUrl"),
                    json_opt_str(proof, "prLabel"),
                    json_i64(proof, "createdAt", timestamp),
                    json_i64(proof, "updatedAt", timestamp),
                ],
            )?;
        }
    }

    // Append migration activity receipt item matching TS `bot-service-migration.ts`.
    let migration_line = format!("Migrated from {source_env_name} to {dest_label}");
    let migrated_turn_id = format!("turn_mig_{}", &short_hex_12()[..10]);
    let item_id = format!("item_{}", short_hex_12());
    let next_seq = max_seq + 1;
    let receipt_payload = json!({
        "kind": "activity_summary",
        "id": item_id,
        "botId": bot_id,
        "seq": next_seq,
        "turnId": migrated_turn_id,
        "label": migration_line,
        "durationMs": 0,
        "entries": [
            {
                "kind": "migration_receipt",
                "id": format!("mig_{}", short_hex_12()),
                "summary": migration_line,
                "sourceEnvironmentName": source_env_name,
                "targetEnvironmentName": dest_label,
                "createdAt": timestamp,
            }
        ],
        "createdAt": timestamp,
    });
    let receipt_json = serde_json::to_string(&receipt_payload)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    tx.execute(
        "INSERT INTO bot_conversation_items (bot_id, seq, id, kind, turn_id, payload_json, created_at)
         VALUES (?1, ?2, ?3, 'activity_summary', ?4, ?5, ?6)",
        params![
            bot_id,
            next_seq,
            item_id,
            migrated_turn_id,
            receipt_json,
            timestamp
        ],
    )?;
    let preview = truncate_preview(&migration_line, 160);
    tx.execute(
        "UPDATE bot_bots
         SET last_message_seq = ?1,
             last_message_preview = ?2,
             last_activity_at = MAX(last_activity_at, ?3),
             updated_at = ?3
         WHERE id = ?4",
        params![next_seq, preview, timestamp, bot_id],
    )?;

    sync_bot_task_counts_tx(tx, bot_id)?;
    query_bot_by_id(tx, bot_id)?
        .ok_or_else(|| StoreError::Io(std::io::Error::other("Imported bot could not be reloaded")))
}

fn import_skills_tx(
    tx: &Connection,
    bot_id: &str,
    skills: &SkillsMigrationBundle,
    timestamp: i64,
) -> Result<u32, StoreError> {
    if !table_exists(tx, "skill_bot_bindings") {
        return Ok(0);
    }
    let mut imported = 0u32;
    for binding in &skills.bindings {
        tx.execute(
            "INSERT INTO skill_bot_bindings (bot_id, skill_ref, enabled, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (bot_id, skill_ref) DO UPDATE SET
                enabled = excluded.enabled,
                updated_at = excluded.updated_at",
            params![
                bot_id,
                binding.skill_ref,
                i32::from(binding.enabled),
                timestamp
            ],
        )?;
        imported += 1;
    }
    Ok(imported)
}

fn import_connector_grants_tx(
    tx: &Connection,
    env_id: &str,
    bot_id: &str,
    grants: &[BotMigrationGrantRecord],
    timestamp: i64,
) -> Result<(), StoreError> {
    if grants.is_empty()
        || !table_exists(tx, "conn_grants")
        || !table_exists(tx, "conn_connections")
    {
        return Ok(());
    }
    for record in grants {
        let existing: Option<(String, String, String)> = tx
            .query_row(
                "SELECT id, kind, status FROM conn_connections
                 WHERE environment_id = ?1 AND connector_id = ?2 AND external_account_id = ?3
                 LIMIT 1",
                params![env_id, record.connector_id, record.external_account_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;

        if let Some((conn_id, kind, status)) = existing
            && kind == record.kind
            && status == "active"
        {
            tx.execute(
                "INSERT INTO conn_grants (bot_id, connection_id, level, own_write_auto, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT (bot_id, connection_id) DO UPDATE SET
                    level = excluded.level,
                    own_write_auto = excluded.own_write_auto,
                    updated_at = excluded.updated_at",
                params![
                    bot_id,
                    conn_id,
                    record.level,
                    i32::from(record.own_write_auto),
                    timestamp
                ],
            )?;
            continue;
        }

        // Never migrate tokens/credentials across environments: create/reuse a reauth_required
        // placeholder and bind level='off' until owner re-authorizes on this computer.
        let placeholder_id = match tx
            .query_row(
                "SELECT id FROM conn_connections
                 WHERE environment_id = ?1 AND connector_id = ?2 AND external_account_id = ?3 AND kind = ?4
                 LIMIT 1",
                params![
                    env_id,
                    record.connector_id,
                    record.external_account_id,
                    record.kind
                ],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            Some(id) => id,
            None => {
                let id = format!("conn_{}", short_hex_12());
                let api_base_url = if record.kind == "mcp" {
                    record.external_account_id.as_str()
                } else {
                    "https://api.invalid"
                };
                let mcp_url = (record.kind == "mcp").then_some(record.external_account_id.as_str());
                let display_name = if record.external_account_label.is_empty() {
                    record.connector_id.clone()
                } else {
                    record.external_account_label.clone()
                };
                tx.execute(
                    "INSERT INTO conn_connections (
                        id, environment_id, connector_id, kind, display_name,
                        external_account_id, external_account_label, api_base_url,
                        scopes_json, status, last_error, mcp_server_url,
                        authorized_at, created_at, updated_at
                     ) VALUES (
                        ?1, ?2, ?3, ?4, ?5,
                        ?6, ?7, ?8,
                        '[]', 'reauth_required',
                        'Re-authorize this service on this computer to resume access.',
                        ?9, NULL, ?10, ?10
                     )",
                    params![
                        id,
                        env_id,
                        record.connector_id,
                        record.kind,
                        display_name,
                        record.external_account_id,
                        record.external_account_label,
                        api_base_url,
                        mcp_url,
                        timestamp,
                    ],
                )?;
                id
            }
        };

        tx.execute(
            "INSERT INTO conn_grants (bot_id, connection_id, level, own_write_auto, updated_at)
             VALUES (?1, ?2, 'off', ?3, ?4)
             ON CONFLICT (bot_id, connection_id) DO UPDATE SET
                level = excluded.level,
                own_write_auto = excluded.own_write_auto,
                updated_at = excluded.updated_at",
            params![
                bot_id,
                placeholder_id,
                i32::from(record.own_write_auto),
                timestamp
            ],
        )?;
    }
    Ok(())
}

fn import_routines_tx(
    tx: &Connection,
    env_id: &str,
    bot_id: &str,
    bundle: &BotRoutinesMigrationBundle,
    prepared_keys: &HashMap<String, PreparedWebhookKeys>,
    vault: &RoutineVault,
    timestamp: i64,
) -> Result<Vec<RepointWebhookRouteTarget>, StoreError> {
    tx.execute(
        "INSERT INTO routine_bot_preferences (bot_id, notifications_muted, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT (bot_id) DO UPDATE SET
            notifications_muted = excluded.notifications_muted,
            updated_at = excluded.updated_at",
        params![bot_id, i32::from(bundle.notifications_muted), timestamp],
    )?;

    let mut repoint_targets = Vec::new();
    for entry in &bundle.routines {
        tx.execute(
            "DELETE FROM routine_routines WHERE id = ?1",
            params![entry.id],
        )?;

        let (trigger_kind, parsed_trigger) = parse_routine_trigger_from_json(&entry.trigger)
            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
        let next_run_at = initial_next_run_at(&entry.id, &parsed_trigger, entry.enabled, timestamp);

        let mut stored_trigger = entry.trigger.clone();
        if trigger_kind == "webhook"
            && let Some(obj) = stored_trigger.as_object_mut()
        {
            obj.insert("relayRegistered".to_owned(), Value::Bool(true));
        }
        let trigger_json = serde_json::to_string(&stored_trigger)
            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;

        tx.execute(
            "INSERT INTO routine_routines (
                id, environment_id, bot_id, name, instructions,
                trigger_kind, trigger_json, model_slot, enabled, cooldown_ms,
                last_notified_at, last_fired_at, next_run_at, version, created_at, updated_at
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5,
                ?6, ?7, ?8, ?9, ?10,
                NULL, NULL, ?11, 1, ?12, ?12
             )",
            params![
                entry.id,
                env_id,
                bot_id,
                entry.name,
                entry.instructions,
                trigger_kind,
                trigger_json,
                entry.model_slot,
                i32::from(entry.enabled),
                entry.cooldown_ms,
                next_run_at,
                timestamp,
            ],
        )?;

        if trigger_kind == "condition" {
            let init = create_uninitialized_condition_state();
            tx.execute(
                "INSERT INTO routine_condition_states (
                    routine_id, state, baseline_value, last_value, last_fingerprint,
                    last_checked_at, triggered_at, rearmed_at, consecutive_errors, last_error, updated_at
                 ) VALUES (?1, ?2, NULL, NULL, NULL, NULL, NULL, NULL, 0, NULL, ?3)
                 ON CONFLICT (routine_id) DO UPDATE SET
                    state = excluded.state,
                    baseline_value = NULL,
                    last_value = NULL,
                    last_fingerprint = NULL,
                    last_checked_at = NULL,
                    triggered_at = NULL,
                    rearmed_at = NULL,
                    consecutive_errors = 0,
                    last_error = NULL,
                    updated_at = excluded.updated_at",
                params![entry.id, init.state, timestamp],
            )?;
        }

        if let Some(ref wh) = entry.webhook_route {
            let keys = prepared_keys.get(&entry.id).ok_or_else(|| {
                StoreError::Io(std::io::Error::other(format!(
                    "Missing destination ingress key for routine {}",
                    entry.id
                )))
            })?;
            let priv_enc = vault
                .encrypt(keys.ingress_private_key_pkcs8_b64.expose_secret())
                .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
            let hmac_enc = match wh.hmac_secret.as_ref() {
                Some(secret) => Some(
                    vault
                        .encrypt(secret.expose_secret())
                        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?,
                ),
                None => None,
            };
            let algo = if wh.hmac_algorithm.is_empty() {
                "sha256"
            } else {
                wh.hmac_algorithm.as_str()
            };
            tx.execute(
                "INSERT INTO routine_webhook_endpoints (
                    route_id, routine_id, bot_id, environment_id, token_hash, url_origin,
                    ingress_public_key, ingress_private_key_enc, hmac_secret_enc,
                    hmac_header, hmac_algorithm, relay_registered, created_at, updated_at
                 ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6,
                    ?7, ?8, ?9,
                    ?10, ?11, 1, ?12, ?12
                 )
                 ON CONFLICT (route_id) DO UPDATE SET
                    routine_id = excluded.routine_id,
                    bot_id = excluded.bot_id,
                    environment_id = excluded.environment_id,
                    token_hash = excluded.token_hash,
                    url_origin = excluded.url_origin,
                    ingress_public_key = excluded.ingress_public_key,
                    ingress_private_key_enc = excluded.ingress_private_key_enc,
                    hmac_secret_enc = excluded.hmac_secret_enc,
                    hmac_header = excluded.hmac_header,
                    hmac_algorithm = excluded.hmac_algorithm,
                    relay_registered = excluded.relay_registered,
                    updated_at = excluded.updated_at",
                params![
                    wh.route_id,
                    entry.id,
                    bot_id,
                    env_id,
                    wh.token_hash,
                    wh.url_origin,
                    keys.ingress_public_key,
                    priv_enc,
                    hmac_enc,
                    wh.hmac_header,
                    algo,
                    timestamp,
                ],
            )?;
            repoint_targets.push(RepointWebhookRouteTarget {
                route_id: wh.route_id.clone(),
                routine_id: entry.id.clone(),
                bot_id: bot_id.to_owned(),
                target_environment_id: env_id.to_owned(),
                target_ingress_public_key: keys.ingress_public_key.clone(),
            });
        }
    }

    Ok(repoint_targets)
}
