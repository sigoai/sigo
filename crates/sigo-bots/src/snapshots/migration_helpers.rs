use super::migration::{
    BotCoreMigrationData, ContextMigrationData, SkillsMigrationBinding, SkillsMigrationBundle,
};
use crate::presets::count_memory_notes;
use crate::store::query_bot_by_id;
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::codes;
use sigo_types::id::{BotId, ConversationItemId, DecisionCardId, EnvironmentId, RunId, TaskId};

use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sigo_protocol::bots::v1::BotSummary;
use sigo_protocol::routines::v1::{RoutineTrigger, routine_trigger::Trigger as TriggerOneof};
use sigo_store::{StoreError, row_id, row_optional_id};
use uuid::Uuid;

use crate::presets::truncate_preview;
use crate::tasks::store::sync_bot_task_counts_tx;

pub(super) fn short_hex_12() -> String {
    let hex = Uuid::new_v4().simple().to_string();
    hex[..12].to_owned()
}

pub(super) fn is_valid_uuid(raw: &str) -> bool {
    raw.len() == 36
        && [8, 13, 18, 23]
            .iter()
            .all(|&idx| raw.as_bytes().get(idx) == Some(&b'-'))
        && Uuid::parse_str(raw).is_ok()
}

pub(super) fn is_valid_sha256_hex(raw: &str) -> bool {
    raw.len() == 64 && raw.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub(super) fn invalid_request(msg: impl Into<String>) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, msg)
}

pub(super) fn internal_err(err: impl std::fmt::Display) -> Trailer {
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
    bot_id: &BotId,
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
    let rows = stmt.query_map(params![bot_id.as_str()], |row| {
        let id = row_id::<sigo_types::id::ProofId>(row, 0)?;
        let bid = row_id::<BotId>(row, 1)?;
        let task_id: TaskId = row_id(row, 2)?;
        let task_number: u32 = row.get(3)?;
        let run_id: Option<RunId> = row_optional_id(row, 4)?;
        let card_id: Option<DecisionCardId> = row_optional_id(row, 5)?;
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
                map.insert("runId".to_owned(), Value::String(v.into_inner()));
            }
            if let Some(v) = card_id {
                map.insert("cardId".to_owned(), Value::String(v.into_inner()));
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

pub(super) fn routine_trigger_to_json(trigger: &RoutineTrigger) -> Value {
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

pub(super) fn export_skills_bundle(
    conn: &Connection,
    bot_id: &BotId,
) -> Result<SkillsMigrationBundle, StoreError> {
    let bindings = sigo_skills::export_migration_bindings(conn, bot_id)
        .map_err(|err| StoreError::Io(std::io::Error::other(err)))?
        .into_iter()
        .map(|(skill_ref, enabled)| SkillsMigrationBinding { skill_ref, enabled })
        .collect();
    Ok(SkillsMigrationBundle {
        format_version: 1,
        bundles: Vec::new(),
        bindings,
    })
}

pub(super) fn json_str<'a>(obj: &'a Value, key: &str, default: &'a str) -> &'a str {
    obj.get(key).and_then(Value::as_str).unwrap_or(default)
}

pub(super) fn json_i64(obj: &Value, key: &str, default: i64) -> i64 {
    obj.get(key).and_then(Value::as_i64).unwrap_or(default)
}

pub(super) fn json_opt_str<'a>(obj: &'a Value, key: &str) -> Option<&'a str> {
    obj.get(key).and_then(Value::as_str)
}

pub(super) fn json_opt_i64(obj: &Value, key: &str) -> Option<i64> {
    obj.get(key).and_then(Value::as_i64)
}

/// The Environment that a moved Bot arrives at.
fn migration_item_payload(item: &Value, kind: &str) -> Result<String, StoreError> {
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
    serde_json::to_string(&normalized_item).map_err(|e| StoreError::Io(std::io::Error::other(e)))
}

pub(super) struct ImportDestination<'a> {
    pub(super) environment_id: &'a EnvironmentId,
    pub(super) environment_name: Option<&'a str>,
    pub(super) runtime: &'a str,
}

#[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
pub(super) fn import_bot_core_tx(
    tx: &Connection,
    destination: &ImportDestination<'_>,
    source_env_name: &str,
    core: &BotCoreMigrationData,
    webhook_secrets_needed: &[String],
    timestamp: i64,
) -> Result<BotSummary, StoreError> {
    let b = &core.bot;
    let bot_id: BotId = json_str(b, "id", "")
        .parse()
        .map_err(std::io::Error::other)?;
    let dest_label = if destination.runtime == "cloud" {
        "cloud environment"
    } else {
        destination
            .environment_name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("this computer")
    };

    tx.execute(
        "DELETE FROM bot_bots WHERE id = ?1",
        params![bot_id.as_str()],
    )?;
    tx.execute(
        "DELETE FROM bot_decision_cards WHERE scope_id = ?1",
        params![bot_id.as_str()],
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
            bot_id.as_str(),
            destination.environment_id.as_str(),
            json_str(b, "name", "Bot"),
            json_str(b, "preset", "blank"),
            avatar_seed,
            avatar_tone,
            json_str(b, "responsibility", ""),
            destination.runtime,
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
        let payload_json = migration_item_payload(item, kind)?;
        tx.execute(
            "INSERT INTO bot_conversation_items (bot_id, seq, id, kind, turn_id, payload_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![bot_id.as_str(), seq, item_id, kind, turn_id, payload_json, created_at],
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
                bot_id.as_str(),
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
                bot_id.as_str(),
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
                bot_id.as_str(),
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
                    bot_id.as_str(),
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

    let context = core
        .context
        .clone()
        .unwrap_or_else(ContextMigrationData::unknown);
    let constraints_json = serde_json::to_string(&context.constraints)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    tx.execute(
        "INSERT INTO bot_compaction_mirror (
            bot_id, compaction_epoch, summary, constraints_json,
            compacted_through_seq, tainted, updated_at
         ) VALUES (?1, 0, ?2, ?3, ?4, ?5, ?6)",
        params![
            bot_id.as_str(),
            context.summary,
            constraints_json,
            // A position after the last item would hide the messages that follow.
            i64::from(context.compacted_through_seq).min(max_seq),
            i32::from(context.tainted),
            timestamp
        ],
    )?;

    // Append migration activity receipt item matching TS `bot-service-migration.ts`.
    let migration_line = format!("Migrated from {source_env_name} to {dest_label}");
    let migrated_turn_id: sigo_types::id::TurnId = format!("turn_mig_{}", &short_hex_12()[..10])
        .parse()
        .map_err(std::io::Error::other)?;
    let item_id: ConversationItemId = format!("item_{}", short_hex_12())
        .parse()
        .map_err(std::io::Error::other)?;
    let next_seq = max_seq + 1;
    let receipt_entry = |summary: &str| {
        json!({
            "kind": "migration_receipt",
            "id": format!("mig_{}", short_hex_12()),
            "summary": summary,
            "sourceEnvironmentName": source_env_name,
            "targetEnvironmentName": dest_label,
            "createdAt": timestamp,
        })
    };
    let mut entries = vec![receipt_entry(&migration_line)];
    entries.extend(webhook_secrets_needed.iter().map(|routine| {
        receipt_entry(&format!(
            "Enter the webhook secret of {routine} again. Its deliveries are rejected until then."
        ))
    }));
    let receipt_payload = json!({
        "kind": "activity_summary",
        "id": item_id,
        "botId": bot_id,
        "seq": next_seq,
        "turnId": migrated_turn_id,
        "label": migration_line,
        "durationMs": 0,
        "entries": entries,
        "createdAt": timestamp,
    });
    let receipt_json = serde_json::to_string(&receipt_payload)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    tx.execute(
        "INSERT INTO bot_conversation_items (bot_id, seq, id, kind, turn_id, payload_json, created_at)
         VALUES (?1, ?2, ?3, 'activity_summary', ?4, ?5, ?6)",
        params![
            bot_id.as_str(),
            next_seq,
            item_id.as_str(),
            migrated_turn_id.as_str(),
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
        params![next_seq, preview, timestamp, bot_id.as_str()],
    )?;

    sync_bot_task_counts_tx(tx, &bot_id)?;
    query_bot_by_id(tx, &bot_id)?
        .ok_or_else(|| StoreError::Io(std::io::Error::other("Imported bot could not be reloaded")))
}

pub(super) fn import_skills_tx(
    tx: &Connection,
    bot_id: &BotId,
    skills: &SkillsMigrationBundle,
    timestamp: i64,
) -> Result<u32, StoreError> {
    let bindings: Vec<(String, bool)> = skills
        .bindings
        .iter()
        .map(|binding| (binding.skill_ref.clone(), binding.enabled))
        .collect();
    sigo_skills::import_migration_bindings(tx, bot_id, &bindings, timestamp)
        .map_err(|err| StoreError::Io(std::io::Error::other(err)))
}
